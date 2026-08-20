import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, afterEach, beforeAll, describe, it } from 'vitest'
import {
  ORG,
  OTHER_ORG,
  SITE_A,
  SITE_B,
  SITE_C,
  asAdmin,
  asEmployee,
  asEntityAdmin,
  asRegionAdmin,
  asSiteAdmin,
  makeTestEnv,
} from './helpers'

// ─────────────────────────────────────────────────────────────────────────────
// rules/40-equipment.rules.
//
// These are defence in depth — the real gate is
// apps/web/src/server/equipment.ts — so what is asserted here is the coarse half:
// tenant isolation, scope on both placements, the append-only defect log, and the
// fact that nothing can be hard-deleted.
//
// Every role gets a positive AND a negative case. A rule tested only in the
// direction it permits is a rule nobody has shown to deny anything.
// ─────────────────────────────────────────────────────────────────────────────

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await makeTestEnv()
})
afterAll(async () => {
  await env?.cleanup()
})
afterEach(async () => {
  await env.clearFirestore()
})

const db = (c: Record<string, unknown>) => env.authenticatedContext('u1', c).firestore()
const path = (id: string, orgId = ORG) => `organizations/${orgId}/equipment/${id}`

const NOW = '2026-08-17T09:00:00.000Z'

/**
 * A valid asset. Tests override single fields to probe one rule at a time.
 *
 * `serialNo` doubles as the document id, so any test that changes it also changes
 * the path — which is the point of the identity rule.
 */
const asset = (over: Record<string, unknown> = {}) => ({
  orgId: ORG,
  siteId: SITE_A.siteId,
  region: SITE_A.region,
  entity: SITE_A.entity,
  schemaVersion: 1,
  createdAt: NOW,
  createdBy: 'u1',
  updatedAt: NOW,
  updatedBy: 'u1',
  deletedAt: null,
  kind: 'Fire Extinguisher',
  serialNo: 'FE-0001',
  locationDetail: 'Ground floor, near reception',
  extinguisherType: 'ABC',
  capacity: '6 Kg',
  fasDeviceType: null,
  dateOfDeployment: '2024-01-15',
  dateOfNextRefill: '2027-01-15',
  dateOfNextHPT: null,
  dateOfNextService: null,
  status: 'active',
  defects: [],
  ...over,
})

const defect = (id: string) => ({
  id,
  code: 'empty',
  note: '',
  reportedAt: NOW,
  reportedBy: 'u1',
  triggeredRefill: true,
})

const at = (site: { siteId: string; region: string; entity: string }, over = {}) =>
  asset({ siteId: site.siteId, region: site.region, entity: site.entity, ...over })

async function seed(id: string, data: Record<string, unknown>, orgId = ORG) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path(id, orgId)), data)
  })
}

// ── Reads ────────────────────────────────────────────────────────────────────

describe('reading equipment is scoped, unlike the site register', () => {
  // Site names are org-wide because every picker needs them. Equipment is not: the
  // register says what fire cover a site has and where its gaps are.
  it('an admin may read anywhere in their org', async () => {
    await seed('FE-0001', at(SITE_B))
    await assertSucceeds(getDoc(doc(db(asAdmin()), path('FE-0001'))))
  })

  it('a region admin may read within their region', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertSucceeds(getDoc(doc(db(asRegionAdmin('North')), path('FE-0001'))))
  })

  it('a region admin may not read another region', async () => {
    await seed('FE-0001', at(SITE_B))
    await assertFails(getDoc(doc(db(asRegionAdmin('North')), path('FE-0001'))))
  })

  it('an entity admin may read their entity in another region', async () => {
    // Region and entity are independent axes: SITE_C is South/COCO.
    await seed('FE-0001', at(SITE_C))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001'))))
  })

  it('an entity admin may not read another entity', async () => {
    await seed('FE-0001', at(SITE_B))
    await assertFails(getDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001'))))
  })

  it('a site admin may read their own site only', async () => {
    await seed('FE-0001', at(SITE_A))
    await seed('FE-0002', at(SITE_B, { serialNo: 'FE-0002' }))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001'))))
    await assertFails(getDoc(doc(db(asSiteAdmin('site_a')), path('FE-0002'))))
  })

  it('an employee may read their own site only', async () => {
    await seed('FE-0001', at(SITE_A))
    await seed('FE-0002', at(SITE_B, { serialNo: 'FE-0002' }))
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), path('FE-0001'))))
    await assertFails(getDoc(doc(db(asEmployee('site_a')), path('FE-0002'))))
  })

  it('never across tenants', async () => {
    await seed('FE-0001', asset({ orgId: OTHER_ORG }), OTHER_ORG)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path('FE-0001', OTHER_ORG))))
  })

  it('and not without claims', async () => {
    // A rule that raises denies, so an account provisioned without claims must fail
    // closed rather than error somewhere unreadable.
    await seed('FE-0001', at(SITE_A))
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, path('FE-0001'))))
  })
})

// ── Creating ─────────────────────────────────────────────────────────────────

describe('creating equipment', () => {
  it('an admin may create anywhere', async () => {
    await assertSucceeds(setDoc(doc(db(asAdmin()), path('FE-0001')), at(SITE_B)))
  })

  it('a region admin may create in their own region', async () => {
    await assertSucceeds(
      setDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), at(SITE_A)),
    )
  })

  it('a region admin may not create in another region', async () => {
    await assertFails(setDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), at(SITE_B)))
  })

  it('an entity admin may create for their entity in any region', async () => {
    await assertSucceeds(
      setDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001')), at(SITE_C)),
    )
  })

  it('an entity admin may not create for another entity', async () => {
    await assertFails(setDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001')), at(SITE_B)))
  })

  it('a SITE ADMIN may create at their own site — unlike the site register', async () => {
    // The difference is deliberate: running the fire cover at a site is the job.
    // Editing the registry entry that defines the site is not.
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), at(SITE_A)),
    )
  })

  it('a site admin may not create at another site', async () => {
    await assertFails(setDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), at(SITE_B)))
  })

  it('an employee may never create', async () => {
    await assertFails(setDoc(doc(db(asEmployee('site_a')), path('FE-0001')), at(SITE_A)))
  })
})

describe('the shape a created asset must have', () => {
  it('rejects a record whose serial number disagrees with its document id', async () => {
    // Two identities on one record: which one an export believes becomes a coin toss.
    await assertFails(
      setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ serialNo: 'FE-9999' })),
    )
  })

  it('rejects an unknown asset kind', async () => {
    // The due-date fields and the defect catalogue are keyed off `kind`; a fourth
    // kind is a record nothing can compute a service state for.
    await assertFails(
      setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ kind: 'Sprinkler' })),
    )
  })

  it('accepts each of the three known kinds', async () => {
    const kinds = ['Fire Extinguisher', 'AED', 'Fire Alarm Device']
    for (const [index, kind] of kinds.entries()) {
      const serialNo = `EQ-000${index}`
      await assertSucceeds(
        setDoc(doc(db(asAdmin()), path(serialNo)), asset({ kind, serialNo })),
      )
    }
  })

  it('rejects an unknown status', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ status: 'broken' })),
    )
  })

  it('rejects a record with no schemaVersion', async () => {
    // A record must always be renderable under the schema it was captured with.
    const { schemaVersion: _dropped, ...withoutVersion } = asset()
    await assertFails(setDoc(doc(db(asAdmin()), path('FE-0001')), withoutVersion))
  })

  it('rejects a record labelled for another tenant', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ orgId: OTHER_ORG })),
    )
  })

  it('rejects a record attributed to somebody else', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ updatedBy: 'someone_else' })),
    )
  })

  it('rejects a record that arrives already retired', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ deletedAt: NOW })))
  })

  it('rejects a defect log that is not a list', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), path('FE-0001')), asset({ defects: 'none' })))
  })
})

// ── Updating ─────────────────────────────────────────────────────────────────

describe('updating equipment within scope', () => {
  it('a site admin may edit their own site’s asset', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), {
        locationDetail: 'Moved to the stairwell',
        updatedBy: 'u1',
      }),
    )
  })

  it('a site admin may not edit another site’s asset', async () => {
    await seed('FE-0001', at(SITE_B))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), {
        locationDetail: 'X',
        updatedBy: 'u1',
      }),
    )
  })

  it('a region admin may edit within their region and not outside it', async () => {
    await seed('FE-0001', at(SITE_A))
    await seed('FE-0002', at(SITE_B, { serialNo: 'FE-0002' }))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), {
        dateOfNextRefill: '2028-01-01',
        updatedBy: 'u1',
      }),
    )
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), path('FE-0002')), {
        dateOfNextRefill: '2028-01-01',
        updatedBy: 'u1',
      }),
    )
  })

  it('an entity admin may edit their entity’s asset in another region', async () => {
    await seed('FE-0001', at(SITE_C))
    await assertSucceeds(
      updateDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001')), {
        locationDetail: 'Plant room',
        updatedBy: 'u1',
      }),
    )
  })

  it('an employee may never edit — view-only, including their own site', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asEmployee('site_a')), path('FE-0001')), {
        locationDetail: 'X',
        updatedBy: 'u1',
      }),
    )
  })

  it('the audit fields cannot be rewritten', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), { createdBy: 'u2', updatedBy: 'u1' }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), {
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedBy: 'u1',
      }),
    )
  })

  it('the serial number cannot drift from the document id', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), { serialNo: 'FE-0002', updatedBy: 'u1' }),
    )
  })

  it('the kind cannot become something unrecognised', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), { kind: 'Sprinkler', updatedBy: 'u1' }),
    )
  })
})

describe('a scoped admin cannot capture an asset by re-parenting it', () => {
  // The bug this guards: checking only the INCOMING placement lets a North admin
  // write `region: "North"` onto a South site's extinguisher and take the record
  // into their own authority.
  it('a region admin may not pull an asset in from another region', async () => {
    await seed('FE-0001', at(SITE_B))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), {
        siteId: SITE_A.siteId,
        region: 'North',
        entity: 'COCO',
        updatedBy: 'u1',
      }),
    )
  })

  it('a region admin may not push an asset out to another region', async () => {
    // The mirror case: it removes the asset from anyone else's oversight.
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), {
        siteId: SITE_B.siteId,
        region: 'South',
        entity: 'FOFO',
        updatedBy: 'u1',
      }),
    )
  })

  it('an entity admin may not re-parent between entities', async () => {
    await seed('FE-0001', at(SITE_B))
    await assertFails(
      updateDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001')), {
        entity: 'COCO',
        updatedBy: 'u1',
      }),
    )
  })

  it('an admin may move an asset between sites — an extinguisher is a physical object', async () => {
    // Unlike an incident, which happened where it happened, an asset gets carried
    // to another building. Relocation is allowed, at the level of authority that
    // covers both ends.
    await seed('FE-0001', at(SITE_A))
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), {
        siteId: SITE_B.siteId,
        region: 'South',
        entity: 'FOFO',
        updatedBy: 'u1',
      }),
    )
  })

  it('a region admin may move an asset between sites inside their own region', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), {
        siteId: 'site_d',
        region: 'North',
        entity: 'FOFO',
        updatedBy: 'u1',
      }),
    )
  })
})

// ── The defect log ───────────────────────────────────────────────────────────

describe('the defect log is append-only', () => {
  it('a site admin may append a defect and move the asset to the refill queue', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), {
        defects: [defect('def_1')],
        status: 'to_be_refilled',
        updatedBy: 'u1',
      }),
    )
  })

  it('nobody may discard a past defect, not even an admin', async () => {
    // "Was this fault recurring or new" is the question an auditor asks, and it can
    // only be answered while the earlier reports are still there.
    await seed('FE-0001', at(SITE_A, { defects: [defect('def_1'), defect('def_2')] }))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), {
        defects: [defect('def_1')],
        updatedBy: 'u1',
      }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('FE-0001')), { defects: [], updatedBy: 'u1' }),
    )
  })

  it('an employee may not log a defect', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asEmployee('site_a')), path('FE-0001')), {
        defects: [defect('def_1')],
        updatedBy: 'u1',
      }),
    )
  })
})

// ── Deleting ─────────────────────────────────────────────────────────────────

describe('nothing is hard-deleted', () => {
  it('not by an employee, a site admin, a region admin, or even an admin', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(deleteDoc(doc(db(asEmployee('site_a')), path('FE-0001'))))
    await assertFails(deleteDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001'))))
    await assertFails(deleteDoc(doc(db(asRegionAdmin('North')), path('FE-0001'))))
    await assertFails(deleteDoc(doc(db(asAdmin()), path('FE-0001'))))
  })
})

describe('retiring an asset is a soft delete with narrower authority', () => {
  it('a region admin may retire', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), path('FE-0001')), {
        deletedAt: NOW,
        updatedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('an entity admin may retire their own entity’s asset', async () => {
    await seed('FE-0001', at(SITE_C))
    await assertSucceeds(
      updateDoc(doc(db(asEntityAdmin('COCO')), path('FE-0001')), {
        deletedAt: NOW,
        updatedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('a site admin may NOT retire, though they may edit', async () => {
    // delete:equipment is deliberately narrower than edit:equipment in
    // ROLE_PERMISSIONS. Taking an asset off the register is a wider decision than
    // servicing one.
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), {
        deletedAt: NOW,
        updatedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('an employee may not retire', async () => {
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asEmployee('site_a')), path('FE-0001')), {
        deletedAt: NOW,
        updatedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('and a retirement cannot be smuggled in beside an ordinary edit', async () => {
    // Without the deletedAt guard on the edit branch, a site admin could stamp
    // deletedAt alongside any other change: the write would no longer look like a
    // soft delete, so the narrower delete check would never run.
    await seed('FE-0001', at(SITE_A))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), path('FE-0001')), {
        deletedAt: NOW,
        locationDetail: 'Skip',
        updatedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })
})

// ── Revisions ────────────────────────────────────────────────────────────────

describe('revision history cannot be authored from a client', () => {
  it('a region admin may read a revision but not write one', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `${path('FE-0001')}/revisions/r1`), {
        ...at(SITE_A),
        revisionOf: 'FE-0001',
      })
    })
    await assertSucceeds(
      getDoc(doc(db(asRegionAdmin('North')), `${path('FE-0001')}/revisions/r1`)),
    )
    await assertFails(
      setDoc(doc(db(asRegionAdmin('North')), `${path('FE-0001')}/revisions/r2`), at(SITE_A)),
    )
  })
})
