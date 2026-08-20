import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  INCIDENT_COLLECTION,
  can,
  fieldsRequiringSeal,
  schemaFieldValues,
  validateSealedRecord,
  type FieldError,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
} from '@weehs/domain'
import { asc, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getIncident } from './incidents'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'

// ─────────────────────────────────────────────────────────────────────────────
// Injury records: the clinical detail behind an incident.
//
// ── What this layer does and does not see ────────────────────────────────────
//
// Everything it stores and returns for a sensitive field is an envelope string. It
// cannot read a name, a treatment, or a medication, and there is no code path here that
// could — the medical private key is never sent to the server.
//
// So two independent things decide what a person sees:
//
//   PERMISSION decides whether they get the row at all. A Site Admin does, because they
//   need to know an injury exists at their site and how many days were lost.
//
//   THE KEY decides whether the clinical fields inside it are readable. A Site Admin
//   holds no medical key, so those fields come back as ciphertext and their browser
//   removes them.
//
// That separation is the whole design: widening a permission by accident does not widen
// what can be read, because the second gate is arithmetic rather than policy.
// ─────────────────────────────────────────────────────────────────────────────

export const INJURIES_SUBCOLLECTION = 'injuries'
export const INJURY_MODULE_ID = 'injuries'

const collectionFor = (incidentId: string) =>
  `${INCIDENT_COLLECTION}/${incidentId}/${INJURIES_SUBCOLLECTION}`

export class InjuryInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid injury record: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'InjuryInvalid'
  }
}

export class InjuryNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No injury record ${id}`)
    this.name = 'InjuryNotFound'
  }
}

export class SchemaMissing extends Error {
  readonly status = 500
  constructor() {
    super('No injury schema is configured for this organization.')
    this.name = 'SchemaMissing'
  }
}

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

export interface InjuryContext {
  readonly schema: ModuleSchema
  /** Fields the browser must seal before submitting. */
  readonly mustSeal: readonly string[]
  readonly target: RecordTarget
}

/**
 * What a client needs before it can write an injury record.
 *
 * `mustSeal` is returned rather than left for the client to derive from the schema: if
 * the two ever walked the schema differently, the mismatch would show up as a clinical
 * field stored in the clear, which is the failure mode nobody notices.
 */
export async function injuryContext(
  principal: Principal,
  incidentId: string,
): Promise<InjuryContext> {
  const incident = await getIncident(principal, incidentId)
  if (!incident) throw new InjuryNotFound(incidentId)

  const schema = await getSchema(principal, INJURY_MODULE_ID)
  if (!schema) throw new SchemaMissing()

  return {
    schema,
    mustSeal: fieldsRequiringSeal(schema),
    target: {
      siteId: incident.siteId,
      region: incident.region,
      entity: incident.entity,
    },
  }
}

/**
 * Injury records for an incident, sealed fields intact.
 *
 * Returns ciphertext. Whether the caller can make sense of it is decided in their
 * browser by whether they hold the medical key — not here.
 */
export async function listInjuries(
  principal: Principal,
  incidentId: string,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  const incident = await getIncident(principal, incidentId)
  if (!incident) return []

  const target: RecordTarget = {
    siteId: incident.siteId,
    region: incident.region,
    entity: incident.entity,
  }
  if (!can(principal, 'view:injury', target)) throw new ForbiddenError('view:injury')

  const page = await repoFor(principal).query<Record<string, unknown>>(
    collectionFor(incidentId),
    { limit: 100, orderBy: [asc('createdAt')] },
  )
  return page.rows
}

/**
 * Create an injury record from values already sealed in the browser.
 *
 * The server validates what it can still read and refuses anything sensitive that
 * arrived unsealed — see validateSealedRecord. It cannot check that a name is a
 * plausible name, and does not pretend to.
 */
export async function createInjury(
  principal: Principal,
  incidentId: string,
  values: Readonly<Record<string, unknown>>,
): Promise<{ id: string }> {
  const { schema, target } = await injuryContext(principal, incidentId)

  if (!can(principal, 'create:injury', target)) throw new ForbiddenError('create:injury')

  const errors = validateSealedRecord(schema, values)
  if (errors.length > 0) throw new InjuryInvalid(errors)

  const repo = repoFor(principal)
  const { id } = await repo.create<Record<string, unknown>>(collectionFor(incidentId), {
    ...values,
    incidentId,
    siteId: target.siteId,
    region: target.region,
    entity: target.entity,
    schemaVersion: schema.version,
  })

  return { id }
}

export async function updateInjury(
  principal: Principal,
  incidentId: string,
  injuryId: string,
  values: Readonly<Record<string, unknown>>,
): Promise<void> {
  const { schema, target } = await injuryContext(principal, incidentId)

  if (!can(principal, 'edit:injury', target)) throw new ForbiddenError('edit:injury')

  const repo = repoFor(principal)
  const current = await repo.get<Record<string, unknown>>(collectionFor(incidentId), injuryId)
  if (!current || current['deletedAt'] !== null) throw new InjuryNotFound(injuryId)

  // ── Why the merged record is validated, and what that costs here ────────────
  //
  // Elsewhere a patch is merged with the stored record before validation, so a partial
  // edit cannot leave the whole invalid. That works because the server can read the
  // stored values. Here it cannot: merging sealed with sealed just yields sealed, and
  // required-field presence is the only thing that survives the merge meaningfully.
  //
  // That is the honest limit of server-side validation under end-to-end encryption. The
  // browser validates the merged record in full before sealing, because it is the only
  // party that can.
  //
  // Only the schema's own fields are taken from the stored record. An injury document
  // also carries id, orgId, incidentId, siteId, region, entity, schemaVersion, the audit
  // stamps and deletedAt — none of them form fields, and the unknown-key check would
  // report every one, failing every edit with errors naming fields nobody submitted.
  // That check still runs in full over `values`, which is the half it is for.
  const merged = { ...schemaFieldValues(schema, current), ...values }
  const errors = validateSealedRecord(schema, merged)
  if (errors.length > 0) throw new InjuryInvalid(errors)

  const { incidentId: _i, siteId: _s, region: _r, entity: _e, schemaVersion: _v, ...safe } =
    values as Record<string, unknown>

  await repo.update<Record<string, unknown>>(collectionFor(incidentId), injuryId, safe)
}

/** How many injury records an incident has. Used by the closure guard. */
export async function countInjuries(principal: Principal, incidentId: string): Promise<number> {
  return repoFor(principal).count(collectionFor(incidentId), {})
}
