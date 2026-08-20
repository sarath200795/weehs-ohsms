import Link from 'next/link'
import { DueBadge, DueClock } from '@/components/equipment-due-badge'
import { getPrincipal } from '@/server/session'
import { listEquipment } from '@/server/equipment'
import {
  DUE_LEVELS,
  DUE_LEVEL_RANK,
  DUE_LEVEL_LABELS,
  DUE_SOON_DAYS,
  EQUIPMENT_KINDS,
  EQUIPMENT_STATUS_LABELS,
  canCreateEquipment,
  canUpdateEquipment,
  dueState,
  dueSummary,
  equipmentTarget,
  type DueLevel,
  type Principal,
  type Site,
  type EquipmentAsset,
  type EquipmentKind,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The equipment register.
//
// ── Why it is grouped by kind and sorted by urgency ──────────────────────────
//
// The question this page answers is "what is out of date, and where". So the worst
// rows sort to the top of each group and the summary at the head says how many are
// in each state — an operator should not have to scroll a table of 400 in-date
// extinguishers to discover the three that are overdue.
//
// Grouping by kind rather than by site because the three kinds have different
// service clocks (two for an extinguisher, one for an AED) and therefore different
// columns. One table with an empty column for two thirds of the rows would be
// harder to read than three tables.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EquipmentPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the emergency equipment at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let assets: readonly EquipmentAsset[] = []
  let sites: readonly Site[] = []
  let today: Readonly<Record<string, string>> = {}
  let loadError: string | null = null

  try {
    const listing = await listEquipment(principal)
    assets = listing.assets
    sites = listing.sites
    today = listing.today
  } catch (error) {
    // Reported, not thrown into a blank error page: "the register is empty" and
    // "the register is unreachable" call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load equipment'
  }

  const siteName = new Map(sites.map((s) => [s.siteId, `${s.code} — ${s.name}`]))
  /** UTC only if a site has somehow gone missing from the register. */
  const dateAt = (siteId: string) => today[siteId] ?? new Date().toISOString().slice(0, 10)

  const summary = summarise(assets, dateAt)
  const canCreate = sites.some((site) => canCreateEquipment(principal, targetOf(site)))

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Emergency Equipment</h1>
          <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
            {assets.length} {assets.length === 1 ? 'asset' : 'assets'} across {sites.length}{' '}
            {sites.length === 1 ? 'site' : 'sites'} you can reach
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Open to anyone who can see the register, not gated on write rights:
              printing is a read, and the person sent to stick labels on four
              hundred extinguishers is rarely the person who may edit them. */}
          {assets.length > 0 && (
            <Link
              href="/equipment/qr"
              className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm font-medium"
            >
              Print asset tags
            </Link>
          )}
          {canCreate && (
            <Link
              href="/equipment/new"
              className="rounded-md bg-[var(--color-ink)] px-3 py-1.5 text-sm font-medium text-[var(--color-surface)]"
            >
              Add asset
            </Link>
          )}
        </div>
      </header>

      {loadError && (
        <div className="mt-6 rounded-lg border border-[var(--color-severity-critical)] bg-[var(--color-surface-muted)] p-3">
          <p className="text-sm font-medium">Could not load the equipment register</p>
          <p className="mt-1 text-sm text-[var(--color-ink-muted)]">{loadError}</p>
          <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
            If the Firestore emulator is not running, start it with <code>npm run emulators</code>,
            then seed with <code>npm run seed</code>.
          </p>
        </div>
      )}

      {!loadError && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there is no equipment to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && sites.length > 0 && assets.length === 0 && (
        <div className="mt-6">
          <Empty
            title="Nothing on the register yet"
            body="Add the extinguishers, AEDs and fire alarm devices at your sites. Each one needs a serial number, where it is, and when it is next due."
          />
        </div>
      )}

      {assets.length > 0 && (
        <>
          <section className="mt-6" aria-labelledby="due-summary">
            <h2
              id="due-summary"
              className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]"
            >
              Service status
            </h2>
            <ul className="mt-3 flex flex-wrap gap-2">
              {DUE_LEVELS.map((level) => (
                <li key={level}>
                  <DueBadge level={level}>
                    {summary[level]} {DUE_LEVEL_LABELS[level].toLowerCase()}
                  </DueBadge>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-[var(--color-ink-muted)]">
              “Due soon” means within {DUE_SOON_DAYS} days, counting today. “No date set” is not
              the same as compliant — nothing is scheduled, so nobody will be told to service it.
            </p>
          </section>

          {EQUIPMENT_KINDS.map((kind) => (
            <KindTable
              key={kind}
              kind={kind}
              principal={principal}
              assets={assets.filter((a) => a.kind === kind)}
              siteName={siteName}
              dateAt={dateAt}
            />
          ))}

          <UnrecognisedKinds assets={assets} />
        </>
      )}
    </Shell>
  )
}

const targetOf = (site: Site) => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

/**
 * Counts per due level, each asset judged against its OWN site's date.
 *
 * Grouped by date and summed, rather than one call with a single "today": a
 * listing can span timezones, and using one date for all of them would misjudge
 * the boundary for every site except the server's own.
 */
function summarise(
  assets: readonly EquipmentAsset[],
  dateAt: (siteId: string) => string,
): Readonly<Record<DueLevel, number>> {
  const counts: Record<DueLevel, number> = { overdue: 0, due_soon: 0, unknown: 0, ok: 0 }
  for (const [date, group] of groupByDate(assets, dateAt)) {
    const partial = dueSummary(group, date)
    for (const level of DUE_LEVELS) counts[level] += partial[level]
  }
  return counts
}

function groupByDate(
  assets: readonly EquipmentAsset[],
  dateAt: (siteId: string) => string,
): Map<string, EquipmentAsset[]> {
  const groups = new Map<string, EquipmentAsset[]>()
  for (const asset of assets) {
    const date = dateAt(asset.siteId)
    groups.set(date, [...(groups.get(date) ?? []), asset])
  }
  return groups
}

function KindTable({
  kind,
  principal,
  assets,
  siteName,
  dateAt,
}: {
  readonly kind: EquipmentKind
  readonly principal: Principal
  readonly assets: readonly EquipmentAsset[]
  readonly siteName: Map<string, string>
  readonly dateAt: (siteId: string) => string
}) {
  if (assets.length === 0) return null

  // Worst first, then by serial for a stable order. Ranked with the domain's own
  // DUE_LEVEL_RANK rather than sortEquipmentByUrgency, because that helper takes ONE date
  // and a single table can hold assets in different timezones — each row has to be
  // judged against its own site's date.
  const rows = assets
    .map((asset) => ({ asset, date: dateAt(asset.siteId) }))
    .sort(
      (a, b) =>
        DUE_LEVEL_RANK[dueState(a.asset, a.date).worst] -
          DUE_LEVEL_RANK[dueState(b.asset, b.date).worst] ||
        a.asset.serialNo.localeCompare(b.asset.serialNo),
    )

  return (
    <section className="mt-8">
      <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]">
        {kind} <span className="font-mono normal-case">({assets.length})</span>
      </h2>
      {/* Wide tables scroll inside their own container so the page body never
          scrolls horizontally on a phone. */}
      <div className="mt-3 overflow-x-auto rounded-lg border border-[var(--color-border)]">
        <table className="w-full min-w-[52rem] text-sm">
          <caption className="sr-only">
            {kind} assets, worst service state first. Each row states its due state in words.
          </caption>
          <thead className="bg-[var(--color-surface-muted)] text-left">
            <tr>
              <Th>Serial</Th>
              <Th>Site</Th>
              <Th>Where</Th>
              <Th>Service due</Th>
              <Th>Status</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ asset, date }) => {
              const state = dueState(asset, date)
              const editable = canUpdateEquipment(
                principal,
                equipmentTarget(asset),
                equipmentTarget(asset),
              )
              return (
                <tr key={asset.id} className="border-t border-[var(--color-border)]">
                  <Td>
                    <span className="font-mono text-xs">{asset.serialNo}</span>
                    <span className="mt-1 block">
                      <DueBadge level={state.worst} />
                    </span>
                  </Td>
                  <Td>{siteName.get(asset.siteId) ?? asset.siteId}</Td>
                  <Td>
                    <span className="text-[var(--color-ink-muted)]">
                      {asset.locationDetail || '—'}
                    </span>
                  </Td>
                  <Td>
                    <div className="space-y-1">
                      {state.entries.map((entry) => (
                        <DueClock key={entry.key} entry={entry} />
                      ))}
                    </div>
                  </Td>
                  <Td>
                    <StatusPill status={asset.status} />
                    {asset.defects.length > 0 && (
                      <span className="mt-1 block text-xs text-[var(--color-ink-muted)]">
                        {asset.defects.length}{' '}
                        {asset.defects.length === 1 ? 'defect' : 'defects'} logged
                      </span>
                    )}
                  </Td>
                  <Td>
                    {/* Per row, because a Region Admin sees assets they can edit
                        beside ones they cannot — an entity grant crossing into
                        another region, for instance. One blanket check would be
                        wrong for exactly the users the scope model exists for. */}
                    {editable ? (
                      <Link
                        href={`/equipment/${encodeURIComponent(asset.serialNo)}/edit`}
                        className="text-sm underline decoration-dotted"
                      >
                        Edit
                      </Link>
                    ) : (
                      <span className="text-sm text-[var(--color-ink-muted)]">View only</span>
                    )}
                  </Td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/**
 * Assets whose kind is not one of the three.
 *
 * They cannot be grouped or given a due state, and quietly omitting them would
 * mean a record that exists, counts towards the total, and appears nowhere.
 */
function UnrecognisedKinds({ assets }: { readonly assets: readonly EquipmentAsset[] }) {
  const known = new Set<string>(EQUIPMENT_KINDS)
  const strays = assets.filter((a) => !known.has(a.kind))
  if (strays.length === 0) return null

  return (
    <section className="mt-8 rounded-lg border border-[var(--color-severity-high)] p-4">
      <h2 className="text-sm font-medium">Unrecognised asset type</h2>
      <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
        These records carry an asset type this version does not know, so no service clock can be
        computed for them. Their compliance is unknown, not satisfied.
      </p>
      <ul className="mt-2 space-y-1 text-sm">
        {strays.map((asset) => (
          <li key={asset.id} className="font-mono text-xs">
            {asset.serialNo} — {String(asset.kind)}
          </li>
        ))}
      </ul>
    </section>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link href="/" className="text-[var(--color-ink-muted)] hover:underline">
          ← WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-[var(--color-ink-muted)]">{body}</p>
    </div>
  )
}

function StatusPill({ status }: { status: EquipmentAsset['status'] }) {
  const color =
    status === 'active'
      ? 'var(--color-severity-low)'
      : status === 'closed'
        ? 'var(--color-ink-muted)'
        : 'var(--color-severity-medium)'

  return (
    <span className="inline-flex items-center gap-1.5 text-xs" style={{ color }}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: 'currentColor' }} />
      {/* The dot is decorative; the word carries the meaning. */}
      {EQUIPMENT_STATUS_LABELS[status] ?? status}
    </span>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2 font-medium">{children}</th>
}
function Td({ children }: { children: React.ReactNode }) {
  return <td className="px-3 py-2 align-top">{children}</td>
}
