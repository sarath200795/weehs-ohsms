import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  fieldsRequiringSeal,
  validateSealedRecord,
  visibleFields,
  type CalendarDate,
  type FieldError,
  type Member,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
} from '@weehs/domain'
import { asc, desc, isIn, type Repository } from '@weehs/ports'
import {
  ASSIGNMENT_COLLECTION,
  ASSIGNMENT_MODULE_ID,
  ASSIGNMENT_SCHEMA,
  COURSE_COLLECTION,
  COURSE_MODULE_ID,
  COURSE_SCHEMA,
  DEFAULT_ASSIGNMENT_GROUP_MODE,
  DEFAULT_DELIVERY_MODE,
  DEFAULT_SESSION_MODE,
  RECORD_STATUS_RANK,
  REQUEST_COLLECTION,
  REQUEST_MODULE_ID,
  REQUEST_SCHEMA,
  SESSION_COLLECTION,
  SESSION_MODULE_ID,
  SESSION_SCHEMA,
  TRAINING_RECORD_COLLECTION,
  TRAINING_RECORD_MODULE_ID,
  TRAINING_RECORD_SCHEMA,
  buildStatusReport,
  canAssignTraining,
  canCancelAssignment,
  canCreateTrainingCourse,
  canCreateTrainingRecord,
  canCreateTrainingSession,
  canDecideTrainingRequest,
  canDeleteTrainingCourse,
  canDeleteTrainingRecord,
  canDeleteTrainingSession,
  canRequestTrainingPlace,
  canUpdateTrainingCourse,
  canUpdateTrainingSession,
  canViewTraining,
  canViewTrainingCatalogue,
  categoryOrFallback,
  computeExpiry,
  groupLabelFor,
  isAssignmentStatus,
  isClassroom,
  isRequestStatus,
  recordStatus,
  summarize,
  trainingRecordCrossFieldErrors,
  trainingTarget,
  validateTrainingCourse,
  validateTrainingSession,
  withCatalogueOptions,
  type AssignmentGroupMode,
  type AssignmentStatus,
  type CourseContentItem,
  type MatrixCellStatus,
  type ReportRow,
  type RequestStatus,
  type TrainingAssignment,
  type TrainingCourse,
  type TrainingCourseInput,
  type TrainingSession,
  type TrainingSessionInput,
  type TrainingSummary,
} from '@weehs/domain'
import { getServerFirebase } from './firebase'
import { listMembers } from './members'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side reads and writes for Training & Certifications.
//
// ── This file is the gate; the rules are defence in depth ────────────────────
//
// Every authority decision is made here, with the domain's authority helpers over
// can(). rules/55-training.rules repeats the coarse version so a direct client write
// cannot bypass this layer, but the rules are deliberately not the whole policy: a
// rule cannot resolve the site register, cannot derive an expiry date, and cannot
// validate a merged record.
//
// ── What this layer can and cannot read ──────────────────────────────────────
//
// A certification record's `employeeName` and `notes` arrive sealed from the browser
// and stay sealed. There is no code path here that could open them.
//
// Everything compliance is computed from — `courseId`, `completedOn`, `expiresOn`,
// `validityMonths`, `siteId` — is plaintext, and that is what makes `trainingOverview`
// possible at all: a whole organization's expiry position, computed and counted
// server-side, without the server ever learning a name.
//
// ── The caveat that comes with binding a record to a member ──────────────────
//
// A record now carries `employeeUid`, a foreign key to the `members` collection —
// which holds `displayName` in the CLEAR. So sealing `employeeName` on the record no
// longer hides who the record is about from anyone who can read both collections;
// what it still does is keep the training register itself unreadable in isolation,
// and keep the name out of every query, index and export this file produces. That is
// a weaker guarantee than the free-text person model gave, and it is a direct
// consequence of replicating the reference's employee-bound model. It is stated
// rather than left for somebody to discover.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Page limits. Bounded, like every query in this system.
 *
 * The record and assignment caps are the reference's own live caps
 * (RECORDS_LIVE_CAP 2500, ASSIGNMENTS_LIVE_CAP 5000), kept because they were chosen
 * for the same reason: an unbounded read against a multi-tenant collection is a cost
 * incident waiting for the first large customer. The CSV report deliberately reads
 * past them — see `statusReport`.
 */
const COURSE_LIMIT = 500
const SESSION_LIMIT = 1000
const RECORD_LIMIT = 2500
const ASSIGNMENT_LIMIT = 5000
const REQUEST_LIMIT = 5000
const REPORT_LIMIT = 20000

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

// ── Failures the caller is expected to handle ────────────────────────────────

export class TrainingInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid training record: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'TrainingInvalid'
  }
}

export class TrainingNotFound extends Error {
  readonly status = 404
  constructor(what: string) {
    super(`No training ${what}`)
    this.name = 'TrainingNotFound'
  }
}

/**
 * Refusal message for a catalogue write.
 *
 * Spelled out because the commonest case is a Region or Site Admin, and "you do not
 * have permission" reads as a bug to somebody who can plainly see the catalogue and
 * record training against every course in it.
 */
const CATALOGUE_REFUSAL =
  'The course catalogue is authored organization-wide. A course’s validity period is the ' +
  'definition of compliance for every site at once — lengthening it turns lapsed certificates ' +
  'into valid ones everywhere — so it is set by an Admin. Every other role has full read access ' +
  'and can record sessions and certifications against any course in it.'

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schemas ──────────────────────────────────────────────────────────────────

/**
 * The shipped schemas, supplied here because DEFAULT_SCHEMAS in schema-defaults.ts —
 * a file this module does not own — does not list the five training ids. The moment
 * they are added there, `getSchema` starts answering and this map becomes dead code.
 */
const SHIPPED: Readonly<Record<string, ModuleSchema>> = {
  [COURSE_MODULE_ID]: COURSE_SCHEMA,
  [SESSION_MODULE_ID]: SESSION_SCHEMA,
  [TRAINING_RECORD_MODULE_ID]: TRAINING_RECORD_SCHEMA,
  [ASSIGNMENT_MODULE_ID]: ASSIGNMENT_SCHEMA,
  [REQUEST_MODULE_ID]: REQUEST_SCHEMA,
}

async function schemaFor(principal: Principal, moduleId: string): Promise<ModuleSchema> {
  const stored = await getSchema(principal, moduleId)
  const schema = stored ?? SHIPPED[moduleId]
  if (!schema) throw new TrainingNotFound(`schema "${moduleId}"`)
  return schema
}

export const courseSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, COURSE_MODULE_ID)

export const sessionSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, SESSION_MODULE_ID)

export const assignmentSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, ASSIGNMENT_MODULE_ID)

// ── Sites, dates and the roster ──────────────────────────────────────────────

/**
 * Today at one site.
 *
 * An unrecognised timezone falls back to UTC rather than throwing. A typo in one
 * site's registry entry should cost that site an accurate date boundary, not take
 * the whole training register down.
 */
export function todayAtSite(site: Pick<Site, 'timeZone'>): CalendarDate {
  const clock = createClock()
  try {
    return clock.today(site.timeZone)
  } catch {
    return clock.today('UTC')
  }
}

/** Sites this caller may see training at. */
export async function trainingSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewTraining(principal, asTarget(site)))
}

const todayBySite = (sites: readonly Site[]): Record<string, CalendarDate> =>
  Object.fromEntries(sites.map((site) => [site.siteId, todayAtSite(site)]))

const orgToday = (): CalendarDate => createClock().today('UTC')

export interface Employee {
  readonly uid: string
  readonly name: string
  readonly email: string
  /**
   * Where this person is, for targeting a campaign at a site, an entity or a region.
   *
   * Derived from their ROLE ASSIGNMENTS rather than from a field on the member,
   * because there is no such field: `Member` in packages/domain/src/membership.ts
   * carries email, display name, status and assignments and nothing about placement.
   * The first scoped grant is taken as the person's place, which is right for the
   * common case of one grant and is a guess for somebody holding several — so a
   * campaign aimed at a region can miss a multi-site employee whose first grant is
   * elsewhere. Reported rather than hidden; the fix is a real home-site on the
   * member, which is not this module's field to add.
   */
  readonly siteId: string
  readonly region: string
  readonly entity: string
}

/**
 * The people a training record, an assignment or a request may name.
 *
 * ACTIVE members only, which is the reference's `status === 'approved'` filter under
 * this platform's vocabulary: assigning a mandatory course to somebody who has been
 * suspended produces a gap nobody can close.
 */
export async function trainingRoster(principal: Principal): Promise<Employee[]> {
  const [members, sites] = await Promise.all([listMembers(principal), listAccessibleSites(principal)])
  const byId = new Map(sites.map((s) => [s.siteId, s]))

  return members
    .filter((m: Member) => m.status === 'active' && m.deletedAt === null)
    .map((m: Member) => {
      const scoped = m.assignments.find((a) => a.scopeId !== null && byId.has(a.scopeId))
      const site = scoped?.scopeId === undefined ? undefined : byId.get(scoped.scopeId ?? '')
      return {
        uid: m.uid,
        name: m.displayName || m.email,
        email: m.email,
        siteId: site?.siteId ?? '',
        region: site?.region ?? '',
        entity: site?.entity ?? '',
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

// ── Courses ──────────────────────────────────────────────────────────────────

export interface CourseCatalogue {
  readonly courses: readonly TrainingCourse[]
  readonly schema: ModuleSchema
  readonly canAuthor: boolean
}

/**
 * The catalogue.
 *
 * Read is gated on holding `view:training` anywhere rather than at an ORG_WIDE
 * target — a catalogue is the one thing in this platform where that is the right
 * question. Refused outright rather than returned empty: "no courses defined" and
 * "you may not see the courses" call for completely different actions.
 */
export async function listCourses(principal: Principal): Promise<CourseCatalogue> {
  if (!canViewTrainingCatalogue(principal)) throw new ForbiddenError('view:training')

  const schema = await schemaFor(principal, COURSE_MODULE_ID)
  const page = await repoFor(principal).query<TrainingCourse>(COURSE_COLLECTION, {
    orderBy: [asc('name')],
    limit: COURSE_LIMIT,
  })

  return { courses: page.rows, schema, canAuthor: canUpdateTrainingCourse(principal) }
}

export async function getCourse(principal: Principal, id: string): Promise<TrainingCourse> {
  if (!canViewTrainingCatalogue(principal)) throw new ForbiddenError('view:training')
  const course = await repoFor(principal).get<TrainingCourse>(COURSE_COLLECTION, id)
  if (!course || course.deletedAt !== null) throw new TrainingNotFound(`course "${id}"`)
  return course
}

type Values = Readonly<Record<string, unknown>>

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const wholeNumber = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0

const date = (value: unknown): CalendarDate | null =>
  typeof value === 'string' && value.trim() !== '' ? (value.trim() as CalendarDate) : null

/**
 * Content items, cleaned.
 *
 * Items with no label, or with neither a URL nor an inline data-URL, are DROPPED
 * rather than stored — the reference's `cleanContent` does the same, because a chip
 * a learner can click that opens nothing is worse than no chip.
 */
function cleanContent(value: unknown): CourseContentItem[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((c): c is Record<string, unknown> => typeof c === 'object' && c !== null)
    .filter((c) => text(c['label']) !== '' && (text(c['url']) !== '' || text(c['dataUrl']) !== ''))
    .map((c) => ({
      id: text(c['id']) || `ct-${Math.random().toString(36).slice(2, 10)}`,
      // 'file' only on an exact match, so an unrecognised type degrades to a link
      // rather than becoming a download of nothing.
      type: c['type'] === 'file' ? ('file' as const) : ('link' as const),
      label: text(c['label']),
      url: text(c['url']),
      path: text(c['path']),
      fileName: text(c['fileName']),
      dataUrl: text(c['dataUrl']),
    }))
}

/**
 * Assemble a course from submitted values.
 *
 * Fields that were not supplied become '' , 0 or [] rather than being left out: the
 * document then always has every field, which is what lets a query filter on one
 * without a "does it exist" dance — and `undefined` is rejected by the Firestore SDK
 * outright.
 */
function buildCourse(
  schema: ModuleSchema,
  values: Values,
  existing?: TrainingCourse,
): TrainingCourseInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const pick = (key: string): unknown => (key in values ? values[key] : merged[key])

  return {
    // Null, not a site id. A catalogue entry belongs to no location, and this is the
    // field every scope decision reads — a course carrying one would be reachable by
    // exactly one site's roles and invisible to the rest.
    siteId: null,
    schemaVersion: schema.version,

    name: text(pick('name')),
    // Empty becomes 'Other', verbatim reference behaviour: the category also chooses
    // the card art, so a blank one would leave a course with no picture at all.
    category: categoryOrFallback(text(pick('category'))),
    // 'classroom' only on an exact match; everything else becomes 'module'. Same
    // one-sided coercion the reference's cleaner applies, so an unrecognised value
    // can never accidentally make a course schedulable.
    deliveryMode: pick('deliveryMode') === 'classroom' ? 'classroom' : DEFAULT_DELIVERY_MODE,
    // 0 means never expires here. See `validityPeriodOf` in the domain for why that
    // is a replicated mistake rather than a chosen design.
    validityMonths: wholeNumber(pick('validityMonths')),
    mandatory: pick('mandatory') === true,
    description: text(pick('description')),
    content: cleanContent(pick('content')),
    thumbnail: text(pick('thumbnail')),
    thumbnailPath: text(pick('thumbnailPath')),
  }
}

/**
 * Validate a submission against the schema and the cross-field rules together.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be required.
 * An unknown key is passed through deliberately so it is REPORTED: a stale form
 * after a schema change is then diagnosable instead of quietly losing what somebody
 * typed.
 */
function forSchemaValidator(schema: ModuleSchema, values: Values): Record<string, unknown> {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!known.has(key) || shown.has(key)) out[key] = value
  }
  return out
}

export async function createCourse(principal: Principal, values: Values): Promise<{ id: string }> {
  if (!canCreateTrainingCourse(principal)) {
    throw new ForbiddenError(`create:training — ${CATALOGUE_REFUSAL}`)
  }

  const schema = await schemaFor(principal, COURSE_MODULE_ID)
  const errors = validateTrainingCourse(schema, forSchemaValidator(schema, values))
  if (errors.length > 0) throw new TrainingInvalid(errors)

  const input = buildCourse(schema, values)
  const { id } = await repoFor(principal).create<TrainingCourseInput>(COURSE_COLLECTION, input)
  return { id }
}

/**
 * Edit a course.
 *
 * ── What this deliberately does NOT do ───────────────────────────────────────
 *
 * It does not recompute the expiry of certificates already issued. Every record
 * carries its own snapshot of the validity it was issued under, and its expiry date
 * is stored. Shortening a course's validity from 36 to 24 months therefore affects
 * certificates issued from now on and leaves history alone.
 */
export async function updateCourse(
  principal: Principal,
  id: string,
  values: Values,
): Promise<void> {
  if (!canUpdateTrainingCourse(principal)) {
    throw new ForbiddenError(`edit:training — ${CATALOGUE_REFUSAL}`)
  }

  const repo = repoFor(principal)
  const current = await repo.get<TrainingCourse>(COURSE_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`course "${id}"`)

  const schema = await schemaFor(principal, COURSE_MODULE_ID)
  const errors = validateTrainingCourse(schema, forSchemaValidator(schema, values))
  if (errors.length > 0) throw new TrainingInvalid(errors)

  const merged = buildCourse(schema, values, current)
  await repo.update<TrainingCourse>(COURSE_COLLECTION, id, merged as Partial<TrainingCourse>)
}

/**
 * Delete a course. SOFT delete, always.
 *
 * The certifications issued under it stay valid and stay readable — an auditor asking
 * "was this person trained under the 2024 standard" needs the course that no longer
 * appears in the catalogue.
 *
 * The reference also removed the course's uploaded content and thumbnail from cloud
 * storage first, best-effort. That cascade is NOT reproduced here: this repo has no
 * training path in storage.rules and no upload route for it, so there is nothing to
 * orphan yet. Flagged rather than silently skipped — it has to land with the upload.
 */
export async function deleteCourse(principal: Principal, id: string): Promise<void> {
  if (!canDeleteTrainingCourse(principal)) {
    throw new ForbiddenError(`delete:training — ${CATALOGUE_REFUSAL}`)
  }
  const repo = repoFor(principal)
  const current = await repo.get<TrainingCourse>(COURSE_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`course "${id}"`)
  await repo.softDelete(COURSE_COLLECTION, id)
}

/** Every course, as picker options. */
export const courseOptions = (courses: readonly TrainingCourse[]): string[] =>
  courses.map((c) => c.id)

/**
 * Courses that can be SCHEDULED.
 *
 * Only a classroom course. A self-paced module is always open, so it has nothing to
 * schedule and nobody to admit — and the previous implementation's session picker,
 * which offered every course, let an e-learning module be booked into a room with a
 * trainer standing in front of it.
 */
export const classroomCourseOptions = (courses: readonly TrainingCourse[]): string[] =>
  courses.filter(isClassroom).map((c) => c.id)

// ── Sessions ─────────────────────────────────────────────────────────────────

export interface SessionListing {
  readonly sessions: readonly TrainingSession[]
  readonly sites: readonly Site[]
  readonly courses: readonly TrainingCourse[]
  readonly schema: ModuleSchema
  /**
   * Today's date at each site, keyed by siteId, plus `''` for online sittings.
   *
   * Not one date for the whole listing: a server in UTC disagrees with a site in
   * Asia/Kolkata about which day it is for five and a half hours out of every
   * twenty-four, long enough to report a sitting that opens today as upcoming.
   */
  readonly today: Readonly<Record<string, CalendarDate>>
}

/**
 * Sittings the caller may reach.
 *
 * ONLINE sittings have no site, so they cannot be fetched by a site fan-out. They are
 * queried separately on `mode` and unioned in — which is the query-side counterpart
 * of the `mode == 'online'` branch in rules/55-training.rules. Without both halves an
 * online sitting exists and is invisible, which is a silent failure rather than an
 * error.
 */
export async function listSessions(principal: Principal): Promise<SessionListing> {
  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, SESSION_MODULE_ID),
    listCourses(principal),
  ])

  const repo = repoFor(principal)
  const today = { ...todayBySite(sites), '': orgToday() }

  const online = await repo.query<TrainingSession>(SESSION_COLLECTION, {
    where: [isIn('mode', ['online'])],
    orderBy: [desc('validFrom')],
    limit: SESSION_LIMIT,
  })

  const placed =
    sites.length === 0
      ? { rows: [] as TrainingSession[] }
      : await repo.query<TrainingSession>(SESSION_COLLECTION, {
          where: [isIn('siteId', sites.map((s) => s.siteId))],
          orderBy: [desc('validFrom')],
          limit: SESSION_LIMIT,
        })

  // The per-row check is not redundant with the query: it is what makes a widened
  // query, a stale denormalised region, or a future index change fail closed.
  const sessions = [
    ...online.rows,
    ...placed.rows.filter((s) => canViewTraining(principal, trainingTarget(s))),
  ]

  return { sessions, sites, courses: catalogue.courses, schema, today }
}

export async function getSession(principal: Principal, id: string): Promise<TrainingSession> {
  const session = await repoFor(principal).get<TrainingSession>(SESSION_COLLECTION, id)
  if (!session || session.deletedAt !== null) throw new TrainingNotFound(`session ${id}`)
  // A caller with no authority gets NotFound rather than Forbidden. Confirming that a
  // session exists to somebody who may not read it leaks the shape of another site's
  // operation, and the distinction is useless to them anyway.
  if (session.mode !== 'online' && !canViewTraining(principal, trainingTarget(session))) {
    throw new TrainingNotFound(`session ${id}`)
  }
  return session
}

/** The site a sitting is placed at, or a field error explaining why not. */
function resolveSite(sites: readonly Site[], siteId: unknown): { site: Site } | { error: FieldError } {
  if (typeof siteId !== 'string' || siteId.trim() === '') {
    return { error: { field: 'siteId', message: 'Pick the site it runs at' } }
  }
  const site = sites.find((s) => s.siteId === siteId.trim())
  if (!site) {
    return {
      error: {
        field: 'siteId',
        message:
          `"${siteId}" is not a site you can reach. A session takes its region and entity from ` +
          `the site register, so it can only be scheduled at a site you administer.`,
      },
    }
  }
  return { site }
}

/**
 * Assemble a sitting.
 *
 * Only the field the chosen mode actually uses is stored, so switching mode cannot
 * leave a stale link pointing at a room or a room attached to a video call. The
 * reference's cleaner does exactly this and it is worth keeping: the alternative is a
 * session card that shows a join link for an in-person course.
 */
function buildSession(
  schema: ModuleSchema,
  values: Values,
  site: Site | null,
  courseName: string,
  existing?: TrainingSession,
): TrainingSessionInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const pick = (key: string): unknown => (key in values ? values[key] : merged[key])
  const offline = pick('mode') === 'offline'

  return {
    siteId: offline ? (site?.siteId ?? '') : '',
    region: offline ? (site?.region ?? '') : '',
    entity: offline ? (site?.entity ?? '') : '',
    siteName: offline ? (site?.name ?? '') : '',
    schemaVersion: schema.version,

    courseId: text(pick('courseId')),
    courseName,

    mode: offline ? 'offline' : DEFAULT_SESSION_MODE,
    meetingLink: offline ? '' : text(pick('meetingLink')),
    room: offline ? text(pick('room')) : '',
    validFrom: date(pick('validFrom')),
    validTo: date(pick('validTo')),
    trainerName: text(pick('trainerName')),
    seats: Math.max(0, wholeNumber(pick('seats'))),
    notes: text(pick('notes')),
  }
}

export async function createSession(principal: Principal, values: Values): Promise<{ id: string }> {
  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, SESSION_MODULE_ID),
    listCourses(principal),
  ])

  const rendered = withCatalogueOptions(schema, {
    courseId: classroomCourseOptions(catalogue.courses),
  })
  const errors = validateTrainingSession(rendered, forSchemaValidator(rendered, values))
  if (errors.length > 0) throw new TrainingInvalid(errors)

  let site: Site | null = null
  if (values['mode'] === 'offline') {
    const resolved = resolveSite(sites, values['siteId'])
    if ('error' in resolved) throw new TrainingInvalid([resolved.error])
    site = resolved.site
  }

  const course = catalogue.courses.find((c) => c.id === text(values['courseId']))
  const input = buildSession(schema, values, site, course?.name ?? '')

  // An online sitting has no placement, so authority is asked at ORG_WIDE through the
  // empty target — which only an org admin satisfies. That is deliberate: a sitting
  // visible to the whole organization should be scheduled by somebody whose scope is
  // the whole organization.
  if (!canCreateTrainingSession(principal, trainingTarget(input))) {
    throw new ForbiddenError('create:training')
  }

  const { id } = await repoFor(principal).create<TrainingSessionInput>(SESSION_COLLECTION, input)
  return { id }
}

/**
 * Edit a sitting.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE: checking
 * only the incoming placement lets a scoped admin pull another site's sitting into
 * their own reach, and checking only the existing one lets them push one out of
 * anyone else's oversight.
 */
export async function updateSession(
  principal: Principal,
  id: string,
  values: Values,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<TrainingSession>(SESSION_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`session ${id}`)

  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, SESSION_MODULE_ID),
    listCourses(principal),
  ])

  const submitted = { ...values }
  const rendered = withCatalogueOptions(schema, {
    courseId: classroomCourseOptions(catalogue.courses),
  })
  const errors = validateTrainingSession(rendered, forSchemaValidator(rendered, submitted))
  if (errors.length > 0) throw new TrainingInvalid(errors)

  let site: Site | null = null
  if (submitted['mode'] === 'offline') {
    const resolved = resolveSite(sites, submitted['siteId'] ?? current.siteId)
    if ('error' in resolved) throw new TrainingInvalid([resolved.error])
    site = resolved.site
  }

  const course = catalogue.courses.find(
    (c) => c.id === (text(submitted['courseId']) || current.courseId),
  )
  const merged = buildSession(schema, submitted, site, course?.name ?? current.courseName, current)

  if (!canUpdateTrainingSession(principal, trainingTarget(current), trainingTarget(merged))) {
    throw new ForbiddenError('edit:training')
  }

  await repo.update<TrainingSession>(SESSION_COLLECTION, id, merged as Partial<TrainingSession>)
}

/**
 * Delete a sitting AND every request against it.
 *
 * Leaving the requests behind would strand them: they point at a session that no
 * longer exists, so nobody could act on them and the employee would still appear to
 * be waiting. Soft delete on both, so the history survives.
 */
export async function deleteSession(principal: Principal, id: string): Promise<number> {
  const repo = repoFor(principal)
  const current = await repo.get<TrainingSession>(SESSION_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`session ${id}`)
  if (!canDeleteTrainingSession(principal, trainingTarget(current))) {
    throw new ForbiddenError('delete:training')
  }

  const requests = await repo.query<Record<string, unknown>>(REQUEST_COLLECTION, {
    where: [isIn('sessionId', [id])],
    limit: REQUEST_LIMIT,
  })

  await repo.softDelete(SESSION_COLLECTION, id)
  for (const request of requests.rows) {
    await repo.softDelete(REQUEST_COLLECTION, String(request['id'] ?? ''))
  }
  return requests.rows.length
}

// ── Certification records ────────────────────────────────────────────────────

export interface RecordContext {
  readonly schema: ModuleSchema
  /**
   * Fields the browser must seal before submitting.
   *
   * Returned rather than left for the client to derive: if the two ever walked the
   * schema differently, the mismatch would show up as a person's name stored in the
   * clear, which is the failure mode nobody notices.
   */
  readonly mustSeal: readonly string[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly courses: readonly TrainingCourse[]
  readonly roster: readonly Employee[]
  readonly today: CalendarDate
}

export async function recordContext(principal: Principal): Promise<RecordContext> {
  const [sites, schema, catalogue, roster] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, TRAINING_RECORD_MODULE_ID),
    listCourses(principal),
    trainingRoster(principal),
  ])

  const writable = sites.filter((site) => canCreateTrainingRecord(principal, asTarget(site)))
  const rendered = withCatalogueOptions(schema, {
    courseId: courseOptions(catalogue.courses),
    employeeUid: roster.map((e) => e.uid),
    region: [...new Set(sites.map((s) => s.region).filter(Boolean))],
    entity: [...new Set(sites.map((s) => s.entity).filter(Boolean))],
  })

  return {
    schema: rendered,
    mustSeal: fieldsRequiringSeal(rendered),
    siteOptions: writable.map((site) => ({
      value: site.siteId,
      label: `${site.code} — ${site.name}`,
    })),
    courses: catalogue.courses,
    roster,
    today: orgToday(),
  }
}

/**
 * Certification records, sealed fields intact.
 *
 * Returns ciphertext for `employeeName` and `notes` and plaintext for everything
 * compliance is computed from. Whether the caller can make sense of the names is
 * decided in their browser by whether their keys are unlocked — not here.
 *
 * The site fan-out is unioned with the caller's OWN records, because a person may
 * always read their own certification wherever it sits — the same clause as
 * rules/55-training.rules, and it has to exist on both sides or one of them denies
 * silently.
 */
export async function listRecords(
  principal: Principal,
  options: { readonly employeeUid?: string | undefined; readonly courseId?: string | undefined } = {},
): Promise<ReadonlyArray<Record<string, unknown>>> {
  const sites = await trainingSites(principal)
  const repo = repoFor(principal)

  const scoped =
    sites.length === 0
      ? { rows: [] as Array<Record<string, unknown>> }
      : await repo.query<Record<string, unknown>>(TRAINING_RECORD_COLLECTION, {
          where: [isIn('siteId', sites.map((s) => s.siteId))],
          // Soonest expiry first. Records that never expire carry null, which sorts
          // before every string in Firestore, so they surface at the head rather than
          // being dropped — a query that omitted them would hide certifications that
          // are fine.
          orderBy: [asc('expiresOn')],
          limit: RECORD_LIMIT,
        })

  const mine = await repo.query<Record<string, unknown>>(TRAINING_RECORD_COLLECTION, {
    where: [isIn('employeeUid', [principal.uid])],
    orderBy: [desc('completedOn')],
    limit: RECORD_LIMIT,
  })

  const byId = new Map<string, Record<string, unknown>>()
  for (const row of scoped.rows) {
    if (
      canViewTraining(principal, {
        siteId: String(row['siteId'] ?? ''),
        region: String(row['region'] ?? ''),
        entity: String(row['entity'] ?? ''),
      })
    ) {
      byId.set(String(row['id'] ?? ''), row)
    }
  }
  for (const row of mine.rows) byId.set(String(row['id'] ?? ''), row)

  let rows = [...byId.values()]
  if (options.employeeUid !== undefined) {
    rows = rows.filter((r) => r['employeeUid'] === options.employeeUid)
  }
  if (options.courseId !== undefined) rows = rows.filter((r) => r['courseId'] === options.courseId)
  return rows
}

/**
 * Keys the server owns on a certification record.
 *
 * A client that chose its own `expiresOn` would be choosing its own compliance, so
 * unlike the previous implementation there is no "honoured when supplied" path: the
 * reference derives the expiry from the course every time, and so does this.
 */
const SERVER_OWNED_RECORD_KEYS: readonly string[] = [
  'region',
  'entity',
  'site',
  'courseName',
  'category',
  'validityMonths',
  'expiresOn',
  'loggedBy',
  'schemaVersion',
  'orgId',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
  'deletedAt',
]

const stripServerOwned = (body: Values): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) {
    if (SERVER_OWNED_RECORD_KEYS.includes(key)) continue
    out[key] = value
  }
  return out
}

export interface CreatedRecord {
  readonly id: string
  readonly employeeUid: string
  readonly expiresOn: CalendarDate | null
  readonly state: MatrixCellStatus
}

/**
 * Log a training: ONE submission, N certification records.
 *
 * ── Why the fan-out is on this side of the wire ──────────────────────────────
 *
 * Each record names a different person, and `employeeName` is sealed per record — so
 * the browser has already sealed one envelope per employee and posts them as a list.
 * The server cannot fan out from a single payload because it cannot produce the
 * sealed name for a second person.
 *
 * Every matching OPEN assignment (same course, same employee) is closed in the same
 * call, which is the cross-write the reference's `logTraining` performs. Without it
 * an employee who has just been trained keeps appearing on the chase list.
 *
 * ── The division of validation, stated once ──────────────────────────────────
 *
 * The browser ran the full schema over the plaintext before sealing — that is the
 * only pass that can see a name at all. This pass runs `validateSealedRecord`, which
 * checks every plaintext field in full and checks sealed fields for presence and for
 * actually being sealed, plus the shared cross-field rules over the dates.
 */
export async function createRecords(
  principal: Principal,
  bodies: readonly Values[],
): Promise<CreatedRecord[]> {
  if (bodies.length === 0) {
    throw new TrainingInvalid([{ field: 'employeeUid', message: 'Pick at least one employee' }])
  }

  const [sites, schema, catalogue, roster] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, TRAINING_RECORD_MODULE_ID),
    listCourses(principal),
    trainingRoster(principal),
  ])

  const rendered = withCatalogueOptions(schema, { courseId: courseOptions(catalogue.courses) })
  const known = new Set(roster.map((e) => e.uid))
  const repo = repoFor(principal)
  const created: CreatedRecord[] = []

  for (const body of bodies) {
    const values = stripServerOwned(body)
    const employeeUid = text(values['employeeUid'])

    // A site is OPTIONAL on a record — the reference's scope picker is — so an empty
    // one is not an error. What it costs is stated in the schema and in the rules:
    // an unplaced record is reachable only by an org admin and by its own subject.
    let site: Site | null = null
    if (text(values['siteId']) !== '') {
      const resolved = resolveSite(sites, values['siteId'])
      if ('error' in resolved) throw new TrainingInvalid([resolved.error])
      site = resolved.site
    }

    const today = site ? todayAtSite(site) : orgToday()
    const course = catalogue.courses.find((c) => c.id === text(values['courseId']))
    const expiresOn = computeExpiry(values['completedOn'], course?.validityMonths)

    const errors: FieldError[] = [
      ...validateSealedRecord(rendered, values),
      ...trainingRecordCrossFieldErrors({ ...values, expiresOn }, { today }),
    ]
    if (!known.has(employeeUid)) {
      errors.push({
        field: 'employeeUid',
        message:
          'That is not an active member of this organization, so a certification cannot be ' +
          'recorded against them.',
      })
    }
    if (!course && text(values['courseId']) !== '') {
      errors.push({
        field: 'courseId',
        message:
          `"${text(values['courseId'])}" is not a course in the catalogue, so there is no ` +
          `validity period to work an expiry date out from.`,
      })
    }
    if (errors.length > 0) throw new TrainingInvalid(dedupe(errors))

    const target = site ? asTarget(site) : trainingTarget({})
    if (!canCreateTrainingRecord(principal, target)) throw new ForbiddenError('create:training')

    const document: Record<string, unknown> = {
      ...values,
      siteId: site?.siteId ?? '',
      site: site?.name ?? '',
      region: site?.region ?? '',
      entity: site?.entity ?? '',
      courseName: course?.name ?? '',
      category: categoryOrFallback(course?.category),
      validityMonths: course?.validityMonths ?? 0,
      expiresOn,
      schemaVersion: rendered.version,
    }

    const { id } = await repo.create<Record<string, unknown>>(TRAINING_RECORD_COLLECTION, document)
    created.push({
      id,
      employeeUid,
      expiresOn,
      state: recordStatus(expiresOn, today),
    })

    await closeOpenAssignments(principal, employeeUid, text(values['courseId']), values['completedOn'], id)
  }

  return created
}

/**
 * Close every OPEN assignment this completion satisfies.
 *
 * Best-effort in the sense that it runs after the record is written rather than in
 * one transaction with it: this repository port has no multi-document write, and the
 * failure direction that matters is the safe one — a record with an assignment still
 * open shows on the chase list until somebody looks, whereas an assignment closed
 * without a record would report training that never happened.
 */
async function closeOpenAssignments(
  principal: Principal,
  employeeUid: string,
  courseId: string,
  completedOn: unknown,
  recordId: string,
): Promise<void> {
  if (!employeeUid || !courseId) return
  const repo = repoFor(principal)
  const page = await repo.query<TrainingAssignment>(ASSIGNMENT_COLLECTION, {
    where: [isIn('employeeUid', [employeeUid])],
    limit: ASSIGNMENT_LIMIT,
  })

  for (const assignment of page.rows) {
    if (assignment.status !== 'assigned' || assignment.courseId !== courseId) continue
    await repo.update<TrainingAssignment>(ASSIGNMENT_COLLECTION, assignment.id, {
      status: 'completed' as AssignmentStatus,
      completedOn: date(completedOn),
      recordId,
    } as Partial<TrainingAssignment>)
  }
}

/**
 * Withdraw a certification. SOFT delete, always.
 *
 * A record that was issued and then destroyed leaves an audit with a hole in it
 * exactly where an investigator would look — was this person trained on the day of
 * the incident? `delete:training` excludes Site Admins, so this is a decision for the
 * wider-scoped admins.
 */
export async function withdrawRecord(principal: Principal, id: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Record<string, unknown>>(TRAINING_RECORD_COLLECTION, id)
  if (!current || current['deletedAt'] !== null) throw new TrainingNotFound(`record ${id}`)

  const target: RecordTarget = {
    siteId: String(current['siteId'] ?? ''),
    region: String(current['region'] ?? ''),
    entity: String(current['entity'] ?? ''),
  }
  if (!canDeleteTrainingRecord(principal, target)) throw new ForbiddenError('delete:training')

  await repo.softDelete(TRAINING_RECORD_COLLECTION, id)
}

/** Field errors, with the same message against the same field collapsed. */
const dedupe = (errors: readonly FieldError[]): FieldError[] => {
  const seen = new Set<string>()
  return errors.filter((error) => {
    // Unit separator, written as an escape rather than a raw control byte: a literal
    // one makes the file read as binary to grep and diff, and  cannot occur in
    // a field name or a message, so the two halves cannot collide.
    const key = `${error.field}${error.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// ── Assignments ──────────────────────────────────────────────────────────────

export interface AssignmentListing {
  readonly assignments: readonly TrainingAssignment[]
  readonly courses: readonly TrainingCourse[]
  readonly roster: readonly Employee[]
  readonly schema: ModuleSchema
  readonly today: CalendarDate
  readonly canAssign: boolean
}

/**
 * Assignments for the campaign register.
 *
 * Cancelled ones are RETURNED and filtered by the register rather than dropped here,
 * because "this campaign was cancelled" is a fact somebody may need to see; the
 * reference filters them out of the campaign view and this reproduces that at the
 * view, not at the query.
 */
export async function listAssignments(principal: Principal): Promise<AssignmentListing> {
  const [schema, catalogue, roster] = await Promise.all([
    schemaFor(principal, ASSIGNMENT_MODULE_ID),
    listCourses(principal),
    trainingRoster(principal),
  ])

  const canAssign = canAssignTraining(principal)
  const repo = repoFor(principal)

  // Somebody who cannot assign still sees their OWN chase list — that is the whole
  // learner-facing half of the module.
  const page = canAssign
    ? await repo.query<TrainingAssignment>(ASSIGNMENT_COLLECTION, {
        orderBy: [desc('createdAt')],
        limit: ASSIGNMENT_LIMIT,
      })
    : await repo.query<TrainingAssignment>(ASSIGNMENT_COLLECTION, {
        where: [isIn('employeeUid', [principal.uid])],
        limit: ASSIGNMENT_LIMIT,
      })

  const rendered = withCatalogueOptions(
    schema,
    {
      courseId: courseOptions(catalogue.courses),
      employeeUids: roster.map((e) => e.uid),
    },
    ['employeeUids'],
  )

  return {
    assignments: page.rows,
    courses: catalogue.courses,
    roster,
    schema: rendered,
    today: orgToday(),
    canAssign,
  }
}

export interface AssignResult {
  readonly assigned: number
  readonly skipped: number
  readonly batchId: string
}

/**
 * Assign a course to a group. One document per employee, one shared `batchId`.
 *
 * Anyone who already holds an OPEN assignment for the course is SKIPPED rather than
 * given a second: an admin's count should be people who need the training, not
 * clicks. The count of skipped is returned so the caller can say so out loud.
 *
 * There is no `employeeName` on the document. The reference denormalised one; here
 * the name is resolved from the member directory at render time, because storing it
 * would either duplicate a name the directory already holds in the clear or require
 * sealing a value the server has no key for. Stated so nobody "restores" the field.
 */
export async function assignCourse(
  principal: Principal,
  values: Values,
  targets: readonly string[],
): Promise<AssignResult> {
  if (!canAssignTraining(principal)) throw new ForbiddenError('create:training')

  const [catalogue, roster] = await Promise.all([listCourses(principal), trainingRoster(principal)])
  const courseId = text(values['courseId'])
  const course = catalogue.courses.find((c) => c.id === courseId)
  const dueDate = date(values['dueDate'])
  const mode = (text(values['groupMode']) || DEFAULT_ASSIGNMENT_GROUP_MODE) as AssignmentGroupMode

  const errors: FieldError[] = []
  if (!course) errors.push({ field: 'courseId', message: 'Pick a course' })
  if (dueDate === null) errors.push({ field: 'dueDate', message: 'Pick a due date' })

  const known = new Set(roster.map((e) => e.uid))
  const wanted = targets.filter((uid) => known.has(uid))
  if (wanted.length === 0) {
    errors.push(
      mode === 'people'
        ? { field: 'employeeUids', message: 'Pick at least one employee' }
        : { field: 'groupValue', message: 'Pick a group with at least one employee' },
    )
  }
  if (errors.length > 0) throw new TrainingInvalid(dedupe(errors))

  const repo = repoFor(principal)
  const existing = await repo.query<TrainingAssignment>(ASSIGNMENT_COLLECTION, {
    limit: ASSIGNMENT_LIMIT,
  })
  const alreadyOpen = new Set(
    existing.rows
      .filter((a) => a.status === 'assigned' && a.courseId === courseId)
      .map((a) => a.employeeUid),
  )

  const toAssign = wanted.filter((uid) => !alreadyOpen.has(uid))
  const batchId = `asn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  // The site's NAME, not its id, so a campaign reads as "Site: Milton Keynes".
  // Supplied by the caller because the site register lives behind another module.
  const groupLabel = groupLabelFor(mode, text(values['groupValue']), text(values['groupValueLabel']))

  for (const uid of toAssign) {
    await repo.create<Record<string, unknown>>(ASSIGNMENT_COLLECTION, {
      siteId: null,
      schemaVersion: ASSIGNMENT_SCHEMA.version,
      courseId,
      courseName: course?.name ?? '',
      category: categoryOrFallback(course?.category),
      employeeUid: uid,
      dueDate,
      // The only value this field ever holds on create. 'completed' and 'cancelled'
      // are reached through the two functions below and nowhere else.
      status: 'assigned' satisfies AssignmentStatus,
      batchId,
      groupMode: mode,
      groupLabel,
      assignedBy: principal.uid,
    })
  }

  return { assigned: toAssign.length, skipped: wanted.length - toAssign.length, batchId }
}

/** Cancel open assignments — one, or a whole campaign. */
export async function cancelAssignments(
  principal: Principal,
  ids: readonly string[],
): Promise<number> {
  if (!canCancelAssignment(principal)) throw new ForbiddenError('edit:training')

  const repo = repoFor(principal)
  let cancelled = 0
  for (const id of ids) {
    const current = await repo.get<TrainingAssignment>(ASSIGNMENT_COLLECTION, id)
    if (!current || current.deletedAt !== null) continue
    // Only an OPEN assignment can be cancelled. Cancelling a completed one would
    // erase the evidence that the training happened.
    if (current.status !== 'assigned') continue
    await repo.update<TrainingAssignment>(ASSIGNMENT_COLLECTION, id, {
      status: 'cancelled' satisfies AssignmentStatus,
    } as Partial<TrainingAssignment>)
    cancelled += 1
  }
  return cancelled
}

// ── Requests for a place ─────────────────────────────────────────────────────

export interface RequestRow {
  readonly id: string
  readonly sessionId: string
  readonly courseId: string
  readonly courseName: string
  readonly employeeUid: string
  readonly status: RequestStatus
}

export async function listRequests(principal: Principal): Promise<readonly RequestRow[]> {
  const repo = repoFor(principal)
  const page = await repo.query<Record<string, unknown>>(REQUEST_COLLECTION, {
    orderBy: [desc('createdAt')],
    limit: REQUEST_LIMIT,
  })

  return page.rows.map((r) => ({
    id: String(r['id'] ?? ''),
    sessionId: String(r['sessionId'] ?? ''),
    courseId: String(r['courseId'] ?? ''),
    courseName: String(r['courseName'] ?? ''),
    employeeUid: String(r['employeeUid'] ?? ''),
    // An unrecognised stored value reads as 'pending' rather than throwing: a request
    // that exists is somebody waiting, and dropping it would understate demand.
    status: isRequestStatus(r['status']) ? r['status'] : 'pending',
  }))
}

/**
 * Ask for a place. IDEMPOTENT per person and sitting.
 *
 * Asking twice re-opens the existing request rather than adding a second, so an
 * admin's count is people wanting the training and not clicks. A declined request
 * that is asked for again returns to 'pending' — which is the reference's behaviour
 * and is right: circumstances change, and the alternative is a learner with no way
 * to ask again.
 */
export async function requestPlace(
  principal: Principal,
  sessionId: string,
): Promise<{ id: string; status: RequestStatus }> {
  if (!canRequestTrainingPlace(principal)) throw new ForbiddenError('view:training')

  const repo = repoFor(principal)
  const session = await repo.get<TrainingSession>(SESSION_COLLECTION, sessionId)
  if (!session || session.deletedAt !== null) throw new TrainingNotFound(`session ${sessionId}`)

  const existing = await repo.query<Record<string, unknown>>(REQUEST_COLLECTION, {
    where: [isIn('employeeUid', [principal.uid])],
    limit: REQUEST_LIMIT,
  })
  const mine = existing.rows.find((r) => r['sessionId'] === sessionId)

  if (mine) {
    const id = String(mine['id'] ?? '')
    await repo.update<Record<string, unknown>>(REQUEST_COLLECTION, id, { status: 'pending' })
    return { id, status: 'pending' }
  }

  const { id } = await repo.create<Record<string, unknown>>(REQUEST_COLLECTION, {
    siteId: null,
    schemaVersion: REQUEST_SCHEMA.version,
    sessionId,
    courseId: session.courseId,
    courseName: session.courseName,
    employeeUid: principal.uid,
    status: 'pending' satisfies RequestStatus,
  })
  return { id, status: 'pending' }
}

/** Withdraw one's own request. Soft delete, so the sitting's history is intact. */
export async function withdrawRequest(principal: Principal, id: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Record<string, unknown>>(REQUEST_COLLECTION, id)
  if (!current || current['deletedAt'] !== null) throw new TrainingNotFound(`request ${id}`)
  // Only the person who asked may withdraw. An administrator declines instead, which
  // leaves a decision on the record rather than making the request disappear.
  if (current['employeeUid'] !== principal.uid) throw new ForbiddenError('withdraw own request')
  await repo.softDelete(REQUEST_COLLECTION, id)
}

/** Approve or decline. The two values a request can move to, and nothing else. */
export async function decideRequest(
  principal: Principal,
  id: string,
  status: RequestStatus,
): Promise<void> {
  if (status !== 'approved' && status !== 'declined') {
    throw new TrainingInvalid([
      { field: 'status', message: `A request can only be approved or declined, not "${status}"` },
    ])
  }

  const repo = repoFor(principal)
  const current = await repo.get<Record<string, unknown>>(REQUEST_COLLECTION, id)
  if (!current || current['deletedAt'] !== null) throw new TrainingNotFound(`request ${id}`)

  const session = await repo.get<TrainingSession>(
    SESSION_COLLECTION,
    String(current['sessionId'] ?? ''),
  )
  if (!session) throw new TrainingNotFound(`session for request ${id}`)
  if (!canDecideTrainingRequest(principal, trainingTarget(session))) {
    throw new ForbiddenError('edit:training')
  }

  await repo.update<Record<string, unknown>>(REQUEST_COLLECTION, id, {
    status,
    reviewedBy: principal.uid,
    reviewedAt: new Date(createClock().now()).toISOString(),
  })
}

// ── The overview: compliance, computed server-side ───────────────────────────

export interface ExpiryRow {
  readonly id: string
  readonly courseId: string
  readonly courseName: string
  readonly category: string
  readonly siteId: string
  readonly site: string
  readonly employeeUid: string
  readonly validityMonths: number
  readonly state: MatrixCellStatus
  readonly expiresOn: CalendarDate | null
  readonly daysUntilExpiry: number | null
  readonly completedOn: CalendarDate | null
  readonly trainerName: string
  /**
   * Still sealed. Carried through so a client component can open it, and rendered as
   * ciphertext by anything that does not — which is why the register shows the course
   * and the site in the clear and leaves the name to the browser.
   */
  readonly employeeName: string
}

export interface TrainingOverview {
  readonly summary: TrainingSummary
  /** Expired first, then soonest to expire. Bounded for the page. */
  readonly watchlist: readonly ExpiryRow[]
  readonly rows: readonly ExpiryRow[]
  readonly totalRecords: number
  readonly courses: readonly TrainingCourse[]
  readonly sites: readonly Site[]
  readonly today: Readonly<Record<string, CalendarDate>>
  readonly canAuthorCatalogue: boolean
  readonly canRecord: boolean
}

/** How many rows the watchlist shows before it stops being a work list. */
const WATCHLIST_LIMIT = 100

/**
 * The organization's expiry position.
 *
 * ── This is the function the encryption split exists for ─────────────────────
 *
 * Every value read below is plaintext: `courseId`, `expiresOn`, `validityMonths`,
 * `siteId`. So the count of expired, expiring and in-date certifications is computed
 * and sorted HERE, over the whole register, and arrives at the page already reduced.
 * Nothing is decrypted to produce it and no name is learned in the process.
 *
 * Each record is judged against its OWN site's date rather than one date for the
 * listing, because a listing can span timezones.
 */
export async function trainingOverview(principal: Principal): Promise<TrainingOverview> {
  const [sites, catalogue, rows] = await Promise.all([
    trainingSites(principal),
    listCourses(principal),
    listRecords(principal),
  ])

  const today = todayBySite(sites)
  const fallback = orgToday()
  const dateAt = (siteId: string): CalendarDate => today[siteId] ?? fallback

  const judged: ExpiryRow[] = rows.map((row) => {
    const siteId = String(row['siteId'] ?? '')
    const at = dateAt(siteId)
    const expiresOn = (row['expiresOn'] ?? null) as CalendarDate | null
    const state = recordStatus(expiresOn, at)

    return {
      id: String(row['id'] ?? ''),
      courseId: String(row['courseId'] ?? ''),
      courseName: String(row['courseName'] ?? ''),
      category: String(row['category'] ?? ''),
      siteId,
      site: String(row['site'] ?? ''),
      employeeUid: String(row['employeeUid'] ?? ''),
      validityMonths: Number(row['validityMonths'] ?? 0),
      state,
      expiresOn,
      daysUntilExpiry:
        expiresOn === null
          ? null
          : Math.round(
              (Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${at}T00:00:00Z`)) / 86_400_000,
            ),
      completedOn: (row['completedOn'] ?? null) as CalendarDate | null,
      trainerName: String(row['trainerName'] ?? ''),
      employeeName: String(row['employeeName'] ?? ''),
    }
  })

  // Ranked by hand with RECORD_STATUS_RANK rather than with the domain's
  // `sortByCertificationUrgency`, because that helper takes ONE date and this list
  // spans sites in different timezones — each row has already been judged against its
  // own site's date, and re-judging them all against one would throw that away.
  const watchlist = judged
    .filter((r) => r.state === 'expired' || r.state === 'expiring')
    .sort(
      (a, b) =>
        RECORD_STATUS_RANK[a.state] - RECORD_STATUS_RANK[b.state] ||
        (a.expiresOn ?? '9999-12-31').localeCompare(b.expiresOn ?? '9999-12-31') ||
        a.courseId.localeCompare(b.courseId) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, WATCHLIST_LIMIT)

  return {
    summary: summarize(judged, fallback),
    watchlist,
    rows: judged,
    totalRecords: judged.length,
    courses: catalogue.courses,
    sites,
    today,
    canAuthorCatalogue: catalogue.canAuthor,
    canRecord: sites.some((site) => canCreateTrainingRecord(principal, asTarget(site))),
  }
}

// ── The CSV status report ────────────────────────────────────────────────────

/**
 * Every employee × every course, as of a date.
 *
 * Reads PAST the live caps deliberately — `REPORT_LIMIT` rather than `RECORD_LIMIT` —
 * because a compliance report that silently omitted the oldest two thousand records
 * would report the organization as better trained than it is. The reference does the
 * same thing through `fetchAllRecords` / `fetchAllAssignments`.
 *
 * Two of the reference's eleven columns cannot be filled here and come back blank:
 * `department`, because `Member` in packages/domain/src/membership.ts carries no
 * department field, and nothing in this module may add one. That is reported rather
 * than faked with a placeholder.
 */
export async function statusReport(
  principal: Principal,
  window: { readonly from?: string | undefined; readonly to: CalendarDate },
): Promise<readonly ReportRow[]> {
  const [catalogue, roster] = await Promise.all([listCourses(principal), trainingRoster(principal)])
  const repo = repoFor(principal)

  const [records, assignments] = await Promise.all([
    repo.query<Record<string, unknown>>(TRAINING_RECORD_COLLECTION, {
      orderBy: [desc('completedOn')],
      limit: REPORT_LIMIT,
    }),
    repo.query<Record<string, unknown>>(ASSIGNMENT_COLLECTION, { limit: REPORT_LIMIT }),
  ])

  return buildStatusReport(
    roster.map((e) => ({ uid: e.uid, name: e.name, email: e.email, department: '' })),
    catalogue.courses.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      mandatory: c.mandatory,
    })),
    records.rows.map((r) => ({
      employeeUid: String(r['employeeUid'] ?? ''),
      courseId: String(r['courseId'] ?? ''),
      completedOn: (r['completedOn'] ?? null) as CalendarDate | null,
      expiresOn: (r['expiresOn'] ?? null) as CalendarDate | null,
    })),
    assignments.rows.map((a) => ({
      employeeUid: String(a['employeeUid'] ?? ''),
      courseId: String(a['courseId'] ?? ''),
      dueDate: (a['dueDate'] ?? null) as CalendarDate | null,
      status: isAssignmentStatus(a['status']) ? a['status'] : 'assigned',
    })),
    window,
  )
}
