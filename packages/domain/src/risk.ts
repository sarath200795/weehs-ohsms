// ─────────────────────────────────────────────────────────────────────────────
// Risk assessment (HIRA) — the hazard register and its likelihood × severity
// matrix.
//
// ── What is here, and what deliberately is not ───────────────────────────────
//
// The CAPTURE FORM is not here. Every field a risk assessment collects — the
// activity, the hazard and its category, who is at risk, the four matrix ratings,
// the controls and the review date — is declared once in schema-defaults.ts and
// rendered by the shared schema form. Writing a second field list here, or a
// second per-field validator, is exactly the duplication the schema engine exists
// to remove: it would be a second thing that can disagree with the database.
//
// What a schema CANNOT express is what this file owns:
//
//   1. The matrix arithmetic and its band boundaries. A band is a judgement a
//      safety committee acts on, so the boundaries are exact and pinned by tests
//      at every edge rather than "roughly right".
//   2. The relationship BETWEEN two pairs of fields — residual must not exceed
//      inherent. A schema validates one field at a time and has no vocabulary for
//      "this number must not be larger than that one".
//   3. Whether a review is overdue, which depends on today's date in the SITE's
//      timezone and therefore cannot be a stored value.
//   4. Who may author a register that a Site Admin may read but not write.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate } from './base'
import { daysUntil as sharedDaysUntil } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import { validateAgainstSchema, type ModuleSchema, type NumberingConfig } from './schema'
import type { FieldError } from './site'

/** The module's collection and schema id, named once so nothing spells it twice. */
export const RISK_MODULE_ID = 'risk'
export const RISK_COLLECTION = 'riskAssessments'

// ── The matrix ───────────────────────────────────────────────────────────────

/**
 * The four matrix inputs, named so validation and the form agree on the set.
 *
 * These are the keys the shipped schema declares as `core` with `min: 1, max: 5`.
 * Listing them here does not re-declare the fields — it names the ones the
 * cross-field rule below has to look at.
 */
export const INHERENT_KEYS = ['inherentLikelihood', 'inherentSeverity'] as const
export const RESIDUAL_KEYS = ['residualLikelihood', 'residualSeverity'] as const
export const MATRIX_KEYS = [...INHERENT_KEYS, ...RESIDUAL_KEYS] as const
export type MatrixKey = (typeof MATRIX_KEYS)[number]

export const MATRIX_MIN = 1
export const MATRIX_MAX = 5

export const RISK_BANDS = ['Low', 'Medium', 'High', 'Critical'] as const
export type RiskBand = (typeof RISK_BANDS)[number]

/**
 * The band boundaries, as data.
 *
 * A 5×5 matrix scores 1–25, and the four bands are contiguous and exhaustive over
 * that range: 1–4 Low, 5–9 Medium, 10–15 High, 16–25 Critical. Written as
 * inclusive upper bounds so the boundaries are legible in one place rather than
 * spread across a chain of comparisons — a band boundary off by one misreports a
 * hazard to the committee that decides whether work continues.
 */
export const RISK_BAND_MAX_SCORE: ReadonlyArray<{ readonly upTo: number; readonly band: RiskBand }> =
  [
    { upTo: 4, band: 'Low' },
    { upTo: 9, band: 'Medium' },
    { upTo: 15, band: 'High' },
    { upTo: 25, band: 'Critical' },
  ]

export interface RiskScore {
  readonly likelihood: number
  readonly severity: number
  /** likelihood × severity, 1–25. */
  readonly score: number
  readonly band: RiskBand
}

/**
 * Is this a usable matrix rating?
 *
 * Integers 1–5 only. The non-obvious rejections are the ones a form can actually
 * produce: `Number('')` is 0, `Number('abc')` is NaN, and a numeric input happily
 * yields 2.5. A 2.5 would multiply to a fractional score that lands in no band,
 * and 0 would score 0 — below the matrix — which reads as "no risk" rather than
 * as "not answered".
 */
export function isMatrixRating(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MATRIX_MIN &&
    value <= MATRIX_MAX
  )
}

/**
 * The band a score falls in, or null when the score is outside the matrix.
 *
 * Null rather than a nearest-band guess: a score of 0 or 30 means the inputs were
 * wrong, and quietly reporting "Low" for a score that cannot exist would hide the
 * fault behind a plausible answer.
 */
export function bandForScore(score: number): RiskBand | null {
  if (!Number.isInteger(score) || score < MATRIX_MIN || score > MATRIX_MAX * MATRIX_MAX) return null
  for (const { upTo, band } of RISK_BAND_MAX_SCORE) {
    if (score <= upTo) return band
  }
  return null
}

/** The full score for a pair of ratings, or null if either is unusable. */
export function riskScore(likelihood: unknown, severity: unknown): RiskScore | null {
  if (!isMatrixRating(likelihood) || !isMatrixRating(severity)) return null
  const score = likelihood * severity
  const band = bandForScore(score)
  // Unreachable given the guards above; kept so `band` is non-null in the result
  // rather than pushing a null check onto every caller that renders a badge.
  if (band === null) return null
  return { likelihood, severity, score, band }
}

/**
 * The band for a likelihood/severity pair, or null if either is out of range.
 *
 * Takes `unknown` rather than `number` on purpose: the values arrive from a form
 * and from stored documents, so "6", 0, 2.5 and NaN are all reachable and all
 * have to be refused here rather than at a cast somewhere upstream.
 */
export function riskBand(likelihood: unknown, severity: unknown): RiskBand | null {
  return riskScore(likelihood, severity)?.band ?? null
}

// ── The record ───────────────────────────────────────────────────────────────

/**
 * One assessed hazard.
 *
 * `siteId`, `region` and `entity` are denormalised onto the record because they
 * are the authorization inputs — see RecordTarget in rbac.ts. A scope decision
 * that needed to resolve the site first would cost a read per row on every list.
 */
export interface RiskAssessment extends BaseDocument {
  /**
   * Narrowed from BaseDocument's `string | null`: a hazard is always assessed at
   * a place. An org-level risk assessment would be reachable by nobody scoped to
   * a site, which presents as the register being empty.
   */
  readonly siteId: string
  readonly region: string
  readonly entity: string

  /** Human-facing reference, and the document id. See `riskRef`. */
  readonly ref: string

  readonly activity: string
  readonly hazard: string
  readonly hazardCategory: string
  readonly whoIsAtRisk: readonly string[]

  readonly inherentLikelihood: number
  readonly inherentSeverity: number
  readonly existingControls: string
  readonly additionalControls: string
  readonly residualLikelihood: number
  readonly residualSeverity: number

  /**
   * When the assessment must be looked at again. Nullable: not every hazard has
   * a review scheduled yet, and a blank date must not read as "due today".
   */
  readonly reviewDueDate: CalendarDate | null

  /** A stage from the module schema's `granularity.workflow`. */
  readonly status: string
}

/** Fields a caller supplies; the rest are stamped by the repository. */
export type RiskAssessmentInput = Omit<
  RiskAssessment,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

export const asRiskTarget = (
  a: Pick<RiskAssessment, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({ siteId: a.siteId, region: a.region, entity: a.entity })

// ── References ───────────────────────────────────────────────────────────────

/**
 * A human-facing reference, used as the document id.
 *
 * Sites use their `code` as the id for the same reason: a natural key means a
 * duplicate create FAILS instead of quietly producing a second record with the
 * same reference on it.
 *
 * ── Why not a sequential counter ─────────────────────────────────────────────
 *
 * `HIRA-0001` reads better, and buying it costs a counter document plus a
 * transaction on every create — a write hotspot per site, and a register that
 * cannot be seeded or imported concurrently. Worse, a counter that is ever
 * rolled back or restored from a backup starts re-issuing references that
 * already exist, and two hazards sharing a reference in an audit is a far worse
 * outcome than an ugly suffix. So the suffix is time-prefixed and random: it
 * sorts chronologically, it never collides, and it needs no coordination.
 *
 * The prefix, the scope and the yearly reset all come from the module schema's
 * `numbering` config, so an org that renames the prefix gets its own.
 */
export function riskRef(
  numbering: NumberingConfig,
  siteId: string,
  today: CalendarDate,
  now: number,
  random: () => number = Math.random,
): string {
  const parts = [numbering.prefix]
  if (numbering.scope === 'site') parts.push(siteId)
  // The year comes from the site's local date, not the server's: a record created
  // at 23:30 in Asia/Kolkata on 31 December belongs to the year the site is in.
  if (numbering.reset === 'yearly') parts.push(today.slice(0, 4))

  const time = Math.max(0, Math.trunc(now)).toString(36).padStart(9, '0')
  const noise = Array.from({ length: 4 }, () => Math.floor(random() * 36).toString(36)).join('')
  parts.push(`${time}${noise}`.toUpperCase())

  return parts.join('-')
}

// ── Cross-field validation ───────────────────────────────────────────────────

/**
 * The rule this module exists to enforce: residual risk may not exceed inherent
 * risk.
 *
 * Controls reduce risk. A residual score ABOVE the inherent one is not a risk
 * judgement, it is a filled-in-wrongly form — almost always the two pairs entered
 * the wrong way round — and storing it corrupts the register: the whole point of
 * recording both is to show what the controls bought, and a negative reduction
 * makes every roll-up of "risk reduced" nonsense.
 *
 * ── Equality is ALLOWED, and that is not a loosening ─────────────────────────
 *
 * residual == inherent is a legitimate, and important, answer: it says the
 * controls in place do not measurably reduce this risk. Forcing a reduction would
 * make the form unsubmittable for an honest assessor and would teach everyone to
 * knock a point off the residual score to get past the validator — which is
 * exactly the dishonest number the rule was supposed to prevent. A register full
 * of unearned reductions is worse than one that admits an ineffective control.
 *
 * ── Why the SCORES are compared, not each rating ─────────────────────────────
 *
 * Requiring residualSeverity <= inherentSeverity as well would be wrong. Controls
 * usually reduce LIKELIHOOD and often cannot touch SEVERITY at all — a fall from
 * height is still fatal with a harness inspection regime in place. The product is
 * what the matrix means, so the product is what is compared.
 */
export function residualExceedsInherent(
  values: Readonly<Record<string, unknown>>,
): { readonly inherent: RiskScore; readonly residual: RiskScore } | null {
  const inherent = riskScore(values['inherentLikelihood'], values['inherentSeverity'])
  const residual = riskScore(values['residualLikelihood'], values['residualSeverity'])
  // Either pair unusable means there is nothing meaningful to compare. The
  // per-rating errors say so already; adding "residual exceeds inherent" on top of
  // "likelihood must be at least 1" would be noise pointing at the wrong problem.
  if (!inherent || !residual) return null
  return residual.score > inherent.score ? { inherent, residual } : null
}

/**
 * Cross-field errors, layered ON TOP of validateAgainstSchema.
 *
 * `alreadyInvalid` carries the fields the schema validator already rejected, so a
 * field never collects two messages about the same value. The schema validator
 * owns type, requiredness and range; this owns integrality and the relationship
 * between the pairs.
 */
export function riskCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  alreadyInvalid: ReadonlySet<string> = new Set(),
): FieldError[] {
  const errors: FieldError[] = []

  for (const key of MATRIX_KEYS) {
    if (alreadyInvalid.has(key)) continue
    if (isMatrixRating(values[key])) continue
    errors.push({
      field: key,
      // The range is stated because the schema's own min/max message does not
      // reach here when the value is, say, 2.5 — which passes min and max.
      message: `Rate this from ${MATRIX_MIN} to ${MATRIX_MAX} as a whole number.`,
    })
  }

  const excess = residualExceedsInherent(values)
  if (excess) {
    const message =
      `Residual risk (${excess.residual.score}, ${excess.residual.band}) cannot be higher than ` +
      `inherent risk (${excess.inherent.score}, ${excess.inherent.band}). Controls reduce risk, ` +
      `so this usually means the before-controls and after-controls ratings are the wrong way ` +
      `round. Equal scores are fine — they say the controls do not measurably reduce this risk.`
    // Reported against BOTH residual inputs. The assessor can correct either one,
    // and a message beside only one of two adjacent fields reads as though the
    // other is accepted.
    for (const key of RESIDUAL_KEYS) {
      if (!alreadyInvalid.has(key)) errors.push({ field: key, message })
    }
  }

  return errors
}

/**
 * Validate a submitted risk assessment.
 *
 * One entry point, two layers: the schema decides what the fields are and
 * validates each one; this file adds what a schema cannot say. Callers use this
 * rather than calling `validateAgainstSchema` themselves, so no write path can
 * skip the residual rule.
 */
export function validateRiskAssessment(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
): FieldError[] {
  const errors = [...validateAgainstSchema(schema, values)]
  const invalid = new Set(errors.map((e) => e.field))
  errors.push(...riskCrossFieldErrors(values, invalid))
  return errors
}

// ── Review dates ─────────────────────────────────────────────────────────────

export const REVIEW_STATES = ['not_scheduled', 'overdue', 'due_soon', 'scheduled'] as const
export type ReviewState = (typeof REVIEW_STATES)[number]

/** Default window for "coming up", in days. A month of notice to arrange one. */
export const REVIEW_DUE_SOON_DAYS = 30

/**
 * A calendar date as a whole number of days, or null if it is not a real date.
 *
 * Parsed by hand rather than through `new Date(string)`, which accepts a great
 * deal of nonsense and interprets a bare `YYYY-MM-DD` as UTC in some runtimes and
 * local in others — a one-day error in exactly the calculation that decides
 * whether a review is late.
 */

/**
 * Days from `today` until `due`. Negative when it has passed, null when either
 * date is unusable.
 */
const daysUntil = sharedDaysUntil

/**
 * Where a review stands, computed from the dates — never stored.
 *
 * ── Why this is not a flag on the document ───────────────────────────────────
 *
 * A stored `reviewOverdue` boolean needs a scheduled job to keep it true, and the
 * day that job fails to run every assessment in the register reads as in-date.
 * That failure is silent and it points the wrong way: the dashboard says the
 * estate is compliant. Comparing two dates costs nothing and cannot go stale.
 *
 * `today` is passed in rather than read from the clock here, because which day it
 * is depends on the SITE's timezone. A server in UTC serving a site in
 * Asia/Kolkata disagrees with that site about the date for five and a half hours
 * a day — long enough to mark a review due today as overdue since 18:30
 * yesterday. Callers get it from `Clock.today(site.timeZone)`; see
 * packages/adapters-firebase/src/clock.ts.
 */
export function reviewState(
  reviewDueDate: string | null,
  today: CalendarDate,
  dueSoonWithinDays: number = REVIEW_DUE_SOON_DAYS,
): ReviewState {
  const days = daysUntil(reviewDueDate, today)
  // An absent or unreadable date is 'not_scheduled', not 'overdue'. Claiming a
  // hazard is overdue because its date field is blank would fill the register
  // with red rows nobody can clear.
  if (days === null) return 'not_scheduled'
  if (days < 0) return 'overdue'
  if (days <= dueSoonWithinDays) return 'due_soon'
  return 'scheduled'
}

/** Convenience over `reviewState`, for callers that only need the red flag. */
export function isReviewOverdue(
  assessment: Pick<RiskAssessment, 'reviewDueDate'>,
  today: CalendarDate,
): boolean {
  return reviewState(assessment.reviewDueDate, today) === 'overdue'
}

// ── The list view model ──────────────────────────────────────────────────────

/**
 * What a register row needs, derived once.
 *
 * Built in the domain rather than in the page so the derivation — the two bands,
 * the reduction, the review state — is unit-tested without a renderer, and so a
 * second surface (an export, an API response) cannot compute it differently.
 */
export interface RiskSummary {
  readonly id: string
  readonly ref: string
  readonly activity: string
  readonly hazard: string
  readonly hazardCategory: string
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly status: string
  readonly inherent: RiskScore | null
  readonly residual: RiskScore | null
  /**
   * How much the controls bought, in matrix points. Null when either pair is
   * unusable — showing "0 reduction" for an unreadable record would be a claim
   * about the controls rather than about the data.
   */
  readonly reduction: number | null
  readonly reviewDueDate: CalendarDate | null
  readonly review: ReviewState
  readonly reviewInDays: number | null
}

export function summariseRisk(assessment: RiskAssessment, today: CalendarDate): RiskSummary {
  const inherent = riskScore(assessment.inherentLikelihood, assessment.inherentSeverity)
  const residual = riskScore(assessment.residualLikelihood, assessment.residualSeverity)

  return {
    id: assessment.id,
    ref: assessment.ref,
    activity: assessment.activity,
    hazard: assessment.hazard,
    hazardCategory: assessment.hazardCategory,
    siteId: assessment.siteId,
    region: assessment.region,
    entity: assessment.entity,
    status: assessment.status,
    inherent,
    residual,
    reduction: inherent && residual ? inherent.score - residual.score : null,
    reviewDueDate: assessment.reviewDueDate,
    review: reviewState(assessment.reviewDueDate, today),
    reviewInDays: daysUntil(assessment.reviewDueDate, today),
  }
}

/**
 * Worst first.
 *
 * A hazard register sorted by reference is a filing cabinet; sorted by residual
 * risk it is a work list. An overdue review breaks the tie because an unreviewed
 * High is less trustworthy than a reviewed one — its score is the older judgement.
 * `ref` breaks the remaining ties so the order is stable across renders; an
 * unstable list reads as data changing when it has not.
 */
export function compareRiskUrgency(a: RiskSummary, b: RiskSummary): number {
  const score = (s: RiskSummary) => s.residual?.score ?? -1
  const overdue = (s: RiskSummary) => (s.review === 'overdue' ? 1 : 0)
  return (
    score(b) - score(a) || overdue(b) - overdue(a) || a.ref.localeCompare(b.ref)
  )
}

export function sortRiskByUrgency(rows: readonly RiskSummary[]): RiskSummary[] {
  return [...rows].sort(compareRiskUrgency)
}

/** Register-level counts, for the list header. */
export interface RiskRegisterStats {
  readonly total: number
  readonly byResidualBand: Readonly<Record<RiskBand, number>>
  readonly reviewsOverdue: number
  readonly reviewsDueSoon: number
  readonly reviewsNotScheduled: number
}

export function summariseRegister(rows: readonly RiskSummary[]): RiskRegisterStats {
  const byResidualBand = { Low: 0, Medium: 0, High: 0, Critical: 0 } as Record<RiskBand, number>
  for (const row of rows) {
    if (row.residual) byResidualBand[row.residual.band] += 1
  }
  return {
    total: rows.length,
    byResidualBand,
    reviewsOverdue: rows.filter((r) => r.review === 'overdue').length,
    reviewsDueSoon: rows.filter((r) => r.review === 'due_soon').length,
    reviewsNotScheduled: rows.filter((r) => r.review === 'not_scheduled').length,
  }
}

// ── Authority ────────────────────────────────────────────────────────────────
//
// ── The one thing about this module that surprises people ─────────────────────
//
// A SITE ADMIN MAY READ AND EXPORT THE RISK REGISTER BUT NOT WRITE IT.
//
// That is already decided in rbac.ts: SITE_ADMIN_WRITABLE excludes 'risk', so
// `create:risk` and `edit:risk` are simply absent from a site admin's permission
// set while `view:risk` and `export:risk` are present. The helpers below add no
// policy of their own — they exist so a caller cannot accidentally ask a
// narrower question (e.g. checking only `view:risk` before a write) and so the
// reasoning has one home that a change to rules/45-risk.rules will find.
//
// The reason it is worth stating twice: a risk assessment is the document that
// authorises work to proceed. Downgrading a residual score from Critical to
// Medium removes the control regime that a site was told to operate under, and
// the person under most pressure to make that number smaller is the person
// running the site. So authorship sits with the roles above them, and the site
// admin — who needs the register daily to actually run the controls — keeps full
// read and export.

export function canViewRisk(principal: Principal, target: RecordTarget): boolean {
  return can(principal, 'view:risk', target)
}

export function canExportRisk(principal: Principal, target: RecordTarget): boolean {
  return can(principal, 'export:risk', target)
}

export function canCreateRiskAssessment(principal: Principal, target: RecordTarget): boolean {
  return can(principal, 'create:risk', target)
}

/**
 * May this principal edit this assessment, as it stands and as it would be?
 *
 * Both placements, for the same reason as `canUpdateSite`: checking only the
 * incoming one would let a North Region Admin move a South assessment into their
 * own scope, and checking only the existing one would let them push one of theirs
 * out of anyone else's oversight. In practice the security rules also freeze
 * `siteId`, so a move is impossible rather than merely refused — this is the gate
 * and that is the defence in depth.
 */
export function canUpdateRiskAssessment(
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean {
  return can(principal, 'edit:risk', existing) && can(principal, 'edit:risk', incoming)
}

/**
 * May this principal remove an assessment?
 *
 * Removal is a soft delete and nothing else. A hazard that was assessed and then
 * hard-deleted leaves an audit with a hole in it exactly where an investigator
 * would look, so no code path and no security rule permits a destructive delete —
 * `Repository.purge` is reachable only from retention jobs.
 */
export function canDeleteRiskAssessment(principal: Principal, target: RecordTarget): boolean {
  return can(principal, 'delete:risk', target)
}
