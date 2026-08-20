import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  EQUIPMENT_COLLECTION,
  EQUIPMENT_MODULE_ID,
  EQUIPMENT_STATUSES,
  applyDefectReport,
  canCreateEquipment,
  canDeleteEquipment,
  canReportEquipmentDefect,
  canUpdateEquipment,
  canViewEquipment,
  dueState,
  equipmentTarget,
  generateQrToken,
  isEquipmentKind,
  isQrToken,
  isServiceable,
  qrTokenOf,
  tokenFromQrValue,
  validateAgainstSchema,
  validateDefectReport,
  validateEquipment,
  visibleFields,
  EQUIPMENT_STATUS_LABELS,
  type CalendarDate,
  type DefectReportInput,
  type EquipmentAsset,
  type EquipmentInput,
  type EquipmentKind,
  type EquipmentStatus,
  type FieldError,
  type ModuleSchema,
  type Principal,
  type PublicQrView,
  type RecordTarget,
  type Site,
} from '@weehs/domain'
import { asc, isIn, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side equipment reads and writes.
//
// ── This file is the gate, the rules are defence in depth ────────────────────
//
// Every authority decision is made here, with can() and the domain's authority
// helpers. rules/40-equipment.rules repeats the coarse version of the same
// decisions so a direct client write cannot bypass this layer — but the rules are
// deliberately not the whole policy (see rules/10-helpers.rules), because a rule
// cannot express "validate the merged record" or "resolve region from the site
// register".
//
// ── Two validators, no duplication ───────────────────────────────────────────
//
// validateAgainstSchema checks each field against the org's `equipment` schema —
// requiredness, options, types, conditional visibility. validateEquipment checks
// the relationships BETWEEN fields, which a field definition cannot express. Both
// are the same functions the form and the domain tests use. Nothing here
// re-implements either.
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one: without it, importing this from a component that later gains
// 'use client' would pull the Admin SDK and its credentials path into the browser
// bundle.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One page of assets.
 *
 * Bounded, like every query in this system. An estate of a few thousand
 * extinguishers is normal, so this is generous — but an unbounded read against a
 * multi-tenant collection is a cost incident waiting for the first large customer.
 */
const PAGE_LIMIT = 1000

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

// ── Failures the caller is expected to handle ────────────────────────────────

export class EquipmentInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid equipment record: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'EquipmentInvalid'
  }
}

export class EquipmentNotFound extends Error {
  readonly status = 404
  constructor(serialNo: string) {
    super(`No equipment with serial number "${serialNo}"`)
    this.name = 'EquipmentNotFound'
  }
}

export class DuplicateSerialNo extends Error {
  readonly status = 409
  constructor(serialNo: string) {
    super(
      `An asset with serial number "${serialNo}" already exists. The serial number is the ` +
        `asset's identity, so two records cannot share one.`,
    )
    this.name = 'DuplicateSerialNo'
  }
}

export class SchemaMissing extends Error {
  readonly status = 500
  constructor() {
    super('The equipment schema could not be loaded, so no form can be rendered or validated.')
    this.name = 'SchemaMissing'
  }
}

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schema ───────────────────────────────────────────────────────────────────

/**
 * The org's equipment schema.
 *
 * Loaded through getSchema so an org that has customised its fields gets its own
 * version, and one that never opened Organization Settings gets the shipped
 * default. The pages render it with SchemaForm; the writes below validate against
 * it. There is no second definition of the form anywhere in this module.
 */
export async function getEquipmentSchema(principal: Principal): Promise<ModuleSchema> {
  const schema = await getSchema(principal, EQUIPMENT_MODULE_ID)
  if (!schema) throw new SchemaMissing()
  return schema
}

// ── Reads ────────────────────────────────────────────────────────────────────

export interface EquipmentListing {
  readonly assets: readonly EquipmentAsset[]
  /** The sites behind them, for labels and for the site picker. */
  readonly sites: readonly Site[]
  readonly schema: ModuleSchema
  /**
   * Today's date at each site, keyed by siteId.
   *
   * Not one date for the whole listing. "Overdue" is a comparison of two calendar
   * dates, and a server in UTC disagrees with a site in Asia/Kolkata about which
   * day it is for five and a half hours out of every twenty-four — so a refill due
   * today would read as overdue from 18:30 the previous evening. The Clock port
   * takes a timezone for exactly this reason and offers no zero-argument variant.
   */
  readonly today: Readonly<Record<string, CalendarDate>>
}

/**
 * Today at one site.
 *
 * An unrecognised timezone falls back to UTC rather than throwing. A typo in one
 * site's registry entry should cost that site an accurate date boundary, not take
 * the whole equipment list down — which is what an uncaught Intl error inside a
 * due calculation would do.
 */
export function todayAtSite(site: Pick<Site, 'timeZone'>): CalendarDate {
  const clock = createClock()
  try {
    return clock.today(site.timeZone)
  } catch {
    return clock.today('UTC')
  }
}

const todayBySite = (sites: readonly Site[]): Record<string, CalendarDate> =>
  Object.fromEntries(sites.map((site) => [site.siteId, todayAtSite(site)]))

/**
 * Sites this caller may see equipment at.
 *
 * Derived from the site register (see listAccessibleSites for why that is read
 * whole) and then narrowed by the equipment permission specifically. The two are
 * not the same question: site reads are org-wide by design, so "sites I can see"
 * is wider than "sites whose equipment I may read".
 */
export async function equipmentSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewEquipment(principal, asTarget(site)))
}

/**
 * Assets across every site the caller may reach.
 *
 * Fans out over an explicit accessible-site list rather than reading the whole
 * collection and filtering: equipment runs to thousands of rows per tenant, so
 * the query has to be the thing that narrows. The adapter chunks the `in` when the
 * list exceeds the datastore's cap — a Region Admin over a large region easily
 * holds more than 30 sites, and silently truncating there would hide an overdue
 * extinguisher from the person responsible for it.
 *
 * The per-row check afterwards is not redundant. It is what makes a widened query,
 * a stale denormalised region, or a future index change fail closed.
 */
export async function listEquipment(principal: Principal): Promise<EquipmentListing> {
  const [sites, schema] = await Promise.all([
    equipmentSites(principal),
    getEquipmentSchema(principal),
  ])

  const today = todayBySite(sites)
  if (sites.length === 0) return { assets: [], sites, schema, today }

  const page = await repoFor(principal).query<EquipmentAsset>(EQUIPMENT_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    orderBy: [asc('serialNo')],
    limit: PAGE_LIMIT,
  })

  const assets = page.rows.filter((asset) =>
    canViewEquipment(principal, equipmentTarget(asset)),
  )

  return { assets, sites, schema, today }
}

/**
 * One asset.
 *
 * A caller with no authority over it gets NotFound rather than Forbidden.
 * Confirming that serial FE-0042 exists to someone who may not read it leaks the
 * shape of another site's estate, and the distinction is useless to them anyway.
 */
export async function getEquipment(
  principal: Principal,
  serialNo: string,
): Promise<EquipmentAsset> {
  const asset = await repoFor(principal).get<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo)
  if (!asset || asset.deletedAt !== null) throw new EquipmentNotFound(serialNo)
  if (!canViewEquipment(principal, equipmentTarget(asset))) throw new EquipmentNotFound(serialNo)
  return asset
}

// ── Turning submitted values into a record ───────────────────────────────────

type Values = Readonly<Record<string, unknown>>

/** A submitted scalar as text, with blank meaning "not answered". */
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Assemble the stored record from submitted values plus the site's placement.
 *
 * Fields that were not supplied become null rather than being left out: the
 * document then always has every field, which is what lets a query filter on one
 * and a rule read one without a "does it exist" dance. `undefined` would also be
 * rejected by the Firestore SDK.
 *
 * ── Two kinds of "not applicable", handled differently ───────────────────────
 *
 * A value EXPLICITLY SUPPLIED for a field the kind does not have is kept, so
 * validateEquipment can refuse the record. Dropping it would store a record whose
 * kind and content disagreed while telling the caller their value was saved.
 *
 * A value already STORED on a field the kind no longer has is dropped. Changing an
 * extinguisher's kind to AED must not fail with "Capacity does not apply" over a
 * value the user never touched and can no longer see — the stored capacity is now
 * stale, not an assertion. Applicability comes from the schema's own visibility
 * rules, so there is one definition of it rather than two.
 */
function buildInput(
  schema: ModuleSchema,
  values: Values,
  site: Pick<Site, 'siteId' | 'region' | 'entity'>,
  existing?: EquipmentAsset,
): EquipmentInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const applicable = new Set(visibleFields(schema, merged).map((f) => f.key))

  const pick = (key: string): string | null => {
    if (key in values) return text(values[key])
    if (!applicable.has(key)) return null
    const stored = existing?.[key as keyof EquipmentAsset]
    return typeof stored === 'string' && stored !== '' ? stored : null
  }

  const serialNo = pick('serialNo') ?? ''

  return {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    // Stamped from the schema in force, because the values have just been
    // validated against it. Leaving an older version on a record whose contents
    // were checked against a newer schema is the version that lies about history.
    schemaVersion: schema.version,
    kind: (pick('kind') ?? '') as EquipmentKind,
    serialNo,
    locationDetail: pick('locationDetail') ?? '',
    extinguisherType: pick('extinguisherType'),
    capacity: pick('capacity'),
    fasDeviceType: pick('fasDeviceType'),
    dateOfDeployment: pick('dateOfDeployment'),
    dateOfNextRefill: pick('dateOfNextRefill'),
    dateOfNextHPT: pick('dateOfNextHPT'),
    dateOfNextService: pick('dateOfNextService'),
    status: existing?.status ?? 'active',
    defects: existing?.defects ?? [],
  }
}

/**
 * Run both validators over one submission.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be
 * required — the interaction validateAgainstSchema documents. The cross-field
 * checks then run over the assembled record.
 */
function validate(schema: ModuleSchema, values: Values, input: EquipmentInput): FieldError[] {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    // An unknown key is passed through deliberately: validateAgainstSchema
    // reports it, which is how a stale form after a schema change gets a
    // diagnosable message instead of quietly losing what someone typed.
    if (!known.has(key) || shown.has(key)) forSchema[key] = value
  }

  return [...validateAgainstSchema(schema, forSchema), ...validateEquipment(input)]
}

/** The site an asset is being placed at, or a field error explaining why not. */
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
          `"${siteId}" is not a site you can reach. An asset takes its region and entity from ` +
          `the site register, so it can only be placed at a site you administer.`,
      },
    }
  }
  return { site }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Register an asset.
 *
 * The serial number is the document id, which makes it the natural key: two
 * records cannot claim the same physical cylinder, and a duplicate create FAILS
 * rather than silently overwriting the first — `create`, not `set`, is what
 * guarantees that. Same decision as the site code in createSite.
 */
export async function createEquipment(
  principal: Principal,
  values: Values,
): Promise<{ id: string }> {
  const [sites, schema] = await Promise.all([
    equipmentSites(principal),
    getEquipmentSchema(principal),
  ])

  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new EquipmentInvalid([resolved.error])

  const input = buildInput(schema, values, resolved.site)
  const errors = validate(schema, values, input)
  if (errors.length > 0) throw new EquipmentInvalid(errors)

  const target = equipmentTarget(input)
  if (!canCreateEquipment(principal, target)) throw new ForbiddenError('create:equipment')

  const repo = repoFor(principal)
  const existing = await repo.get<EquipmentAsset>(EQUIPMENT_COLLECTION, input.serialNo)
  if (existing) throw new DuplicateSerialNo(input.serialNo)

  await repo.create<EquipmentInput>(EQUIPMENT_COLLECTION, input, input.serialNo)

  // ── The tag is minted here, at creation, and not at print time ─────────────
  //
  // An asset with no token cannot be labelled, and the print sheet is a bulk
  // READ over a selection. Minting lazily there would turn rendering a print
  // preview into a write per selected asset — which can partially fail halfway
  // through five hundred labels, and which an Employee (view:equipment only)
  // could not perform at all, so the one person most likely to be sent to print
  // labels would be the one who cannot.
  //
  // Failure is swallowed on purpose. The asset is the record; the tag is derived
  // from it. Refusing the create because a second write failed would leave the
  // caller told "nothing was saved" about an asset that exists, and the QR page
  // heals a missing tag with the same idempotent call.
  try {
    await issueQrToken(principal, input.serialNo)
  } catch {
    // Surfaced on /equipment/qr as "needs a tag", which is actionable there.
  }

  return { id: input.serialNo }
}

/**
 * Edit an asset.
 *
 * Validated as the MERGED record, not as the patch. A patch that only changes the
 * refill date never gets its kind coherence checked, and a patch that clears a
 * field looks fine in isolation — both leave an invalid record in the store.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE, for
 * the same reason as canUpdateSite: checking only the incoming placement lets a
 * scoped admin move another site's asset into their own reach, and checking only
 * the existing one lets them push an asset out of anyone else's oversight.
 */
export async function updateEquipment(
  principal: Principal,
  serialNo: string,
  values: Values,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo)
  if (!current || current.deletedAt !== null) throw new EquipmentNotFound(serialNo)
  // Same reasoning as getEquipment: no authority means it does not exist.
  if (!canViewEquipment(principal, equipmentTarget(current))) {
    throw new EquipmentNotFound(serialNo)
  }

  const [sites, schema] = await Promise.all([
    equipmentSites(principal),
    getEquipmentSchema(principal),
  ])

  const resolved = resolveSite(sites, values['siteId'] ?? current.siteId)
  if ('error' in resolved) throw new EquipmentInvalid([resolved.error])

  // The serial number is the document id, so it cannot be edited — a changed
  // serial is a different asset. Forcing it back means a stale or crafted form
  // cannot make the record's identity disagree with its id.
  const merged = buildInput(
    schema,
    { ...values, serialNo: current.serialNo },
    resolved.site,
    current,
  )

  const errors = validate(schema, { ...values, serialNo: current.serialNo }, merged)
  if (errors.length > 0) throw new EquipmentInvalid(errors)

  const existingTarget = equipmentTarget(current)
  const incomingTarget = equipmentTarget(merged)

  if (!canUpdateEquipment(principal, existingTarget, incomingTarget)) {
    const moving =
      existingTarget.region !== incomingTarget.region ||
      existingTarget.entity !== incomingTarget.entity
    throw new ForbiddenError(
      moving
        ? `edit:equipment (moving an asset between ${existingTarget.region}/${existingTarget.entity} ` +
            `and ${incomingTarget.region}/${incomingTarget.entity} requires authority over both)`
        : 'edit:equipment',
    )
  }

  // status and defects are not editable through this path: they move only through
  // reportDefect and setEquipmentStatus, which is what keeps the defect log
  // append-only and the refill pipeline auditable.
  const { serialNo: _id, status: _status, defects: _defects, ...patch } = merged
  await repo.update<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo, patch as Partial<EquipmentAsset>)
}

/**
 * Report a defect against an asset.
 *
 * The status consequence is computed by the domain (statusAfterDefect), not
 * decided here: a refill-triggering fault sends the asset to `to_be_refilled`, a
 * physical one leaves it in service. Putting that rule in the domain is what stops
 * this route handler and the next caller from disagreeing about whether 'Empty'
 * takes an extinguisher out of service.
 *
 * The defect log is append-only. Nothing in this module rewrites or removes a past
 * report — a defect history that can be edited is not evidence of anything.
 */
export async function reportDefect(
  principal: Principal,
  serialNo: string,
  report: Partial<DefectReportInput>,
): Promise<{ status: EquipmentStatus; statusChanged: boolean }> {
  const repo = repoFor(principal)
  const current = await repo.get<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo)
  if (!current || current.deletedAt !== null) throw new EquipmentNotFound(serialNo)
  if (!canViewEquipment(principal, equipmentTarget(current))) {
    throw new EquipmentNotFound(serialNo)
  }

  if (!canReportEquipmentDefect(principal, equipmentTarget(current))) {
    throw new ForbiddenError('edit:equipment')
  }

  const errors = validateDefectReport(current.kind, report, current.status)
  if (errors.length > 0) throw new EquipmentInvalid(errors)

  const clock = createClock()
  const { defect, status } = applyDefectReport(
    current,
    { code: (report.code ?? '').trim(), note: report.note ?? '' },
    principal.uid,
    clock.now(),
  )

  await repo.update<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo, {
    defects: [...current.defects, defect],
    status,
  } as Partial<EquipmentAsset>)

  return { status, statusChanged: status !== current.status }
}

/**
 * Move an asset along the service pipeline.
 *
 * Separate from updateEquipment because a status change is a workflow event, not
 * a field edit: it is what says a cylinder has gone to the contractor and come
 * back. Without it an asset that a defect sent to `to_be_refilled` could never
 * return to service, and the refill queue would only ever grow.
 */
export async function setEquipmentStatus(
  principal: Principal,
  serialNo: string,
  status: string,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo)
  if (!current || current.deletedAt !== null) throw new EquipmentNotFound(serialNo)
  if (!canViewEquipment(principal, equipmentTarget(current))) {
    throw new EquipmentNotFound(serialNo)
  }

  if (!(EQUIPMENT_STATUSES as readonly string[]).includes(status)) {
    throw new EquipmentInvalid([
      { field: 'status', message: `Status must be one of: ${EQUIPMENT_STATUSES.join(', ')}` },
    ])
  }

  const target = equipmentTarget(current)
  if (!canUpdateEquipment(principal, target, target)) {
    throw new ForbiddenError('edit:equipment')
  }

  await repo.update<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo, {
    status: status as EquipmentStatus,
  } as Partial<EquipmentAsset>)
}

/**
 * Remove an asset from the register. SOFT delete, always.
 *
 * A retired extinguisher's defect history is exactly what an auditor asks for, so
 * the record stays and `deletedAt` is stamped. `delete:equipment` is narrower than
 * edit on purpose — a Site Admin holds create and edit but not delete, so taking an
 * asset off the register is a decision for the wider-scoped admins.
 */
export async function retireEquipment(principal: Principal, serialNo: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<EquipmentAsset>(EQUIPMENT_COLLECTION, serialNo)
  if (!current || current.deletedAt !== null) throw new EquipmentNotFound(serialNo)
  if (!canViewEquipment(principal, equipmentTarget(current))) {
    throw new EquipmentNotFound(serialNo)
  }

  if (!canDeleteEquipment(principal, equipmentTarget(current))) {
    throw new ForbiddenError('delete:equipment')
  }

  await repo.softDelete(EQUIPMENT_COLLECTION, serialNo)
}

// ─────────────────────────────────────────────────────────────────────────────
// QR asset tags
//
// ── Who may scan, and what they get ──────────────────────────────────────────
//
// A QR code on a wall is readable by anyone who walks past it. The two options
// were: require sign-in, or answer anonymously with a deliberately minimal
// projection. This layer does the SECOND, and the reasoning is that the first
// option defeats the feature: the people who most need a scan to work are the
// refill contractor and the agency cleaner — a phone, no account, and no
// prospect of getting one before the job is done. A tag that answers "sign in"
// to them is a tag nobody uses, and the estate goes back to a clipboard.
//
// What makes that safe is the shape of the answer, not the identity of the
// caller. `resolveQrScan` returns `PublicQrView` — serial, kind, where in the
// building, in service or not, and the service clocks. It never returns the
// document. No org id, no site id, no region or entity (those are the inputs to
// every authorization decision in the platform), no defect log ("empty since
// March" on a public page is a list of which extinguishers do not work), no
// custom schema fields, no audit trail. Because the projection is assembled
// field by field into a closed interface, adding a field to the stored record
// cannot widen it.
//
// A SIGNED-IN caller with authority over the asset gets the full record through
// the ordinary `getEquipment` path, with the ordinary checks. The scan page asks
// for that first and falls back to the projection.
//
// The other half of the guarantee is the token. It is 100 bits from a CSPRNG
// precisely so that the anonymous route cannot be walked: with a sequential id,
// or the serial number, one photographed label would let anyone enumerate every
// asset on the estate, and the minimal projection would leak in bulk what it is
// safe to leak one at a time to someone already standing in front of the thing.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The token → asset index. A ROOT collection, deliberately outside
 * `organizations/{orgId}`.
 *
 * ── Why it cannot live under the tenant ──────────────────────────────────────
 *
 * An anonymous scan arrives with a token and nothing else — no session, no org.
 * So the lookup that finds the tenant cannot itself be inside a tenant. Encoding
 * the org into the token was the alternative and it fails the requirement that
 * makes this feature adoptable: a label an organisation already printed carries
 * an arbitrary string that cannot be made to contain our org id. See
 * `tokenFromQrValue`.
 *
 * ── Why it holds a pointer and nothing else ──────────────────────────────────
 *
 * `{ orgId, serialNo, issuedAt, issuedBy }`. No safety data crosses the tenant
 * boundary; the record itself is still read through the org-scoped path. If this
 * collection were ever exposed, the worst it yields is that a token exists — and
 * `rules/41-qr.rules` denies every client read of it anyway, because a LIST over
 * this collection would hand over the whole estate in one query, which is exactly
 * what the unguessable token exists to prevent.
 */
const QR_TAG_COLLECTION = 'qrTags'

interface QrTag {
  readonly orgId: string
  readonly serialNo: string
  readonly issuedAt: string
  readonly issuedBy: string
}

/** Where a token points. Server-side only — `orgId` is never sent to a client. */
export interface QrTarget {
  readonly orgId: string
  readonly serialNo: string
}

export class QrTokenTaken extends Error {
  readonly status = 409
  constructor(token: string) {
    super(
      `The code "${token}" is already on another asset. A tag has to resolve to exactly one ` +
        `asset, or two labels lead to the same page and one of them is lying.`,
    )
    this.name = 'QrTokenTaken'
  }
}

/**
 * Direct document references for the tag index.
 *
 * ── Why this bypasses the Repository port ────────────────────────────────────
 *
 * The port binds one tenant when the repository is constructed, so that "a query
 * that forgot its orgId" is unrepresentable — the single most valuable decision
 * in that file. A token→tenant map is the one thing that decision makes
 * impossible to express, because it exists precisely to answer "which tenant" for
 * a caller who does not have one.
 *
 * So the seam is here, confined to this handful of functions, rather than by
 * widening the port for every caller. `getServerFirebase` is the app's declared
 * composition root and hands back the client; no vendor SDK is imported here.
 */
const qrTagRef = (token: string) =>
  getServerFirebase().db.collection(QR_TAG_COLLECTION).doc(token)

const equipmentDocRef = (orgId: string, serialNo: string) =>
  getServerFirebase().db.doc(`organizations/${orgId}/${EQUIPMENT_COLLECTION}/${serialNo}`)

/**
 * How many fresh tokens to try before giving up.
 *
 * A collision at 100 bits is not a thing that happens; the loop exists because a
 * SILENT collision would be catastrophic — two assets sharing a tag — and five
 * cheap retries are the difference between "cannot happen" and "cannot happen
 * unnoticed".
 */
const QR_MINT_ATTEMPTS = 5

/**
 * The token on this asset, minting one if it has none. Idempotent.
 *
 * Called at creation and again from the print page's backfill, which is the same
 * code both times on purpose: a second call on a tagged asset returns the tag it
 * already has rather than minting a second one. Two tokens for one asset means
 * two labels on the wall, one of which stops resolving the moment the record is
 * rewritten — a technician scanning the dead one concludes the asset is not on
 * the system.
 *
 * Requires `edit:equipment`: issuing a tag writes to the asset, and it is the act
 * that decides which physical label is authoritative for it.
 */
export async function issueQrToken(principal: Principal, serialNo: string): Promise<string> {
  const asset = await getEquipment(principal, serialNo)
  const target = equipmentTarget(asset)
  if (!canUpdateEquipment(principal, target, target)) throw new ForbiddenError('edit:equipment')

  const existing = qrTokenOf(asset)
  if (existing) return existing

  const clock = createClock()

  for (let attempt = 0; attempt < QR_MINT_ATTEMPTS; attempt += 1) {
    const token = generateQrToken()

    // One transaction over BOTH documents. Claiming the index and stamping the
    // asset are one fact — if the two can drift, either a printed label resolves
    // to nothing or a token is claimed for an asset that never carried it.
    const claimed = await getServerFirebase().db.runTransaction(async (tx) => {
      const assetRef = equipmentDocRef(principal.orgId, serialNo)
      const tagRef = qrTagRef(token)
      // Firestore requires every read to precede the first write in a transaction.
      const [assetSnap, tagSnap] = await Promise.all([tx.get(assetRef), tx.get(tagRef)])

      if (!assetSnap.exists) throw new EquipmentNotFound(serialNo)

      // A concurrent call — a double-clicked backfill — already minted one. Its
      // token is the answer, not a second one.
      const already = qrTokenOf(assetSnap.data())
      if (already) return already

      if (tagSnap.exists) return null // taken; try a different token

      const at = new Date(clock.now()).toISOString()
      tx.set(tagRef, {
        orgId: principal.orgId,
        serialNo,
        issuedAt: at,
        issuedBy: principal.uid,
      } satisfies QrTag)
      tx.update(assetRef, { qrToken: token, updatedAt: at, updatedBy: principal.uid })
      return token
    })

    if (claimed !== null) return claimed
  }

  throw new Error(
    `Could not issue a QR tag for "${serialNo}": ${QR_MINT_ATTEMPTS} generated tokens were ` +
      `already in use. That is statistically impossible at this token length, so treat it as a ` +
      `fault in token generation rather than as bad luck.`,
  )
}

/**
 * Adopt a label the organisation has ALREADY printed and stuck on the asset.
 *
 * Sites arrive with hundreds of existing stickers and "reprint them all before
 * you can use this" is not a migration anyone accepts. The pasted value may be a
 * full URL from the old system or the bare code underneath it; `tokenFromQrValue`
 * decides what is usable.
 *
 * Refuses a code another asset already holds, rather than moving it: a tag that
 * resolves to two assets is worse than no tag, because both scans look like they
 * worked.
 */
export async function adoptQrToken(
  principal: Principal,
  serialNo: string,
  qrValue: string,
): Promise<string> {
  const asset = await getEquipment(principal, serialNo)
  const target = equipmentTarget(asset)
  if (!canUpdateEquipment(principal, target, target)) throw new ForbiddenError('edit:equipment')

  const token = tokenFromQrValue(qrValue)
  if (token === '') {
    throw new EquipmentInvalid([
      {
        field: 'qrValue',
        message:
          'That is not a code this can adopt. Paste the whole URL the existing label scans to, ' +
          'or just the code printed under it — letters, digits and - . _ ~ only, at least four ' +
          'characters. A bare web address with no path carries no code.',
      },
    ])
  }

  const clock = createClock()

  await getServerFirebase().db.runTransaction(async (tx) => {
    const assetRef = equipmentDocRef(principal.orgId, serialNo)
    const tagRef = qrTagRef(token)
    const [assetSnap, tagSnap] = await Promise.all([tx.get(assetRef), tx.get(tagRef)])

    if (!assetSnap.exists) throw new EquipmentNotFound(serialNo)

    if (tagSnap.exists) {
      const held = tagSnap.data() as Partial<QrTag> | undefined
      const mine = held?.orgId === principal.orgId && held?.serialNo === serialNo
      // Re-adopting our own code is a no-op, not a conflict — someone scanning the
      // same sticker twice should not be told it is taken by itself.
      if (!mine) throw new QrTokenTaken(token)
    }

    const at = new Date(clock.now()).toISOString()
    tx.set(tagRef, {
      orgId: principal.orgId,
      serialNo,
      issuedAt: at,
      issuedBy: principal.uid,
    } satisfies QrTag)
    tx.update(assetRef, { qrToken: token, updatedAt: at, updatedBy: principal.uid })

    // The system-minted tag this asset used to carry now describes a label that is
    // not on it. Left behind, a scan of the printed sheet in someone's drawer
    // would still resolve — so the index must not outlive the label it describes.
    const previous = qrTokenOf(assetSnap.data())
    if (previous && previous !== token) tx.delete(qrTagRef(previous))
  })

  return token
}

/** Where a token points, or null. Never handed to a client — see QrTarget. */
export async function resolveQrTag(token: string): Promise<QrTarget | null> {
  // Shape-checked before it becomes a document id, so a crafted path segment
  // cannot address something other than a tag.
  if (!isQrToken(token)) return null

  const snap = await qrTagRef(token).get()
  if (!snap.exists) return null

  const tag = snap.data() as Partial<QrTag> | undefined
  if (typeof tag?.orgId !== 'string' || typeof tag.serialNo !== 'string') return null
  return { orgId: tag.orgId, serialNo: tag.serialNo }
}

/**
 * The site's timezone, for judging the service clocks.
 *
 * The ONLY field taken from the site register on the anonymous path — a timezone
 * is not information about the estate. `todayAtSite` already falls back to UTC on
 * a bad zone; this falls back the same way when the site is unreadable, because a
 * missing site should cost the scan an accurate date boundary, not the whole page.
 */
async function scanTimeZone(orgId: string, siteId: unknown): Promise<string> {
  if (typeof siteId !== 'string' || siteId === '') return 'UTC'
  try {
    const snap = await getServerFirebase().db.doc(`organizations/${orgId}/sites/${siteId}`).get()
    const zone = (snap.data() as { timeZone?: unknown } | undefined)?.timeZone
    return typeof zone === 'string' && zone !== '' ? zone : 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Today's date where an asset stands.
 *
 * One document read, unlike `equipmentSites`, which fetches the caller's whole
 * accessible register. A single-asset page needs one timezone, and scanning the
 * register to find it is the sort of cost that only shows up under a large tenant.
 */
export async function todayForAsset(
  orgId: string,
  asset: Pick<EquipmentAsset, 'siteId'>,
): Promise<CalendarDate> {
  return todayAtSite({ timeZone: await scanTimeZone(orgId, asset.siteId) })
}

/**
 * Resolve a scanned token to the PUBLIC view of the asset. No principal.
 *
 * This is the only unauthenticated read in the module. Every field of the result
 * is written out by hand below; nothing is spread from the document.
 */
export async function resolveQrScan(token: string): Promise<PublicQrView | null> {
  const tag = await resolveQrTag(token)
  if (!tag) return null

  const snap = await equipmentDocRef(tag.orgId, tag.serialNo).get()
  if (!snap.exists) return null

  const asset = snap.data() as Partial<EquipmentAsset> | undefined
  if (!asset) return null

  // A retired asset answers as if the tag were unknown. Its label is on a
  // cylinder that has left the building, and "this extinguisher is out of
  // service for good" is not something to publish to whoever finds the sticker.
  if (asset.deletedAt !== null && asset.deletedAt !== undefined) return null

  // The index is a hint; the ASSET decides which token it carries. An entry left
  // behind by a relabelling would otherwise keep resolving, and the old sticker
  // in someone's drawer would look live.
  if (qrTokenOf(asset) !== token) return null

  const timeZone = await scanTimeZone(tag.orgId, asset.siteId)
  const today = todayAtSite({ timeZone })

  const kind = asset.kind
  const status = asset.status

  return {
    token,
    serialNo: typeof asset.serialNo === 'string' ? asset.serialNo : tag.serialNo,
    kind: isEquipmentKind(kind) ? kind : 'Emergency equipment',
    locationDetail: typeof asset.locationDetail === 'string' ? asset.locationDetail : '',
    statusLabel:
      status !== undefined ? (EQUIPMENT_STATUS_LABELS[status] ?? String(status)) : 'Unknown',
    inService: status !== undefined && isServiceable(status),
    due: dueState(
      {
        kind: isEquipmentKind(kind) ? kind : ('' as EquipmentKind),
        dateOfNextRefill: asset.dateOfNextRefill ?? null,
        dateOfNextHPT: asset.dateOfNextHPT ?? null,
        dateOfNextService: asset.dateOfNextService ?? null,
      },
      today,
    ),
    today,
  }
}
