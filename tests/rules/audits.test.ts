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
// rules/53-audits.rules
//
// Internal audit is the module where the person being checked and the person able
// to write the record are most often the same person, so almost every assertion
// here is about that: an audit signed off by its own auditee, a major
// nonconformity with no stated ground, a finding verified by whoever wrote the
// response, a reference number quietly renumbered after the report went out.
//
// The three narrative fields are sealed in the browser, which is why widening a
// read rule here yields ciphertext rather than an allegation about a named
// colleague — enforcement by arithmetic rather than by policy. What the rules can
// still do is stop the rows being fetched at all, and stop the sealed fields being
// stored in the clear.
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

const path = (id: string, orgId = ORG) => `organizations/${orgId}/audits/${id}`
const findingPath = (id: string, fid: string, orgId = ORG) => `${path(id, orgId)}/findings/${fid}`

const NOW = '2026-08-17T09:00:00.000Z'
const SEALED = 'enc:v1:Kd81AAAA'

type Site = { siteId: string; region: string; entity: string }

const audit = (site: Site, uid: string, over: Record<string, unknown> = {}) => ({
  orgId: ORG,
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
  schemaVersion: 1,
  createdAt: NOW,
  createdBy: uid,
  updatedAt: NOW,
  updatedBy: uid,
  deletedAt: null,
  refNo: 'IA-2026-014',
  standard: 'ISO 45001:2018',
  clausesInScope: ['8.1', '9.2'],
  leadAuditor: 'Priya Nair',
  auditee: 'Ravi Kumar',
  // The reference implementation's literal, replicated verbatim. The rules
  // fragment pins create to exactly this string.
  status: 'Planned',
  stageEnteredAt: NOW,
  stageHistory: [],
  ...over,
})

const finding = (
  site: Site,
  uid: string,
  auditId: string,
  over: Record<string, unknown> = {},
) => ({
  orgId: ORG,
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
  schemaVersion: 1,
  createdAt: NOW,
  createdBy: uid,
  updatedAt: NOW,
  updatedBy: uid,
  deletedAt: null,
  auditId,
  refNo: 'IA-2026-014-F1',
  clauseRef: '8.1',
  findingType: 'Observation',
  // Sealed in the browser under the general key.
  description: SEALED,
  evidence: SEALED,
  rootCause: SEALED,
  systemAbsent: false,
  repeatOfClosedFinding: false,
  immediateRiskOfSeriousHarm: false,
  legalBreach: false,
  raisedAt: NOW,
  raisedBy: uid,
  respondedAt: null,
  respondedBy: null,
  verifiedAt: null,
  verifiedBy: null,
  ...over,
})

async function seed(path_: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path_), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('audits are scoped, and confined to their tenant', () => {
  it('a Site Admin reads an audit of their own site', async () => {
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('a1'))))
  })

  it('and not one of another site', async () => {
    await seed(path('a2'), audit(SITE_B, 'u9'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('a2'))))
  })

  it('an Entity Admin crosses regions inside their entity and stops at its edge', async () => {
    await seed(path('a3'), audit(SITE_C, 'u9'))
    await seed(path('a2'), audit(SITE_B, 'u9'))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('a3'))))
    await assertFails(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('a2'))))
  })

  it('an Admin of one org cannot read another org’s audits', async () => {
    await seed(path('a1', OTHER_ORG), audit(SITE_A, 'u9'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path('a1', OTHER_ORG))))
  })

  it('nor its findings', async () => {
    await seed(findingPath('a1', 'f1', OTHER_ORG), finding(SITE_A, 'u9', 'a1'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), findingPath('a1', 'f1', OTHER_ORG))))
  })
})

describe('who may plan an audit', () => {
  it('a Site Admin may, at their own site', async () => {
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new1')), audit(SITE_A, 'u1')),
    )
  })

  it('but not at another site', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new2')), audit(SITE_B, 'u1')),
    )
  })

  it('an Employee may not — they read audit findings, they do not raise them', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), path('new3')), audit(SITE_A, 'u1')),
    )
  })

  it('a Region Admin plans inside their own region only', async () => {
    await assertSucceeds(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), path('n1')), audit(SITE_A, 'u1')),
    )
    await assertFails(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), path('n2')), audit(SITE_B, 'u1')),
    )
  })
})

describe('an audit must be judgeable', () => {
  it('refuses an audit whose lead auditor is also its auditee', async () => {
    // ISO 45001 §9.2.2. An audit signed off by its own auditee is void rather than
    // merely irregular, and a client writing directly is exactly the path that would
    // skip the readable server-side check.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad1')),
        audit(SITE_A, 'u1', { leadAuditor: 'Ravi Kumar', auditee: 'Ravi Kumar' }),
      ),
    )
  })

  it('refuses an audit covering no clauses', async () => {
    // With no criteria, nothing it reports can be a conformity or a nonconformity
    // against anything.
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad2')), audit(SITE_A, 'u1', { clausesInScope: [] })),
    )
  })

  it('refuses an audit created at any stage but the first', async () => {
    // Arriving already closed would record that findings were raised, answered and
    // verified in one write.
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad3')), audit(SITE_A, 'u1', { status: 'Closed' })),
    )
  })

  it('refuses an unknown stage', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad4')), audit(SITE_A, 'u1', { status: 'abandoned' })),
    )
  })

  // ── The test that catches the silent failure ───────────────────────────────
  //
  // The statuses are the reference implementation's display labels, stored
  // verbatim, and `isKnownStage` is a hand-typed copy of them. A rule list that
  // disagrees with what the domain writes does not error — it DENIES, with nothing
  // in any log naming the cause. These two assert the disagreement in both
  // directions: the lowercase vocabulary this module used to store is refused, and
  // a casing near-miss of the current one is refused too.
  it('refuses the lowercase statuses this module used to store', async () => {
    for (const [i, old] of ['planned', 'fieldwork', 'response', 'verification', 'closed'].entries()) {
      await assertFails(
        setDoc(doc(db(asAdmin()), path(`stale${i}`)), audit(SITE_A, 'u1', { status: old })),
      )
    }
  })

  it('refuses a casing or spacing near-miss of a real status', async () => {
    for (const [i, near] of ['planned', 'PLANNED', ' Planned', 'Submitted For Verification'].entries()) {
      await assertFails(
        setDoc(doc(db(asAdmin()), path(`near${i}`)), audit(SITE_A, 'u1', { status: near })),
      )
    }
  })

  it('refuses one arriving with a pre-written stage trail', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad5')),
        audit(SITE_A, 'u1', {
          stageHistory: [{ from: 'Planned', to: 'Reported', at: NOW, by: 'u1', reason: null }],
        }),
      ),
    )
  })

  it('refuses one arriving already withdrawn', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad6')), audit(SITE_A, 'u1', { deletedAt: NOW })),
    )
  })

  it('refuses a create attributed to somebody else', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), path('bad7')), audit(SITE_A, 'u2')))
  })
})

describe('an audit cannot renumber itself or move out of oversight', () => {
  it('refuses a change to the reference number', async () => {
    // The refNo is the audit's identity in every certification pack that quotes it.
    // An audit that renumbers itself invalidates whatever has already been sent out.
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('a1')), { refNo: 'IA-2026-999', updatedBy: 'u1' }),
    )
  })

  it('a Region Admin cannot pull another region’s audit into their own', async () => {
    await seed(path('a2'), audit(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('a2')), {
        region: SITE_A.region,
        updatedBy: 'u1',
      }),
    )
  })

  it('nor push one of their own out to another region', async () => {
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('a1')), {
        region: SITE_B.region,
        updatedBy: 'u1',
      }),
    )
  })

  it('a Site Admin may edit an audit of their own site', async () => {
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('a1')), {
        status: 'Reported',
        updatedBy: 'u1',
      }),
    )
  })

  it('and may NOT withdraw it — the person audited must not make the audit vanish', async () => {
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('a1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('a Region Admin may withdraw one in their region', async () => {
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('a1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('the stage trail cannot be shortened', async () => {
    await seed(
      path('a1'),
      audit(SITE_A, 'u9', {
        status: 'Submitted for Verification',
        stageHistory: [
          { from: 'Planned', to: 'Reported', at: NOW, by: 'u9', reason: null },
          {
            from: 'Reported',
            to: 'Submitted for Verification',
            at: NOW,
            by: 'u9',
            reason: null,
          },
        ],
      }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('a1')), { stageHistory: [], updatedBy: 'u1' }),
    )
  })

  it('nobody hard-deletes an audit, not even an Admin', async () => {
    await seed(path('a1'), audit(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asAdmin()), path('a1'))))
  })
})

describe('findings inherit the audit’s read reach', () => {
  it('a Site Admin reads a finding against their own site', async () => {
    // Same authority as the audit, deliberately: an audit report with the findings
    // removed is not a smaller version of the truth, it is a different claim.
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), findingPath('a1', 'f1'))))
  })

  it('and not one against another site', async () => {
    await seed(findingPath('a2', 'f1'), finding(SITE_B, 'u9', 'a2'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), findingPath('a2', 'f1'))))
  })

  it('an Employee reads their own site’s findings', async () => {
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), findingPath('a1', 'f1'))))
  })
})

describe('the sealed narrative must actually arrive sealed', () => {
  it('refuses a plaintext description', async () => {
    // Storing it would put an allegation about a named person in the clear in a
    // system that reports itself as encrypted — the failure nobody notices.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new1')),
        finding(SITE_A, 'u1', 'a1', {
          description: 'The shift supervisor signed the permit without checking isolation.',
        }),
      ),
    )
  })

  it('refuses plaintext evidence even when the description is sealed', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new2')),
        finding(SITE_A, 'u1', 'a1', { evidence: 'Photograph of permit 4412' }),
      ),
    )
  })

  it('refuses a blank description — unlike minutes, a finding always has one', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new3')),
        finding(SITE_A, 'u1', 'a1', { description: '' }),
      ),
    )
  })

  it('refuses an update that replaces a sealed description with plaintext', async () => {
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), findingPath('a1', 'f1')), {
        description: 'in the clear',
        updatedBy: 'u1',
      }),
    )
  })
})

describe('the finding type vocabulary is the reference’s, exactly', () => {
  // Same hazard as the statuses: `isKnownType` is a hand-typed copy of
  // FINDING_TYPES, and a value the domain writes but the rule does not list is
  // DENIED rather than reported.
  it('refuses the snake_case types this module used to store', async () => {
    for (const [i, old] of ['observation', 'minor_nc', 'major_nc', 'conformity'].entries()) {
      await assertFails(
        setDoc(
          doc(db(asAdmin()), findingPath('a1', `stale${i}`)),
          finding(SITE_A, 'u1', 'a1', { findingType: old }),
        ),
      )
    }
  })

  it('accepts each of the four reference literals', async () => {
    // 'Major NC' is absent: it needs a grading ground, which the next block covers.
    for (const [i, type] of ['Observation', 'OFI', 'Minor NC'].entries()) {
      await assertSucceeds(
        setDoc(
          doc(db(asAdmin()), findingPath('a1', `ok${i}`)),
          finding(SITE_A, 'u1', 'a1', { findingType: type }),
        ),
      )
    }
  })
})

describe('a major nonconformity must be justifiable', () => {
  it('refuses a major NC with no stated ground', async () => {
    // An unjustifiable major finding is one the auditee overturns, and every later
    // major finding is then negotiable.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new4')),
        finding(SITE_A, 'u1', 'a1', { findingType: 'Major NC' }),
      ),
    )
  })

  it('accepts one with a ground', async () => {
    await assertSucceeds(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new5')),
        finding(SITE_A, 'u1', 'a1', { findingType: 'Major NC', legalBreach: true }),
      ),
    )
  })

  it('refuses grading grounds on an observation', async () => {
    // A record whose type and content disagree, and which one a trend chart believes
    // becomes a coin toss.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new6')),
        finding(SITE_A, 'u1', 'a1', { findingType: 'Observation', legalBreach: true }),
      ),
    )
  })

  it('refuses a missing grading ground — undefined would read as "not a ground"', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new7')),
        finding(SITE_A, 'u1', 'a1', { systemAbsent: null }),
      ),
    )
  })

  it('refuses an unknown finding type', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new8')),
        finding(SITE_A, 'u1', 'a1', { findingType: 'serious_concern' }),
      ),
    )
  })

  it('refuses a finding filed under an audit it does not name', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), findingPath('a1', 'new9')), finding(SITE_A, 'u1', 'a9')),
    )
  })
})

describe('a finding cannot be created already answered', () => {
  it('refuses one arriving with a response', async () => {
    // One write recording a nonconformity, its correction and the confirmation that
    // the correction worked.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new10')),
        finding(SITE_A, 'u1', 'a1', { respondedAt: NOW, respondedBy: 'u1' }),
      ),
    )
  })

  it('refuses one arriving already verified', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), findingPath('a1', 'new11')),
        finding(SITE_A, 'u1', 'a1', { verifiedAt: NOW, verifiedBy: 'u1' }),
      ),
    )
  })
})

describe('nobody verifies their own response', () => {
  // The one rule here that could not be expressed as a permission: the same site
  // admin may legitimately verify a colleague's response and not their own.
  it('refuses a verifier who is the stored responder', async () => {
    await seed(
      findingPath('a1', 'f1'),
      finding(SITE_A, 'u9', 'a1', {
        findingType: 'Minor NC',
        respondedAt: NOW,
        respondedBy: 'u1',
      }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), findingPath('a1', 'f1')), {
        verifiedAt: NOW,
        verifiedBy: 'u1',
        updatedBy: 'u1',
      }),
    )
  })

  it('allows a different verifier', async () => {
    await seed(
      findingPath('a1', 'f1'),
      finding(SITE_A, 'u9', 'a1', {
        findingType: 'Minor NC',
        respondedAt: NOW,
        respondedBy: 'u7',
      }),
    )
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), findingPath('a1', 'f1')), {
        verifiedAt: NOW,
        verifiedBy: 'u1',
        updatedBy: 'u1',
      }),
    )
  })

  it('cannot be satisfied by rewriting the responder in the same write', async () => {
    // The comparison is against the STORED respondedBy, and provenanceUnchanged pins
    // the rest — so the responder is fixed before a verifier can appear.
    await seed(
      findingPath('a1', 'f1'),
      finding(SITE_A, 'u9', 'a1', {
        findingType: 'Minor NC',
        respondedAt: NOW,
        respondedBy: 'u1',
      }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), findingPath('a1', 'f1')), {
        respondedBy: 'u7',
        verifiedAt: NOW,
        verifiedBy: 'u1',
        updatedBy: 'u1',
      }),
    )
  })
})

describe('a finding’s provenance is frozen', () => {
  it('refuses a change to who raised it', async () => {
    // A finding whose author can be rewritten is not evidence of anything, and
    // raisedBy is what the response and verification are checked against.
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), findingPath('a1', 'f1')), {
        raisedBy: 'u1',
        updatedBy: 'u1',
      }),
    )
  })

  it('refuses a change to the finding’s reference number', async () => {
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), findingPath('a1', 'f1')), {
        refNo: 'IA-2026-014-F9',
        updatedBy: 'u1',
      }),
    )
  })

  it('a Site Admin cannot edit a finding against another site', async () => {
    await seed(findingPath('a2', 'f1'), finding(SITE_B, 'u9', 'a2'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), findingPath('a2', 'f1')), {
        clauseRef: '9.1',
        updatedBy: 'u1',
      }),
    )
  })

  it('an Employee cannot raise a finding at all', async () => {
    await assertFails(
      setDoc(
        doc(db(asEmployee(SITE_A.siteId)), findingPath('a1', 'new12')),
        finding(SITE_A, 'u1', 'a1'),
      ),
    )
  })

  it('nobody hard-deletes a finding', async () => {
    // Deleting one is how a nonconformity stops existing between the audit and the
    // surveillance visit.
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertFails(deleteDoc(doc(db(asAdmin()), findingPath('a1', 'f1'))))
  })
})

// ── KNOWN GAP, characterised rather than asserted ────────────────────────────
//
// The audit itself splits its update rule in two: a soft delete is held to
// `canDeleteRecord`, which excludes site admins, and an ordinary edit is held to
// `canWriteRecord`, which includes them. The FINDINGS subcollection has no such
// split — its `allow update` (rules/53-audits.rules, the block beginning
// `allow update: if canWriteRecord(...)` under `match /findings/{findingId}`)
// checks neither `isSoftDeleteOnly` nor `deletedAtUnchanged`. So a Site Admin can
// stamp `deletedAt` on a finding raised against their own site, which withdraws the
// nonconformity from every default query — the outcome the fragment header says
// must not be possible ("The person being audited must not be able to make the
// audit disappear", mirroring delete:audit_finding, which site_admin does not hold).
//
// Pinned in the direction the rules ACTUALLY behave so the suite stays green and
// the gap stays visible. Invert when the fragment gains the soft-delete split. Not
// fixed here: the audits fragment is another module's, and the change has to be
// reviewed against ROLE_PERMISSIONS in packages/domain/src/rbac.ts rather than
// patched to make a test pass.
describe('withdrawal of a FINDING is not held to delete authority', () => {
  it('KNOWN GAP: a Site Admin can currently withdraw a finding against their own site', async () => {
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), findingPath('a1', 'f1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('a Site Admin at ANOTHER site still cannot — scope holds either way', async () => {
    await seed(findingPath('a1', 'f1'), finding(SITE_A, 'u9', 'a1'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_B.siteId)), findingPath('a1', 'f1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })
})

describe('revisions are written server-side only', () => {
  const revision = {
    orgId: ORG,
    siteId: SITE_A.siteId,
    region: SITE_A.region,
    entity: SITE_A.entity,
    at: NOW,
    by: 'u9',
    before: {},
  }

  it('a member in scope may read one', async () => {
    await seed(`${path('a1')}/revisions/r1`, revision)
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), `${path('a1')}/revisions/r1`)))
  })

  it('a member out of scope may not', async () => {
    await seed(`${path('a1')}/revisions/r1`, revision)
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_B.siteId)), `${path('a1')}/revisions/r1`)))
  })

  it('not even an Admin may author one', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), `${path('a1')}/revisions/r2`), revision))
  })
})
