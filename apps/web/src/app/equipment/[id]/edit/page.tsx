import Link from 'next/link'
import { notFound } from 'next/navigation'
import { EquipmentForm } from '@/components/equipment-form'
import {
  EquipmentDefectForm,
  EquipmentStatusForm,
  type DefectOption,
} from '@/components/equipment-defect-form'
import { DueClock } from '@/components/equipment-due-badge'
import { getPrincipal } from '@/server/session'
import {
  EquipmentNotFound,
  equipmentSites,
  getEquipment,
  getEquipmentSchema,
  todayAtSite,
} from '@/server/equipment'
import { reportDefectAction, setEquipmentStatusAction, updateEquipmentAction } from '../../actions'
import {
  DEFECT_NOTE_MAX,
  EQUIPMENT_STATUSES,
  EQUIPMENT_STATUS_LABELS,
  OTHER_DEFECT_CODE,
  canCreateEquipment,
  canReportEquipmentDefect,
  canUpdateEquipment,
  defectDefinition,
  defectsFor,
  defectsNewestFirst,
  dueState,
  equipmentTarget,
  type EquipmentAsset,
  type EquipmentStatus,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// One asset: its details, its service clocks, its defect log.
//
// The defect log is shown in full and cannot be edited from here. A defect history
// that can be rewritten is not evidence of anything, and the history is what an
// auditor asks for when they want to know whether a fault was recurring or new.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EditEquipmentPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const serialNo = decodeURIComponent(id)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let asset: EquipmentAsset
  try {
    // getEquipment answers NotFound rather than Forbidden for an asset the caller
    // may not read. Confirming that a serial exists to someone with no access to it
    // leaks the shape of another site's estate.
    asset = await getEquipment(principal, serialNo)
  } catch (error) {
    if (error instanceof EquipmentNotFound) notFound()
    throw error
  }

  const [sites, schema] = await Promise.all([
    equipmentSites(principal),
    getEquipmentSchema(principal),
  ])

  const target = equipmentTarget(asset)
  const editable = canUpdateEquipment(principal, target, target)
  const canReport = canReportEquipmentDefect(principal, target)

  const site = sites.find((s) => s.siteId === asset.siteId)
  const today = site ? todayAtSite(site) : new Date().toISOString().slice(0, 10)
  const state = dueState(asset, today)

  // Only sites this caller could place the asset at. Narrower than "sites I can
  // see", and it always includes the asset's current site so an edit that does not
  // move it is always possible.
  const placeable = sites.filter(
    (s) =>
      s.siteId === asset.siteId ||
      canCreateEquipment(principal, { siteId: s.siteId, region: s.region, entity: s.entity }),
  )

  const defectOptions: DefectOption[] = defectsFor(asset.kind).map((definition) => ({
    value: definition.code,
    label: definition.label,
    triggersRefill: definition.triggersRefill,
    requiresNote: definition.code === OTHER_DEFECT_CODE,
  }))

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/equipment" className="text-[var(--color-ink-muted)] hover:underline">
          ← Emergency Equipment
        </Link>
      </nav>

      <header>
        <h1 className="text-xl font-semibold tracking-tight">
          <span className="font-mono">{asset.serialNo}</span> — {asset.kind}
        </h1>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          {site ? `${site.code} — ${site.name}` : asset.siteId} · {asset.region} · {asset.entity} ·{' '}
          {EQUIPMENT_STATUS_LABELS[asset.status] ?? asset.status}
        </p>
        <div className="mt-3 space-y-1">
          {state.entries.map((entry) => (
            <DueClock key={entry.key} entry={entry} />
          ))}
        </div>
        <p className="mt-2 text-xs text-[var(--color-ink-muted)]">
          Judged against {today}, the current date at this site’s timezone
          {site ? ` (${site.timeZone})` : ''}.
        </p>
      </header>

      {!editable && (
        <div className="mt-6 rounded-lg border border-dashed border-[var(--color-border)] p-4">
          <p className="text-sm">
            You can view <strong>{asset.serialNo}</strong> but not change it. Editing equipment is
            open to Admins, Region and Entity Admins within their scope, and the Site Admin at this
            site.
          </p>
        </div>
      )}

      {editable && (
        <section className="mt-8">
          <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]">
            Details
          </h2>
          <EquipmentForm
            action={updateEquipmentAction.bind(null, asset.serialNo)}
            schema={schema}
            mode="edit"
            initialValues={initialValuesFor(asset, schema.fields.map((f) => f.key))}
            siteOptions={placeable.map((s) => ({
              value: s.siteId,
              label: `${s.code} — ${s.name}`,
            }))}
          />
        </section>
      )}

      {canReport && (
        <section className="mt-10">
          <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]">
            Report a defect
          </h2>
          <p className="mb-3 mt-1 text-sm text-[var(--color-ink-muted)]">
            What happens next depends on the defect: some faults are repaired in place and the asset
            stays in service, others send it for refill. The option says which.
          </p>
          <EquipmentDefectForm
            action={reportDefectAction.bind(null, asset.serialNo)}
            options={defectOptions}
            noteMaxLength={DEFECT_NOTE_MAX}
          />
        </section>
      )}

      {editable && (
        <section className="mt-10">
          <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]">
            Service pipeline
          </h2>
          <p className="mb-3 mt-1 text-sm text-[var(--color-ink-muted)]">
            Currently “{EQUIPMENT_STATUS_LABELS[asset.status] ?? asset.status}”. A defect can send an
            asset for refill; this is how it comes back.
          </p>
          <EquipmentStatusForm
            action={setEquipmentStatusAction.bind(null, asset.serialNo)}
            transitions={EQUIPMENT_STATUSES.filter((s) => s !== asset.status).map(
              (s: EquipmentStatus) => ({
                value: s,
                label: `Mark ${EQUIPMENT_STATUS_LABELS[s].toLowerCase()}`,
              }),
            )}
          />
        </section>
      )}

      <section className="mt-10">
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]">
          Defect log{' '}
          <span className="font-mono normal-case">({asset.defects.length})</span>
        </h2>
        {asset.defects.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
            Nothing reported against this asset.
          </p>
        ) : (
          <ol className="mt-3 space-y-3">
            {defectsNewestFirst(asset).map((defect) => (
              <li
                key={defect.id}
                className="rounded-lg border border-[var(--color-border)] p-3 text-sm"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {defectDefinition(asset.kind, defect.code)?.label ?? defect.code}
                  </span>
                  <span className="font-mono text-xs text-[var(--color-ink-muted)]">
                    {defect.reportedAt}
                  </span>
                </div>
                {defect.note && <p className="mt-1">{defect.note}</p>}
                <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
                  Reported by <span className="font-mono">{defect.reportedBy}</span>
                  {defect.triggeredRefill
                    ? ' · sent the asset for refill'
                    : ' · asset stayed in service'}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  )
}

/**
 * Stored values, keyed the way SchemaForm expects.
 *
 * Nulls are omitted rather than passed as null: SchemaForm treats a missing value
 * as "not answered", and passing null would render as the string "null" for a text
 * input. Only keys the schema actually defines are included, so a field an org has
 * since removed does not arrive as an unknown key on the next save.
 */
function initialValuesFor(
  asset: EquipmentAsset,
  keys: readonly string[],
): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const key of keys) {
    const value = asset[key as keyof EquipmentAsset]
    if (value === null || value === undefined || value === '') continue
    values[key] = value
  }
  return values
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/equipment" className="text-[var(--color-ink-muted)] hover:underline">
          ← Emergency Equipment
        </Link>
      </nav>
      <div className="rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
        <p className="text-sm">{children}</p>
      </div>
    </main>
  )
}
