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
// rules/56-actions.rules
//
// One collection of CAPA rows for every module, with a read rule that has an
// unusual second clause: the OWNER may read their own action even when it sits
// outside their grant. That clause is what makes the tracker usable — a contractor's
// supervisor, an engineer covering two regions — and it is also the clause most
// likely to be widened by accident into "anyone may read anything with a uid in it".
// So it is tested from both directions, and across a tenant boundary, because a uid
// is global to the Auth project while an action is not.
//
// Writes are absolute: `allow write: if false`, stricter than any other module.
// Three rules decide whether a status change is legitimate and none can be
// expressed here, so the rules refuse rather than approximate. The outcome that
// prevents is the worst one this module has — an outstanding corrective action
// marked closed without the reason that makes the closure auditable.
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
const path = (id: string, orgId = ORG) => `organizations/${orgId}/actions/${id}`

const NOW = '2026-08-17T09:00:00.000Z'

type Site = { siteId: string; region: string; entity: string }

const action = (site: Site, ownerUid: string | null, over: Record<string, unknown> = {}) => ({
  orgId: ORG,
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
  schemaVersion: 1,
  createdAt: NOW,
  createdBy: 'u9',
  updatedAt: NOW,
  updatedBy: 'u9',
  deletedAt: null,
  sourceModule: 'audits',
  sourceId: 'a1',
  kind: 'corrective',
  title: 'Fit a fixed guard to the conveyor drive',
  ownerUid,
  ownerName: 'R. Kumar',
  dueDate: '2026-09-30',
  status: 'open',
  closedAt: null,
  closedBy: null,
  closureReason: null,
  ...over,
})

async function seed(id: string, data: Record<string, unknown>, orgId = ORG) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path(id, orgId)), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('reads are scoped like every other record', () => {
  it('a Site Admin reads an action at their own site', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('x1'))))
  })

  it('and not one at another site they own nothing at', async () => {
    // An action names a failure, a site and the person responsible for fixing it —
    // not information the whole org needs.
    await seed('x2', action(SITE_B, 'u7'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('x2'))))
  })

  it('an Employee reads their own site’s actions', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('x1'))))
  })

  it('a Region Admin reads inside their region only', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await seed('x2', action(SITE_B, 'u7'))
    await assertSucceeds(getDoc(doc(db(asRegionAdmin(SITE_A.region)), path('x1'))))
    await assertFails(getDoc(doc(db(asRegionAdmin(SITE_A.region)), path('x2'))))
  })

  it('an Entity Admin crosses regions inside their entity and stops at its edge', async () => {
    await seed('x3', action(SITE_C, 'u7'))
    await seed('x2', action(SITE_B, 'u7'))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('x3'))))
    await assertFails(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('x2'))))
  })

  it('an Admin reads any of them', async () => {
    await seed('x2', action(SITE_B, 'u7'))
    await assertSucceeds(getDoc(doc(db(asAdmin()), path('x2'))))
  })
})

describe('the owner clause — assigned work is visible to whoever must do it', () => {
  it('the owner reads their action at a site outside their grant', async () => {
    // The clause that makes the tracker usable: an engineer covering two regions is
    // assigned work at a site their grant does not cover.
    await seed('x2', action(SITE_B, 'u1'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('x2'))))
  })

  it('someone unrelated at another site cannot read the same row', async () => {
    // The negative half. Without it the owner clause would be indistinguishable from
    // an org-wide read.
    await seed('x2', action(SITE_B, 'u7'))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('x2'))))
  })

  it('an unowned action outside the caller’s scope stays unreadable', async () => {
    // `ownerUid: null` must not compare equal to an absent or unusual auth uid.
    await seed('x4', action(SITE_B, null))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('x4'))))
  })

  it('ownership does NOT cross a tenant boundary', async () => {
    // A uid is global to the Auth project. If the org check did not come first, being
    // named as owner in another customer's data would be enough to read it.
    await seed('x1', action(SITE_A, 'u1'), OTHER_ORG)
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId, ORG)), path('x1', OTHER_ORG))))
  })

  it('nor does it survive a caller with no claims', async () => {
    await seed('x1', action(SITE_A, 'u1'))
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, path('x1'))))
  })

  it('an Admin of one org still cannot read another org’s tracker', async () => {
    await seed('x1', action(SITE_A, 'u7'), OTHER_ORG)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path('x1', OTHER_ORG))))
  })
})

describe('there is no client write path at all', () => {
  it('an Employee cannot raise an action', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), path('new1')), action(SITE_A, 'u1')),
    )
  })

  it('a Site Admin cannot raise one at their own site', async () => {
    // Stricter than every other module a site admin writes. The status vocabulary is
    // closed, a no-op is refused and reopening needs a reason — none expressible here.
    await assertFails(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new2')), action(SITE_A, 'u1')),
    )
  })

  it('a Region Admin cannot raise one', async () => {
    await assertFails(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), path('new3')), action(SITE_A, 'u1')),
    )
  })

  it('not even an Admin can raise one', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), path('new4')), action(SITE_A, 'u1')))
  })

  it('the OWNER cannot close their own action', async () => {
    // The worst outcome this module has: an outstanding corrective action marked
    // closed without the reason that makes the closure auditable.
    await seed('x1', action(SITE_A, 'u1'))
    await assertFails(
      updateDoc(doc(db(asEmployee(SITE_A.siteId)), path('x1')), {
        status: 'done',
        closedAt: NOW,
        closedBy: 'u1',
        updatedBy: 'u1',
      }),
    )
  })

  it('nor can a Site Admin close it for them', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('x1')), {
        status: 'done',
        updatedBy: 'u1',
      }),
    )
  })

  it('nor an Admin', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('x1')), { status: 'done', updatedBy: 'u1' }),
    )
  })

  it('nor may anyone push the due date out', async () => {
    // Silently rescheduling an overdue action is how a CAPA tracker stops reporting
    // anything: nothing is ever late.
    await seed('x1', action(SITE_A, 'u1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('x1')), { dueDate: '2099-01-01', updatedBy: 'u1' }),
    )
  })

  it('nor reassign an action to somebody else', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('x1')), { ownerUid: 'u1', updatedBy: 'u1' }),
    )
  })

  it('nor delete one', async () => {
    await seed('x1', action(SITE_A, 'u7'))
    await assertFails(deleteDoc(doc(db(asAdmin()), path('x1'))))
  })
})
