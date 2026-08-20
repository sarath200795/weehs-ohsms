// ─────────────────────────────────────────────────────────────────────────────
// Analytics — the formulas, and nothing else.
//
// ── The constraint that shapes this whole file ───────────────────────────────
//
// Encrypted fields are OPAQUE to the server. Not "awkward to read" — unreadable,
// because the key is never wrapped to any server-side principal. So no metric here
// may depend on one, and the plain/sealed split in schema-defaults.ts exists
// precisely to make that possible: `classification`, `severity`, `occurredAt`,
// `siteId`, `bodyPartCategory`, `injuryType` and `lostDays` are PLAIN so that
// LTIFR, severity rate and the injury breakdowns can be computed; the injured
// person's name, id, clinical detail and every free-text narrative are sealed and
// simply are not inputs to anything below.
//
// Where a person-level metric is genuinely needed, the caller supplies an OPAQUE
// grouping key (`personKey`) — in practice the blind-index digest that already sits
// beside the sealed identifier. It de-duplicates without identifying, which is the
// only shape a person-level metric can legitimately take here.
//
// ── Pure, and takes its denominators explicitly ──────────────────────────────
//
// Nothing in this file reads a clock, a database or an environment. `today` and
// `now` are parameters for the same reason they are everywhere else in the domain:
// "overdue" depends on the SITE's timezone, and a date-boundary bug is untestable
// once a function reads the clock itself.
//
// Exposure — hours worked and headcount — is an EXPLICIT input with no default. A
// frequency rate whose denominator was assumed is not an approximate rate, it is a
// wrong number with a plausible magnitude, and it is the number a regulator reads.
// There is deliberately no `hoursWorked = headcount * 2000` convenience anywhere
// below.
//
// ── Rollups, and the drift that comes with them ──────────────────────────────
//
// A dashboard that fans out over incidents, injuries, actions, equipment, drills,
// training, risk, documents, findings and cameras on every page load is a cost
// incident. So these results are computed once and stored. The failure mode that
// buys is SILENT DRIFT: the stored figure and the source disagree and nothing says
// so. `reconcile` exists for that, and `RollupMeta.computedAt` exists so a screen
// can never present a stale rollup as a live count.
// ─────────────────────────────────────────────────────────────────────────────

import type { CalendarDate, Instant } from './base'
import { calendarDateOf, dayNumber, daysBetween } from './base'
import type { Staged } from './workflow'

import { notificationStatus, requiresInjuryRecord } from './incident'

import type { ActionBucket, ActionStatus } from './action'
import { summariseActions, type ActionSummary } from './action'

import type { DueLevel, EquipmentAsset } from './equipment'
import { dueState } from './equipment'

import type { RiskBand, RiskSummary } from './risk'
import { MATRIX_MAX, MATRIX_MIN, bandForScore } from './risk'

import type { DrillSummary, DrillProgrammeStats } from './drill'
import { summariseDrillProgramme } from './drill'

import type { CertificationInputs, CertificationState } from './training'
import { certificationState, isCertified } from './training'

import type { DocumentReviewState, ReviewableDocument } from './document'
import { documentReviewStatus } from './document'

import type { FindingSeverity, FindingState, FindingSummary, FindingType } from './audit-finding'
import {
  FINDING_SEVERITIES,
  FINDING_TYPES,
  findingState,
  responseStatus,
} from './audit-finding'

import type { CameraEstateSummary, CameraHealth, RecorderOutage } from './cctv'
import { cameraEstateSummary } from './cctv'

// ─────────────────────────────────────────────────────────────────────────────
// Rates
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The multiplier a frequency rate is expressed over.
 *
 * Both are in use and they differ by a factor of five, so the basis travels WITH
 * every rate rather than being implied by the metric's name. A dashboard that
 * shows "LTIFR 3.1" without saying over what is showing a number nobody can check.
 *
 *   · `osha_200k` — 200,000 hours, i.e. per 100 full-time workers per year.
 *     What OSHA's recordable-incident rate is defined over, so TRIR uses it.
 *   · `per_million_hours` — 1,000,000 hours. The conventional basis for LTIFR and
 *     severity rate outside the United States, and what most ISO 45001 reporting
 *     packs expect.
 */
export const RATE_BASES = {
  osha_200k: 200_000,
  per_million_hours: 1_000_000,
} as const

export type RateBasisKey = keyof typeof RATE_BASES

/** Why a rate could not be produced. Null when it could. */
export type RateUnavailable = 'no_hours' | 'unusable_hours'

/**
 * A rate, with everything needed to audit it.
 *
 * `value` is null rather than Infinity or NaN when the denominator is unusable.
 * Both of those render on a dashboard — "Infinity" and "NaN" are what a manager
 * would actually see — and both read as a catastrophic safety record rather than
 * as a missing timesheet. Null forces the caller to say "not available", which is
 * the truth.
 */
export interface Rate {
  readonly value: number | null
  readonly numerator: number
  /** Hours worked in the window. */
  readonly denominator: number
  readonly basis: number
  readonly unavailable: RateUnavailable | null
}

/** Two decimal places. Safety rates are quoted to 2dp; more is false precision. */
const round2 = (value: number): number => Math.round(value * 100) / 100

export function rateOf(numerator: number, hoursWorked: number, basis: number): Rate {
  const shell = { numerator, denominator: hoursWorked, basis } as const

  if (!Number.isFinite(hoursWorked) || hoursWorked < 0 || !Number.isFinite(numerator)) {
    return { ...shell, value: null, unavailable: 'unusable_hours' }
  }
  // Zero hours is the ordinary case for a site that has not reported a timesheet
  // yet, and it is distinct from a corrupt figure — the fix is different, so the
  // reason is different.
  if (hoursWorked === 0) return { ...shell, value: null, unavailable: 'no_hours' }

  return { ...shell, value: round2((numerator * basis) / hoursWorked), unavailable: null }
}

/**
 * A percentage, or null when there is nothing to take a percentage of.
 *
 * Zero out of zero is NOT 100%. "Every required certificate is in date" and "no
 * certificate is required" are different statements, and a compliance tile that
 * shows a green 100% for an unconfigured site is the single most misleading thing
 * this module could print.
 */
export function percentOf(part: number, whole: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null
  return round2((part / whole) * 100)
}

// ─────────────────────────────────────────────────────────────────────────────
// Exposure — the denominators, supplied, never inferred
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What the organisation was exposed to over the window.
 *
 * `hoursWorked` is actual hours from payroll or a timesheet system. `headcount` is
 * the average number of people at risk, and is carried separately because it is
 * the denominator for per-capita figures (training compliance is expressed against
 * REQUIREMENTS, not headcount — see TrainingRollup — but drill participation and
 * per-capita comparisons need it).
 *
 * Both are required. See the file header for why there is no default.
 */
export interface Exposure {
  readonly hoursWorked: number
  readonly headcount: number
}

export interface AnalyticsPeriod {
  readonly from: CalendarDate
  readonly to: CalendarDate
}

// ─────────────────────────────────────────────────────────────────────────────
// Facts — the PLAIN projection of each record that analytics is allowed to see
// ─────────────────────────────────────────────────────────────────────────────

/**
 * An incident, reduced to the fields that survive the encryption boundary.
 *
 * There is no `narrative`, no `immediateAction` and no `probableCause` here, and
 * that is not an oversight — they are sealed, so a metric over them could not be
 * computed on any server. Anything wanting to count "incidents mentioning X" has
 * to be a client-side feature over decrypted records, or it does not exist.
 */
export interface IncidentFact {
  readonly id: string
  readonly siteId: string
  readonly classification: string
  readonly severity: string
  readonly hseCategory: string
  readonly occurredAt: Instant
  readonly reportable: boolean
  readonly notifiedAt: Instant | null
  readonly status: string
  /** When it reached its terminal stage. Null while still open. See `closedAtOf`. */
  readonly closedAt: Instant | null
}

/**
 * One injured PERSON. Not one event.
 *
 * The distinction is the whole point of this type existing separately. One
 * scaffold collapse injuring four people is ONE IncidentFact and FOUR InjuryFacts,
 * and LTIFR and severity rate are computed from these rows. Counting incidents
 * instead would report a quarter of the true harm rate, which is exactly the
 * number a regulator reads and exactly the direction it must not be wrong in.
 *
 * `classification` is denormalised from the parent incident — it is plain there,
 * and it is what decides whether a row is recordable. `personKind` and
 * `bodyPartCategory` are plain by design; the name, id and clinical detail are not
 * here because they cannot be.
 */
export interface InjuryFact {
  readonly id: string
  readonly incidentId: string
  readonly siteId: string
  /** The parent incident's occurrence instant, so injuries land in the same month. */
  readonly occurredAt: Instant
  /** The parent incident's classification. Plain, and what decides recordability. */
  readonly classification: string
  readonly bodyPartCategory: string
  readonly injuryType: string
  readonly personKind: string
  /** Days unable to work. Null when not yet recorded — NOT the same as zero. */
  readonly lostDays: number | null
}

/** An action, reduced to what the tracker metrics need. */
export interface ActionFact {
  readonly id: string
  readonly siteId: string | null
  readonly status: ActionStatus
  readonly dueDate: CalendarDate | null
  readonly raisedAt: Instant | null
  readonly closedAt: Instant | null
}

/**
 * One (person, course) requirement and the record that governs it.
 *
 * `personKey` is opaque — the blind-index digest, not a name or an employee
 * number. It exists so two records for the same person and course collapse to one
 * requirement; it is never displayed and never joined to anything readable.
 */
export interface TrainingRequirementFact extends CertificationInputs {
  readonly personKey: string
  readonly courseId: string
  readonly siteId: string
  /**
   * The course's category, snapshotted onto the record. Plain, and the module's
   * only grouping axis.
   *
   * It replaces the `jobFunction` this rollup used to tally: the reference
   * implementation has no job-function field anywhere, so grouping by it would be
   * grouping by a column no write path fills. Category is what the reference's own
   * report groups by.
   */
  readonly category: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Small shared shapes
// ─────────────────────────────────────────────────────────────────────────────

export interface MonthCount {
  /** `YYYY-MM`. */
  readonly month: string
  readonly count: number
}

/**
 * Forward-looking buckets for anything with an expiry.
 *
 * `unknown` is a bucket rather than being folded into `beyond90`, for the same
 * reason `undated` is a bucket in the action tracker: a certificate with no expiry
 * recorded cannot become overdue, so mixed in with the compliant it is invisible
 * forever. Naming it is what makes it fixable.
 */
export interface HorizonBuckets {
  readonly overdue: number
  readonly within30: number
  readonly within60: number
  readonly within90: number
  readonly beyond90: number
  readonly unknown: number
  readonly total: number
}

export function bucketHorizon(days: readonly (number | null)[]): HorizonBuckets {
  const out = { overdue: 0, within30: 0, within60: 0, within90: 0, beyond90: 0, unknown: 0 }

  for (const d of days) {
    if (d === null || !Number.isFinite(d)) out.unknown += 1
    else if (d < 0) out.overdue += 1
    else if (d <= 30) out.within30 += 1
    else if (d <= 60) out.within60 += 1
    else if (d <= 90) out.within90 += 1
    else out.beyond90 += 1
  }

  return { ...out, total: days.length }
}

const tally = <T extends string>(values: readonly T[]): Readonly<Record<string, number>> => {
  const out: Record<string, number> = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

/**
 * `YYYY-MM` for an instant, or null when the date is unreadable.
 *
 * Null rather than a bucket labelled "unknown" inside the series: a month series
 * with a phantom entry plots wrong. Unreadable dates are counted separately by
 * `monthSeries` so they are visible without distorting the trend.
 */
export function monthOf(instant: Instant): string | null {
  const date = calendarDateOf(instant)
  return dayNumber(date) === null ? null : date.slice(0, 7)
}

export interface MonthSeries {
  readonly months: readonly MonthCount[]
  /** Records whose occurrence date could not be read, and so are in no month. */
  readonly undated: number
}

/** Chronological, ascending. Only months that actually have records appear. */
export function monthSeries(instants: readonly Instant[]): MonthSeries {
  const counts = new Map<string, number>()
  let undated = 0

  for (const instant of instants) {
    const month = monthOf(instant)
    if (month === null) undated += 1
    else counts.set(month, (counts.get(month) ?? 0) + 1)
  }

  const months = [...counts.entries()]
    .map(([month, count]) => ({ month, count }))
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))

  return { months, undated }
}

/**
 * When a staged record reached its terminal stage, or null if it has not.
 *
 * Read off `stageHistory` rather than stored as a `closedAt` column, for the same
 * reason `findingState` is derived: a second copy of the same fact is the one that
 * goes stale. The LAST transition into the closed stage is used, so an incident
 * reopened and closed again reports the closure that actually stands.
 */
export function closedAtOf(
  record: Pick<Staged, 'status' | 'stageHistory'>,
  closedStage: string,
): Instant | null {
  if (record.status !== closedStage) return null
  for (let i = record.stageHistory.length - 1; i >= 0; i -= 1) {
    const transition = record.stageHistory[i]
    if (transition !== undefined && transition.to === closedStage) return transition.at
  }
  return null
}

export interface Duration {
  readonly mean: number | null
  readonly median: number | null
  readonly count: number
  readonly longest: number | null
}

/**
 * Mean AND median, because they disagree in the way that matters.
 *
 * One incident left open for two years drags a mean of thirty-day closures up past
 * ninety and makes a healthy programme look broken; a median alone hides that the
 * two-year one exists. `longest` names it outright. Reporting only one of the
 * three is how a closure-time chart becomes an argument instead of a measurement.
 *
 * Null when nothing has closed: a mean of no measurements is not zero, and "0 days
 * to close" for a backlog nobody has touched is the opposite of the truth.
 */
export function durationOf(days: readonly number[]): Duration {
  const usable = days.filter((d) => Number.isFinite(d)).sort((a, b) => a - b)
  if (usable.length === 0) return { mean: null, median: null, count: 0, longest: null }

  const total = usable.reduce((sum, d) => sum + d, 0)
  const mid = Math.floor(usable.length / 2)
  const lower = usable[mid - 1]
  const upper = usable[mid]
  const median =
    usable.length % 2 === 1
      ? (upper ?? null)
      : lower !== undefined && upper !== undefined
        ? round2((lower + upper) / 2)
        : null

  return {
    mean: round2(total / usable.length),
    median,
    count: usable.length,
    longest: usable[usable.length - 1] ?? null,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Harm rates — TRIR, LTIFR, severity rate
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Classifications whose injury records count as RECORDABLE cases for TRIR.
 *
 * ── The choice, and the alternative ──────────────────────────────────────────
 *
 * `first_aid` is deliberately EXCLUDED. OSHA defines a recordable case as one
 * involving medical treatment beyond first aid, restricted work, days away, loss
 * of consciousness or death — first aid alone is expressly not recordable, and
 * including it would produce a TRIR that cannot be compared with any published
 * benchmark, which is the only reason to compute TRIR rather than a plain count.
 *
 * The defensible alternative is a Total Injury Frequency Rate that counts every
 * injury record including first aid; some organisations track it deliberately,
 * because a first-aid trend is a leading indicator. If that is wanted it should be
 * a SEPARATE named metric, not a redefinition of this one — the failure to avoid
 * is two sites quoting "TRIR" and meaning different things.
 */
export const RECORDABLE_CLASSIFICATIONS: readonly string[] = ['lost_time', 'reportable']

export interface HarmRateOptions {
  /** Basis for TRIR. Defaults to OSHA's 200,000 hours — see RATE_BASES. */
  readonly trirBasis?: number | undefined
  /** Basis for LTIFR and severity rate. Defaults to 1,000,000 hours. */
  readonly frequencyBasis?: number | undefined
}

export interface HarmRates {
  /** Injury RECORDS, not incidents. See InjuryFact. */
  readonly injuryRecords: number
  readonly recordableCases: number
  readonly lostTimeCases: number
  /** Total days lost across every injury record that reported a figure. */
  readonly lostDays: number
  /**
   * Lost-time cases with no `lostDays` figure recorded.
   *
   * Surfaced rather than swallowed: every one of these understates the severity
   * rate, and a severity rate quoted without saying how many cases are missing
   * from its numerator is not auditable.
   */
  readonly lostTimeCasesMissingDays: number
  readonly trir: Rate
  readonly ltifr: Rate
  readonly severityRate: Rate
  /** Days lost per lost-time case. Null when there are none. */
  readonly averageDaysPerLostTimeCase: number | null
}

/**
 * Is this injury record a lost-time case?
 *
 * The union of two signals, deliberately. `lostDays >= 1` is the direct measure,
 * but a `lost_time` incident whose day count has not been entered yet is still a
 * lost-time case — the absence of a number is a gap in the paperwork, not evidence
 * that nobody was off work. Taking only the day count would let a site lower its
 * LTIFR simply by leaving a field blank.
 */
export function isLostTimeCase(injury: Pick<InjuryFact, 'classification' | 'lostDays'>): boolean {
  if (injury.classification === 'lost_time') return true
  return typeof injury.lostDays === 'number' && Number.isFinite(injury.lostDays) && injury.lostDays >= 1
}

export function isRecordableCase(injury: Pick<InjuryFact, 'classification' | 'lostDays'>): boolean {
  return RECORDABLE_CLASSIFICATIONS.includes(injury.classification) || isLostTimeCase(injury)
}

/**
 * TRIR, LTIFR and severity rate over one exposure window.
 *
 * All three count injury RECORDS. See InjuryFact for why that is not a detail.
 *
 * Severity rate is days lost × basis / hours worked — the "days lost per million
 * hours" form. The other common definition, days lost per lost-time case, is also
 * returned as `averageDaysPerLostTimeCase` rather than being substituted for it,
 * because the two answer different questions: the rate says how much time the
 * organisation lost, the average says how bad a typical case was. A site with one
 * catastrophic injury and a site with twenty sprains can share one figure and not
 * the other.
 */
export function harmRates(
  injuries: readonly InjuryFact[],
  exposure: Exposure,
  options: HarmRateOptions = {},
): HarmRates {
  const trirBasis = options.trirBasis ?? RATE_BASES.osha_200k
  const frequencyBasis = options.frequencyBasis ?? RATE_BASES.per_million_hours

  let recordableCases = 0
  let lostTimeCases = 0
  let lostDays = 0
  let lostTimeCasesMissingDays = 0

  for (const injury of injuries) {
    if (isRecordableCase(injury)) recordableCases += 1

    const days = injury.lostDays
    const hasDays = typeof days === 'number' && Number.isFinite(days) && days >= 0
    if (hasDays) lostDays += days

    if (isLostTimeCase(injury)) {
      lostTimeCases += 1
      if (!hasDays) lostTimeCasesMissingDays += 1
    }
  }

  return {
    injuryRecords: injuries.length,
    recordableCases,
    lostTimeCases,
    lostDays,
    lostTimeCasesMissingDays,
    trir: rateOf(recordableCases, exposure.hoursWorked, trirBasis),
    ltifr: rateOf(lostTimeCases, exposure.hoursWorked, frequencyBasis),
    severityRate: rateOf(lostDays, exposure.hoursWorked, frequencyBasis),
    averageDaysPerLostTimeCase: lostTimeCases === 0 ? null : round2(lostDays / lostTimeCases),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Incidents
// ─────────────────────────────────────────────────────────────────────────────

export interface IncidentRollup {
  readonly total: number
  readonly byClassification: Readonly<Record<string, number>>
  readonly bySeverity: Readonly<Record<string, number>>
  readonly bySite: Readonly<Record<string, number>>
  readonly byHseCategory: Readonly<Record<string, number>>
  readonly byMonth: MonthSeries

  readonly nearMisses: number
  /** Incidents whose classification asserts somebody was harmed. */
  readonly harmEvents: number
  /**
   * Near misses per harm event — the Heinrich-pyramid reading.
   *
   * Null when nothing was harmed, and that null is the honest answer: a site with
   * forty near misses and no injuries has an undefined ratio, not an infinite one,
   * and "∞ near misses per injury" on a tile is how a good result becomes a joke.
   * `nearMissShare` below is the figure to show in that case.
   */
  readonly nearMissRatio: number | null
  /** Near misses as a percentage of all reports. Defined whenever anything was reported. */
  readonly nearMissShare: number | null

  readonly reportable: number
  readonly awaitingNotification: number
  readonly notificationOverdue: number

  readonly closed: number
  readonly open: number
  /** Days from occurrence to closure, over closed incidents only. */
  readonly closure: Duration
}

export function incidentRollup(
  incidents: readonly IncidentFact[],
  today: CalendarDate,
): IncidentRollup {
  const nearMisses = incidents.filter((i) => i.classification === 'near_miss').length
  const harmEvents = incidents.filter((i) => requiresInjuryRecord(i.classification)).length

  let awaitingNotification = 0
  let notificationOverdue = 0
  const closureDays: number[] = []

  for (const incident of incidents) {
    const notification = notificationStatus(incident, today)
    if (notification.state === 'due') awaitingNotification += 1
    if (notification.state === 'overdue') {
      awaitingNotification += 1
      notificationOverdue += 1
    }

    if (incident.closedAt !== null) {
      const days = daysBetween(calendarDateOf(incident.occurredAt), calendarDateOf(incident.closedAt))
      // Null means one of the two dates is unreadable. Dropping the row is right:
      // a fabricated zero would pull the mean toward "closed same day", which is
      // the flattering direction.
      if (days !== null) closureDays.push(days)
    }
  }

  const closed = incidents.filter((i) => i.closedAt !== null).length

  return {
    total: incidents.length,
    byClassification: tally(incidents.map((i) => i.classification)),
    bySeverity: tally(incidents.map((i) => i.severity)),
    bySite: tally(incidents.map((i) => i.siteId)),
    byHseCategory: tally(incidents.map((i) => i.hseCategory)),
    byMonth: monthSeries(incidents.map((i) => i.occurredAt)),

    nearMisses,
    harmEvents,
    nearMissRatio: harmEvents === 0 ? null : round2(nearMisses / harmEvents),
    nearMissShare: percentOf(nearMisses, incidents.length),

    reportable: incidents.filter((i) => i.reportable).length,
    awaitingNotification,
    notificationOverdue,

    closed,
    open: incidents.length - closed,
    closure: durationOf(closureDays),
  }
}

export interface InjuryRollup {
  readonly records: number
  readonly byBodyPart: Readonly<Record<string, number>>
  readonly byInjuryType: Readonly<Record<string, number>>
  readonly byPersonKind: Readonly<Record<string, number>>
  readonly bySite: Readonly<Record<string, number>>
  readonly byMonth: MonthSeries
}

/**
 * The injury breakdowns, all over PLAIN fields.
 *
 * `bodyPartCategory` is the coarse category and not the ~70-region detail the
 * capture form offers — the detail is sealed. That is the right trade twice over:
 * "left ring finger" is not what a safety dashboard needs, and a chart broken down
 * to that granularity at a small site names the person.
 */
export function injuryRollup(injuries: readonly InjuryFact[]): InjuryRollup {
  return {
    records: injuries.length,
    byBodyPart: tally(injuries.map((i) => i.bodyPartCategory)),
    byInjuryType: tally(injuries.map((i) => i.injuryType)),
    byPersonKind: tally(injuries.map((i) => i.personKind)),
    bySite: tally(injuries.map((i) => i.siteId)),
    byMonth: monthSeries(injuries.map((i) => i.occurredAt)),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Actions
// ─────────────────────────────────────────────────────────────────────────────

export interface ActionRollup extends ActionSummary {
  /** Days from raising to closure, over closed actions only. */
  readonly closure: Duration
  readonly byBucketOrdered: ReadonlyArray<{ readonly bucket: ActionBucket; readonly count: number }>
}

export function actionRollup(actions: readonly ActionFact[], today: CalendarDate): ActionRollup {
  // summariseActions rather than a second set of buckets here: the tracker screen
  // and this dashboard disagreeing about how many actions are overdue is exactly
  // the class of bug the shared function exists to prevent.
  const summary = summariseActions(actions, today)

  const closureDays: number[] = []
  for (const action of actions) {
    if (action.closedAt === null || action.raisedAt === null) continue
    const days = daysBetween(calendarDateOf(action.raisedAt), calendarDateOf(action.closedAt))
    if (days !== null) closureDays.push(days)
  }

  const byBucketOrdered = (Object.keys(summary.byBucket) as ActionBucket[]).map((bucket) => ({
    bucket,
    count: summary.byBucket[bucket],
  }))

  return { ...summary, closure: durationOf(closureDays), byBucketOrdered }
}

// ─────────────────────────────────────────────────────────────────────────────
// Equipment
// ─────────────────────────────────────────────────────────────────────────────

export type ServiceableAsset = Pick<
  EquipmentAsset,
  'kind' | 'dateOfNextRefill' | 'dateOfNextHPT' | 'dateOfNextService'
>

export interface EquipmentRollup {
  readonly total: number
  readonly byWorstLevel: Readonly<Record<DueLevel, number>>
  /** The expiry pipeline: how much work lands in the next 30/60/90 days. */
  readonly pipeline: HorizonBuckets
  readonly byKind: Readonly<Record<string, number>>
}

/**
 * The service pipeline for an equipment estate.
 *
 * Bucketed on the SOONEST outstanding date across an asset's clocks, not on each
 * clock separately. An extinguisher due a refill in ten days and a pressure test in
 * two years is one job in ten days; counting it in both buckets would inflate the
 * ninety-day workload with work that will already have been done.
 */
export function equipmentRollup(
  assets: readonly ServiceableAsset[],
  today: CalendarDate,
): EquipmentRollup {
  const byWorstLevel: Record<DueLevel, number> = { overdue: 0, due_soon: 0, unknown: 0, ok: 0 }
  const horizons: (number | null)[] = []

  for (const asset of assets) {
    const state = dueState(asset, today)
    byWorstLevel[state.worst] += 1

    const dated = state.entries
      .map((entry) => entry.daysUntil)
      .filter((days): days is number => days !== null)

    horizons.push(dated.length === 0 ? null : Math.min(...dated))
  }

  return {
    total: assets.length,
    byWorstLevel,
    pipeline: bucketHorizon(horizons),
    byKind: tally(assets.map((a) => a.kind)),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Drills
// ─────────────────────────────────────────────────────────────────────────────

export interface DrillRollup extends DrillProgrammeStats {
  /**
   * Conducted as a percentage of the drills in the programme.
   *
   * The denominator is every drill row in the window — planned, overdue and
   * conducted alike. Using only "planned + conducted" would let a site reach 100%
   * by never planning the drills it does not intend to run, which is the exact
   * behaviour the metric is supposed to catch.
   */
  readonly completionPercent: number | null
  readonly byType: Readonly<Record<string, number>>
  /** Evacuation times against each drill's own target, where both are known. */
  readonly evacuationWithinTarget: number
  readonly evacuationOverTarget: number
  readonly evacuationUntimed: number
}

export function drillRollup(summaries: readonly DrillSummary[]): DrillRollup {
  const programme = summariseDrillProgramme(summaries)

  let withinTarget = 0
  let overTarget = 0
  let untimed = 0

  for (const drill of summaries) {
    const seconds = drill.evacuationSeconds
    const target = drill.targetSeconds
    // Gated on the drill actually having been conducted, matching
    // summariseDrillProgramme: a time entered against a drill that never happened
    // is not a measurement, and letting it in would let a site improve its record
    // by pre-filling optimistic numbers.
    const conducted = drill.schedule.state === 'conducted'
    if (!conducted || typeof seconds !== 'number' || !Number.isFinite(seconds)) {
      untimed += 1
      continue
    }
    if (typeof target !== 'number' || !Number.isFinite(target)) {
      untimed += 1
      continue
    }
    if (seconds <= target) withinTarget += 1
    else overTarget += 1
  }

  return {
    ...programme,
    completionPercent: percentOf(programme.conducted, summaries.length),
    byType: tally(summaries.map((d) => d.drillType)),
    evacuationWithinTarget: withinTarget,
    evacuationOverTarget: overTarget,
    evacuationUntimed: untimed,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Training
// ─────────────────────────────────────────────────────────────────────────────

export interface TrainingRollup {
  /** Distinct (person, course) requirements in scope. The denominator. */
  readonly required: number
  readonly certified: number
  /**
   * Percentage of requirements currently satisfied.
   *
   * `expiring` counts as CERTIFIED, per `CERTIFIED_STATES` in training.ts: a
   * certificate expiring in three weeks is valid today and the person may lawfully
   * do the work. Counting them non-compliant would mean the figure never reaches
   * 100% in any organisation large enough to always have somebody inside the
   * window, which makes it useless as a measure of legality. The renewals are
   * chased through the expiry pipeline below, which is what a training coordinator
   * actually works from.
   */
  readonly compliancePercent: number | null
  readonly byState: Readonly<Record<CertificationState, number>>
  /** When the currently-valid certificates fall due. */
  readonly expiry: HorizonBuckets
  readonly byCourse: Readonly<Record<string, number>>
  /** Tallied by course CATEGORY — the module's only grouping axis. */
  readonly byCategory: Readonly<Record<string, number>>
  /** Requirements not satisfied, by course — the remediation list. */
  readonly gapsByCourse: Readonly<Record<string, number>>
}

/**
 * Training compliance over an EXPLICIT requirement set.
 *
 * The denominator is the requirements the caller supplies, not the headcount and
 * not the number of training records that happen to exist. Dividing certificates
 * by certificates always yields 100% — the people who were never trained have no
 * row — and a compliance figure that cannot go down is not a measurement.
 *
 * Duplicate (person, course) pairs collapse to the BEST state, because a person
 * who re-sat a course holds the newer certificate and the superseded one does not
 * make them non-compliant. `personKey` is opaque; see TrainingRequirementFact.
 */
export function trainingRollup(
  requirements: readonly TrainingRequirementFact[],
  today: CalendarDate,
): TrainingRollup {
  // Keyed by the module's stored-and-derived vocabulary, verbatim: a persisted
  // rollup document holds these five names, so renaming one is a data migration.
  const byState: Record<CertificationState, number> = {
    missing: 0,
    expired: 0,
    expiring: 0,
    valid: 0,
    none: 0,
  }

  // Collapse to one row per (person, course), keeping the best-standing record.
  const best = new Map<
    string,
    { readonly fact: TrainingRequirementFact; readonly state: CertificationState; readonly days: number | null }
  >()

  for (const requirement of requirements) {
    const status = certificationState(requirement, today)
    const key = `${requirement.personKey}\u001f${requirement.courseId}`
    const existing = best.get(key)
    const candidate = { fact: requirement, state: status.state, days: status.daysUntilExpiry }

    if (existing === undefined) {
      best.set(key, candidate)
      continue
    }
    // Later expiry wins; a record with no expiry at all only wins if the incumbent
    // is not certified, so a non-expiring row cannot mask a real lapse.
    const incumbentCertified = isCertified(existing.state)
    const candidateCertified = isCertified(candidate.state)
    if (candidateCertified && !incumbentCertified) best.set(key, candidate)
    else if (
      candidateCertified === incumbentCertified &&
      (existing.days ?? Number.POSITIVE_INFINITY) < (candidate.days ?? Number.POSITIVE_INFINITY)
    ) {
      best.set(key, candidate)
    }
  }

  const rows = [...best.values()]
  const expiryDays: (number | null)[] = []
  const gapsByCourse: Record<string, number> = {}
  let certified = 0

  for (const row of rows) {
    byState[row.state] += 1
    if (isCertified(row.state)) {
      certified += 1
      // 'none' legitimately has no date — the course does not expire — so there is
      // nothing to chase and it is excluded rather than reported as a gap.
      if (row.state !== 'none') expiryDays.push(row.days)
    } else {
      gapsByCourse[row.fact.courseId] = (gapsByCourse[row.fact.courseId] ?? 0) + 1
    }
  }

  return {
    required: rows.length,
    certified,
    compliancePercent: percentOf(certified, rows.length),
    byState,
    expiry: bucketHorizon(expiryDays),
    byCourse: tally(rows.map((r) => r.fact.courseId)),
    byCategory: tally(rows.map((r) => r.fact.category)),
    gapsByCourse,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Risk heat map
// ─────────────────────────────────────────────────────────────────────────────

export interface HeatMapCell {
  readonly likelihood: number
  readonly severity: number
  readonly score: number
  readonly band: RiskBand
  readonly count: number
}

export interface RiskHeatMap {
  readonly total: number
  /** 25 cells, likelihood 1..5 × severity 1..5, always all present. */
  readonly inherent: readonly HeatMapCell[]
  readonly residual: readonly HeatMapCell[]
  readonly byInherentBand: Readonly<Record<RiskBand, number>>
  readonly byResidualBand: Readonly<Record<RiskBand, number>>
  /** Assessments whose ratings could not be read on one side or the other. */
  readonly unscored: number
  /** Controls demonstrably lowered the score. */
  readonly reduced: number
  /**
   * Controls left the score where it was.
   *
   * Worth its own count. A register showing only residual bands makes
   * Critical→Medium and Medium→Medium look identical, and the second is an
   * uncontrolled hazard wearing the first one's colour.
   */
  readonly notReduced: number
}

const emptyGrid = (): HeatMapCell[] => {
  const cells: HeatMapCell[] = []
  for (let likelihood = MATRIX_MIN; likelihood <= MATRIX_MAX; likelihood += 1) {
    for (let severity = MATRIX_MIN; severity <= MATRIX_MAX; severity += 1) {
      const score = likelihood * severity
      const band = bandForScore(score)
      // Every product of two in-range ratings has a band by construction; the
      // fallback keeps the cell type non-null rather than pushing a check onto
      // every renderer.
      cells.push({ likelihood, severity, score, band: band ?? 'Low', count: 0 })
    }
  }
  return cells
}

const cellIndex = (likelihood: number, severity: number): number =>
  (likelihood - MATRIX_MIN) * (MATRIX_MAX - MATRIX_MIN + 1) + (severity - MATRIX_MIN)

const bump = (grid: HeatMapCell[], likelihood: number, severity: number): void => {
  const index = cellIndex(likelihood, severity)
  const cell = grid[index]
  if (cell === undefined) return
  grid[index] = { ...cell, count: cell.count + 1 }
}

/**
 * The pre- and post-control heat maps.
 *
 * Both grids are returned in full, every cell present with a zero count. A sparse
 * grid forces each renderer to reconstruct the empty cells, and a matrix with holes
 * in it reads as missing data rather than as an unoccupied risk level.
 */
export function riskHeatMap(rows: readonly RiskSummary[]): RiskHeatMap {
  const inherent = emptyGrid()
  const residual = emptyGrid()
  const byInherentBand: Record<RiskBand, number> = { Low: 0, Medium: 0, High: 0, Critical: 0 }
  const byResidualBand: Record<RiskBand, number> = { Low: 0, Medium: 0, High: 0, Critical: 0 }

  let unscored = 0
  let reduced = 0
  let notReduced = 0

  for (const row of rows) {
    if (row.inherent === null || row.residual === null) {
      unscored += 1
      if (row.inherent !== null) {
        bump(inherent, row.inherent.likelihood, row.inherent.severity)
        byInherentBand[row.inherent.band] += 1
      }
      if (row.residual !== null) {
        bump(residual, row.residual.likelihood, row.residual.severity)
        byResidualBand[row.residual.band] += 1
      }
      continue
    }

    bump(inherent, row.inherent.likelihood, row.inherent.severity)
    bump(residual, row.residual.likelihood, row.residual.severity)
    byInherentBand[row.inherent.band] += 1
    byResidualBand[row.residual.band] += 1

    if (row.residual.score < row.inherent.score) reduced += 1
    else notReduced += 1
  }

  return {
    total: rows.length,
    inherent,
    residual,
    byInherentBand,
    byResidualBand,
    unscored,
    reduced,
    notReduced,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Controlled documents
// ─────────────────────────────────────────────────────────────────────────────

export interface DocumentRollup {
  readonly total: number
  /** Documents actually imposing an obligation today. The compliance denominator. */
  readonly inForce: number
  readonly byState: Readonly<Record<DocumentReviewState, number>>
  /** Overdue or with no review scheduled — `isFinding` in document.ts. */
  readonly findings: number
  readonly compliancePercent: number | null
  readonly reviewPipeline: HorizonBuckets
}

/**
 * Review compliance across the controlled-document register.
 *
 * The denominator is documents IN FORCE, not the whole register. A draft awaiting
 * approval and a superseded version impose no obligation, and counting them would
 * make the figure move whenever somebody starts a new draft — which is activity,
 * not compliance.
 */
export function documentRollup(
  documents: readonly ReviewableDocument[],
  today: CalendarDate,
): DocumentRollup {
  const byState: Record<DocumentReviewState, number> = {
    not_in_force: 0,
    not_yet_effective: 0,
    not_scheduled: 0,
    overdue: 0,
    due_soon: 0,
    current: 0,
  }

  let inForce = 0
  let findings = 0
  const horizons: (number | null)[] = []

  for (const doc of documents) {
    const status = documentReviewStatus(doc, today)
    byState[status.state] += 1

    if (status.state === 'not_in_force' || status.state === 'not_yet_effective') continue

    inForce += 1
    if (status.isFinding) findings += 1
    horizons.push(status.daysUntil)
  }

  return {
    total: documents.length,
    byState,
    inForce,
    findings,
    compliancePercent: percentOf(inForce - findings, inForce),
    reviewPipeline: bucketHorizon(horizons),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Audit findings
// ─────────────────────────────────────────────────────────────────────────────

export interface FindingRollup {
  readonly total: number
  readonly bySeverity: Readonly<Record<FindingSeverity, number>>
  readonly byType: Readonly<Record<FindingType, number>>
  readonly byState: Readonly<Record<FindingState, number>>
  /** Findings requiring corrective action that are past their response window. */
  readonly responseOverdue: number
  /** Severity values outside the closed vocabulary — a data-quality signal. */
  readonly unknownSeverity: number
}

export function findingRollup(
  findings: readonly FindingSummary[],
  today: CalendarDate,
): FindingRollup {
  const bySeverity: Record<FindingSeverity, number> = { low: 0, medium: 0, high: 0, critical: 0 }
  // ── Derived from FINDING_TYPES rather than typed out ──────────────────────
  //
  // It used to be a record literal, and that made it a second copy of the finding
  // vocabulary which had to be edited by hand every time the first one moved — the
  // exact edit that was missed when the types became the reference's Title Case
  // labels. Deriving it means a new type cannot arrive without its bucket.
  const byType = Object.fromEntries(FINDING_TYPES.map((t) => [t, 0])) as Record<
    FindingType,
    number
  >

  const byState: Record<FindingState, number> = { open: 0, responded: 0, verified: 0 }

  let responseOverdue = 0
  let unknownSeverity = 0

  for (const finding of findings) {
    const severity = FINDING_SEVERITIES.find((s) => s === finding.severity)
    if (severity === undefined) unknownSeverity += 1
    else bySeverity[severity] += 1

    const type = FINDING_TYPES.find((t) => t === finding.findingType)
    if (type !== undefined) byType[type] += 1

    // Null means the finding's type is unreadable, so it cannot be placed. Folding
    // those into `open` is how a dashboard reports outstanding work that nobody
    // can act on. (Under the reference's vocabulary every recognised type needs a
    // response, so this branch is now a data-quality case rather than a normal one.)
    const state = findingState(finding)
    if (state !== null) byState[state] += 1

    if (responseStatus(finding, today).state === 'overdue') responseOverdue += 1
  }

  return { total: findings.length, bySeverity, byType, byState, responseOverdue, unknownSeverity }
}

// ─────────────────────────────────────────────────────────────────────────────
// CCTV
// ─────────────────────────────────────────────────────────────────────────────

export type CctvRollup = CameraEstateSummary

/**
 * Camera estate health.
 *
 * A thin pass-through to `cameraEstateSummary` on purpose. Uptime, the health
 * bands and the recorder-outage inference are the CCTV module's own definitions,
 * and the reference implementation's dashboard re-deriving them is precisely how
 * it ended up with two disagreeing definitions of "healthy".
 */
export function cctvRollup(
  healths: readonly CameraHealth[],
  outages: readonly RecorderOutage[] = [],
): CctvRollup {
  return cameraEstateSummary(healths, outages)
}

// ─────────────────────────────────────────────────────────────────────────────
// The rollup
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Bumped whenever a stored rollup's SHAPE or a formula changes.
 *
 * A reader that finds a lower version must treat the document as stale rather than
 * render it: a rollup computed under an older definition of TRIR is not a slightly
 * old number, it is a different metric, and presenting it beside current ones
 * invites a comparison that means nothing.
 */
export const ANALYTICS_ROLLUP_VERSION = 1

export interface RollupMeta {
  /** `org` for an organisation-wide rollup, or `site:<siteId>`. */
  readonly key: string
  readonly period: AnalyticsPeriod
  /** When this rollup was computed. Surfaced in the UI; see the file header. */
  readonly computedAt: Instant
  readonly version: number
}

export const orgRollupKey = 'org' as const
export const siteRollupKey = (siteId: string): string => `site:${siteId}`

export interface RollupInput {
  readonly key: string
  readonly period: AnalyticsPeriod
  readonly computedAt: Instant
  readonly today: CalendarDate
  readonly exposure: Exposure
  readonly incidents: readonly IncidentFact[]
  readonly injuries: readonly InjuryFact[]
  readonly actions: readonly ActionFact[]
  readonly equipment: readonly ServiceableAsset[]
  readonly drills: readonly DrillSummary[]
  readonly training: readonly TrainingRequirementFact[]
  readonly risks: readonly RiskSummary[]
  readonly documents: readonly ReviewableDocument[]
  readonly findings: readonly FindingSummary[]
  readonly cameras: readonly CameraHealth[]
  readonly recorderOutages?: readonly RecorderOutage[] | undefined
  readonly rateOptions?: HarmRateOptions | undefined
}

export interface AnalyticsRollup {
  readonly meta: RollupMeta
  readonly exposure: Exposure
  readonly harm: HarmRates
  readonly incidents: IncidentRollup
  readonly injuries: InjuryRollup
  readonly actions: ActionRollup
  readonly equipment: EquipmentRollup
  readonly drills: DrillRollup
  readonly training: TrainingRollup
  readonly risk: RiskHeatMap
  readonly documents: DocumentRollup
  readonly findings: FindingRollup
  readonly cctv: CctvRollup
}

/**
 * Everything, once.
 *
 * Called by the scheduled recomputation AND by the reconciler, from the same
 * source records. That is the point: if drift detection ran a second
 * implementation of the formulas, a disagreement would tell you the two
 * implementations differ rather than that the stored figure is wrong.
 */
export function computeRollup(input: RollupInput): AnalyticsRollup {
  return {
    meta: {
      key: input.key,
      period: input.period,
      computedAt: input.computedAt,
      version: ANALYTICS_ROLLUP_VERSION,
    },
    exposure: input.exposure,
    harm: harmRates(input.injuries, input.exposure, input.rateOptions ?? {}),
    incidents: incidentRollup(input.incidents, input.today),
    injuries: injuryRollup(input.injuries),
    actions: actionRollup(input.actions, input.today),
    equipment: equipmentRollup(input.equipment, input.today),
    drills: drillRollup(input.drills),
    training: trainingRollup(input.training, input.today),
    risk: riskHeatMap(input.risks),
    documents: documentRollup(input.documents, input.today),
    findings: findingRollup(input.findings, input.today),
    cctv: cctvRollup(input.cameras, input.recorderOutages ?? []),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Freshness
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How old a rollup may be before a screen must warn about it.
 *
 * One day, matching a nightly recomputation. A rollup one recomputation behind is
 * normal; two is a scheduler that has stopped, and that is the failure a dashboard
 * has to be able to announce rather than absorb.
 */
export const ROLLUP_STALE_AFTER_DAYS = 1

export type RollupFreshnessState = 'fresh' | 'stale' | 'unknown' | 'wrong_version'

export interface RollupFreshness {
  readonly state: RollupFreshnessState
  /** Whole days between the computation date and today. Null when unreadable. */
  readonly ageDays: number | null
  readonly computedAt: Instant | null
}

/**
 * Is this rollup current enough to show?
 *
 * ── Why the age is in DAYS ───────────────────────────────────────────────────
 *
 * base.ts owns every piece of calendar arithmetic in this system, deliberately, and
 * it compares UTC day numbers. Age is therefore expressed in whole days rather than
 * hours: a finer figure would mean a second time implementation here, and three
 * modules independently writing their own is exactly the history base.ts exists to
 * end. The precise `computedAt` instant is carried through unchanged, so a screen
 * can always print the actual timestamp beside the coarse age.
 *
 * An unreadable or absent `computedAt` is `unknown`, never `fresh`. A rollup that
 * cannot say when it was computed must not be presented as current.
 */
export function rollupFreshness(
  meta: Pick<RollupMeta, 'computedAt' | 'version'> | null,
  today: CalendarDate,
  staleAfterDays: number = ROLLUP_STALE_AFTER_DAYS,
): RollupFreshness {
  if (meta === null) return { state: 'unknown', ageDays: null, computedAt: null }
  if (meta.version !== ANALYTICS_ROLLUP_VERSION) {
    return { state: 'wrong_version', ageDays: null, computedAt: meta.computedAt }
  }

  const age = daysBetween(calendarDateOf(meta.computedAt), today)
  if (age === null) return { state: 'unknown', ageDays: null, computedAt: meta.computedAt }

  // A computedAt in the future is a clock problem, not freshness. Treated as
  // unknown rather than fresh, for the usual reason: the reassuring reading of
  // broken data is the one that must not be taken.
  if (age < 0) return { state: 'unknown', ageDays: age, computedAt: meta.computedAt }

  return {
    state: age > staleAfterDays ? 'stale' : 'fresh',
    ageDays: age,
    computedAt: meta.computedAt,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Reconciliation — the part that is not optional
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Counts must match exactly; rates are compared with a tolerance.
 *
 * Rates go through a division and a rounding, so bit-level equality is not a
 * meaningful test — but 0.01 is a real difference in a rate quoted to two decimal
 * places, so the tolerance is set below that rather than at some comfortable
 * epsilon that would hide a genuine disagreement.
 */
export const RECONCILE_TOLERANCE = 0.005

export interface Drift {
  /** Dotted path, e.g. `harm.ltifr.value`. */
  readonly metric: string
  readonly stored: number | null
  readonly recomputed: number | null
  /** recomputed − stored. Null when either side is missing. */
  readonly delta: number | null
}

export interface ReconciliationReport {
  readonly key: string
  readonly storedComputedAt: Instant | null
  readonly recomputedAt: Instant
  readonly storedVersion: number | null
  readonly drifts: readonly Drift[]
  readonly inSync: boolean
  /** True when there is no stored rollup at all — drift is not the right word for it. */
  readonly missing: boolean
}

/**
 * The metrics a reconciliation compares.
 *
 * Deliberately a short, named list rather than a deep structural diff. A diff over
 * every field would flag the month series reordering or a new site appearing in a
 * tally, and a drift report that cries wolf is a drift report nobody reads. These
 * are the figures a person acts on — the harm rates, the counts a regulator asks
 * for, and the compliance percentages — so a disagreement in any of them is worth
 * an alert.
 */
const COMPARED: ReadonlyArray<{
  readonly metric: string
  readonly of: (rollup: AnalyticsRollup) => number | null
}> = [
  { metric: 'harm.injuryRecords', of: (r) => r.harm.injuryRecords },
  { metric: 'harm.recordableCases', of: (r) => r.harm.recordableCases },
  { metric: 'harm.lostTimeCases', of: (r) => r.harm.lostTimeCases },
  { metric: 'harm.lostDays', of: (r) => r.harm.lostDays },
  { metric: 'harm.trir.value', of: (r) => r.harm.trir.value },
  { metric: 'harm.ltifr.value', of: (r) => r.harm.ltifr.value },
  { metric: 'harm.severityRate.value', of: (r) => r.harm.severityRate.value },
  { metric: 'exposure.hoursWorked', of: (r) => r.exposure.hoursWorked },
  { metric: 'incidents.total', of: (r) => r.incidents.total },
  { metric: 'incidents.nearMisses', of: (r) => r.incidents.nearMisses },
  { metric: 'incidents.notificationOverdue', of: (r) => r.incidents.notificationOverdue },
  { metric: 'incidents.open', of: (r) => r.incidents.open },
  { metric: 'incidents.closure.mean', of: (r) => r.incidents.closure.mean },
  { metric: 'actions.open', of: (r) => r.actions.open },
  { metric: 'actions.overdue', of: (r) => r.actions.overdue },
  { metric: 'equipment.byWorstLevel.overdue', of: (r) => r.equipment.byWorstLevel.overdue },
  { metric: 'drills.conducted', of: (r) => r.drills.conducted },
  { metric: 'drills.meanEvacuationSeconds', of: (r) => r.drills.meanEvacuationSeconds },
  { metric: 'training.required', of: (r) => r.training.required },
  { metric: 'training.compliancePercent', of: (r) => r.training.compliancePercent },
  { metric: 'risk.byResidualBand.Critical', of: (r) => r.risk.byResidualBand.Critical },
  { metric: 'documents.findings', of: (r) => r.documents.findings },
  { metric: 'findings.responseOverdue', of: (r) => r.findings.responseOverdue },
  { metric: 'cctv.uptime', of: (r) => r.cctv.uptime },
]

const differs = (stored: number | null, recomputed: number | null): boolean => {
  if (stored === null && recomputed === null) return false
  if (stored === null || recomputed === null) return true
  return Math.abs(recomputed - stored) > RECONCILE_TOLERANCE
}

/**
 * Does the stored rollup still agree with the source?
 *
 * ── Why this exists at all ───────────────────────────────────────────────────
 *
 * Precomputation is the right architecture here and it has exactly one
 * characteristic failure: the stored figure and the records drift apart and
 * nothing says so. A late-arriving incident, a backfilled timesheet, a corrected
 * lost-day count, a recomputation that crashed halfway — each leaves a dashboard
 * confidently reporting a number that is no longer true, and unlike a crash it
 * produces no signal at all.
 *
 * So drift is measured, reported, and — importantly — reported per metric. "The
 * rollup is stale" is not actionable; "LTIFR is 3.1 stored, 4.4 recomputed" tells
 * whoever reads it both that it matters and roughly why.
 */
export function reconcile(
  stored: AnalyticsRollup | null,
  recomputed: AnalyticsRollup,
): ReconciliationReport {
  if (stored === null) {
    return {
      key: recomputed.meta.key,
      storedComputedAt: null,
      recomputedAt: recomputed.meta.computedAt,
      storedVersion: null,
      drifts: [],
      inSync: false,
      missing: true,
    }
  }

  const drifts: Drift[] = []
  for (const { metric, of } of COMPARED) {
    const before = of(stored)
    const after = of(recomputed)
    if (!differs(before, after)) continue
    drifts.push({
      metric,
      stored: before,
      recomputed: after,
      delta: before === null || after === null ? null : round2(after - before),
    })
  }

  return {
    key: recomputed.meta.key,
    storedComputedAt: stored.meta.computedAt,
    recomputedAt: recomputed.meta.computedAt,
    storedVersion: stored.meta.version,
    // A version mismatch is drift by definition — the stored document was produced
    // by different arithmetic — so it is never reported as in sync even when every
    // compared figure happens to line up.
    drifts,
    inSync: drifts.length === 0 && stored.meta.version === ANALYTICS_ROLLUP_VERSION,
    missing: false,
  }
}
