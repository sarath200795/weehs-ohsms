// ─────────────────────────────────────────────────────────────────────────────
// Training & Certifications — courses, sittings, certifications, assignments and
// requests for a place.
//
// ── Four parallel lifecycles, not one stage machine ──────────────────────────
//
// This is the shape the reference implementation has and the shape replicated here.
// The previous version of this file conflated the four into a single vocabulary,
// which is why a certificate could be "delivered" and a session could be "revoked".
// They are on different axes and they are kept apart:
//
//   1. CERTIFICATION   valid → expiring → expired, plus 'none' for a course that
//                      never expires. DERIVED from `expiresOn`, never stored.
//                      'missing' is added by the matrix for a person with no record.
//
//   2. ASSIGNMENT      STORED: assigned → completed, with cancelled as an off-ramp.
//                      Its urgency — open → due_soon → overdue — is DERIVED from
//                      `dueDate` and never stored.
//
//   3. REQUEST         STORED: pending → approved | declined.
//
//   4. SESSION         upcoming → open → closed. DERIVED from the validFrom/validTo
//                      window, never stored.
//
// Only two of the four ever reach the database, and only those two appear in
// rules/55-training.rules. A derived state cannot go stale, and there is no nightly
// job whose failure would report a lapsed workforce as certified.
//
// ── What is NOT in this file ─────────────────────────────────────────────────
//
// The capture forms are not here. Every field, its type, its options and its
// sensitivity live in ./schemas/training.ts and are rendered by SchemaForm and
// validated by validateAgainstSchema. What IS here is what a schema cannot express:
// expiry derivation, the four lifecycles above, which record governs a person's
// competency, the employee × course matrix, the CSV status report, and authority.
//
// ── Why silent failure hurts most in this module ─────────────────────────────
//
// An overdue extinguisher hangs on a wall with a date on it. An expired
// certification is invisible: the person keeps doing the work, the register keeps
// saying they are trained, and the gap surfaces after an incident, as a finding.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate } from './base'
import { dayNumber, daysUntil } from './base'
import { ORG_WIDE, can, permissionsFor, type Principal, type RecordTarget } from './rbac'
import { validateAgainstSchema, type FieldDefinition, type ModuleSchema } from './schema'
import type { FieldError } from './site'
import {
  ASSIGNMENT_MODULE_ID,
  ASSIGNMENT_STATUSES,
  COURSE_MODULE_ID,
  FALLBACK_COURSE_CATEGORY,
  INDIVIDUAL_SELECTION_LABEL,
  REQUEST_MODULE_ID,
  REQUEST_STATUSES,
  SESSION_MODULE_ID,
  TRAINING_RECORD_MODULE_ID,
  type AssignmentGroupMode,
  type AssignmentStatus,
  type DeliveryMode,
  type RequestStatus,
  type SessionMode,
} from './schemas/training'

// The schemas and their vocabularies are re-exported so a consumer has one import
// point for the module rather than having to know that the field definitions live
// in a subdirectory. The dependency runs one way only — this file imports the
// schema file, never the reverse — because `no-circular` in
// .dependency-cruiser.cjs is an error.
export * from './schemas/training'

/** Collections under `organizations/{orgId}/`. */
export const COURSE_COLLECTION = COURSE_MODULE_ID
export const SESSION_COLLECTION = SESSION_MODULE_ID
export const TRAINING_RECORD_COLLECTION = TRAINING_RECORD_MODULE_ID
export const ASSIGNMENT_COLLECTION = ASSIGNMENT_MODULE_ID
export const REQUEST_COLLECTION = REQUEST_MODULE_ID

// ── Month arithmetic ─────────────────────────────────────────────────────────
//
// base.ts owns every DURATION calculation in this platform — dayNumber, daysBetween,
// daysUntil — and this file uses them rather than reimplementing any of them. What
// base.ts does not offer is adding MONTHS, which is not a duration at all: a month
// is between 28 and 31 days long, so "twelve months from now" cannot be expressed as
// a number of days. That is the gap `addMonths` fills.

/**
 * Last day of a month, 1-indexed month.
 *
 * `Date.UTC(y, m, 0)` is day zero of the following month, which is the last day of
 * this one — and it gets February right in leap and non-leap years without a table
 * or a leap-year rule of its own to get wrong.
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
 * 2024-01-31 lands on **2024-02-29**, not 2024-03-02. The day is CLAMPED to the last
 * day of the target month; it never rolls over into the next one.
 *
 * That is what the reference does — `computeExpiry` in lib/status.js clamps with
 * `setDate(0)` — so no already-issued certificate changes its expiry date. It is
 * also the safe direction to be wrong in: clamping never EXTENDS a certification,
 * and rolling 29 February forward to 1 March would make a certificate valid one day
 * longer than the year it was granted for.
 *
 * The cost, stated because it is real: clamping is not injective. Completion on the
 * 29th, 30th and 31st of January all expire on the same day one month later. That is
 * acceptable because an expiry date is a deadline, not an identifier.
 */
export function addMonths(from: unknown, months: unknown): CalendarDate | null {
  // Delegated: base.ts decides what a date is, including rejecting 2026-02-30 and
  // anything that is not a string. The `typeof` half is what narrows the type.
  if (dayNumber(from) === null || typeof from !== 'string') return null
  if (typeof months !== 'number' || !Number.isInteger(months)) return null

  const year = Number(from.slice(0, 4))
  const month = Number(from.slice(5, 7))
  const day = Number(from.slice(8, 10))

  // Counted in absolute months since year 0 so a negative `months` crossing a
  // January boundary works without a special case.
  const absolute = year * 12 + (month - 1) + months
  const targetYear = Math.floor(absolute / 12)
  const targetMonth = absolute - targetYear * 12 + 1

  if (targetYear < 1000 || targetYear > 9999) return null

  const clamped = Math.min(day, lastDayOfMonth(targetYear, targetMonth))
  const result = `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`

  // Checked rather than assumed. A bug here would silently corrupt an expiry.
  return dayNumber(result) === null ? null : result
}

/**
 * A validity period in months, or null when the certification never expires.
 *
 * ── Zero means "never expires" here, and that is a replication ───────────────
 *
 * The reference coerced the field with `Number(x) || 0` and read 0 as "never
 * expires", which collapses two opposite facts onto one value: a blank field
 * (nobody has said) and a typed zero (somebody said zero). The previous
 * implementation refused 0 with a message. The instruction was to replicate, so 0 is
 * accepted and means never — and it is flagged here rather than silently fixed,
 * because an org that means "expires immediately" has no way to say it.
 */
export const validityPeriodOf = (months: unknown): number | null => {
  const n = typeof months === 'number' ? months : Number(months)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * When a certification completed on `completedOn` expires. Null when it does not.
 *
 * Null for every reason a caller has to handle anyway: no completion date, an
 * unreadable one, or a course with no validity period. The reference stored `''`
 * rather than null for "does not expire"; null is used here because the rest of this
 * platform's date fields are `CalendarDate | null` and every consumer below treats
 * a blank string and null identically, so nothing depends on which one arrives.
 */
export const computeExpiry = (
  completedOn: unknown,
  validityMonths: unknown,
): CalendarDate | null => {
  const months = validityPeriodOf(validityMonths)
  return months === null ? null : addMonths(completedOn, months)
}

/** Kept under its previous name too — it is called from the server write path. */
export const expiryFrom = computeExpiry

// ── 1. Certification status (derived) ────────────────────────────────────────

/**
 * The warning window, in days. EXPIRING_WINDOW_DAYS in the reference.
 *
 * 30 days, which also matches `DUE_SOON_DAYS` in equipment.ts and
 * `REVIEW_DUE_SOON_DAYS` in risk.ts — a safety officer who learns what "due soon"
 * means on one register should not have to relearn it on another.
 */
export const EXPIRING_WINDOW_DAYS = 30

/** Kept under its previous name; several call sites read it. */
export const TRAINING_EXPIRY_SOON_DAYS = EXPIRING_WINDOW_DAYS

/**
 * The four states a certification record can be in.
 *
 * `none` means the COURSE never expires, not that the record is missing an expiry
 * date. The reference could not tell those two apart — a record for a 36-month
 * course whose expiry nobody stored reads as 'none', i.e. as safe — and the
 * previous implementation added an `unknown` state for exactly that case. That
 * distinction is gone again with the replication, and it is a real loss of signal:
 * a record with no expiry on a course that expires is now indistinguishable from one
 * that cannot lapse. Stated here rather than quietly re-added.
 */
export const RECORD_STATUSES = ['valid', 'expiring', 'expired', 'none'] as const
export type RecordStatus = (typeof RECORD_STATUSES)[number]

/**
 * What the matrix shows in a cell, which is the four above plus one.
 *
 * 'missing' is not a record state — there is no record — so it belongs to the
 * matrix and not to `recordStatus`.
 */
export const MATRIX_CELL_STATUSES = ['valid', 'expiring', 'expired', 'none', 'missing'] as const
export type MatrixCellStatus = (typeof MATRIX_CELL_STATUSES)[number]

/** The name several call sites already use for a cell-or-record state. */
export type CertificationState = MatrixCellStatus

/**
 * The word and the colour beside each state. STATUS_META in the reference,
 * value-for-value including the hex codes.
 *
 * Every state has a WORD, because colour must never be the only carrier of meaning:
 * red and amber are indistinguishable to a red-green colourblind reader, and this is
 * the list that says whether a person may lawfully do the work they are about to do.
 */
export const STATUS_META: Readonly<
  Record<RecordStatus, { readonly label: string; readonly tone: string; readonly color: string }>
> = {
  valid: { label: 'Valid', tone: 'green', color: '#16a34a' },
  expiring: { label: 'Expiring soon', tone: 'amber', color: '#d97706' },
  expired: { label: 'Expired', tone: 'red', color: '#dc2626' },
  none: { label: 'No expiry', tone: 'gray', color: '#8a7660' },
}

/**
 * The matrix relabels two of them, and this is replicated as-is.
 *
 * 'none' reads as "Completed" in a cell because in that context the reader is asking
 * "has this person done this course", not "when does it lapse". The same stored fact
 * under two labels is a legibility decision, not a data one.
 */
export const CELL_LABEL: Readonly<Record<MatrixCellStatus, string>> = {
  valid: 'Valid',
  expiring: 'Expiring soon',
  expired: 'Expired',
  none: 'Completed',
  missing: 'Not trained',
}

export const CELL_TONE: Readonly<Record<MatrixCellStatus, string>> = {
  valid: 'green',
  expiring: 'amber',
  expired: 'red',
  none: 'green',
  missing: 'gray',
}

/**
 * Worst first. The order is the work order.
 *
 * 'missing' is worst because there is no evidence the person has ever done the
 * course, and rendering it as an empty cell is how it gets scrolled past. 'none'
 * ranks best because a certification that cannot lapse needs nothing done to it.
 */
export const RECORD_STATUS_RANK: Readonly<Record<MatrixCellStatus, number>> = {
  missing: 0,
  expired: 1,
  expiring: 2,
  valid: 3,
  none: 4,
}

/**
 * The states in which a person holds the competency TODAY.
 *
 * `expiring` is included, and it is the inclusion most likely to be questioned. A
 * certificate that expires in three weeks is valid today: the person may lawfully do
 * the work, and counting them non-compliant would mean the figure never reaches 100%
 * in any organisation large enough to always have somebody inside the window. The
 * renewals are chased through the `expiring` count, reported separately.
 */
export const CERTIFIED_STATES: readonly MatrixCellStatus[] = ['valid', 'expiring', 'none']

export const isCertified = (state: MatrixCellStatus): boolean => CERTIFIED_STATES.includes(state)

/**
 * Where one certification stands. PURE: a date in, a category out.
 *
 * `today` is supplied by the caller because which day it is depends on the SITE's
 * timezone — a server in UTC disagrees with a site in Asia/Kolkata about the date
 * for five and a half hours out of every twenty-four, long enough to report a
 * certificate expiring today as expired since 18:30 yesterday.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   no expiresOn                  → 'none'      (the course does not expire)
 *   expiresOn <  today            → 'expired'
 *   expiresOn == today            → 'expiring'
 *   0 < days <= window            → 'expiring'
 *   days > window                 → 'valid'
 *
 * Expiring TODAY is `expiring`, not `expired`: the certificate is valid for the
 * whole of the day printed on it, and calling it expired at 00:01 stops somebody
 * working a shift they are lawfully certified for. Exactly `window` days away is
 * INSIDE the window — an exclusive bound would let a certificate expiring in exactly
 * a month read as in date, and a monthly review would never see it until it lapsed.
 */
export function recordStatus(
  expiresOn: unknown,
  today: CalendarDate,
  expiringWithinDays: number = EXPIRING_WINDOW_DAYS,
): RecordStatus {
  // A malformed `today` is a programming error, and the wrong response to it is a
  // reassuring answer. Reporting a workforce as certified because a clock handed us
  // rubbish is the failure this module exists to prevent, so it throws — the same
  // decision, for the same reason, as `dueLevelFor` in equipment.ts.
  if (dayNumber(today) === null) {
    throw new TypeError(`recordStatus needs today as YYYY-MM-DD, got "${String(today)}"`)
  }
  if (dayNumber(expiresOn) === null) return 'none'

  const days = daysUntil(expiresOn, today)
  if (days === null) return 'none'
  if (days < 0) return 'expired'
  return days <= expiringWithinDays ? 'expiring' : 'valid'
}

/** The parts of a record that decide its state. Nothing else is consulted. */
export interface CertificationInputs {
  readonly expiresOn: CalendarDate | null
  /** False for a requirement with no record behind it at all. Defaults to true. */
  readonly hasRecord?: boolean | undefined
}

export interface CertificationStatus {
  readonly state: MatrixCellStatus
  readonly expiresOn: CalendarDate | null
  /** Days from today until expiry. Negative when past, null when there is none. */
  readonly daysUntilExpiry: number | null
}

/**
 * `recordStatus` with the surrounding facts a register needs, and with the one
 * state that is not a record state — 'missing' — folded in for the matrix.
 */
export function certificationState(
  record: CertificationInputs,
  today: CalendarDate,
  expiringWithinDays: number = EXPIRING_WINDOW_DAYS,
): CertificationStatus {
  if (record.hasRecord === false) {
    return { state: 'missing', expiresOn: null, daysUntilExpiry: null }
  }

  const state = recordStatus(record.expiresOn, today, expiringWithinDays)
  const expiresOn = dayNumber(record.expiresOn) === null ? null : (record.expiresOn as CalendarDate)

  return {
    state,
    expiresOn,
    daysUntilExpiry: expiresOn === null ? null : daysUntil(expiresOn, today),
  }
}

/** The worst of a set of states, or 'missing' when there are none. */
export function worstCertificationState(
  states: readonly MatrixCellStatus[],
): MatrixCellStatus {
  if (states.length === 0) return 'missing'
  return states.reduce((worst, state) =>
    RECORD_STATUS_RANK[state] < RECORD_STATUS_RANK[worst] ? state : worst,
  )
}

/** The best of a set of states, or 'missing' when there are none. */
export function bestCertificationState(states: readonly MatrixCellStatus[]): MatrixCellStatus {
  if (states.length === 0) return 'missing'
  return states.reduce((best, state) =>
    RECORD_STATUS_RANK[state] > RECORD_STATUS_RANK[best] ? state : best,
  )
}

// ── 2. Assignment urgency (derived) ──────────────────────────────────────────

export const ASSIGNMENT_DUE_SOON_DAYS = 7

/**
 * The urgency of an OPEN assignment. Never stored.
 *
 * Named `assignmentUrgency` rather than the reference's `assignmentStatus` because
 * `trainingAssignments.status` is a real stored field with a different vocabulary,
 * and one name over two vocabularies is how the two got conflated last time. The
 * VALUES are the reference's, unchanged.
 *
 * Note that 'open' collides with the session state 'open' below. They are separate
 * vocabularies on separate documents; the collision is the reference's and it is
 * replicated rather than renamed, because a rename would put a value in our
 * database that the reference never wrote.
 */
export const ASSIGNMENT_URGENCY = ['open', 'due_soon', 'overdue'] as const
export type AssignmentUrgency = (typeof ASSIGNMENT_URGENCY)[number]

export const ASSIGNMENT_META: Readonly<
  Record<AssignmentUrgency, { readonly label: string; readonly tone: string; readonly color: string }>
> = {
  open: { label: 'Assigned', tone: 'gray', color: '#8a7660' },
  due_soon: { label: 'Due soon', tone: 'amber', color: '#d97706' },
  overdue: { label: 'Overdue', tone: 'red', color: '#dc2626' },
}

export function assignmentUrgency(
  dueDate: unknown,
  today: CalendarDate,
  dueSoonDays: number = ASSIGNMENT_DUE_SOON_DAYS,
): AssignmentUrgency {
  if (dayNumber(today) === null) {
    throw new TypeError(`assignmentUrgency needs today as YYYY-MM-DD, got "${String(today)}"`)
  }
  // No due date is 'open' rather than overdue: an assignment with no deadline is
  // outstanding, not late, and marking it late would put items on the chase list
  // that nobody agreed a date for.
  if (dayNumber(dueDate) === null) return 'open'

  const days = daysUntil(dueDate, today)
  if (days === null) return 'open'
  if (days < 0) return 'overdue'
  return days <= dueSoonDays ? 'due_soon' : 'open'
}

// ── 4. Session state (derived) ───────────────────────────────────────────────

export const SESSION_STATES = ['upcoming', 'open', 'closed'] as const
export type SessionState = (typeof SESSION_STATES)[number]

/** What an administrator sees on the Sessions page. */
export const SESSION_STATE_LABELS: Readonly<Record<SessionState, string>> = {
  upcoming: 'Upcoming',
  open: 'Open now',
  closed: 'Finished',
}

/** What a learner sees in My Learning, for the same derived state. */
export const SESSION_STATE_LEARNER_LABELS: Readonly<Record<SessionState, string>> = {
  upcoming: 'Upcoming',
  open: 'Running now',
  closed: 'Finished',
}

export const SESSION_STATE_TONES: Readonly<Record<SessionState, string>> = {
  upcoming: 'blue',
  open: 'green',
  closed: 'gray',
}

/**
 * Where today sits against the window.
 *
 * 'closed' is deliberately not 'cancelled': a session that has run still matters,
 * because the people who attended hold a completion against it and the record has to
 * stay readable. A session with no dates reads as 'upcoming' rather than 'closed',
 * so an incomplete draft is never mistaken for something that has already happened.
 */
export function sessionState(
  session: { readonly validFrom?: unknown; readonly validTo?: unknown } | null | undefined,
  today: CalendarDate,
): SessionState {
  if (!session) return 'upcoming'
  const from = session.validFrom
  const to = session.validTo
  if (dayNumber(from) === null || dayNumber(to) === null) return 'upcoming'
  if (String(today) < String(from)) return 'upcoming'
  if (String(today) > String(to)) return 'closed'
  return 'open'
}

/** Can this person still ask for a place? */
export const canRequestPlace = (
  session: { readonly validFrom?: unknown; readonly validTo?: unknown } | null | undefined,
  today: CalendarDate,
): boolean => sessionState(session, today) !== 'closed'

/**
 * Sessions for a course, soonest first.
 *
 * Closed ones sort last rather than being dropped — an employee looking at a course
 * should be able to see that it ran, even if they cannot now join it. An empty card
 * otherwise reads as "this training does not exist" when it simply is not scheduled
 * right now.
 */
export function sortSessions<T extends { readonly validFrom?: unknown; readonly validTo?: unknown }>(
  sessions: readonly T[],
  today: CalendarDate,
): T[] {
  const rank: Readonly<Record<SessionState, number>> = { open: 0, upcoming: 1, closed: 2 }
  return [...sessions].sort((a, b) => {
    const ra = rank[sessionState(a, today)]
    const rb = rank[sessionState(b, today)]
    if (ra !== rb) return ra - rb
    return String(a.validFrom ?? '') < String(b.validFrom ?? '') ? -1 : 1
  })
}

// ── The stored records ───────────────────────────────────────────────────────

/**
 * A course in the catalogue.
 *
 * `siteId` is null and there is no region or entity. A course catalogue duplicated
 * per site is exactly the duplication this rebuild exists to remove: the same "First
 * Aid at Work, 36 months" would exist forty times, the fortieth copy would say 24,
 * and the compliance figure for two sites would mean different things while looking
 * identical. Authority over it is therefore an ORG_WIDE question — see the authority
 * section at the foot of this file.
 *
 * There is no stored `status`. A course is live the moment it is saved.
 */
export interface CourseContentItem {
  readonly id: string
  readonly type: 'link' | 'file'
  readonly label: string
  readonly url: string
  /** Cloud-storage location; legacy items carry an inline `dataUrl` instead. */
  readonly path: string
  readonly fileName: string
  readonly dataUrl: string
}

export interface TrainingCourse extends BaseDocument {
  /** Always null: a catalogue entry belongs to no location. */
  readonly siteId: null

  readonly name: string
  readonly category: string
  readonly deliveryMode: DeliveryMode
  /** 0 means the certification never expires. See `validityPeriodOf`. */
  readonly validityMonths: number
  readonly mandatory: boolean
  readonly description: string
  readonly content: readonly CourseContentItem[]
  /** Data-URL (legacy) or cloud URL for the course card. */
  readonly thumbnail: string
  readonly thumbnailPath: string
}

export type TrainingCourseInput = Omit<
  TrainingCourse,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

export const isClassroom = (course: { readonly deliveryMode?: unknown } | null | undefined): boolean =>
  course?.deliveryMode === 'classroom'

/**
 * One sitting of one classroom course.
 *
 * Placed at a site when it runs in person, with `region` and `entity` denormalised
 * on for the same reason every other record carries them: an authorization decision
 * must be answerable from the document alone.
 *
 * An ONLINE session has no site, and that is the one shape our rules fragment had to
 * be widened for — see rules/55-training.rules. There is no attendee list on this
 * document: attendance IS the training record, one row per person, because a second
 * list of names here would be a second place that can disagree about who passed.
 */
export interface TrainingSession extends BaseDocument {
  readonly siteId: string
  readonly region: string
  readonly entity: string

  readonly courseId: string
  /** Denormalised for lists and exports; the catalogue remains authoritative. */
  readonly courseName: string
  readonly siteName: string

  readonly mode: SessionMode
  readonly meetingLink: string
  readonly room: string
  readonly validFrom: CalendarDate | null
  readonly validTo: CalendarDate | null
  readonly trainerName: string
  /** 0 = no cap. Informational only; nothing enforces it. */
  readonly seats: number
  readonly notes: string
}

export type TrainingSessionInput = Omit<
  TrainingSession,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/**
 * One person's certification against one course.
 *
 * A certification does not need a session — a new starter arrives holding a valid
 * abrasive-wheels certificate from a previous employer — so this is a top-level
 * collection and not a subcollection of a sitting. It is also what makes "who
 * expires in the next 30 days, across the whole organization" an ordinary indexed
 * range on `expiresOn` rather than a collection-group query.
 *
 * `courseName`, `category` and `validityMonths` are copied from the course at issue.
 * Not for speed: for correctness. A certificate issued under a 36-month validity
 * does not become a 24-month certificate because somebody edited the catalogue
 * afterwards.
 */
export interface TrainingRecord extends BaseDocument {
  readonly siteId: string
  readonly site: string
  readonly region: string
  readonly entity: string

  /** Plain: the rules compare it to request.auth.uid for the self-read. */
  readonly employeeUid: string
  /** Sealed. Never readable by this layer or the server. */
  readonly employeeName: string

  readonly courseId: string
  readonly courseName: string
  readonly category: string
  readonly validityMonths: number

  readonly completedOn: CalendarDate | null
  /** Derived from completedOn + validityMonths. Null means it does not expire. */
  readonly expiresOn: CalendarDate | null
  readonly trainerName: string
  /** Sealed. */
  readonly notes: string
  /** 'self' when the learner logged it; ABSENT when a manager did. */
  readonly loggedBy?: string | undefined
}

export type TrainingRecordInput = Omit<
  TrainingRecord,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/**
 * One employee's obligation to complete one course by one date.
 *
 * `batchId` is what makes a campaign: every document written by one press of "Assign
 * to N employees" shares it, so the register can group a department-wide assignment
 * back into the single decision it was.
 */
export interface TrainingAssignment extends BaseDocument {
  readonly siteId: string | null

  readonly courseId: string
  readonly courseName: string
  readonly category: string

  readonly employeeUid: string
  /** Sealed, for the same reason a record's is. */
  readonly employeeName: string

  readonly dueDate: CalendarDate | null
  readonly status: AssignmentStatus
  readonly batchId: string
  readonly groupMode: AssignmentGroupMode
  readonly groupLabel: string
  readonly assignedBy: string
  readonly assignedByName: string
  /** Stamped when the assignment closes. */
  readonly completedOn?: CalendarDate | null | undefined
  readonly recordId?: string | undefined
}

export type TrainingAssignmentInput = Omit<
  TrainingAssignment,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** One employee asking for a place on one sitting. */
export interface TrainingRequest extends BaseDocument {
  readonly siteId: string | null

  readonly sessionId: string
  readonly courseId: string
  readonly courseName: string

  readonly employeeUid: string
  /** Sealed. */
  readonly employeeName: string
  /** Sealed — an email address identifies a person as directly as a name does. */
  readonly employeeEmail: string

  readonly status: RequestStatus
  readonly reviewedBy?: string | undefined
  readonly reviewedAt?: string | undefined
}

export type TrainingRequestInput = Omit<
  TrainingRequest,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** A session's or record's scope target, in the one shape every check takes. */
export const trainingTarget = (record: {
  readonly siteId?: string | null | undefined
  readonly region?: string | null | undefined
  readonly entity?: string | null | undefined
}): RecordTarget => ({
  siteId: record.siteId ?? '',
  region: record.region ?? '',
  entity: record.entity ?? '',
})

export const isAssignmentStatus = (value: unknown): value is AssignmentStatus =>
  typeof value === 'string' && (ASSIGNMENT_STATUSES as readonly string[]).includes(value)

export const isRequestStatus = (value: unknown): value is RequestStatus =>
  typeof value === 'string' && (REQUEST_STATUSES as readonly string[]).includes(value)

// ── Which record governs ─────────────────────────────────────────────────────

/**
 * Keep only each employee's LATEST record per course, by completion date.
 *
 * Keyed `"uid:courseId"`, which is the reference's key and its rule: the newest
 * completion decides the current certification status.
 *
 * The known cost, replicated rather than fixed: somebody who passes in January with
 * a three-year validity and then re-sits and fails in February is reported by their
 * February record. The previous implementation ranked by state instead, so a later
 * failure could not revoke a certificate that nobody had revoked. That behaviour is
 * gone with the replication, and it is the one divergence in this file most likely
 * to matter in practice — a supervisor could stand somebody down who is lawfully
 * qualified.
 */
export function latestByEmployeeCourse<
  T extends {
    readonly employeeUid?: string | undefined
    readonly courseId?: string | undefined
    readonly completedOn?: CalendarDate | null | undefined
  },
>(records: readonly T[]): Map<string, T> {
  const map = new Map<string, T>()
  for (const r of records) {
    if (!r.employeeUid || !r.courseId) continue
    const key = `${r.employeeUid}:${r.courseId}`
    const prev = map.get(key)
    if (!prev || (r.completedOn ?? '') > (prev.completedOn ?? '')) map.set(key, r)
  }
  return map
}

/** Kept under its previous name, with the reference's rule inside it. */
export function governingRecord<
  T extends {
    readonly employeeUid?: string | undefined
    readonly courseId?: string | undefined
    readonly completedOn?: CalendarDate | null | undefined
  },
>(records: readonly T[]): T | null {
  let best: T | null = null
  for (const r of records) {
    if (!best || (r.completedOn ?? '') > (best.completedOn ?? '')) best = r
  }
  return best
}

/**
 * The records that make up a session's roll.
 *
 * Derived rather than stored, so there is exactly one place a person's outcome for a
 * session lives. It cannot be sorted by name here — `employeeName` is sealed, so an
 * alphabetical roll can only be assembled in a browser after decryption.
 */
export const attendanceOf = <T extends { readonly sessionId?: string | null | undefined }>(
  records: readonly T[],
  sessionId: string,
): readonly T[] => records.filter((r) => r.sessionId === sessionId)

// ── Register-level views ─────────────────────────────────────────────────────

export interface TrainingSummary {
  readonly total: number
  readonly valid: number
  readonly expiring: number
  readonly expired: number
  readonly none: number
}

/**
 * Counts for the dashboard tiles.
 *
 * Counts RECORDS, not people. A person with three lapsed certificates contributes
 * three to `expired`, which is the right unit for this figure: it is the size of the
 * renewal backlog. Per-person compliance is the matrix, a different denominator.
 */
export function summarize<T extends { readonly expiresOn?: CalendarDate | null | undefined }>(
  records: readonly T[],
  today: CalendarDate,
  expiringWithinDays: number = EXPIRING_WINDOW_DAYS,
): TrainingSummary {
  const counts = { total: records.length, valid: 0, expiring: 0, expired: 0, none: 0 }
  for (const r of records) counts[recordStatus(r.expiresOn, today, expiringWithinDays)] += 1
  return counts
}

/** Kept under its previous name — the server register header reads it. */
export const summariseTraining = summarize

export interface AssignmentSummary {
  readonly open: number
  readonly due_soon: number
  readonly overdue: number
}

/** Counts over OPEN (status 'assigned') assignments only. */
export function summarizeAssignments<
  T extends { readonly status?: unknown; readonly dueDate?: CalendarDate | null | undefined },
>(assignments: readonly T[], today: CalendarDate): AssignmentSummary {
  const open = assignments.filter((a) => a.status === 'assigned')
  const counts = { open: open.length, due_soon: 0, overdue: 0 }
  for (const a of open) {
    const urgency = assignmentUrgency(a.dueDate, today)
    if (urgency !== 'open') counts[urgency] += 1
  }
  return counts
}

/**
 * Records expiring within `days`, INCLUDING ones already expired.
 *
 * Including the overdue ones is deliberate. "Expiring within 30 days" as a
 * forward-only window silently drops the certificates that have already lapsed —
 * the most urgent items in the module — so a coordinator working from that list
 * would never see them.
 */
export function expiringWithin<T extends { readonly expiresOn?: CalendarDate | null | undefined }>(
  records: readonly T[],
  today: CalendarDate,
  days: number = EXPIRING_WINDOW_DAYS,
): T[] {
  return records.filter((r) => {
    const state = recordStatus(r.expiresOn, today, days)
    return state === 'expired' || state === 'expiring'
  })
}

/**
 * Worst first, then by soonest expiry.
 *
 * The tie-break is not cosmetic: without a total order the list reorders between
 * renders for records at the same state, which reads as the data changing when it
 * has not. `employeeName` cannot be part of it — it is sealed.
 */
export function sortByCertificationUrgency<
  T extends {
    readonly expiresOn?: CalendarDate | null | undefined
    readonly courseId?: string | undefined
    readonly id?: string | undefined
  },
>(records: readonly T[], today: CalendarDate, expiringWithinDays?: number): T[] {
  return [...records].sort((a, b) => {
    const sa = recordStatus(a.expiresOn, today, expiringWithinDays)
    const sb = recordStatus(b.expiresOn, today, expiringWithinDays)
    return (
      RECORD_STATUS_RANK[sa] - RECORD_STATUS_RANK[sb] ||
      (a.expiresOn ?? '9999-12-31').localeCompare(b.expiresOn ?? '9999-12-31') ||
      (a.courseId ?? '').localeCompare(b.courseId ?? '') ||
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
 * them while KEEPING the already-expired ones.
 */
export const EXPIRY_QUERY_FLOOR = '1970-01-01'

// ── The employee × course matrix ─────────────────────────────────────────────

export interface MatrixCell {
  readonly courseId: string
  readonly status: MatrixCellStatus
  readonly recordId: string | null
  readonly expiresOn: CalendarDate | null
}

export interface MatrixRow {
  readonly uid: string
  readonly cells: readonly MatrixCell[]
}

/**
 * One row per employee, with each course's current status.
 *
 * EVERY course appears for every employee, which is the reference's shape and the
 * reason 'missing' exists: a person with no record against a course is the single
 * most important cell in this module, and leaving them out of the matrix is how the
 * gap becomes invisible.
 *
 * Note what this does NOT do: it does not ask whether the course applies to the
 * person. The reference had only a `mandatory` boolean meaning "for all employees",
 * so there is no per-job requirement axis to filter on. Every employee is measured
 * against every course.
 */
export function buildMatrix<
  U extends { readonly uid: string },
  C extends { readonly id: string },
  R extends {
    readonly id?: string | undefined
    readonly employeeUid?: string | undefined
    readonly courseId?: string | undefined
    readonly completedOn?: CalendarDate | null | undefined
    readonly expiresOn?: CalendarDate | null | undefined
  },
>(users: readonly U[], courses: readonly C[], records: readonly R[], today: CalendarDate): MatrixRow[] {
  const latest = latestByEmployeeCourse(records)
  return users.map((u) => ({
    uid: u.uid,
    cells: courses.map((c) => {
      const rec = latest.get(`${u.uid}:${c.id}`)
      return {
        courseId: c.id,
        status: rec ? recordStatus(rec.expiresOn, today) : ('missing' as MatrixCellStatus),
        recordId: rec?.id ?? null,
        expiresOn: rec?.expiresOn ?? null,
      }
    }),
  }))
}

// ── Requests, grouped ────────────────────────────────────────────────────────

export interface RequestCounts {
  readonly total: number
  readonly pending: number
  readonly approved: number
  readonly declined: number
}

const emptyCounts = (): { total: number; pending: number; approved: number; declined: number } => ({
  total: 0,
  pending: 0,
  approved: 0,
  declined: 0,
})

const countBy = <T extends { readonly status?: unknown }>(
  requests: readonly T[],
  keyOf: (r: T) => string | undefined,
): Map<string, RequestCounts> => {
  const map = new Map<string, { total: number; pending: number; approved: number; declined: number }>()
  for (const r of requests) {
    const key = keyOf(r)
    if (!key) continue
    const counts = map.get(key) ?? emptyCounts()
    counts.total += 1
    // An unrecognised status counts as pending rather than being dropped: a request
    // that exists is somebody waiting, and losing it from the count would understate
    // demand for a course.
    const status = isRequestStatus(r.status) ? r.status : 'pending'
    counts[status] += 1
    map.set(key, counts)
  }
  return map
}

/** Requests grouped by the session they are for. */
export const countRequests = <T extends { readonly sessionId?: string | undefined; readonly status?: unknown }>(
  requests: readonly T[],
): Map<string, RequestCounts> => countBy(requests, (r) => r.sessionId)

/** Requests grouped by course, for the admin's "who wants this" figure. */
export const countRequestsByCourse = <
  T extends { readonly courseId?: string | undefined; readonly status?: unknown },
>(
  requests: readonly T[],
): Map<string, RequestCounts> => countBy(requests, (r) => r.courseId)

/** This person's request for a session, if they have one. */
export function myRequest<
  T extends { readonly sessionId?: string | undefined; readonly employeeUid?: string | undefined },
>(requests: readonly T[], sessionId: string, uid: string): T | null {
  return requests.find((r) => r.sessionId === sessionId && r.employeeUid === uid) ?? null
}

/** Where a session takes place, as one readable line. */
export function sessionWhere(
  session:
    | {
        readonly mode?: unknown
        readonly meetingLink?: string | undefined
        readonly siteId?: string | undefined
        readonly siteName?: string | undefined
        readonly room?: string | undefined
      }
    | null
    | undefined,
  sites: readonly { readonly siteId: string; readonly name: string }[] = [],
): string {
  if (!session) return ''
  if (session.mode === 'online') return session.meetingLink ? 'Online' : 'Online — link to follow'
  const site = sites.find((s) => s.siteId === session.siteId)
  return [site?.name || session.siteName || 'In person', session.room].filter(Boolean).join(' · ')
}

// ── The CSV status report ────────────────────────────────────────────────────

export const REPORT_COLUMNS = [
  { key: 'employee', label: 'Employee' },
  { key: 'email', label: 'Email' },
  { key: 'department', label: 'Department' },
  { key: 'course', label: 'Course' },
  { key: 'category', label: 'Category' },
  { key: 'mandatory', label: 'Mandatory' },
  { key: 'status', label: 'Status' },
  { key: 'completedOn', label: 'Completed On' },
  { key: 'expiresOn', label: 'Expires On' },
  { key: 'assignmentDue', label: 'Assignment Due' },
  { key: 'completedInRange', label: 'Completed In Period' },
] as const

/**
 * The report's own status strings.
 *
 * DISPLAY TEXT, never stored — nothing in the database ever holds "Assigned — not
 * completed". They are listed as a constant so the report and its tests agree on the
 * exact wording, including the em dash.
 */
export const REPORT_STATUSES = [
  'Completed',
  'Valid',
  'Expiring soon',
  'Expired',
  'Assignment overdue',
  'Assigned — not completed',
  'Not trained',
] as const
export type ReportStatus = (typeof REPORT_STATUSES)[number]

export type ReportRow = Readonly<Record<(typeof REPORT_COLUMNS)[number]['key'], string>>

export interface ReportPerson {
  readonly uid: string
  readonly name?: string | undefined
  readonly email?: string | undefined
  readonly department?: string | undefined
}

export interface ReportCourse {
  readonly id: string
  readonly name: string
  readonly category?: string | undefined
  readonly mandatory?: boolean | undefined
}

export interface ReportRecord {
  readonly employeeUid?: string | undefined
  readonly courseId?: string | undefined
  readonly completedOn?: CalendarDate | null | undefined
  readonly expiresOn?: CalendarDate | null | undefined
}

export interface ReportAssignment {
  readonly employeeUid?: string | undefined
  readonly courseId?: string | undefined
  readonly dueDate?: CalendarDate | null | undefined
  readonly status?: unknown
}

export interface ReportWindow {
  readonly from?: string | undefined
  readonly to: CalendarDate
}

/**
 * Full employee × course training-status report AS OF `to`.
 *
 * Records completed after the as-of date are ignored and expiry is judged against
 * it, so the report answers "where did we stand on that day" rather than "where do
 * we stand now with old dates printed on it". Every combination is included,
 * completed or not — a person with no record is a row reading "Not trained", which
 * is the row an auditor is looking for.
 *
 * The completed-in-period flag is computed in a single pass rather than by
 * re-scanning the records per row, which keeps the report O(n) at thousands of
 * employees instead of O(employees × courses × records).
 */
export function buildStatusReport(
  users: readonly ReportPerson[],
  courses: readonly ReportCourse[],
  records: readonly ReportRecord[],
  assignments: readonly ReportAssignment[],
  window: ReportWindow,
): ReportRow[] {
  const to = window.to
  const from = window.from ?? ''

  // Latest record per employee+course completed on or before the as-of date.
  const latest = new Map<string, ReportRecord>()
  for (const r of records) {
    if (!r.employeeUid || !r.courseId) continue
    if ((r.completedOn ?? '') > to) continue
    const key = `${r.employeeUid}:${r.courseId}`
    const prev = latest.get(key)
    if (!prev || (r.completedOn ?? '') > (prev.completedOn ?? '')) latest.set(key, r)
  }

  // Earliest-due OPEN assignment per employee+course.
  const open = new Map<string, ReportAssignment>()
  for (const a of assignments) {
    if (a.status !== 'assigned') continue
    if (!a.employeeUid || !a.courseId) continue
    const key = `${a.employeeUid}:${a.courseId}`
    const prev = open.get(key)
    if (!prev || (a.dueDate ?? '9999') < (prev.dueDate ?? '9999')) open.set(key, a)
  }

  const inRange = new Set<string>()
  for (const r of records) {
    const d = r.completedOn ?? ''
    if (d >= (from || '0000-00-00') && d <= to) inRange.add(`${r.employeeUid}:${r.courseId}`)
  }

  const rows: ReportRow[] = []
  for (const u of users) {
    for (const c of courses) {
      const key = `${u.uid}:${c.id}`
      const rec = latest.get(key)
      const asn = open.get(key)

      let status: ReportStatus
      if (rec) {
        const state = recordStatus(rec.expiresOn, to)
        status =
          state === 'none'
            ? 'Completed'
            : state === 'valid'
              ? 'Valid'
              : state === 'expiring'
                ? 'Expiring soon'
                : 'Expired'
      } else if (asn) {
        status = asn.dueDate && asn.dueDate < to ? 'Assignment overdue' : 'Assigned — not completed'
      } else {
        status = 'Not trained'
      }

      rows.push({
        employee: u.name || u.email || 'Unknown',
        email: u.email ?? '',
        department: u.department ?? '',
        course: c.name,
        category: c.category ?? '',
        mandatory: c.mandatory ? 'Yes' : 'No',
        status,
        completedOn: rec?.completedOn ?? '',
        expiresOn: rec?.expiresOn ?? '',
        assignmentDue: asn?.dueDate ?? '',
        completedInRange: inRange.has(key) ? 'Yes' : 'No',
      })
    }
  }
  return rows
}

/**
 * One CSV cell, neutralised.
 *
 * A trainee's own name reaches this file and it is opened by the person who manages
 * them, so a cell beginning `=`, `+`, `-` or `@` is prefixed with an apostrophe:
 * without it, a name typed as `=HYPERLINK(...)` executes in the manager's
 * spreadsheet. The reference delegated to a shared csv module for exactly this; the
 * behaviour is reproduced here because this repo has no such module.
 */
export function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value)
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return `"${guarded.replace(/"/g, '""')}"`
}

/** The training register as CSV, header row first. */
export function toTrainingCsv(
  rows: readonly ReportRow[],
  columns: readonly { readonly key: string; readonly label: string }[] = REPORT_COLUMNS,
): string {
  const header = columns.map((c) => csvCell(c.label)).join(',')
  const body = rows.map((row) =>
    columns.map((c) => csvCell((row as Readonly<Record<string, string>>)[c.key])).join(','),
  )
  return [header, ...body].join('\r\n')
}

// ── Runtime schema options ───────────────────────────────────────────────────

/**
 * Turn free-text reference fields into closed choices, using live data.
 *
 * `courseId` on a session, a record and an assignment is a reference to another
 * document. The right control for it is a picker and the right validation is "must
 * be one of these" — which the schema engine already does for a `select`. But a
 * SHIPPED schema cannot list an org's own course ids, and `validateSchema` rightly
 * refuses a `select` with no options.
 *
 * So the shipped field is `text` and this upgrades it for the duration of one
 * request. The result is never persisted: it is a VIEW of the schema, not an edit.
 * When there is nothing to offer the field stays text, so an org with an empty
 * catalogue can still record the certifications its staff already hold.
 *
 * `multi` names the keys that become `multiselect` rather than `select` — the
 * employee picker on an assignment takes several people at once.
 */
export function withCatalogueOptions(
  schema: ModuleSchema,
  options: Readonly<Record<string, readonly string[]>>,
  multi: readonly string[] = [],
): ModuleSchema {
  const fields: FieldDefinition[] = schema.fields.map((field) => {
    const choices = options[field.key]
    if (field.type !== 'text' || !choices || choices.length === 0) return field
    return { ...field, type: multi.includes(field.key) ? 'multiselect' : 'select', options: [...choices] }
  })

  return { ...schema, fields }
}

// ── Validation ───────────────────────────────────────────────────────────────
//
// The messages are the reference's, word for word, because they are what a user
// reads. Where the reference showed one toast at a time (`toast.error(problems[0])`)
// these return the whole list — SchemaForm puts each beside its own input, which is
// strictly more useful and changes no stored value.

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/**
 * What is wrong with a course.
 *
 * One rule, and it is the reference's only one: a course needs a name. Notably
 * absent is any check on `validityMonths` — 0 is legal and means "never expires",
 * so there is nothing to refuse.
 */
export function courseCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  alreadyInvalid: ReadonlySet<string> = new Set(),
): FieldError[] {
  const errors: FieldError[] = []
  if (!alreadyInvalid.has('name') && blank(values['name'])) {
    errors.push({ field: 'name', message: 'Course name is required' })
  }
  return errors
}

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
 * What is wrong with a session, as a list of reasons.
 *
 * An online session needs somewhere to join and an in-person one needs somewhere to
 * be; a session with neither is an announcement, not something an employee can
 * attend. `sessionProblems` returns the reference's plain-English strings; the
 * FieldError form beside it is what our form kit renders.
 */
export function sessionProblems(session: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = []
  if (blank(session['validFrom'])) out.push('Pick the date it starts')
  if (blank(session['validTo'])) out.push('Pick the date it ends')
  const from = session['validFrom']
  const to = session['validTo']
  if (typeof from === 'string' && typeof to === 'string' && from && to && to < from) {
    out.push('The end date is before the start date')
  }
  if (session['mode'] === 'online' && blank(session['meetingLink'])) out.push('Add the meeting link')
  if (session['mode'] === 'offline' && blank(session['siteId'])) out.push('Pick the site it runs at')
  return out
}

export const isSessionValid = (session: Readonly<Record<string, unknown>>): boolean =>
  sessionProblems(session).length === 0

export function sessionCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  alreadyInvalid: ReadonlySet<string> = new Set(),
): FieldError[] {
  const errors: FieldError[] = []
  const push = (field: string, message: string) => {
    if (!alreadyInvalid.has(field)) errors.push({ field, message })
  }

  if (blank(values['courseId'])) push('courseId', 'Pick the course this session teaches')
  if (blank(values['validFrom'])) push('validFrom', 'Pick the date it starts')
  if (blank(values['validTo'])) push('validTo', 'Pick the date it ends')

  const from = values['validFrom']
  const to = values['validTo']
  if (typeof from === 'string' && typeof to === 'string' && from && to && to < from) {
    push('validTo', 'The end date is before the start date')
  }
  if (values['mode'] === 'online' && blank(values['meetingLink'])) {
    push('meetingLink', 'Add the meeting link')
  }
  if (values['mode'] === 'offline' && blank(values['siteId'])) {
    push('siteId', 'Pick the site it runs at')
  }

  for (const key of ['validFrom', 'validTo'] as const) {
    const value = values[key]
    if (!blank(value) && dayNumber(value) === null) {
      push(key, `${key === 'validFrom' ? 'Valid from' : 'Valid to'} must be a real date, as YYYY-MM-DD`)
    }
  }

  return errors
}

export function validateTrainingSession(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
): FieldError[] {
  const errors = [...validateAgainstSchema(schema, values)]
  const invalid = new Set(errors.map((e) => e.field))
  errors.push(...sessionCrossFieldErrors(values, invalid))
  return errors
}

export interface RecordCheckContext {
  /** Today at the record's SITE, for the future-completion check. */
  readonly today?: CalendarDate | undefined
  /** Fields the schema validator already rejected, so nothing is reported twice. */
  readonly alreadyInvalid?: ReadonlySet<string> | undefined
}

/**
 * Coherence checks for a certification record.
 *
 * ── This function never looks at a sealed field's CONTENT ────────────────────
 *
 * `employeeName` and `notes` are sealed in the browser before the record is sent, so
 * on the server they are opaque envelope strings. Anything here that tested their
 * shape would reject every real submission. Their PRESENCE is checked by
 * `validateSealedRecord`, which is the correct division of labour.
 *
 * The future-completion check has no counterpart in the reference — it capped the
 * date input at today and checked nothing on write. It is kept because a mistyped
 * year is the one data error that makes a certification look BETTER than it is, and
 * an input cap does not survive an API call. Every OTHER rule the previous
 * implementation had here — outcome gates, expiry-versus-outcome, pass marks — is
 * gone, because the fields they governed do not exist in the reference.
 */
export function trainingRecordCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  context: RecordCheckContext = {},
): FieldError[] {
  const errors: FieldError[] = []
  const alreadyInvalid = context.alreadyInvalid ?? new Set<string>()
  const push = (field: string, message: string) => {
    if (!alreadyInvalid.has(field)) errors.push({ field, message })
  }

  if (blank(values['courseId'])) push('courseId', 'Pick a course')
  if (blank(values['employeeUid'])) push('employeeUid', 'Pick at least one employee')

  const completedOn = values['completedOn']
  if (blank(completedOn)) {
    push('completedOn', 'Pick the completion date')
  } else if (dayNumber(completedOn) === null) {
    push('completedOn', 'Completion date must be a real date, as YYYY-MM-DD')
  }

  for (const key of ['expiresOn'] as const) {
    const value = values[key]
    if (!blank(value) && dayNumber(value) === null) {
      push(key, 'Expires on must be a real date, as YYYY-MM-DD')
    }
  }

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

  return errors
}

/**
 * The BROWSER's validation pass over a record, before anything is sealed.
 *
 * This is the only pass that sees the plaintext of the sealed fields, so it is the
 * only one that can check them at all. The server runs `validateSealedRecord` plus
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

/**
 * Coherence checks for an assignment campaign.
 *
 * The group message differs by mode, exactly as the reference's does: "Pick at least
 * one employee" when picking people, "Pick a group with at least one employee" when
 * picking a department, site, entity or region. Saying "pick a group" to somebody
 * who picked a group that turned out to be empty is the point — it tells them the
 * group matched nobody rather than that they forgot to choose.
 */
export function assignmentCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  targetCount: number,
  alreadyInvalid: ReadonlySet<string> = new Set(),
): FieldError[] {
  const errors: FieldError[] = []
  const push = (field: string, message: string) => {
    if (!alreadyInvalid.has(field)) errors.push({ field, message })
  }

  if (blank(values['courseId'])) push('courseId', 'Pick a course')

  const mode = values['groupMode']
  if (targetCount === 0) {
    if (mode === 'people') push('employeeUids', 'Pick at least one employee')
    else push('groupValue', 'Pick a group with at least one employee')
  }

  if (blank(values['dueDate'])) push('dueDate', 'Pick a due date')
  else if (dayNumber(values['dueDate']) === null) {
    push('dueDate', 'Due date must be a real date, as YYYY-MM-DD')
  }

  return errors
}

export function validateTrainingAssignment(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
  targetCount: number,
): FieldError[] {
  const errors = [...validateAgainstSchema(schema, values)]
  const invalid = new Set(errors.map((e) => e.field))
  errors.push(...assignmentCrossFieldErrors(values, targetCount, invalid))
  return errors
}

/** The export card's own two rules. */
export function reportWindowErrors(mode: unknown, from: unknown, to: unknown): FieldError[] {
  const errors: FieldError[] = []
  if (blank(to)) errors.push({ field: 'to', message: 'Pick the report date' })
  if (mode === 'range' && typeof from === 'string' && typeof to === 'string' && from && from > to) {
    errors.push({ field: 'from', message: 'From date is after the To date' })
  }
  return errors
}

/**
 * The group a batch of assignments is labelled with.
 *
 * Stored on every document as `groupLabel`, so a campaign can be shown as the one
 * decision it was — "Department: Safety" — rather than as forty identical rows.
 */
export function groupLabelFor(
  mode: AssignmentGroupMode,
  value: string,
  siteName?: string | undefined,
): string {
  if (mode === 'people') return INDIVIDUAL_SELECTION_LABEL
  if (!value) return ''
  if (mode === 'department') return `Department: ${value}`
  if (mode === 'site') return `Site: ${siteName || value}`
  if (mode === 'entity') return `Entity: ${value}`
  return `Region: ${value}`
}

/** What an empty category becomes on write. Verbatim reference behaviour. */
export const categoryOrFallback = (category: unknown): string =>
  typeof category === 'string' && category.trim() !== '' ? category : FALLBACK_COURSE_CATEGORY

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads as
// intent, and so there is no temptation to reach for a role name.
//
// ── The one thing about this module that will surprise people ────────────────
//
// THE COURSE CATALOGUE IS AUTHORED ORG-WIDE. A Site Admin, a Region Admin and an
// Entity Admin may all READ it and may all record sessions and certifications
// against it, and none of them may change what a course's validity period is.
//
// That falls out of the scoping model rather than being invented here: a course
// belongs to no site, so its target is ORG_WIDE, and `assignmentCovers` returns false
// for every scoped grant against an ORG_WIDE target.
//
// It is also right on the merits. A course's `validityMonths` is the definition of
// compliance for every site at once: shortening it moves nothing, but lengthening it
// turns a lapsed certificate into a valid one everywhere, and the person under most
// pressure to make a renewal backlog disappear is the person whose backlog it is.

export const canViewTrainingCatalogue = (principal: Principal): boolean =>
  permissionsFor(principal.assignments).has('view:training')

export const canCreateTrainingCourse = (principal: Principal): boolean =>
  can(principal, 'create:training', ORG_WIDE)

export const canUpdateTrainingCourse = (principal: Principal): boolean =>
  can(principal, 'edit:training', ORG_WIDE)

/** Deleting a course. Soft delete only — records issued under it must survive. */
export const canDeleteTrainingCourse = (principal: Principal): boolean =>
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
 * their own scope, and checking only the existing one would let them push one out of
 * anyone else's oversight.
 */
export const canUpdateTrainingSession = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean => can(principal, 'edit:training', existing) && can(principal, 'edit:training', incoming)

export const canDeleteTrainingSession = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:training', target)

export const canCreateTrainingRecord = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:training', target)

export const canUpdateTrainingRecord = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean => can(principal, 'edit:training', existing) && can(principal, 'edit:training', incoming)

export const canDeleteTrainingRecord = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:training', target)

/**
 * Assigning a course to a group, and cancelling those assignments.
 *
 * ORG_WIDE, because a campaign targets a department, an entity or a region — none of
 * which is a site — and because the alternative would be checking a scope against
 * every member the campaign happens to hit.
 *
 * `create:training` is reused rather than a new `assign:training` permission being
 * introduced. rbac.ts is not this module's file to change, so a new verb would have
 * to be requested and registered; that is reported rather than worked around, and
 * the practical effect is that anyone who may add a course may also assign one.
 */
export const canAssignTraining = (principal: Principal): boolean =>
  can(principal, 'create:training', ORG_WIDE)

export const canCancelAssignment = (principal: Principal): boolean =>
  can(principal, 'edit:training', ORG_WIDE)

/**
 * Approving or declining somebody's request for a place.
 *
 * Mapped onto `edit:training` at the session's own placement, so the decision sits
 * with whoever may edit the sitting. Same caveat as above: there is no
 * `approve:training` verb in rbac.ts and adding one is not this module's call.
 */
export const canDecideTrainingRequest = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:training', target)

/**
 * Asking for a place, and self-completing a module course.
 *
 * Deliberately the weakest check in the file: any member who can see the catalogue
 * may ask. A request grants nothing — it is an intention, and an administrator
 * decides — so gating it behind a write permission would mean an employee could not
 * put their hand up for training they need.
 */
export const canRequestTrainingPlace = canViewTrainingCatalogue

/** The module ids, re-exported here so a server layer imports one thing. */
export const TRAINING_MODULE_IDS = [
  COURSE_MODULE_ID,
  SESSION_MODULE_ID,
  TRAINING_RECORD_MODULE_ID,
  ASSIGNMENT_MODULE_ID,
  REQUEST_MODULE_ID,
] as const
