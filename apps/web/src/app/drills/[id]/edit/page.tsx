import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Eye, Flame, Pencil, Scale, Siren, type LucideIcon } from 'lucide-react'
import {
  CriteriaList,
  EvacuationTime,
  FiledOutcomeBadge,
  OutcomeBadge,
  ScheduleBadge,
  ScoreBadge,
} from '@/components/drill-badges'
import { DrillForm } from '@/components/drill-form'
import { StageControl } from '@/components/stage-control'
import { getPrincipal } from '@/server/session'
import {
  DrillNotFound,
  drillFormContext,
  drillSites,
  drillStageContext,
  getDrill,
  todayAtSite,
} from '@/server/drills'
import { updateDrillAction } from '../../actions'
import {
  DRILL_FIRE_SOURCE_LABELS,
  DRILL_MEDICAL_INCIDENT_LABELS,
  canUpdateDrill,
  drillTarget,
  isDrillFireSource,
  isDrillMedicalIncidentType,
  summariseDrill,
  type MockDrill,
  type ModuleSchema,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// One drill: what was measured, whether it met its criteria, and where it is in the
// pipeline.
//
// ── The derived result is shown before the form ──────────────────────────────
//
// Because it is derived from the record, not typed into it. Someone opening a drill
// to add the debrief needs to see what the numbers they already entered add up to —
// and, if it failed, which of the three criteria failed and by how much.
//
// The FILED grade — the reference's Pass | Pass with actions | Fail, plus its protocol
// score — sits in the form below, and its badge sits in the header beside the derived
// one. Both are kept because the record now carries both. Nothing reconciles them:
// the reference happily saved a 20%-scored drill filed as a pass, and this page does
// not refuse that either. What it does is refuse to hide it — the two badges are
// adjacent, differently worded, and the filed one is marked when the measurements
// contradict it.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EditDrillPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id: rawId } = await params
  const id = decodeURIComponent(rawId)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let drill: MockDrill
  try {
    // getDrill answers NotFound rather than Forbidden for a record the caller may not
    // read. Confirming that a drill exists to somebody with no access to that site
    // leaks the shape of another site's programme.
    drill = await getDrill(principal, id)
  } catch (error) {
    if (error instanceof DrillNotFound) notFound()
    throw error
  }

  const target = drillTarget(drill)
  const editable = canUpdateDrill(principal, target, target)

  const [{ schema, siteOptions, userOptions }, sites, stage] = await Promise.all([
    drillFormContext(principal, drill.siteId),
    drillSites(principal),
    drillStageContext(principal, id),
  ])

  const site = sites.find((s) => s.siteId === drill.siteId)
  const today = site ? todayAtSite(site) : new Date().toISOString().slice(0, 10)
  const summary = summariseDrill(drill, today)

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <BackLink />

      <header>
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-600">
            {/* A real emergency is not a drill. The tile says so before the caption
                beneath it does, and it is the first thing on the page. */}
            {drill.eventType === 'Real Emergency' ? (
              <Flame size={22} strokeWidth={1.75} />
            ) : (
              <Siren size={22} strokeWidth={1.75} />
            )}
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">
              <span className="font-mono">{drill.ref}</span> — {drill.drillType}
              {/* The scenario sub-type reads as part of the title rather than as a
                  field below it: "Fire Emergency" and "Fire Emergency — Flammable
                  Liquid / Fuel" are different rehearsals, and the heading is where
                  somebody decides whether this is the record they wanted. */}
              {subtypeLabel(drill) && (
                <span className="text-ink-600"> — {subtypeLabel(drill)}</span>
              )}
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              {site ? `${site.code} — ${site.name}` : drill.siteId} · {drill.region} ·{' '}
              {drill.entity} · {drill.eventType}
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ScheduleBadge schedule={summary.schedule} />
          <OutcomeBadge outcome={summary.outcome} />
          <FiledOutcomeBadge
            outcome={summary.recordedOutcome}
            disagrees={
              summary.outcome.outcome === 'fail' && summary.recordedOutcome.startsWith('Pass')
            }
          />
          <ScoreBadge score={summary.score} />
          <EvacuationTime seconds={summary.evacuationSeconds} target={summary.targetSeconds} />
        </div>
        <p className="mt-2 text-xs text-ink-600">
          Judged against {today}, the current date in this site’s timezone
          {site ? ` (${site.timeZone})` : ''}.
        </p>
      </header>

      <section className="mt-8">
        <SectionHeading icon={Scale}>Result</SectionHeading>
        <p className="mb-3 mt-1 text-xs text-ink-600">
          Worked out from the measurements. Any one failure fails the drill — there is no partial
          pass, because a building that emptied quickly with people unaccounted for has not been
          shown to work. The <strong>Outcome</strong> and <strong>Protocol score</strong> in the
          form below are the grade the site files; they are recorded beside this, not instead of
          it, and nothing forces the two to agree.
        </p>
        <div className="clay-inset p-4">
          <CriteriaList outcome={summary.outcome} />
        </div>
      </section>

      {stage && (
        <div className="mt-8">
          <StageControl
            moduleKey="drills"
            recordId={id}
            currentStage={stage.currentStage}
            workflow={stage.workflow}
            options={stage.options}
            sla={stage.sla}
            history={stage.history}
            canEdit={stage.canEdit}
          />
        </div>
      )}

      {!editable && (
        <div className="clay-inset mt-8 flex items-start gap-3 p-4">
          <Eye size={18} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
          <p className="text-sm text-ink-700">
            You can view <strong>{drill.ref}</strong> but not change it. Recording and editing drills
            is open to Admins, Region and Entity Admins within their scope, and the Site Admin at
            this site. Employees read the programme — they took part in the drill and are entitled to
            see what it found.
          </p>
        </div>
      )}

      {editable && (
        <section className="mt-10">
          <SectionHeading icon={Pencil}>Details</SectionHeading>
          <DrillForm
            action={updateDrillAction.bind(null, id)}
            schema={schema}
            siteOptions={siteOptions}
            userOptions={userOptions}
            initialValues={initialValuesFor(drill, schema)}
            mode="edit"
          />
          <p className="mt-6 text-xs text-ink-600">
            The site cannot be changed. A drill happened where it happened, so moving one elsewhere
            is not an amendment — and it would move the record between scopes. The reference and the
            stage are set by the system: the stage moves through the control above, which keeps its
            history append-only.
          </p>
        </section>
      )}
    </main>
  )
}

/**
 * The scenario sub-type, as a person reads it.
 *
 * The stored value is the reference's id — `flammable-liquid` — and the reference's
 * own label is carried separately in the domain, so this resolves one to the other.
 * A value the domain does not recognise (an org widened the select) renders as itself
 * rather than disappearing: an unfamiliar string in a heading is a question somebody
 * can ask, where a silently dropped one is not.
 */
function subtypeLabel(drill: MockDrill): string {
  if (isDrillFireSource(drill.fireSource)) return DRILL_FIRE_SOURCE_LABELS[drill.fireSource]
  if (isDrillMedicalIncidentType(drill.medicalIncidentType)) {
    return DRILL_MEDICAL_INCIDENT_LABELS[drill.medicalIncidentType]
  }
  return drill.fireSource || drill.medicalIncidentType || ''
}

/**
 * Stored values, keyed the way SchemaForm expects.
 *
 * Only keys the schema actually defines are included, so a field an org has since
 * removed does not arrive as an unknown key on the next save. Nulls are omitted rather
 * than passed through: SchemaForm treats a missing value as "not answered", where a
 * null would render as the string "null" in a text input.
 *
 * `false` and `0` are deliberately KEPT. An unticked assembly-point verification and a
 * headcount of zero are both answers, and dropping them would silently blank a
 * recorded measurement on the next save.
 */
function initialValuesFor(drill: MockDrill, schema: ModuleSchema): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = (drill as unknown as Record<string, unknown>)[field.key]
    if (value === null || value === undefined || value === '') continue
    values[field.key] = value
  }
  return values
}

function BackLink() {
  return (
    <nav className="mb-6 text-sm">
      <Link
        href="/drills"
        className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} aria-hidden />
        Mock Drills
      </Link>
    </nav>
  )
}

function SectionHeading({
  icon: Icon,
  children,
}: {
  readonly icon: LucideIcon
  readonly children: React.ReactNode
}) {
  return (
    <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-600">
      <Icon size={15} className="shrink-0 text-ink-500" />
      {children}
    </h2>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-amber-50 text-amber-600">
          <Siren size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
