// ─────────────────────────────────────────────────────────────────────────────
// The site write pipeline, end to end against the emulator.
//
// Covers what the unit tests cannot: the CSV → validate → authorize → persist
// path, and the authority rules as they actually behave against stored documents.
// These were previously verified by hand with curl; encoding them here means they
// run on every change rather than when someone remembers to repeat them.
//
// Deliberately exercises the SAME functions the server actions and API routes call,
// so a regression in authorization shows up here regardless of which entry point
// it came through.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import Papa from 'papaparse'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_SCOPE_VOCABULARY as VOCAB,
  canCreateSite,
  canUpdateSite,
  importSites,
  isRelocation,
  type Principal,
  type Role,
  type Site,
  type SiteInput,
} from '@weehs/domain'
import { createFirestoreRepository } from '../../packages/adapters-firebase/src/firestore-repository'

const ORG = 'org_write_test'
const PROJECT = 'demo-weehs-rules'
const NOW = '2026-08-17T09:00:00.000Z'

let app: App
let db: Firestore

beforeAll(() => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `write-test-${Date.now()}`)
  db = getFirestore(app)
})
afterAll(async () => {
  await deleteApp(app)
})
afterEach(async () => {
  const snap = await db.collection(`organizations/${ORG}/sites`).get()
  if (snap.empty) return
  const batch = db.batch()
  snap.docs.forEach((d) => batch.delete(d.ref))
  await batch.commit()
})

const who = (role: Role, scopeId: string | null = null): Principal => ({
  uid: `u_${role}`,
  orgId: ORG,
  assignments: [{ role, scopeId }],
})

const repoFor = (p: Principal) =>
  createFirestoreRepository({ db, now: () => NOW }, { orgId: ORG, actorUid: p.uid })

/**
 * The write path, mirroring apps/web/src/server/sites.ts createSite.
 *
 * Reimplemented here rather than imported because that module is `server-only`
 * and pulls in Next's request context. The AUTHORITY functions it calls are the
 * real ones, which is what these tests are about.
 */
async function create(p: Principal, input: SiteInput): Promise<{ ok: boolean; reason?: string }> {
  const target = { siteId: input.code, region: input.region, entity: input.entity }
  if (!canCreateSite(p, target)) return { ok: false, reason: 'forbidden' }

  const repo = repoFor(p)
  if (await repo.get<Site>('sites', input.code)) return { ok: false, reason: 'duplicate' }

  await repo.create<SiteInput>('sites', { ...input, siteId: input.code }, input.code)
  return { ok: true }
}

async function update(
  p: Principal,
  id: string,
  patch: Partial<SiteInput>,
): Promise<{ ok: boolean; reason?: string }> {
  const repo = repoFor(p)
  const current = await repo.get<Site>('sites', id)
  if (!current || current.deletedAt !== null) return { ok: false, reason: 'not_found' }

  const merged = { ...current, ...patch }
  const existingTarget = { siteId: current.siteId, region: current.region, entity: current.entity }
  const incomingTarget = { siteId: merged.siteId, region: merged.region, entity: merged.entity }

  if (!canUpdateSite(p, existingTarget, incomingTarget)) {
    return {
      ok: false,
      reason: isRelocation(existingTarget, incomingTarget) ? 'relocation' : 'forbidden',
    }
  }
  await repo.update<Site>('sites', id, patch as Partial<Site>)
  return { ok: true }
}

const site = (over: Partial<SiteInput> = {}): SiteInput => ({
  code: 'DEL-001',
  name: 'Connaught Place',
  region: 'North',
  entity: 'COCO',
  address: 'Connaught Place, New Delhi',
  location: { lat: 28.6315, lng: 77.2167 },
  timeZone: 'Asia/Kolkata',
  status: 'active',
  siteId: 'DEL-001',
  schemaVersion: 1,
  ...over,
})

const admin = who('admin')
const northAdmin = who('region_admin', 'North')
const cocoAdmin = who('entity_admin', 'COCO')

describe('Region Admin edits their own region only', () => {
  it('creates and edits within its region', async () => {
    expect((await create(northAdmin, site())).ok).toBe(true)
    expect((await update(northAdmin, 'DEL-001', { name: 'CP Annexe' })).ok).toBe(true)

    const stored = await repoFor(admin).get<Site>('sites', 'DEL-001')
    expect(stored?.name).toBe('CP Annexe')
    expect(stored?.updatedBy).toBe('u_region_admin')
  })

  it('cannot create outside its region', async () => {
    const result = await create(northAdmin, site({ code: 'BLR-001', region: 'South' }))
    expect(result).toEqual({ ok: false, reason: 'forbidden' })
    expect(await repoFor(admin).get('sites', 'BLR-001')).toBeNull()
  })

  it('cannot edit a site outside its region', async () => {
    await create(admin, site({ code: 'BLR-001', region: 'South', entity: 'FOFO' }))
    const result = await update(northAdmin, 'BLR-001', { name: 'Hijacked' })
    expect(result).toEqual({ ok: false, reason: 'forbidden' })

    const stored = await repoFor(admin).get<Site>('sites', 'BLR-001')
    expect(stored?.name).toBe('Connaught Place')
  })

  it('cannot edit a South site even when it shares their entity', async () => {
    await create(admin, site({ code: 'BLR-002', region: 'South', entity: 'COCO' }))
    expect((await update(northAdmin, 'BLR-002', { name: 'x' })).ok).toBe(false)
  })
})

describe('re-parenting is blocked in both directions', () => {
  it('cannot pull a South site into North', async () => {
    await create(admin, site({ code: 'BLR-001', region: 'South', entity: 'FOFO' }))
    const result = await update(northAdmin, 'BLR-001', { region: 'North' })
    expect(result).toEqual({ ok: false, reason: 'relocation' })

    const stored = await repoFor(admin).get<Site>('sites', 'BLR-001')
    expect(stored?.region).toBe('South')
  })

  it('cannot push its own site out to South', async () => {
    await create(northAdmin, site())
    const result = await update(northAdmin, 'DEL-001', { region: 'South' })
    expect(result).toEqual({ ok: false, reason: 'relocation' })
    expect((await repoFor(admin).get<Site>('sites', 'DEL-001'))?.region).toBe('North')
  })

  it('an entity admin cannot re-parent between entities', async () => {
    await create(admin, site({ code: 'MUM-001', region: 'West', entity: 'FOFO' }))
    const result = await update(cocoAdmin, 'MUM-001', { entity: 'COCO' })

    // Refused — and the reason given is `relocation` rather than the generic
    // `forbidden`, because the entity genuinely is changing. That distinction is
    // the whole point of reporting a reason: "you don't hold this site" and
    // "moving a site needs authority over both ends" call for different actions
    // from the person who hit the wall.
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('relocation')

    expect((await repoFor(admin).get<Site>('sites', 'MUM-001'))?.entity).toBe('FOFO')
  })

  it('reports a plain refusal when the placement is untouched', async () => {
    // The contrasting case: same principal, no relocation, so the reason is the
    // simpler one.
    await create(admin, site({ code: 'MUM-002', region: 'West', entity: 'FOFO' }))
    const result = await update(cocoAdmin, 'MUM-002', { name: 'Renamed' })
    expect(result).toEqual({ ok: false, reason: 'forbidden' })
  })

  it('an admin may re-parent', async () => {
    await create(admin, site())
    expect((await update(admin, 'DEL-001', { region: 'South' })).ok).toBe(true)
    expect((await repoFor(admin).get<Site>('sites', 'DEL-001'))?.region).toBe('South')
  })
})

describe('Site Admin and Employee cannot write the registry', () => {
  it('a site admin cannot edit its own registry entry', async () => {
    await create(admin, site())
    const siteAdmin = who('site_admin', 'DEL-001')
    expect((await update(siteAdmin, 'DEL-001', { name: 'Self Renamed' })).ok).toBe(false)
  })

  it('an employee cannot create', async () => {
    expect((await create(who('employee', 'DEL-001'), site())).ok).toBe(false)
  })
})

describe('duplicates and immutables', () => {
  it('rejects a duplicate code rather than overwriting', async () => {
    await create(admin, site({ name: 'First' }))
    const result = await create(admin, site({ name: 'Second' }))
    expect(result).toEqual({ ok: false, reason: 'duplicate' })
    expect((await repoFor(admin).get<Site>('sites', 'DEL-001'))?.name).toBe('First')
  })

  it('an update cannot rewrite creation metadata', async () => {
    await create(admin, site())
    await update(admin, 'DEL-001', { name: 'Renamed' } as Partial<SiteInput>)
    const stored = await repoFor(admin).get<Site>('sites', 'DEL-001')
    expect(stored?.createdBy).toBe('u_admin')
    expect(stored?.createdAt).toBe(NOW)
  })
})

describe('CSV import pipeline: parse → validate → authorize → persist', () => {
  // The messy file a real site list actually looks like: aliased headers, legacy
  // entity labels, an unmapped column, and several distinct row-level problems.
  const CSV = `Site Code,center_name,Zone,Business Unit,Full Address,lat,Longitute,Manager Phone
AMD-001,Ahmedabad SG Highway,North,1P,"SG Highway, Ahmedabad",23.0225,72.5714,9876543210
JAI-001,Jaipur Malviya Nagar,North,2P,"Malviya Nagar, Jaipur",26.8505,75.8054,9876543211
LKO-001,Lucknow Gomti Nagar,North,COCO,"Gomti Nagar, Lucknow",,,9876543212
BAD-001,Bad Region,Northern,COCO,"Somewhere",26.0,75.0,9876543213
BAD-002,Half Coordinate,North,COCO,"Somewhere else",26.0,,9876543214
BAD-003,Bad Entity,North,9P,"Nowhere",26.0,75.0,9876543215
AMD-001,Duplicate Code,North,COCO,"Duplicate row",23.0,72.0,9876543216
,Missing Code,North,COCO,"No code",26.0,75.0,9876543217`

  const parse = () => {
    const parsed = Papa.parse<Record<string, string>>(CSV, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (h) => h.trim(),
    })
    return importSites(parsed.data, VOCAB, { headers: parsed.meta.fields ?? [] })
  }

  it('accepts the three good rows and rejects the five bad ones', () => {
    const result = parse()
    expect(result.sites.map((s) => s.code)).toEqual(['AMD-001', 'JAI-001', 'LKO-001'])
    expect(result.errors).toHaveLength(5)
  })

  it('maps aliased headers and reports the unmapped one', () => {
    // "Site Code", "center_name", "Zone", "Business Unit", "Full Address",
    // "Longitute" all resolve; "Manager Phone" does not and is reported.
    const result = parse()
    expect(result.missingColumns).toEqual([])
    expect(result.unmappedColumns).toEqual(['Manager Phone'])
  })

  it('normalises legacy 1P/2P entity labels', () => {
    const result = parse()
    expect(result.sites.find((s) => s.code === 'AMD-001')?.entity).toBe('COCO')
    expect(result.sites.find((s) => s.code === 'JAI-001')?.entity).toBe('FOFO')
  })

  it('names each bad row by its spreadsheet line and reason', () => {
    const byRow = new Map(parse().errors.map((e) => [e.row, e.errors.map((x) => x.field)]))
    expect(byRow.get(5)).toContain('region') // Northern
    expect(byRow.get(6)).toContain('location') // half a coordinate
    expect(byRow.get(7)).toContain('entity') // 9P
    expect(byRow.get(8)).toContain('code') // duplicate within the file
    expect(byRow.get(9)).toContain('code') // blank
  })

  it('treats both-blank coordinates as not-yet-located, not an error', () => {
    expect(parse().sites.find((s) => s.code === 'LKO-001')?.location).toBeNull()
  })

  it('persists exactly the approved rows for an authorised importer', async () => {
    const result = parse()
    let written = 0
    const failures: string[] = []
    for (const s of result.sites) {
      const outcome = await create(northAdmin, s)
      if (outcome.ok) written += 1
      else failures.push(s.code)
    }

    expect(written).toBe(3)
    expect(failures).toEqual([])

    const stored = await repoFor(admin).query<Site>('sites', { limit: 50 })
    expect(stored.rows.map((r) => r.code).sort()).toEqual(['AMD-001', 'JAI-001', 'LKO-001'])
    // None of the rejected rows reached the database.
    expect(stored.rows.some((r) => r.code.startsWith('BAD-'))).toBe(false)
  })

  it('refuses rows outside the importer’s scope, per row, without losing the rest', async () => {
    // A South admin importing a North file: every row is individually refused, and
    // the failure is attributable to a row rather than aborting the whole import.
    const southAdmin = who('region_admin', 'South')
    const result = parse()

    const outcomes = await Promise.all(result.sites.map((s) => create(southAdmin, s)))
    expect(outcomes.every((o) => o.ok === false && o.reason === 'forbidden')).toBe(true)

    const stored = await repoFor(admin).query<Site>('sites', { limit: 50 })
    expect(stored.rows).toHaveLength(0)
  })

  it('a mixed-scope file imports the reachable rows and refuses the rest', async () => {
    const mixed: SiteInput[] = [
      site({ code: 'DEL-100', region: 'North' }),
      site({ code: 'BLR-100', region: 'South' }),
      site({ code: 'GUR-100', region: 'North' }),
    ]
    const results = await Promise.all(mixed.map((s) => create(northAdmin, s)))

    expect(results.map((r) => r.ok)).toEqual([true, false, true])

    const stored = await repoFor(admin).query<Site>('sites', { limit: 50 })
    expect(stored.rows.map((r) => r.code).sort()).toEqual(['DEL-100', 'GUR-100'])
  })
})
