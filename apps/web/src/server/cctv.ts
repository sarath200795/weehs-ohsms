import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  validateSealedRecord,
  visibleFields,
  type FieldError,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
} from '@weehs/domain'
import { asc, isIn, type Repository } from '@weehs/ports'
import {
  CAMERA_STATUS_REFUSAL_MESSAGES,
  CCTV_COLLECTION,
  CCTV_FOOTAGE_REQUEST_COLLECTION,
  CCTV_FOOTAGE_REQUEST_MODULE_ID,
  CCTV_FOOTAGE_REQUEST_SCHEMA,
  CCTV_MODULE_ID,
  CCTV_SCHEMA,
  FOOTAGE_DECISION_MESSAGES,
  applyFootageDecision,
  applyHealthCheck,
  cameraTarget,
  canCreateCamera,
  canDecideFootageRequest,
  canDecommissionCamera,
  canRecordHealthCheck,
  canRequestFootage,
  canUpdateCamera,
  canViewCctv,
  footageRequestTarget,
  isCameraStatus,
  isFootageRequestStatus,
  refuseCameraStatusChange,
  refuseFootageDecision,
  validateCamera,
  validateFootageRequest,
  validateHealthCheck,
  type Camera,
  type CameraInput,
  type CameraStatus,
  type CameraType,
  type FootageRequest,
  type FootageRequestInput,
  type FootageRequestStatus,
  type HealthCheckInput,
} from '@weehs/domain'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side CCTV reads and writes.
//
// ── This file is the gate, the rules are defence in depth ────────────────────
//
// Every authority decision is made here, with the domain's authority helpers over
// can(). rules/50-cctv.rules repeats the coarse version of the same decisions so a
// direct client write cannot bypass this layer — but the rules are deliberately not
// the whole policy, because a rule cannot express "validate the merged record",
// "resolve region from the site register" or "the approver may not be the
// requester".
//
// ── Two validators, no duplication ───────────────────────────────────────────
//
// validateAgainstSchema (or validateSealedRecord, where fields arrive encrypted)
// checks each field against the org's schema — requiredness, options, types,
// conditional visibility. validateCamera / validateFootageRequest check the
// relationships BETWEEN fields, which a field definition cannot express. Both are
// the same functions the forms and the domain tests use. Nothing here
// re-implements either.
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one: without it, importing this from a component that later gains
// 'use client' would pull the Admin SDK and its credentials path into the browser
// bundle.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One page of cameras.
 *
 * Bounded, like every query in this system. A large estate runs to a few thousand
 * cameras, so this is generous — but an unbounded read against a multi-tenant
 * collection is a cost incident waiting for the first large customer.
 */
const PAGE_LIMIT = 1000

/**
 * Footage requests are far fewer than cameras and are read as a work queue, so a
 * smaller page is right: the question is "what is waiting on me", and a thousand
 * rows is not an answer to it.
 */
const REQUEST_PAGE_LIMIT = 300

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

// ── Failures the caller is expected to handle ────────────────────────────────

export class CctvInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid CCTV record: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'CctvInvalid'
  }
}

export class CameraNotFound extends Error {
  readonly status = 404
  constructor(name: string) {
    super(`No camera named "${name}"`)
    this.name = 'CameraNotFound'
  }
}

export class FootageRequestNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No footage request ${id}`)
    this.name = 'FootageRequestNotFound'
  }
}

export class DuplicateCameraName extends Error {
  readonly status = 409
  constructor(name: string) {
    super(
      `A camera named "${name}" already exists. The name is the camera's identity, so two ` +
        `records cannot share one — and two cameras with one name make every footage request ` +
        `against it ambiguous.`,
    )
    this.name = 'DuplicateCameraName'
  }
}

/**
 * A refused status change or footage decision.
 *
 * Carries the machine-readable refusal alongside the message, so a caller can
 * branch on it without parsing prose.
 */
export class CctvTransitionRefused extends Error {
  readonly status = 409
  constructor(
    readonly refusal: string,
    message: string,
  ) {
    super(message)
    this.name = 'CctvTransitionRefused'
  }
}

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schemas ──────────────────────────────────────────────────────────────────

/**
 * The org's schema for one of this module's two records.
 *
 * ── Why there is a second fallback here ──────────────────────────────────────
 *
 * `getSchema` already falls back from the org's override to the shipped default in
 * DEFAULT_SCHEMAS. Registering CCTV_SCHEMA and CCTV_FOOTAGE_REQUEST_SCHEMA there is
 * the integration step for this module and packages/domain/src/schema-defaults.ts
 * is not ours to edit, so until that lands `getSchema` returns null and every page
 * here would render "no schema configured" for a module that ships one.
 *
 * So this falls back one level further, to the module's own shipped constant. That
 * is not a workaround around the schema engine — it is the SAME object that will be
 * registered, so the behaviour is identical before and after registration, and an
 * org override still wins over both.
 */
async function schemaFor(
  principal: Principal,
  moduleId: string,
  shipped: ModuleSchema,
): Promise<ModuleSchema> {
  return (await getSchema(principal, moduleId)) ?? shipped
}

export const getCctvSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, CCTV_MODULE_ID, CCTV_SCHEMA)

export const getFootageRequestSchema = (principal: Principal): Promise<ModuleSchema> =>
  schemaFor(principal, CCTV_FOOTAGE_REQUEST_MODULE_ID, CCTV_FOOTAGE_REQUEST_SCHEMA)

// ── Reads ────────────────────────────────────────────────────────────────────

export interface CameraListing {
  readonly cameras: readonly Camera[]
  /** The sites behind them, for labels and for the site picker. */
  readonly sites: readonly Site[]
  readonly schema: ModuleSchema
  /**
   * Today's date at each site, keyed by siteId.
   *
   * Not one date for the whole listing. Both "the check is overdue" and "the
   * footage has gone" are comparisons of calendar dates, and a UTC server
   * disagrees with a site in Asia/Kolkata about which day it is for five and a half
   * hours out of every twenty-four. The Clock port takes a timezone for exactly this
   * reason and offers no zero-argument variant.
   */
  readonly today: Readonly<Record<string, string>>
}

/**
 * Today at one site.
 *
 * An unrecognised timezone falls back to UTC rather than throwing. A typo in one
 * site's registry entry should cost that site an accurate date boundary, not take
 * the whole camera register down — which is what an uncaught Intl error inside a
 * due calculation would do.
 */
export function todayAtSite(site: Pick<Site, 'timeZone'>): string {
  const clock = createClock()
  try {
    return clock.today(site.timeZone)
  } catch {
    return clock.today('UTC')
  }
}

const todayBySite = (sites: readonly Site[]): Record<string, string> =>
  Object.fromEntries(sites.map((site) => [site.siteId, todayAtSite(site)]))

/**
 * Sites this caller may see cameras at.
 *
 * Derived from the site register and then narrowed by the CCTV permission
 * specifically. The two are not the same question: site reads are org-wide by
 * design, so "sites I can see" is wider than "sites whose cameras I may read".
 */
export async function cctvSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewCctv(principal, asTarget(site)))
}

/**
 * Cameras across every site the caller may reach.
 *
 * Fans out over an explicit accessible-site list rather than reading the whole
 * collection and filtering: a large estate runs to thousands of cameras, so the
 * query has to be the thing that narrows. The adapter chunks the `in` when the list
 * exceeds the datastore's cap — a Region Admin over a large region easily holds
 * more than 30 sites, and silently truncating there would hide a dark camera from
 * the person responsible for it.
 *
 * The per-row check afterwards is not redundant. It is what makes a widened query,
 * a stale denormalised region, or a future index change fail closed.
 */
export async function listCameras(principal: Principal): Promise<CameraListing> {
  const [sites, schema] = await Promise.all([cctvSites(principal), getCctvSchema(principal)])

  const today = todayBySite(sites)
  if (sites.length === 0) return { cameras: [], sites, schema, today }

  const page = await repoFor(principal).query<Camera>(CCTV_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    orderBy: [asc('name')],
    limit: PAGE_LIMIT,
  })

  const cameras = page.rows.filter((camera) => canViewCctv(principal, cameraTarget(camera)))
  return { cameras, sites, schema, today }
}

/**
 * One camera.
 *
 * A caller with no authority over it gets NotFound rather than Forbidden.
 * Confirming that CAM-014 exists to someone who may not read it leaks the shape of
 * another site's estate — and for a camera register that is a map of where the
 * blind spots are.
 */
export async function getCamera(principal: Principal, name: string): Promise<Camera> {
  const camera = await repoFor(principal).get<Camera>(CCTV_COLLECTION, name)
  if (!camera || camera.deletedAt !== null) throw new CameraNotFound(name)
  if (!canViewCctv(principal, cameraTarget(camera))) throw new CameraNotFound(name)
  return camera
}

// ── Turning submitted values into a camera ───────────────────────────────────

type Values = Readonly<Record<string, unknown>>

/** A submitted scalar as text, with blank meaning "not answered". */
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * A submitted number, or null when it was not answered.
 *
 * Blank is null rather than 0, deliberately. `Number('')` is 0, and a retention of
 * zero days would mean footage that never exists — a value nobody typed, arrived at
 * by coercion.
 */
const number = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Assemble the stored record from submitted values plus the site's placement.
 *
 * Fields that were not supplied become null rather than being left out: the
 * document then always has every field, which is what lets a query filter on one
 * and a rule read one without a "does it exist" dance. `undefined` would also be
 * rejected by the Firestore SDK.
 *
 * `status`, `reportedStatus`, `recording` and `checks` are NOT taken from the
 * submission. They are observation and workflow, not data entry, and a form that
 * could set them would let whoever created a camera declare it healthy in the same
 * action — the same reasoning as `status` in workflow.ts.
 */
function buildCamera(
  schema: ModuleSchema,
  values: Values,
  site: Pick<Site, 'siteId' | 'region' | 'entity'>,
  existing?: Camera,
): CameraInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const applicable = new Set(visibleFields(schema, merged).map((f) => f.key))

  /**
   * A value explicitly supplied wins; otherwise the stored one is kept, but only
   * while the schema still shows that field.
   *
   * The second half matters on an edit: a value stored against a field an org has
   * since hidden is stale rather than an assertion, and carrying it forward would
   * make a record's contents disagree with the form that produced it.
   */
  const pick = (key: string): unknown => {
    if (key in values) return values[key]
    if (!applicable.has(key)) return null
    return existing?.[key as keyof Camera] ?? null
  }

  return {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    // Stamped from the schema in force, because the values have just been validated
    // against it. Leaving an older version on a record whose contents were checked
    // against a newer schema is the version that lies about history.
    schemaVersion: schema.version,
    name: text(pick('name')) ?? '',
    cameraType: (text(pick('cameraType')) ?? '') as CameraType,
    make: text(pick('make')),
    model: text(pick('model')),
    locationDetail: text(pick('locationDetail')) ?? '',
    coverageArea: text(pick('coverageArea')) ?? '',
    recorderId: text(pick('recorderId')) ?? '',
    channel: text(pick('channel')),
    ipAddress: text(pick('ipAddress')),
    // Cast through `as number` only after validateCamera has had a chance to reject
    // a null: the type says a camera has a retention period, and a record without
    // one must not be written rather than being given a default nobody chose.
    retentionDays: number(pick('retentionDays')) as number,
    checkIntervalDays: number(pick('checkIntervalDays')) as number,
    commissionedOn: text(pick('commissionedOn')),
    notes: text(pick('notes')),
    status: existing?.status ?? 'in_service',
    // A brand-new camera has said nothing about itself yet. `unknown` rather than
    // `online`: claiming it is up would put a green number on a dashboard that
    // nobody verified. The reference made the same call for the same reason.
    reportedStatus: existing?.reportedStatus ?? 'unknown',
    recording: existing?.recording ?? 'unknown',
    checks: existing?.checks ?? [],
  }
}

/**
 * Run both validators over one submission.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be
 * required — the interaction validateAgainstSchema documents. Unknown keys are
 * passed through deliberately so a stale form after a schema change gets a
 * diagnosable message instead of quietly losing what somebody typed.
 */
function validateCameraSubmission(
  schema: ModuleSchema,
  values: Values,
  input: CameraInput,
): FieldError[] {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!known.has(key) || shown.has(key)) forSchema[key] = value
  }

  // validateSealedRecord rather than validateAgainstSchema, even though every
  // camera field is plain today: if an org ever marks a custom camera field
  // encrypted, this path keeps working instead of rejecting the ciphertext as the
  // wrong type. For an all-plain schema the two are equivalent.
  return [...validateSealedRecord(schema, forSchema), ...validateCamera(input)]
}

/** The site a camera is being placed at, or a field error explaining why not. */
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
          `"${siteId}" is not a site you can reach. A camera takes its region and entity from ` +
          `the site register, so it can only be placed at a site you administer.`,
      },
    }
  }
  return { site }
}

// ── Camera writes ────────────────────────────────────────────────────────────

/**
 * Register a camera.
 *
 * The name is the document id, which makes it the natural key: two records cannot
 * claim the same device, and a duplicate create FAILS rather than silently
 * overwriting the first — `create`, not `set`, is what guarantees that.
 *
 * This is also where the reference's one latent bug is closed. It enforced name
 * uniqueness on bulk import and not on hand-entry, so two `DVR-1`s could be created
 * by hand and every later import row referencing that name then failed as
 * ambiguous. Here uniqueness holds on every path, because there is only one path.
 */
export async function createCamera(
  principal: Principal,
  values: Values,
): Promise<{ id: string }> {
  const [sites, schema] = await Promise.all([cctvSites(principal), getCctvSchema(principal)])

  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new CctvInvalid([resolved.error])

  const input = buildCamera(schema, values, resolved.site)
  const errors = validateCameraSubmission(schema, values, input)
  if (errors.length > 0) throw new CctvInvalid(errors)

  const target = cameraTarget(input)
  if (!canCreateCamera(principal, target)) throw new ForbiddenError('create:cctv')

  const repo = repoFor(principal)
  const existing = await repo.get<Camera>(CCTV_COLLECTION, input.name)
  if (existing) throw new DuplicateCameraName(input.name)

  await repo.create<CameraInput>(CCTV_COLLECTION, input, input.name)
  return { id: input.name }
}

/**
 * Edit a camera.
 *
 * Validated as the MERGED record, not as the patch. A patch that only changes the
 * retention period never gets the rest checked, and a patch that clears a field
 * looks fine in isolation — both leave an invalid record in the store.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE:
 * checking only the incoming placement lets a scoped admin move another site's
 * camera into their own reach, and checking only the existing one lets them push a
 * camera out of anyone else's oversight.
 */
export async function updateCamera(
  principal: Principal,
  name: string,
  values: Values,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Camera>(CCTV_COLLECTION, name)
  if (!current || current.deletedAt !== null) throw new CameraNotFound(name)
  // Same reasoning as getCamera: no authority means it does not exist.
  if (!canViewCctv(principal, cameraTarget(current))) throw new CameraNotFound(name)

  const [sites, schema] = await Promise.all([cctvSites(principal), getCctvSchema(principal)])

  const resolved = resolveSite(sites, values['siteId'] ?? current.siteId)
  if ('error' in resolved) throw new CctvInvalid([resolved.error])

  // The name is the document id, so it cannot be edited — a changed name is a
  // different camera. Forcing it back means a stale or crafted form cannot make the
  // record's identity disagree with its id.
  const submitted = { ...values, name: current.name }
  const merged = buildCamera(schema, submitted, resolved.site, current)

  const errors = validateCameraSubmission(schema, submitted, merged)
  if (errors.length > 0) throw new CctvInvalid(errors)

  const existingTarget = cameraTarget(current)
  const incomingTarget = cameraTarget(merged)

  if (!canUpdateCamera(principal, existingTarget, incomingTarget)) {
    const moving =
      existingTarget.region !== incomingTarget.region ||
      existingTarget.entity !== incomingTarget.entity
    throw new ForbiddenError(
      moving
        ? `edit:cctv (moving a camera between ${existingTarget.region}/${existingTarget.entity} ` +
            `and ${incomingTarget.region}/${incomingTarget.entity} requires authority over both)`
        : 'edit:cctv',
    )
  }

  // status, reportedStatus, recording and checks move only through
  // recordHealthCheck and setCameraStatus, which is what keeps the check log
  // append-only and the repair cycle auditable.
  const {
    name: _name,
    status: _status,
    reportedStatus: _reported,
    recording: _recording,
    checks: _checks,
    ...patch
  } = merged
  await repo.update<Camera>(CCTV_COLLECTION, name, patch as Partial<Camera>)
}

/**
 * Record a physical check of a camera.
 *
 * The status consequence is computed by the domain (statusAfterHealthCheck), not
 * decided here: a fault raises `fault_reported`, a clean check returns the camera to
 * service. Putting that rule in the domain is what stops this handler and the next
 * caller from disagreeing about whether a wrongly-angled camera is still in service.
 *
 * The check log is append-only. Nothing in this module rewrites or removes a past
 * check — a history that can be edited is not evidence that an area was covered.
 */
export async function recordHealthCheck(
  principal: Principal,
  name: string,
  input: Partial<HealthCheckInput>,
): Promise<{ status: CameraStatus; statusChanged: boolean }> {
  const repo = repoFor(principal)
  const current = await repo.get<Camera>(CCTV_COLLECTION, name)
  if (!current || current.deletedAt !== null) throw new CameraNotFound(name)
  if (!canViewCctv(principal, cameraTarget(current))) throw new CameraNotFound(name)

  if (!canRecordHealthCheck(principal, cameraTarget(current))) {
    throw new ForbiddenError('edit:cctv')
  }

  const sites = await cctvSites(principal)
  const site = sites.find((s) => s.siteId === current.siteId)
  // Falling back to UTC rather than refusing: a camera whose site has gone missing
  // from the register still needs to be checkable, and the cost of the wrong
  // timezone is one day of boundary error on the future-date rule.
  const today = site ? todayAtSite(site) : todayAtSite({ timeZone: 'UTC' })

  const errors = validateHealthCheck(current, input, today)
  if (errors.length > 0) throw new CctvInvalid(errors)

  const clock = createClock()
  const { check, status } = applyHealthCheck(
    current,
    {
      checkedOn: (input.checkedOn ?? '').trim(),
      reportedStatus: (input.reportedStatus ?? '').trim(),
      recording: (input.recording ?? '').trim(),
      defects: input.defects ?? [],
      note: input.note ?? '',
    },
    principal.uid,
    clock.now(),
  )

  await repo.update<Camera>(CCTV_COLLECTION, name, {
    checks: [...current.checks, check],
    status,
    // The camera's headline status mirrors the latest check, so a list can be
    // filtered and sorted without reading every check log. The log remains the
    // record of how it got there.
    reportedStatus: check.reportedStatus,
    recording: check.recording,
  } as Partial<Camera>)

  return { status, statusChanged: status !== current.status }
}

/**
 * Move a camera along its repair cycle by hand.
 *
 * Separate from updateCamera because a status change is a workflow event, not a
 * field edit: it is what says a camera has gone to the contractor. Without it a
 * camera a check sent to `fault_reported` could only come back by being physically
 * re-checked, and a camera away for repair could never be marked as such.
 */
export async function setCameraStatus(
  principal: Principal,
  name: string,
  status: string,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Camera>(CCTV_COLLECTION, name)
  if (!current || current.deletedAt !== null) throw new CameraNotFound(name)
  if (!canViewCctv(principal, cameraTarget(current))) throw new CameraNotFound(name)

  const target = cameraTarget(current)

  // Decommissioning is held to the DELETE authority, not edit. Taking a camera out
  // of service removes coverage of an area, and `delete:cctv` is excluded from a
  // Site Admin's permissions for exactly that kind of decision. Everything else on
  // the repair cycle is an edit.
  const authorised =
    status === 'decommissioned'
      ? canDecommissionCamera(principal, target)
      : canUpdateCamera(principal, target, target)
  if (!authorised) {
    throw new ForbiddenError(status === 'decommissioned' ? 'delete:cctv' : 'edit:cctv')
  }

  const refusal = refuseCameraStatusChange(current.status, status)
  if (refusal) {
    throw new CctvTransitionRefused(refusal, CAMERA_STATUS_REFUSAL_MESSAGES[refusal])
  }
  // Narrowed by refuseCameraStatusChange, which returns 'unknown_to' otherwise.
  if (!isCameraStatus(status)) throw new CctvTransitionRefused('unknown_to', 'Unknown status')

  await repo.update<Camera>(CCTV_COLLECTION, name, { status } as Partial<Camera>)
}

/**
 * Remove a camera from the register. SOFT delete, always.
 *
 * The check history is exactly what someone asks for when they want to know whether
 * an area was covered on a given date, so the record stays and `deletedAt` is
 * stamped. `delete:cctv` is narrower than edit on purpose — a Site Admin holds
 * create and edit but not delete.
 */
export async function retireCamera(principal: Principal, name: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Camera>(CCTV_COLLECTION, name)
  if (!current || current.deletedAt !== null) throw new CameraNotFound(name)
  if (!canViewCctv(principal, cameraTarget(current))) throw new CameraNotFound(name)

  if (!canDecommissionCamera(principal, cameraTarget(current))) {
    throw new ForbiddenError('delete:cctv')
  }

  await repoFor(principal).softDelete(CCTV_COLLECTION, name)
}

// ── Footage requests ─────────────────────────────────────────────────────────

export interface FootageRequestListing {
  readonly requests: readonly FootageRequest[]
  readonly sites: readonly Site[]
  readonly schema: ModuleSchema
  readonly today: Readonly<Record<string, string>>
}

/**
 * Footage requests across every site the caller may reach.
 *
 * Ordered newest first: a request queue is read from the top, and the oldest
 * request in a disclosure log is the least likely to still be actionable — its
 * footage has had the longest to be overwritten.
 */
export async function listFootageRequests(
  principal: Principal,
): Promise<FootageRequestListing> {
  const [sites, schema] = await Promise.all([
    cctvSites(principal),
    getFootageRequestSchema(principal),
  ])

  const today = todayBySite(sites)
  if (sites.length === 0) return { requests: [], sites, schema, today }

  const page = await repoFor(principal).query<FootageRequest>(CCTV_FOOTAGE_REQUEST_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    orderBy: [asc('createdAt')],
    limit: REQUEST_PAGE_LIMIT,
  })

  const requests = page.rows.filter((r) => canViewCctv(principal, footageRequestTarget(r)))
  return { requests, sites, schema, today }
}

export async function getFootageRequest(
  principal: Principal,
  id: string,
): Promise<FootageRequest> {
  const request = await repoFor(principal).get<FootageRequest>(
    CCTV_FOOTAGE_REQUEST_COLLECTION,
    id,
  )
  if (!request || request.deletedAt !== null) throw new FootageRequestNotFound(id)
  if (!canViewCctv(principal, footageRequestTarget(request))) {
    throw new FootageRequestNotFound(id)
  }
  return request
}

/**
 * Raise a footage request against one camera.
 *
 * ── Why the camera comes from the route and not the form ─────────────────────
 *
 * A request is always raised from a camera's page, so the camera is not a form
 * field at all. The alternative was a picker over every camera in the estate, which
 * the schema engine cannot render dynamically — and a free-text camera name is how
 * a request ends up pointing at a camera that does not exist. It also matches how
 * these arise in practice: somebody knows which camera looks at the place.
 *
 * ── What the server owns ────────────────────────────────────────────────────
 *
 * The placement, the coverage area, the retention period, the status, and who
 * asked. A form that could set `status` would let a requester approve their own
 * request in the act of raising it; a form that could set `retentionDays` would let
 * it declare footage available that is not. Both come from the camera and the
 * session.
 */
export async function createFootageRequest(
  principal: Principal,
  cameraName: string,
  values: Values,
): Promise<{ id: string }> {
  const [camera, schema, sites] = await Promise.all([
    getCamera(principal, cameraName),
    getFootageRequestSchema(principal),
    cctvSites(principal),
  ])

  const target = cameraTarget(camera)
  if (!canRequestFootage(principal, target)) throw new ForbiddenError('create:cctv')

  const site = sites.find((s) => s.siteId === camera.siteId)
  const today = site ? todayAtSite(site) : todayAtSite({ timeZone: 'UTC' })

  const input: FootageRequestInput = {
    siteId: camera.siteId,
    region: camera.region,
    entity: camera.entity,
    schemaVersion: schema.version,
    cameraName: camera.name,
    coverageArea: camera.coverageArea,
    retentionDays: camera.retentionDays,
    purpose: text(values['purpose']) ?? '',
    // Arrives sealed. Kept as-is — the server must not attempt to read or normalise
    // an envelope string, and trimming one would corrupt it.
    justification: typeof values['justification'] === 'string' ? values['justification'] : '',
    releaseTo: typeof values['releaseTo'] === 'string' ? values['releaseTo'] : '',
    linkedRecordRef: text(values['linkedRecordRef']),
    footageFrom: text(values['footageFrom']) ?? '',
    footageTo: text(values['footageTo']) ?? '',
    timeWindowNote: text(values['timeWindowNote']),
    status: 'requested',
    requestedBy: principal.uid,
    decidedBy: null,
    decidedAt: null,
    decisions: [],
  }

  // validateSealedRecord, not validateAgainstSchema: `justification` and
  // `releaseTo` are envelope strings by the time they arrive. The full validator
  // would reject them as the wrong type, and skipping validation entirely would
  // leave the only check on the record one the caller controls. It also refuses a
  // sensitive field that arrived UNSEALED, which is the case that matters — a
  // client bug storing a justification in the clear in a system that reports itself
  // as encrypted.
  const errors = [
    ...validateSealedRecord(schema, {
      purpose: input.purpose,
      justification: input.justification,
      releaseTo: input.releaseTo,
      linkedRecordRef: input.linkedRecordRef ?? '',
      footageFrom: input.footageFrom,
      footageTo: input.footageTo,
      timeWindowNote: input.timeWindowNote ?? '',
    }),
    ...validateFootageRequest(input, camera, today),
  ]
  if (errors.length > 0) throw new CctvInvalid(errors)

  const created = await repoFor(principal).create<FootageRequestInput>(
    CCTV_FOOTAGE_REQUEST_COLLECTION,
    input,
  )
  return { id: created.id }
}

/**
 * Approve, refuse, release or withdraw a request.
 *
 * ── Why the refusal comes from the domain and not from here ──────────────────
 *
 * Two of the rules are not about the state machine at all: the approver may not be
 * the requester, and footage that has already been overwritten cannot be approved
 * or released. Both live in refuseFootageDecision, so this handler and any future
 * API client cannot disagree about them — and the separation-of-duties rule in
 * particular is the only control standing between a Site Admin and a disclosure
 * nobody else agreed to, because the permission vocabulary has no `approve` action.
 */
export async function decideFootageRequest(
  principal: Principal,
  id: string,
  to: string,
  reason: string | null,
): Promise<{ status: FootageRequestStatus }> {
  const repo = repoFor(principal)
  const current = await repo.get<FootageRequest>(CCTV_FOOTAGE_REQUEST_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new FootageRequestNotFound(id)
  if (!canViewCctv(principal, footageRequestTarget(current))) {
    throw new FootageRequestNotFound(id)
  }

  const target = footageRequestTarget(current)
  // Withdrawing is not a decision on somebody else's request — it is a requester
  // taking their own back, so it needs only the authority they already used to
  // raise it. Requiring `edit:cctv` here would stop the one person best placed to
  // tidy up.
  const authorised =
    to === 'withdrawn' && current.requestedBy === principal.uid
      ? canRequestFootage(principal, target)
      : canDecideFootageRequest(principal, target)
  if (!authorised) throw new ForbiddenError('edit:cctv')

  const sites = await cctvSites(principal)
  const site = sites.find((s) => s.siteId === current.siteId)
  const today = site ? todayAtSite(site) : todayAtSite({ timeZone: 'UTC' })

  const refusal = refuseFootageDecision(current, to, principal.uid, reason, today)
  if (refusal) throw new CctvTransitionRefused(refusal, FOOTAGE_DECISION_MESSAGES[refusal])
  if (!isFootageRequestStatus(to)) {
    throw new CctvTransitionRefused('unknown_to', FOOTAGE_DECISION_MESSAGES.unknown_to)
  }

  const clock = createClock()
  const patch = applyFootageDecision(current, to, principal.uid, clock.now(), reason, today)

  await repo.update<FootageRequest>(
    CCTV_FOOTAGE_REQUEST_COLLECTION,
    id,
    patch as Partial<FootageRequest>,
  )
  return { status: patch.status }
}
