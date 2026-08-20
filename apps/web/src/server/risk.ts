import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  MODULE_BY_KEY,
  permissionsFor,
  schemaFieldValues,
  type FieldError,
  type ModuleSchema,
  type Principal,
  type Site,
} from '@weehs/domain'
import { asc, isIn, type Repository } from '@weehs/ports'
import {
  RISK_COLLECTION,
  RISK_MODULE_ID,
  asRiskTarget,
  canCreateRiskAssessment,
  canDeleteRiskAssessment,
  canUpdateRiskAssessment,
  canViewRisk,
  compareRiskUrgency,
  riskRef,
  summariseRegister,
  summariseRisk,
  validateRiskAssessment,
  type RiskAssessment,
  type RiskAssessmentInput,
  type RiskRegisterStats,
  type RiskSummary,
} from '@weehs/domain'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side reads and writes for the risk register.
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one: without it, importing this from a component that later gains
// 'use client' would bundle the Admin SDK and its credentials path into the
// browser.
//
// ── The one authorization fact to keep in mind while reading this file ────────
//
// A Site Admin may VIEW and EXPORT a risk assessment but not create or edit one.
// That is not implemented here — it is decided by `can()` against the permission
// table in packages/domain/src/rbac.ts, where SITE_ADMIN_WRITABLE excludes 'risk'.
// Every gate below therefore asks the same question the security rules ask, and
// neither place holds a private copy of the policy.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Bounded, like every other list in the app. An unbounded read against a
 * multi-tenant collection is a cost incident waiting for the first large tenant.
 */
const PAGE_LIMIT = 500

/** The collection name comes from the module registry so it is declared once. */
const COLLECTION = MODULE_BY_KEY['risk']?.collection ?? RISK_COLLECTION

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

// ── Errors ───────────────────────────────────────────────────────────────────

export class RiskValidationFailed extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid risk assessment: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'RiskValidationFailed'
  }
}

export class RiskAssessmentNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No risk assessment ${id}`)
    this.name = 'RiskAssessmentNotFound'
  }
}

export class DuplicateRiskRef extends Error {
  readonly status = 409
  constructor(ref: string) {
    super(`A risk assessment with reference "${ref}" already exists`)
    this.name = 'DuplicateRiskRef'
  }
}

export class RiskSchemaMissing extends Error {
  readonly status = 500
  constructor() {
    super('The risk module has no schema, so its form cannot be rendered or validated')
    this.name = 'RiskSchemaMissing'
  }
}

/**
 * Refusal message for a write the caller cannot make.
 *
 * Spelled out because the commonest case is a Site Admin, and "you do not have
 * permission" reads as a bug to someone who can plainly see the register and edit
 * everything else at their site. Saying WHY turns it into a boundary they can
 * understand and escalate through.
 */
const RISK_WRITE_REFUSAL =
  'Authoring the risk register is limited to Admins and to the Region or Entity Admin whose ' +
  'scope contains the site. A Site Admin may read and export a risk assessment but not write ' +
  'one: the residual score is what decides whether a control regime applies to their site.'

const asSiteTarget = (s: Pick<Site, 'siteId' | 'region' | 'entity'>) => ({
  siteId: s.siteId,
  region: s.region,
  entity: s.entity,
})

// ── The register ─────────────────────────────────────────────────────────────

export interface RiskRow {
  readonly summary: RiskSummary
  readonly siteName: string
  readonly siteCode: string
  /**
   * Per row, because a Region Admin's list can contain assessments they may not
   * write — one reached by an entity grant that crosses into another region. One
   * blanket check would be wrong for exactly the users the scope model exists for.
   */
  readonly editable: boolean
}

export interface RiskRegister {
  readonly rows: readonly RiskRow[]
  readonly stats: RiskRegisterStats
  /** Whether to offer the "New assessment" control at all. */
  readonly canCreate: boolean
}

/**
 * The assessments this caller may see.
 *
 * ── Why the accessible-site list is fetched first ────────────────────────────
 *
 * Region and entity are independent axes, so "assessments I can reach" is a UNION
 * of predicates and Firestore has no OR across different fields. The site register
 * is small and bounded, so it is read and filtered in memory by the same
 * `accessibleSites`/`can` functions the domain tests use, and the resulting site
 * ids are handed to the record query as an `in`. The adapter chunks that list past
 * Firestore's 30-value cap and merges the pages — see query-translate.ts.
 *
 * This is the opposite trade-off from `listAccessibleSites`, and deliberately so:
 * a site register is hundreds of rows, a hazard register across a national estate
 * is tens of thousands, so THAT one is filtered by query and this one in memory.
 */
export async function listRiskAssessments(principal: Principal): Promise<RiskRegister> {
  // A caller who holds `view:risk` nowhere is refused outright rather than shown
  // an empty register — "no hazards recorded" and "you may not see the hazards"
  // call for completely different actions.
  if (!permissionsFor(principal.assignments).has('view:risk')) {
    throw new ForbiddenError('view:risk')
  }

  const sites = await listAccessibleSites(principal)
  const readable = sites.filter((s) => canViewRisk(principal, asSiteTarget(s)))
  const byId = new Map(readable.map((s) => [s.siteId, s]))

  const page = await repoFor(principal).query<RiskAssessment>(COLLECTION, {
    where: [isIn('siteId', [...byId.keys()])],
    orderBy: [asc('ref')],
    limit: PAGE_LIMIT,
  })

  const clock = createClock()
  const rows: RiskRow[] = []

  for (const record of page.rows) {
    const site = byId.get(record.siteId)
    // A record whose site the caller cannot reach is dropped rather than rendered
    // with a blank site. The query already filtered by site id, so this is
    // belt-and-braces against a stale denormalised placement.
    if (!site) continue

    // "Overdue" is judged against the SITE's local date, not the server's. A
    // server in UTC serving Asia/Kolkata disagrees with that site about which day
    // it is for five and a half hours out of every twenty-four.
    const today = clock.today(site.timeZone)
    const target = asRiskTarget(record)

    rows.push({
      summary: summariseRisk(record, today),
      siteName: site.name,
      siteCode: site.code,
      editable: canUpdateRiskAssessment(principal, target, target),
    })
  }

  // Worst first: a register sorted by reference is a filing cabinet, sorted by
  // residual risk it is a work list.
  rows.sort((a, b) => compareRiskUrgency(a.summary, b.summary))

  return {
    rows,
    stats: summariseRegister(rows.map((r) => r.summary)),
    canCreate: readable.some((s) => canCreateRiskAssessment(principal, asSiteTarget(s))),
  }
}

/**
 * One assessment, for the edit form.
 *
 * A record the caller may not view is reported as NOT FOUND, not as forbidden.
 * Confirming that a hazard exists at a site somebody has no access to leaks the
 * shape of the estate — the same reasoning as the site edit page.
 */
export async function getRiskAssessment(
  principal: Principal,
  id: string,
): Promise<RiskAssessment> {
  const record = await repoFor(principal).get<RiskAssessment>(COLLECTION, id)
  if (!record || record.deletedAt !== null) throw new RiskAssessmentNotFound(id)
  if (!canViewRisk(principal, asRiskTarget(record))) throw new RiskAssessmentNotFound(id)
  return record
}

// ── What the form needs ──────────────────────────────────────────────────────

export interface RiskFormContext {
  readonly schema: ModuleSchema
  /** Sites offered in the schema's `site`-typed field. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
}

/**
 * The schema and the site choices for a create form.
 *
 * Only sites the caller may actually author at are offered. Presentation only —
 * `createRiskAssessment` still decides, and a crafted POST bypasses the dropdown
 * entirely — but offering a site whose every submission would be refused wastes
 * the whole form before saying no.
 */
export async function riskFormContext(principal: Principal): Promise<RiskFormContext> {
  const schema = await getSchema(principal, RISK_MODULE_ID)
  if (!schema) throw new RiskSchemaMissing()

  const sites = await listAccessibleSites(principal)
  return {
    schema,
    siteOptions: sites
      .filter((s) => canCreateRiskAssessment(principal, asSiteTarget(s)))
      .map((s) => ({ value: s.siteId, label: `${s.code} — ${s.name}` })),
  }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * The keys the server owns. A submitted value for any of these is ignored.
 *
 * `ref`, `siteId`, `region` and `entity` are identity and placement: the register
 * derives them from the site table and the security rules freeze `siteId` on
 * update, so accepting them from a form would at best be a no-op and at worst an
 * attempt to relabel a record into another scope.
 */
const SERVER_OWNED = ['ref', 'region', 'entity', 'status', 'schemaVersion'] as const

type Values = Record<string, unknown>

/**
 * Storage shape for validated values.
 *
 * The only transformation is blank → null on date fields, and it matters: a
 * stored `reviewDueDate` of `''` compares as LESS than any real date, so a blank
 * review date would read as overdue and fill the register with red rows nobody
 * can clear. `reviewState` guards against it too; this stops it being written.
 */
function forStorage(schema: ModuleSchema, values: Values): Values {
  const out: Values = {}
  for (const [key, value] of Object.entries(values)) {
    const field = schema.fields.find((f) => f.key === key)
    if (field?.type === 'date' && (value === '' || value === undefined)) {
      out[key] = null
      continue
    }
    if (value === undefined) continue
    out[key] = value
  }
  return out
}

const withoutServerOwned = (values: Values): Values => {
  const out = { ...values }
  for (const key of SERVER_OWNED) delete out[key]
  return out
}

/**
 * Create an assessment.
 *
 * `ref` is the document id, exactly as a site's `code` is. That makes the
 * reference a natural key, so a duplicate create FAILS rather than quietly
 * producing a second hazard record carrying the same reference in an audit.
 */
export async function createRiskAssessment(
  principal: Principal,
  submitted: Values,
): Promise<{ id: string; ref: string }> {
  const schema = await getSchema(principal, RISK_MODULE_ID)
  if (!schema) throw new RiskSchemaMissing()

  const values = withoutServerOwned(submitted)

  // Two layers, one call: the schema validates each field, then the risk rules add
  // what a schema cannot say — that the four matrix ratings are whole numbers 1–5,
  // and that residual risk does not exceed inherent risk.
  const errors = validateRiskAssessment(schema, values)
  if (errors.length > 0) throw new RiskValidationFailed(errors)

  const siteId = typeof values['siteId'] === 'string' ? values['siteId'] : ''
  const sites = await listAccessibleSites(principal)
  const site = sites.find((s) => s.siteId === siteId)
  if (!site) {
    // Reported against the field rather than as a refusal: from the assessor's
    // side this is a wrong answer in a dropdown, not a missing permission.
    throw new RiskValidationFailed([
      { field: 'siteId', message: 'Choose a site you have access to.' },
    ])
  }

  const target = asSiteTarget(site)
  if (!canCreateRiskAssessment(principal, target)) {
    throw new ForbiddenError(`create:risk — ${RISK_WRITE_REFUSAL}`)
  }

  const clock = createClock()
  const ref = riskRef(
    schema.granularity.numbering,
    site.siteId,
    clock.today(site.timeZone),
    clock.now(),
  )

  const draft = {
    ...forStorage(schema, values),
    ref,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    schemaVersion: schema.version,
    // The entry stage comes from the schema's workflow, so an org that renames its
    // stages does not end up with records parked in one that no longer exists.
    status: schema.granularity.workflow[0] ?? 'draft',
  } as unknown as RiskAssessmentInput

  const repo = repoFor(principal)
  const clash = await repo.get<RiskAssessment>(COLLECTION, ref)
  if (clash) throw new DuplicateRiskRef(ref)

  await repo.create<RiskAssessmentInput>(COLLECTION, draft, ref)
  return { id: ref, ref }
}

/**
 * Update an assessment.
 *
 * ── The MERGED record is validated, not the patch ────────────────────────────
 *
 * Validating the patch alone would let a partial edit pass while leaving the
 * stored record invalid: a patch that lowers only `inherentSeverity` never gets
 * compared against the residual pair, which is precisely the case the
 * residual-≤-inherent rule exists to catch. So the current record and the patch
 * are merged and the whole thing is validated.
 *
 * It is validated against the schema in force NOW, not the version the record was
 * captured under. A record RENDERS under its pinned version — that is what keeps
 * history readable — but an edit is a new statement and has to satisfy today's
 * rules. See the `becomes required` warning in assessSchemaChange.
 */
export async function updateRiskAssessment(
  principal: Principal,
  id: string,
  patch: Values,
): Promise<void> {
  const schema = await getSchema(principal, RISK_MODULE_ID)
  if (!schema) throw new RiskSchemaMissing()

  const repo = repoFor(principal)
  const current = await repo.get<RiskAssessment>(COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new RiskAssessmentNotFound(id)

  // Existing values, narrowed to the schema's field space. The base-document
  // fields are not part of the form and must not be fed to a field validator.
  const existingValues = schemaFieldValues(schema, current as unknown as Values)

  // `siteId` is not editable. A hazard assessment is about an activity at a PLACE:
  // moving one to another site does not amend a judgement, it makes a different
  // one, and it would move the record between scopes. The rules freeze siteId on
  // update, so accepting it here would produce a write the datastore then denies.
  const safePatch = withoutServerOwned(patch)
  delete safePatch['siteId']

  const merged = { ...existingValues, ...safePatch }
  const errors = validateRiskAssessment(schema, merged)
  if (errors.length > 0) throw new RiskValidationFailed(errors)

  // Same placement twice: this asks about editing in place, which is the only
  // shape of edit this module allows. The two-placement form of the check is what
  // makes a relocation impossible for a scoped admin, and it is exercised
  // wherever a relocation is actually representable.
  const target = asRiskTarget(current)
  if (!canUpdateRiskAssessment(principal, target, target)) {
    throw new ForbiddenError(`edit:risk — ${RISK_WRITE_REFUSAL}`)
  }

  await repo.update<RiskAssessment>(
    COLLECTION,
    id,
    forStorage(schema, safePatch) as Partial<RiskAssessment>,
  )
}

/**
 * Withdraw an assessment.
 *
 * Soft delete, always. A hazard that was assessed and then destroyed leaves a hole
 * in the audit trail exactly where an investigator would look, so there is no hard
 * delete on this path — `Repository.purge` is reachable only from retention jobs,
 * and rules/45-risk.rules denies `delete` to everyone including Admin.
 */
export async function withdrawRiskAssessment(principal: Principal, id: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<RiskAssessment>(COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new RiskAssessmentNotFound(id)

  if (!canDeleteRiskAssessment(principal, asRiskTarget(current))) {
    throw new ForbiddenError(`delete:risk — ${RISK_WRITE_REFUSAL}`)
  }

  await repo.softDelete(COLLECTION, id)
}
