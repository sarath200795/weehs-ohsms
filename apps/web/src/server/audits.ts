import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  AUDIT_COLLECTION,
  AUDIT_MODULE_ID,
  AUDIT_STATUSES,
  FINDINGS_SUBCOLLECTION,
  FINDING_MODULE_ID,
  TRANSITION_REFUSAL_MESSAGES,
  allowedTransitions,
  applyTransition,
  auditClosureBlockers,
  auditTarget,
  canCreateAudit,
  canDeleteAudit,
  canRaiseFinding,
  canUpdateAudit,
  canVerifyFinding,
  canViewAudit,
  counterKey,
  fieldsRequiringSeal,
  findingCounterKey,
  findingSummary,
  formatFindingRef,
  formatRefNo,
  initialStage,
  isTerminal,
  refuseTransition,
  schemaFieldValues,
  stageSla,
  validateAgainstSchema,
  validateAudit,
  validateFinding,
  validateSealedRecord,
  verificationConflict,
  visibleFields,
  yearOf,
  type Audit,
  type AuditClosureBlocker,
  type CalendarDate,
  type FieldError,
  type FindingSummary,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
  type StageSla,
  type StageTransition,
  type Staged,
} from '@weehs/domain'
import { asc, desc, isIn, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Internal audit: reads, writes, reference-number allocation and stage moves.
//
// ── This file is the gate; the rules are defence in depth ────────────────────
//
// Every authority decision is made here with can() and the domain's authority
// helpers. rules/53-audits.rules repeats the coarse version so a direct client
// write cannot bypass this layer, but the rules are deliberately not the whole
// policy: a rule cannot resolve a region from the site register, validate the
// merged record, or know that the person verifying a finding is the person who
// answered it.
//
// ── Two collections, one authorization surface ───────────────────────────────
//
// Audits live in `audits`; findings live in `audits/{id}/findings`. Both use the
// `audit_finding` permission resource. A principal who could read an audit but
// not its findings would see an audit report with the findings removed, which is
// not a smaller version of the truth — it is a different claim.
//
// ── What this layer cannot read, and why that is the design ──────────────────
//
// A finding's `description`, `evidence` and `rootCause` are sealed in the browser
// before they are sent (FINDING_SCHEMA marks them encrypted:general). Everything
// here handles them as envelope strings; there is no code path that could decrypt
// one, because the key never reaches the server. So server-side validation is
// `validateSealedRecord` — the plaintext fields in full, and for sealed fields
// only what survives: that a required one is present and that a value claiming to
// be sealed looks sealed. The full check runs in the browser before sealing,
// which is the only place it can. Same split as injuries.
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one: without it, importing this from a component that later
// gained 'use client' would pull the Admin SDK into the browser bundle.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One page of audits.
 *
 * An audit programme is dozens of audits a year per site, not thousands, so this
 * is generous. It is still bounded — an unbounded read against a multi-tenant
 * collection is a cost incident waiting for the first large customer.
 */
const AUDIT_PAGE_LIMIT = 300

/**
 * Findings per audit.
 *
 * An audit covering seven clauses with a finding against each subclause reaches
 * perhaps forty. Two hundred is well past any real audit and low enough that the
 * detail page cannot be turned into a denial-of-service by one bad record.
 */
const FINDING_PAGE_LIMIT = 200

// ── Failures the caller is expected to handle ────────────────────────────────

export class AuditInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid audit: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'AuditInvalid'
  }
}

export class FindingInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid finding: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'FindingInvalid'
  }
}

export class AuditNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No audit ${id}`)
    this.name = 'AuditNotFound'
  }
}

export class FindingNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No finding ${id}`)
    this.name = 'FindingNotFound'
  }
}

export class AuditTransitionRefused extends Error {
  readonly status = 422
  constructor(readonly refusal: string, message: string) {
    super(message)
    this.name = 'AuditTransitionRefused'
  }
}

/**
 * The org has no schema for this module.
 *
 * ── Why this is reachable, and what fixes it ─────────────────────────────────
 *
 * getSchema falls back to DEFAULT_SCHEMAS, and the two Internal Audit entries are
 * declared in packages/domain/src/schemas/internal-audit.ts but registered in
 * schema-defaults.ts — a file this module does not own. Until those two lines
 * land, every page here reports this rather than rendering an empty form that
 * looks like a broken module. The message names the fix so whoever hits it does
 * not have to go looking.
 */
export class AuditSchemaMissing extends Error {
  readonly status = 500
  constructor(moduleId: string) {
    super(
      `No "${moduleId}" schema is configured for this organization. The shipped default is ` +
        `exported from packages/domain/src/schemas/internal-audit.ts (AUDIT_SCHEMA and ` +
        `FINDING_SCHEMA) and needs registering in DEFAULT_SCHEMAS in schema-defaults.ts.`,
    )
    this.name = 'AuditSchemaMissing'
  }
}

// ── Plumbing ─────────────────────────────────────────────────────────────────

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

const findingsCollection = (auditId: string): string =>
  `${AUDIT_COLLECTION}/${auditId}/${FINDINGS_SUBCOLLECTION}`

/**
 * Today at one site.
 *
 * A UTC server disagrees with an Asia/Kolkata site about the date for five and a
 * half hours out of every twenty-four, which is enough to breach or un-breach a
 * response deadline by a day. An unrecognised timezone falls back to UTC rather
 * than throwing: a typo in one site's registry entry should cost that site an
 * accurate date boundary, not take the audit register down.
 */
function todayAt(timeZone: string): CalendarDate {
  const clock = createClock()
  try {
    return clock.today(timeZone)
  } catch {
    return clock.today('UTC')
  }
}

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schemas ──────────────────────────────────────────────────────────────────

export async function getAuditSchema(principal: Principal): Promise<ModuleSchema> {
  const schema = await getSchema(principal, AUDIT_MODULE_ID)
  if (!schema) throw new AuditSchemaMissing(AUDIT_MODULE_ID)
  return schema
}

export async function getFindingSchema(principal: Principal): Promise<ModuleSchema> {
  const schema = await getSchema(principal, FINDING_MODULE_ID)
  if (!schema) throw new AuditSchemaMissing(FINDING_MODULE_ID)
  return schema
}

// ── Reference numbers ────────────────────────────────────────────────────────

interface Counter {
  readonly key: string
  readonly next: number
}

/**
 * Allocate the next sequence number, atomically.
 *
 * ── Why a transaction and not max()+1 ────────────────────────────────────────
 *
 * Reading the highest existing reference and adding one is wrong the first time
 * two people act at the same site in the same second: both read the same maximum,
 * both write the same number, and two different records become
 * indistinguishable in every report and certification pack that quotes the
 * reference. It cannot be corrected afterwards without invalidating whatever has
 * already been sent out. A transaction on a counter document makes the increment
 * serialise, and Firestore retries on contention rather than interleaving.
 *
 * Retried with backoff and full jitter, because an aborted transaction allocates
 * nothing — safe, but still an audit somebody could not open. The jitter matters:
 * synchronised retries reproduce the collision that caused them.
 *
 * ── Knowingly duplicated ─────────────────────────────────────────────────────
 *
 * This is the same allocator as `allocateSequence` in server/incidents.ts, where
 * it is private to that file. Two modules now need it, so it belongs in a shared
 * `server/counters.ts` — a file this module does not own, so extracting it is
 * noted rather than done. The duplication is deliberate and small; what would not
 * be acceptable is two allocators that behave differently, so this one keeps the
 * same retry budget and the same failure message shape.
 */
const ALLOCATION_ATTEMPTS = 5

async function allocateSequence(principal: Principal, key: string, label: string): Promise<number> {
  const repo = repoFor(principal)
  let lastError: unknown = null

  for (let attempt = 0; attempt < ALLOCATION_ATTEMPTS; attempt += 1) {
    try {
      return await repo.transaction(async (tx) => {
        const existing = await tx.get<Counter>('counters', key)
        const next = (existing?.next ?? 0) + 1

        if (existing) tx.update<Counter>('counters', key, { next })
        else tx.create<Counter>('counters', key, { key, next })

        return next
      })
    } catch (error) {
      lastError = error
      const base = 50 * 2 ** attempt
      await new Promise((resolve) => setTimeout(resolve, Math.random() * base))
    }
  }

  throw new Error(
    `Could not allocate a reference number for ${label} after ${ALLOCATION_ATTEMPTS} attempts. ` +
      `Nothing was saved, so re-submitting is safe. ` +
      `(${lastError instanceof Error ? lastError.message : 'unknown'})`,
  )
}

// ── Reads ────────────────────────────────────────────────────────────────────

export interface AuditFormContext {
  readonly schema: ModuleSchema
  readonly sites: readonly Site[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
}

/**
 * Sites this caller may see audits at.
 *
 * Derived from the site register and then narrowed by the audit permission
 * specifically. The two are not the same question: site reads are org-wide by
 * design, so "sites I can see" is wider than "sites whose audits I may read".
 */
export async function auditSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewAudit(principal, asTarget(site)))
}

export async function auditFormContext(principal: Principal): Promise<AuditFormContext> {
  const [schema, sites] = await Promise.all([getAuditSchema(principal), auditSites(principal)])
  return {
    schema,
    sites,
    siteOptions: sites.map((s) => ({ value: s.siteId, label: `${s.code} — ${s.name}` })),
  }
}

export interface AuditListing {
  readonly audits: readonly Audit[]
  readonly sites: readonly Site[]
  readonly schema: ModuleSchema
  /**
   * Today's date at each site, keyed by siteId.
   *
   * Not one date for the whole listing: "overdue" is a comparison of two calendar
   * dates, and a listing can span timezones. See todayAt.
   */
  readonly today: Readonly<Record<string, CalendarDate>>
}

/**
 * Audits across every site the caller may reach.
 *
 * Fans out over an explicit accessible-site list rather than reading the
 * collection and filtering; the adapter chunks the `in` when a Region Admin holds
 * more sites than the datastore accepts at once.
 *
 * ── Why no finding counts here ───────────────────────────────────────────────
 *
 * A register showing "3 nonconformities open" per row would need one count query
 * per audit — 300 extra reads for a page nobody has scrolled, on every render.
 * That is the exact cost pattern rules/10-helpers.rules warns about for get() in
 * a rule. The counts belong on the detail page, where one audit is being looked
 * at. If the register genuinely needs them, the right fix is a denormalised
 * counter maintained by the write path, not a fan-out read here — and a
 * denormalised counter has to be maintained honestly or it becomes the number
 * everybody trusts and nobody updates.
 *
 * The per-row check after the query is not redundant: it is what makes a widened
 * query, a stale denormalised region, or a future index change fail closed.
 */
export async function listAudits(principal: Principal): Promise<AuditListing> {
  const [sites, schema] = await Promise.all([auditSites(principal), getAuditSchema(principal)])

  const today = Object.fromEntries(sites.map((s) => [s.siteId, todayAt(s.timeZone)]))
  if (sites.length === 0) return { audits: [], sites, schema, today }

  const page = await repoFor(principal).query<Audit>(AUDIT_COLLECTION, {
    where: [isIn('siteId', sites.map((s) => s.siteId))],
    // Most recently planned first: an audit programme is read forwards from now.
    orderBy: [desc('plannedStartDate')],
    limit: AUDIT_PAGE_LIMIT,
  })

  const audits = page.rows.filter((row) => canViewAudit(principal, auditTarget(row)))
  return { audits, sites, schema, today }
}

/**
 * One audit.
 *
 * Returns null rather than throwing Forbidden when the caller has no authority
 * over it. Confirming that IA-BLR001-2026-004 exists to somebody who may not read
 * it leaks the shape of another site's audit programme, and the distinction is
 * useless to them anyway. Same decision as getIncident and getEquipment.
 */
export async function getAudit(principal: Principal, id: string): Promise<Audit | null> {
  const record = await repoFor(principal).get<Audit>(AUDIT_COLLECTION, id)
  if (!record || record.deletedAt !== null) return null
  if (!canViewAudit(principal, auditTarget(record))) return null
  return record
}

/**
 * Findings beneath an audit, sealed fields intact.
 *
 * Returns ciphertext for `description`, `evidence` and `rootCause`. Whether the
 * caller can make sense of them is decided in their browser by whether their keys
 * are unlocked — not here.
 */
export async function listFindings(
  principal: Principal,
  auditId: string,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  const audit = await getAudit(principal, auditId)
  if (!audit) throw new AuditNotFound(auditId)

  const page = await repoFor(principal).query<Record<string, unknown>>(
    findingsCollection(auditId),
    // By reference, which is allocation order, which is the order they appear in
    // the audit report. Grading order is applied for display by
    // sortFindingsByGrade; the stored order stays the report's.
    { limit: FINDING_PAGE_LIMIT, orderBy: [asc('refNo')] },
  )
  return page.rows
}

/** The plain half of every finding, for closure checks and counts. */
export async function findingSummaries(
  principal: Principal,
  auditId: string,
): Promise<readonly FindingSummary[]> {
  const rows = await listFindings(principal, auditId)
  return rows.map(findingSummary)
}

export interface FindingContext {
  readonly schema: ModuleSchema
  /**
   * Fields the browser must seal before submitting.
   *
   * Returned rather than left for the client to derive: if the two ever walked
   * the schema differently the mismatch would show up as a narrative naming a
   * colleague stored in the clear, which is the failure nobody notices.
   */
  readonly mustSeal: readonly string[]
  readonly target: RecordTarget
  readonly clausesInScope: readonly string[]
  readonly auditRefNo: string
}

export async function findingContext(
  principal: Principal,
  auditId: string,
): Promise<FindingContext> {
  const audit = await getAudit(principal, auditId)
  if (!audit) throw new AuditNotFound(auditId)

  const schema = await getFindingSchema(principal)
  return {
    schema,
    mustSeal: fieldsRequiringSeal(schema),
    target: auditTarget(audit),
    clausesInScope: audit.clausesInScope ?? [],
    auditRefNo: audit.refNo,
  }
}

// ── Writes: the audit ────────────────────────────────────────────────────────

type Values = Readonly<Record<string, unknown>>

/** The site an audit is being placed at, or a field error explaining why not. */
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
          `"${siteId}" is not a site you can reach. An audit takes its region and entity from ` +
          `the site register, so it can only be planned at a site you administer.`,
      },
    }
  }
  return { site }
}

/**
 * Run both validators over one audit submission.
 *
 * The schema validator checks each field against the org's `audit` schema —
 * requiredness, options, types, conditional visibility. validateAudit checks the
 * relationships BETWEEN fields, which a field definition cannot express: the
 * date ordering, and auditor independence. Both are the same functions the form
 * and the domain tests use; nothing here re-implements either.
 *
 * Errors from the schema validator suppress the cross-field message for the same
 * field, so one mistake never produces two messages.
 */
function validateAuditSubmission(
  schema: ModuleSchema,
  values: Values,
  merged: Values,
  today: CalendarDate,
): FieldError[] {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    // An unknown key is passed through deliberately: validateAgainstSchema
    // reports it, which is how a stale form after a schema change gets a
    // diagnosable message instead of quietly losing what somebody typed.
    if (!known.has(key) || shown.has(key)) forSchema[key] = value
  }

  const schemaErrors = validateAgainstSchema(schema, forSchema)
  const rejected = new Set(schemaErrors.map((e) => e.field))
  const cross = validateAudit(merged, today).filter((e) => !rejected.has(e.field))
  return [...schemaErrors, ...cross]
}

export async function createAudit(
  principal: Principal,
  values: Values,
): Promise<{ id: string; refNo: string }> {
  const { schema, sites } = await auditFormContext(principal)

  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new AuditInvalid([resolved.error])
  const site = resolved.site

  const today = todayAt(site.timeZone)
  const merged = { ...values, siteId: site.siteId, region: site.region, entity: site.entity }

  const errors = validateAuditSubmission(schema, values, merged, today)
  if (errors.length > 0) throw new AuditInvalid(errors)

  const target: RecordTarget = { siteId: site.siteId, region: site.region, entity: site.entity }
  if (!canCreateAudit(principal, target)) throw new ForbiddenError('create:audit_finding')

  // Numbered by the year it is PLANNED for, not the year it is entered. An audit
  // programme drawn up in December for the following year would otherwise carry
  // this year's sequence and sort into the wrong programme.
  const plannedStart = String(values['plannedStartDate'] ?? '')
  const year = yearOf(
    plannedStart === '' ? `${today}T00:00:00.000Z` : `${plannedStart}T00:00:00.000Z`,
    today,
  )

  const sequence = await allocateSequence(
    principal,
    counterKey(schema, site.code, year),
    `${site.code} ${year}`,
  )
  const refNo = formatRefNo({
    prefix: schema.granularity.numbering.prefix,
    siteCode: site.code,
    year,
    sequence,
  })

  const clock = createClock()
  const now = new Date(clock.now()).toISOString()

  const { id } = await repoFor(principal).create<Record<string, unknown>>(AUDIT_COLLECTION, {
    ...values,
    refNo,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    schemaVersion: schema.version,
    // The stage machine owns these three from here on. Set once, at creation, from
    // the schema's own workflow — so an org that renamed its first stage gets its
    // own name rather than a hardcoded 'planned'.
    ...initialStage(schema, now),
  })

  return { id, refNo }
}

/**
 * Edit an audit.
 *
 * Validated as the MERGED record, not as the patch. A patch that only moves the
 * planned end date never gets the date ordering checked against the start, and a
 * patch that changes the auditee never gets the independence rule applied — both
 * leave an invalid record in the store.
 *
 * Authority is required over the placement as it STANDS and as it WOULD BE, for
 * the same reason as canUpdateEquipment: one check lets a scoped admin pull
 * another region's audit into their reach, the other lets them push one out of
 * everybody else's oversight.
 */
export async function updateAudit(principal: Principal, id: string, values: Values): Promise<void> {
  const current = await getAudit(principal, id)
  if (!current) throw new AuditNotFound(id)

  const { schema, sites } = await auditFormContext(principal)
  const resolved = resolveSite(sites, values['siteId'] ?? current.siteId)
  if ('error' in resolved) throw new AuditInvalid([resolved.error])
  const site = resolved.site

  const merged = {
    ...(current as unknown as Record<string, unknown>),
    ...values,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
  }

  const errors = validateAuditSubmission(schema, values, merged, todayAt(site.timeZone))
  if (errors.length > 0) throw new AuditInvalid(errors)

  const existingTarget = auditTarget(current)
  const incomingTarget: RecordTarget = {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
  }

  if (!canUpdateAudit(principal, existingTarget, incomingTarget)) {
    const moving =
      existingTarget.region !== incomingTarget.region ||
      existingTarget.entity !== incomingTarget.entity
    throw new ForbiddenError(
      moving
        ? `edit:audit_finding (moving an audit between ${existingTarget.region}/` +
            `${existingTarget.entity} and ${incomingTarget.region}/${incomingTarget.entity} ` +
            `requires authority over both)`
        : 'edit:audit_finding',
    )
  }

  // Fields the server owns. A form must not set its own reference number, move
  // the record between sites, or advance its own stage — that last one is what
  // would let an auditor close an audit in the act of planning it.
  const {
    refNo: _refNo,
    siteId: _siteId,
    region: _region,
    entity: _entity,
    status: _status,
    stageEnteredAt: _enteredAt,
    stageHistory: _history,
    schemaVersion: _version,
    ...safe
  } = values as Record<string, unknown>

  await repoFor(principal).update<Record<string, unknown>>(AUDIT_COLLECTION, id, {
    ...safe,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
  })
}

/**
 * Withdraw an audit from the programme. SOFT delete, always.
 *
 * `delete:audit_finding` is narrower than edit on purpose: a Site Admin holds
 * create and edit but not delete, so withdrawing an audit of their own site — and
 * with it every finding raised against it — is a decision for the wider-scoped
 * admins. The person being audited must not be able to make the audit disappear.
 *
 * The findings are NOT deleted with it. A subcollection soft-delete would have to
 * walk every child, and a finding that outlives a withdrawn audit is the right
 * outcome anyway: withdrawing the audit says the audit should not have been
 * counted, not that the nonconformity was never found.
 */
export async function withdrawAudit(principal: Principal, id: string): Promise<void> {
  const current = await getAudit(principal, id)
  if (!current) throw new AuditNotFound(id)
  if (!canDeleteAudit(principal, auditTarget(current))) {
    throw new ForbiddenError('delete:audit_finding')
  }
  await repoFor(principal).softDelete(AUDIT_COLLECTION, id)
}

// ── Writes: findings ─────────────────────────────────────────────────────────

/**
 * Raise a finding against an audit.
 *
 * The values arrive with `description`, `evidence` and `rootCause` already
 * sealed, so validation is `validateSealedRecord` for the fields plus
 * `validateFinding` for the relationships — including the one that needs the
 * parent audit: the clause has to be inside the audit's declared scope.
 *
 * Raising a finding is `edit:audit_finding`, not a separate create capability.
 * Anyone who may perform the audit may write down what they found; requiring a
 * second capability would mean an auditor able to open an audit and unable to
 * record its result.
 */
export async function raiseFinding(
  principal: Principal,
  auditId: string,
  values: Values,
): Promise<{ id: string; refNo: string }> {
  const audit = await getAudit(principal, auditId)
  if (!audit) throw new AuditNotFound(auditId)

  const target = auditTarget(audit)
  if (!canRaiseFinding(principal, target)) throw new ForbiddenError('edit:audit_finding')

  const schema = await getFindingSchema(principal)

  const sealedErrors = validateSealedRecord(schema, values)
  const rejected = new Set(sealedErrors.map((e) => e.field))
  const crossErrors = validateFinding(values, {
    clausesInScope: audit.clausesInScope ?? [],
  }).filter((e) => !rejected.has(e.field))

  const errors = [...sealedErrors, ...crossErrors]
  if (errors.length > 0) throw new FindingInvalid(errors)

  const sequence = await allocateSequence(
    principal,
    findingCounterKey(auditId),
    `audit ${audit.refNo}`,
  )
  const refNo = formatFindingRef(audit.refNo, sequence)

  const clock = createClock()
  const now = new Date(clock.now()).toISOString()

  const { id } = await repoFor(principal).create<Record<string, unknown>>(
    findingsCollection(auditId),
    {
      ...values,
      refNo,
      auditId,
      // Copied from the audit so a Firestore rule and can() can judge a finding on
      // its own, with no read of the parent. Same denormalisation as injuries.
      siteId: target.siteId,
      region: target.region,
      entity: target.entity,
      schemaVersion: schema.version,
      raisedAt: now,
      raisedBy: principal.uid,
      // Set by recordFindingResponse and verifyFinding, never by a form. Written
      // as explicit nulls rather than omitted: the document then always has every
      // field, which is what lets a query filter on one and a rule read one
      // without a "does it exist" dance.
      respondedAt: null,
      respondedBy: null,
      verifiedAt: null,
      verifiedBy: null,
    },
  )

  return { id, refNo }
}

/**
 * Record the auditee's response to a finding.
 *
 * Separate from an ordinary edit because it is an attributable event: `respondedBy`
 * is what `verificationConflict` reads to refuse self-certification later. If the
 * response were just another field edit, the identity of whoever wrote it would be
 * whatever `updatedBy` happened to be at the time — which is the last person to
 * touch the record for any reason, including the verifier.
 *
 * Re-answering an already-answered finding is allowed and does NOT move
 * `respondedBy`: sending a response back for more work is ordinary (see the
 * backward-transition rule in workflow.ts), and a second attempt is still that
 * person's response. What it does clear is `verifiedAt` — a changed response has
 * not been verified, and leaving the old verification in place would mean the
 * system attesting to something nobody read.
 */
export async function recordFindingResponse(
  principal: Principal,
  auditId: string,
  findingId: string,
  values: Values,
): Promise<void> {
  const audit = await getAudit(principal, auditId)
  if (!audit) throw new AuditNotFound(auditId)

  const target = auditTarget(audit)
  if (!canRaiseFinding(principal, target)) throw new ForbiddenError('edit:audit_finding')

  const repo = repoFor(principal)
  const current = await repo.get<Record<string, unknown>>(findingsCollection(auditId), findingId)
  if (!current || current['deletedAt'] !== null) throw new FindingNotFound(findingId)

  const schema = await getFindingSchema(principal)

  // ── Why the merged record is validated, and what that costs here ───────────
  //
  // Merging sealed with sealed yields sealed, so presence is most of what survives
  // — the same honest limit injuries.ts records. The browser validates the merged
  // record in full before sealing, because it is the only party that can read it.
  //
  // Only the schema's own fields are taken from the stored finding. The document also
  // carries id, refNo, orgId, the raised/responded/verified stamps, the audit stamps and
  // deletedAt — none of them form fields, and the unknown-key check would report every
  // one, failing every response with errors naming fields the auditee never sent. That
  // check still runs in full over `values`, which is the half it is for.
  const merged = { ...schemaFieldValues(schema, current), ...values }
  const sealedErrors = validateSealedRecord(schema, merged)
  const rejected = new Set(sealedErrors.map((e) => e.field))
  const crossErrors = validateFinding(merged, {
    clausesInScope: audit.clausesInScope ?? [],
  }).filter((e) => !rejected.has(e.field))

  const errors = [...sealedErrors, ...crossErrors]
  if (errors.length > 0) throw new FindingInvalid(errors)

  const clock = createClock()
  const now = new Date(clock.now()).toISOString()
  const alreadyAnswered = typeof current['respondedBy'] === 'string' && current['respondedBy'] !== ''

  // Only the response fields. A response must not be able to re-grade the finding
  // it is answering — an auditee who could change `findingType` from major to
  // minor would be downgrading their own nonconformity.
  await repo.update<Record<string, unknown>>(findingsCollection(auditId), findingId, {
    rootCause: values['rootCause'] ?? current['rootCause'] ?? '',
    actionRef: values['actionRef'] ?? current['actionRef'] ?? null,
    respondedAt: now,
    respondedBy: alreadyAnswered ? current['respondedBy'] : principal.uid,
    verifiedAt: null,
    verifiedBy: null,
  })
}

/**
 * Verify that a finding's corrective action worked.
 *
 * ── Two independent gates ────────────────────────────────────────────────────
 *
 * `edit:audit_finding` decides whether this principal may act on this record at
 * all. `verificationConflict` decides whether THIS person may verify THIS
 * finding — they may not if they wrote the response, because self-certification
 * is the loophole that makes a corrective-action process theatre.
 *
 * The second cannot be a permission: the same Site Admin may legitimately verify
 * a colleague's response and not their own, and no role model can express that.
 * So it is a domain rule about two fields on one record, checked in addition.
 */
export async function verifyFinding(
  principal: Principal,
  auditId: string,
  findingId: string,
): Promise<void> {
  const audit = await getAudit(principal, auditId)
  if (!audit) throw new AuditNotFound(auditId)

  const target = auditTarget(audit)
  if (!canVerifyFinding(principal, target)) throw new ForbiddenError('edit:audit_finding')

  const repo = repoFor(principal)
  const current = await repo.get<Record<string, unknown>>(findingsCollection(auditId), findingId)
  if (!current || current['deletedAt'] !== null) throw new FindingNotFound(findingId)

  const conflict = verificationConflict(findingSummary(current), principal.uid)
  if (conflict !== null) throw new FindingInvalid([{ field: 'verifiedBy', message: conflict }])

  const clock = createClock()
  await repo.update<Record<string, unknown>>(findingsCollection(auditId), findingId, {
    verifiedAt: new Date(clock.now()).toISOString(),
    verifiedBy: principal.uid,
  })
}

// ── Closure and stage moves ──────────────────────────────────────────────────

/**
 * What stops this audit being closed, if anything.
 *
 * Exposed as its own function so the detail page can show the list before anyone
 * tries to close, and so `advanceAuditStage` can consult it. Shaped as the
 * shared stage machine's `TerminalGuard` expects, so registering
 * `audit: auditClosureBlockersFor` in server/stage-guards.ts is all that is
 * needed to move closure onto the generic path — see the note on
 * advanceAuditStage.
 */
export async function auditClosureBlockersFor(
  principal: Principal,
  id: string,
): Promise<readonly AuditClosureBlocker[]> {
  const audit = await getAudit(principal, id)
  if (!audit) return []

  return auditClosureBlockers({
    audit: { clausesInScope: audit.clausesInScope ?? [], auditDate: audit.auditDate ?? null },
    findings: await findingSummaries(principal, id),
  })
}

/**
 * Move an audit to another stage.
 *
 * ── Why this is not the shared advanceStage ──────────────────────────────────
 *
 * server/workflow.ts's `advanceStage` is the generic implementation and this
 * module should be using it. It resolves the collection from the module registry
 * (`MODULE_BY_KEY[moduleKey].collection`), and MODULES currently declares
 * `collection: 'auditFindings'` for the `audit` entry — the reference
 * implementation's name for what were really executed audits with findings
 * embedded in an array. This rebuild splits those into `audits` and a `findings`
 * subcollection, so the generic path would look for staged records in a
 * collection that holds none and refuse every transition with RecordNotFound.
 *
 * modules.ts is owned elsewhere, so rather than silently working around the
 * mismatch this function composes the SAME domain primitives the generic one does
 * — refuseTransition, applyTransition, can(), isTerminal — and nothing else. The
 * one-forward-at-a-time and reason-required rules are therefore the shared rules,
 * not a second copy of them. When MODULES is corrected to `collection: 'audits'`
 * and `auditClosureBlockersFor` is registered in stage-guards.ts, this function
 * becomes a one-line delegation to advanceStage and should be replaced with one.
 */
export async function advanceAuditStage(
  principal: Principal,
  id: string,
  to: string,
  reason: string | null,
): Promise<{ status: string }> {
  const audit = await getAudit(principal, id)
  if (!audit) throw new AuditNotFound(id)

  const target = auditTarget(audit)
  if (!canUpdateAudit(principal, target, target)) throw new ForbiddenError('edit:audit_finding')

  const schema = await getAuditSchema(principal)
  const staged = stagedOf(audit)

  const refusal = refuseTransition(schema, staged.status, to, reason)
  if (refusal) throw new AuditTransitionRefused(refusal, TRANSITION_REFUSAL_MESSAGES[refusal])

  // Checked only when the destination is terminal, and only after the transition
  // itself is legal — reporting "you cannot close this yet" for a move that was
  // never going to be allowed sends the user to fix the wrong thing.
  if (isTerminal(schema, to)) {
    const blockers = await auditClosureBlockersFor(principal, id)
    if (blockers.length > 0) {
      throw new AuditTransitionRefused(
        'blocked_by_module',
        blockers.map((b) => b.message).join(' '),
      )
    }
  }

  const clock = createClock()
  const now = new Date(clock.now()).toISOString()
  const patch = applyTransition(staged, schema, to, principal.uid, now, reason)

  await repoFor(principal).update<Record<string, unknown>>(
    AUDIT_COLLECTION,
    id,
    patch as unknown as Record<string, unknown>,
  )
  return { status: patch.status }
}

/**
 * The staged view of an audit, normalised on read.
 *
 * `stageEnteredAt` falls back to `createdAt` and the history to empty, for the
 * same reason riskStageContext does it: for a record that has never moved,
 * createdAt IS when it entered its stage. That is true rather than a guess, so a
 * migration writing the field onto every record would buy nothing. An absent
 * `status` falls back to the schema's first stage, which is where a record with no
 * stage recorded actually is.
 */
function stagedOf(audit: Audit): Staged {
  const loose = audit as unknown as Record<string, unknown>
  const status = typeof loose['status'] === 'string' ? (loose['status'] as string) : ''
  return {
    status: status === '' ? (AUDIT_STATUSES[0] ?? '') : status,
    stageEnteredAt:
      typeof loose['stageEnteredAt'] === 'string' && loose['stageEnteredAt'] !== ''
        ? (loose['stageEnteredAt'] as string)
        : audit.createdAt,
    stageHistory: Array.isArray(loose['stageHistory'])
      ? (loose['stageHistory'] as readonly StageTransition[])
      : [],
  }
}

export interface AuditStageContext {
  readonly schema: ModuleSchema
  readonly currentStage: string
  readonly workflow: readonly string[]
  readonly options: readonly string[]
  readonly sla: StageSla
  readonly history: readonly StageTransition[]
  readonly canEdit: boolean
}

/** Everything the shared stage control needs for one audit. */
export async function auditStageContext(
  principal: Principal,
  id: string,
): Promise<AuditStageContext | null> {
  const audit = await getAudit(principal, id)
  if (!audit) return null

  const [schema, sites] = await Promise.all([getAuditSchema(principal), auditSites(principal)])
  const staged = stagedOf(audit)
  const site = sites.find((s) => s.siteId === audit.siteId)

  return {
    schema,
    currentStage: staged.status,
    workflow: schema.granularity.workflow,
    options: allowedTransitions(schema, staged.status),
    // Asia/Kolkata rather than UTC as the fallback, matching riskStageContext:
    // these are Indian sites, and a UTC default mis-dates an SLA by a day for five
    // and a half hours out of every twenty-four.
    sla: stageSla(schema, staged, todayAt(site?.timeZone ?? 'Asia/Kolkata')),
    history: staged.stageHistory,
    canEdit: canUpdateAudit(principal, auditTarget(audit), auditTarget(audit)),
  }
}

/** Today at the site an audit belongs to. For response deadlines on the page. */
export async function todayForAudit(principal: Principal, audit: Audit): Promise<CalendarDate> {
  const sites = await auditSites(principal)
  const site = sites.find((s) => s.siteId === audit.siteId)
  return todayAt(site?.timeZone ?? 'Asia/Kolkata')
}
