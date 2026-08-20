// ─────────────────────────────────────────────────────────────────────────────
// Training & Certification — courses, sessions, and the certifications they
// produce.
//
// ── What is NOT in this file, and why ────────────────────────────────────────
//
// The three capture forms are not here. Every field, its type, its options and its
// sensitivity live in ./schemas/training.ts and are rendered by SchemaForm and
// validated by validateAgainstSchema. A second per-field validator here would give
// the platform two things that can disagree about what a valid certificate is.
//
// What IS here is everything a schema cannot express:
//
//   1. EXPIRY DERIVATION — completion date plus the course's validity, in months.
//      Month arithmetic has an edge case that has to be decided rather than
//      discovered; see `addMonths`.
//
//   2. CERTIFICATION STATE — computed from stored dates, never stored. A stored
//      "compliant" flag needs a nightly job to stay true, and the morning that job
//      fails to run every certificate in the org reports as in date. That failure
//      is silent and it points the wrong way. Same reasoning as `dueState` in
//      equipment.ts and `reviewState` in risk.ts.
//
//   3. WHICH RECORD GOVERNS — a person who has re-sat a course has several
//      records, and only one of them decides whether they are certified today.
//
//   4. THE COMPETENCY MATRIX — required courses per group and per job, against
//      what each person actually holds. This is a relationship between three
//      collections, so no field definition can carry it.
//
//   5. CROSS-FIELD COHERENCE — a refresher interval longer than the validity it
//      is meant to precede, an expiry date on a failed assessment, a pass recorded
//      below the pass mark.
//
//   6. AUTHORITY — thin wrappers over can(), so a caller asks "may this principal
//      do this here" and never "what role is this".
//
// ── Why this module is the one where a silent failure hurts most ──────────────
//
// An overdue extinguisher is visible: it hangs on a wall with a date on it. An
// expired certification is invisible. Nobody walks past it. A person keeps doing
// the work, the register keeps saying they are trained, and the gap surfaces after
// an incident, in an investigation, as a finding. So expiry is a first-class
// concept here: derived by one function, categorised by one function, and pinned at
// every boundary by tests in training.test.ts.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate } from './base'
import { dayNumber, daysUntil } from './base'
import { ORG_WIDE, can, permissionsFor, type Principal, type RecordTarget } from './rbac'
import { validateAgainstSchema, type FieldDefinition, type ModuleSchema } from './schema'
import type { FieldError } from './site'
import {
  COURSE_MODULE_ID,
  SESSION_MODULE_ID,
  TRAINING_OUTCOMES,
  TRAINING_RECORD_MODULE_ID,
} from './schemas/training'

// The schemas and their vocabularies are re-exported so a consumer has one import
// point for the module rather than having to know that the field definitions live
// in a subdirectory. The dependency runs one way only — this file imports the
// schema file, never the reverse — because `no-circular` in
// .dependency-cruiser.cjs is an error.
export * from './schemas/training'

/** Collections under `organizations/{orgId}/`. */
export const COURSE_COLLECTION = 'trainingCourses'
export const SESSION_COLLECTION = 'trainingSessions'
export const TRAINING_RECORD_COLLECTION = 'trainingRecords'

// ── Outcomes ─────────────────────────────────────────────────────────────────

export type TrainingOutcome = (typeof TRAINING_OUTCOMES)[number]

export const isTrainingOutcome = (value: unknown): value is TrainingOutcome =>
  typeof value === 'string' && (TRAINING_OUTCOMES as readonly string[]).includes(value)

/**
 * Which outcomes produce a certification at all.
 *
 * `Attended (not assessed)` counts, and that is a real decision rather than
 * leniency: a toolbox talk has no assessment, so requiring a pass would leave every
 * attendance record reading as "not certified" and make the whole competency matrix
 * red for training that was genuinely delivered. The safeguard is on the other
 * side — `trainingRecordErrors` refuses that outcome on a course that DOES carry a
 * pass mark, so it cannot be used to skip an assessment that exists.
 *
 * `Withdrawn` and `Did not attend` do not certify, and neither does `Failed`.
 */
export const CERTIFYING_OUTCOMES: readonly TrainingOutcome[] = [
  'Passed',
  'Attended (not assessed)',
]

export const isCertifyingOutcome = (outcome: unknown): boolean =>
  isTrainingOutcome(outcome) && CERTIFYING_OUTCOMES.includes(outcome)

// ── Month arithmetic ─────────────────────────────────────────────────────────
//
// base.ts owns every DURATION calculation in this platform — dayNumber, daysBetween,
// daysUntil — and this file uses them rather than reimplementing any of them; three
// duplicates were already consolidated out of the codebase and a fourth would be a
// fourth opinion about whether 2026-02-30 is a date.
//
// What base.ts does not offer is adding MONTHS, which is not a duration at all: a
// month is between 28 and 31 days long, so "twelve months from now" cannot be
// expressed as a number of days. That is the gap `addMonths` fills, and it belongs
// in base.ts alongside the rest — it lives here only because this module does not
// own that file. It is written to be moved: it depends on nothing in this module.

/**
 * Last day of a month, 1-indexed month.
 *
 * `Date.UTC(y, m, 0)` is day zero of the following month, which is the last day of
 * this one — and it gets February right in leap and non-leap years without a table
 * or a leap-year rule of its own to get wrong. This is a calendar-fact lookup, not
 * a duration calculation, which is why it does not go through base.ts.
 */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * `from` plus a whole number of months, as `YYYY-MM-DD`. Null if either input is
 * unusable.
 *
 * ── The month-end decision, stated exactly ───────────────────────────────────
 *
 * 12 months from 2024-02-29 lands on **2025-02-28**, not 2025-03-01. 1 month from
 * 2024-01-31 lands on **2024-02-29**, not 2024-03-02. The day is CLAMPED to the
 * last day of the target month; it never rolls over into the next one.
 *
 * Three reasons, in order of how much they matter:
 *
 *   1. Clamping never EXTENDS a certification. Rolling 29 February forward to
 *      1 March would make the certificate valid for one day longer than the
 *      calendar year it was granted for. For a safety competency the safe
 *      direction to be wrong in is early, so the boundary is set that way
 *      deliberately rather than falling out of whatever `Date` happens to do.
 *
 *   2. Rolling over cannot be represented. `dayNumber` in base.ts REJECTS
 *      2025-02-30 — that is the whole reason it round-trips through UTC — so an
 *      un-clamped result would either be a date the rest of the platform refuses
 *      to read, or a silent two-day shift. There is no third option.
 *
 *   3. It is what the reference implementation did (`computeExpiry` in
 *      src/modules/training/lib/status.js clamps with `setDate(0)`), so no
 *      already-issued certificate changes its expiry date under the rebuild.
 *
 * The cost, stated because it is real: clamping is not injective. Completion on the
 * 29th, 30th and 31st of January all expire on the same day one month later. That
 * is acceptable because an expiry date is a deadline, not an identifier — nothing
 * in this module infers the completion date back out of the expiry date.
 */
export function addMonths(from: unknown, months: unknown): CalendarDate | null {
  // Delegated: base.ts decides what a date is, including rejecting 2026-02-30 and
  // anything that is not a string. The `typeof` half is what narrows the type — a
  // boolean predicate cannot — and it is written second so `dayNumber` remains the
  // single authority on validity.
  if (dayNumber(from) === null || typeof from !== 'string') return null
  if (typeof months !== 'number' || !Number.isInteger(months)) return null

  const year = Number(from.slice(0, 4))
  const month = Number(from.slice(5, 7))
  const day = Number(from.slice(8, 10))

  // Counted in absolute months since year 0 so a negative `months` crossing a
  // January boundary works without a special case. Math.floor (not truncation)
  // is what makes that true for negative values.
  const absolute = year * 12 + (month - 1) + months
  const targetYear = Math.floor(absolute / 12)
  const targetMonth = absolute - targetYear * 12 + 1

  // base.ts's date shape is a four-digit year. Anything outside it could not be
  // stored or read back, so it is refused here rather than producing a string the
  // rest of the platform treats as corrupt.
  if (targetYear < 1000 || targetYear > 9999) return null

  const clamped = Math.min(day, lastDayOfMonth(targetYear, targetMonth))
  const result = `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`

  // Checked rather than assumed. The construction above should always produce a
  // real date, and a bug here would silently corrupt an expiry — so the guard
  // stays and the function returns null rather than a plausible wrong answer.
  return dayNumber(result) === null ? null : result
}

// ── Course terms ─────────────────────────────────────────────────────────────

/**
 * The parts of a course that govern a certification's dates.
 *
 * Taken as its own type rather than `TrainingCourse` so the derivation can be
 * driven by the record's own SNAPSHOT of these values, which is what actually
 * governs a certificate that has already been issued. See `TrainingRecord`.
 */
export interface CourseTerms {
  /** Months a certificate stays valid. Null means it does not expire. */
  readonly validityMonths: number | null
  /** Months until a refresher is due. Null means "when it expires". */
  readonly refresherMonths: number | null
  /** Percentage needed to pass. Null means the course has no assessment. */
  readonly passMark: number | null
}

/**
 * A validity period, or null when the course does not expire.
 *
 * ── Zero is refused, not treated as "never" ──────────────────────────────────
 *
 * The reference implementation coerced its validity field with `Number(x) || 0` and
 * then read 0 as "never expires", which collapses two opposite meanings into one
 * value: a blank field (nobody has said) and a typed zero (somebody said zero).
 * Here blank/null means never, and 0 is a validation error with a message saying
 * why — a certificate valid for zero months would expire the day it was issued,
 * which is never what anyone intends.
 */
export const validityPeriodOf = (months: unknown): number | null =>
  typeof months === 'number' && Number.isInteger(months) && months > 0 ? months : null

/**
 * When a certification completed on `completedOn` expires. Null when it does not.
 *
 * Null for every reason a caller has to handle anyway: no completion date, an
 * unreadable one, or a course with no validity period. Returning null rather than
 * throwing is what lets a CSV import row with a mistyped date produce a record
 * flagged as `unknown` instead of aborting the whole import — and `unknown` is
 * visible on the register, which is the point.
 */
export const expiryFrom = (
  completedOn: unknown,
  validityMonths: unknown,
): CalendarDate | null => {
  const months = validityPeriodOf(validityMonths)
  return months === null ? null : addMonths(completedOn, months)
}

/**
 * When the refresher is due.
 *
 * ── Why a refresher interval is not the same as a validity period ────────────
 *
 * The reference had one field for both, which means the only prompt anyone ever
 * gets is at expiry — by which time the certification has already lapsed and the
 * person is, for a statutory course, no longer allowed to do the work. A refresher
 * interval that is shorter than the validity is what puts the retraining BEFORE the
 * cliff edge: 36-month validity with a 33-month refresher gives three months to
 * find a course place.
 *
 * Falls back to the validity period when no refresher interval is set, so the
 * field being optional does not mean "never prompt". `validateTrainingCourse`
 * refuses a refresher interval longer than the validity, because a refresher due
 * after the certificate has already expired is not a refresher.
 */
export const refresherDueFrom = (
  completedOn: unknown,
  terms: Pick<CourseTerms, 'validityMonths' | 'refresherMonths'>,
): CalendarDate | null => {
  const months = validityPeriodOf(terms.refresherMonths) ?? validityPeriodOf(terms.validityMonths)
  return months === null ? null : addMonths(completedOn, months)
}

// ── The stored records ───────────────────────────────────────────────────────

/**
 * A course in the catalogue.
 *
 * ── Why this one is org-level when everything else is placed ──────────────────
 *
 * `siteId` is null and there is no `region` or `entity`. A course catalogue
 * duplicated per site is exactly the duplication this rebuild exists to remove: the
 * same "First Aid at Work, 36 months" would exist forty times, the fortieth copy
 * would say 24 months, and the compliance figure for two sites would then mean
 * different things while looking identical.
 *
 * The consequence is that authority over the catalogue is an ORG_WIDE question. See
 * the authority section at the foot of this file for what that costs and why it is
 * the right cost.
 */
export interface TrainingCourse extends BaseDocument {
  /** Always null: a catalogue entry belongs to no location. */
  readonly siteId: null

  /** Also the document id — the code is the catalogue's natural key. */
  readonly code: string
  readonly title: string
  readonly courseType: string
  readonly topic: string
  readonly deliveryMode: string
  readonly awardingBody: string

  readonly validityMonths: number | null
  readonly refresherMonths: number | null
  readonly passMark: number | null

  readonly mandatory: boolean
  readonly requiredForGroups: readonly string[]
  readonly requiredForJobs: readonly string[]

  readonly description: string
  /** A stage from COURSE_GRANULARITY.workflow. */
  readonly status: string
}

export type TrainingCourseInput = Omit<
  TrainingCourse,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** The terms a record snapshots when it is issued from this course. */
export const courseTerms = (course: Pick<TrainingCourse, 'validityMonths' | 'refresherMonths' | 'passMark'>): CourseTerms => ({
  validityMonths: validityPeriodOf(course.validityMonths),
  refresherMonths: validityPeriodOf(course.refresherMonths),
  passMark:
    typeof course.passMark === 'number' && Number.isFinite(course.passMark)
      ? course.passMark
      : null,
})

/**
 * One delivery of one course.
 *
 * Placed at a site, with `region` and `entity` denormalised on for the same reason
 * every other record carries them: an authorization decision must be answerable
 * from the document alone, with no lookup of the site register per row.
 *
 * There is no attendee list on this document. Attendance IS the training record —
 * one row per person, carrying that person's outcome and expiry — because a second
 * list of names here would be a second place that can disagree about whether
 * somebody passed, and the register would have no way to say which was right.
 * `attendanceOf` derives the roll from the records instead.
 */
export interface TrainingSession extends BaseDocument {
  readonly siteId: string
  readonly region: string
  readonly entity: string

  readonly courseCode: string
  /** Denormalised for lists and exports; the catalogue remains authoritative. */
  readonly courseTitle: string

  readonly heldOn: CalendarDate | null
  readonly venue: string
  readonly deliveryMode: string
  readonly durationHours: number | null

  readonly trainerName: string
  readonly trainerOrg: string
  readonly notes: string

  /** A stage from SESSION_GRANULARITY.workflow. */
  readonly status: string
}

export type TrainingSessionInput = Omit<
  TrainingSession,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/**
 * One person's certification against one course.
 *
 * ── Why this is a top-level collection and not a subcollection of a session ───
 *
 * The obvious modelling is records under sessions, the way injuries sit under
 * incidents. It is wrong here for two reasons.
 *
 * A certification does not need a session. A new starter arrives holding a valid
 * abrasive-wheels certificate obtained at a previous employer; that has to be
 * recordable, and under a session-owned model there would be no session to hang it
 * on. `sessionId` is therefore nullable and this is the parent, not the child.
 *
 * And the load-bearing query is "who expires in the next 30 days, across the whole
 * organization". Against a subcollection that is a collection-group range query on
 * an encrypted-neighbourhood document; against a top-level collection it is an
 * ordinary indexed range on `expiresOn`, which is why that field is plain.
 *
 * ── The snapshot fields, and why they are not looked up ───────────────────────
 *
 * `courseTitle` and `validityMonths` are copied from the course at issue. Not for
 * speed: for correctness. A certificate issued under a 36-month validity does not
 * become a 24-month certificate because somebody edited the catalogue afterwards.
 * The stored expiry date is the fact; the snapshot is what explains it.
 */
export interface TrainingRecord extends BaseDocument {
  readonly siteId: string
  readonly region: string
  readonly entity: string

  /** Sealed. Never readable by this layer or the server. */
  readonly personName: string
  /** Sealed, and blind-indexed under `idx_personId`. */
  readonly personId: string
  readonly personKind: string
  /** Plain: the competency matrix groups by it. See the schema for the trade-off. */
  readonly jobFunction: string

  readonly courseCode: string
  readonly courseTitle: string
  /** Null when the certification was obtained outside this organization. */
  readonly sessionId: string | null

  readonly outcome: string
  readonly completedOn: CalendarDate | null
  readonly score: number | null
  /** Sealed. */
  readonly certificateNo: string
  /** Sealed. */
  readonly notes: string

  /**
   * Plain, indexed, and the field the whole module turns on.
   *
   * Null means the certification does not expire. That is different from an
   * unreadable or absent date on a course that DOES expire, which is why
   * `validityMonths` is stored beside it — see `certificationState`.
   */
  readonly expiresOn: CalendarDate | null
  /** The course's validity at the moment of issue. Null means "does not expire". */
  readonly validityMonths: number | null
  readonly refresherDueOn: CalendarDate | null

  /** A stage from TRAINING_RECORD_GRANULARITY.workflow. */
  readonly status: string
}

export type TrainingRecordInput = Omit<
  TrainingRecord,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** A session's or record's scope target, in the one shape every check takes. */
export const trainingTarget = (
  record: Pick<TrainingSession, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: record.siteId,
  region: record.region,
  entity: record.entity,
})

// ── Certification state ──────────────────────────────────────────────────────

/**
 * The warning window, in days.
 *
 * 30 days, matching `DUE_SOON_DAYS` in equipment.ts and `REVIEW_DUE_SOON_DAYS` in
 * risk.ts. Consistency is the argument: "due soon" appears on three registers and
 * a safety officer who learns it means one month on one page should not have to
 * relearn it on another.
 *
 * 60 days was the alternative, on the grounds that renewing a certification means
 * booking a course place and releasing somebody from the line, which has a longer
 * lead time than booking a contractor. It was rejected because a platform-wide
 * horizon that means the same thing everywhere is worth more than a per-module
 * horizon that is individually better tuned — and because the window is a
 * parameter, so an org that needs 90 days passes 90 rather than being told 30.
 */
export const TRAINING_EXPIRY_SOON_DAYS = 30

/**
 * Ordered worst-first. Every state is one of these and the order is the work order.
 *
 * `not_recorded` is worst because there is no evidence the person has ever done the
 * course. `not_certified` is next: they attempted it and did not pass, so at least
 * the gap is known about and has a date on it.
 *
 * `unknown` sits between `expiring` and `valid`, for the same reason equipment's
 * `unknown` does: a record whose course expires but whose expiry date is missing or
 * unreadable is NOT compliant — nobody knows when it lapsed — so it must not sort
 * below a certificate with a date in the future. It ranks below `expired` and
 * `expiring` because those are known failures against a known date, and a known
 * failure outranks a gap in the record.
 *
 * `never_expires` is separated from `valid` rather than folded into it because
 * "in date until 2029-04-30" and "does not lapse" are different facts, and a
 * register that showed them identically would leave a reader unable to tell whether
 * a blank expiry column meant safe or unrecorded.
 */
export const CERTIFICATION_STATES = [
  'not_recorded',
  'not_certified',
  'expired',
  'expiring',
  'unknown',
  'valid',
  'never_expires',
] as const
export type CertificationState = (typeof CERTIFICATION_STATES)[number]

export const CERTIFICATION_STATE_RANK: Readonly<Record<CertificationState, number>> = {
  not_recorded: 0,
  not_certified: 1,
  expired: 2,
  expiring: 3,
  unknown: 4,
  valid: 5,
  never_expires: 6,
}

/**
 * The word shown beside the badge.
 *
 * Every state has one, because colour must never be the only carrier of meaning:
 * red and amber are indistinguishable to a red-green colourblind reader, and this
 * is the list that says whether a person is allowed to do the work they are about
 * to do.
 */
export const CERTIFICATION_STATE_LABELS: Readonly<Record<CertificationState, string>> = {
  not_recorded: 'Not trained',
  not_certified: 'Not certified',
  expired: 'Expired',
  expiring: 'Expiring soon',
  unknown: 'Expiry not recorded',
  valid: 'In date',
  never_expires: 'No expiry',
}

/**
 * The states in which a person holds the competency TODAY.
 *
 * `expiring` is included, and that is the decision most likely to be questioned. A
 * certificate that expires in three weeks is valid today: the person may lawfully
 * do the work, and counting them as non-compliant would make the compliance figure
 * useless as a measure of legality — it would never reach 100% in any organization
 * large enough to always have somebody inside the window. The renewal is chased
 * through the `expiring` count, which is reported separately and is what the
 * training coordinator actually works from.
 */
export const CERTIFIED_STATES: readonly CertificationState[] = [
  'valid',
  'expiring',
  'never_expires',
]

export const isCertified = (state: CertificationState): boolean =>
  CERTIFIED_STATES.includes(state)

export interface CertificationStatus {
  readonly state: CertificationState
  readonly expiresOn: CalendarDate | null
  /** Days from today until expiry. Negative when past, null when there is none. */
  readonly daysUntilExpiry: number | null
  readonly refresherDueOn: CalendarDate | null
  readonly daysUntilRefresher: number | null
}

/** The parts of a record that decide its state. Nothing else is consulted. */
export interface CertificationInputs {
  readonly outcome: string
  readonly expiresOn: CalendarDate | null
  readonly validityMonths: number | null
  readonly refresherDueOn?: CalendarDate | null | undefined
}

/**
 * Where one certification stands.
 *
 * PURE: dates in, a category out. No clock, no I/O, no stored flag.
 *
 * `today` is supplied by the caller because which day it is depends on the SITE's
 * timezone — see Site.timeZone — and a server in UTC disagrees with a site in
 * Asia/Kolkata about the date for five and a half hours out of every twenty-four.
 * Long enough to report a certificate expiring today as expired since 18:30
 * yesterday. Callers get it from `Clock.today(site.timeZone)`.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   outcome does not certify              → 'not_certified'  (daysUntilExpiry null)
 *   expiresOn <  today                     → 'expired'        (negative)
 *   expiresOn == today                     → 'expiring'       (0)
 *   0 < daysUntilExpiry <= window          → 'expiring'
 *   daysUntilExpiry >  window              → 'valid'
 *   no expiresOn, course never expires     → 'never_expires'  (null)
 *   no or unreadable expiresOn, otherwise  → 'unknown'        (null)
 *
 * Expiring TODAY is `expiring`, not `expired`: the certificate is valid for the
 * whole of the day printed on it, and calling it expired at 00:01 stops somebody
 * from working a shift they are lawfully certified for. The day AFTER is expired,
 * with no gap between the two — every date falls in exactly one bucket.
 *
 * Exactly `expiringWithinDays` away is INSIDE the window. The off-by-one in the
 * other direction is the dangerous one: an exclusive bound at 30 days means a
 * certificate expiring in exactly a month reads as in date, and a monthly
 * compliance review never sees it until it has already lapsed.
 *
 * The outcome check comes FIRST, before any date. A failed assessment with an
 * expiry date somehow stored on it must read as not certified rather than as in
 * date; `trainingRecordErrors` refuses that combination on write, and this refuses
 * to be fooled by one that arrived some other way.
 */
export function certificationState(
  record: CertificationInputs,
  today: CalendarDate,
  expiringWithinDays: number = TRAINING_EXPIRY_SOON_DAYS,
): CertificationStatus {
  // A malformed `today` is a programming error, and the wrong response to it is a
  // reassuring answer. Reporting an entire workforce as certified because a clock
  // handed us rubbish is the failure this module exists to prevent, so it throws —
  // the same decision, for the same reason, as `dueLevelFor` in equipment.ts.
  if (dayNumber(today) === null) {
    throw new TypeError(`certificationState needs today as YYYY-MM-DD, got "${String(today)}"`)
  }

  const refresherDueOn =
    dayNumber(record.refresherDueOn) === null ? null : (record.refresherDueOn as CalendarDate)
  const daysUntilRefresher = refresherDueOn === null ? null : daysUntil(refresherDueOn, today)

  const shell = { refresherDueOn, daysUntilRefresher } as const

  if (!isCertifyingOutcome(record.outcome)) {
    return { state: 'not_certified', expiresOn: null, daysUntilExpiry: null, ...shell }
  }

  const expiresOn = dayNumber(record.expiresOn) === null ? null : (record.expiresOn as CalendarDate)

  if (expiresOn === null) {
    // Absent expiry means two opposite things, and telling them apart is the whole
    // reason the record snapshots its validity period. A course with no validity
    // legitimately has no expiry; a course WITH one and no date is a record whose
    // compliance cannot be established, and the honest answer to that is not "fine".
    const state = validityPeriodOf(record.validityMonths) === null ? 'never_expires' : 'unknown'
    return { state, expiresOn: null, daysUntilExpiry: null, ...shell }
  }

  const days = daysUntil(expiresOn, today)
  // Unreachable — dayNumber already accepted both dates — but claiming a valid
  // certification on the strength of that assumption is the one direction this
  // must never fail in.
  if (days === null) {
    return { state: 'unknown', expiresOn, daysUntilExpiry: null, ...shell }
  }

  const state: CertificationState =
    days < 0 ? 'expired' : days <= expiringWithinDays ? 'expiring' : 'valid'

  return { state, expiresOn, daysUntilExpiry: days, ...shell }
}

/** The worst of a set of states, or 'not_recorded' when there are none. */
export function worstCertificationState(
  states: readonly CertificationState[],
): CertificationState {
  if (states.length === 0) return 'not_recorded'
  return states.reduce((worst, state) =>
    CERTIFICATION_STATE_RANK[state] < CERTIFICATION_STATE_RANK[worst] ? state : worst,
  )
}

/** The best of a set of states, or 'not_recorded' when there are none. */
export function bestCertificationState(
  states: readonly CertificationState[],
): CertificationState {
  if (states.length === 0) return 'not_recorded'
  return states.reduce((best, state) =>
    CERTIFICATION_STATE_RANK[state] > CERTIFICATION_STATE_RANK[best] ? state : best,
  )
}

// ── Which record governs ─────────────────────────────────────────────────────

/**
 * Of several records for the same person and course, the one that decides whether
 * they are certified today.
 *
 * ── Why not simply the most recent completion ────────────────────────────────
 *
 * That is what the reference did (`latestByEmployeeCourse` keeps the greatest
 * `completedOn` per person and course), and it produces a wrong answer in a case
 * that happens: somebody passes in January with a three-year validity, then fails a
 * re-assessment in February. Most-recent-completion picks the February failure and
 * reports them as not certified — while they are still holding a certificate that
 * is valid for another two years and eleven months. The register would be telling a
 * supervisor to stand somebody down who is lawfully qualified.
 *
 * So the BEST state wins, and completion date only breaks the tie. Ordering by the
 * state ranking rather than by date is what makes "does this person hold a valid
 * certification" the question being answered, which is the question compliance
 * asks. A later failure is still visible — it is on the record list, and it is
 * exactly what an assessor follows up — it just does not revoke a certificate that
 * nobody has revoked.
 *
 * Ties are broken by furthest expiry then latest completion then id, so the choice
 * is total and stable: an unstable choice would make the register reorder between
 * renders and read as the data changing when it has not.
 */
export function governingRecord<
  T extends CertificationInputs & { readonly completedOn: CalendarDate | null; readonly id?: string },
>(records: readonly T[], today: CalendarDate, expiringWithinDays?: number): T | null {
  let best: { record: T; state: CertificationState } | null = null

  for (const record of records) {
    const state = certificationState(record, today, expiringWithinDays).state
    if (best === null) {
      best = { record, state }
      continue
    }

    const rank = CERTIFICATION_STATE_RANK[state] - CERTIFICATION_STATE_RANK[best.state]
    const decision =
      rank !== 0
        ? rank
        : (record.expiresOn ?? '').localeCompare(best.record.expiresOn ?? '') ||
          (record.completedOn ?? '').localeCompare(best.record.completedOn ?? '') ||
          (record.id ?? '').localeCompare(best.record.id ?? '')

    if (decision > 0) best = { record, state }
  }

  return best?.record ?? null
}

/**
 * The records that make up a session's roll.
 *
 * Derived rather than stored, so there is exactly one place a person's outcome for
 * a session lives. Sorted by outcome then by nothing else the server can read —
 * `personName` is sealed, so an alphabetical roll can only be assembled in a
 * browser after decryption. Stating that here saves the next reader from looking
 * for the sort that is missing.
 */
export const attendanceOf = <T extends { readonly sessionId: string | null }>(
  records: readonly T[],
  sessionId: string,
): readonly T[] => records.filter((r) => r.sessionId === sessionId)

// ── The competency matrix ────────────────────────────────────────────────────

/** Who a person is, as far as required training is concerned. */
export interface PersonProfile {
  /** Matched against a course's `requiredForGroups`. */
  readonly groups: readonly string[]
  /** Matched against a course's `requiredForJobs`. */
  readonly jobFunction: string | null
}

/** The parts of a course that decide whether somebody needs it. */
export interface CourseRequirement {
  readonly code: string
  readonly title: string
  readonly mandatory: boolean
  readonly requiredForGroups: readonly string[]
  readonly requiredForJobs: readonly string[]
  readonly status: string
}

/**
 * Is this course required of this person?
 *
 * Two independent axes, matching the schema: a GROUP ("All Employees", "First
 * Aiders") and a JOB FUNCTION ("Forklift / MHE Operator"). Either one matching is
 * enough, because they answer different questions — everybody needs the fire
 * induction, and only the forklift drivers need the MHE licence, and a forklift
 * driver needs both.
 *
 * A retired course is required of nobody. The records issued under it stay valid
 * and stay readable, but a course the org has withdrawn must not generate new gaps
 * — otherwise retiring a superseded standard makes the whole workforce
 * non-compliant against a course that no longer exists to be taken.
 */
export function isRequiredFor(course: CourseRequirement, person: PersonProfile): boolean {
  if (course.status === 'retired' || course.status === 'draft') return false
  if (course.requiredForGroups.some((g) => person.groups.includes(g))) return true
  return person.jobFunction !== null && course.requiredForJobs.includes(person.jobFunction)
}

export const requiredCoursesFor = <T extends CourseRequirement>(
  courses: readonly T[],
  person: PersonProfile,
): T[] => courses.filter((course) => isRequiredFor(course, person))

export interface CompetencyCell {
  readonly courseCode: string
  readonly courseTitle: string
  readonly mandatory: boolean
  readonly state: CertificationState
  readonly expiresOn: CalendarDate | null
  readonly daysUntilExpiry: number | null
}

export interface CompetencyRow {
  readonly cells: readonly CompetencyCell[]
  /** Required courses the person holds today. */
  readonly held: number
  readonly required: number
  /**
   * Percentage of required courses held, or null when nothing is required.
   *
   * Null, not 100. The reference returned 100 when an org had defined no mandatory
   * courses, which reports perfect compliance to an organization that has not yet
   * said what compliance means — a flattering number that would sit on a dashboard
   * indefinitely. Null forces the caller to say "no requirements defined", which is
   * the true statement and the one that prompts somebody to define them.
   */
  readonly percent: number | null
  /** Required courses with no record at all, and required courses expired. */
  readonly gaps: readonly CompetencyCell[]
  /** Worst state across the required courses. */
  readonly worst: CertificationState
}

/**
 * One person's row of the matrix.
 *
 * `records` is that person's records only — the caller has already matched them,
 * because matching means comparing a sealed `personId` and only a browser holding
 * the key, or a blind-index lookup, can do that. Passing pre-matched records keeps
 * this function pure and keeps the encryption boundary out of it.
 */
export function competencyRow<
  T extends CertificationInputs & {
    readonly courseCode: string
    readonly completedOn: CalendarDate | null
    readonly id?: string
  },
>(
  courses: readonly CourseRequirement[],
  records: readonly T[],
  person: PersonProfile,
  today: CalendarDate,
  expiringWithinDays?: number,
): CompetencyRow {
  const required = requiredCoursesFor(courses, person)

  const cells: CompetencyCell[] = required.map((course) => {
    const forCourse = records.filter((r) => r.courseCode === course.code)
    const governing = governingRecord(forCourse, today, expiringWithinDays)

    // No record at all is 'not_recorded', which is deliberately the WORST state
    // rather than a blank. A person with no record against a mandatory course is
    // the single most important row in this module, and rendering it as an empty
    // cell is how it gets scrolled past.
    if (!governing) {
      return {
        courseCode: course.code,
        courseTitle: course.title,
        mandatory: course.mandatory,
        state: 'not_recorded',
        expiresOn: null,
        daysUntilExpiry: null,
      }
    }

    const status = certificationState(governing, today, expiringWithinDays)
    return {
      courseCode: course.code,
      courseTitle: course.title,
      mandatory: course.mandatory,
      state: status.state,
      expiresOn: status.expiresOn,
      daysUntilExpiry: status.daysUntilExpiry,
    }
  })

  const held = cells.filter((c) => isCertified(c.state)).length

  return {
    cells,
    held,
    required: cells.length,
    percent: cells.length === 0 ? null : Math.round((held / cells.length) * 100),
    gaps: cells.filter((c) => !isCertified(c.state)),
    worst: worstCertificationState(cells.map((c) => c.state)),
  }
}

// ── Register-level views ─────────────────────────────────────────────────────

export type TrainingSummary = Readonly<Record<CertificationState, number>>

const emptySummary = (): Record<CertificationState, number> => ({
  not_recorded: 0,
  not_certified: 0,
  expired: 0,
  expiring: 0,
  unknown: 0,
  valid: 0,
  never_expires: 0,
})

/**
 * How many records sit at each state. For the register header.
 *
 * Counts RECORDS, not people. A person with three lapsed certificates contributes
 * three to `expired`, and that is the right unit for this figure: it is the size of
 * the renewal backlog. Per-person compliance is `competencyRow`, which is a
 * different question and has a different denominator — conflating the two is how a
 * dashboard ends up with two numbers that disagree.
 */
export function summariseTraining<T extends CertificationInputs>(
  records: readonly T[],
  today: CalendarDate,
  expiringWithinDays?: number,
): TrainingSummary {
  const counts = emptySummary()
  for (const record of records) {
    counts[certificationState(record, today, expiringWithinDays).state] += 1
  }
  return counts
}

/**
 * Records expiring within `days`, INCLUDING ones already expired.
 *
 * Including the overdue ones is deliberate. "Expiring within 30 days" as a
 * forward-only window silently drops the certificates that have already lapsed —
 * which are the most urgent items in the module — so a coordinator working from
 * that list would never see them. The reference made the same choice and labelled
 * its tile "Includes overdue"; the label is doing real work and callers should keep
 * it.
 */
export function expiringWithin<T extends CertificationInputs>(
  records: readonly T[],
  today: CalendarDate,
  days: number = TRAINING_EXPIRY_SOON_DAYS,
): T[] {
  return records.filter((record) => {
    const state = certificationState(record, today, days).state
    return state === 'expired' || state === 'expiring'
  })
}

/**
 * Worst first, then by soonest expiry.
 *
 * The tie-break is not cosmetic: without a total order the list reorders between
 * renders for records at the same state, which reads as the data changing when it
 * has not. `personName` cannot be part of it — it is sealed, so the server has no
 * name to sort by.
 */
export function sortByCertificationUrgency<
  T extends CertificationInputs & { readonly courseCode: string; readonly id?: string },
>(records: readonly T[], today: CalendarDate, expiringWithinDays?: number): T[] {
  return [...records].sort((a, b) => {
    const sa = certificationState(a, today, expiringWithinDays)
    const sb = certificationState(b, today, expiringWithinDays)
    return (
      CERTIFICATION_STATE_RANK[sa.state] - CERTIFICATION_STATE_RANK[sb.state] ||
      (sa.expiresOn ?? '9999-12-31').localeCompare(sb.expiresOn ?? '9999-12-31') ||
      a.courseCode.localeCompare(b.courseCode) ||
      (a.id ?? '').localeCompare(b.id ?? '')
    )
  })
}

/**
 * The lower bound for an expiry range query.
 *
 * A datastore range on `expiresOn` needs both ends. Without a floor, the query
 * `expiresOn <= today+30` would also match every record whose expiry is null — the
 * ones that never expire — and report certifications that cannot lapse as about to.
 * Null sorts before any string in Firestore, so an explicit string floor excludes
 * them while KEEPING the already-expired ones, which is the behaviour
 * `expiringWithin` documents and the reference implementation used the same
 * sentinel for.
 */
export const EXPIRY_QUERY_FLOOR = '1970-01-01'

// ── Runtime schema options ───────────────────────────────────────────────────

/**
 * Turn free-text reference fields into closed choices, using live data.
 *
 * ── Why a schema is adjusted at request time at all ──────────────────────────
 *
 * `courseCode` on a session, and `courseCode`/`sessionId` on a record, are
 * references to other documents. The right control for them is a picker, and the
 * right validation is "must be one of these" — which the schema engine already
 * does, for free, for a `select`. But a SHIPPED schema cannot list an org's own
 * course codes, and `validateSchema` rightly refuses a `select` with no options.
 *
 * So the shipped field is `text` and this upgrades it to `select` for the duration
 * of one request. Two consequences worth being explicit about:
 *
 *   · The result is never persisted or published. `assessSchemaChange` would
 *     correctly call a text→select change on a core field dangerous; this is a
 *     VIEW of the schema, not an edit to it.
 *   · When there is nothing to offer, the field stays text. That matters on day
 *     one: an org with an empty catalogue can still record the certifications its
 *     staff already hold, instead of meeting a dropdown with no entries.
 *
 * A field that is already a `select` is left alone, so an org that has customised
 * one keeps its own options.
 */
export function withCatalogueOptions(
  schema: ModuleSchema,
  options: Readonly<Record<string, readonly string[]>>,
): ModuleSchema {
  const fields: FieldDefinition[] = schema.fields.map((field) => {
    const choices = options[field.key]
    if (field.type !== 'text' || !choices || choices.length === 0) return field
    return { ...field, type: 'select', options: [...choices] }
  })

  return { ...schema, fields }
}

// ── Validation ───────────────────────────────────────────────────────────────

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/**
 * A course code becomes the document id, so it has to be a legal one.
 *
 * Firestore rejects ids containing `/`, the ids `.` and `..`, and anything of the
 * form `__name__`. Catching it here turns a cryptic write failure into a message
 * beside the field the user typed it into. Same check, same reasons, as
 * `isUsableSerialNo` in equipment.ts.
 */
export function isUsableCourseCode(code: string): boolean {
  const trimmed = code.trim()
  return (
    trimmed !== '' &&
    trimmed.length <= 40 &&
    !trimmed.includes('/') &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !/^__.*__$/.test(trimmed)
  )
}

/**
 * Coherence checks for a course, ON TOP of validateAgainstSchema.
 *
 * The schema already states requiredness, ranges and options. These are the
 * relationships BETWEEN fields, which a field definition has no vocabulary for.
 */
export function courseCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  alreadyInvalid: ReadonlySet<string> = new Set(),
): FieldError[] {
  const errors: FieldError[] = []
  const push = (field: string, message: string) => {
    if (!alreadyInvalid.has(field)) errors.push({ field, message })
  }

  const code = values['code']
  if (blank(code)) {
    push('code', 'Course code is required')
  } else if (typeof code !== 'string' || !isUsableCourseCode(code)) {
    push(
      'code',
      'The course code is the catalogue entry’s permanent id, so it cannot contain "/" or be ' +
        'longer than 40 characters.',
    )
  }

  const validity = values['validityMonths']
  const refresher = values['refresherMonths']

  // Zero, specifically. The schema's `min: 1` catches it too, but only when the
  // value arrives as a number — and this is the one wrong answer worth naming,
  // because the reference treated it as a synonym for "never expires" and an org
  // migrating from it will type it expecting that.
  if (validity === 0) {
    push(
      'validityMonths',
      'A validity of 0 months would expire the certificate on the day it was issued. Leave this ' +
        'blank if the certification does not expire.',
    )
  }
  if (refresher === 0) {
    push(
      'refresherMonths',
      'A refresher due after 0 months would be overdue immediately. Leave it blank to be ' +
        'prompted when the certificate expires.',
    )
  }

  // ── The rule this catalogue exists to enforce ──────────────────────────────
  //
  // A refresher interval longer than the validity means the prompt to retrain
  // arrives AFTER the certificate has lapsed, which is precisely the silent gap the
  // refresher field was added to close. Equality is allowed: it says "retrain at
  // expiry", which is a legitimate if tight policy and is also the behaviour when
  // the field is left blank.
  const v = validityPeriodOf(validity)
  const r = validityPeriodOf(refresher)
  if (v !== null && r !== null && r > v) {
    push(
      'refresherMonths',
      `The refresher would be due after ${r} months, but the certificate only lasts ${v}. The ` +
        `prompt to retrain would arrive after it had already expired, which is the gap this ` +
        `field exists to prevent. Set it to ${v} or less.`,
    )
  }
  // A refresher interval on a course that never expires has nothing to precede.
  // Refused rather than ignored: stored, it would generate a due date on a
  // certification that cannot lapse, and nobody could explain the prompt.
  if (v === null && r !== null) {
    push(
      'refresherMonths',
      'This course has no validity period, so its certification never expires and there is ' +
        'nothing for a refresher to be due before. Set a validity period, or clear this.',
    )
  }

  // ── A mandatory course nobody is required to take ──────────────────────────
  //
  // `mandatory` is the flag a compliance report filters on. A mandatory course
  // attached to no group and no job function applies to nobody, so it contributes
  // nothing to any figure and yet reads on the catalogue as a requirement. That
  // discrepancy is exactly the kind that gets discovered during an audit.
  const groups = values['requiredForGroups']
  const jobs = values['requiredForJobs']
  const targeted =
    (Array.isArray(groups) && groups.length > 0) || (Array.isArray(jobs) && jobs.length > 0)
  if (values['mandatory'] === true && !targeted) {
    push(
      'requiredForGroups',
      'A mandatory course has to say who it is mandatory for, or it applies to nobody and can ' +
        'never appear as a gap. Choose at least one group or job.',
    )
  }

  return errors
}

/**
 * Validate a submitted course.
 *
 * One entry point, two layers: the schema decides what the fields are and validates
 * each one, this adds what a schema cannot say. Callers use this rather than
 * calling `validateAgainstSchema` themselves, so no write path can skip the
 * refresher rule.
 */
export function validateTrainingCourse(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
): FieldError[] {
  const errors = [...validateAgainstSchema(schema, values)]
  const invalid = new Set(errors.map((e) => e.field))
  errors.push(...courseCrossFieldErrors(values, invalid))
  return errors
}

/**
 * Coherence checks for a session.
 *
 * `today` is optional because a session may legitimately be recorded before it is
 * delivered. When it is supplied, a delivered session dated in the future is
 * refused: a certificate issued from it would count its validity from a date that
 * has not happened, so it would be in date before the training took place.
 */
export function sessionCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  today?: CalendarDate,
  alreadyInvalid: ReadonlySet<string> = new Set(),
): FieldError[] {
  const errors: FieldError[] = []
  const push = (field: string, message: string) => {
    if (!alreadyInvalid.has(field)) errors.push({ field, message })
  }

  const heldOn = values['heldOn']
  if (!blank(heldOn) && dayNumber(heldOn) === null) {
    push('heldOn', 'Date delivered must be a real date, as YYYY-MM-DD')
  } else if (!blank(heldOn) && today !== undefined && dayNumber(today) !== null) {
    // `status` is server-owned and is not a form field, so this only fires when the
    // caller passes the merged record — which the server layer does and the form
    // does not. That is the right split: a coordinator drafting next month's
    // schedule must be able to enter a future date without being argued with.
    const ahead = daysUntil(heldOn, today)
    if (ahead !== null && ahead > 0 && values['status'] === 'delivered') {
      push(
        'heldOn',
        `This session is marked as delivered but dated ${ahead} ${ahead === 1 ? 'day' : 'days'} ` +
          `in the future. Every certificate issued from it would count its validity from a date ` +
          `that has not happened yet.`,
      )
    }
  }

  if (blank(values['courseCode'])) {
    push('courseCode', 'Choose the course this session delivers')
  }

  return errors
}

export function validateTrainingSession(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
  today?: CalendarDate,
): FieldError[] {
  const errors = [...validateAgainstSchema(schema, values)]
  const invalid = new Set(errors.map((e) => e.field))
  errors.push(...sessionCrossFieldErrors(values, today, invalid))
  return errors
}

/**
 * Coherence checks for a certification record.
 *
 * ── This function never looks at a sealed field's CONTENT ────────────────────
 *
 * `personName`, `personId`, `certificateNo` and `notes` are sealed in the browser
 * before the record is sent, so on the server they are opaque envelope strings.
 * Anything here that tested their shape would reject every real submission. Their
 * PRESENCE is checked by `validateSealedRecord` in schema-partial.ts, which is the
 * correct division: the schema engine handles what survives sealing, and this
 * handles the relationships between the plaintext fields — which is where every
 * expiry bug lives anyway.
 *
 * That is also why this is exported separately from a single `validateTrainingRecord`
 * wrapper: the browser runs the full schema validator plus this, and the server runs
 * the sealed-record validator plus this. One shared cross-field rule, two callers,
 * no second copy.
 */
export interface RecordCheckContext {
  /**
   * Today at the record's SITE. Optional because a CSV import may have no site
   * resolved yet; when it is absent the future-completion check is skipped rather
   * than guessed at.
   */
  readonly today?: CalendarDate | undefined
  /** Fields the schema validator already rejected, so nothing is reported twice. */
  readonly alreadyInvalid?: ReadonlySet<string> | undefined
}

export function trainingRecordCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  context: RecordCheckContext = {},
): FieldError[] {
  const errors: FieldError[] = []
  const alreadyInvalid = context.alreadyInvalid ?? new Set<string>()
  const push = (field: string, message: string) => {
    if (!alreadyInvalid.has(field)) errors.push({ field, message })
  }

  const outcome = values['outcome']
  if (!blank(outcome) && !isTrainingOutcome(outcome)) {
    push('outcome', `Outcome must be one of: ${TRAINING_OUTCOMES.join(', ')}`)
  }

  const certifies = isCertifyingOutcome(outcome)
  const completedOn = values['completedOn']
  const expiresOn = values['expiresOn']

  for (const [key, label] of [
    ['completedOn', 'Completed on'],
    ['expiresOn', 'Expires on'],
    ['refresherDueOn', 'Refresher due'],
  ] as const) {
    const value = values[key]
    if (!blank(value) && dayNumber(value) === null) {
      push(key, `${label} must be a real date, as YYYY-MM-DD`)
    }
  }

  // ── A certification needs a date it was earned on ──────────────────────────
  //
  // Without one there is nothing to count a validity period from, so the expiry can
  // only ever be typed by hand — and a certificate whose expiry nobody can derive
  // or check is the silent-lapse case this module exists to prevent.
  if (certifies && blank(completedOn)) {
    push(
      'completedOn',
      'A completed course needs the date it was completed. The expiry date is counted from it.',
    )
  }

  // ── Completed in the future ────────────────────────────────────────────────
  //
  // A mistyped year is the commonest way this happens (2027 for 2026), and it is
  // the one data error that makes a certification look BETTER than it is: the
  // validity is counted forward from a date that has not arrived, so a certificate
  // that should already have lapsed reads as in date for another year.
  const today = context.today
  if (today !== undefined && dayNumber(today) !== null && dayNumber(completedOn) !== null) {
    const ahead = daysUntil(completedOn, today)
    if (ahead !== null && ahead > 0) {
      push(
        'completedOn',
        `This is dated ${ahead} ${ahead === 1 ? 'day' : 'days'} in the future. A certification ` +
          `cannot be earned before the training happens, and the expiry would be counted from a ` +
          `date that has not arrived.`,
      )
    }
  }

  // ── An expiry date on a record that certifies nothing ──────────────────────
  //
  // Refused rather than ignored. Stored, the row would present as a certificate
  // with a date on it, and on a register sorted by expiry it would sit among the
  // real ones — reading as "lapsed and needs renewing" when the truth is "was never
  // held". `certificationState` also refuses to be fooled by one; this stops it
  // being written.
  if (!blank(outcome) && !certifies && !blank(expiresOn)) {
    push(
      'expiresOn',
      `An outcome of "${String(outcome)}" does not produce a certification, so it cannot have an ` +
        `expiry date. Clear the date, or change the outcome.`,
    )
  }

  // An expiry before the completion means the two were entered the wrong way round
  // or the wrong year was typed. Either way the certificate would read as expired
  // from the moment it was issued.
  if (dayNumber(completedOn) !== null && dayNumber(expiresOn) !== null) {
    const span = daysUntil(expiresOn, completedOn)
    if (span !== null && span < 0) {
      push(
        'expiresOn',
        `The expiry (${String(expiresOn)}) is before the completion date (${String(completedOn)}), ` +
          `so this certificate would have been expired the day it was issued.`,
      )
    }
  }

  // ── The course expires and this record does not say when ──────────────────
  //
  // Only checkable when the record carries its validity snapshot, which the server
  // stamps. It is the check that closes the loop: a record derived from a course
  // with a 36-month validity and no expiry date would sit in the register as
  // `unknown` for ever, appearing on no expiry report and prompting nobody.
  const validity = validityPeriodOf(values['validityMonths'])
  if (certifies && validity !== null && blank(expiresOn)) {
    push(
      'expiresOn',
      `This course’s certification lasts ${validity} months, so this record needs an expiry ` +
        `date. Leave it blank and it appears on no expiry report at all.`,
    )
  }

  const score = values['score']
  if (typeof score === 'number' && (score < 0 || score > 100)) {
    push('score', 'Score must be between 0 and 100')
  }

  return errors
}

/**
 * Cross-field checks that need the course, not just the record.
 *
 * Split out because the course is not always available — a CSV import row may name
 * a code that does not resolve — and a validator that required it would have to
 * either refuse the row for the wrong reason or skip these checks silently.
 */
export function recordAgainstCourseErrors(
  values: Readonly<Record<string, unknown>>,
  terms: CourseTerms,
): FieldError[] {
  const errors: FieldError[] = []
  const outcome = values['outcome']
  const score = values['score']

  // ── An unassessed outcome on a course that has an assessment ───────────────
  //
  // 'Attended (not assessed)' certifies, which is right for a toolbox talk. On a
  // course with a pass mark it would issue a competency to somebody who never sat
  // the test — the exact hole the outcome list could otherwise be used to walk
  // through.
  if (terms.passMark !== null && outcome === 'Attended (not assessed)') {
    errors.push({
      field: 'outcome',
      message:
        `This course is assessed — it has a pass mark of ${terms.passMark}% — so an attendance ` +
        `record cannot stand in for it. Record whether the person passed or failed.`,
    })
  }

  // A pass recorded below the pass mark is a certificate that should not exist.
  // Reported against the outcome as well as the score, because either could be the
  // one that is wrong and a message beside only one reads as though the other was
  // accepted.
  if (
    terms.passMark !== null &&
    outcome === 'Passed' &&
    typeof score === 'number' &&
    Number.isFinite(score) &&
    score < terms.passMark
  ) {
    const message =
      `A score of ${score}% is below this course’s pass mark of ${terms.passMark}%, so it cannot ` +
      `be recorded as a pass. Certifying it would put an unqualified person on the competency ` +
      `matrix as qualified.`
    errors.push({ field: 'score', message })
    errors.push({ field: 'outcome', message })
  }

  return errors
}

/**
 * The BROWSER's validation pass over a record, before anything is sealed.
 *
 * This is the only pass that sees the plaintext of the sealed fields, so it is the
 * only one that can check them at all — the same reasoning as the pre-seal
 * validation in injury-panel.tsx. The server runs `validateSealedRecord` plus
 * `trainingRecordCrossFieldErrors` afterwards, which is a narrower check over the
 * same rules rather than a second opinion about them.
 */
export function validateTrainingRecordBeforeSealing(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
  context: RecordCheckContext = {},
): FieldError[] {
  const errors = [...validateAgainstSchema(schema, values)]
  const invalid = new Set(errors.map((e) => e.field))
  errors.push(...trainingRecordCrossFieldErrors(values, { ...context, alreadyInvalid: invalid }))
  return errors
}

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads as
// intent, and so there is no temptation to reach for a role name. There is
// deliberately no hasRole() in rbac.ts and this module adds no substitute.
//
// ── The one thing about this module that will surprise people ────────────────
//
// THE COURSE CATALOGUE IS AUTHORED ORG-WIDE. A Site Admin, a Region Admin and an
// Entity Admin may all READ it and may all record sessions and certifications
// against it, and none of them may change what a course's validity period is.
//
// That falls out of the scoping model rather than being invented here: a course
// belongs to no site, so its target is ORG_WIDE, and `assignmentCovers` returns
// false for every scoped grant against an ORG_WIDE target. Only `admin`, whose
// dimension is the org, reaches it. Exactly the same mechanism that limits
// `edit:org_settings` to an Admin.
//
// It is also the right answer on the merits, and worth stating because the
// restriction looks heavy-handed from a site. A course's `validityMonths` is the
// definition of compliance for every site in the organization: shortening it moves
// nothing, but lengthening it turns a lapsed certificate into a valid one at every
// site at once, and the person under most pressure to make a renewal backlog
// disappear is the person whose backlog it is. So the definition sits with the role
// whose scope is the whole organization, and everybody else gets full read.
//
// READING the catalogue therefore cannot be an ORG_WIDE check, or a Site Admin
// could not see the courses their own people must take. `canViewTrainingCatalogue`
// asks whether the principal holds `view:training` ANYWHERE — the same shape as the
// org-wide-read allowance in listAccessibleSites — because a catalogue is not
// scoped data and there is no narrower question to ask about it.

/**
 * May this principal read the course catalogue?
 *
 * Uses `permissionsFor`, whose own comment says "for UI gating only". That caveat is
 * about SCOPE: the union it returns ignores where a grant reaches, so using it to
 * decide access to a placed record would hand a North Region Admin a South site's
 * data. A catalogue entry has no placement at all, so there is no scope for the
 * check to ignore and the union is the whole question. `listRiskAssessments` uses it
 * the same way and for the same reason.
 */
export const canViewTrainingCatalogue = (principal: Principal): boolean =>
  permissionsFor(principal.assignments).has('view:training')

export const canCreateTrainingCourse = (principal: Principal): boolean =>
  can(principal, 'create:training', ORG_WIDE)

export const canUpdateTrainingCourse = (principal: Principal): boolean =>
  can(principal, 'edit:training', ORG_WIDE)

/** Retiring a course. Soft delete only — records issued under it must survive. */
export const canRetireTrainingCourse = (principal: Principal): boolean =>
  can(principal, 'delete:training', ORG_WIDE)

export const canViewTraining = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:training', target)

export const canExportTraining = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'export:training', target)

export const canCreateTrainingSession = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:training', target)

/**
 * May this principal edit this session, given where it sits and where it would end up?
 *
 * Both placements, for the same reason as `canUpdateEquipment`: checking only the
 * incoming one would let a North Region Admin move another region's session into
 * their own scope, and checking only the existing one would let them push one out
 * of anyone else's oversight.
 */
export const canUpdateTrainingSession = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean =>
  can(principal, 'edit:training', existing) && can(principal, 'edit:training', incoming)

export const canCreateTrainingRecord = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:training', target)

export const canUpdateTrainingRecord = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean =>
  can(principal, 'edit:training', existing) && can(principal, 'edit:training', incoming)

/**
 * Withdrawing a certification record. Soft delete, always.
 *
 * `delete:training` is deliberately narrower than edit: a Site Admin holds create
 * and edit but not delete, so removing a certification from the register is a
 * decision for the wider-scoped admins. A record that was issued and then deleted
 * leaves an audit with a hole in it exactly where an investigator would look — was
 * this person trained on the day of the incident?
 */
export const canDeleteTrainingRecord = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:training', target)

/** The module ids, re-exported here so a server layer imports one thing. */
export const TRAINING_MODULE_IDS = [
  COURSE_MODULE_ID,
  SESSION_MODULE_ID,
  TRAINING_RECORD_MODULE_ID,
] as const
