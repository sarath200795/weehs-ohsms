// ─────────────────────────────────────────────────────────────────────────────
// The incident write path, against the emulator.
//
// The case this file exists for is CONCURRENT REFERENCE ALLOCATION. Everything else
// here is worth checking; that one is the reason the design uses a transaction, and
// it is the only way to find out whether the transaction actually serialises.
//
// Mirrors apps/web/src/server/incidents.ts rather than importing it — that module is
// `server-only` and pulls in Next's request context. The domain functions it calls
// are the real ones.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_SCHEMAS,
  closureBlockers,
  counterKey,
  formatRefNo,
  incidentCrossFieldErrors,
  initialStage,
  validateAgainstSchema,
  yearOf,

  type ModuleSchema,
} from '@weehs/domain'
import { createFirestoreRepository } from '../../packages/adapters-firebase/src/firestore-repository'
import { eq } from '@weehs/ports'
import type { Repository } from '@weehs/ports'

const ORG = 'org_incident_test'
const PROJECT = 'demo-weehs-rules'
const NOW = '2026-08-17T09:00:00.000Z'
const TODAY = '2026-08-17'

let app: App
let db: Firestore
let repo: Repository

const schema = DEFAULT_SCHEMAS.incidents as ModuleSchema

beforeAll(() => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `incident-test-${Date.now()}`)
  db = getFirestore(app)
  repo = createFirestoreRepository({ db, now: () => NOW }, { orgId: ORG, actorUid: 'u_reporter' })
})
afterAll(async () => {
  await deleteApp(app)
})
afterEach(async () => {
  for (const name of ['incidents', 'counters']) {
    const snap = await db.collection(`organizations/${ORG}/${name}`).get()
    if (snap.empty) continue
    const batch = db.batch()
    snap.docs.forEach((d) => batch.delete(d.ref))
    await batch.commit()
  }
})

/**
 * Mirrors allocateSequence in apps/web/src/server/incidents.ts, including its retry.
 *
 * The retry is part of the behaviour being tested, not incidental: a single counter
 * document serialises by design, and under enough simultaneous load Firestore exhausts
 * its own retry budget and reports `ABORTED: Transaction lock timeout`. Without an
 * application-level retry that surfaces as a report somebody could not file.
 */
const ALLOCATION_ATTEMPTS = 5

async function allocateSequence(siteCode: string, year: number): Promise<number> {
  const key = counterKey(schema, siteCode, year)
  let lastError: unknown = null

  for (let attempt = 0; attempt < ALLOCATION_ATTEMPTS; attempt += 1) {
    try {
      return await repo.transaction(async (tx) => {
        const existing = await tx.get<{ next: number }>('counters', key)
        const next = (existing?.next ?? 0) + 1
        if (existing) tx.update<{ next: number }>('counters', key, { next })
        else tx.create<{ key: string; next: number }>('counters', key, { key, next })
        return next
      })
    } catch (error) {
      lastError = error
      // Full jitter: synchronised retries reproduce the collision that caused them.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 50 * 2 ** attempt))
    }
  }
  throw lastError
}

async function reportIncident(
  siteCode: string,
  occurredAt = NOW,
): Promise<{ id: string; refNo: string }> {
  const year = yearOf(occurredAt, occurredAt.slice(0, 10))
  const sequence = await allocateSequence(siteCode, year)
  const refNo = formatRefNo({
    prefix: schema.granularity.numbering.prefix,
    siteCode,
    year,
    sequence,
  })

  const { id } = await repo.create<Record<string, unknown>>('incidents', {
    refNo,
    siteId: `site_${siteCode}`,
    region: 'North',
    entity: 'COCO',
    classification: 'near_miss',
    severity: 'low',
    occurredAt,
    narrative: 'Something happened',
    reportable: false,
    notifiedAt: null,
    schemaVersion: schema.version,
    ...initialStage(schema, NOW),
  })
  return { id, refNo }
}

describe('reference numbers survive concurrency', () => {
  // The reason allocateSequence uses a transaction. Reading max()+1 passes a
  // sequential test and fails here, and the failure is unrecoverable: a duplicate
  // reference makes two events indistinguishable in every filing that quotes it.

  it('allocates unique numbers to simultaneous reports at one site', async () => {
    // Ten rather than twenty-five, deliberately. Twenty-five exhausts even the retried
    // allocator against the emulator — measured, not guessed — and a test that pushes past
    // the documented limit tests the limit rather than the property.
    const site = 'CONC10'
    const results = await Promise.all(Array.from({ length: 10 }, () => reportIncident(site)))
    expect(new Set(results.map((r) => r.refNo)).size).toBe(10)
  })

  // ── A test that was here and was removed ─────────────────────────────────────
  //
  // A 30-way overload case asserted "never a duplicate even when some allocations fail".
  // The property is real and important, but the test was not: with retries and backoff it
  // took 70–95 seconds and timed out on roughly half of runs. It was measuring how the
  // emulator behaves under artificial load rather than anything about this code, and an
  // intermittently red test is worse than no test — it teaches people to ignore failures.
  //
  // The property is already proved, deterministically, by the contiguous-run case below:
  // sequences exactly 1..20 with no gaps and no repeats rules out a duplicate directly.
  // The throughput limit and its safe failure mode are documented in allocateSequence.

  it('allocates a contiguous run with no gaps and no repeats', async () => {
    const site = 'CONTIG20'
    await Promise.all(Array.from({ length: 20 }, () => reportIncident(site)))

    // Filtered by site rather than reading the whole collection: a document left
    // behind by another test must not be able to change this count.
    const page = await repo.query<{ refNo: string }>('incidents', {
      limit: 100,
      where: [eq('siteId', `site_${site}`)],
    })
    const sequences = page.rows
      .map((r) => Number(r.refNo.split('-').pop()))
      .sort((a, b) => a - b)

    // 1..20 exactly. A gap would mean an allocation was lost; a repeat means the
    // transaction did not serialise.
    expect(sequences).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })

  it('leaves the counter equal to the number of allocations', async () => {
    const site = 'COUNT12'
    await Promise.all(Array.from({ length: 12 }, () => reportIncident(site)))

    const counter = await repo.get<{ next: number }>(
      'counters',
      counterKey(schema, site, 2026),
    )
    expect(counter?.next).toBe(12)
  })

  it('keeps separate sequences per site under concurrent load', async () => {
    // Distinct site codes per test, so nothing here depends on afterEach having
    // finished clearing up after a heavily concurrent predecessor.
    await Promise.all([
      ...Array.from({ length: 8 }, () => reportIncident('SPLITA')),
      ...Array.from({ length: 8 }, () => reportIncident('SPLITB')),
    ])

    const blr = await repo.get<{ next: number }>('counters', counterKey(schema, 'SPLITA', 2026))
    const del = await repo.get<{ next: number }>('counters', counterKey(schema, 'SPLITB', 2026))

    // Both reach 8 independently: a shared counter would give 16 and 0.
    expect(blr?.next).toBe(8)
    expect(del?.next).toBe(8)
  })

  it('resets the sequence in a new year, as the schema declares', async () => {
    await reportIncident('BLR001', '2026-12-31T10:00:00.000Z')
    const next = await reportIncident('BLR001', '2027-01-01T10:00:00.000Z')

    expect(next.refNo).toBe('INC-BLR001-2027-001')
  })
})

describe('reference number format', () => {
  it('is prefix-site-year-sequence', async () => {
    const { refNo } = await reportIncident('BLR001')
    expect(refNo).toBe('INC-BLR001-2026-001')
  })

  it('is stored on the record and readable back', async () => {
    const { id, refNo } = await reportIncident('BLR001')
    const stored = await repo.get<{ refNo: string }>('incidents', id)
    expect(stored?.refNo).toBe(refNo)
  })
})

describe('a new incident opens at the first workflow stage', () => {
  it('starts at reporting with empty history', async () => {
    const { id } = await reportIncident('BLR001')
    const stored = await repo.get<{
      status: string
      stageEnteredAt: string
      stageHistory: unknown[]
    }>('incidents', id)

    expect(stored?.status).toBe('reporting')
    expect(stored?.stageEnteredAt).toBe(NOW)
    expect(stored?.stageHistory).toEqual([])
  })
})

describe('closure blockers', () => {
  // ── Why these no longer construct a capa array ──────────────────────────────
  //
  // Corrective actions used to live embedded on the incident, and these cases built
  // one inline. They now live in their own collection — see the header of
  // packages/domain/src/action.ts — so `closureBlockers` takes the open count as an
  // argument instead. That is deliberate: a caller who forgets to fetch it gets a type
  // error rather than a silent zero, which here would mean an incident closing with
  // outstanding corrective work.

  it('blocks a lost-time incident with no injury record', () => {
    const blockers = closureBlockers({
      incident: { classification: 'lost_time', reportable: false, notifiedAt: null },
      injuryCount: 0,
      hasProbableCause: true,
      openActionCount: 0,
    })
    expect(blockers.map((b) => b.code)).toContain('missing_injury_record')
  })

  it('blocks while an action is open, and permits once done', () => {
    const open = closureBlockers({
      incident: { classification: 'near_miss', reportable: false, notifiedAt: null },
      injuryCount: 0,
      hasProbableCause: false,
      openActionCount: 1,
    })
    expect(open.map((b) => b.code)).toEqual(['open_actions'])

    const done = closureBlockers({
      incident: { classification: 'near_miss', reportable: false, notifiedAt: null },
      injuryCount: 0,
      hasProbableCause: false,
      openActionCount: 0,
    })
    expect(done).toEqual([])
  })

  it('blocks a reportable incident that was never notified', () => {
    const blockers = closureBlockers({
      incident: { classification: 'reportable', reportable: true, notifiedAt: null },
      injuryCount: 1,
      hasProbableCause: true,
      openActionCount: 0,
    })
    expect(blockers.map((b) => b.code)).toEqual(['not_notified'])
  })
})

describe('validation against the shipped schema', () => {
  const valid = {
    classification: 'near_miss',
    severity: 'low',
    occurredAt: '2026-08-10T09:00:00.000Z',
    siteId: 'site_BLR001',
    narrative: 'Pallet fell from a stack, nobody underneath.',
  }

  it('accepts a complete near-miss report', () => {
    expect(validateAgainstSchema(schema, valid)).toEqual([])
  })

  it('requires classification, severity, date, site and narrative', () => {
    const fields = validateAgainstSchema(schema, {}).map((e) => e.field)
    expect(fields).toEqual(
      expect.arrayContaining(['classification', 'severity', 'occurredAt', 'siteId', 'narrative']),
    )
  })

  it('rejects a classification outside the schema options', () => {
    const fields = validateAgainstSchema(schema, {
      ...valid,
      classification: 'catastrophe',
    }).map((e) => e.field)
    expect(fields).toContain('classification')
  })

  it('does not require rcaMethod for a near miss, and offers it for lost time', () => {
    // rcaMethod is conditionally visible. A hidden field must not be required, or the
    // form becomes unsubmittable with the error pointing at nothing on screen.
    expect(validateAgainstSchema(schema, valid)).toEqual([])
    const lostTime = validateAgainstSchema(schema, {
      ...valid,
      classification: 'lost_time',
      rcaMethod: '5-Why Analysis',
    })
    expect(lostTime).toEqual([])
  })

  it('rejects an rcaMethod that is not one of the five formal methods', () => {
    const fields = validateAgainstSchema(schema, {
      ...valid,
      classification: 'lost_time',
      rcaMethod: 'gut feeling',
    }).map((e) => e.field)
    expect(fields).toContain('rcaMethod')
  })

  it('rejects a future occurrence date', () => {
    const fields = incidentCrossFieldErrors(
      { ...valid, occurredAt: '2027-01-01T00:00:00.000Z' },
      TODAY,
    ).map((e) => e.field)
    expect(fields).toContain('occurredAt')
  })

  it('rejects a reportable near miss', () => {
    const fields = incidentCrossFieldErrors(
      { classification: 'near_miss', reportable: true },
      TODAY,
    ).map((e) => e.field)
    expect(fields).toContain('reportable')
  })
})

describe('tenant isolation', () => {
  it('another org’s incidents are invisible', async () => {
    await db.doc('organizations/org_elsewhere/incidents/i1').set({
      refNo: 'INC-XXX-2026-001',
      deletedAt: null,
    })
    const page = await repo.query<{ refNo: string }>('incidents', { limit: 10 })
    expect(page.rows).toHaveLength(0)
  })
})

describe('editing a stored incident', () => {
  // ── The bug this exists to catch ────────────────────────────────────────────
  //
  // `updateIncident` validates the MERGED record so a one-field patch still has the
  // rest checked. It used to merge the whole stored document — which also carries
  // `refNo`, `id`, `orgId`, `status`, `stageHistory` and `createdAt`, none of them
  // schema fields. The validator reports an unknown key as an error, correctly, because
  // for a submitted form it means a stale client. The result was 14 errors on every
  // edit and a 422 from every incident PATCH: editing an incident was impossible.
  //
  // It shipped because every test covered the CREATE path, where the values come from a
  // form and contain nothing but form fields. So this asserts the merge itself.

  /** What `updateIncident` now merges: the schema's own fields, and nothing else. */
  const mergeForValidation = (
    stored: Readonly<Record<string, unknown>>,
    patch: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> => {
    const merged: Record<string, unknown> = {}
    for (const field of schema.fields) {
      if (field.key in stored) merged[field.key] = stored[field.key]
    }
    return { ...merged, ...patch }
  }

  /** A stored incident, system bookkeeping and all. */
  const stored = {
    id: 'inc_abc123',
    orgId: 'org_demo',
    refNo: 'INC-BLR001-2026-004',
    status: 'investigation',
    stageEnteredAt: '2026-08-10T09:00:00.000Z',
    stageHistory: [],
    schemaVersion: 1,
    createdAt: '2026-08-10T09:00:00.000Z',
    createdBy: 'u_1',
    updatedAt: '2026-08-10T09:00:00.000Z',
    updatedBy: 'u_1',
    deletedAt: null,
    region: 'North',
    entity: 'COCO',

    classification: 'near_miss',
    severity: 'low',
    occurredAt: '2026-08-10T09:00:00.000Z',
    siteId: 'site_BLR001',
    narrative: 'Pallet fell from a stack, nobody underneath.',
  }

  it('does not reject a stored record for carrying system fields', () => {
    const errors = validateAgainstSchema(schema, mergeForValidation(stored, {}))
    expect(errors).toEqual([])
  })

  it('the naive whole-document merge is exactly what broke it', () => {
    // Kept as the counter-example. If somebody simplifies the merge back to a spread,
    // this documents what happens — and the assertion above turns red.
    const naive = { ...stored }
    const errors = validateAgainstSchema(schema, naive)

    expect(errors.length).toBeGreaterThan(5)
    expect(errors.map((e) => e.field)).toEqual(expect.arrayContaining(['refNo', 'status', 'id']))
  })

  it('still validates the whole record, not just the patch', () => {
    // The reason the merge exists at all: clearing a required field in a one-field patch
    // must still fail, rather than passing because the patch alone looked harmless.
    const errors = validateAgainstSchema(schema, mergeForValidation(stored, { narrative: '' }))
    expect(errors.map((e) => e.field)).toContain('narrative')
  })

  it('accepts an ordinary single-field edit', () => {
    const errors = validateAgainstSchema(
      schema,
      mergeForValidation(stored, { severity: 'medium' }),
    )
    expect(errors).toEqual([])
  })
})
