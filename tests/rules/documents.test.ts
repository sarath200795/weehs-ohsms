import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, afterEach, beforeAll, describe, it } from 'vitest'
import { ORG, OTHER_ORG, asAdmin, asEmployee, asRegionAdmin, asSiteAdmin, makeTestEnv } from './helpers'

// ─────────────────────────────────────────────────────────────────────────────
// rules/54-documents.rules
//
// The register reads WIDE and writes NOWHERE, and both halves are deliberate.
//
// Wide, because the point of a controlled document is that people read it: an SDS
// nobody can open is worse than useless to the person handling the substance.
//
// Nowhere, because version, approval state and effective date are the record of
// what was in force on a given day — which is exactly what an investigation turns
// on. A client that could write here could mark its own draft approved, or move an
// effective date backwards so a procedure appears to have governed an incident it
// was written after.
//
// So the tests that matter are the refusals, and they are asserted for an ADMIN:
// a rule that only refuses an employee has not been shown to refuse anybody who
// would actually try.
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

const path = (id: string, orgId = ORG) => `organizations/${orgId}/documents/${id}`
const versionPath = (id: string, v: string, orgId = ORG) => `${path(id, orgId)}/versions/${v}`
const ackPath = (id: string, a: string, orgId = ORG) => `${path(id, orgId)}/acknowledgements/${a}`

const NOW = '2026-08-17T09:00:00.000Z'

const document_ = (over: Record<string, unknown> = {}) => ({
  orgId: ORG,
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  schemaVersion: 1,
  createdAt: NOW,
  createdBy: 'u9',
  updatedAt: NOW,
  updatedBy: 'u9',
  deletedAt: null,
  title: 'Lockout / Tagout Procedure',
  kind: 'procedure',
  reference: 'PRO-014',
  version: 3,
  approvalState: 'approved',
  effectiveDate: '2026-02-01',
  reviewDueDate: '2027-02-01',
  ...over,
})

async function seed(path_: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path_), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('the register is readable across the org', () => {
  it('an Employee reads a document scoped to a site that is not theirs', async () => {
    // The one collection where scoping reads would do harm: hiding the SDS for a
    // chemical from the contractor working with it.
    await seed(path('d1'), document_({ siteId: 'site_b', region: 'South', entity: 'FOFO' }))
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), path('d1'))))
  })

  it('and so does a Site Admin', async () => {
    await seed(path('d1'), document_())
    await assertSucceeds(getDoc(doc(db(asSiteAdmin('site_a')), path('d1'))))
  })

  it('but not across tenants, even as an Admin', async () => {
    await seed(path('d1', OTHER_ORG), document_())
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path('d1', OTHER_ORG))))
  })

  it('and not at all without claims', async () => {
    await seed(path('d1'), document_())
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, path('d1'))))
  })
})

describe('no client may change what a document says', () => {
  it('an Employee cannot create one', async () => {
    await assertFails(setDoc(doc(db(asEmployee('site_a')), path('new1')), document_()))
  })

  it('a Site Admin cannot create one', async () => {
    await assertFails(setDoc(doc(db(asSiteAdmin('site_a')), path('new2')), document_()))
  })

  it('a Region Admin cannot create one', async () => {
    await assertFails(setDoc(doc(db(asRegionAdmin('North')), path('new3')), document_()))
  })

  it('not even an Admin can create one', async () => {
    // The approval lifecycle, the review-date arithmetic and version supersession
    // are enforced in one place server-side. A rule that let an Admin through would
    // leave a path that skips all three.
    await assertFails(setDoc(doc(db(asAdmin()), path('new4')), document_()))
  })

  it('not even an Admin can mark a draft approved', async () => {
    await seed(path('d1'), document_({ approvalState: 'draft' }))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('d1')), { approvalState: 'approved', updatedBy: 'u1' }),
    )
  })

  it('not even an Admin can move an effective date backwards', async () => {
    // The write that would make a procedure appear to have been in force during an
    // incident it was actually written after.
    await seed(path('d1'), document_())
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('d1')), { effectiveDate: '2020-01-01', updatedBy: 'u1' }),
    )
  })

  it('not even an Admin can delete one', async () => {
    await seed(path('d1'), document_())
    await assertFails(deleteDoc(doc(db(asAdmin()), path('d1'))))
  })
})

describe('versions are the historical record and are immutable from a client', () => {
  const version = { version: 2, body: 'enc:v1:AAAA', supersededAt: NOW, approvedBy: 'u9' }

  it('a member may read one', async () => {
    await seed(versionPath('d1', 'v2'), version)
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), versionPath('d1', 'v2'))))
  })

  it('another tenant’s versions are invisible', async () => {
    await seed(versionPath('d1', 'v2', OTHER_ORG), version)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), versionPath('d1', 'v2', OTHER_ORG))))
  })

  it('not even an Admin may write one', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), versionPath('d1', 'v3')), version))
  })

  it('nor edit a superseded one', async () => {
    // A superseded version that can be edited destroys the ability to say what the
    // procedure actually said at the time.
    await seed(versionPath('d1', 'v2'), version)
    await assertFails(
      updateDoc(doc(db(asAdmin()), versionPath('d1', 'v2')), { body: 'enc:v1:BBBB' }),
    )
  })

  it('nor delete one', async () => {
    await seed(versionPath('d1', 'v2'), version)
    await assertFails(deleteDoc(doc(db(asAdmin()), versionPath('d1', 'v2'))))
  })
})

describe('acknowledgements are a signature, so only their subject and an Admin see them', () => {
  const ack = (uid: string) => ({ uid, version: 3, acknowledgedAt: NOW })

  it('a member reads their own', async () => {
    await seed(ackPath('d1', 'a1'), ack('u1'))
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), ackPath('d1', 'a1'))))
  })

  it('and not a colleague’s', async () => {
    // Who has and has not read a procedure is a performance record about a named
    // person, not register data.
    await seed(ackPath('d1', 'a2'), ack('u2'))
    await assertFails(getDoc(doc(db(asEmployee('site_a')), ackPath('d1', 'a2'))))
  })

  it('a Site Admin cannot read a colleague’s either', async () => {
    await seed(ackPath('d1', 'a2'), ack('u2'))
    await assertFails(getDoc(doc(db(asSiteAdmin('site_a')), ackPath('d1', 'a2'))))
  })

  it('an Admin reads the whole list', async () => {
    await seed(ackPath('d1', 'a2'), ack('u2'))
    await assertSucceeds(getDoc(doc(db(asAdmin()), ackPath('d1', 'a2'))))
  })

  it('an Admin of another org reads none of it', async () => {
    await seed(ackPath('d1', 'a2', OTHER_ORG), ack('u2'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), ackPath('d1', 'a2', OTHER_ORG))))
  })

  it('nobody may forge an acknowledgement — not even for themselves', async () => {
    // A client-writable acknowledgement is a signature anyone could forge, which
    // makes the whole training-and-competence record worthless.
    await assertFails(setDoc(doc(db(asEmployee('site_a')), ackPath('d1', 'a3')), ack('u1')))
  })

  it('nor may an Admin write one on somebody’s behalf', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), ackPath('d1', 'a4')), ack('u2')))
  })

  it('nor delete one', async () => {
    await seed(ackPath('d1', 'a1'), ack('u1'))
    await assertFails(deleteDoc(doc(db(asAdmin()), ackPath('d1', 'a1'))))
  })
})
