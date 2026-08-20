// ─────────────────────────────────────────────────────────────────────────────
// HSE committees and the meetings held under them.
//
// ── What is NOT in this file, and why ────────────────────────────────────────
//
// The capture forms are not here. Every field a committee or a meeting collects is
// declared once in ./schemas/committee.ts and rendered by SchemaForm. A second
// per-field validator here would be a second thing that can disagree with the
// database about what a valid record is — the duplication the schema engine exists
// to remove.
//
// Nor is the action tracker here. A meeting raises corrective actions, and
// `ACTION_SOURCES` in action.ts already carries 'committee' for exactly that. The
// reference implementation embedded an `actions[]` array with its own status
// vocabulary inside every meeting document, which is how it ended up with four
// spellings of "closed" across the codebase. Meeting-raised actions belong to the
// Action Tracker, not to a private array in this module. This is the ONE part of the
// reference this module does not reproduce, and it is a standing decision rather than
// an omission: the reference's {'Open','In Progress','Closed'} is the only status
// vocabulary it has, and re-introducing it here would give the platform a second,
// per-module spelling of the same three states.
//
// ── What IS reproduced verbatim, and why the values look like labels ─────────
//
// `MEETING_TYPES` below holds the reference's six meeting categories as the exact
// display strings it stores — 'HSE Committee Meeting', not 'hse_committee_meeting'.
// That is a deliberate replication decision, not an oversight, and it is worth being
// blunt about the cost: a value with spaces and capitals is fragile in a Firestore
// rule literal, in a composite index and in any roll-up key, and it cannot be
// relabelled by an org admin without changing what is stored. It is reproduced
// because the reference's compliance calendar, its stored records and its printed
// minutes all quote these exact strings, and a normalised copy would mean every
// migrated record needs a mapping table — which is its own silent-default bug.
//
// What IS here is everything a schema cannot express:
//
//   1. QUORUM. A meeting held without quorum is not a valid meeting, so quorum is
//      a computed verdict over the roster and the attendance list, with the roster
//      resolved AS OF the meeting date. It is never a stored boolean — see the
//      note on `assessQuorum`.
//
//   2. COMPOSITION. A statutory safety committee has rules about who sits on it
//      that no field definition can state: worker representatives must not be
//      outnumbered, there is one chair and one secretary, and the roster has a
//      size band.
//
//   3. CADENCE. Whether a committee is overdue a meeting, computed from dates and
//      never stored. Same reasoning as `dueState` in equipment.ts and
//      `reviewState` in risk.ts: a stored flag needs a nightly job to stay true,
//      and the morning it fails to run the whole estate reports as compliant.
//
//   4. AUTHORITY — thin wrappers over can(), so a caller asks "may this principal
//      do this here" and never "what role is this".
//
// ── The jurisdiction assumption, stated once, in the open ────────────────────
//
// The statutory numbers below are the India Factories Act 1948 s.41G shape as the
// model state Factories Rules flesh it out: a safety committee with equal
// representation of workers and management, a senior official as chair and the
// safety officer as secretary, six to twelve members. The Act itself fixes no
// numeric QUORUM, so `STATUTORY_QUORUM` is this platform's floor rather than a
// citation, and it is exported as data so a jurisdiction that fixes a different
// one changes one constant instead of hunting through branches. The rule that is
// NOT an assumption is the bilateral one: a consultation with no worker
// representative in the room is not a consultation, whatever the head-count.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate, Instant } from './base'
import { dayNumber, daysBetween, newId } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import type { FieldError } from './site'
import type { Staged } from './workflow'

/** Collection under `organizations/{orgId}/`. */
export const COMMITTEE_COLLECTION = 'committees'

/**
 * Meetings hang under their committee, not in a top-level collection.
 *
 * Same shape as injuries under incidents, for the same reason: a meeting has no
 * meaning apart from the committee that held it, its authority is the committee's
 * authority, and quorum can only be judged against that committee's roster. A
 * top-level `meetings` collection would need a `committeeId` filter on every read
 * and would make an orphaned meeting representable.
 */
export const MEETINGS_SUBCOLLECTION = 'meetings'

/** Schema ids, so getSchema/validateAgainstSchema callers never spell them twice. */
export const COMMITTEE_MODULE_ID = 'committee'
export const MEETING_MODULE_ID = 'committeeMeetings'

// ── Kinds of committee ───────────────────────────────────────────────────────

export const COMMITTEE_TYPES = [
  'safety_committee',
  'site_hse',
  'management_review',
  'contractor_safety',
  'welfare',
] as const
export type CommitteeType = (typeof COMMITTEE_TYPES)[number]

export const MEETING_FREQUENCIES = ['monthly', 'quarterly', 'half_yearly', 'annual'] as const
export type MeetingFrequency = (typeof MEETING_FREQUENCIES)[number]

export const MEETING_FREQUENCY_LABELS: Readonly<Record<MeetingFrequency, string>> = {
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  half_yearly: 'Every six months',
  annual: 'Annually',
}

/**
 * Cadence expressed in DAYS, and why that is not a shortcut.
 *
 * The duty is written in calendar months — "at least once a quarter" — and calendar
 * month arithmetic does not live in this module. base.ts is the only place calendar
 * arithmetic is implemented (see its header for the three divergent copies that
 * motivated it) and it offers day differences, not month addition. Rather than add a
 * fourth private date helper here, the interval is the LONGEST possible span of that
 * many calendar months:
 *
 *   monthly     31   (Jan → Feb is 31 days)
 *   quarterly   92   (Jan → Apr, and Jul → Oct, are 92)
 *   half_yearly 184  (Jul → Jan is 184)
 *   annual      366  (a leap year)
 *
 * The consequence is deliberate and worth being explicit about: a committee that
 * meets on the same date each period is NEVER flagged, and the slack is at most
 * three days. Rounding the other way — 30 for monthly — would flag a perfectly
 * compliant committee every January, and a compliance list that cries wolf gets
 * ignored, which costs more than three days of grace. A genuine five-week gap
 * (35 days) still shows as overdue.
 *
 * The honest fix is a `addMonths` in base.ts and a real due DATE. That file is not
 * ours to change; see the module's registration notes.
 */
export const FREQUENCY_INTERVAL_DAYS: Readonly<Record<MeetingFrequency, number>> = {
  monthly: 31,
  quarterly: 92,
  half_yearly: 184,
  annual: 366,
}

export interface CommitteeTypeDefinition {
  readonly code: CommitteeType
  readonly label: string
  /**
   * Whether composition and quorum are fixed by statute rather than by the org.
   *
   * Held as data next to the type it belongs to, for the same reason
   * `triggersRefill` sits on a defect definition: the alternative is a switch
   * statement in whatever code happens to be handling the committee, and that is
   * how one caller learns a safety committee is statutory and another does not.
   */
  readonly statutory: boolean
  /** The cadence a new committee of this type starts with. */
  readonly defaultFrequency: MeetingFrequency
}

export const COMMITTEE_TYPE_DEFINITIONS: readonly CommitteeTypeDefinition[] = [
  {
    code: 'safety_committee',
    label: 'Safety Committee (statutory)',
    statutory: true,
    defaultFrequency: 'quarterly',
  },
  {
    code: 'site_hse',
    label: 'Site HSE Committee',
    statutory: false,
    defaultFrequency: 'monthly',
  },
  {
    code: 'management_review',
    label: 'Management Review',
    statutory: false,
    // ISO 45001 clause 9.3 requires management review "at planned intervals";
    // annually is the interval nearly every certified organization actually runs.
    defaultFrequency: 'annual',
  },
  {
    code: 'contractor_safety',
    label: 'Contractor Safety Committee',
    statutory: false,
    defaultFrequency: 'monthly',
  },
  {
    code: 'welfare',
    label: 'Canteen & Welfare Committee',
    statutory: false,
    defaultFrequency: 'quarterly',
  },
]

export const isCommitteeType = (value: unknown): value is CommitteeType =>
  typeof value === 'string' && (COMMITTEE_TYPES as readonly string[]).includes(value)

export const isMeetingFrequency = (value: unknown): value is MeetingFrequency =>
  typeof value === 'string' && (MEETING_FREQUENCIES as readonly string[]).includes(value)

/** One type definition, or null for a type this version does not know. */
export function committeeTypeDefinition(type: unknown): CommitteeTypeDefinition | null {
  return COMMITTEE_TYPE_DEFINITIONS.find((d) => d.code === type) ?? null
}

export const committeeTypeLabel = (type: unknown): string =>
  committeeTypeDefinition(type)?.label ?? String(type)

/**
 * Is this committee's composition fixed by statute?
 *
 * An unrecognised type is NOT statutory — not because it is safe to assume so, but
 * because applying the composition rules to a type nothing recognises would produce
 * a list of violations against a standard nobody chose. `validateCommittee` refuses
 * the unknown type outright instead, which is the diagnosable failure.
 */
export const isStatutoryCommittee = (type: unknown): boolean =>
  committeeTypeDefinition(type)?.statutory === true

// ── Membership ───────────────────────────────────────────────────────────────

/**
 * Which side of the table a member sits on.
 *
 * The whole point of a safety committee is that both are in the room. Modelling
 * this as a field on the member — rather than inferring it from a platform role —
 * is what makes that checkable: a worker representative is very often a machine
 * operator with an `employee` role, and a contractor's safety supervisor may have
 * no platform account at all.
 */
export const COMMITTEE_SIDES = ['management', 'worker'] as const
export type CommitteeSide = (typeof COMMITTEE_SIDES)[number]

export const COMMITTEE_SIDE_LABELS: Readonly<Record<CommitteeSide, string>> = {
  management: 'Management representative',
  worker: 'Worker representative',
}

export const COMMITTEE_MEMBER_ROLES = ['chair', 'secretary', 'member'] as const
export type CommitteeMemberRole = (typeof COMMITTEE_MEMBER_ROLES)[number]

export const COMMITTEE_MEMBER_ROLE_LABELS: Readonly<Record<CommitteeMemberRole, string>> = {
  chair: 'Chairperson',
  secretary: 'Secretary',
  member: 'Member',
}

/**
 * One seat on the committee.
 *
 * ── Why members are not a schema field ───────────────────────────────────────
 *
 * The schema engine describes scalar fields and choice lists. A roster is a
 * repeating group with its own per-row rules, which no `FieldDefinition` can
 * express — the same reason an equipment asset's `defects` are on the interface and
 * not in the schema. So the roster is edited through its own path and validated
 * here, and the schema stays the single source of truth for everything it CAN
 * describe.
 *
 * ── Why these names are plain, not sealed ────────────────────────────────────
 *
 * A statutory committee's composition is meant to be visible: state factories rules
 * generally require the members to be notified and displayed. Sealing the roster
 * would also make quorum unjudgeable by anything but a browser holding the key,
 * which would put the validity of a meeting behind a passphrase. The minutes are
 * where the sensitive content lives, and those ARE sealed.
 */
export interface CommitteeMember {
  /**
   * Required, and never an array index. A tracker that uses a row's position as its
   * handle writes to the wrong row the moment anything is inserted or removed — see
   * the header of action.ts for the bug that produced.
   */
  readonly id: string
  /** Null for an appointee with no platform account: a contractor's rep, a visitor. */
  readonly userId: string | null
  readonly name: string
  readonly designation: string
  readonly side: CommitteeSide
  readonly role: CommitteeMemberRole
  readonly appointedOn: CalendarDate | null
  /**
   * When they left the committee. Null while serving.
   *
   * A departing member is STEPPED DOWN, never deleted from the roster. That is what
   * makes a two-year-old meeting still judgeable: quorum is assessed against the
   * roster as it stood on the day, and a roster you can delete from cannot be
   * reconstructed. `rosterRemovals` refuses a write that drops a row.
   */
  readonly steppedDownOn: CalendarDate | null
}

/** Mint a member row. Pure — the id's time component is supplied. */
export function newCommitteeMember(
  input: Omit<CommitteeMember, 'id'>,
  now: number,
  random: () => number = Math.random,
): CommitteeMember {
  return { ...input, id: newId('cm', now, random) }
}

/**
 * Was this person on the committee on `asOf`?
 *
 * A member with no `appointedOn` counts as always having served. That is the
 * lenient reading, and it is the right one: the alternative excludes every member
 * of a committee whose appointment dates were never backfilled, which silently
 * makes every historical meeting inquorate. An UNREADABLE date is treated the same
 * way as a missing one — reporting a committee as unstaffed because someone typed
 * `2026-02-30` would be a worse answer than ignoring the field.
 *
 * The day someone steps down, they are out: `steppedDownOn` is the last day they do
 * NOT count, so a meeting on the day of departure does not count them. A member who
 * attends a meeting and resigns in it should be recorded as stepping down the
 * following day, which is what actually happened.
 */
export function memberIsActive(
  member: Pick<CommitteeMember, 'appointedOn' | 'steppedDownOn'>,
  asOf: CalendarDate,
): boolean {
  const day = dayNumber(asOf)
  if (day === null) return false

  const from = dayNumber(member.appointedOn)
  if (from !== null && from > day) return false

  const until = dayNumber(member.steppedDownOn)
  if (until !== null && until <= day) return false

  return true
}

/** The roster as it stood on a date. */
export const activeMembers = (
  members: readonly CommitteeMember[],
  asOf: CalendarDate,
): CommitteeMember[] => members.filter((m) => memberIsActive(m, asOf))

/** How many seats each side holds, on a date. */
export function seatsBySide(
  members: readonly CommitteeMember[],
  asOf: CalendarDate,
): Readonly<Record<CommitteeSide, number>> {
  const counts: Record<CommitteeSide, number> = { management: 0, worker: 0 }
  for (const member of activeMembers(members, asOf)) counts[member.side] += 1
  return counts
}

/** Serving members holding a role, on a date. Plural because two chairs is a fault. */
export const membersInRole = (
  members: readonly CommitteeMember[],
  role: CommitteeMemberRole,
  asOf: CalendarDate,
): CommitteeMember[] => activeMembers(members, asOf).filter((m) => m.role === role)

// ── Composition ──────────────────────────────────────────────────────────────

export interface CompositionRule {
  readonly minMembers: number
  readonly maxMembers: number
  /** Worker representatives must not be outnumbered by management. */
  readonly workersAtLeastManagement: boolean
  readonly requireChair: boolean
  readonly requireSecretary: boolean
}

/**
 * The statutory shape. See the jurisdiction note in this file's header.
 *
 * `workersAtLeastManagement` rather than "exactly equal": the Act's words are
 * equal representation, and every state rule that expands on it permits the workers'
 * side to be larger. Requiring exact equality would refuse a committee that is MORE
 * representative than the statute demands, which is not a failure worth blocking.
 */
export const STATUTORY_COMPOSITION: CompositionRule = {
  minMembers: 6,
  maxMembers: 12,
  workersAtLeastManagement: true,
  requireChair: true,
  requireSecretary: true,
}

/**
 * A non-statutory committee still needs someone in the chair and someone taking the
 * minutes — otherwise there is nobody to convene it and no record of what it decided.
 * Everything else is the org's business.
 */
export const VOLUNTARY_COMPOSITION: CompositionRule = {
  minMembers: 2,
  maxMembers: 50,
  workersAtLeastManagement: false,
  requireChair: true,
  requireSecretary: false,
}

export const compositionRuleFor = (type: unknown): CompositionRule =>
  isStatutoryCommittee(type) ? STATUTORY_COMPOSITION : VOLUNTARY_COMPOSITION

/**
 * Problems with the roster's SHAPE, independent of any statute.
 *
 * Split from `compositionProblems` because these are data faults — a duplicate id, a
 * nameless row, a departure before the appointment — and they would make every
 * downstream judgement meaningless. A caller shows them differently: a shape fault
 * is a bug to fix, a composition breach is a governance finding.
 */
export function validateRoster(members: readonly CommitteeMember[]): FieldError[] {
  const errors: FieldError[] = []
  const seen = new Set<string>()

  members.forEach((member, index) => {
    const at = `members[${index}]`

    if (typeof member.id !== 'string' || member.id.trim() === '') {
      errors.push({ field: at, message: 'Every committee member needs an id.' })
    } else if (seen.has(member.id)) {
      errors.push({
        field: at,
        message:
          `Two rows share the member id "${member.id}". Attendance is recorded against the id, ` +
          `so a duplicate would count one person twice towards quorum.`,
      })
    } else {
      seen.add(member.id)
    }

    if (typeof member.name !== 'string' || member.name.trim() === '') {
      errors.push({ field: `${at}.name`, message: 'A committee member needs a name.' })
    }
    if (!(COMMITTEE_SIDES as readonly string[]).includes(member.side)) {
      errors.push({
        field: `${at}.side`,
        message: `Say whether ${member.name || 'this member'} represents management or the workforce — quorum depends on it.`,
      })
    }
    if (!(COMMITTEE_MEMBER_ROLES as readonly string[]).includes(member.role)) {
      errors.push({
        field: `${at}.role`,
        message: `Role must be one of: ${COMMITTEE_MEMBER_ROLES.join(', ')}.`,
      })
    }

    for (const [key, value] of [
      ['appointedOn', member.appointedOn],
      ['steppedDownOn', member.steppedDownOn],
    ] as const) {
      if (value !== null && value !== undefined && value !== '' && dayNumber(value) === null) {
        errors.push({ field: `${at}.${key}`, message: `${key} must be a date, as YYYY-MM-DD.` })
      }
    }

    const from = dayNumber(member.appointedOn)
    const until = dayNumber(member.steppedDownOn)
    if (from !== null && until !== null && until < from) {
      errors.push({
        field: `${at}.steppedDownOn`,
        message: `${member.name || 'This member'} is recorded as leaving (${String(member.steppedDownOn)}) before being appointed (${String(member.appointedOn)}).`,
      })
    }
  })

  return errors
}

/**
 * Rows the incoming roster has dropped.
 *
 * A member who leaves is stepped down, never deleted — otherwise the roster as it
 * stood on the day of an old meeting can no longer be reconstructed and that
 * meeting's quorum becomes unjudgeable. This is the same append-only guarantee as
 * the equipment defect log, and it is enforced at the write path rather than trusted.
 */
export function rosterRemovals(
  existing: readonly CommitteeMember[],
  incoming: readonly CommitteeMember[],
): FieldError[] {
  const kept = new Set(incoming.map((m) => m.id))
  return existing
    .filter((m) => !kept.has(m.id))
    .map((m) => ({
      field: 'members',
      message:
        `${m.name || m.id} cannot be removed from the roster. Record the date they stepped down ` +
        `instead — quorum for past meetings is judged against the roster as it stood then, and a ` +
        `deleted member makes those meetings unjudgeable.`,
    }))
}

/**
 * Where the composition breaches the rule for this type of committee, on a date.
 *
 * Returned as findings rather than thrown, and NOT enforced at the write path: a
 * committee is assembled a member at a time, and refusing to save a roster of three
 * on the way to six would make it impossible to build one. The register shows the
 * breach instead, which is the honest state — "this statutory committee is not
 * lawfully constituted" is exactly what a compliance list should be saying out loud.
 */
export function compositionProblems(
  committee: Pick<Committee, 'type' | 'members'>,
  asOf: CalendarDate,
): FieldError[] {
  const rule = compositionRuleFor(committee.type)
  const serving = activeMembers(committee.members, asOf)
  const errors: FieldError[] = []
  const what = isStatutoryCommittee(committee.type) ? 'A statutory safety committee' : 'This committee'

  if (serving.length < rule.minMembers) {
    errors.push({
      field: 'members',
      message: `${what} needs at least ${rule.minMembers} serving members; it has ${serving.length}.`,
    })
  }
  if (serving.length > rule.maxMembers) {
    errors.push({
      field: 'members',
      message:
        `${what} may have at most ${rule.maxMembers} members; it has ${serving.length}. ` +
        `Beyond that size a committee stops deliberating and starts presenting.`,
    })
  }

  const seats = seatsBySide(committee.members, asOf)
  if (rule.workersAtLeastManagement && seats.worker < seats.management) {
    errors.push({
      field: 'members',
      message:
        `Worker representatives (${seats.worker}) are outnumbered by management (${seats.management}). ` +
        `Equal representation is the point of the committee — a management majority makes it a ` +
        `briefing, not a consultation.`,
    })
  }

  for (const [role, required] of [
    ['chair', rule.requireChair],
    ['secretary', rule.requireSecretary],
  ] as const) {
    if (!required) continue
    const holders = membersInRole(committee.members, role, asOf)
    if (holders.length === 0) {
      errors.push({
        field: 'members',
        message: `${what} needs a ${COMMITTEE_MEMBER_ROLE_LABELS[role].toLowerCase()}.`,
      })
    } else if (holders.length > 1) {
      errors.push({
        field: 'members',
        message:
          `There are ${holders.length} people recorded as ${COMMITTEE_MEMBER_ROLE_LABELS[role].toLowerCase()} ` +
          `(${holders.map((m) => m.name).join(', ')}). There can be only one at a time.`,
      })
    }
  }

  return errors
}

// ── Quorum ───────────────────────────────────────────────────────────────────

/**
 * What it takes for a meeting to count.
 *
 * ── Why there is no "fraction of the roster" knob ────────────────────────────
 *
 * The obvious design is "a majority of members must attend". It was rejected: a
 * fraction-of-roster quorum makes a committee HARDER to convene the more people it
 * appoints, which gives a chair a standing reason not to appoint the extra worker
 * representatives the statute wants. A fixed floor plus a per-side minimum has no
 * such perverse incentive, and it is also the shape the statute itself takes.
 */
export interface QuorumRule {
  /** Serving members who must attend, whatever the roster size. */
  readonly minAttendees: number
  /** The bilateral rule: how many from each side must be in the room. */
  readonly minPerSide: Readonly<Record<CommitteeSide, number>>
  readonly requireChair: boolean
}

/**
 * This platform's floor for a statutory committee. NOT a citation.
 *
 * s.41G fixes composition and leaves quorum to the state rules, most of which leave
 * it to the committee's own constitution. Four is chosen because it is the smallest
 * number that can carry the bilateral rule with a spare on each side, so a single
 * absence does not collapse the meeting. An org whose constitution says otherwise
 * raises `quorumMinAttendees`; `validateCommittee` refuses anything lower.
 */
export const STATUTORY_QUORUM: QuorumRule = {
  minAttendees: 4,
  minPerSide: { management: 1, worker: 1 },
  requireChair: true,
}

export const VOLUNTARY_QUORUM: QuorumRule = {
  minAttendees: 2,
  minPerSide: { management: 0, worker: 0 },
  requireChair: false,
}

export const defaultQuorumFor = (type: unknown): QuorumRule =>
  isStatutoryCommittee(type) ? STATUTORY_QUORUM : VOLUNTARY_QUORUM

/** The rule a committee record carries, in the shape `assessQuorum` takes. */
export const quorumRuleOf = (
  committee: Pick<
    Committee,
    'quorumMinAttendees' | 'quorumMinManagement' | 'quorumMinWorkers' | 'quorumRequiresChair'
  >,
): QuorumRule => ({
  minAttendees: committee.quorumMinAttendees,
  minPerSide: {
    management: committee.quorumMinManagement,
    worker: committee.quorumMinWorkers,
  },
  requireChair: committee.quorumRequiresChair === true,
})

/**
 * One line of the attendance register.
 *
 * Plain, never sealed. Counts and dates have to stay queryable and chartable —
 * "attendance by site over the year" is one of the few numbers this module produces
 * that a regulator actually asks for — and quorum has to be computable by the
 * server, which holds no keys.
 */
export interface AttendanceEntry {
  /** Roster member id, or null for a guest who is not on the committee. */
  readonly memberId: string | null
  /** As written in the register. A guest has no roster row to take a name from. */
  readonly name: string
  readonly present: boolean
  /** Why they were absent. Only meaningful when `present` is false. */
  readonly apology: string
  /**
   * Role or affiliation, as the printed roster's "Role / Affiliation" column shows it.
   *
   * The reference captures this per ATTENDEE rather than per roster row, and that is
   * the reason it is here and not left to `CommitteeMember.designation`: a guest has
   * no roster row, so without this an external contractor appears on the minutes as a
   * bare name with no indication of who they are or who they work for. That is the
   * column the paper record has always had and the one ours could not fill.
   */
  readonly role: string
  /** Department or contracting company. Captured by the reference, printed by neither. */
  readonly dept: string
}

/**
 * What the reference stamps on an external attendee, verbatim.
 *
 * Its rows carry `userId: 'External'` as the sentinel every EXT badge tests. Ours has
 * no `userId` on an attendance row — `memberId === null` already means "not on this
 * committee" and is what `assessQuorum` counts as a guest — so the sentinel is
 * expressed by these two values plus a null memberId rather than by a third field
 * saying the same thing a different way.
 */
export const EXTERNAL_ATTENDEE_ROLE = 'External / Contractor'
export const EXTERNAL_ATTENDEE_DEPT = 'N/A'

/** One register line for somebody who is not on the committee. Present by definition. */
export function externalAttendee(name: string): AttendanceEntry {
  return {
    memberId: null,
    name: name.trim(),
    present: true,
    apology: '',
    role: EXTERNAL_ATTENDEE_ROLE,
    dept: EXTERNAL_ATTENDEE_DEPT,
  }
}

export const isExternalAttendee = (entry: Pick<AttendanceEntry, 'memberId'>): boolean =>
  entry.memberId === null

export const QUORUM_SHORTFALL_CODES = ['no_roster', 'head_count', 'side', 'chair'] as const
export type QuorumShortfallCode = (typeof QUORUM_SHORTFALL_CODES)[number]

export interface QuorumShortfall {
  readonly code: QuorumShortfallCode
  readonly message: string
}

export interface QuorumAssessment {
  readonly met: boolean
  /** Serving members present. Guests are excluded — see below. */
  readonly present: number
  readonly required: number
  readonly rosterSize: number
  readonly presentBySide: Readonly<Record<CommitteeSide, number>>
  readonly chairPresent: boolean
  /**
   * People in the room who are not on the roster.
   *
   * Surfaced rather than discarded, because a meeting with eleven guests and two
   * members LOOKS well attended in any head-count that does not separate them. That
   * is the shape a meeting takes when it has quietly stopped being a committee.
   */
  readonly guestsPresent: number
  /** Every unmet condition, in words. Empty exactly when `met` is true. */
  readonly shortfalls: readonly QuorumShortfall[]
}

/**
 * Is this meeting quorate?
 *
 * ── Computed, never stored ───────────────────────────────────────────────────
 *
 * There is deliberately no `quorate` boolean on a meeting document. A stored verdict
 * is a claim that can drift from the attendance register beside it, and the drift is
 * silent: correcting the register after the fact would leave a meeting marked valid
 * that the register says was not. Recomputing costs a loop over a dozen rows.
 *
 * ── The roster is resolved AS OF the meeting date ─────────────────────────────
 *
 * Not the roster as it is today. A committee that has since lost half its members
 * must not retroactively make last year's meetings inquorate, and one that has since
 * doubled in size must not make them look better than they were. This is the whole
 * reason `appointedOn` and `steppedDownOn` exist and the reason a member is stepped
 * down rather than deleted.
 *
 * ── Guests never count ───────────────────────────────────────────────────────
 *
 * An attendance row whose `memberId` is null, or points at somebody who was not
 * serving on the day, adds to `guestsPresent` and nothing else. A safety adviser and
 * three contractors do not make a committee quorate, however useful they were.
 *
 * ── An empty roster is never quorate ─────────────────────────────────────────
 *
 * Reported as its own shortfall rather than falling out of the arithmetic, because it
 * would not always fall out: a rule with `minAttendees: 0` — which a mis-typed form
 * can produce — would otherwise declare a meeting of nobody valid.
 */
export function assessQuorum(
  rule: QuorumRule,
  members: readonly CommitteeMember[],
  attendance: readonly AttendanceEntry[],
  asOf: CalendarDate,
): QuorumAssessment {
  const serving = activeMembers(members, asOf)
  const servingById = new Map(serving.map((m) => [m.id, m]))

  // A set, not a count: an attendance register assembled by two people can list the
  // same member twice, and counting rows would let one person satisfy a quorum of two.
  const presentIds = new Set<string>()
  let guestsPresent = 0

  for (const entry of attendance) {
    if (entry.present !== true) continue
    const member = entry.memberId === null ? undefined : servingById.get(entry.memberId)
    if (member) presentIds.add(member.id)
    else guestsPresent += 1
  }

  const presentBySide: Record<CommitteeSide, number> = { management: 0, worker: 0 }
  for (const id of presentIds) {
    const member = servingById.get(id)
    if (member) presentBySide[member.side] += 1
  }

  const chair = serving.find((m) => m.role === 'chair')
  const chairPresent = chair !== undefined && presentIds.has(chair.id)

  const required = Math.max(0, Math.trunc(rule.minAttendees))
  const shortfalls: QuorumShortfall[] = []

  if (serving.length === 0) {
    shortfalls.push({
      code: 'no_roster',
      message:
        'No members were serving on this committee on that date, so there was no committee to ' +
        'reach a quorum. Record the roster and the dates people were appointed.',
    })
  }

  if (presentIds.size < required) {
    shortfalls.push({
      code: 'head_count',
      message:
        `${presentIds.size} of the ${serving.length} serving members attended; ${required} are ` +
        `needed for a quorum.` +
        (guestsPresent > 0
          ? ` The ${guestsPresent} guest${guestsPresent === 1 ? '' : 's'} present do not count.`
          : ''),
    })
  }

  for (const side of COMMITTEE_SIDES) {
    const need = Math.max(0, Math.trunc(rule.minPerSide[side]))
    if (need === 0 || presentBySide[side] >= need) continue
    shortfalls.push({
      code: 'side',
      message:
        `${presentBySide[side]} ${COMMITTEE_SIDE_LABELS[side].toLowerCase()}${presentBySide[side] === 1 ? '' : 's'} ` +
        `attended; ${need} ${need === 1 ? 'is' : 'are'} needed. A meeting without both sides in the ` +
        `room is a briefing, not a consultation, and does not discharge the duty to consult.`,
    })
  }

  if (rule.requireChair && !chairPresent) {
    shortfalls.push({
      code: 'chair',
      message: chair
        ? `The chairperson (${chair.name}) did not attend, and this committee requires them to.`
        : 'No chairperson was serving on that date, and this committee requires one to attend.',
    })
  }

  return {
    met: shortfalls.length === 0,
    present: presentIds.size,
    required,
    rosterSize: serving.length,
    presentBySide,
    chairPresent,
    guestsPresent,
    shortfalls,
  }
}

/**
 * Quorum for a stored meeting, against its own committee.
 *
 * Uses the rule SNAPSHOT the meeting carries when it has one. A committee that
 * tightens its quorum next year must not retroactively invalidate meetings that were
 * lawful under the old rule — that is rewriting history, which for a compliance
 * system is the one thing the record must not do. Falling back to the committee's
 * current rule covers meetings recorded before snapshots existed; those are judged
 * by today's rule, which is the best available answer and is stated here rather than
 * hidden.
 */
export function meetingQuorum(
  committee: Pick<
    Committee,
    | 'members'
    | 'quorumMinAttendees'
    | 'quorumMinManagement'
    | 'quorumMinWorkers'
    | 'quorumRequiresChair'
  >,
  meeting: Pick<Meeting, 'heldOn' | 'attendance' | 'quorumRule'>,
): QuorumAssessment {
  const rule = meeting.quorumRule ?? quorumRuleOf(committee)
  return assessQuorum(rule, committee.members, meeting.attendance, meeting.heldOn)
}

// ── The stored records ───────────────────────────────────────────────────────

/**
 * A committee.
 *
 * `siteId`, `region` and `entity` are denormalised onto the record because they are
 * the authorization inputs — see RecordTarget in rbac.ts. Resolving them from the
 * site register on every read would cost a document read per row on every list.
 */
export interface Committee extends BaseDocument, Staged {
  /** Narrowed from BaseDocument: a committee consults the people at a place. */
  readonly siteId: string
  readonly region: string
  readonly entity: string

  readonly name: string
  readonly type: CommitteeType
  /** Free text: what this committee's remit covers. */
  readonly scope: string
  readonly frequency: MeetingFrequency
  /**
   * When the committee was constituted.
   *
   * Nullable, and the cadence clock falls back to it when no quorate meeting has
   * happened yet — otherwise a committee that has never met would sit at "no date to
   * measure from" for ever and never appear on an overdue list.
   */
  readonly constitutedOn: CalendarDate | null

  // The quorum rule, flattened into scalars so SchemaForm can render it and a query
  // can filter on it. `quorumRuleOf` reassembles it.
  readonly quorumMinAttendees: number
  readonly quorumMinManagement: number
  readonly quorumMinWorkers: number
  readonly quorumRequiresChair: boolean

  readonly members: readonly CommitteeMember[]
  /**
   * A stage from the module schema's `granularity.workflow`, carried with its history
   * via `Staged`.
   *
   * Dissolving a committee is the transition that matters, and the history is what
   * makes "the committee lapsed for eight months and was reconstituted" legible two
   * years later — which is exactly the question an inspector asks. `workflow.ts`
   * requires a reason for a backward move, so reconstituting one cannot be silent.
   */
  readonly status: string
}

export type CommitteeInput = Omit<
  Committee,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

export const COMMITTEE_STATUSES = ['draft', 'active', 'dissolved'] as const
export const COMMITTEE_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: 'Being formed',
  active: 'Active',
  dissolved: 'Dissolved',
}

/**
 * Statuses that owe the organization a meeting.
 *
 * A committee still being formed has nothing to be late for, and a dissolved one
 * cannot meet. Including either would fill the overdue list with rows nobody can
 * ever clear, which is how a compliance list gets ignored.
 */
export const owesMeetings = (status: string): boolean => status === 'active'

export const MEETING_KINDS = ['regular', 'extraordinary'] as const
export type MeetingKind = (typeof MEETING_KINDS)[number]

export const MEETING_KIND_LABELS: Readonly<Record<MeetingKind, string>> = {
  regular: 'Regular meeting',
  extraordinary: 'Extraordinary meeting',
}

// ── The meeting CATEGORY, reproduced verbatim ────────────────────────────────

/**
 * What kind of business the meeting transacted. Labelled "Meeting Category".
 *
 * These are the reference implementation's six strings, stored exactly as written —
 * spaces, capitals and all. See this file's header for why they are not normalised to
 * codes and what that costs.
 *
 * ── This is a different axis from `kind`, and both are kept ──────────────────
 *
 * `kind` says whether a meeting was convened inside the normal cadence (regular) or
 * outside it (extraordinary); the category says what was on the table. An Emergency
 * Planning session convened the week after an incident is `extraordinary` AND
 * 'Emergency Planning' — neither value can be derived from the other, and collapsing
 * them would lose the distinction that decides whether a gap in the cadence was
 * covered by a real cycle meeting or by a one-off.
 *
 * It is also a different axis from `status`. The reference has no record-level
 * lifecycle at all, so there is nothing there for MEETING_STATUSES to replicate: a
 * meeting record in the reference is created already complete because it is minutes,
 * not a request. Ours keeps scheduled → held → minutes_circulated → closed, which is
 * what makes `meetingHasHappened` able to refuse a diary entry as evidence of a
 * consultation. Removing it to match an absence would delete the check, not port it.
 */
export const MEETING_TYPES = [
  'HSE Committee Meeting',
  'Risk Assessment Review',
  'Policy Review',
  'Emergency Planning',
  'Management of Change',
  'Management Review',
] as const
export type MeetingType = (typeof MEETING_TYPES)[number]

/** What a new meeting starts as, exactly as the reference's form does. */
export const DEFAULT_MEETING_TYPE: MeetingType = 'HSE Committee Meeting'

export const isMeetingType = (value: unknown): value is MeetingType =>
  typeof value === 'string' && (MEETING_TYPES as readonly string[]).includes(value)

// ── The statutory calendar, per category ─────────────────────────────────────

/**
 * How often a SITE owes each category of meeting.
 *
 * ── Why this sits alongside the per-committee cadence and does not replace it ─
 *
 * `cadenceState` further down answers "is this standing committee meeting as often as
 * it undertook to?" — measured from the last QUORATE meeting, per committee. This
 * answers the reference's question instead: "has this site done its Policy Review this
 * year?" — per category, across every committee at the site. The two are genuinely
 * different obligations and neither subsumes the other: a site can hold twelve quorate
 * HSE committee meetings and still never review its policy.
 *
 * ── One replicated quirk, stated rather than fixed ───────────────────────────
 *
 * 'Risk Assessment Review' is checked over the calendar YEAR like the other four but
 * is labelled "Annual Requirement" where they say "Yearly Requirement". That is the
 * reference's own wording (getFreqLabel in Consultation.jsx) and it is reproduced
 * verbatim; the two words mean the same thing here and the difference is cosmetic.
 * 'Management of Change' is deliberately absent: it is convened by an event, so
 * flagging it as pending would put a row on the list that nothing can ever clear.
 */
export interface MeetingCadenceRequirement {
  readonly type: MeetingType
  /** The window it must fall inside. */
  readonly period: 'month' | 'year'
  /** The words the compliance calendar shows, e.g. "Monthly Requirement". */
  readonly label: string
}

/**
 * Order matters: it is the order the compliance calendar lists pending items in, and
 * it is the reference's order — the monthly obligation first, then the four annual
 * ones in the order it pushes them.
 */
export const MEETING_CADENCE_REQUIREMENTS: readonly MeetingCadenceRequirement[] = [
  { type: 'HSE Committee Meeting', period: 'month', label: 'Monthly Requirement' },
  { type: 'Management Review', period: 'year', label: 'Yearly Requirement' },
  { type: 'Policy Review', period: 'year', label: 'Yearly Requirement' },
  { type: 'Risk Assessment Review', period: 'year', label: 'Annual Requirement' },
  { type: 'Emergency Planning', period: 'year', label: 'Yearly Requirement' },
]

export const meetingCadenceRequirement = (type: unknown): MeetingCadenceRequirement | null =>
  MEETING_CADENCE_REQUIREMENTS.find((r) => r.type === type) ?? null

/** January is 0, to match `Date#getMonth` and the calendar's own month cursor. */
export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/** `YYYY-MM-DD` split into a year and a zero-based month, or null if unreadable. */
function yearMonthOf(date: unknown): { year: number; month: number } | null {
  if (typeof date !== 'string') return null
  const parts = date.split('-')
  const year = Number(parts[0])
  const month = Number(parts[1])
  if (!Number.isInteger(year) || !Number.isInteger(month)) return null
  if (month < 1 || month > 12) return null
  return { year, month: month - 1 }
}

/**
 * The categories a site still owes for the month on screen.
 *
 * ── Replicated as the reference wrote it, including what it does not check ───
 *
 * A meeting record of the right category dated inside the window clears the
 * requirement. The reference does not ask whether that meeting was quorate, and it
 * does not ask whether it actually happened or is merely in the diary. I think both
 * are mistakes — a scheduled meeting nobody attends should not discharge a statutory
 * review, and that is precisely the failure `meetingHasHappened` exists to catch on
 * the other cadence — but the decision here was to replicate rather than improve, so
 * this behaves as the reference does and says so out loud instead of quietly
 * tightening it. Anyone who wants the stricter reading filters the list before
 * calling.
 *
 * Withdrawn meetings ARE skipped. That is not a divergence: the reference hard-deletes
 * a meeting, so a deleted one is simply not in the list it iterates. Ours soft-deletes,
 * and letting a withdrawn record clear a requirement would make withdrawal a way to
 * fabricate compliance.
 */
export function pendingMeetingTypes(
  meetings: readonly Pick<Meeting, 'type' | 'heldOn' | 'deletedAt'>[],
  month: number,
  year: number,
): MeetingType[] {
  const held = meetings.filter((m) => m.deletedAt === null)

  return MEETING_CADENCE_REQUIREMENTS.filter((requirement) => {
    const satisfied = held.some((m) => {
      if (m.type !== requirement.type) return false
      const on = yearMonthOf(m.heldOn)
      if (on === null || on.year !== year) return false
      return requirement.period === 'year' || on.month === month
    })
    return !satisfied
  }).map((r) => r.type)
}

/**
 * The subject the reference pre-fills when somebody logs a pending meeting from the
 * calendar: `HSE Committee Meeting _ March _ 2026`.
 *
 * The underscore separators are the reference's, kept because the string is what ends
 * up stored on the record and printed on the minutes — changing it would make a
 * migrated set of records and a newly logged one look like different systems.
 */
export function pendingMeetingSubject(type: MeetingType, month: number, year: number): string {
  const name = MONTH_NAMES[month] ?? String(month + 1)
  return `${type} _ ${name} _ ${year}`
}

export const MEETING_STATUSES = ['scheduled', 'held', 'minutes_circulated', 'closed'] as const
export const MEETING_STATUS_LABELS: Readonly<Record<string, string>> = {
  scheduled: 'Scheduled',
  held: 'Held, minutes pending',
  minutes_circulated: 'Minutes circulated',
  closed: 'Closed',
}

/**
 * One meeting, stored under its committee.
 *
 * `minutes` and `decisions` arrive as sealed envelope strings and are stored that
 * way; this layer never sees their contents. Everything the cadence and the charts
 * need — the date, the attendance, the kind — stays plain, which is the split
 * schema.ts's header describes.
 */
export interface Meeting extends BaseDocument, Staged {
  readonly committeeId: string
  readonly siteId: string
  readonly region: string
  readonly entity: string

  readonly kind: MeetingKind
  /** The reference's "Meeting Category", stored as one of MEETING_TYPES verbatim. */
  readonly type: MeetingType
  readonly heldOn: CalendarDate
  /** `HH:MM`, 24-hour. Validated by the schema's pattern, not here. */
  readonly startTime: string
  readonly venue: string
  /**
   * The one line that says what the meeting was about. Labelled
   * "Subject / Primary Agenda", capped at 200 characters by the schema.
   *
   * Named `subject` because that is the reference's key and the register, the calendar
   * tile and the printed header all quote it. It replaced a longer free-text `agenda`
   * field: the reference's is a headline, not a numbered list, and the detail that used
   * to go here belongs in `preRequisites` and `minutes`.
   */
  readonly subject: string
  /** What had to be prepared or reviewed beforehand. Plain, like the agenda. */
  readonly preRequisites: string
  /** Sealed. encrypted:general — minutes name people and record grievances. */
  readonly minutes: string
  /** Sealed, same class and for the same reason. */
  readonly decisions: string
  readonly attendance: readonly AttendanceEntry[]
  /**
   * The quorum rule in force when the meeting was recorded.
   *
   * Snapshotted so a later change to the committee's rule cannot retroactively
   * invalidate a meeting that was lawful when it was held. Null on records written
   * before snapshots existed; `meetingQuorum` documents what it does with that.
   */
  readonly quorumRule: QuorumRule | null
  readonly nextMeetingPlannedOn: CalendarDate | null
}

export type MeetingInput = Omit<
  Meeting,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** A record's scope target, in the one shape every authority check takes. */
export const committeeTarget = (
  record: Pick<Committee, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: record.siteId,
  region: record.region,
  entity: record.entity,
})

// ── Cadence and overdue detection ────────────────────────────────────────────

/**
 * Ordered worst-first. `unknown` sits between due_soon and ok for the same reason as
 * the equipment module's: a committee whose cadence cannot be measured is NOT
 * compliant, so it must not sort below one with a date in the future — but it ranks
 * below the two known failures, because a known breach against a known date is more
 * actionable than a gap in the record.
 *
 * `not_required` is last. It is the only level that is a statement about the
 * committee rather than about its punctuality.
 */
export const MEETING_DUE_LEVELS = ['overdue', 'due_soon', 'unknown', 'ok', 'not_required'] as const
export type MeetingDueLevel = (typeof MEETING_DUE_LEVELS)[number]

export const MEETING_DUE_LEVEL_RANK: Readonly<Record<MeetingDueLevel, number>> = {
  overdue: 0,
  due_soon: 1,
  unknown: 2,
  ok: 3,
  not_required: 4,
}

/**
 * A word for every level, because colour must never be the only carrier of meaning:
 * red and amber are indistinguishable to a red-green colourblind reader, and this is
 * the list that says whether an organization is consulting its workforce at all.
 */
export const MEETING_DUE_LEVEL_LABELS: Readonly<Record<MeetingDueLevel, string>> = {
  overdue: 'Meeting overdue',
  due_soon: 'Meeting due soon',
  unknown: 'No date to measure from',
  ok: 'On schedule',
  not_required: 'Not required',
}

/**
 * The warning window, in days.
 *
 * 14, not the 30 the equipment module uses. A monthly committee's whole interval is
 * 31 days, so a 30-day window would leave it permanently amber and the warning would
 * carry no information. Two weeks is also about what it takes to circulate an agenda
 * and get half a dozen diaries to agree.
 */
export const MEETING_DUE_SOON_DAYS = 14

export interface CadenceState {
  readonly level: MeetingDueLevel
  /** Days allowed between meetings for this frequency. */
  readonly intervalDays: number | null
  readonly reference: 'last_quorate_meeting' | 'constituted' | null
  readonly referenceDate: CalendarDate | null
  readonly daysSince: number | null
  /** Days left before the cadence is breached. Negative when overdue. */
  readonly daysRemaining: number | null
}

const UNMEASURABLE: CadenceState = {
  level: 'unknown',
  intervalDays: null,
  reference: null,
  referenceDate: null,
  daysSince: null,
  daysRemaining: null,
}

/**
 * Whether a meeting record represents a meeting that actually happened.
 *
 * A `scheduled` meeting is a diary entry. Letting it satisfy the cadence would mean a
 * committee could stay green for ever by scheduling meetings it never holds, which is
 * precisely the failure this module is meant to catch.
 */
export const meetingHasHappened = (meeting: Pick<Meeting, 'status'>): boolean =>
  meeting.status !== 'scheduled'

/**
 * The date of the most recent meeting that actually counts, or null.
 *
 * ── Quorum is what resets the clock ──────────────────────────────────────────
 *
 * A meeting held without quorum is not a valid meeting, so it does not discharge the
 * duty to meet and it does not restart the cadence. That is the whole reason quorum
 * is a first-class concept here rather than a badge on a detail page: without it, six
 * inquorate gatherings a year read as full compliance.
 *
 * Meetings dated in the future are ignored. A `held` meeting with tomorrow's date is a
 * data-entry error, and accepting it would let a typo buy a committee a whole extra
 * interval of grace.
 */
export function lastQuorateMeetingDate(
  committee: Pick<
    Committee,
    | 'members'
    | 'quorumMinAttendees'
    | 'quorumMinManagement'
    | 'quorumMinWorkers'
    | 'quorumRequiresChair'
  >,
  meetings: readonly Meeting[],
  today: CalendarDate,
): CalendarDate | null {
  const todayDay = dayNumber(today)
  if (todayDay === null) return null

  let latest: CalendarDate | null = null
  let latestDay = Number.NEGATIVE_INFINITY

  for (const meeting of meetings) {
    if (meeting.deletedAt !== null) continue
    if (!meetingHasHappened(meeting)) continue

    const day = dayNumber(meeting.heldOn)
    if (day === null || day > todayDay || day <= latestDay) continue
    if (!meetingQuorum(committee, meeting).met) continue

    latest = meeting.heldOn
    latestDay = day
  }

  return latest
}

/**
 * Where a committee stands against its required cadence.
 *
 * PURE: dates in, a category out. No clock, no stored flag. `today` is supplied by
 * the caller because "today" depends on the SITE's timezone — a UTC server and an
 * Asia/Kolkata site disagree about the date for five and a half hours out of every
 * twenty-four, which is enough to breach or un-breach a cadence by a day. See
 * Site.timeZone.
 *
 * ── The boundaries, stated exactly ──────────────────────────────────────────
 *
 *   committee does not owe meetings          → 'not_required'
 *   unrecognised frequency, or no readable
 *     reference date                         → 'unknown'
 *   daysRemaining <  0                        → 'overdue'
 *   daysRemaining == 0                        → 'due_soon'
 *   0 < daysRemaining <= MEETING_DUE_SOON_DAYS → 'due_soon'
 *   daysRemaining >  MEETING_DUE_SOON_DAYS     → 'ok'
 *
 * The last permissible day is `due_soon`, not `overdue` — there is still a day in
 * which to hold the meeting, and calling it overdue at 00:01 sends a chair chasing
 * diaries a day early. The day AFTER is overdue, with no gap: every date falls in
 * exactly one bucket.
 */
export function cadenceState(
  committee: Pick<Committee, 'frequency' | 'constitutedOn' | 'status'>,
  lastQuorateOn: CalendarDate | null,
  today: CalendarDate,
  dueSoonWithinDays: number = MEETING_DUE_SOON_DAYS,
): CadenceState {
  if (!owesMeetings(committee.status)) {
    return { ...UNMEASURABLE, level: 'not_required' }
  }
  if (!isMeetingFrequency(committee.frequency)) return UNMEASURABLE

  const intervalDays = FREQUENCY_INTERVAL_DAYS[committee.frequency]

  const reference: 'last_quorate_meeting' | 'constituted' =
    lastQuorateOn !== null && dayNumber(lastQuorateOn) !== null
      ? 'last_quorate_meeting'
      : 'constituted'
  const referenceDate =
    reference === 'last_quorate_meeting' ? lastQuorateOn : committee.constitutedOn

  const daysSince = daysBetween(referenceDate, today)
  // Null rather than 0 for an unreadable date, because 0 reads as "met today" and
  // would silently reset the clock on a committee that has never met.
  if (daysSince === null) return { ...UNMEASURABLE, intervalDays }

  const daysRemaining = intervalDays - daysSince
  const level: MeetingDueLevel =
    daysRemaining < 0 ? 'overdue' : daysRemaining <= dueSoonWithinDays ? 'due_soon' : 'ok'

  return {
    level,
    intervalDays,
    reference,
    referenceDate: referenceDate ?? null,
    daysSince,
    daysRemaining,
  }
}

/** Cadence for a committee and the meetings held under it. */
export function committeeCadence(
  committee: Committee,
  meetings: readonly Meeting[],
  today: CalendarDate,
): CadenceState {
  return cadenceState(committee, lastQuorateMeetingDate(committee, meetings, today), today)
}

// ── The list view model ──────────────────────────────────────────────────────

/**
 * What a register row needs, derived once.
 *
 * Built here rather than in the page so the derivation is unit-tested without a
 * renderer, and so a second surface — an export, an API response — cannot compute it
 * differently. Same reasoning as `summariseRisk`.
 */
export interface CommitteeSummary {
  readonly id: string
  readonly name: string
  readonly type: CommitteeType
  readonly typeLabel: string
  readonly statutory: boolean
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly status: string
  readonly frequency: MeetingFrequency
  readonly rosterSize: number
  readonly seats: Readonly<Record<CommitteeSide, number>>
  readonly composition: readonly FieldError[]
  readonly cadence: CadenceState
  readonly meetingsHeld: number
  readonly quorateMeetings: number
  readonly lastMeetingOn: CalendarDate | null
  readonly lastQuorateMeetingOn: CalendarDate | null
}

export function summariseCommittee(
  committee: Committee,
  meetings: readonly Meeting[],
  today: CalendarDate,
): CommitteeSummary {
  const live = meetings.filter((m) => m.deletedAt === null && meetingHasHappened(m))
  const quorate = live.filter((m) => meetingQuorum(committee, m).met)
  const lastQuorateOn = lastQuorateMeetingDate(committee, meetings, today)

  return {
    id: committee.id,
    name: committee.name,
    type: committee.type,
    typeLabel: committeeTypeLabel(committee.type),
    statutory: isStatutoryCommittee(committee.type),
    siteId: committee.siteId,
    region: committee.region,
    entity: committee.entity,
    status: committee.status,
    frequency: committee.frequency,
    rosterSize: activeMembers(committee.members, today).length,
    seats: seatsBySide(committee.members, today),
    composition: compositionProblems(committee, today),
    cadence: cadenceState(committee, lastQuorateOn, today),
    meetingsHeld: live.length,
    quorateMeetings: quorate.length,
    lastMeetingOn: latestDate(live.map((m) => m.heldOn)),
    lastQuorateMeetingOn: lastQuorateOn,
  }
}

const latestDate = (dates: readonly CalendarDate[]): CalendarDate | null => {
  let best: CalendarDate | null = null
  let bestDay = Number.NEGATIVE_INFINITY
  for (const date of dates) {
    const day = dayNumber(date)
    if (day === null || day <= bestDay) continue
    best = date
    bestDay = day
  }
  return best
}

/**
 * Worst first, statutory committees ahead of voluntary ones at the same level, then
 * by name.
 *
 * The statutory tie-break is the one that matters: two committees both a week
 * overdue are not equally urgent when only one of them is a legal obligation. The
 * name breaks the remaining ties so the order is total — without that the list
 * reorders between renders, which reads as the data changing when it has not.
 */
export function compareCommitteeUrgency(a: CommitteeSummary, b: CommitteeSummary): number {
  return (
    MEETING_DUE_LEVEL_RANK[a.cadence.level] - MEETING_DUE_LEVEL_RANK[b.cadence.level] ||
    Number(b.statutory) - Number(a.statutory) ||
    a.name.localeCompare(b.name)
  )
}

export const sortCommitteesByUrgency = (rows: readonly CommitteeSummary[]): CommitteeSummary[] =>
  [...rows].sort(compareCommitteeUrgency)

export interface CommitteeRegisterStats {
  readonly total: number
  readonly byLevel: Readonly<Record<MeetingDueLevel, number>>
  /** Committees whose composition breaches the rule for their type. */
  readonly compositionBreaches: number
  readonly statutory: number
}

export function summariseCommitteeRegister(
  rows: readonly CommitteeSummary[],
): CommitteeRegisterStats {
  const byLevel: Record<MeetingDueLevel, number> = {
    overdue: 0,
    due_soon: 0,
    unknown: 0,
    ok: 0,
    not_required: 0,
  }
  for (const row of rows) byLevel[row.cadence.level] += 1

  return {
    total: rows.length,
    byLevel,
    compositionBreaches: rows.filter((r) => r.composition.length > 0).length,
    statutory: rows.filter((r) => r.statutory).length,
  }
}

// ── Cross-field validation ───────────────────────────────────────────────────
//
// These sit ON TOP of validateAgainstSchema. Nothing here repeats what the schema
// already states — per-field requiredness, select options, number ranges. Run both:
// the schema validator for the fields, this for the relationships between them and
// for the statutory floors a field definition cannot express.

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

export const COMMITTEE_NAME_MAX = 200

export function validateCommittee(input: Partial<CommitteeInput>): FieldError[] {
  const errors: FieldError[] = []

  if (blank(input.name)) {
    errors.push({ field: 'name', message: 'The committee needs a name.' })
  } else if ((input.name as string).trim().length > COMMITTEE_NAME_MAX) {
    errors.push({
      field: 'name',
      message: `Keep the name to ${COMMITTEE_NAME_MAX} characters or fewer.`,
    })
  }

  if (blank(input.type)) {
    errors.push({ field: 'type', message: 'Choose what kind of committee this is.' })
  } else if (!isCommitteeType(input.type)) {
    errors.push({
      field: 'type',
      message:
        `"${String(input.type)}" is not a kind of committee this version knows, so no composition ` +
        `or quorum rule can be applied to it.`,
    })
  }

  if (blank(input.frequency)) {
    errors.push({ field: 'frequency', message: 'How often must this committee meet?' })
  } else if (!isMeetingFrequency(input.frequency)) {
    errors.push({
      field: 'frequency',
      message: `Meeting frequency must be one of: ${MEETING_FREQUENCIES.join(', ')}.`,
    })
  }

  // region and entity are copied from the site register rather than typed, so a blank
  // one means the link to the site was never made — and a committee with no placement
  // is a committee no scoped role can reach.
  for (const [field, label] of [
    ['siteId', 'Site'],
    ['region', 'Region'],
    ['entity', 'Entity'],
  ] as const) {
    if (blank(input[field])) {
      errors.push({
        field,
        message:
          `${label} is required. It is taken from the site register — without it the committee ` +
          `would be invisible to everyone scoped to that ${field === 'siteId' ? 'site' : field}.`,
      })
    }
  }

  if (input.status !== undefined && !(COMMITTEE_STATUSES as readonly string[]).includes(input.status)) {
    errors.push({
      field: 'status',
      message: `Status must be one of: ${COMMITTEE_STATUSES.join(', ')}.`,
    })
  }

  if (!blank(input.constitutedOn) && dayNumber(input.constitutedOn) === null) {
    errors.push({ field: 'constitutedOn', message: 'Constituted on must be a date, as YYYY-MM-DD.' })
  }

  errors.push(...validateQuorumFields(input))

  if (input.members !== undefined) errors.push(...validateRoster(input.members))

  return errors
}

/**
 * The quorum numbers, and the statutory floors under them.
 *
 * Enforced here rather than merely defaulted at creation. A default is a suggestion:
 * an org that lowered `quorumMinWorkers` to zero on its statutory safety committee
 * would get a register full of green rows for meetings that discharge nothing. The
 * floor is the point of the module, so it is refused at the write path.
 */
export function validateQuorumFields(
  input: Pick<
    Partial<CommitteeInput>,
    'type' | 'quorumMinAttendees' | 'quorumMinManagement' | 'quorumMinWorkers' | 'quorumRequiresChair'
  >,
): FieldError[] {
  const errors: FieldError[] = []

  for (const [field, label] of [
    ['quorumMinAttendees', 'Members needed for a quorum'],
    ['quorumMinManagement', 'Management representatives needed'],
    ['quorumMinWorkers', 'Worker representatives needed'],
  ] as const) {
    const value = input[field]
    if (value === undefined) continue
    if (!isCount(value)) {
      errors.push({ field, message: `${label} must be a whole number, zero or more.` })
    }
  }

  const total = input.quorumMinAttendees
  const management = input.quorumMinManagement
  const workers = input.quorumMinWorkers

  if (isCount(total) && total < 1) {
    errors.push({
      field: 'quorumMinAttendees',
      message:
        'A quorum of zero means a meeting nobody attended would count. At least one member must ' +
        'be required.',
    })
  }

  // Not a contradiction, but a misleading record: the stated total would not be the
  // number that actually governs, and whoever reads it would draw the wrong conclusion
  // about what the committee needs to convene.
  if (isCount(total) && isCount(management) && isCount(workers) && management + workers > total) {
    errors.push({
      field: 'quorumMinAttendees',
      message:
        `The per-side minimums add up to ${management + workers}, which is more than the ${total} ` +
        `members you have set as the quorum. Raise the total to at least ${management + workers} so ` +
        `the number on the record is the number that applies.`,
    })
  }

  if (!isStatutoryCommittee(input.type)) return errors

  const floor = STATUTORY_QUORUM
  if (isCount(total) && total < floor.minAttendees) {
    errors.push({
      field: 'quorumMinAttendees',
      message:
        `A statutory safety committee needs at least ${floor.minAttendees} members present. ` +
        `A lower quorum would let a meeting count that could not carry both sides of the table.`,
    })
  }
  if (isCount(management) && management < floor.minPerSide.management) {
    errors.push({
      field: 'quorumMinManagement',
      message:
        `At least ${floor.minPerSide.management} management representative must attend a statutory ` +
        `safety committee meeting.`,
    })
  }
  if (isCount(workers) && workers < floor.minPerSide.worker) {
    errors.push({
      field: 'quorumMinWorkers',
      message:
        `At least ${floor.minPerSide.worker} worker representative must attend. A meeting with ` +
        `nobody from the workforce present does not discharge the duty to consult, however many ` +
        `managers were in the room.`,
    })
  }
  if (input.quorumRequiresChair === false) {
    errors.push({
      field: 'quorumRequiresChair',
      message:
        'A statutory safety committee is convened by its chairperson, so their attendance cannot ' +
        'be optional.',
    })
  }

  return errors
}

/**
 * Cross-field checks for a meeting.
 *
 * `today` and the parent committee are passed in because both of the interesting
 * rules need them: a meeting cannot be recorded as held in the future, and it cannot
 * predate the committee that held it. Neither is expressible in a field definition.
 *
 * Note what is NOT checked: the contents of `minutes` and `decisions`. By the time a
 * meeting reaches a server they are envelope strings — see schema-partial.ts — so
 * there is nothing here to validate, and pretending otherwise would be theatre.
 */
export function validateMeeting(
  input: Partial<MeetingInput>,
  today: CalendarDate,
  committee?: Pick<Committee, 'constitutedOn' | 'name'>,
): FieldError[] {
  const errors: FieldError[] = []

  if (blank(input.kind)) {
    errors.push({ field: 'kind', message: 'Is this a regular or an extraordinary meeting?' })
  } else if (!(MEETING_KINDS as readonly string[]).includes(input.kind as string)) {
    errors.push({ field: 'kind', message: `Kind must be one of: ${MEETING_KINDS.join(', ')}.` })
  }

  // Refused rather than defaulted. The category is what the compliance calendar counts
  // meetings by, so a record carrying an unrecognised one is not merely mislabelled —
  // it silently fails to discharge whichever statutory review it was actually held for.
  if (blank(input.type)) {
    errors.push({ field: 'type', message: 'Choose the meeting category.' })
  } else if (!isMeetingType(input.type)) {
    errors.push({
      field: 'type',
      message: `Meeting category must be one of: ${MEETING_TYPES.join(', ')}.`,
    })
  }

  const heldDay = dayNumber(input.heldOn)
  if (blank(input.heldOn)) {
    errors.push({ field: 'heldOn', message: 'When was the meeting held?' })
  } else if (heldDay === null) {
    errors.push({ field: 'heldOn', message: 'The meeting date must be a date, as YYYY-MM-DD.' })
  }

  if (
    input.status !== undefined &&
    !(MEETING_STATUSES as readonly string[]).includes(input.status)
  ) {
    errors.push({
      field: 'status',
      message: `Status must be one of: ${MEETING_STATUSES.join(', ')}.`,
    })
  }

  const todayDay = dayNumber(today)
  // A meeting dated in the future is only legitimate while it is still a diary entry.
  // Recorded as held, it buys the committee a whole extra interval of cadence grace off
  // the back of a typo, which is the one direction this must not fail in.
  if (
    heldDay !== null &&
    todayDay !== null &&
    heldDay > todayDay &&
    input.status !== undefined &&
    input.status !== 'scheduled'
  ) {
    errors.push({
      field: 'heldOn',
      message:
        `${input.heldOn} is in the future, so the meeting cannot be recorded as having happened. ` +
        `Leave it scheduled until the day.`,
    })
  }

  if (committee) {
    const constituted = dayNumber(committee.constitutedOn)
    if (heldDay !== null && constituted !== null && heldDay < constituted) {
      errors.push({
        field: 'heldOn',
        message:
          `${input.heldOn} is before ${committee.name || 'the committee'} was constituted ` +
          `(${String(committee.constitutedOn)}).`,
      })
    }
  }

  if (!blank(input.nextMeetingPlannedOn) && dayNumber(input.nextMeetingPlannedOn) === null) {
    errors.push({
      field: 'nextMeetingPlannedOn',
      message: 'The next meeting date must be a date, as YYYY-MM-DD.',
    })
  }

  if (input.attendance !== undefined) errors.push(...validateAttendance(input.attendance))

  return errors
}

/**
 * The attendance register's shape.
 *
 * A duplicate member id is reported rather than tolerated, even though `assessQuorum`
 * de-duplicates: the de-duplication stops a duplicate inflating a quorum, and this
 * stops the register from silently disagreeing with itself about who was there.
 */
export function validateAttendance(entries: readonly AttendanceEntry[]): FieldError[] {
  const errors: FieldError[] = []
  const seen = new Set<string>()

  entries.forEach((entry, index) => {
    const at = `attendance[${index}]`

    if (typeof entry.present !== 'boolean') {
      errors.push({ field: `${at}.present`, message: 'Say whether this person attended.' })
    }
    if (typeof entry.name !== 'string' || entry.name.trim() === '') {
      errors.push({ field: `${at}.name`, message: 'An attendance row needs a name.' })
    }
    // Free text, so only the type is checked — but checked, because these two are
    // printed on the signed roster and a non-string here would render as "[object
    // Object]" on a document somebody signs.
    for (const key of ['role', 'dept'] as const) {
      if (typeof entry[key] !== 'string') {
        errors.push({ field: `${at}.${key}`, message: `${key} must be text.` })
      }
    }
    if (entry.memberId !== null && typeof entry.memberId !== 'string') {
      errors.push({
        field: `${at}.memberId`,
        message: 'A member id must be a string, or null for a guest.',
      })
      return
    }
    if (typeof entry.memberId === 'string') {
      if (seen.has(entry.memberId)) {
        errors.push({
          field: at,
          message: `${entry.name || entry.memberId} is listed twice on the attendance register.`,
        })
      }
      seen.add(entry.memberId)
    }
  })

  return errors
}

/**
 * A blank attendance register for a meeting, one row per serving member.
 *
 * Pre-filled with everybody absent rather than everybody present. Defaulting to
 * present means an unedited register reports full attendance and a quorate meeting
 * that never happened — the form would be filling in the compliance answer on the
 * user's behalf, in the flattering direction.
 */
export function blankAttendance(
  members: readonly CommitteeMember[],
  asOf: CalendarDate,
): AttendanceEntry[] {
  return activeMembers(members, asOf).map((member) => ({
    memberId: member.id,
    name: member.name,
    present: false,
    apology: '',
    // Seeded from the roster so the printed "Role / Affiliation" column is filled in
    // for the people the committee already knows about, and falling back to the seat
    // they hold when nobody recorded a job title. `dept` has nothing on a roster row to
    // take from — it is captured for guests, and left blank for members until the org
    // directory is wired in.
    role:
      (typeof member.designation === 'string' ? member.designation.trim() : '') ||
      COMMITTEE_MEMBER_ROLE_LABELS[member.role] ||
      'Member',
    dept: '',
  }))
}

/** An instant, for callers that need to stamp a roster change. */
export const asInstant = (now: number): Instant => new Date(now).toISOString()

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads as
// intent, and so there is no temptation to reach for a role name — there is
// deliberately no hasRole() in rbac.ts and this module adds no substitute.
//
// ── There is no separate permission for a meeting, and that is deliberate ─────
//
// RESOURCES in rbac.ts has `committee` and nothing narrower. A meeting is part of its
// committee's record — it lives in its subcollection, its authority is decided from
// the committee's placement, and its quorum only means anything against that
// committee's roster. Inventing a `meeting` resource would double the permission
// surface for one concept and would give the two a way to disagree.
//
// ── One thing worth flagging about the roster ─────────────────────────────────
//
// SITE_ADMIN_WRITABLE in rbac.ts includes `committee`, so a Site Admin holds
// `edit:committee` and can therefore change who sits on their own site's statutory
// safety committee. That is arguably too much: the members of a statutory committee
// are the people who hold the site's management to account, and the site's manager
// choosing them is the obvious conflict. The fix, if it is one, belongs in
// ROLE_PERMISSIONS — a role check here would re-create the vocabulary problem
// rbac.ts's header describes. Flagged rather than worked around.

export const canViewCommittee = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:committee', target)

export const canCreateCommittee = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:committee', target)

/**
 * May this principal edit this committee, given where it sits and where it would end up?
 *
 * Both placements, for the same reason as `canUpdateSite`: checking only the incoming
 * placement would let a North Region Admin pull another region's committee into their
 * own scope, and checking only the existing one would let them push one out of anyone
 * else's oversight.
 */
export const canUpdateCommittee = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean => can(principal, 'edit:committee', existing) && can(principal, 'edit:committee', incoming)

/** Appointing and standing members down is an edit to the committee. */
export const canManageMembers = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:committee', target)

/** Recording a meeting is an edit to the committee it was held under. */
export const canRecordMeeting = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:committee', target)

/**
 * Dissolving a committee. Soft delete only — nothing here is ever hard-deleted.
 *
 * `delete:committee` is narrower than edit: a Site Admin holds create and edit but
 * not delete, so removing a statutory committee from the register is a decision for
 * the wider-scoped admins. The minutes of every meeting it ever held are exactly what
 * an inspector asks for, so the record stays.
 */
export const canDissolveCommittee = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:committee', target)

export const canExportCommittee = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'export:committee', target)
