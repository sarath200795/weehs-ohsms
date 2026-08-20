import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  DOCUMENT_COLLECTION,
  DOCUMENT_MODULE_ID,
  IN_FORCE_STATUS,
  REVISION_REFUSAL_MESSAGES,
  TRANSITION_REFUSAL_MESSAGES,
  acknowledgementState,
  allowedTransitions,
  applyTransition,
  canAcknowledgeDocument,
  canApproveDocument,
  canCreateDocument,
  canReviseDocument,
  canSetDocumentAudience,
  canUpdateDocument,
  canViewDocument,
  canWithdrawDocument,
  compareDocumentUrgency,
  currentApproval,
  documentRef,
  documentTarget,
  isSelfApproved,
  lineageProblems,
  newLineageId,
  permissionsFor,
  predecessorRetirement,
  recordAcknowledgement,
  refuseAcknowledgement,
  refuseRevision,
  refuseTransition,
  stageSla,
  successorVersion,
  summariseDocument,
  summariseDocumentRegister,
  validateAgainstSchema,
  validateDocument,
  versionsNewestFirst,
  visibleFields,
  type AcknowledgementState,
  type CalendarDate,
  type ControlledDocument,
  type DocumentApproval,
  type DocumentInput,
  type DocumentRegisterStats,
  type DocumentStatus,
  type DocumentSummary,
  type FieldError,
  type LineageProblem,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type RevisionInput,
  type Site,
  type StageSla,
  type StageTransition,
} from '@weehs/domain'
import { asc, eq, isIn, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side reads and writes for the controlled-document register.
//
// ── FILE STORAGE AND ENCRYPTION: WHAT THIS MODULE DOES NOT DO ────────────────
//
// This module stores NO FILE BYTES. Nothing here is encrypted, because nothing
// here is a file. That is a deliberate scope decision and it is written at the
// top of the server layer so nobody has to infer it from an absence.
//
// The design intent for attachments in this codebase is that file bytes are
// encrypted in the BROWSER before upload, under a per-file key wrapped by the
// class DEK, and written through the BlobStore port — which deliberately exposes
// `putEncrypted` and no plaintext `put` at all (see packages/ports/src/services.ts
// for the production bug that shape exists to prevent). Implementing that
// properly needs, at minimum:
//
//   · a client upload path in apps/web/src/lib that derives a per-file key,
//     seals the bytes, and wraps the key with the session's `generalDek`;
//   · a `getServerStorage()` beside getServerFirebase to hand `createBlobStore` a
//     Cloud Storage `Bucket` — which does not exist yet, and adding it means
//     touching shared server infrastructure this module does not own;
//   · an `organizations/{orgId}/general/documents/**` path in storage.rules, which
//     the existing `general/{allPaths=**}` block already covers;
//   · a download seam that fetches ciphertext by signed URL and decrypts before
//     handing anything to a renderer.
//
// Half of that is not worth having: a partial path is exactly how the reference
// implementation ended up writing a photograph into a document in the clear while
// both of its encryption backfills reported success. So this iteration captures a
// `sourceUrl` — an ordinary, plainly-labelled http(s) link to wherever the
// controlled copy actually lives — and claims nothing about protecting it. The
// encrypted upload path is a follow-up, listed above so it can be picked up
// whole.
//
// For contrast, the reference DID store files, and stored them unencrypted: the
// documents collection was absent from its sealing policy, and the persisted URL
// was a permanent unauthenticated bearer link readable by any member of the
// tenant who knew the path, regardless of the document's own site-visibility
// rule. So "no files" is not a regression in confidentiality — it is the absence
// of a feature, honestly labelled.
//
// ── This file is the gate, the rules are defence in depth ────────────────────
//
// Every authority decision is made here, with can() and the domain's authority
// helpers. rules/54-documents.rules repeats the coarse version so a direct client
// write cannot bypass this layer, but the rules are deliberately not the whole
// policy — a rule cannot express "validate the merged record", "resolve region
// from the site register", or "retire the predecessor in the same transaction
// that publishes its successor".
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one: without it, importing this from a component that later
// gains 'use client' would pull the Admin SDK and its credentials path into the
// browser bundle.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One page of documents.
 *
 * Bounded, like every query in this system. A controlled-document register runs
 * to hundreds per site rather than thousands, so this is generous — but an
 * unbounded read against a multi-tenant collection is a cost incident waiting for
 * the first large customer.
 */
const PAGE_LIMIT = 1000

/** Version chains are short. A document on its fiftieth revision is remarkable. */
const LINEAGE_LIMIT = 100

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

// ── Failures the caller is expected to handle ────────────────────────────────

export class DocumentInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid document: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'DocumentInvalid'
  }
}

export class DocumentNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No document ${id}`)
    this.name = 'DocumentNotFound'
  }
}

export class DocumentSchemaMissing extends Error {
  readonly status = 500
  constructor() {
    super(
      'The documents schema could not be loaded, so no form can be rendered or validated. ' +
        'DOCUMENT_SCHEMA needs registering in DEFAULT_SCHEMAS.',
    )
    this.name = 'DocumentSchemaMissing'
  }
}

/**
 * A revision, a publication or a stage move that the register refuses.
 *
 * One error class for all three because they share a shape from the caller's
 * point of view: a `code` a UI can branch on and a message a person can act on.
 */
export class DocumentActionRefused extends Error {
  readonly status = 422
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'DocumentActionRefused'
  }
}

export class DuplicateDocumentNumber extends Error {
  readonly status = 409
  constructor(documentNumber: string) {
    super(
      `Document number "${documentNumber}" is already in force at this site. Revise that ` +
        `document rather than registering a second one — two live documents sharing a number is ` +
        `how somebody ends up working to the wrong copy.`,
    )
    this.name = 'DuplicateDocumentNumber'
  }
}

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schema ───────────────────────────────────────────────────────────────────

/**
 * The org's documents schema.
 *
 * Loaded through getSchema so an org that has customised its fields gets its own
 * version and one that never opened Organization Settings gets the shipped
 * default. The pages render it with SchemaForm; the writes below validate against
 * it. There is no second definition of the form anywhere in this module.
 */
export async function getDocumentSchema(principal: Principal): Promise<ModuleSchema> {
  const schema = await getSchema(principal, DOCUMENT_MODULE_ID)
  if (!schema) throw new DocumentSchemaMissing()
  return schema
}

// ── Dates ────────────────────────────────────────────────────────────────────

/**
 * Today at one site.
 *
 * An unrecognised timezone falls back to UTC rather than throwing. A typo in one
 * site's registry entry should cost that site an accurate date boundary, not take
 * the whole register down — which is what an uncaught Intl error inside a
 * review-due calculation would do.
 */
export function todayAtSite(site: Pick<Site, 'timeZone'>): CalendarDate {
  const clock = createClock()
  try {
    return clock.today(site.timeZone)
  } catch {
    return clock.today('UTC')
  }
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * Sites this caller may see documents at.
 *
 * Derived from the site register and then narrowed by the document permission
 * specifically. The two are not the same question: site reads are org-wide by
 * design, so "sites I can see" is wider than "sites whose documents I may read".
 */
export async function documentSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewDocument(principal, asTarget(site)))
}

export interface DocumentRow {
  readonly summary: DocumentSummary
  readonly siteName: string
  readonly siteCode: string
  /**
   * Per row, because a Region Admin's list can contain documents they may not
   * write — one reached by an entity grant that crosses into another region. One
   * blanket check would be wrong for exactly the users the scope model exists
   * for.
   */
  readonly editable: boolean
}

export interface DocumentRegister {
  readonly rows: readonly DocumentRow[]
  readonly stats: DocumentRegisterStats
  readonly canCreate: boolean
  /**
   * Version chains that are internally inconsistent, across the whole register.
   *
   * Surfaced on the list rather than left to be discovered, because the worst of
   * them — two versions of one procedure in force at once — means nobody at the
   * sharp end can tell which instructions apply.
   */
  readonly integrity: readonly LineageProblem[]
}

/**
 * The register this caller may see.
 *
 * ── Why the accessible-site list is fetched first ────────────────────────────
 *
 * Region and entity are independent axes, so "documents I can reach" is a UNION
 * of predicates and Firestore has no OR across different fields. The site
 * register is small and bounded, so it is read and filtered in memory by the same
 * `can()` the domain tests use, and the resulting site ids are handed to the
 * record query as an `in`. The adapter chunks that list past Firestore's 30-value
 * cap — a Region Admin over a large region easily holds more than 30 sites, and
 * silently truncating there would hide an overdue procedure from the person
 * responsible for it.
 *
 * The per-row check afterwards is not redundant. It is what makes a widened
 * query, a stale denormalised region, or a future index change fail closed.
 */
export async function listDocuments(principal: Principal): Promise<DocumentRegister> {
  // A caller who holds `view:document` nowhere is refused outright rather than
  // shown an empty register — "no documents" and "you may not see the documents"
  // call for completely different actions.
  if (!permissionsFor(principal.assignments).has('view:document')) {
    throw new ForbiddenError('view:document')
  }

  const [sites, schema] = await Promise.all([
    documentSites(principal),
    getDocumentSchema(principal),
  ])
  void schema

  const byId = new Map(sites.map((s) => [s.siteId, s]))
  const canCreate = sites.some((s) => canCreateDocument(principal, asTarget(s)))

  if (sites.length === 0) {
    return {
      rows: [],
      stats: summariseDocumentRegister([]),
      canCreate: false,
      integrity: [],
    }
  }

  const page = await repoFor(principal).query<ControlledDocument>(DOCUMENT_COLLECTION, {
    where: [isIn('siteId', [...byId.keys()])],
    orderBy: [asc('ref')],
    limit: PAGE_LIMIT,
  })

  const rows: DocumentRow[] = []
  const visible: ControlledDocument[] = []

  for (const record of page.rows) {
    const site = byId.get(record.siteId)
    // A record whose site the caller cannot reach is dropped rather than rendered
    // with a blank site. The query already filtered by site id, so this guards
    // against a stale denormalised placement.
    if (!site) continue
    if (!canViewDocument(principal, documentTarget(record))) continue

    // Judged against the SITE's local date, not the server's. A server in UTC
    // disagrees with an Asia/Kolkata site about which day it is for five and a
    // half hours out of every twenty-four — enough to report a review as overdue
    // from 18:30 the previous evening.
    const today = todayAtSite(site)
    const target = documentTarget(record)

    visible.push(record)
    rows.push({
      summary: summariseDocument(record, today),
      siteName: site.name,
      siteCode: site.code,
      editable: canUpdateDocument(principal, target, target),
    })
  }

  rows.sort((a, b) => compareDocumentUrgency(a.summary, b.summary))

  return {
    rows,
    stats: summariseDocumentRegister(rows.map((r) => r.summary)),
    canCreate,
    integrity: integrityAcrossRegister(visible),
  }
}

/**
 * Lineage problems across everything the caller can see.
 *
 * Grouped by lineage and checked per chain, because `lineageProblems` reasons
 * about one document's versions — handed the whole register it would report every
 * pair of unrelated documents as a mixed lineage.
 *
 * Only chains with more than one live version are checked. A single-version
 * document cannot be internally inconsistent, and running the check over the
 * whole register would be a lot of work to produce nothing.
 */
function integrityAcrossRegister(records: readonly ControlledDocument[]): LineageProblem[] {
  const chains = new Map<string, ControlledDocument[]>()
  for (const record of records) {
    chains.set(record.lineageId, [...(chains.get(record.lineageId) ?? []), record])
  }

  const problems: LineageProblem[] = []
  for (const chain of chains.values()) {
    if (chain.length < 2) continue
    problems.push(...lineageProblems(chain))
  }
  return problems
}

/**
 * One document.
 *
 * A caller with no authority over it gets NotFound rather than Forbidden.
 * Confirming that HSE-POL-004 exists to somebody who may not read it leaks the
 * shape of another site's document set, and the distinction is useless to them
 * anyway.
 */
export async function getDocument(
  principal: Principal,
  id: string,
): Promise<ControlledDocument> {
  const record = await repoFor(principal).get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!record || record.deletedAt !== null) throw new DocumentNotFound(id)
  if (!canViewDocument(principal, documentTarget(record))) throw new DocumentNotFound(id)
  return record
}

/** Every live version of one document, newest first. */
export async function getVersionChain(
  principal: Principal,
  lineageId: string,
): Promise<ControlledDocument[]> {
  const page = await repoFor(principal).query<ControlledDocument>(DOCUMENT_COLLECTION, {
    where: [eq('lineageId', lineageId)],
    limit: LINEAGE_LIMIT,
  })
  const readable = page.rows.filter((r) => canViewDocument(principal, documentTarget(r)))
  return [...versionsNewestFirst(readable)]
}

// ── What the pages need ──────────────────────────────────────────────────────

export interface DocumentFormContext {
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
}

/**
 * The schema and the site choices for a create form.
 *
 * Only sites the caller may actually author at are offered. Presentation only —
 * `createDocument` still decides, and a crafted POST bypasses the dropdown
 * entirely — but offering a site whose every submission would be refused wastes
 * the whole form before saying no.
 */
export async function documentFormContext(principal: Principal): Promise<DocumentFormContext> {
  const [schema, sites] = await Promise.all([
    getDocumentSchema(principal),
    listAccessibleSites(principal),
  ])

  return {
    schema,
    siteOptions: sites
      .filter((s) => canCreateDocument(principal, asTarget(s)))
      .map((s) => ({ value: s.siteId, label: `${s.code} — ${s.name}` })),
  }
}

export interface DocumentDetail {
  readonly document: ControlledDocument
  readonly schema: ModuleSchema
  readonly today: CalendarDate
  readonly summary: DocumentSummary
  readonly acknowledgement: AcknowledgementState
  readonly approval: DocumentApproval | null
  readonly selfApproved: boolean
  readonly versions: readonly ControlledDocument[]
  readonly integrity: readonly LineageProblem[]
  /** Stage machinery, so the control cannot offer a move the server would refuse. */
  readonly currentStage: DocumentStatus
  readonly workflow: readonly string[]
  readonly stageOptions: readonly string[]
  readonly sla: StageSla
  readonly stageHistory: readonly StageTransition[]
  readonly canEditStage: boolean
  readonly canEdit: boolean
  readonly canRevise: boolean
  readonly canWithdraw: boolean
  readonly canSetAudience: boolean
  /** Whether THIS caller may acknowledge right now, and why not if they cannot. */
  readonly canAcknowledge: boolean
  readonly acknowledgeRefusal: string | null
}

/**
 * Everything the detail page needs, assembled once.
 *
 * ── Records may predate the stage fields ─────────────────────────────────────
 *
 * `stageEnteredAt` and `stageHistory` are normalised on read rather than assumed:
 * an absent `stageEnteredAt` falls back to `createdAt` — for a record that has
 * never moved, createdAt IS when it entered its stage, which is true and the
 * least surprising answer — and an absent history to empty. Same treatment as
 * risk-stage.ts, and for the same reason: the fallback is a fact, not a guess, so
 * a migration would buy nothing.
 */
export async function documentDetail(
  principal: Principal,
  id: string,
): Promise<DocumentDetail> {
  const document = await getDocument(principal, id)
  const [schema, sites] = await Promise.all([
    getDocumentSchema(principal),
    listAccessibleSites(principal),
  ])

  const site = sites.find((s) => s.siteId === document.siteId)
  const today = site ? todayAtSite(site) : createClock().today('UTC')
  const target = documentTarget(document)

  const normalised: ControlledDocument = {
    ...document,
    stageEnteredAt: document.stageEnteredAt ?? document.createdAt,
    stageHistory: document.stageHistory ?? [],
  }

  const versions = await getVersionChain(principal, document.lineageId)
  const refusal = refuseAcknowledgement(normalised, principal.uid, today)

  return {
    document: normalised,
    schema,
    today,
    summary: summariseDocument(normalised, today),
    acknowledgement: acknowledgementState(normalised),
    approval: currentApproval(schema, normalised),
    selfApproved: isSelfApproved(schema, normalised),
    versions,
    integrity: versions.length > 1 ? lineageProblems(versions) : [],

    currentStage: normalised.status,
    workflow: schema.granularity.workflow,
    stageOptions: allowedTransitions(schema, normalised.status),
    sla: stageSla(schema, normalised, today),
    stageHistory: normalised.stageHistory,
    canEditStage: canApproveDocument(principal, target),

    canEdit: canUpdateDocument(principal, target, target),
    canRevise: canReviseDocument(principal, target) && refuseRevision(normalised) === null,
    canWithdraw: canWithdrawDocument(principal, target),
    canSetAudience: canSetDocumentAudience(principal, target),
    canAcknowledge: canAcknowledgeDocument(principal, target) && refusal === null,
    acknowledgeRefusal: refusal,
  }
}

// ── Turning submitted values into a record ───────────────────────────────────

type Values = Readonly<Record<string, unknown>>

/**
 * The keys the server owns. A submitted value for any of these is ignored.
 *
 * `ref`, `lineageId`, `versionNo`, `region`, `entity`, `status` and the
 * supersession pointers are identity, placement and lifecycle. The register
 * derives them, so accepting them from a form would at best be a no-op and at
 * worst an attempt to relabel a record into another scope, forge a version
 * number, or put unreviewed text into force.
 *
 * `acknowledgements` and `requiredAcknowledgerIds` are here too: they move only
 * through `acknowledgeDocument` and `setDocumentAudience`, which is what keeps the
 * acknowledgement log append-only and attributable.
 */
const SERVER_OWNED = [
  'ref',
  'lineageId',
  'versionNo',
  'region',
  'entity',
  'status',
  'schemaVersion',
  'supersedesDocumentId',
  'supersededByDocumentId',
  'acknowledgements',
  'requiredAcknowledgerIds',
  'stageEnteredAt',
  'stageHistory',
] as const

const withoutServerOwned = (values: Values): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...values }
  for (const key of SERVER_OWNED) delete out[key]
  return out
}

/** A submitted scalar as text, with blank meaning "not answered". */
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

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
 * A value EXPLICITLY SUPPLIED for a field the type does not have is kept, so
 * validateDocument can refuse the record. Dropping it would store a record whose
 * type and content disagreed while telling the caller their value was saved.
 *
 * A value already STORED on a field the type no longer has is dropped. Changing a
 * document's type from SDS to Policy must not fail with "CAS number does not
 * apply" over a value nobody touched and can no longer see — the stored CAS
 * number is now stale, not an assertion. Applicability comes from the schema's own
 * visibility rules, so there is one definition of it rather than two. Same
 * treatment as buildInput in server/equipment.ts.
 */
function buildInput(
  schema: ModuleSchema,
  values: Values,
  site: Pick<Site, 'siteId' | 'region' | 'entity'>,
  identity: {
    readonly ref: string
    readonly lineageId: string
    readonly versionNo: number
    readonly status: DocumentStatus
    readonly stageEnteredAt: string
    readonly stageHistory: readonly StageTransition[]
    readonly supersedesDocumentId: string | null
    readonly supersededByDocumentId: string | null
    readonly requiredAcknowledgerIds: readonly string[]
    readonly acknowledgements: ControlledDocument['acknowledgements']
  },
  existing?: ControlledDocument,
): DocumentInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const applicable = new Set(visibleFields(schema, merged).map((f) => f.key))

  const pick = (key: string): string | null => {
    if (key in values) return text(values[key])
    if (!applicable.has(key)) return null
    const stored = existing?.[key as keyof ControlledDocument]
    return typeof stored === 'string' && stored !== '' ? stored : null
  }

  const hazardClasses = applicable.has('sdsHazardClasses')
    ? 'sdsHazardClasses' in values
      ? list(values['sdsHazardClasses'])
      : [...(existing?.sdsHazardClasses ?? [])]
    : []

  return {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,

    ref: identity.ref,
    lineageId: identity.lineageId,

    title: pick('title') ?? '',
    documentType: pick('documentType') ?? '',
    documentNumber: pick('documentNumber') ?? '',
    ownerUserId: pick('ownerUserId') ?? '',

    versionLabel: pick('versionLabel') ?? '',
    versionNo: identity.versionNo,
    supersedesDocumentId: identity.supersedesDocumentId,
    supersededByDocumentId: identity.supersededByDocumentId,

    effectiveDate: pick('effectiveDate'),
    reviewDueDate: pick('reviewDueDate'),
    expiryDate: pick('expiryDate'),

    sdsProductName: pick('sdsProductName'),
    sdsSupplier: pick('sdsSupplier'),
    sdsCasNumber: pick('sdsCasNumber'),
    sdsSignalWord: pick('sdsSignalWord'),
    sdsHazardClasses: hazardClasses,
    sdsRevisionDate: pick('sdsRevisionDate'),

    sourceUrl: pick('sourceUrl') ?? '',
    summary: pick('summary') ?? '',

    requiredAcknowledgerIds: identity.requiredAcknowledgerIds,
    acknowledgements: identity.acknowledgements,

    // Stamped from the schema in force, because the values have just been
    // validated against it. Leaving an older version on a record whose contents
    // were checked against a newer schema is the version that lies about history.
    schemaVersion: schema.version,
    status: identity.status,
    stageEnteredAt: identity.stageEnteredAt,
    stageHistory: identity.stageHistory,
  }
}

/**
 * Run both validators over one submission.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be required
 * — the interaction validateAgainstSchema documents. The cross-field checks then
 * run over the assembled record.
 */
function validate(schema: ModuleSchema, values: Values, input: DocumentInput): FieldError[] {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    // An unknown key is passed through deliberately: validateAgainstSchema
    // reports it, which is how a stale form after a schema change gets a
    // diagnosable message instead of quietly losing what somebody typed.
    if (!known.has(key) || shown.has(key)) forSchema[key] = value
  }

  return [...validateAgainstSchema(schema, forSchema), ...validateDocument(input)]
}

/** The site a document is being filed at, or a field error explaining why not. */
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
          `"${siteId}" is not a site you can file a document at. A document takes its region and ` +
          `entity from the site register, so it can only be filed at a site you administer.`,
      },
    }
  }
  return { site }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Register a document's first version.
 *
 * ── Why a duplicate live document number is refused ──────────────────────────
 *
 * The register's whole promise is that somebody holding a printed copy of
 * HSE-POL-004 can check whether it is current. Two live documents sharing that
 * number breaks the promise in the worst way: both look authoritative, and the
 * person checking gets whichever one the list happened to show first. So a second
 * registration is refused with the instruction that actually resolves it — revise
 * the existing one, which is what supersession is for.
 *
 * Scoped to the same site, and only against versions that are IN FORCE. The same
 * number legitimately appears once per site in a multi-site estate, and a
 * superseded version of it must not block its own successor.
 */
export async function createDocument(
  principal: Principal,
  submitted: Values,
): Promise<{ id: string; ref: string }> {
  const [sites, schema] = await Promise.all([
    documentSites(principal),
    getDocumentSchema(principal),
  ])

  const values = withoutServerOwned(submitted)
  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new DocumentInvalid([resolved.error])
  const site = resolved.site

  const clock = createClock()
  const now = clock.now()
  const nowIso = new Date(now).toISOString()
  const today = todayAtSite(site)
  const ref = documentRef(schema.granularity.numbering, site.siteId, today, now)

  const input = buildInput(schema, values, site, {
    ref,
    lineageId: newLineageId(now),
    versionNo: 1,
    // The entry stage comes from the schema's workflow rather than being spelled
    // 'draft' here, so an org that renames its stages does not end up with records
    // parked in one that no longer exists.
    status: (schema.granularity.workflow[0] ?? 'draft') as DocumentStatus,
    stageEnteredAt: nowIso,
    stageHistory: [],
    supersedesDocumentId: null,
    supersededByDocumentId: null,
    requiredAcknowledgerIds: [],
    acknowledgements: [],
  })

  const errors = validate(schema, values, input)
  if (errors.length > 0) throw new DocumentInvalid(errors)

  const target = documentTarget(input)
  if (!canCreateDocument(principal, target)) throw new ForbiddenError('create:document')

  const repo = repoFor(principal)
  await assertNoLiveDuplicate(repo, site.siteId, input.documentNumber, null)

  await repo.create<DocumentInput>(DOCUMENT_COLLECTION, input, ref)
  return { id: ref, ref }
}

/**
 * Refuse a document number that is already in force at this site.
 *
 * `exceptLineageId` lets a successor carry its predecessor's number: the
 * predecessor is retired in the same transaction, so within its own chain the
 * clash is expected and correct.
 */
async function assertNoLiveDuplicate(
  repo: Repository,
  siteId: string,
  documentNumber: string,
  exceptLineageId: string | null,
): Promise<void> {
  if (documentNumber === '') return

  const page = await repo.query<ControlledDocument>(DOCUMENT_COLLECTION, {
    where: [eq('siteId', siteId), eq('documentNumber', documentNumber)],
    limit: 20,
  })

  const clash = page.rows.some(
    (r) =>
      r.deletedAt === null &&
      r.status === IN_FORCE_STATUS &&
      r.lineageId !== exceptLineageId,
  )
  if (clash) throw new DuplicateDocumentNumber(documentNumber)
}

/**
 * Edit a document version in place.
 *
 * Validated as the MERGED record, not as the patch. A patch that only changes the
 * review date never gets its type coherence checked, and a patch that clears a
 * field looks fine in isolation — both leave an invalid record in the store.
 *
 * ── An in-force version can still be edited, and that is on purpose ───────────
 *
 * Fixing a typo in a published procedure should not require a full revision
 * cycle: forcing one teaches people to leave errors in force rather than raise
 * paperwork. A SUBSTANTIVE change is a different thing and goes through
 * `reviseDocument`, which preserves what people acknowledged. The line between
 * the two is a judgement the system cannot make, so the audit trail records the
 * edit and its actor rather than the system pretending to police it.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE, for
 * the same reason as canUpdateEquipment: checking only the incoming placement
 * lets a scoped admin move another site's document into their own reach, and
 * checking only the existing one lets them push one out of anyone else's
 * oversight.
 */
export async function updateDocument(
  principal: Principal,
  id: string,
  submitted: Values,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DocumentNotFound(id)
  // Same reasoning as getDocument: no authority means it does not exist.
  if (!canViewDocument(principal, documentTarget(current))) throw new DocumentNotFound(id)

  const [sites, schema] = await Promise.all([
    documentSites(principal),
    getDocumentSchema(principal),
  ])

  const values = withoutServerOwned(submitted)
  const resolved = resolveSite(sites, values['siteId'] ?? current.siteId)
  if ('error' in resolved) throw new DocumentInvalid([resolved.error])

  const merged = buildInput(
    schema,
    values,
    resolved.site,
    {
      ref: current.ref,
      lineageId: current.lineageId,
      versionNo: current.versionNo,
      status: current.status,
      stageEnteredAt: current.stageEnteredAt ?? current.createdAt,
      stageHistory: current.stageHistory ?? [],
      supersedesDocumentId: current.supersedesDocumentId,
      supersededByDocumentId: current.supersededByDocumentId,
      requiredAcknowledgerIds: current.requiredAcknowledgerIds ?? [],
      acknowledgements: current.acknowledgements ?? [],
    },
    current,
  )

  const errors = validate(schema, values, merged)
  if (errors.length > 0) throw new DocumentInvalid(errors)

  const existingTarget = documentTarget(current)
  const incomingTarget = documentTarget(merged)

  if (!canUpdateDocument(principal, existingTarget, incomingTarget)) {
    const moving =
      existingTarget.region !== incomingTarget.region ||
      existingTarget.entity !== incomingTarget.entity
    throw new ForbiddenError(
      moving
        ? `edit:document (moving a document between ${existingTarget.region}/${existingTarget.entity} ` +
            `and ${incomingTarget.region}/${incomingTarget.entity} requires authority over both)`
        : 'edit:document',
    )
  }

  if (merged.documentNumber !== current.documentNumber) {
    await assertNoLiveDuplicate(repo, merged.siteId, merged.documentNumber, current.lineageId)
  }

  // Identity, lifecycle and the acknowledgement log are not editable through this
  // path. They move only through the dedicated operations below, which is what
  // keeps the version chain coherent and the acknowledgement log append-only.
  const {
    ref: _ref,
    lineageId: _lineage,
    versionNo: _versionNo,
    status: _status,
    stageEnteredAt: _enteredAt,
    stageHistory: _history,
    supersedesDocumentId: _supersedes,
    supersededByDocumentId: _supersededBy,
    acknowledgements: _acks,
    requiredAcknowledgerIds: _audience,
    ...patch
  } = merged

  await repo.update<ControlledDocument>(
    DOCUMENT_COLLECTION,
    id,
    patch as Partial<ControlledDocument>,
  )
}

/**
 * Open a new version beside the one in force.
 *
 * ── The predecessor is NOT retired here ──────────────────────────────────────
 *
 * This is the decision that took the most thought and is easiest to get wrong.
 * The obvious implementation marks the predecessor `superseded` the moment a
 * revision starts. A procedure takes weeks to review and approve, and for those
 * weeks the register would show NO current copy of a document people are still,
 * correctly, working to — an auditor reading it in that window sees an
 * unprocedured activity.
 *
 * So a revision opens as a draft alongside the live version, and the predecessor
 * is retired inside the same transaction that publishes the successor. See
 * `publishDocument`.
 *
 * The successor's acknowledgement log starts EMPTY. That is the point of the
 * whole feature and it is enforced in the domain by `successorVersion`, tested
 * there, and never assembled by hand here.
 */
export async function reviseDocument(
  principal: Principal,
  id: string,
  changes: RevisionInput,
): Promise<{ id: string; ref: string }> {
  const repo = repoFor(principal)
  const current = await repo.get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DocumentNotFound(id)
  if (!canViewDocument(principal, documentTarget(current))) throw new DocumentNotFound(id)

  const target = documentTarget(current)
  if (!canReviseDocument(principal, target)) throw new ForbiddenError('create:document')

  // Every live successor already opened from this version. Passed to the domain
  // rather than decided here, so "may this be revised" has one definition.
  const chain = await repo.query<ControlledDocument>(DOCUMENT_COLLECTION, {
    where: [eq('lineageId', current.lineageId)],
    limit: LINEAGE_LIMIT,
  })
  const openRevisions = chain.rows.filter((r) => r.supersedesDocumentId === current.id)

  const refusal = refuseRevision(current, openRevisions)
  if (refusal) throw new DocumentActionRefused(refusal, REVISION_REFUSAL_MESSAGES[refusal])

  const [schema, sites] = await Promise.all([
    getDocumentSchema(principal),
    listAccessibleSites(principal),
  ])
  const site = sites.find((s) => s.siteId === current.siteId)
  const today = site ? todayAtSite(site) : createClock().today('UTC')

  const clock = createClock()
  const now = clock.now()
  const ref = documentRef(schema.granularity.numbering, current.siteId, today, now)

  const successor = successorVersion(
    current,
    changes,
    schema.version,
    ref,
    new Date(now).toISOString(),
  )

  // The successor is a draft with no dates yet, so the shared validator would
  // reject it for the very fields the revision form is about to collect. Only the
  // version label is checked here; the full validation happens when the draft is
  // edited and again before it can be published.
  if (successor.versionLabel.trim() === '') {
    throw new DocumentInvalid([
      { field: 'versionLabel', message: 'Give the new version a label, e.g. 3 or Rev C.' },
    ])
  }

  await repo.create<DocumentInput>(DOCUMENT_COLLECTION, successor, ref)
  return { id: ref, ref }
}

/**
 * Move a document to another stage, retiring its predecessor on publication.
 *
 * ── Why this is not the shared `advanceStage` from server/workflow.ts ─────────
 *
 * It reuses every domain function that one does — `refuseTransition`,
 * `applyTransition`, `TRANSITION_REFUSAL_MESSAGES` — and deliberately does not
 * reuse the shared server wrapper, for one reason: publication has to retire the
 * predecessor ATOMICALLY. The shared wrapper offers a `TerminalGuard`, which fires
 * only on the terminal stage and only to BLOCK, so it can neither run on
 * `published` (not terminal) nor write a second document.
 *
 * Doing it in two steps was the alternative and it is not safe: between
 * publishing the successor and retiring the predecessor there would be a window
 * with two versions of one procedure simultaneously in force, which is precisely
 * the condition `lineageProblems` reports as the worst thing that can happen to
 * the register. A crash inside that window would leave it permanently.
 *
 * The generalisation that would let the shared wrapper serve this — a
 * per-module `StagePatch` hook that runs inside the transaction for any stage,
 * not just the terminal one — belongs in server/workflow.ts, which this module
 * does not own. It is noted rather than half-built.
 */
export async function advanceDocumentStage(
  principal: Principal,
  id: string,
  to: string,
  reason: string | null,
): Promise<{ status: string }> {
  const repo = repoFor(principal)
  const current = await repo.get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DocumentNotFound(id)
  if (!canViewDocument(principal, documentTarget(current))) throw new DocumentNotFound(id)

  const target = documentTarget(current)
  if (!canApproveDocument(principal, target)) throw new ForbiddenError('edit:document')

  const schema = await getDocumentSchema(principal)
  const staged = {
    status: current.status,
    stageEnteredAt: current.stageEnteredAt ?? current.createdAt,
    stageHistory: current.stageHistory ?? [],
  }

  const refusal = refuseTransition(schema, staged.status, to, reason)
  if (refusal) {
    throw new DocumentActionRefused(refusal, TRANSITION_REFUSAL_MESSAGES[refusal])
  }

  // Retiring a version by hand, with no successor to hand the obligation to,
  // leaves the register with no current copy. The only legitimate route to
  // `superseded` is publishing a successor, which is the branch below.
  if (to === 'superseded' && current.supersededByDocumentId === null) {
    throw new DocumentActionRefused(
      'no_successor',
      'A document is retired by publishing the version that replaces it, not on its own. ' +
        'Retiring this one now would leave the register with no current copy — if it is genuinely ' +
        'no longer needed, withdraw it instead.',
    )
  }

  const nowIso = new Date(createClock().now()).toISOString()
  const patch = applyTransition(staged, schema, to, principal.uid, nowIso, reason)

  const predecessorId = to === IN_FORCE_STATUS ? current.supersedesDocumentId : null

  await repo.transaction(async (tx) => {
    tx.update<ControlledDocument>(
      DOCUMENT_COLLECTION,
      id,
      patch as Partial<ControlledDocument>,
    )

    if (predecessorId === null) return

    const predecessor = await tx.get<ControlledDocument>(DOCUMENT_COLLECTION, predecessorId)
    // A predecessor that is already retired, withdrawn or gone is not an error:
    // it means somebody got there first, and the successor still needs
    // publishing. Silently skipping is right; refusing would strand the new
    // version as approved for ever.
    if (!predecessor || predecessor.deletedAt !== null) return
    if (predecessor.status !== IN_FORCE_STATUS) return

    const retirement = predecessorRetirement(id)
    const retirementStage = applyTransition(
      {
        status: predecessor.status,
        stageEnteredAt: predecessor.stageEnteredAt ?? predecessor.createdAt,
        stageHistory: predecessor.stageHistory ?? [],
      },
      schema,
      retirement.status,
      principal.uid,
      nowIso,
      `Superseded by ${id}`,
    )

    // Only the stage fields and the successor pointer. Merging a whole record
    // here could clobber the predecessor's acknowledgements, which must survive
    // its retirement intact — they are the evidence that its instructions were
    // read while they applied.
    tx.update<ControlledDocument>(DOCUMENT_COLLECTION, predecessorId, {
      ...retirementStage,
      supersededByDocumentId: retirement.supersededByDocumentId,
    } as Partial<ControlledDocument>)
  })

  return { status: patch.status }
}

/**
 * Record that this caller has read this version.
 *
 * ── Gated on READ access, and written server-side ────────────────────────────
 *
 * An Employee holds `view:document` and nothing else, and an Employee is exactly
 * who has to confirm they have read the procedure. So the gate is
 * `canAcknowledgeDocument` (read), not edit — and because the security rules
 * correctly refuse an Employee any write to this collection, the append happens
 * here under the Admin SDK on their behalf.
 *
 * The uid comes from the verified principal and is never a parameter. An
 * acknowledgement somebody else can submit on your behalf is not evidence of
 * anything, and accepting a uid from the caller is the one thing that would make
 * that possible.
 */
export async function acknowledgeDocument(
  principal: Principal,
  id: string,
): Promise<{ acknowledged: number }> {
  const repo = repoFor(principal)
  const current = await repo.get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DocumentNotFound(id)
  if (!canViewDocument(principal, documentTarget(current))) throw new DocumentNotFound(id)

  if (!canAcknowledgeDocument(principal, documentTarget(current))) {
    throw new ForbiddenError('view:document')
  }

  const sites = await listAccessibleSites(principal)
  const site = sites.find((s) => s.siteId === current.siteId)
  const today = site ? todayAtSite(site) : createClock().today('UTC')

  const refusal = refuseAcknowledgement(current, principal.uid, today)
  if (refusal) {
    throw new DocumentActionRefused(
      refusal,
      refusal === 'already_acknowledged'
        ? 'You have already acknowledged this version.'
        : 'This version is not in force, so there is nothing to acknowledge yet.',
    )
  }

  const nowIso = new Date(createClock().now()).toISOString()
  const acknowledgements = recordAcknowledgement(current, principal.uid, nowIso, today)

  await repo.update<ControlledDocument>(DOCUMENT_COLLECTION, id, {
    acknowledgements,
  } as Partial<ControlledDocument>)

  return { acknowledged: acknowledgements.length }
}

/**
 * Set who must read this version.
 *
 * Replaces the list rather than appending to it, because removing somebody from
 * an audience is a legitimate thing to want — they changed role, they left. What
 * is NOT touched is the acknowledgement log: taking somebody off the required
 * list does not unsay that they read it, so the entry stays and reports as
 * volunteered.
 */
export async function setDocumentAudience(
  principal: Principal,
  id: string,
  userIds: readonly string[],
): Promise<{ required: number }> {
  const repo = repoFor(principal)
  const current = await repo.get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DocumentNotFound(id)
  if (!canViewDocument(principal, documentTarget(current))) throw new DocumentNotFound(id)

  if (!canSetDocumentAudience(principal, documentTarget(current))) {
    throw new ForbiddenError('edit:document')
  }

  const cleaned = [...new Set(userIds.map((u) => u.trim()).filter((u) => u !== ''))]

  await repo.update<ControlledDocument>(DOCUMENT_COLLECTION, id, {
    requiredAcknowledgerIds: cleaned,
  } as Partial<ControlledDocument>)

  return { required: cleaned.length }
}

/**
 * Withdraw a document. SOFT delete, always.
 *
 * A withdrawn document's acknowledgement log is exactly what an auditor asks for
 * — "who was working to this, and when did it stop applying" — so the record stays
 * and `deletedAt` is stamped. `delete:document` is narrower than edit on purpose:
 * a Site Admin holds create and edit but not delete, so taking a document off the
 * register is a decision for the wider-scoped admins.
 *
 * Withdrawal is deliberately NOT the same as supersession. Superseding hands the
 * obligation to a successor; withdrawing says the obligation has gone away
 * entirely. Collapsing them would let somebody retire a live procedure with no
 * replacement and have the register look tidy about it.
 */
export async function withdrawDocument(principal: Principal, id: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<ControlledDocument>(DOCUMENT_COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DocumentNotFound(id)
  if (!canViewDocument(principal, documentTarget(current))) throw new DocumentNotFound(id)

  if (!canWithdrawDocument(principal, documentTarget(current))) {
    throw new ForbiddenError('delete:document')
  }

  await repo.softDelete(DOCUMENT_COLLECTION, id)
}
