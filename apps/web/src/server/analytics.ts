import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  ORG_WIDE,
  can,
  computeRollup,
  findingSummary,
  summariseDrill,
  summariseRisk,
  orgRollupKey,
  reconcile,
  rollupFreshness,
  siteRollupKey,
  type AnalyticsPeriod,
  type AnalyticsRollup,
  type ActionFact,
  type CalendarDate,
  type CameraHealth,
  type Exposure,
  type IncidentFact,
  type InjuryFact,
  type MockDrill,
  type ReviewableDocument,
  type RiskAssessment,
  type ServiceableAsset,
  type TrainingRequirementFact,
  type Principal,
  type ReconciliationReport,
  type RollupFreshness,
  type RollupInput,
  type Site,
} from '@weehs/domain'
import { isIn, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Analytics: reading rollups, recomputing them, and detecting drift.
//
// ── Why this file reads records at all, given "precomputed rollups" ───────────
//
// Two callers need the source records, for opposite reasons. The recomputation writes
// the rollup; the reconciler recomputes it and compares. They deliberately share ONE
// code path — `gatherFacts` below feeds `computeRollup` in both cases — because a
// reconciler with its own implementation of the formulas would report that the two
// implementations disagree, not that the stored figure is wrong. That is a subtly
// useless alert, and it is the usual way drift detection ends up ignored.
//
// The dashboard itself reads only the stored rollup. Fanning in over every incident at
// page load is what rollups exist to avoid.
//
// ── What analytics can and cannot see ────────────────────────────────────────
//
// Only the plain projection of each record. Narratives, clinical detail and identities
// are sealed, so no metric here can depend on them — that constraint is baked into the
// `*Fact` types in packages/domain/src/analytics.ts, which simply have no field for
// them. If a metric needs one, it is a client-side feature over decrypted records, or
// it does not exist.
// ─────────────────────────────────────────────────────────────────────────────

const ROLLUP_COLLECTION = 'analyticsRollups'
const FACT_LIMIT = 5000

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

/** Stored shape: the rollup itself plus the id, which is the rollup key. */
interface StoredRollup extends AnalyticsRollup {
  readonly id: string
  readonly deletedAt?: string | null
}

export interface DashboardView {
  readonly rollup: AnalyticsRollup | null
  readonly freshness: RollupFreshness
  readonly scope: 'org' | 'site'
  readonly siteId: string | null
  readonly sites: readonly Site[]
  /**
   * Whether the fact reads hit their limit while recomputing.
   *
   * Surfaced rather than swallowed: a rollup computed from a truncated set is a wrong
   * rollup that looks exactly like a right one.
   */
  readonly truncated: boolean
}

/**
 * The dashboard, from the stored rollup only.
 *
 * A missing rollup is a legitimate state — nothing has recomputed yet — and is reported
 * as `unknown` freshness rather than as an error or, worse, as zeroes. A screen of
 * zeroes is indistinguishable from a genuinely incident-free month, which is the one
 * reading that must never be produced by accident.
 */
export async function dashboard(
  principal: Principal,
  siteId: string | null = null,
): Promise<DashboardView> {
  if (!can(principal, 'view:analytics', ORG_WIDE) && !hasScopedAnalytics(principal)) {
    throw new ForbiddenError('view:analytics')
  }

  const sites = await listAccessibleSites(principal)

  // A site-scoped viewer must not be able to read the org rollup by omitting the
  // parameter: the org figure aggregates sites they cannot see.
  const orgWide = can(principal, 'view:analytics', ORG_WIDE)
  const effectiveSite = siteId ?? (orgWide ? null : (sites[0]?.siteId ?? null))

  if (effectiveSite !== null && !sites.some((s) => s.siteId === effectiveSite)) {
    throw new ForbiddenError('view:analytics')
  }
  if (effectiveSite === null && !orgWide) throw new ForbiddenError('view:analytics')

  const key = effectiveSite === null ? orgRollupKey : siteRollupKey(effectiveSite)
  const stored = await repoFor(principal).get<StoredRollup>(ROLLUP_COLLECTION, key)

  const clock = createClock()
  const today = new Date(clock.now()).toISOString().slice(0, 10)

  return {
    rollup: stored && !stored.deletedAt ? stored : null,
    freshness: rollupFreshness(stored?.meta ?? null, today),
    scope: effectiveSite === null ? 'org' : 'site',
    siteId: effectiveSite,
    sites,
    truncated: false,
  }
}

function hasScopedAnalytics(principal: Principal): boolean {
  return principal.assignments.some((a) =>
    can(principal, 'view:analytics', {
      siteId: a.scopeId ?? '',
      region: a.scopeId ?? '',
      entity: a.scopeId ?? '',
    }),
  )
}

// ── Recomputation ────────────────────────────────────────────────────────────

interface GatheredFacts {
  readonly input: Omit<RollupInput, 'key' | 'period' | 'computedAt' | 'today' | 'exposure'>
  readonly truncated: boolean
}

/**
 * Read every record the rollup is computed from, and reduce each to its fact shape.
 *
 * ── Why each module's own summariser is called ────────────────────────────────
 *
 * Several of these shapes are DERIVED, not stored. A `DrillSummary` carries a schedule
 * state and an outcome report; a `RiskSummary` carries a residual band. Rebuilding them
 * from raw documents here would be a second implementation of each module's rules, and
 * the two would drift — at which point the dashboard and the module's own list screen
 * disagree about the same record, with no way to tell which is right.
 *
 * So the module owns its summary and analytics consumes it. That is the same principle
 * as the reconciler sharing `computeRollup` rather than reimplementing the formulas.
 *
 * The `*Fact` types that ARE constructed here (incidents, injuries, actions, training)
 * are flat projections with no derived state, and each field is narrowed explicitly
 * rather than cast: a renamed field then shows up as a compile error or a deliberate
 * default, instead of arriving as `undefined` and becoming a zero in a safety metric.
 */
async function gatherFacts(
  principal: Principal,
  siteIds: readonly string[] | null,
  today: CalendarDate,
): Promise<GatheredFacts> {
  const repo = repoFor(principal)
  let truncated = false

  const read = async (collection: string): Promise<Record<string, unknown>[]> => {
    const page = await repo.query<Record<string, unknown>>(collection, {
      limit: FACT_LIMIT,
      ...(siteIds && siteIds.length > 0 ? { where: [isIn('siteId', [...siteIds])] } : {}),
    })
    if (page.rows.length >= FACT_LIMIT) truncated = true
    return [...page.rows]
  }

  const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
  const bool = (v: unknown): boolean => v === true
  const nStr = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  const nNum = (v: unknown): number | null => (typeof v === 'number' ? v : null)

  const [
    incidentRows,
    injuryRows,
    actionRows,
    equipmentRows,
    drillRows,
    trainingRows,
    riskRows,
    documentRows,
    findingRows,
    cameraRows,
  ] = await Promise.all([
    read('incidents'),
    read('injuries'),
    read('actions'),
    read('equipment'),
    read('mockDrills'),
    read('trainingRecords'),
    read('riskAssessments'),
    read('documents'),
    read('auditFindings'),
    read('cctvCameras'),
  ])

  // Injuries need their parent incident's occurrence and classification: an injury row
  // carries neither, and both decide which month it lands in and whether it is
  // recordable. Indexed once rather than searched per row.
  const incidentById = new Map(incidentRows.map((r) => [str(r['id']), r]))

  const incidents: IncidentFact[] = incidentRows.map((r) => ({
    id: str(r['id']),
    siteId: str(r['siteId']),
    classification: str(r['classification']),
    severity: str(r['severity']),
    hseCategory: str(r['hseCategory']),
    occurredAt: str(r['occurredAt']),
    reportable: bool(r['reportable']),
    notifiedAt: nStr(r['notifiedAt']),
    status: str(r['status']),
    // closedAt only — the stage history stays on the record. closedAtOf() in the
    // domain derives closure from it where needed, and copying the whole history into
    // a fact would put workflow detail into an aggregate that has no use for it.
    closedAt: nStr(r['closedAt']),
  }))

  const injuries: InjuryFact[] = injuryRows.map((r) => {
    const parent = incidentById.get(str(r['incidentId']))
    return {
      id: str(r['id']),
      incidentId: str(r['incidentId']),
      siteId: str(r['siteId'], str(parent?.['siteId'])),
      occurredAt: str(parent?.['occurredAt'], str(r['occurredAt'])),
      classification: str(parent?.['classification'], str(r['classification'])),
      bodyPartCategory: str(r['bodyPartCategory']),
      injuryType: str(r['injuryType']),
      personKind: str(r['personKind']),
      // Null, not zero. "Not yet recorded" and "was able to work" are different facts,
      // and averaging the second over the first understates severity.
      lostDays: nNum(r['lostDays']),
    }
  })

  const actions: ActionFact[] = actionRows.map((r) => ({
    id: str(r['id']),
    siteId: nStr(r['siteId']),
    status: str(r['status'], 'open') as ActionFact['status'],
    dueDate: nStr(r['dueDate']),
    raisedAt: nStr(r['createdAt']),
    closedAt: nStr(r['closedAt']),
  }))

  const training: TrainingRequirementFact[] = trainingRows.map((r) => ({
    // The employee's uid. Two records for the same person and course collapse to one
    // requirement through this. It is plain rather than a blind-index digest because
    // the training module now binds a record to a real member — the person's NAME is
    // what stays sealed, and this never joins to it here.
    personKey: str(r['employeeUid'], str(r['personKey'])),
    courseId: str(r['courseId']),
    siteId: str(r['siteId']),
    // The course's category, snapshotted onto the record. It replaces the
    // `jobFunction` this map used to read, which no training write path fills.
    category: str(r['category']),
    expiresOn: nStr(r['expiresOn']),
  }))

  return {
    truncated,
    input: {
      incidents,
      injuries,
      actions,
      training,

      // Derived shapes: the owning module builds them.
      drills: drillRows.map((r) => summariseDrill(r as unknown as MockDrill, today)),
      risks: riskRows.map((r) => summariseRisk(r as unknown as RiskAssessment, today)),
      findings: findingRows.map((r) => findingSummary(r)),

      // Flat picks off the stored document — no derived state, so no summariser exists
      // and none is needed.
      equipment: equipmentRows as unknown as readonly ServiceableAsset[],
      documents: documentRows as unknown as readonly ReviewableDocument[],
      cameras: cameraRows as unknown as readonly CameraHealth[],
    },
  }
}

export interface RecomputeResult {
  readonly key: string
  readonly rollup: AnalyticsRollup
  readonly truncated: boolean
}

/**
 * Recompute and store one rollup.
 *
 * Org-wide authority only. A rollup is written for everyone to read, so a site-scoped
 * caller producing one would be publishing a figure over records they cannot see.
 */
export async function recomputeRollup(
  principal: Principal,
  options: {
    readonly siteId?: string | null
    readonly period: AnalyticsPeriod
    readonly exposure: Exposure
  },
): Promise<RecomputeResult> {
  if (!can(principal, 'edit:org_settings', ORG_WIDE)) {
    throw new ForbiddenError('edit:org_settings')
  }

  const clock = createClock()
  const computedAt = new Date(clock.now()).toISOString()
  const today = computedAt.slice(0, 10)

  const siteId = options.siteId ?? null
  const key = siteId === null ? orgRollupKey : siteRollupKey(siteId)

  const { input, truncated } = await gatherFacts(
    principal,
    siteId === null ? null : [siteId],
    today,
  )

  const rollup = computeRollup({
    key,
    period: options.period,
    computedAt,
    today,
    exposure: options.exposure,
    ...input,
  })

  const repo = repoFor(principal)
  const existing = await repo.get<StoredRollup>(ROLLUP_COLLECTION, key)
  if (existing) await repo.update<Record<string, unknown>>(ROLLUP_COLLECTION, key, { ...rollup })
  else await repo.create<Record<string, unknown>>(ROLLUP_COLLECTION, { ...rollup }, key)

  return { key, rollup, truncated }
}

export interface ReconcileResult extends ReconciliationReport {
  readonly truncated: boolean
}

/**
 * Recompute WITHOUT storing, and report how far the stored figures have drifted.
 *
 * ── Why this exists at all ───────────────────────────────────────────────────
 *
 * Precomputed rollups fail silently. A trigger that missed an event, a record edited
 * after the fact, a recomputation that died halfway — each leaves the dashboard
 * confidently showing a number that is no longer true, and unlike a crash it produces
 * no signal whatsoever. A safety metric that is quietly wrong is worse than one that is
 * obviously missing, because somebody will make a decision on it.
 */
export async function reconcileRollup(
  principal: Principal,
  options: {
    readonly siteId?: string | null
    readonly period: AnalyticsPeriod
    readonly exposure: Exposure
  },
): Promise<ReconcileResult> {
  if (!can(principal, 'edit:org_settings', ORG_WIDE)) {
    throw new ForbiddenError('edit:org_settings')
  }

  const clock = createClock()
  const computedAt = new Date(clock.now()).toISOString()
  const siteId = options.siteId ?? null
  const key = siteId === null ? orgRollupKey : siteRollupKey(siteId)

  const [{ input, truncated }, stored] = await Promise.all([
    gatherFacts(principal, siteId === null ? null : [siteId], computedAt.slice(0, 10)),
    repoFor(principal).get<StoredRollup>(ROLLUP_COLLECTION, key),
  ])

  const recomputed = computeRollup({
    key,
    period: options.period,
    computedAt,
    today: computedAt.slice(0, 10),
    exposure: options.exposure,
    ...input,
  })

  return { ...reconcile(stored ?? null, recomputed), truncated }
}
