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
// rules/55-training.rules
//
// Three collections, three read postures, and the reason each is what it is:
//
//   COURSES are a catalogue — org-wide, because anyone should be able to see what
//     training exists and how long it stays valid.
//   SESSIONS are a delivery — scoped, because they name who was and was not there.
//   RECORDS link a person to a competency — scoped, PLUS the subject always reads
//     their own, because somebody must be able to check whether their own ticket
//     has lapsed without asking an administrator.
//
// All three are server-write-only. A client-writable training record is a
// self-issued competency: somebody granting themselves the certification that
// permits the work.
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

const coursePath = (id: string, orgId = ORG) => `organizations/${orgId}/trainingCourses/${id}`
const sessionPath = (id: string, orgId = ORG) => `organizations/${orgId}/trainingSessions/${id}`
const recordPath = (id: string, orgId = ORG) => `organizations/${orgId}/trainingRecords/${id}`

const NOW = '2026-08-17T09:00:00.000Z'

type Site = { siteId: string; region: string; entity: string }

const base = (site: Site) => ({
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
})

const course = (over: Record<string, unknown> = {}) => ({
  ...base(SITE_A),
  title: 'Working at Height',
  code: 'WAH-01',
  validityMonths: 24,
  mandatory: true,
  ...over,
})

const session = (site: Site, over: Record<string, unknown> = {}) => ({
  ...base(site),
  courseId: 'WAH-01',
  heldOn: '2026-07-02',
  trainer: 'Priya Nair',
  attendance: [{ uid: 'u7', present: true }],
  ...over,
})

const record = (site: Site, subjectUid: string, over: Record<string, unknown> = {}) => ({
  ...base(site),
  courseId: 'WAH-01',
  subjectUid,
  // Identity fields are sealed client-side, so a rule cannot read them. What the
  // rule can still do is stop the wrong people fetching the row at all.
  personName: 'enc:v1:AAAA',
  personId: 'enc:v1:BBBB',
  completedOn: '2026-07-02',
  expiresOn: '2028-07-02',
  ...over,
})

async function seed(path_: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path_), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('the course catalogue is org-wide', () => {
  it('an Employee reads it', async () => {
    await seed(coursePath('c1'), course())
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_B.siteId)), coursePath('c1'))))
  })

  it('another tenant’s catalogue is invisible', async () => {
    await seed(coursePath('c1', OTHER_ORG), course())
    await assertFails(getDoc(doc(db(asAdmin(ORG)), coursePath('c1', OTHER_ORG))))
  })

  it('a caller with no claims reads nothing', async () => {
    await seed(coursePath('c1'), course())
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, coursePath('c1'))))
  })

  it('not even an Admin may add a course from a client', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), coursePath('c2')), course()))
  })

  it('nor change how long a certification stays valid', async () => {
    // validityMonths decides when everybody's ticket expires. A client that could
    // extend it would silently make a lapsed workforce look current.
    await seed(coursePath('c1'), course())
    await assertFails(
      updateDoc(doc(db(asAdmin()), coursePath('c1')), { validityMonths: 999, updatedBy: 'u1' }),
    )
  })

  it('nor delete one', async () => {
    await seed(coursePath('c1'), course())
    await assertFails(deleteDoc(doc(db(asAdmin()), coursePath('c1'))))
  })
})

describe('sessions are scoped — they name who was and was not there', () => {
  it('a Site Admin reads a session at their own site', async () => {
    await seed(sessionPath('s1'), session(SITE_A))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), sessionPath('s1'))))
  })

  it('and not one at another site', async () => {
    await seed(sessionPath('s2'), session(SITE_B))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), sessionPath('s2'))))
  })

  it('an Employee at another site cannot read it either', async () => {
    await seed(sessionPath('s2'), session(SITE_B))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), sessionPath('s2'))))
  })

  it('a Region Admin reads inside their region only', async () => {
    await seed(sessionPath('s1'), session(SITE_A))
    await seed(sessionPath('s2'), session(SITE_B))
    await assertSucceeds(getDoc(doc(db(asRegionAdmin(SITE_A.region)), sessionPath('s1'))))
    await assertFails(getDoc(doc(db(asRegionAdmin(SITE_A.region)), sessionPath('s2'))))
  })

  it('an Entity Admin crosses regions inside their entity and stops at its edge', async () => {
    await seed(sessionPath('s3'), session(SITE_C))
    await seed(sessionPath('s2'), session(SITE_B))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), sessionPath('s3'))))
    await assertFails(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), sessionPath('s2'))))
  })

  it('another tenant’s sessions are invisible', async () => {
    await seed(sessionPath('s1', OTHER_ORG), session(SITE_A))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), sessionPath('s1', OTHER_ORG))))
  })

  it('not even an Admin may record a session from a client', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), sessionPath('s4')), session(SITE_A)))
  })

  it('nor amend an attendance list', async () => {
    // The register of who attended is the evidence a person was trained; editable
    // attendance is attendance nobody can rely on.
    await seed(sessionPath('s1'), session(SITE_A))
    await assertFails(
      updateDoc(doc(db(asAdmin()), sessionPath('s1')), {
        attendance: [{ uid: 'u1', present: true }],
        updatedBy: 'u1',
      }),
    )
  })
})

describe('a person may always read their own training record', () => {
  it('even when it sits at a site they have no grant for', async () => {
    // The clause that keeps the module usable. Refusing this is how people end up
    // working on an expired ticket because only an administrator could check.
    await seed(recordPath('r1'), record(SITE_B, 'u1'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), recordPath('r1'))))
  })

  it('but a colleague at another site cannot read it', async () => {
    // The negative half of the same clause: subject-reads-own must not widen into
    // anyone-reads-anyone.
    await seed(recordPath('r2'), record(SITE_B, 'u7'))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), recordPath('r2'))))
  })

  it('a Site Admin reads records at their own site', async () => {
    await seed(recordPath('r3'), record(SITE_A, 'u7'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), recordPath('r3'))))
  })

  it('and not records at another site', async () => {
    await seed(recordPath('r2'), record(SITE_B, 'u7'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), recordPath('r2'))))
  })

  it('an Admin reads any of them', async () => {
    await seed(recordPath('r2'), record(SITE_B, 'u7'))
    await assertSucceeds(getDoc(doc(db(asAdmin()), recordPath('r2'))))
  })

  it('subject-reads-own does NOT reach across tenants', async () => {
    // A uid is global to the Auth project, so matching subjectUid must never be
    // enough on its own — the org check has to hold first.
    await seed(recordPath('r1', OTHER_ORG), record(SITE_A, 'u1'))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId, ORG)), recordPath('r1', OTHER_ORG))))
  })
})

describe('a training record cannot be self-issued', () => {
  it('an Employee cannot write their own certification', async () => {
    // The whole point: somebody granting themselves the competency that permits the
    // work they are about to do.
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), recordPath('new1')), record(SITE_A, 'u1')),
    )
  })

  it('a Site Admin cannot issue one either', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), recordPath('new2')), record(SITE_A, 'u7')),
    )
  })

  it('not even an Admin, from a client', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), recordPath('new3')), record(SITE_A, 'u7')))
  })

  it('and nobody may push an expiry date out', async () => {
    // Extending an expiry is the same act as issuing a certification, one field
    // smaller.
    await seed(recordPath('r3'), record(SITE_A, 'u1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), recordPath('r3')), { expiresOn: '2099-01-01', updatedBy: 'u1' }),
    )
  })

  it('nor delete a record that shows a lapse', async () => {
    await seed(recordPath('r3'), record(SITE_A, 'u1'))
    await assertFails(deleteDoc(doc(db(asAdmin()), recordPath('r3'))))
  })
})
