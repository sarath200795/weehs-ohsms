import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  INCIDENT_COLLECTION,
  INCIDENT_MODULE_ID,
  accessibleSites,
  can,
  closureBlockers,
  counterKey,
  formatRefNo,
  incidentCrossFieldErrors,
  initialStage,
  requiresInjuryRecord,
  schemaFieldValues,
  validateSealedRecord,
  yearOf,
  type ClosureBlocker,
  type FieldError,
  type Incident,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
} from '@weehs/domain'
import { asc, desc, isIn, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { openActionCountFor } from './actions-tracker'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// Incidents: reads, writes and reference-number allocation.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_LIMIT = 200

export class IncidentInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid incident: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'IncidentInvalid'
  }
}

export class IncidentNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No incident ${id}`)
    this.name = 'IncidentNotFound'
  }
}

export class SchemaMissing extends Error {
  readonly status = 500
  constructor() {
    super('No incident schema is configured for this organization.')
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

const asTarget = (r: Pick<Incident, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: r.siteId,
  region: r.region,
  entity: r.entity,
})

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
 * Reading the highest existing reference and adding one is the obvious
 * implementation and is wrong the first time two people report an incident at the
 * same site within the same second: both read the same maximum, both write the same
 * number, and two different events become indistinguishable in every report, email
 * and regulatory filing that quotes the reference. It cannot be corrected afterwards
 * without invalidating whatever has already been sent out.
 *
 * A transaction on a counter document makes the increment serialise. Firestore
 * retries the transaction on contention rather than interleaving it, which is
 * exactly the guarantee needed here.
 */
/**
 * ── The contention limit, measured ───────────────────────────────────────────
 *
 * A single counter document serialises, which is the point — but it also caps
 * throughput. Measured against the emulator, 25 simultaneous allocations at one site
 * exhaust Firestore's own retry budget and surface as `ABORTED: Transaction lock
 * timeout`. Firestore sustains roughly one write per second per document.
 *
 * That failure is SAFE: an aborted transaction allocates nothing, so contention produces
 * an error rather than two incidents sharing a reference. But an error is still a report
 * somebody could not file, so it is retried here with backoff and jitter — the jitter
 * matters, because synchronised retries reproduce the collision that caused them.
 *
 * ── Why not sharded counters ─────────────────────────────────────────────────
 *
 * The standard fix for counter contention is N sub-counters picked at random and summed.
 * It is deliberately NOT used here, because it gives up contiguity: references would
 * become unique but gappy, and an auditor asking "where is INC-BLR001-2026-007" deserves
 * a better answer than "that shard had not been used yet".
 *
 * The trade is right for this domain. One site does not report twenty-five incidents in a
 * second; if that ever changes — a bulk import, or an integration filing on behalf of many
 * sites — sharding becomes correct and contiguity has to be given up knowingly.
 */
const ALLOCATION_ATTEMPTS = 5

async function allocateSequence(
  principal: Principal,
  schema: ModuleSchema,
  siteCode: string,
  year: number,
): Promise<number> {
  const key = counterKey(schema, siteCode, year)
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
      // Exponential backoff with full jitter. Without the jitter, every contending caller
      // waits the same interval and collides again on the same schedule.
      const base = 50 * 2 ** attempt
      await new Promise((resolve) => setTimeout(resolve, Math.random() * base))
    }
  }

  throw new Error(
    `Could not allocate a reference number for ${siteCode} after ${ALLOCATION_ATTEMPTS} attempts. ` +
      `Too many incidents are being reported at this site at once — nothing was saved, so ` +
      `re-submitting is safe. (${lastError instanceof Error ? lastError.message : 'unknown'})`,
  )
}

// ── Reads ────────────────────────────────────────────────────────────────────

export interface IncidentFormContext {
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly sites: readonly Site[]
}

export async function incidentFormContext(principal: Principal): Promise<IncidentFormContext> {
  const [schema, sites] = await Promise.all([
    getSchema(principal, INCIDENT_MODULE_ID),
    listAccessibleSites(principal),
  ])
  if (!schema) throw new SchemaMissing()

  return {
    schema,
    sites,
    siteOptions: sites.map((s) => ({ value: s.siteId, label: `${s.code} — ${s.name}` })),
  }
}

/**
 * Incidents the caller may see.
 *
 * Fans out over the caller's accessible sites rather than reading the collection and
 * filtering: incidents run into the hundreds of thousands, so the site-register
 * approach used for Sites itself does not transfer. The adapter chunks the `in`
 * clause when a Region Admin holds more sites than Firestore accepts at once.
 */
export async function listIncidents(principal: Principal): Promise<readonly Incident[]> {
  const sites = await listAccessibleSites(principal)
  const reachable = accessibleSites(
    principal,
    sites.map((s) => ({ siteId: s.siteId, region: s.region, entity: s.entity })),
  ).map((s) => s.siteId)

  if (reachable.length === 0) return []

  const page = await repoFor(principal).query<Incident>(INCIDENT_COLLECTION, {
    limit: PAGE_LIMIT,
    where: [isIn('siteId', reachable)],
    orderBy: [desc('occurredAt')],
  })
  return page.rows
}

export async function getIncident(principal: Principal, id: string): Promise<Incident | null> {
  const record = await repoFor(principal).get<Incident>(INCIDENT_COLLECTION, id)
  if (!record || record.deletedAt !== null) return null
  if (!can(principal, 'view:incident', asTarget(record))) return null
  return record
}

/** How many injury records hang off this incident. */
export async function injuryCount(principal: Principal, incidentId: string): Promise<number> {
  return repoFor(principal).count(`${INCIDENT_COLLECTION}/${incidentId}/injuries`, {})
}

// ── Writes ───────────────────────────────────────────────────────────────────

function validate(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
  today: string,
): FieldError[] {
  // validateSealedRecord rather than validateAgainstSchema: by the time a record reaches
  // here, narrative and probableCause are envelope strings. The full validator would
  // reject them as the wrong type, and skipping validation entirely would leave the only
  // check on the record one the caller controls.
  const schemaErrors = validateSealedRecord(schema, values)
  const rejected = new Set(schemaErrors.map((e) => e.field))
  // Cross-field rules only for fields the schema validator did not already reject,
  // so one mistake never produces two messages.
  const cross = incidentCrossFieldErrors(values, today).filter((e) => !rejected.has(e.field))
  return [...schemaErrors, ...cross]
}

export async function createIncident(
  principal: Principal,
  values: Readonly<Record<string, unknown>>,
): Promise<{ id: string; refNo: string }> {
  const { schema, sites } = await incidentFormContext(principal)
  const clock = createClock()

  const siteId = String(values['siteId'] ?? '')
  const site = sites.find((s) => s.siteId === siteId)
  if (!site) {
    throw new IncidentInvalid([
      { field: 'siteId', message: 'Choose a site you have access to.' },
    ])
  }

  const today = safeToday(site.timeZone)
  const errors = validate(schema, values, today)
  if (errors.length > 0) throw new IncidentInvalid(errors)

  const target: RecordTarget = { siteId, region: site.region, entity: site.entity }
  if (!can(principal, 'create:incident', target)) throw new ForbiddenError('create:incident')

  const occurredAt = String(values['occurredAt'] ?? `${today}T00:00:00.000Z`)
  const sequence = await allocateSequence(
    principal,
    schema,
    site.code,
    yearOf(occurredAt, today),
  )
  const refNo = formatRefNo({
    prefix: schema.granularity.numbering.prefix,
    siteCode: site.code,
    year: yearOf(occurredAt, today),
    sequence,
  })

  const now = new Date(clock.now()).toISOString()
  const repo = repoFor(principal)

  const { id } = await repo.create<Record<string, unknown>>(INCIDENT_COLLECTION, {
    ...values,
    refNo,
    siteId,
    region: site.region,
    entity: site.entity,
    schemaVersion: schema.version,
    reportable: values['reportable'] === true,
    notifiedAt: null,

    ...initialStage(schema, now),
  })

  return { id, refNo }
}

export async function updateIncident(
  principal: Principal,
  id: string,
  values: Readonly<Record<string, unknown>>,
): Promise<void> {
  const current = await getIncident(principal, id)
  if (!current) throw new IncidentNotFound(id)

  const { schema, sites } = await incidentFormContext(principal)
  const site = sites.find((s) => s.siteId === current.siteId)
  const today = safeToday(site?.timeZone ?? 'Asia/Kolkata')

  // Validate the MERGED record, not the patch. A patch that only changes one field
  // would otherwise never have the rest checked, and could leave the stored record
  // invalid.
  //
  // ── Why only the SCHEMA's fields are merged in ────────────────────────────────
  //
  // Merging the whole stored document looked equivalent and was not: a stored incident
  // also carries `refNo`, `id`, `orgId`, `status`, `stageHistory`, `createdAt` and the
  // rest of the system's own bookkeeping, none of which are schema fields. The
  // validator reports an unknown key as an error — correctly, because for a SUBMITTED
  // form it means a stale client — so every one of those became a validation failure
  // and every incident PATCH returned 422. Editing an incident was impossible.
  //
  // The intent was "check the whole record, not just the patch", and merging the
  // schema's own fields serves that intent exactly. The system fields were never the
  // form's to send, and are stripped from the write below in any case.
  const merged = {
    ...schemaFieldValues(schema, current as unknown as Record<string, unknown>),
    ...values,
  }

  const errors = validate(schema, merged, today)
  if (errors.length > 0) throw new IncidentInvalid(errors)

  if (!can(principal, 'edit:incident', asTarget(current))) throw new ForbiddenError('edit:incident')

  // Fields the server owns. A form must not be able to set its own reference number,
  // move the record between sites, or advance its own stage — that last one is what
  // would let a reporter close an incident in the act of filing it.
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

  await repoFor(principal).update<Record<string, unknown>>(INCIDENT_COLLECTION, id, safe)
}

/** Record that the authority has been notified. */
export async function recordNotification(principal: Principal, id: string): Promise<void> {
  const current = await getIncident(principal, id)
  if (!current) throw new IncidentNotFound(id)
  if (!can(principal, 'edit:incident', asTarget(current))) throw new ForbiddenError('edit:incident')

  const clock = createClock()
  await repoFor(principal).update<Record<string, unknown>>(INCIDENT_COLLECTION, id, {
    notifiedAt: new Date(clock.now()).toISOString(),
  })
}

// ── Closure guard ────────────────────────────────────────────────────────────

/**
 * What stops this incident being closed, if anything.
 *
 * Exposed so the shared stage machine can consult it without knowing anything about
 * incidents. `advanceStage` takes this as an opaque guard, which is what keeps one
 * generic transition implementation from growing a special case per module.
 */
export async function incidentClosureBlockers(
  principal: Principal,
  id: string,
): Promise<readonly ClosureBlocker[]> {
  const incident = await getIncident(principal, id)
  if (!incident) return []

  const values = incident as unknown as Record<string, unknown>
  const probableCause = values['probableCause']

  // Fetched rather than read off the incident: actions live in their own collection, so
  // the count has to be asked for. ClosureContext requires it, which is what stops a
  // future caller from quietly closing an incident that still has outstanding work.
  const [injuries, openActions] = await Promise.all([
    requiresInjuryRecord(incident.classification) ? injuryCount(principal, id) : 0,
    openActionCountFor(principal, 'incident', id),
  ])

  return closureBlockers({
    incident: {
      classification: incident.classification,
      reportable: incident.reportable === true,
      notifiedAt: incident.notifiedAt ?? null,
    },
    injuryCount: injuries,
    hasProbableCause: typeof probableCause === 'string' && probableCause.trim() !== '',
    openActionCount: openActions,
  })
}

function safeToday(timeZone: string): string {
  const clock = createClock()
  try {
    return clock.today(timeZone)
  } catch {
    return clock.today('UTC')
  }
}

export { asc }
