import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  TRANSITION_REFUSAL_MESSAGES,
  applyTransition,
  dayNumber,
  refuseTransition,
  validateAgainstSchema,
  validateSealedRecord,
  visibleFields,
  type CalendarDate,
  type FieldError,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
} from '@weehs/domain'
import { asc, desc, isIn, type Repository } from '@weehs/ports'
import {
  COMMITTEE_COLLECTION,
  COMMITTEE_MODULE_ID,
  DEFAULT_MEETING_TYPE,
  EXTERNAL_ATTENDEE_DEPT,
  EXTERNAL_ATTENDEE_ROLE,
  MEETINGS_SUBCOLLECTION,
  MEETING_MODULE_ID,
  blankAttendance,
  canCreateCommittee,
  canDissolveCommittee,
  canManageMembers,
  canRecordMeeting,
  canUpdateCommittee,
  canViewCommittee,
  committeeTarget,
  defaultQuorumFor,
  quorumRuleOf,
  rosterRemovals,
  summariseCommittee,
  validateCommittee,
  validateMeeting,
  validateRoster,
  type AttendanceEntry,
  type Committee,
  type CommitteeInput,
  type CommitteeMember,
  type CommitteeSummary,
  type CommitteeType,
  type Meeting,
  type MeetingFrequency,
  type MeetingInput,
} from '@weehs/domain'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side committee and meeting reads and writes.
//
// ── This file is the gate; the rules are defence in depth ────────────────────
//
// Every authority decision is made here with can() through the domain's authority
// helpers. rules/52-committees.rules repeats the coarse version so a direct client
// write cannot bypass this layer, but the rules are deliberately not the whole
// policy: a rule cannot resolve the site register, reconstruct a roster as of a
// meeting date, or run the schema validator.
//
// ── Two validators, no duplication ───────────────────────────────────────────
//
// `validateAgainstSchema` (or `validateSealedRecord`, for meetings) checks each field
// against the org's schema. `validateCommittee` / `validateMeeting` check the
// relationships between fields and the statutory floors a field definition cannot
// state. Both are the same functions the forms and the domain tests use; nothing here
// re-implements either.
//
// ── What this layer can and cannot read ──────────────────────────────────────
//
// `minutes` and `decisions` arrive as envelope strings and are stored that way. There
// is no code path here that could read them, and `validateSealedRecord` refuses a
// sensitive field that arrives unsealed — which is what stops a client bug or a
// crafted request putting a grievance in the clear in a system that reports itself as
// encrypted.
//
// Quorum, by contrast, is computed HERE as well as in the browser, because it is
// derived entirely from plaintext: the roster and the attendance counts. That is the
// whole reason those stayed plain.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One page of committees, and one of meetings.
 *
 * A site runs a handful of committees, each holding a few dozen meetings a decade, so
 * these are generous. They are still bounded: an unbounded read against a
 * multi-tenant collection is a cost incident waiting for the first large customer.
 */
const COMMITTEE_PAGE_LIMIT = 500
const MEETING_PAGE_LIMIT = 200

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

const meetingsPathFor = (committeeId: string) =>
  `${COMMITTEE_COLLECTION}/${committeeId}/${MEETINGS_SUBCOLLECTION}`

// ── Failures the caller is expected to handle ────────────────────────────────

export class CommitteeInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid committee: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'CommitteeInvalid'
  }
}

export class MeetingInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid meeting: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'MeetingInvalid'
  }
}

export class CommitteeNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No committee ${id}`)
    this.name = 'CommitteeNotFound'
  }
}

export class MeetingNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No meeting ${id}`)
    this.name = 'MeetingNotFound'
  }
}

export class StageRefused extends Error {
  readonly status = 422
  constructor(message: string) {
    super(message)
    this.name = 'StageRefused'
  }
}

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schemas ──────────────────────────────────────────────────────────────────
//
// Both come from the registry: `...COMMITTEE_SCHEMAS` is spread into DEFAULT_SCHEMAS,
// so `getSchema` returns the org's stored override or the registered default, and the
// `| null` in its signature is for module ids the registry does not know — which these
// two are not.
//
// An earlier version of this file fell back to `?? COMMITTEE_SCHEMA`, its own imported
// copy, from before the module was registered. That fallback is gone: it could no
// longer fire, and if it ever did it would mean an org that RESET its schema silently
// got a second, forkable definition instead of the registry's — the exact drift the
// schema engine exists to prevent. So a missing schema THROWS instead, which is a
// diagnosable failure rather than a quiet fork.

async function requireSchema(principal: Principal, moduleId: string): Promise<ModuleSchema> {
  const schema = await getSchema(principal, moduleId)
  if (!schema) {
    throw new Error(
      `No schema is registered for "${moduleId}". The committee module cannot render or ` +
        `validate a form without one — check that COMMITTEE_SCHEMAS is spread into ` +
        `DEFAULT_SCHEMAS.`,
    )
  }
  return schema
}

export async function getCommitteeSchema(principal: Principal): Promise<ModuleSchema> {
  return requireSchema(principal, COMMITTEE_MODULE_ID)
}

export async function getMeetingSchema(principal: Principal): Promise<ModuleSchema> {
  return requireSchema(principal, MEETING_MODULE_ID)
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * Today at one site.
 *
 * An unrecognised timezone falls back to UTC rather than throwing. A typo in one
 * site's registry entry should cost that site an accurate date boundary, not take the
 * whole register down — which is what an uncaught Intl error inside a cadence
 * calculation would do. Same reasoning as `todayAtSite` in the equipment module.
 */
export function todayAtSite(site: Pick<Site, 'timeZone'>): CalendarDate {
  const clock = createClock()
  try {
    return clock.today(site.timeZone)
  } catch {
    return clock.today('UTC')
  }
}

/**
 * Sites this caller may see committees at.
 *
 * Derived from the site register and then narrowed by the committee permission
 * specifically. The two are different questions: site reads are org-wide by design,
 * so "sites I can see" is wider than "sites whose committees I may read".
 */
export async function committeeSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewCommittee(principal, asTarget(site)))
}

export interface CommitteeListing {
  readonly rows: readonly CommitteeSummary[]
  readonly sites: readonly Site[]
  readonly schema: ModuleSchema
}

/**
 * The register: every committee the caller may reach, summarised.
 *
 * ── The read fan-out, and why it is acceptable here ──────────────────────────
 *
 * Each committee's meetings are read separately, because the cadence cannot be judged
 * without them: "overdue" is measured from the last QUORATE meeting, and quorum needs
 * that meeting's attendance rows. That is one query per committee — an N+1 — and it is
 * a deliberate trade, not an oversight.
 *
 * It is acceptable because the N is small and structurally bounded: a site runs
 * perhaps three committees, so a Region Admin over forty sites reads on the order of a
 * hundred small subcollections, concurrently. The alternatives were both worse: a
 * collection-group query over every meeting in the tenant reads far more rows to
 * answer the same question, and a denormalised `lastQuorateMeetingOn` on the committee
 * is a cached compliance verdict that goes stale the moment an attendance register is
 * corrected — exactly the stored-flag failure this module refuses everywhere else.
 *
 * If a tenant ever appears with hundreds of committees, the right fix is a collection
 * group query with a `heldOn` cursor, not a stored flag.
 */
export async function listCommittees(principal: Principal): Promise<CommitteeListing> {
  const [sites, schema] = await Promise.all([
    committeeSites(principal),
    getCommitteeSchema(principal),
  ])

  if (sites.length === 0) return { rows: [], sites, schema }

  const repo = repoFor(principal)
  const page = await repo.query<Committee>(COMMITTEE_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    orderBy: [asc('name')],
    limit: COMMITTEE_PAGE_LIMIT,
  })

  // The per-row check is not redundant with the query. It is what makes a widened
  // query, a stale denormalised region, or a future index change fail closed.
  const visible = page.rows.filter((c) => canViewCommittee(principal, committeeTarget(c)))
  const todayBySite = new Map(sites.map((site) => [site.siteId, todayAtSite(site)]))
  const fallbackToday = createClock().today('UTC')

  const rows = await Promise.all(
    visible.map(async (committee) => {
      const meetings = await readMeetings(repo, committee.id)
      // Each committee is judged against its OWN site's date. One date for the whole
      // listing would misjudge the boundary for every site outside the server's zone.
      const today = todayBySite.get(committee.siteId) ?? fallbackToday
      return summariseCommittee(committee, meetings, today)
    }),
  )

  return { rows, sites, schema }
}

async function readMeetings(
  repo: Repository,
  committeeId: string,
): Promise<readonly Meeting[]> {
  const page = await repo.query<Meeting>(meetingsPathFor(committeeId), {
    orderBy: [desc('heldOn')],
    limit: MEETING_PAGE_LIMIT,
  })
  return page.rows
}

/**
 * One committee.
 *
 * A caller with no authority over it gets NotFound rather than Forbidden. Confirming
 * that a committee exists to someone who may not read it leaks the shape of another
 * site's governance, and the distinction is useless to them anyway.
 */
export async function getCommittee(principal: Principal, id: string): Promise<Committee> {
  const committee = await repoFor(principal).get<Committee>(COMMITTEE_COLLECTION, id)
  if (!committee || committee.deletedAt !== null) throw new CommitteeNotFound(id)
  if (!canViewCommittee(principal, committeeTarget(committee))) throw new CommitteeNotFound(id)
  return committee
}

export interface CommitteeDetail {
  readonly committee: Committee
  readonly meetings: readonly Meeting[]
  readonly summary: CommitteeSummary
  readonly committeeSchema: ModuleSchema
  readonly meetingSchema: ModuleSchema
  readonly today: CalendarDate
  /** Fields the browser must seal before submitting a meeting. */
  readonly mustSeal: readonly string[]
  /** A blank attendance register for a meeting held today. */
  readonly attendanceTemplate: readonly AttendanceEntry[]
}

/**
 * Everything the detail page and the meeting form need, in one round of reads.
 *
 * `mustSeal` is derived from the schema HERE and handed to the client rather than left
 * for the client to work out. If the two ever walked the schema differently the
 * mismatch would show up as a set of minutes stored in the clear — the failure nobody
 * notices. Same reasoning as `injuryContext`.
 */
export async function committeeDetail(
  principal: Principal,
  id: string,
): Promise<CommitteeDetail> {
  const committee = await getCommittee(principal, id)
  const [committeeSchema, meetingSchema, sites] = await Promise.all([
    getCommitteeSchema(principal),
    getMeetingSchema(principal),
    committeeSites(principal),
  ])

  const site = sites.find((s) => s.siteId === committee.siteId)
  const today = site ? todayAtSite(site) : createClock().today('UTC')

  const meetings = await readMeetings(repoFor(principal), id)

  return {
    committee,
    meetings,
    summary: summariseCommittee(committee, meetings, today),
    committeeSchema,
    meetingSchema,
    today,
    mustSeal: meetingSchema.fields
      .filter((f) => f.sensitivity !== 'plain')
      .map((f) => f.key),
    attendanceTemplate: blankAttendance(committee.members, today),
  }
}

// ── Turning submitted values into a committee record ─────────────────────────

type Values = Readonly<Record<string, unknown>>

/** A submitted scalar as text, with blank meaning "not answered". */
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * A submitted scalar as a whole number, or null.
 *
 * `Number('')` is 0 and a quorum of zero would mean a meeting nobody attended counts,
 * so an empty field must arrive as "not answered" and be reported as missing rather
 * than silently stored as the most dangerous possible value.
 */
const count = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Assemble the stored committee from submitted values plus the site's placement.
 *
 * Fields not supplied become null or a default rather than being left out: the
 * document then always has every field, which is what lets a query filter on one and a
 * rule read one without a "does it exist" dance — and `undefined` would be rejected by
 * the Firestore SDK anyway.
 *
 * `members`, `status` and the stage history are NOT taken from the form. The roster
 * moves only through `setCommitteeMembers` and the status only through
 * `setCommitteeStatus`, which is what keeps the roster append-only and a stage change
 * an attributable event rather than something a form can set in passing.
 */
function buildCommitteeInput(
  schema: ModuleSchema,
  values: Values,
  site: Pick<Site, 'siteId' | 'region' | 'entity'>,
  now: string,
  existing?: Committee,
): CommitteeInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const applicable = new Set(visibleFields(schema, merged).map((f) => f.key))

  const pick = (key: string): unknown => {
    if (key in values) return values[key]
    if (!applicable.has(key)) return null
    return existing?.[key as keyof Committee] ?? null
  }

  const type = (text(pick('type')) ?? '') as CommitteeType
  const quorumDefault = defaultQuorumFor(type)

  return {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    // Stamped from the schema in force, because the values have just been validated
    // against it. Leaving an older version on a record whose contents were checked
    // against a newer schema is the version that lies about history.
    schemaVersion: schema.version,

    name: text(pick('name')) ?? '',
    type,
    scope: text(pick('scope')) ?? '',
    frequency: (text(pick('frequency')) ?? '') as MeetingFrequency,
    constitutedOn: text(pick('constitutedOn')),

    // Falling back to the type's default rather than to zero. A blank quorum field
    // must never become "nobody has to attend", and the type's own default is the only
    // number that is defensible without asking.
    quorumMinAttendees: count(pick('quorumMinAttendees')) ?? quorumDefault.minAttendees,
    quorumMinManagement:
      count(pick('quorumMinManagement')) ?? quorumDefault.minPerSide.management,
    quorumMinWorkers: count(pick('quorumMinWorkers')) ?? quorumDefault.minPerSide.worker,
    quorumRequiresChair: pick('quorumRequiresChair') === true,

    members: existing?.members ?? [],
    status: existing?.status ?? 'draft',
    stageEnteredAt: existing?.stageEnteredAt ?? now,
    stageHistory: existing?.stageHistory ?? [],
  }
}

/**
 * Run both validators over one submission.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be required —
 * the interaction `validateAgainstSchema` documents. An unknown key is passed through
 * deliberately: the validator reports it, which is how a stale form after a schema
 * change gets a diagnosable message instead of quietly losing what someone typed.
 */
function validateCommitteeSubmission(
  schema: ModuleSchema,
  values: Values,
  input: CommitteeInput,
): FieldError[] {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!known.has(key) || shown.has(key)) forSchema[key] = value
  }

  const schemaErrors = validateAgainstSchema(schema, forSchema)
  const rejected = new Set(schemaErrors.map((e) => e.field))
  // Cross-field rules only for fields the schema validator did not already reject, so
  // one mistake never produces two messages pointing at the same input.
  const cross = validateCommittee(input).filter((e) => !rejected.has(e.field))
  return [...schemaErrors, ...cross]
}

/** The site a committee is being placed at, or a field error explaining why not. */
function resolveSite(
  sites: readonly Site[],
  siteId: unknown,
): { site: Site } | { error: FieldError } {
  if (typeof siteId !== 'string' || siteId.trim() === '') {
    return { error: { field: 'siteId', message: 'Site is required' } }
  }
  const site = sites.find((s) => s.siteId === siteId.trim())
  if (!site) {
    return {
      error: {
        field: 'siteId',
        message:
          `"${siteId}" is not a site you can reach. A committee takes its region and entity from ` +
          `the site register, so it can only be constituted at a site you administer.`,
      },
    }
  }
  return { site }
}

// ── Committee writes ─────────────────────────────────────────────────────────

/**
 * Constitute a committee.
 *
 * It starts at `draft` with an empty roster, and `cadenceState` reports `not_required`
 * for that stage. That is deliberate: a committee is assembled a member at a time, and
 * a brand-new record appearing on the overdue list before anybody has been appointed to
 * it would be a red row nobody could clear. Moving it to `active` is the act that takes
 * on the obligation.
 */
export async function createCommittee(
  principal: Principal,
  values: Values,
): Promise<{ id: string }> {
  const [sites, schema] = await Promise.all([
    committeeSites(principal),
    getCommitteeSchema(principal),
  ])

  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new CommitteeInvalid([resolved.error])

  const now = new Date(createClock().now()).toISOString()
  const input = buildCommitteeInput(schema, values, resolved.site, now)

  const errors = validateCommitteeSubmission(schema, values, input)
  if (errors.length > 0) throw new CommitteeInvalid(errors)

  if (!canCreateCommittee(principal, committeeTarget(input))) {
    throw new ForbiddenError('create:committee')
  }

  return repoFor(principal).create<CommitteeInput>(COMMITTEE_COLLECTION, input)
}

/**
 * Edit a committee.
 *
 * Validated as the MERGED record, not as the patch: a patch that only changes the
 * cadence never gets its quorum floors checked, and a patch that clears a field looks
 * fine in isolation — both leave an invalid record in the store.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE, for the
 * same reason as `canUpdateSite`: checking only the incoming placement lets a scoped
 * admin pull another region's committee into their own reach, and checking only the
 * existing one lets them push one out of anyone else's oversight.
 */
export async function updateCommittee(
  principal: Principal,
  id: string,
  values: Values,
): Promise<void> {
  const current = await getCommittee(principal, id)

  const [sites, schema] = await Promise.all([
    committeeSites(principal),
    getCommitteeSchema(principal),
  ])

  const resolved = resolveSite(sites, values['siteId'] ?? current.siteId)
  if ('error' in resolved) throw new CommitteeInvalid([resolved.error])

  const now = new Date(createClock().now()).toISOString()
  const merged = buildCommitteeInput(schema, values, resolved.site, now, current)

  const errors = validateCommitteeSubmission(schema, values, merged)
  if (errors.length > 0) throw new CommitteeInvalid(errors)

  const existingTarget = committeeTarget(current)
  const incomingTarget = committeeTarget(merged)

  if (!canUpdateCommittee(principal, existingTarget, incomingTarget)) {
    const moving =
      existingTarget.region !== incomingTarget.region ||
      existingTarget.entity !== incomingTarget.entity
    throw new ForbiddenError(
      moving
        ? `edit:committee (moving a committee between ${existingTarget.region}/${existingTarget.entity} ` +
            `and ${incomingTarget.region}/${incomingTarget.entity} requires authority over both)`
        : 'edit:committee',
    )
  }

  const {
    members: _members,
    status: _status,
    stageEnteredAt: _enteredAt,
    stageHistory: _history,
    ...patch
  } = merged

  await repoFor(principal).update<Committee>(
    COMMITTEE_COLLECTION,
    id,
    patch as Partial<Committee>,
  )
}

/**
 * Appoint members and stand them down.
 *
 * ── The roster is append-only, and that is enforced here ─────────────────────
 *
 * `rosterRemovals` refuses a submission that drops an existing row. Quorum for a past
 * meeting is judged against the roster as it stood on the day, reconstructed from
 * `appointedOn` and `steppedDownOn` — so a delete does not just lose a name, it makes
 * every historical meeting that person attended unjudgeable. Standing someone down is
 * the supported way to remove them, and it keeps the record intact.
 */
export async function setCommitteeMembers(
  principal: Principal,
  id: string,
  members: readonly CommitteeMember[],
): Promise<void> {
  const current = await getCommittee(principal, id)

  if (!canManageMembers(principal, committeeTarget(current))) {
    throw new ForbiddenError('edit:committee')
  }

  const errors = [...validateRoster(members), ...rosterRemovals(current.members, members)]
  if (errors.length > 0) throw new CommitteeInvalid(errors)

  await repoFor(principal).update<Committee>(COMMITTEE_COLLECTION, id, {
    members,
  } as Partial<Committee>)
}

/**
 * Move a committee along its lifecycle.
 *
 * ── Why this is not the shared `advanceStage` ────────────────────────────────
 *
 * `apps/web/src/server/workflow.ts` is the one implementation for every module and
 * would be the right thing to call. It resolves the collection through
 * `MODULE_BY_KEY[moduleKey].collection`, and the registry entry for `committee` still
 * names the reference implementation's `consultations` collection — modules.ts is
 * owned by the integration step. Calling it today would read and write the wrong
 * collection, silently.
 *
 * So this delegates to the same DOMAIN functions the shared machine uses —
 * `refuseTransition` and `applyTransition` — rather than re-deciding what a legal
 * transition is. Once the registry entry names `committees`, this function should
 * become a call to `advanceStage(principal, 'committee', …)` and be deleted.
 */
export async function setCommitteeStatus(
  principal: Principal,
  id: string,
  to: string,
  reason: string | null,
): Promise<{ status: string }> {
  const current = await getCommittee(principal, id)
  const target = committeeTarget(current)

  if (!canUpdateCommittee(principal, target, target)) throw new ForbiddenError('edit:committee')

  // Dissolving is where the record leaves service, and `delete:committee` is narrower
  // than edit for exactly that reason: a Site Admin runs their committee but does not
  // get to decide it no longer exists.
  if (to === 'dissolved' && !canDissolveCommittee(principal, target)) {
    throw new ForbiddenError('delete:committee')
  }

  const schema = await getCommitteeSchema(principal)
  const refusal = refuseTransition(schema, current.status, to, reason)
  if (refusal) throw new StageRefused(TRANSITION_REFUSAL_MESSAGES[refusal])

  const now = new Date(createClock().now()).toISOString()
  const patch = applyTransition(current, schema, to, principal.uid, now, reason)

  await repoFor(principal).update<Committee>(
    COMMITTEE_COLLECTION,
    id,
    patch as Partial<Committee>,
  )
  return { status: patch.status }
}

/**
 * Remove a committee from the register. SOFT delete, always.
 *
 * The minutes of every meeting it ever held are exactly what an inspector asks for, so
 * the record and its subcollection stay and `deletedAt` is stamped. Note this is a
 * different act from moving it to `dissolved`: dissolving records that the committee
 * came to an end, which is history; withdrawing hides a record that should not have
 * been created at all.
 */
export async function withdrawCommittee(principal: Principal, id: string): Promise<void> {
  const current = await getCommittee(principal, id)
  if (!canDissolveCommittee(principal, committeeTarget(current))) {
    throw new ForbiddenError('delete:committee')
  }
  await repoFor(principal).softDelete(COMMITTEE_COLLECTION, id)
}

// ── Meetings ─────────────────────────────────────────────────────────────────

/**
 * Keys the server owns on a meeting, or that are not schema fields at all.
 *
 * Held as one set because it is used twice — to keep the schema validator from
 * reporting `attendance` as an unknown field, and to strip a client's attempt to set
 * its own stage or placement. Two lists would drift, and the drift would show up as a
 * form that can close its own meeting.
 */
const SERVER_OWNED_MEETING_KEYS: ReadonlySet<string> = new Set([
  'id',
  'orgId',
  'committeeId',
  'siteId',
  'region',
  'entity',
  'schemaVersion',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
  'deletedAt',
  'attendance',
  'quorumRule',
  'status',
  'stageEnteredAt',
  'stageHistory',
])

const attendanceFrom = (value: unknown): AttendanceEntry[] => {
  if (!Array.isArray(value)) return []
  return value.map((row) => {
    const entry = (row ?? {}) as Record<string, unknown>
    const memberId = entry['memberId']
    const isGuest = !(typeof memberId === 'string' && memberId !== '')
    return {
      memberId: isGuest ? null : (memberId as string),
      name: typeof entry['name'] === 'string' ? entry['name'].trim() : '',
      present: entry['present'] === true,
      apology: typeof entry['apology'] === 'string' ? entry['apology'].trim() : '',
      // A guest's role defaults to the reference's external-contractor wording rather
      // than to blank. A row with no memberId IS somebody from outside the committee,
      // and a nameless-affiliation line on a signed attendance roster is exactly the
      // gap this field was added to close.
      role:
        typeof entry['role'] === 'string' && entry['role'].trim() !== ''
          ? entry['role'].trim()
          : isGuest
            ? EXTERNAL_ATTENDEE_ROLE
            : '',
      dept:
        typeof entry['dept'] === 'string' && entry['dept'].trim() !== ''
          ? entry['dept'].trim()
          : isGuest
            ? EXTERNAL_ATTENDEE_DEPT
            : '',
    }
  })
}

/**
 * Validate a meeting whose sensitive fields are already sealed.
 *
 * `validateSealedRecord` rather than `validateAgainstSchema`: by the time a meeting
 * reaches here `minutes` and `decisions` are envelope strings, so the full validator
 * would reject them as the wrong type — and skipping validation entirely would leave
 * the only check on the record one the caller controls.
 */
function validateMeetingSubmission(
  schema: ModuleSchema,
  values: Values,
  input: Partial<MeetingInput>,
  today: CalendarDate,
  committee: Committee,
): FieldError[] {
  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!SERVER_OWNED_MEETING_KEYS.has(key)) forSchema[key] = value
  }

  const schemaErrors = validateSealedRecord(schema, forSchema)
  const rejected = new Set(schemaErrors.map((e) => e.field))
  const cross = validateMeeting(input, today, committee).filter((e) => !rejected.has(e.field))
  return [...schemaErrors, ...cross]
}

function buildMeetingInput(
  schema: ModuleSchema,
  values: Values,
  committee: Committee,
  status: string,
  now: string,
  existing?: Meeting,
): MeetingInput {
  const pick = (key: string): unknown =>
    key in values ? values[key] : (existing?.[key as keyof Meeting] ?? null)

  return {
    committeeId: committee.id,
    // Taken from the parent, never from the payload. A meeting held by a committee at
    // one site cannot be labelled as belonging to another — that is what would let a
    // record be moved out of somebody's oversight.
    siteId: committee.siteId,
    region: committee.region,
    entity: committee.entity,
    schemaVersion: schema.version,

    kind: (text(pick('kind')) ?? 'regular') as Meeting['kind'],
    // Defaulted rather than blanked, matching the reference's form, which opens on
    // 'HSE Committee Meeting'. A blank would be refused by validateMeeting and by the
    // rules alike — the category is required — but a default that is also the most
    // common answer is the one that does not make every save an error first.
    type: (text(pick('type')) ?? DEFAULT_MEETING_TYPE) as Meeting['type'],
    heldOn: text(pick('heldOn')) ?? '',
    startTime: text(pick('startTime')) ?? '',
    venue: text(pick('venue')) ?? '',
    subject: text(pick('subject')) ?? '',
    preRequisites: text(pick('preRequisites')) ?? '',
    // Envelope strings. Passed through untouched — trimming ciphertext would corrupt it.
    minutes: typeof pick('minutes') === 'string' ? (pick('minutes') as string) : '',
    decisions: typeof pick('decisions') === 'string' ? (pick('decisions') as string) : '',
    attendance:
      'attendance' in values ? attendanceFrom(values['attendance']) : (existing?.attendance ?? []),
    quorumRule: existing?.quorumRule ?? quorumRuleOf(committee),
    nextMeetingPlannedOn: text(pick('nextMeetingPlannedOn')),

    status,
    stageEnteredAt: existing?.stageEnteredAt ?? now,
    stageHistory: existing?.stageHistory ?? [],
  }
}

/**
 * Meetings for a committee, sealed fields intact.
 *
 * Returns ciphertext for the minutes and the decisions. Whether the caller can make
 * sense of them is decided in their browser by whether their keys are unlocked, not
 * here — the server holds none.
 */
export async function listMeetings(
  principal: Principal,
  committeeId: string,
): Promise<readonly Meeting[]> {
  await getCommittee(principal, committeeId)
  return readMeetings(repoFor(principal), committeeId)
}

/**
 * Record a meeting.
 *
 * ── The stage a new meeting starts at is decided from its date ───────────────
 *
 * Not `initialStage`, which would put every meeting at `scheduled`. A meeting is
 * usually entered AFTER it happened, from the minutes, and forcing it through
 * `scheduled` would fabricate a diary entry that never existed and leave the record
 * not counting towards the cadence until somebody advanced it by hand. So a meeting
 * dated today or in the past is created at `held`, and one dated in the future at
 * `scheduled` — which is also what `validateMeeting` insists on.
 *
 * The committee's quorum rule is snapshotted onto the record here, so a later change
 * to that rule cannot retroactively invalidate this meeting.
 */
export async function createMeeting(
  principal: Principal,
  committeeId: string,
  values: Values,
): Promise<{ id: string }> {
  const detail = await committeeDetail(principal, committeeId)
  const { committee, meetingSchema, today } = detail

  if (!canRecordMeeting(principal, committeeTarget(committee))) {
    throw new ForbiddenError('edit:committee')
  }

  // Compared as day numbers through base.ts rather than as strings. Lexicographic
  // comparison of `YYYY-MM-DD` happens to work, but it also silently "works" for
  // `2026-02-30` and for a blank — and a blank sorting before today would create a
  // record marked as held that nothing can date.
  const heldDay = dayNumber(text(values['heldOn']))
  const todayDay = dayNumber(today)
  const status =
    heldDay !== null && todayDay !== null && heldDay > todayDay ? 'scheduled' : 'held'

  const now = new Date(createClock().now()).toISOString()
  const input = buildMeetingInput(meetingSchema, values, committee, status, now)

  const errors = validateMeetingSubmission(meetingSchema, values, input, today, committee)
  if (errors.length > 0) throw new MeetingInvalid(errors)

  return repoFor(principal).create<MeetingInput>(meetingsPathFor(committeeId), input)
}

/**
 * Edit a meeting.
 *
 * The merged record is validated, for the same reason as everywhere else. What the
 * merge cannot do is re-check the CONTENTS of the sealed fields: merging sealed with
 * sealed yields sealed, and the browser is the only party that can validate the whole
 * record in full. That is the honest limit of server-side validation under end-to-end
 * encryption, and it is stated here rather than papered over — see the same note in
 * `updateInjury`.
 */
export async function updateMeeting(
  principal: Principal,
  committeeId: string,
  meetingId: string,
  values: Values,
): Promise<void> {
  const detail = await committeeDetail(principal, committeeId)
  const { committee, meetingSchema, today } = detail

  if (!canRecordMeeting(principal, committeeTarget(committee))) {
    throw new ForbiddenError('edit:committee')
  }

  const repo = repoFor(principal)
  const path = meetingsPathFor(committeeId)
  const current = await repo.get<Meeting>(path, meetingId)
  if (!current || current.deletedAt !== null) throw new MeetingNotFound(meetingId)

  const now = new Date(createClock().now()).toISOString()
  const merged = buildMeetingInput(
    meetingSchema,
    values,
    committee,
    current.status,
    now,
    current,
  )

  const errors = validateMeetingSubmission(meetingSchema, values, merged, today, committee)
  if (errors.length > 0) throw new MeetingInvalid(errors)

  const {
    committeeId: _c,
    siteId: _s,
    region: _r,
    entity: _e,
    quorumRule: _q,
    status: _st,
    stageEnteredAt: _en,
    stageHistory: _h,
    ...patch
  } = merged

  await repo.update<Meeting>(path, meetingId, patch as Partial<Meeting>)
}

/**
 * Move a meeting along its stages: held → minutes circulated → closed.
 *
 * Separate from `updateMeeting` because a stage change is an attributable event with
 * its own history, not a field edit. `refuseTransition` enforces one step forward at a
 * time, so a meeting cannot be recorded as closed without its minutes having been
 * circulated — "we closed it" and "we circulated the minutes and then closed it" are
 * different claims and only one of them is defensible.
 */
export async function setMeetingStatus(
  principal: Principal,
  committeeId: string,
  meetingId: string,
  to: string,
  reason: string | null,
): Promise<{ status: string }> {
  const committee = await getCommittee(principal, committeeId)
  if (!canRecordMeeting(principal, committeeTarget(committee))) {
    throw new ForbiddenError('edit:committee')
  }

  const repo = repoFor(principal)
  const path = meetingsPathFor(committeeId)
  const current = await repo.get<Meeting>(path, meetingId)
  if (!current || current.deletedAt !== null) throw new MeetingNotFound(meetingId)

  const schema = await getMeetingSchema(principal)
  const refusal = refuseTransition(schema, current.status, to, reason)
  if (refusal) throw new StageRefused(TRANSITION_REFUSAL_MESSAGES[refusal])

  const now = new Date(createClock().now()).toISOString()
  const patch = applyTransition(current, schema, to, principal.uid, now, reason)

  await repo.update<Meeting>(path, meetingId, patch as Partial<Meeting>)
  return { status: patch.status }
}

/**
 * Withdraw a meeting. SOFT delete, always.
 *
 * Held to `delete:committee` rather than edit. A set of minutes is the record of a
 * consultation, and the person under most pressure to make an inconvenient meeting
 * disappear is the person it was inconvenient for.
 */
export async function withdrawMeeting(
  principal: Principal,
  committeeId: string,
  meetingId: string,
): Promise<void> {
  const committee = await getCommittee(principal, committeeId)
  if (!canDissolveCommittee(principal, committeeTarget(committee))) {
    throw new ForbiddenError('delete:committee')
  }

  const repo = repoFor(principal)
  const path = meetingsPathFor(committeeId)
  const current = await repo.get<Meeting>(path, meetingId)
  if (!current || current.deletedAt !== null) throw new MeetingNotFound(meetingId)

  await repo.softDelete(path, meetingId)
}
