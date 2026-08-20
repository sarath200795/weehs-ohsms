// ─────────────────────────────────────────────────────────────────────────────
// Incidents — the module the rest of the platform was shaped around.
//
// Fields come from the schema (schema-defaults.ts), the form from SchemaForm, the
// stage machine from workflow.ts, and authorization from can(). What lives here is
// the domain knowledge none of those can express:
//
//   · what an incident's reference number is, and why it must be allocated atomically
//   · when a per-person injury report is mandatory rather than optional
//   · what must be true before an incident may be called closed
//   · when the authorities have to be told, and by when
//
// Every one of these is a rule a rebuild gets wrong by default, and each is the
// kind of wrong that only surfaces in an audit.
// ─────────────────────────────────────────────────────────────────────────────

import type { CalendarDate, Instant } from './base'
import { calendarDateOf, daysUntil } from './base'
import type { FieldError } from './site'
import type { ModuleSchema } from './schema'
import type { Staged } from './workflow'

export const INCIDENT_MODULE_ID = 'incidents'
export const INCIDENT_COLLECTION = 'incidents'

// ── Classification ───────────────────────────────────────────────────────────

export const INCIDENT_CLASSIFICATIONS = [
  'near_miss',
  'first_aid',
  'lost_time',
  'reportable',
  'property_damage',
] as const
export type IncidentClassification = (typeof INCIDENT_CLASSIFICATIONS)[number]

export const CLASSIFICATION_LABELS: Readonly<Record<IncidentClassification, string>> = {
  near_miss: 'Near miss',
  first_aid: 'First aid',
  lost_time: 'Lost time',
  reportable: 'Reportable',
  property_damage: 'Property damage',
}

/**
 * Does this classification require a per-person injury record?
 *
 * A near miss hurt nobody by definition, and property damage is damage to a thing.
 * The other three all mean somebody was harmed, and an incident of those kinds with
 * no injury record is an incomplete record — LTIFR and severity rate are computed
 * from injury rows, so a missing one silently understates the organisation's harm
 * rate. That is the metric a regulator looks at.
 */
export function requiresInjuryRecord(classification: string): boolean {
  return (
    classification === 'first_aid' ||
    classification === 'lost_time' ||
    classification === 'reportable'
  )
}

/**
 * Does this classification warrant a formal investigation?
 *
 * Near misses are investigated in many mature organisations and deliberately are
 * NOT forced here — an org that investigates every near miss can require it through
 * their schema, and one that would rather people report freely without triggering
 * paperwork is making a defensible safety trade-off. Forcing it suppresses reporting,
 * which costs more than the investigations gain.
 */
export function warrantsInvestigation(classification: string): boolean {
  return classification !== 'near_miss'
}

// ── The record ───────────────────────────────────────────────────────────────

export interface Incident extends Staged {
  readonly id: string
  readonly refNo: string
  readonly orgId: string
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly schemaVersion: number

  readonly classification: string
  readonly severity: string
  readonly occurredAt: Instant
  readonly reportable: boolean
  /** Set when the authority was actually notified. Null until then. */
  readonly notifiedAt: Instant | null

  // Corrective actions are NOT stored here. They live in their own collection with their
  // own identifiers — see the header of `action.ts` for the bug that embedding them
  // caused in the reference implementation. This field used to exist and was always
  // written empty, which is worse than absent: it looked like the source of truth.

  readonly createdAt: Instant
  readonly createdBy: string
  readonly updatedAt: Instant
  readonly updatedBy: string
  readonly deletedAt: Instant | null
}

// ── Reference numbers ────────────────────────────────────────────────────────

export interface NumberingScope {
  readonly prefix: string
  readonly siteCode: string
  readonly year: number
  readonly sequence: number
}

/**
 * Format a reference number.
 *
 * `INC-BLR001-2026-014`. The site code is stripped of punctuation so the reference
 * survives being read aloud over a radio and typed back in, which is how these
 * actually get quoted during an incident.
 */
export function formatRefNo(scope: NumberingScope): string {
  const site = scope.siteCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return `${scope.prefix}-${site}-${scope.year}-${String(scope.sequence).padStart(3, '0')}`
}

/**
 * The counter document key a sequence is drawn from.
 *
 * ── Why this shape, and why allocation must be atomic ────────────────────────
 *
 * The key encodes exactly what the schema says the sequence resets on: per-site or
 * org-wide, yearly or never. Two incidents reported at the same moment at the same
 * site must not receive the same number — a duplicate reference means two different
 * events are indistinguishable in every report, email and regulatory filing that
 * quotes it, and it cannot be corrected afterwards without invalidating whatever has
 * already been sent out.
 *
 * So the caller must increment this counter inside a transaction. Reading the highest
 * existing number and adding one is the obvious implementation and is wrong under
 * any concurrency at all.
 */
export function counterKey(schema: ModuleSchema, siteCode: string, year: number): string {
  const { scope, reset } = schema.granularity.numbering
  const sitePart = scope === 'site' ? siteCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase() : 'ORG'
  const yearPart = reset === 'yearly' ? String(year) : 'ALL'
  return `${schema.moduleId}__${sitePart}__${yearPart}`
}

/**
 * The year a reference number is stamped with.
 *
 * ── Why `today` is a parameter and not `new Date()` ───────────────────────────
 *
 * This feeds `counterKey` and `formatRefNo`, so the value here decides which counter is
 * incremented and what appears on a document an auditor may quote back years later.
 *
 * It used to fall back to the server's current year when the occurrence date was
 * unparseable, which was wrong twice over: the reference silently claimed a year the
 * incident did not happen in, and the fallback was untestable — the test asserted only
 * that the result was `> 2000`, which passes in any year and would keep passing if the
 * logic broke entirely.
 *
 * Taking the date in makes both problems visible at the call site, which is where a
 * caller can actually decide what an unparseable occurrence date should mean.
 */
export function yearOf(occurredAt: unknown, today: CalendarDate): number {
  const date = calendarDateOf(occurredAt)
  const year = Number(date.slice(0, 4))
  if (Number.isFinite(year) && year > 1900) return year

  const fallback = Number(String(today).slice(0, 4))
  return Number.isFinite(fallback) && fallback > 1900 ? fallback : 1970
}

// ── When it happened: the date AND the time ──────────────────────────────────

/**
 * The time of day an incident happened, split out from the stored instant.
 *
 * ── Why the time is captured at all ──────────────────────────────────────────
 *
 * The form used to label `occurredAt` "Date and time it happened" and render a date
 * picker, so the time of day could not be recorded at all. That is not a cosmetic gap:
 * shift, handover and fatigue are among the most common contributory factors an
 * investigation looks for, and "03:40, forty minutes before the end of a twelve-hour
 * night shift" is the single most informative thing about some incidents. A field that
 * claims to capture it and does not is worse than one that never claimed to.
 *
 * ── Why it is one stored field and two inputs ────────────────────────────────
 *
 * `occurredAt` stays the single source of truth because everything downstream keys off
 * it: `yearOf` decides which counter the reference number is drawn from, the statutory
 * notification clock runs from it, and Analytics buckets by it. Two stored fields would
 * mean two things to keep in step, and the day they disagreed the reference number and
 * the deadline would be computed from different moments.
 */
export interface OccurrenceMoment {
  readonly date: CalendarDate
  /** `HH:mm`, 24-hour. Empty when the time of day was not recorded. */
  readonly time: string
}

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * Combine a calendar date and a wall-clock time into the stored instant.
 *
 * ── Why no time zone is applied ──────────────────────────────────────────────
 *
 * The result is deliberately zone-less — `2026-03-04T23:40` — and means local wall-clock
 * time at the site. Converting to UTC would be wrong twice over. A witness reports the
 * time they read off the wall, and a shift roster is written in the same terms, so a
 * value silently shifted by five and a half hours no longer lines up with either. Worse,
 * `calendarDateOf` takes the first ten characters: a late-evening incident normalised to
 * UTC would change its calendar DATE, and with it the year stamped on the reference
 * number and the day the statutory clock starts counting from.
 *
 * A time that is not `HH:mm` yields the date alone. Recording a correct date beats
 * fabricating an instant from something unreadable, and the `type="time"` control this
 * is fed from cannot produce one anyway.
 */
export function combineOccurredAt(date: string, time: string): string {
  if (date === '') return ''
  return TIME_OF_DAY.test(time) ? `${date}T${time}` : date
}

/**
 * Split a stored instant back into the two inputs that produced it.
 *
 * Handles both shapes on record: the zone-less `2026-03-04T23:40` this module writes,
 * and the full `2026-03-04T09:00:00.000Z` written before the split existed and by the
 * server's own fallback. Both are read as wall-clock, which is the same assumption the
 * write path makes — anything else would show a different time than was entered.
 */
export function splitOccurredAt(occurredAt: unknown): OccurrenceMoment {
  const date = calendarDateOf(occurredAt)
  if (date === '' || typeof occurredAt !== 'string') return { date: '', time: '' }

  const time = occurredAt.slice(11, 16)
  return { date, time: TIME_OF_DAY.test(time) ? time : '' }
}

// ── People named on an incident ──────────────────────────────────────────────

/**
 * Somebody involved in an incident: affected personnel, or an investigation team member.
 *
 * ── Why this is stored as text and not as a list of objects ──────────────────
 *
 * The schema engine has no repeating-group field type, by design: every field is
 * something a query, a rule or a statutory report can name. A list of people is none of
 * those. The alternative — a bespoke column on the incident document — would be the
 * first field in the module the schema does not describe, and the validator rejects
 * anything it does not recognise.
 *
 * So the rows are rendered by an editor and stored as one line per person in a field the
 * schema does describe. The stored value stays legible in a Firestore console, in a CSV
 * export and in a printed report, which a JSON blob would not be — and for a record an
 * auditor may read years from now, legible at rest is worth more than convenient to
 * parse.
 */
export interface IncidentPerson {
  readonly name: string
  readonly role: string
  readonly organisation: string
}

const PERSON_SEPARATOR = ' — '

/**
 * Render people as the stored text: `Name — Role — Organisation`, one per line.
 *
 * Empty trailing parts are dropped, so an internal colleague with no stated employer
 * reads as `Priya Nair — Lead investigator` rather than trailing punctuation. An empty
 * part with a filled one after it is kept as a gap, because positions are what the
 * parser reads and collapsing them would move somebody's employer into the role column.
 *
 * A row with no name is dropped entirely: an empty row somebody added and never filled
 * must not become a blank participant on the record.
 */
export function formatPeople(people: readonly IncidentPerson[]): string {
  return people
    .filter((p) => p.name.trim() !== '')
    .map((p) => {
      const parts = [p.name.trim(), p.role.trim(), p.organisation.trim()]
      while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop()
      return parts.join(PERSON_SEPARATOR)
    })
    .join('\n')
}

/**
 * Read the stored text back into rows.
 *
 * Tolerant on purpose. The value may have been typed straight into a textarea before
 * this editor existed, or edited by hand afterwards, and a line that does not use the
 * separator is still somebody's name — dropping it because it is not in the expected
 * shape would delete a person from the record on the next save.
 */
export function parsePeople(value: unknown): IncidentPerson[] {
  if (typeof value !== 'string') return []

  return value
    .split('\n')
    .map((line) => line.split(PERSON_SEPARATOR).map((part) => part.trim()))
    .map((parts) => ({
      name: parts[0] ?? '',
      role: parts[1] ?? '',
      organisation: parts.slice(2).join(PERSON_SEPARATOR),
    }))
    .filter((person) => person.name !== '')
}

// ── Statutory notification ───────────────────────────────────────────────────

/**
 * Days allowed to notify the authority once an incident is reportable.
 *
 * Ten days matches the outer window in several jurisdictions for an over-seven-day
 * absence. It is deliberately a named constant rather than scattered arithmetic,
 * because the correct figure differs by jurisdiction and this is the one place it
 * has to change. Confirm it against the regime that applies before going live.
 */
export const NOTIFICATION_DAYS = 10

export type NotificationState = 'not_reportable' | 'notified' | 'due' | 'overdue'

export interface NotificationStatus {
  readonly state: NotificationState
  readonly daysRemaining: number | null
  readonly deadline: CalendarDate | null
}

export function notificationStatus(
  incident: Pick<Incident, 'reportable' | 'notifiedAt' | 'occurredAt'>,
  today: CalendarDate,
): NotificationStatus {
  if (!incident.reportable) {
    return { state: 'not_reportable', daysRemaining: null, deadline: null }
  }
  if (incident.notifiedAt !== null) {
    return { state: 'notified', daysRemaining: null, deadline: null }
  }

  const occurred = calendarDateOf(incident.occurredAt)
  const deadline = addDays(occurred, NOTIFICATION_DAYS)
  const remaining = deadline === null ? null : daysUntil(deadline, today)

  // An unreadable occurrence date must not read as "plenty of time". A reportable
  // incident whose date cannot be parsed is treated as due now, because the
  // consequence of being late is a prosecution and the consequence of being early
  // is an email.
  if (remaining === null) return { state: 'due', daysRemaining: null, deadline }

  return {
    state: remaining < 0 ? 'overdue' : 'due',
    daysRemaining: remaining,
    deadline,
  }
}

function addDays(date: CalendarDate, days: number): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) + days * 86_400_000
  return new Date(ms).toISOString().slice(0, 10)
}

// ── Closure ──────────────────────────────────────────────────────────────────

export interface ClosureContext {
  readonly incident: Pick<Incident, 'classification' | 'reportable' | 'notifiedAt'>
  /** How many injury records hang off this incident. */
  readonly injuryCount: number
  /** Whether a probable cause has been recorded. */
  readonly hasProbableCause: boolean
  /**
   * Open corrective actions raised by this incident.
   *
   * Passed in rather than read off the incident, because actions live in their own
   * collection — see the header of `action.ts` for why they are not embedded. Keeping the
   * count as an argument leaves this function pure and makes the dependency visible: a
   * caller that forgets to fetch actions gets a type error rather than a silent zero,
   * which here would mean an incident closing with outstanding work.
   */
  readonly openActionCount: number
}

export interface ClosureBlocker {
  readonly code: string
  readonly message: string
}

/**
 * What stops this incident being closed?
 *
 * Closure is the organisation's statement that the matter is finished, and it is
 * read that way by an auditor. These are the conditions under which that statement
 * would not be true.
 *
 * Returned as a list rather than a boolean so the person trying to close it sees
 * everything outstanding at once, instead of fixing one thing and being told about
 * the next.
 */
export function closureBlockers(context: ClosureContext): ClosureBlocker[] {
  const { incident, injuryCount, hasProbableCause, openActionCount } = context
  const blockers: ClosureBlocker[] = []

  if (requiresInjuryRecord(incident.classification) && injuryCount === 0) {
    blockers.push({
      code: 'missing_injury_record',
      message:
        `A ${CLASSIFICATION_LABELS[incident.classification as IncidentClassification] ?? incident.classification} ` +
        `incident means somebody was harmed, so it needs at least one injury record. ` +
        `Lost-time and severity rates are counted per injured person, so closing without one ` +
        `understates the organisation’s harm rate.`,
    })
  }

  if (openActionCount > 0) {
    blockers.push({
      code: 'open_actions',
      message:
        `${openActionCount} corrective ${openActionCount === 1 ? 'action is' : 'actions are'} ` +
        `still open. Closing an incident with outstanding actions records that the work was ` +
        `finished when it was not.`,
    })
  }

  if (warrantsInvestigation(incident.classification) && !hasProbableCause) {
    blockers.push({
      code: 'no_probable_cause',
      message:
        'No probable cause has been recorded. An incident closed without one documents that it ' +
        'happened but not why, which is the part that prevents the next one.',
    })
  }

  if (incident.reportable && incident.notifiedAt === null) {
    blockers.push({
      code: 'not_notified',
      message:
        'This incident is marked reportable but no notification has been recorded. Close it only ' +
        'once the authority has been told and the date captured.',
    })
  }

  return blockers
}

export const canClose = (context: ClosureContext): boolean => closureBlockers(context).length === 0

// ── Cross-field validation ───────────────────────────────────────────────────

/**
 * Rules that span fields, layered on top of validateAgainstSchema.
 *
 * Only what the schema cannot state. Per-field requirements, types and options are
 * already handled, and repeating them here would produce two messages for one
 * mistake.
 */
export function incidentCrossFieldErrors(
  values: Readonly<Record<string, unknown>>,
  today: CalendarDate,
): FieldError[] {
  const errors: FieldError[] = []

  const occurredAt = values['occurredAt']
  if (typeof occurredAt === 'string' && occurredAt !== '') {
    const date = calendarDateOf(occurredAt)
    const ahead = daysUntil(date, today)
    // A future occurrence date is a typo — usually a year mistyped — and it silently
    // distorts every time-based metric it lands in.
    if (ahead !== null && ahead > 0) {
      errors.push({
        field: 'occurredAt',
        message: 'An incident cannot have happened in the future. Check the date.',
      })
    }
  }

  // `reportable` asserts a statutory duty. Pairing it with a near miss is almost
  // always a mis-click, and the two together would put a non-event into a
  // regulatory return.
  if (values['reportable'] === true && values['classification'] === 'near_miss') {
    errors.push({
      field: 'reportable',
      message:
        'A near miss harmed nobody, so it is not reportable to the authority. Reclassify the ' +
        'incident if somebody was in fact hurt.',
    })
  }

  return errors
}
