import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, afterEach, beforeAll, describe, it } from 'vitest'
import {
  ORG,
  OTHER_ORG,
  asAdmin,
  asEmployee,
  asEntityAdmin,
  asRegionAdmin,
  asSiteAdmin,
  makeTestEnv,
} from './helpers'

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
const sitePath = (orgId: string, id: string) => `organizations/${orgId}/sites/${id}`

const site = (over: Record<string, unknown> = {}) => ({
  code: 'BLR-001',
  name: 'Koramangala',
  region: 'North',
  entity: 'COCO',
  address: '80 Feet Road',
  location: { lat: 12.9352, lng: 77.6245 },
  timeZone: 'Asia/Kolkata',
  status: 'active',
  siteId: 'site_a',
  schemaVersion: 1,
  orgId: ORG,
  createdAt: '2026-08-17T09:00:00.000Z',
  createdBy: 'u9',
  updatedAt: '2026-08-17T09:00:00.000Z',
  updatedBy: 'u9',
  deletedAt: null,
  ...over,
})

async function seed(id: string, data: Record<string, unknown>, orgId = ORG) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), sitePath(orgId, id)), data)
  })
}

describe('site reads are org-wide by design', () => {
  // Deliberate: site names and addresses are not sensitive, every picker needs the
  // list, and a record referencing another site must be able to render its name.
  // Scoping reads here would mean a join per row to show a name. What it exposes
  // is the shape of the estate; which sites' RECORDS a caller sees is still scoped.
  it('an employee may read a site outside their own', async () => {
    await seed('site_b', site({ siteId: 'site_b', region: 'South', entity: 'FOFO' }))
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), sitePath(ORG, 'site_b'))))
  })

  it('but never across tenants', async () => {
    await seed('site_x', site(), OTHER_ORG)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), sitePath(OTHER_ORG, 'site_x'))))
  })

  it('and not without claims', async () => {
    await seed('site_a', site())
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, sitePath(ORG, 'site_a'))))
  })
})

describe('creating a site', () => {
  it('an admin may create anywhere', async () => {
    await assertSucceeds(setDoc(doc(db(asAdmin()), sitePath(ORG, 'n1')), site()))
  })

  it('a region admin may create in its own region', async () => {
    await assertSucceeds(
      setDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'n2')), site({ region: 'North' })),
    )
  })

  it('a region admin may not create in another region', async () => {
    await assertFails(
      setDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'n3')), site({ region: 'South' })),
    )
  })

  it('an entity admin may create within its own entity, in any region', async () => {
    await assertSucceeds(
      setDoc(
        doc(db(asEntityAdmin('COCO')), sitePath(ORG, 'n4')),
        site({ region: 'South', entity: 'COCO' }),
      ),
    )
  })

  it('an entity admin may not create for another entity', async () => {
    await assertFails(
      setDoc(doc(db(asEntityAdmin('COCO')), sitePath(ORG, 'n5')), site({ entity: 'FOFO' })),
    )
  })

  it('a site admin may not create sites', async () => {
    await assertFails(setDoc(doc(db(asSiteAdmin('site_a')), sitePath(ORG, 'n6')), site()))
  })

  it('an employee may not create sites', async () => {
    await assertFails(setDoc(doc(db(asEmployee('site_a')), sitePath(ORG, 'n7')), site()))
  })
})

describe('a scoped admin cannot capture a site by re-parenting it', () => {
  // The bug this guards: checking only the INCOMING region lets a North admin
  // write `region: "North"` onto a South site and take it — along with every
  // record scoped to it — into their own authority.
  it('a region admin may not pull a site in from another region', async () => {
    await seed('site_b', site({ siteId: 'site_b', region: 'South', entity: 'FOFO' }))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'site_b')), {
        region: 'North',
        updatedBy: 'u1',
      }),
    )
  })

  it('a region admin may not push a site out to another region', async () => {
    // The mirror case: moving it out removes it from anyone else's oversight.
    await seed('site_a', site({ region: 'North' }))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'site_a')), {
        region: 'South',
        updatedBy: 'u1',
      }),
    )
  })

  it('an entity admin may not re-parent between entities', async () => {
    await seed('site_b', site({ siteId: 'site_b', entity: 'FOFO' }))
    await assertFails(
      updateDoc(doc(db(asEntityAdmin('COCO')), sitePath(ORG, 'site_b')), {
        entity: 'COCO',
        updatedBy: 'u1',
      }),
    )
  })

  it('an admin may re-parent — the correct level of authority for it', async () => {
    await seed('site_a', site({ region: 'North' }))
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), sitePath(ORG, 'site_a')), {
        region: 'South',
        updatedBy: 'u1',
      }),
    )
  })
})

describe('updating a site within scope', () => {
  it('a region admin may edit a site in its own region', async () => {
    await seed('site_a', site({ region: 'North' }))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'site_a')), {
        name: 'Koramangala Annexe',
        updatedBy: 'u1',
      }),
    )
  })

  it('a region admin may not edit a site elsewhere', async () => {
    await seed('site_b', site({ siteId: 'site_b', region: 'South', entity: 'FOFO' }))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'site_b')), {
        name: 'Renamed',
        updatedBy: 'u1',
      }),
    )
  })

  it('an entity admin may edit its own entity’s site in another region', async () => {
    await seed('site_c', site({ siteId: 'site_c', region: 'South', entity: 'COCO' }))
    await assertSucceeds(
      updateDoc(doc(db(asEntityAdmin('COCO')), sitePath(ORG, 'site_c')), {
        address: 'New address',
        updatedBy: 'u1',
      }),
    )
  })

  it('a site admin may not edit even its own site’s registry entry', async () => {
    // A site admin runs the site; they do not define what the site IS. Letting
    // them edit region or entity would let them change their own scope.
    await seed('site_a', site())
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), sitePath(ORG, 'site_a')), {
        name: 'Renamed',
        updatedBy: 'u1',
      }),
    )
  })

  it('an employee may not edit sites', async () => {
    await seed('site_a', site())
    await assertFails(
      updateDoc(doc(db(asEmployee('site_a')), sitePath(ORG, 'site_a')), { name: 'X' }),
    )
  })
})

describe('deleting a site', () => {
  it('only an admin may hard-delete', async () => {
    await seed('site_a', site())
    await assertFails(deleteDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'site_a'))))
    await assertFails(deleteDoc(doc(db(asSiteAdmin('site_a')), sitePath(ORG, 'site_a'))))
    await assertSucceeds(deleteDoc(doc(db(asAdmin()), sitePath(ORG, 'site_a'))))
  })

  it('retiring a site is a status change a scoped admin can make', async () => {
    // Records reference a site forever, so retirement is a status, not a deletion.
    await seed('site_a', site({ region: 'North' }))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), sitePath(ORG, 'site_a')), {
        status: 'inactive',
        updatedBy: 'u1',
      }),
    )
  })
})
