// ─────────────────────────────────────────────────────────────────────────────
// Integration tests for the Firestore repository adapter, against the emulator.
//
// The pure logic (cursor binding, query translation, merge sorting) is unit
// tested in packages/adapters-firebase. What is exercised HERE is the SDK wiring
// those plans feed into — the part no unit test can reach and where a mistake is
// silent: a fan-out that returns the wrong page, a transaction that does not roll
// back, an update that quietly rewrites creation metadata.
//
// Runs under the same emulator as the rules tests but through the ADMIN SDK, so
// security rules do not apply. That is the point: these assert the adapter's own
// behaviour, not the rules', which are covered separately in firestore.test.ts.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { asc, desc, eq, isIn, MAX_IN_VALUES } from '@weehs/ports'
import type { Page, Repository } from '@weehs/ports'
import { createFirestoreRepository } from '../../packages/adapters-firebase/src/firestore-repository'

const ORG = 'org_repo_test'
const PROJECT = 'demo-weehs-rules'

let app: App
let db: Firestore
let repo: Repository

/** A fixed clock so written timestamps are assertable. */
const NOW = '2026-08-17T09:00:00.000Z'

beforeAll(() => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `repo-test-${Date.now()}`)
  db = getFirestore(app)
  repo = createFirestoreRepository({ db, now: () => NOW }, { orgId: ORG, actorUid: 'u_actor' })
})

afterAll(async () => {
  await deleteApp(app)
})

afterEach(async () => {
  const collections = ['incidents', 'equipment']
  for (const name of collections) {
    const snap = await db.collection(`organizations/${ORG}/${name}`).get()
    const batch = db.batch()
    snap.docs.forEach((d) => batch.delete(d.ref))
    if (!snap.empty) await batch.commit()
  }
})

interface Incident {
  id: string
  siteId: string
  region: string
  entity: string
  occurredAt: string
  status: string
  deletedAt: string | null
  orgId?: string
  createdAt?: string
  createdBy?: string
  updatedAt?: string
  updatedBy?: string
  schemaVersion?: number
}

async function seed(id: string, data: Record<string, unknown>) {
  await db.doc(`organizations/${ORG}/incidents/${id}`).set(data)
}

const incident = (over: Partial<Incident> = {}) => ({
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  occurredAt: '2026-08-01',
  status: 'reporting',
  deletedAt: null,
  schemaVersion: 1,
  ...over,
})

describe('create stamps the base fields', () => {
  it('sets orgId, actor and timestamps from the bound context', async () => {
    const { id } = await repo.create('incidents', incident())
    const got = await repo.get<Incident>('incidents', id)

    expect(got?.orgId).toBe(ORG)
    expect(got?.createdBy).toBe('u_actor')
    expect(got?.updatedBy).toBe('u_actor')
    expect(got?.createdAt).toBe(NOW)
    expect(got?.deletedAt).toBeNull()
  })

  it('honours an explicit id', async () => {
    await repo.create('incidents', incident(), 'inc_fixed')
    expect((await repo.get<Incident>('incidents', 'inc_fixed'))?.id).toBe('inc_fixed')
  })

  it('returns null for a missing document rather than throwing', async () => {
    expect(await repo.get('incidents', 'nope')).toBeNull()
  })
})

describe('update cannot rewrite creation history', () => {
  it('strips orgId, createdAt and createdBy from the patch', async () => {
    const { id } = await repo.create('incidents', incident())
    await repo.update<Incident>('incidents', id, {
      status: 'closed',
      createdBy: 'someone_else',
      createdAt: '1999-01-01T00:00:00.000Z',
      orgId: 'org_other',
    })

    const got = await repo.get<Incident>('incidents', id)
    expect(got?.status).toBe('closed')
    expect(got?.createdBy).toBe('u_actor')
    expect(got?.createdAt).toBe(NOW)
    expect(got?.orgId).toBe(ORG)
  })

  it('records who made the change', async () => {
    const { id } = await repo.create('incidents', incident())
    const other = createFirestoreRepository(
      { db, now: () => '2026-08-18T00:00:00.000Z' },
      { orgId: ORG, actorUid: 'u_second' },
    )
    await other.update<Incident>('incidents', id, { status: 'investigation' })

    const got = await repo.get<Incident>('incidents', id)
    expect(got?.updatedBy).toBe('u_second')
    expect(got?.updatedAt).toBe('2026-08-18T00:00:00.000Z')
    expect(got?.createdBy).toBe('u_actor')
  })
})

describe('soft delete', () => {
  it('sets deletedAt and hides the row from queries by default', async () => {
    const { id } = await repo.create('incidents', incident())
    await repo.softDelete('incidents', id)

    const page = await repo.query<Incident>('incidents', { limit: 10 })
    expect(page.rows).toHaveLength(0)

    // Still retrievable by id — soft delete hides, it does not destroy.
    expect((await repo.get<Incident>('incidents', id))?.deletedAt).toBe(NOW)
  })

  it('includes deleted rows when explicitly asked', async () => {
    const { id } = await repo.create('incidents', incident())
    await repo.softDelete('incidents', id)

    const page = await repo.query<Incident>('incidents', { limit: 10, includeDeleted: true })
    expect(page.rows).toHaveLength(1)
  })

  it('purge removes the document — reachable only from retention jobs', async () => {
    const { id } = await repo.create('incidents', incident())
    await repo.purge('incidents', id)
    expect(await repo.get('incidents', id)).toBeNull()
  })
})

describe('tenant binding', () => {
  it('cannot see another org’s data even with the same collection name', async () => {
    await db.doc(`organizations/org_elsewhere/incidents/i1`).set(incident())
    const page = await repo.query<Incident>('incidents', { limit: 10 })
    expect(page.rows).toHaveLength(0)
    expect(await repo.get('incidents', 'i1')).toBeNull()
  })
})

describe('query, ordering and paging', () => {
  it('orders and pages with a cursor', async () => {
    await seed('a', incident({ occurredAt: '2026-08-03' }))
    await seed('b', incident({ occurredAt: '2026-08-02' }))
    await seed('c', incident({ occurredAt: '2026-08-01' }))

    const first = await repo.query<Incident>('incidents', {
      limit: 2,
      orderBy: [desc('occurredAt')],
    })
    expect(first.rows.map((r) => r.id)).toEqual(['a', 'b'])
    expect(first.hasMore).toBe(true)
    expect(first.cursor).not.toBeNull()

    const second = await repo.query<Incident>('incidents', {
      limit: 2,
      orderBy: [desc('occurredAt')],
      cursor: first.cursor as string,
    })
    expect(second.rows.map((r) => r.id)).toEqual(['c'])
    expect(second.hasMore).toBe(false)
  })

  it('does not repeat or skip rows across pages', async () => {
    for (let i = 0; i < 7; i += 1) {
      await seed(`i${i}`, incident({ occurredAt: `2026-08-0${i + 1}` }))
    }
    const seen: string[] = []
    let cursor: string | null = null
    do {
      // Annotated because `cursor` is both written from `page.cursor` and read back
      // into the next spec, which leaves TypeScript inferring `page` from itself.
      const page: Page<Incident> = await repo.query<Incident>('incidents', {
        limit: 3,
        orderBy: [asc('occurredAt')],
        ...(cursor ? { cursor } : {}),
      })
      seen.push(...page.rows.map((r) => r.id))
      cursor = page.cursor
    } while (cursor)

    expect(seen).toHaveLength(7)
    expect(new Set(seen).size).toBe(7)
  })

  it('filters on equality', async () => {
    await seed('open1', incident({ status: 'reporting' }))
    await seed('closed1', incident({ status: 'closed' }))

    const page = await repo.query<Incident>('incidents', {
      limit: 10,
      where: [eq('status', 'closed')],
    })
    expect(page.rows.map((r) => r.id)).toEqual(['closed1'])
  })
})

describe('in-clause fan-out', () => {
  // The case that matters for a Region Admin over a large region: more accessible
  // sites than Firestore accepts in one `in`. A wrong answer here silently hides
  // records from someone entitled to see them.
  const SITE_COUNT = MAX_IN_VALUES + 12

  it('returns rows from every chunk, correctly ordered and limited', async () => {
    const siteIds: string[] = []
    for (let i = 0; i < SITE_COUNT; i += 1) {
      const siteId = `site_${String(i).padStart(3, '0')}`
      siteIds.push(siteId)
      // Later sites get later dates, so the newest rows all sit in the LAST
      // chunk. Fetching limit/k per chunk would miss them.
      await seed(`i${String(i).padStart(3, '0')}`, {
        ...incident({ siteId }),
        occurredAt: `2026-08-${String((i % 28) + 1).padStart(2, '0')}`,
      })
    }

    const page = await repo.query<Incident>('incidents', {
      limit: 5,
      where: [isIn('siteId', siteIds)],
      orderBy: [desc('occurredAt')],
    })

    expect(page.rows).toHaveLength(5)
    const dates = page.rows.map((r) => r.occurredAt)
    expect([...dates]).toEqual([...dates].sort().reverse())
  })

  it('finds a row that sits only in a later chunk', async () => {
    const siteIds = Array.from({ length: SITE_COUNT }, (_, i) => `site_${i}`)
    // Place the single matching row on a site beyond the first chunk boundary.
    const lateSite = siteIds[MAX_IN_VALUES + 3] as string
    await seed('needle', incident({ siteId: lateSite }))

    const page = await repo.query<Incident>('incidents', {
      limit: 10,
      where: [isIn('siteId', siteIds)],
    })
    expect(page.rows.map((r) => r.id)).toEqual(['needle'])
  })

  it('returns no rows for an empty accessible-site list', async () => {
    // A newly provisioned admin with no sites. Firestore rejects an empty `in`,
    // so the right answer is no rows rather than a 500.
    await seed('a', incident())
    const page = await repo.query<Incident>('incidents', {
      limit: 10,
      where: [isIn('siteId', [])],
    })
    expect(page.rows).toHaveLength(0)
    expect(page.hasMore).toBe(false)
  })
})

describe('count', () => {
  it('counts matching rows without materialising them', async () => {
    await seed('a', incident({ status: 'reporting' }))
    await seed('b', incident({ status: 'reporting' }))
    await seed('c', incident({ status: 'closed' }))

    expect(await repo.count('incidents', {})).toBe(3)
    expect(await repo.count('incidents', { where: [eq('status', 'reporting')] })).toBe(2)
  })

  it('excludes soft-deleted rows by default', async () => {
    const { id } = await repo.create('incidents', incident())
    await repo.create('incidents', incident())
    await repo.softDelete('incidents', id)

    expect(await repo.count('incidents', {})).toBe(1)
    expect(await repo.count('incidents', { includeDeleted: true })).toBe(2)
  })

  it('sums across fan-out chunks', async () => {
    const siteIds: string[] = []
    for (let i = 0; i < MAX_IN_VALUES + 5; i += 1) {
      const siteId = `site_${i}`
      siteIds.push(siteId)
      await seed(`i${i}`, incident({ siteId }))
    }
    expect(await repo.count('incidents', { where: [isIn('siteId', siteIds)] })).toBe(
      MAX_IN_VALUES + 5,
    )
  })

  it('is zero for an empty in-clause', async () => {
    await seed('a', incident())
    expect(await repo.count('incidents', { where: [isIn('siteId', [])] })).toBe(0)
  })
})

describe('transactions', () => {
  it('commits all writes together', async () => {
    await repo.transaction(async (tx) => {
      tx.create('incidents', 'tx1', incident())
      tx.create('incidents', 'tx2', incident())
    })
    expect(await repo.count('incidents', {})).toBe(2)
  })

  it('rolls everything back when the body throws', async () => {
    await seed('existing', incident({ status: 'reporting' }))

    await expect(
      repo.transaction(async (tx) => {
        tx.update('incidents', 'existing', { status: 'closed' })
        tx.create('incidents', 'tx_new', incident())
        throw new Error('deliberate failure')
      }),
    ).rejects.toThrow('deliberate failure')

    // Neither the update nor the create may have landed. A partial commit here
    // would leave an incident closed with no corresponding record of why.
    expect((await repo.get<Incident>('incidents', 'existing'))?.status).toBe('reporting')
    expect(await repo.get('incidents', 'tx_new')).toBeNull()
  })

  it('reads inside the transaction see committed state', async () => {
    await seed('r1', incident({ status: 'reporting' }))
    const seenStatus = await repo.transaction(async (tx) => {
      const doc = await tx.get<Incident>('incidents', 'r1')
      return doc?.status ?? null
    })
    expect(seenStatus).toBe('reporting')
  })

  it('stamps base fields on transactional creates', async () => {
    await repo.transaction(async (tx) => {
      tx.create('incidents', 'tx_stamp', incident())
    })
    const got = await repo.get<Incident>('incidents', 'tx_stamp')
    expect(got?.orgId).toBe(ORG)
    expect(got?.createdBy).toBe('u_actor')
    expect(got?.deletedAt).toBeNull()
  })

  it('soft-deletes inside a transaction', async () => {
    await seed('sd', incident())
    await repo.transaction(async (tx) => {
      tx.softDelete('incidents', 'sd')
    })
    expect((await repo.get<Incident>('incidents', 'sd'))?.deletedAt).toBe(NOW)
  })
})
