import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import { blindIndexField } from '@weehs/crypto'
import {
  fieldsRequiringSeal,
  validateSealedRecord,
  visibleFields,
  type CalendarDate,
  type FieldError,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
} from '@weehs/domain'
import { asc, isIn, type Repository } from '@weehs/ports'
import {
  CERTIFICATION_STATE_RANK,
  COURSE_COLLECTION,
  COURSE_MODULE_ID,
  COURSE_SCHEMA,
  SESSION_COLLECTION,
  SESSION_MODULE_ID,
  SESSION_SCHEMA,
  TRAINING_RECORD_COLLECTION,
  TRAINING_RECORD_MODULE_ID,
  TRAINING_RECORD_SCHEMA,
  canCreateTrainingCourse,
  canCreateTrainingRecord,
  canCreateTrainingSession,
  canDeleteTrainingRecord,
  canRetireTrainingCourse,
  canUpdateTrainingCourse,
  canUpdateTrainingSession,
  canViewTraining,
  canViewTrainingCatalogue,
  certificationState,
  courseTerms,
  expiryFrom,
  isUsableCourseCode,
  recordAgainstCourseErrors,
  refresherDueFrom,
  trainingRecordCrossFieldErrors,
  trainingTarget,
  validateTrainingCourse,
  validateTrainingSession,
  validityPeriodOf,
  withCatalogueOptions,
  type CertificationState,
  type TrainingCourse,
  type TrainingCourseInput,
  type TrainingSession,
  type TrainingSessionInput,
  type TrainingSummary,
} from '@weehs/domain'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side reads and writes for Training & Certification.
//
// ── This file is the gate; the rules are defence in depth ────────────────────
//
// Every authority decision is made here, with the domain's authority helpers over
// can(). rules/55-training.rules repeats the coarse version so a direct client
// write cannot bypass this layer, but the rules are deliberately not the whole
// policy: a rule cannot resolve the site register, cannot derive an expiry date,
// and cannot validate a merged record.
//
// ── What this layer can and cannot read ──────────────────────────────────────
//
// A certification record's `personName`, `personId`, `certificateNo` and `notes`
// arrive sealed from the browser and stay sealed. There is no code path here that
// could open them.
//
// Everything compliance is computed from — `courseCode`, `outcome`, `completedOn`,
// `expiresOn`, `validityMonths`, `siteId` — is plaintext, and that is what makes
// `trainingOverview` below possible at all. It is the one function in this module
// that justifies the encryption split: a whole organization's expiry position,
// computed and counted server-side, without the server ever learning a name.
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one: without it, importing this from a component that later gains
// 'use client' would pull the Admin SDK and its credentials path into the browser.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Page limits. Bounded, like every query in this system.
 *
 * Records is the largest of the three by an order of magnitude — one row per person
 * per course per sitting — so it gets the biggest budget and still gets a cap. An
 * unbounded read against a multi-tenant collection is a cost incident waiting for
 * the first large customer.
 */
const COURSE_LIMIT = 500
const SESSION_LIMIT = 1000
const RECORD_LIMIT = 2500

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

export class DuplicateCourseCode extends Error {
  readonly status = 409
  constructor(code: string) {
    super(
      `A course with code "${code}" already exists. The code is the catalogue entry's identity, ` +
        `so two courses cannot share one.`,
    )
    this.name = 'DuplicateCourseCode'
  }
}

/**
 * Refusal message for a catalogue write.
 *
 * Spelled out because the commonest case is a Region or Site Admin, and "you do not
 * have permission" reads as a bug to somebody who can plainly see the catalogue and
 * record training against every course in it. Saying WHY turns it into a boundary
 * they can understand and escalate through.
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
 * The org's schema for one of the three training modules.
 *
 * ── The fallback, and why it is here rather than hidden ──────────────────────
 *
 * `getSchema` falls back to `defaultSchemaFor(moduleId)`, which reads DEFAULT_SCHEMAS
 * in packages/domain/src/schema-defaults.ts — a file this module does not own and
 * which does not yet list the three training ids. So the shipped constants are
 * supplied here directly. The moment the three entries are added to DEFAULT_SCHEMAS,
 * `getSchema` starts answering and this `??` becomes dead code that can be deleted.
 *
 * Written as an explicit map rather than a silent `?? SOME_SCHEMA` at each call so
 * there is one place to delete and one place to see that it is temporary.
 */
const SHIPPED: Readonly<Record<string, ModuleSchema>> = {
  [COURSE_MODULE_ID]: COURSE_SCHEMA,
  [SESSION_MODULE_ID]: SESSION_SCHEMA,
  [TRAINING_RECORD_MODULE_ID]: TRAINING_RECORD_SCHEMA,
}

async function schemaFor(principal: Principal, moduleId: string): Promise<ModuleSchema> {
  const stored = await getSchema(principal, moduleId)
  const schema = stored ?? SHIPPED[moduleId]
  if (!schema) throw new TrainingNotFound(`schema "${moduleId}"`)
  return schema
}

/**
 * The plain schemas, for coercing a FormData submission.
 *
 * A server action needs field TYPES to know that `durationHours` is a number and
 * `mandatory` is a boolean. It does not need the catalogue-derived select options,
 * because the write functions re-derive and re-validate against those themselves — so
 * asking for the plain schema here avoids loading the whole catalogue twice per
 * submission.
 */
export const courseSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, COURSE_MODULE_ID)

export const sessionSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, SESSION_MODULE_ID)

// ── Sites ────────────────────────────────────────────────────────────────────

/**
 * Today at one site.
 *
 * An unrecognised timezone falls back to UTC rather than throwing. A typo in one
 * site's registry entry should cost that site an accurate date boundary, not take
 * the whole training register down — which is what an uncaught Intl error inside an
 * expiry calculation would do.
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
 * target — see `canViewTrainingCatalogue` for why a catalogue is the one thing in
 * this platform where that is the right question. Refused outright rather than
 * returned empty: "no courses defined" and "you may not see the courses" call for
 * completely different actions.
 */
export async function listCourses(principal: Principal): Promise<CourseCatalogue> {
  if (!canViewTrainingCatalogue(principal)) throw new ForbiddenError('view:training')

  const schema = await schemaFor(principal, COURSE_MODULE_ID)
  const page = await repoFor(principal).query<TrainingCourse>(COURSE_COLLECTION, {
    orderBy: [asc('code')],
    limit: COURSE_LIMIT,
  })

  return {
    courses: page.rows,
    schema,
    canAuthor: canUpdateTrainingCourse(principal),
  }
}

export async function getCourse(principal: Principal, code: string): Promise<TrainingCourse> {
  if (!canViewTrainingCatalogue(principal)) throw new ForbiddenError('view:training')
  const course = await repoFor(principal).get<TrainingCourse>(COURSE_COLLECTION, code)
  if (!course || course.deletedAt !== null) throw new TrainingNotFound(`course "${code}"`)
  return course
}

type Values = Readonly<Record<string, unknown>>

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const wholeNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

/**
 * Assemble a course from submitted values.
 *
 * Fields that were not supplied become null or '' rather than being left out: the
 * document then always has every field, which is what lets a query filter on one
 * without a "does it exist" dance — and `undefined` is rejected by the Firestore SDK
 * outright.
 */
function buildCourse(schema: ModuleSchema, values: Values, existing?: TrainingCourse): TrainingCourseInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const pick = (key: string): unknown => (key in values ? values[key] : merged[key])

  return {
    // Null, not a site id. A catalogue entry belongs to no location, and this is the
    // field every scope decision reads — so a course carrying one would be reachable
    // by exactly one site's roles and invisible to the rest.
    siteId: null,
    schemaVersion: schema.version,

    code: text(pick('code')),
    title: text(pick('title')),
    courseType: text(pick('courseType')),
    topic: text(pick('topic')),
    deliveryMode: text(pick('deliveryMode')),
    awardingBody: text(pick('awardingBody')),

    validityMonths: validityPeriodOf(pick('validityMonths')),
    refresherMonths: validityPeriodOf(pick('refresherMonths')),
    passMark: wholeNumber(pick('passMark')),

    mandatory: pick('mandatory') === true,
    requiredForGroups: list(pick('requiredForGroups')),
    requiredForJobs: list(pick('requiredForJobs')),

    description: text(pick('description')),
    // The entry stage comes from the schema's workflow, so an org that renames its
    // stages does not end up with records parked in one that no longer exists.
    status: existing?.status ?? schema.granularity.workflow[0] ?? 'draft',
  }
}

/**
 * Validate a submission against the schema and the cross-field rules together.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be required —
 * the interaction `validateAgainstSchema` documents. An unknown key is passed
 * through deliberately so it is REPORTED: a stale form after a schema change is then
 * diagnosable instead of quietly losing what somebody typed.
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

/**
 * Add a course to the catalogue.
 *
 * The code is the document id, which makes it the natural key: a duplicate create
 * FAILS rather than silently overwriting the first. `create`, not `set`, is what
 * guarantees that — the same decision as a site's code and an asset's serial.
 */
export async function createCourse(principal: Principal, values: Values): Promise<{ code: string }> {
  if (!canCreateTrainingCourse(principal)) {
    throw new ForbiddenError(`create:training — ${CATALOGUE_REFUSAL}`)
  }

  const schema = await schemaFor(principal, COURSE_MODULE_ID)
  const input = buildCourse(schema, values)

  const errors = validateTrainingCourse(schema, forSchemaValidator(schema, values))
  if (errors.length > 0) throw new TrainingInvalid(errors)
  // Belt and braces over the document id specifically: the cross-field validator
  // checks it, and a write with an illegal id fails at the datastore with a message
  // nobody can act on.
  if (!isUsableCourseCode(input.code)) {
    throw new TrainingInvalid([{ field: 'code', message: 'That course code cannot be used as a record id' }])
  }

  const repo = repoFor(principal)
  const clash = await repo.get<TrainingCourse>(COURSE_COLLECTION, input.code)
  if (clash) throw new DuplicateCourseCode(input.code)

  await repo.create<TrainingCourseInput>(COURSE_COLLECTION, input, input.code)
  return { code: input.code }
}

/**
 * Edit a course.
 *
 * Validated as the MERGED record, not as the patch. A patch that only changes the
 * refresher interval never gets it compared against the validity period, and a patch
 * that clears a field looks fine in isolation — both leave an incoherent course in
 * the catalogue.
 *
 * ── What this deliberately does NOT do ───────────────────────────────────────
 *
 * It does not recompute the expiry of certificates already issued. Every record
 * carries its own snapshot of the validity it was issued under, and its expiry date
 * is stored. Shortening a course's validity from 36 to 24 months therefore affects
 * certificates issued from now on and leaves history alone — which is the same
 * principle as a record pinning its schema version. A retrospective sweep is a
 * migration somebody decides to run, not a side effect of editing a form.
 */
export async function updateCourse(principal: Principal, code: string, values: Values): Promise<void> {
  if (!canUpdateTrainingCourse(principal)) {
    throw new ForbiddenError(`edit:training — ${CATALOGUE_REFUSAL}`)
  }

  const repo = repoFor(principal)
  const current = await repo.get<TrainingCourse>(COURSE_COLLECTION, code)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`course "${code}"`)

  // The code is the document id, so it cannot be edited — a changed code is a
  // different course. Forcing it back means a stale or crafted form cannot make the
  // record's identity disagree with its id.
  const submitted = { ...values, code: current.code }
  const schema = await schemaFor(principal, COURSE_MODULE_ID)
  const merged = buildCourse(schema, submitted, current)

  const errors = validateTrainingCourse(schema, forSchemaValidator(schema, submitted))
  if (errors.length > 0) throw new TrainingInvalid(errors)

  // `code` is the id and `status` moves only through the workflow, so neither is
  // written by this path — the same split as equipment's status and defect log.
  const { code: _id, status: _status, ...patch } = merged
  await repo.update<TrainingCourse>(COURSE_COLLECTION, code, patch as Partial<TrainingCourse>)
}

/**
 * Retire a course. SOFT delete, always.
 *
 * A retired course's certifications stay valid and stay readable — an auditor asking
 * "was this person trained under the 2024 standard" needs the course that no longer
 * exists. `isRequiredFor` treats a retired course as required of nobody, so retiring
 * one clears the gaps it was generating without destroying the history behind them.
 */
export async function retireCourse(principal: Principal, code: string): Promise<void> {
  if (!canRetireTrainingCourse(principal)) {
    throw new ForbiddenError(`delete:training — ${CATALOGUE_REFUSAL}`)
  }
  const repo = repoFor(principal)
  const current = await repo.get<TrainingCourse>(COURSE_COLLECTION, code)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`course "${code}"`)
  await repo.softDelete(COURSE_COLLECTION, code)
}

/** The catalogue as picker options: active courses first, by code. */
export const courseOptions = (courses: readonly TrainingCourse[]): string[] =>
  courses.filter((c) => c.status !== 'retired').map((c) => c.code)

// ── Sessions ─────────────────────────────────────────────────────────────────

export interface SessionListing {
  readonly sessions: readonly TrainingSession[]
  readonly sites: readonly Site[]
  readonly courses: readonly TrainingCourse[]
  readonly schema: ModuleSchema
  /**
   * Today's date at each site, keyed by siteId.
   *
   * Not one date for the whole listing. A server in UTC disagrees with a site in
   * Asia/Kolkata about which day it is for five and a half hours out of every
   * twenty-four, which is long enough to report a certificate expiring today as
   * expired since 18:30 yesterday.
   */
  readonly today: Readonly<Record<string, CalendarDate>>
}

/**
 * Sessions across every site the caller may reach.
 *
 * Fans out over an explicit accessible-site list rather than reading the whole
 * collection and filtering. The per-row check afterwards is not redundant: it is
 * what makes a widened query, a stale denormalised region, or a future index change
 * fail closed.
 */
export async function listSessions(principal: Principal): Promise<SessionListing> {
  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, SESSION_MODULE_ID),
    listCourses(principal),
  ])

  const today = todayBySite(sites)
  if (sites.length === 0) {
    return { sessions: [], sites, courses: catalogue.courses, schema, today }
  }

  const page = await repoFor(principal).query<TrainingSession>(SESSION_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    orderBy: [asc('heldOn')],
    limit: SESSION_LIMIT,
  })

  return {
    sessions: page.rows.filter((s) => canViewTraining(principal, trainingTarget(s))),
    sites,
    courses: catalogue.courses,
    schema,
    today,
  }
}

export async function getSession(principal: Principal, id: string): Promise<TrainingSession> {
  const session = await repoFor(principal).get<TrainingSession>(SESSION_COLLECTION, id)
  if (!session || session.deletedAt !== null) throw new TrainingNotFound(`session ${id}`)
  // A caller with no authority gets NotFound rather than Forbidden. Confirming that
  // a session exists to somebody who may not read it leaks the shape of another
  // site's operation, and the distinction is useless to them anyway.
  if (!canViewTraining(principal, trainingTarget(session))) throw new TrainingNotFound(`session ${id}`)
  return session
}

/** The site a session is being placed at, or a field error explaining why not. */
function resolveSite(sites: readonly Site[], siteId: unknown): { site: Site } | { error: FieldError } {
  if (typeof siteId !== 'string' || siteId.trim() === '') {
    return { error: { field: 'siteId', message: 'Site is required' } }
  }
  const site = sites.find((s) => s.siteId === siteId.trim())
  if (!site) {
    return {
      error: {
        field: 'siteId',
        message:
          `"${siteId}" is not a site you can reach. A session takes its region and entity from ` +
          `the site register, so it can only be recorded at a site you administer.`,
      },
    }
  }
  return { site }
}

function buildSession(
  schema: ModuleSchema,
  values: Values,
  site: Pick<Site, 'siteId' | 'region' | 'entity'>,
  courseTitle: string,
  existing?: TrainingSession,
): TrainingSessionInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const pick = (key: string): unknown => (key in values ? values[key] : merged[key])
  const date = (key: string): CalendarDate | null => {
    const value = pick(key)
    return typeof value === 'string' && value.trim() !== '' ? (value.trim() as CalendarDate) : null
  }

  return {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    schemaVersion: schema.version,

    courseCode: text(pick('courseCode')),
    courseTitle,

    heldOn: date('heldOn'),
    venue: text(pick('venue')),
    deliveryMode: text(pick('deliveryMode')),
    durationHours: wholeNumber(pick('durationHours')),

    trainerName: text(pick('trainerName')),
    trainerOrg: text(pick('trainerOrg')),
    notes: text(pick('notes')),

    status: text(pick('status')) || existing?.status || schema.granularity.workflow[0] || 'planned',
  }
}

export async function createSession(principal: Principal, values: Values): Promise<{ id: string }> {
  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, SESSION_MODULE_ID),
    listCourses(principal),
  ])

  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new TrainingInvalid([resolved.error])

  const rendered = withCatalogueOptions(schema, { courseCode: courseOptions(catalogue.courses) })
  const course = catalogue.courses.find((c) => c.code === text(values['courseCode']))
  const input = buildSession(schema, values, resolved.site, course?.title ?? '')

  const errors = validateTrainingSession(
    rendered,
    forSchemaValidator(rendered, values),
    todayAtSite(resolved.site),
  )
  if (errors.length > 0) throw new TrainingInvalid(errors)

  if (!canCreateTrainingSession(principal, trainingTarget(input))) {
    throw new ForbiddenError('create:training')
  }

  const { id } = await repoFor(principal).create<TrainingSessionInput>(SESSION_COLLECTION, input)
  return { id }
}

/**
 * Edit a session.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE, for the
 * same reason as `canUpdateSite`: checking only the incoming placement lets a scoped
 * admin pull another site's session into their own reach, and checking only the
 * existing one lets them push one out of anyone else's oversight.
 */
export async function updateSession(principal: Principal, id: string, values: Values): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<TrainingSession>(SESSION_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new TrainingNotFound(`session ${id}`)
  if (!canViewTraining(principal, trainingTarget(current))) throw new TrainingNotFound(`session ${id}`)

  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, SESSION_MODULE_ID),
    listCourses(principal),
  ])

  const resolved = resolveSite(sites, values['siteId'] ?? current.siteId)
  if ('error' in resolved) throw new TrainingInvalid([resolved.error])

  const rendered = withCatalogueOptions(schema, { courseCode: courseOptions(catalogue.courses) })
  const submitted = { ...values }
  const course = catalogue.courses.find(
    (c) => c.code === (text(submitted['courseCode']) || current.courseCode),
  )
  const merged = buildSession(schema, submitted, resolved.site, course?.title ?? current.courseTitle, current)

  const errors = validateTrainingSession(
    rendered,
    forSchemaValidator(rendered, submitted),
    todayAtSite(resolved.site),
  )
  if (errors.length > 0) throw new TrainingInvalid(errors)

  const existingTarget = trainingTarget(current)
  const incomingTarget = trainingTarget(merged)
  if (!canUpdateTrainingSession(principal, existingTarget, incomingTarget)) {
    const moving =
      existingTarget.region !== incomingTarget.region ||
      existingTarget.entity !== incomingTarget.entity
    throw new ForbiddenError(
      moving
        ? `edit:training (moving a session between ${existingTarget.region}/${existingTarget.entity} ` +
            `and ${incomingTarget.region}/${incomingTarget.entity} requires authority over both)`
        : 'edit:training',
    )
  }

  await repo.update<TrainingSession>(SESSION_COLLECTION, id, merged as Partial<TrainingSession>)
}

// ── Certification records ────────────────────────────────────────────────────

/**
 * Keys that are not schema fields but must reach the datastore.
 *
 * A blind index is written by the browser beside the sealed value it indexes — see
 * `sealForWrite` in lib/key-store.ts — so it arrives in the request body as an extra
 * top-level key. `validateAgainstSchema` reports unknown keys as errors, correctly,
 * because a stale form after a schema change must not silently lose what somebody
 * typed. So the digests are allow-listed here rather than the unknown-key check
 * being weakened: an unrecognised key that is NOT one of these is still an error.
 *
 * Derived from `blindIndexField` rather than spelled out, so the write path and the
 * query path cannot disagree about the field name.
 */
const BLIND_INDEX_KEYS: readonly string[] = [blindIndexField('personId')]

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
  /** Identifiers that also carry a searchable digest. */
  readonly blindIndexed: readonly string[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly courses: readonly TrainingCourse[]
}

/**
 * Everything a browser needs before it can write a certification.
 *
 * The schema comes back already upgraded by `withCatalogueOptions`, so the client
 * validates against exactly what the server will validate against — one schema, one
 * set of choices, no second opinion about which course codes exist.
 */
export async function recordContext(principal: Principal): Promise<RecordContext> {
  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, TRAINING_RECORD_MODULE_ID),
    listCourses(principal),
  ])

  const writable = sites.filter((site) => canCreateTrainingRecord(principal, asTarget(site)))
  const rendered = withCatalogueOptions(schema, {
    courseCode: courseOptions(catalogue.courses),
  })

  return {
    schema: rendered,
    mustSeal: fieldsRequiringSeal(rendered),
    blindIndexed: BLIND_INDEX_KEYS.length > 0 ? ['personId'] : [],
    siteOptions: writable.map((site) => ({
      value: site.siteId,
      label: `${site.code} — ${site.name}`,
    })),
    courses: catalogue.courses,
  }
}

/**
 * Certification records, sealed fields intact.
 *
 * Returns ciphertext for the four sealed fields and plaintext for everything
 * compliance is computed from. Whether the caller can make sense of the names is
 * decided in their browser by whether their keys are unlocked — not here.
 */
export async function listRecords(
  principal: Principal,
  options: { readonly sessionId?: string | undefined } = {},
): Promise<ReadonlyArray<Record<string, unknown>>> {
  const sites = await trainingSites(principal)
  if (sites.length === 0) return []

  const page = await repoFor(principal).query<Record<string, unknown>>(TRAINING_RECORD_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    // Soonest expiry first. Records that never expire carry null, which sorts before
    // every string in Firestore, so they surface at the head rather than being
    // dropped — a query that omitted them would hide certifications that are fine.
    orderBy: [asc('expiresOn')],
    limit: RECORD_LIMIT,
  })

  const rows = page.rows.filter((row) =>
    canViewTraining(principal, {
      siteId: String(row['siteId'] ?? ''),
      region: String(row['region'] ?? ''),
      entity: String(row['entity'] ?? ''),
    }),
  )

  return options.sessionId === undefined
    ? rows
    : rows.filter((row) => row['sessionId'] === options.sessionId)
}

/**
 * Split submitted values into what the validator sees and what is stored.
 *
 * Anything unknown that is not a blind-index digest stays in `values` so
 * `validateSealedRecord` reports it.
 */
function partitionRecordValues(
  body: Values,
): { readonly values: Record<string, unknown>; readonly indexes: Record<string, unknown> } {
  const values: Record<string, unknown> = {}
  const indexes: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(body)) {
    if (BLIND_INDEX_KEYS.includes(key)) {
      // Stored as-is. It is a 128-bit digest, so there is nothing about it the
      // server could meaningfully validate beyond it being a string.
      if (typeof value === 'string') indexes[key] = value
      continue
    }
    // Server-owned fields are dropped rather than trusted. A client that chose its
    // own `expiresOn` would be choosing its own compliance.
    if (SERVER_OWNED_RECORD_KEYS.includes(key)) continue
    values[key] = value
  }

  return { values, indexes }
}

/**
 * Keys the server owns on a certification record.
 *
 * `expiresOn` is NOT in this list, deliberately. A new starter arriving with a
 * certificate obtained elsewhere has a printed expiry date and possibly no readable
 * completion date, so a supplied expiry is honoured. It is only DERIVED when left
 * blank — see `deriveRecordDates`. Everything actually derivable from elsewhere is
 * refused.
 */
const SERVER_OWNED_RECORD_KEYS: readonly string[] = [
  'region',
  'entity',
  'courseTitle',
  'validityMonths',
  'refresherDueOn',
  'status',
  'schemaVersion',
  'orgId',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
  'deletedAt',
]

/**
 * Derive the dates the server owns.
 *
 * `expiresOn`: honoured when supplied, derived from the completion date and the
 * course's validity when blank. Both inputs are plaintext, which is the whole reason
 * this can happen server-side at all.
 *
 * A course that no longer exists in the catalogue yields no terms, so nothing is
 * derived and `trainingRecordCrossFieldErrors` refuses the record for having no
 * expiry it can establish — which is the right outcome. Silently storing a
 * certification whose validity nobody can state is exactly the silent lapse this
 * module exists to prevent.
 */
function deriveRecordDates(
  values: Values,
  course: TrainingCourse | undefined,
): {
  readonly validityMonths: number | null
  readonly expiresOn: CalendarDate | null
  readonly refresherDueOn: CalendarDate | null
} {
  const terms = course
    ? courseTerms(course)
    : { validityMonths: null, refresherMonths: null, passMark: null }

  const completedOn = values['completedOn']
  const supplied = typeof values['expiresOn'] === 'string' ? values['expiresOn'].trim() : ''

  return {
    validityMonths: terms.validityMonths,
    expiresOn:
      supplied !== ''
        ? (supplied as CalendarDate)
        : expiryFrom(completedOn, terms.validityMonths),
    refresherDueOn: refresherDueFrom(completedOn, terms),
  }
}

/**
 * Create a certification record from values already sealed in the browser.
 *
 * ── The division of validation, stated once ──────────────────────────────────
 *
 * The browser ran the full schema over the plaintext before sealing — that is the
 * only pass that can see a name at all. This pass runs `validateSealedRecord`, which
 * checks every plaintext field in full and checks sealed fields for presence and for
 * actually being sealed, plus the shared cross-field rules over the dates. It is not
 * security theatre: it is what stops a crafted request storing an unsealed name, or
 * omitting the expiry date that makes the record appear on a report.
 */
export async function createRecord(
  principal: Principal,
  body: Values,
): Promise<{ id: string; expiresOn: CalendarDate | null; state: CertificationState }> {
  const [sites, schema, catalogue] = await Promise.all([
    trainingSites(principal),
    schemaFor(principal, TRAINING_RECORD_MODULE_ID),
    listCourses(principal),
  ])

  const rendered = withCatalogueOptions(schema, { courseCode: courseOptions(catalogue.courses) })
  const { values, indexes } = partitionRecordValues(body)

  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new TrainingInvalid([resolved.error])
  const site = resolved.site
  const today = todayAtSite(site)

  const course = catalogue.courses.find((c) => c.code === text(values['courseCode']))
  const derived = deriveRecordDates(values, course)

  // Validated as the record that will be STORED, derived dates included. Validating
  // the submission alone would let a blank expiry through and then store a derived
  // one nothing had checked.
  const forValidation = { ...values, ...derived }

  const errors: FieldError[] = [
    ...validateSealedRecord(rendered, values),
    ...trainingRecordCrossFieldErrors(forValidation, { today }),
    ...(course ? recordAgainstCourseErrors(forValidation, courseTerms(course)) : []),
  ]
  if (!course && text(values['courseCode']) !== '') {
    errors.push({
      field: 'courseCode',
      message:
        `"${text(values['courseCode'])}" is not a course in the catalogue, so there is no validity ` +
        `period to work an expiry date out from.`,
    })
  }
  if (errors.length > 0) throw new TrainingInvalid(dedupe(errors))

  const target = asTarget(site)
  if (!canCreateTrainingRecord(principal, target)) throw new ForbiddenError('create:training')

  const document: Record<string, unknown> = {
    ...values,
    ...indexes,
    ...derived,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    courseTitle: course?.title ?? '',
    sessionId: text(values['sessionId']) || null,
    schemaVersion: rendered.version,
    status: rendered.granularity.workflow[0] ?? 'active',
  }

  const { id } = await repoFor(principal).create<Record<string, unknown>>(
    TRAINING_RECORD_COLLECTION,
    document,
  )

  return {
    id,
    expiresOn: derived.expiresOn,
    state: certificationState(
      {
        outcome: text(values['outcome']),
        expiresOn: derived.expiresOn,
        validityMonths: derived.validityMonths,
      },
      today,
    ).state,
  }
}

/**
 * Withdraw a certification. SOFT delete, always.
 *
 * A record that was issued and then destroyed leaves an audit with a hole in it
 * exactly where an investigator would look — was this person trained on the day of
 * the incident? `delete:training` excludes Site Admins, so this is a decision for
 * the wider-scoped admins.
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
  if (!canViewTraining(principal, target)) throw new TrainingNotFound(`record ${id}`)
  if (!canDeleteTrainingRecord(principal, target)) throw new ForbiddenError('delete:training')

  await repo.softDelete(TRAINING_RECORD_COLLECTION, id)
}

/** Field errors, with the same message against the same field collapsed. */
const dedupe = (errors: readonly FieldError[]): FieldError[] => {
  const seen = new Set<string>()
  return errors.filter((error) => {
    // Unit separator, written as an escape rather than a raw control byte: a literal one
    // makes the file read as binary to grep and diff, and is invisible in an editor.
    // \u001f cannot occur in a field name or a message, so the two halves cannot collide.
    const key = `${error.field}\u001f${error.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// ── The overview: compliance, computed server-side ───────────────────────────

export interface ExpiryRow {
  readonly id: string
  readonly courseCode: string
  readonly courseTitle: string
  readonly siteId: string
  readonly jobFunction: string
  readonly outcome: string
  readonly validityMonths: number | null
  readonly state: CertificationState
  readonly expiresOn: CalendarDate | null
  readonly daysUntilExpiry: number | null
  /**
   * Still sealed. Carried through so a client component can open it, and rendered as
   * ciphertext by anything that does not — which is why the register shows the
   * course and the site in the clear and leaves the name to the browser.
   */
  readonly personName: string
}

export interface TrainingOverview {
  readonly summary: TrainingSummary
  /** Expired first, then soonest to expire. Bounded for the page. */
  readonly watchlist: readonly ExpiryRow[]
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
 * Every value read below is plaintext: `courseCode`, `outcome`, `expiresOn`,
 * `validityMonths`, `siteId`, `jobFunction`. So the count of expired, expiring and
 * in-date certifications is computed and sorted HERE, on the server, over the whole
 * register, and arrives at the page already reduced. Nothing is decrypted to produce
 * it and no name is learned in the process.
 *
 * Had `expiresOn` been sealed, this page could only have been built by shipping
 * every record to a browser, unlocking a key, decrypting all of them and counting in
 * JavaScript — which for a few thousand records is slow, for a locked session is
 * impossible, and for a scheduled report is simply unavailable. That is the trade the
 * schema comments describe, made concrete.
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
  const fallback = createClock().today('UTC')
  const dateAt = (siteId: string): CalendarDate => today[siteId] ?? fallback

  const counts: Record<CertificationState, number> = {
    not_recorded: 0,
    not_certified: 0,
    expired: 0,
    expiring: 0,
    unknown: 0,
    valid: 0,
    never_expires: 0,
  }

  const judged: ExpiryRow[] = []

  for (const row of rows) {
    const siteId = String(row['siteId'] ?? '')
    const inputs = {
      outcome: String(row['outcome'] ?? ''),
      expiresOn: (row['expiresOn'] ?? null) as CalendarDate | null,
      validityMonths: validityPeriodOf(row['validityMonths']),
    }
    const status = certificationState(inputs, dateAt(siteId))
    counts[status.state] += 1

    judged.push({
      id: String(row['id'] ?? ''),
      courseCode: String(row['courseCode'] ?? ''),
      courseTitle: String(row['courseTitle'] ?? ''),
      siteId,
      jobFunction: String(row['jobFunction'] ?? ''),
      outcome: inputs.outcome,
      validityMonths: inputs.validityMonths,
      state: status.state,
      expiresOn: status.expiresOn,
      daysUntilExpiry: status.daysUntilExpiry,
      personName: String(row['personName'] ?? ''),
    })
  }

  // Ranked with the domain's own CERTIFICATION_STATE_RANK rather than with
  // `sortByCertificationUrgency`, because that helper takes ONE date and this list
  // spans sites in different timezones — each row has already been judged against
  // its own site's date, and re-judging them all against one would throw that away.
  // Exactly the reason the equipment register ranks with DUE_LEVEL_RANK by hand.
  //
  // `id` breaks the remaining ties so the order is total: without it the list
  // reorders between renders and reads as the data changing when it has not.
  const watchlist = judged
    .filter((r) => r.state === 'expired' || r.state === 'expiring' || r.state === 'unknown')
    .sort(
      (a, b) =>
        CERTIFICATION_STATE_RANK[a.state] - CERTIFICATION_STATE_RANK[b.state] ||
        (a.expiresOn ?? '9999-12-31').localeCompare(b.expiresOn ?? '9999-12-31') ||
        a.courseCode.localeCompare(b.courseCode) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, WATCHLIST_LIMIT)

  return {
    summary: counts,
    watchlist,
    totalRecords: judged.length,
    courses: catalogue.courses,
    sites,
    today,
    canAuthorCatalogue: catalogue.canAuthor,
    canRecord: sites.some((site) => canCreateTrainingRecord(principal, asTarget(site))),
  }
}
