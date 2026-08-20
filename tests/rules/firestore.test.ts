import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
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
  incidentDoc,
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
const path = (orgId: string, id: string) => `organizations/${orgId}/incidents/${id}`

/** Seed a document bypassing rules, so read tests have something to read. */
async function seed(id: string, data: Record<string, unknown>, collection = 'incidents') {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `organizations/${ORG}/${collection}/${id}`), data)
  })
}

describe('tenant isolation', () => {
  it('denies reading another org’s incident', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), `organizations/${OTHER_ORG}/incidents/i1`),
        incidentDoc(SITE_A, 'u9'),
      )
    })
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path(OTHER_ORG, 'i1'))))
  })

  it('denies an unauthenticated read', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    const anon = env.unauthenticatedContext().firestore()
    await assertFails(getDoc(doc(anon, path(ORG, 'i1'))))
  })

  it('denies a token carrying no claims — a half-provisioned account', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, path(ORG, 'i1'))))
  })

  it('denies writing a record labelled for a different org than its path', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path(ORG, 'i1')),
        incidentDoc(SITE_A, 'u1', { orgId: OTHER_ORG }),
      ),
    )
  })
})

describe('scope — region and entity are independent axes', () => {
  it('a North region admin reads a North site', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await assertSucceeds(getDoc(doc(db(asRegionAdmin('North')), path(ORG, 'i1'))))
  })

  it('a North region admin cannot read a South site of the same entity', async () => {
    // SITE_C is COCO/South. Proves region does not leak along the entity axis.
    await seed('i3', incidentDoc(SITE_C, 'u9'))
    await assertFails(getDoc(doc(db(asRegionAdmin('North')), path(ORG, 'i3'))))
  })

  it('a COCO entity admin reads COCO sites in both regions', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await seed('i3', incidentDoc(SITE_C, 'u9'))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin('COCO')), path(ORG, 'i1'))))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin('COCO')), path(ORG, 'i3'))))
  })

  it('a COCO entity admin cannot read a FOFO site', async () => {
    await seed('i2', incidentDoc(SITE_B, 'u9'))
    await assertFails(getDoc(doc(db(asEntityAdmin('COCO')), path(ORG, 'i2'))))
  })

  it('a site admin reads only its own site', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await seed('i2', incidentDoc(SITE_B, 'u9'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin('site_a')), path(ORG, 'i1'))))
    await assertFails(getDoc(doc(db(asSiteAdmin('site_a')), path(ORG, 'i2'))))
  })
})

describe('write authority', () => {
  it('a site admin may create at its own site', async () => {
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin('site_a')), path(ORG, 'n1')), incidentDoc(SITE_A, 'u1')),
    )
  })

  it('a site admin may not create at another site', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin('site_a')), path(ORG, 'n2')), incidentDoc(SITE_B, 'u1')),
    )
  })

  it('an employee may not create anything', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee('site_a')), path(ORG, 'n3')), incidentDoc(SITE_A, 'u1')),
    )
  })

  it('an employee may not update', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asEmployee('site_a')), path(ORG, 'i1')), {
        severity: 'critical',
        updatedBy: 'u1',
      }),
    )
  })

  it('nobody may hard-delete a safety record', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asAdmin()), path(ORG, 'i1'))))
  })

  it('rejects a create that attributes authorship to someone else', async () => {
    await assertFails(
      setDoc(
        doc(db(asSiteAdmin('site_a')), path(ORG, 'n4')),
        incidentDoc(SITE_A, 'u1', { updatedBy: 'someone_else' }),
      ),
    )
  })

  it('rejects a create missing schemaVersion', async () => {
    const { schemaVersion: _omit, ...withoutVersion } = incidentDoc(SITE_A, 'u1')
    await assertFails(setDoc(doc(db(asSiteAdmin('site_a')), path(ORG, 'n5')), withoutVersion))
  })

  it('refuses to rewrite creation history on update', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path(ORG, 'i1')), {
        createdBy: 'u1',
        updatedBy: 'u1',
      }),
    )
  })

  it('refuses to move a record to another site on update', async () => {
    await seed('i1', incidentDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path(ORG, 'i1')), {
        siteId: 'site_b',
        updatedBy: 'u1',
      }),
    )
  })
})

describe('medical boundary on /injuries — write but not read', () => {
  const injuryPath = (id: string) => `organizations/${ORG}/incidents/i1/injuries/${id}`

  async function seedInjury(id: string) {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), injuryPath(id)), incidentDoc(SITE_A, 'u9'))
    })
  }

  it('a site admin may create an injury record', async () => {
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin('site_a')), injuryPath('j1')), incidentDoc(SITE_A, 'u1')),
    )
  })

  it('a site admin may NOT read it back', async () => {
    await seedInjury('j1')
    await assertFails(getDoc(doc(db(asSiteAdmin('site_a')), injuryPath('j1'))))
  })

  it('an employee may not read clinical detail', async () => {
    await seedInjury('j1')
    await assertFails(getDoc(doc(db(asEmployee('site_a')), injuryPath('j1'))))
  })

  it('an admin may read it', async () => {
    await seedInjury('j1')
    await assertSucceeds(getDoc(doc(db(asAdmin()), injuryPath('j1'))))
  })

  it('a region admin may read an injury in its own region', async () => {
    await seedInjury('j1')
    await assertSucceeds(getDoc(doc(db(asRegionAdmin('North')), injuryPath('j1'))))
  })

  it('a region admin may not read an injury outside its region', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), injuryPath('j2')), incidentDoc(SITE_B, 'u9'))
    })
    await assertFails(getDoc(doc(db(asRegionAdmin('North')), injuryPath('j2'))))
  })
})

describe('audit log is append-only and unforgeable', () => {
  const auditPath = (id: string) => `organizations/${ORG}/auditLog/${id}`

  async function seedEntry(id: string) {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), auditPath(id)), {
        orgId: ORG,
        region: 'North',
        entity: 'COCO',
        type: 'incident.created',
        actorUid: 'u9',
        at: 1,
      })
    })
  }

  it('an admin may read entries', async () => {
    await seedEntry('a1')
    await assertSucceeds(getDoc(doc(db(asAdmin()), auditPath('a1'))))
  })

  it('no client may create an entry — it cannot be forged', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), auditPath('a2')), { orgId: ORG, type: 'faked', actorUid: 'u1' }),
    )
  })

  it('no client may update an entry — history cannot be rewritten', async () => {
    await seedEntry('a1')
    await assertFails(updateDoc(doc(db(asAdmin()), auditPath('a1')), { type: 'changed' }))
  })

  it('no client may delete an entry', async () => {
    await seedEntry('a1')
    await assertFails(deleteDoc(doc(db(asAdmin()), auditPath('a1'))))
  })

  it('a site admin cannot read the audit log at all', async () => {
    await seedEntry('a1')
    await assertFails(getDoc(doc(db(asSiteAdmin('site_a')), auditPath('a1'))))
  })
})

describe('encryption keys have no client write path', () => {
  const keyPath = (id: string) => `organizations/${ORG}/keys/${id}`

  it('a member may read wraps addressed to them', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), keyPath('k1')), { keyClass: 'general', wrapped: 'x' })
    })
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), keyPath('k1'))))
  })

  it('not even an admin may write a key — that would defeat the crypto model', async () => {
    // An admin who could wrap the medical key to themselves would undo the half
    // of the access model that is supposed to hold when a rule is widened.
    await assertFails(
      setDoc(doc(db(asAdmin()), keyPath('k2')), { keyClass: 'medical', wrapped: 'evil' }),
    )
  })
})

describe('membership has no client write path at all', () => {
  // Role assignment is governed by rank-and-scope logic that cannot be expressed
  // in the rules language (see rules/20-org.rules). Rather than approximate it
  // here and have the approximation drift from the real policy, every client write
  // is refused and refuseAssignment() in packages/domain is the single gate.
  const memberPath = (uid: string) => `organizations/${ORG}/members/${uid}`

  it('a site admin cannot promote themselves', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin('site_a')), memberPath('u1')), { grants: ['admin:*'] }),
    )
  })

  it('an employee cannot grant themselves anything', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee('site_a')), memberPath('u1')), { grants: ['region_admin:North'] }),
    )
  })

  it('a region admin cannot write membership directly', async () => {
    await assertFails(
      setDoc(doc(db(asRegionAdmin('North')), memberPath('u2')), { grants: ['site_admin:site_a'] }),
    )
  })

  it('not even an admin may write membership from a client', async () => {
    // The same reasoning as /keys: a path that bypasses the server bypasses the
    // only place the rank and scope rules are enforced.
    await assertFails(
      setDoc(doc(db(asAdmin()), memberPath('u2')), {
        grants: ['employee:site_a'],
        status: 'active',
      }),
    )
  })

  it('a member may read their own record', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), memberPath('u1')), {
        orgId: ORG,
        uid: 'u1',
        status: 'active',
        scopeRegion: 'North',
        scopeEntity: 'COCO',
      })
    })
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), memberPath('u1'))))
  })

  it('an employee may not read someone else’s record', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), memberPath('u_other')), {
        orgId: ORG,
        uid: 'u_other',
        status: 'active',
        scopeRegion: 'South',
        scopeEntity: 'FOFO',
      })
    })
    await assertFails(getDoc(doc(db(asEmployee('site_a')), memberPath('u_other'))))
  })
})

describe('module schemas', () => {
  it('every member may read them — the form engine needs them', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `organizations/${ORG}/moduleSchemas/incident`), {
        version: 1,
      })
    })
    await assertSucceeds(
      getDoc(doc(db(asEmployee('site_a')), `organizations/${ORG}/moduleSchemas/incident`)),
    )
  })

  it('only an admin may change them', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin('site_a')), `organizations/${ORG}/moduleSchemas/incident`), {
        version: 2,
      }),
    )
  })
})

describe('default deny', () => {
  it('an unmapped collection is inaccessible', async () => {
    await assertFails(getDoc(doc(db(asAdmin()), `organizations/${ORG}/notARealCollection/x`)))
    await assertFails(setDoc(doc(db(asAdmin()), `organizations/${ORG}/notARealCollection/x`), {}))
  })

  it('a root-level collection is inaccessible', async () => {
    await assertFails(getDoc(doc(db(asAdmin()), 'someRootCollection/x')))
  })
})

describe('rollups are function-written only', () => {
  it('a client cannot fabricate a compliance metric', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), `organizations/${ORG}/analyticsRollups/2026-08`), { trir: 0 }),
    )
  })
})

it('sanity: the assembled rules file was loaded', () => {
  expect(env).toBeDefined()
})
