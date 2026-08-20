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
// rules/51-drills.rules
//
// The asymmetry this file exists to hold in place: a Site Admin MAY author a drill
// record — running the programme is their job — and MAY NOT withdraw one. The
// person under most pressure to make a failed evacuation disappear is the person
// whose site failed it, so `canDeleteRecord` excludes them and `allow delete` is
// closed to everybody.
//
// The rest is the coarse shape guarantees: a scenario the platform cannot compute a
// cadence for, a record with no date that would never appear on any due list, a
// reference that disagrees with the document id, and a stage history that shrinks.
// Each is something no legitimate client could send, which is the standard for
// putting a check in a rule at all.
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

const path = (id: string, orgId = ORG) => `organizations/${orgId}/mockDrills/${id}`
const revisionPath = (id: string, rev: string, orgId = ORG) => `${path(id, orgId)}/revisions/${rev}`

const NOW = '2026-08-17T09:00:00.000Z'

type Site = { siteId: string; region: string; entity: string }

/**
 * A valid drill. `ref` doubles as the document id, so any test that changes one
 * without the other is probing `identityMatchesId` — which is the point of it.
 */
const drill = (site: Site, uid: string, ref: string, over: Record<string, unknown> = {}) => ({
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
  ref,
  drillType: 'Fire Emergency',
  eventType: 'Mock Drill',
  // The scenario sub-type and the filed grade, stored as the reference stores them:
  // ids for the sub-types, and the display strings themselves for the outcome.
  fireSource: 'electrical-panel',
  medicalIncidentType: '',
  outcome: 'Pass',
  score: 92,
  plannedDate: '2026-09-01',
  conductedDate: null,
  incidentCommander: 'u9',
  teamsAlerted: ['Fire Warden', 'First Aid'],
  evacuationSeconds: 168,
  targetEvacuationSeconds: 180,
  responseSeconds: 45,
  headcountExpected: 84,
  headcountAccounted: 84,
  assemblyPoint: 'Car park B',
  assemblyPointVerified: true,
  observations: '',
  lessonsLearned: '',
  status: 'planned',
  stageEnteredAt: NOW,
  stageHistory: [],
  ...over,
})

async function seed(id: string, data: Record<string, unknown>, orgId = ORG) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path(id, orgId)), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('reads are scoped to the caller’s grant', () => {
  it('a Site Admin reads a drill at their own site', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d1'))))
  })

  it('and not one at another site', async () => {
    await seed('d2', drill(SITE_B, 'u9', 'd2'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d2'))))
  })

  it('an Employee reads their own site’s drills — they are the people who evacuate', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('d1'))))
  })

  it('an Entity Admin crosses regions inside their entity, and stops at its edge', async () => {
    await seed('d3', drill(SITE_C, 'u9', 'd3'))
    await seed('d2', drill(SITE_B, 'u9', 'd2'))
    await assertSucceeds(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('d3'))))
    await assertFails(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('d2'))))
  })

  it('an Admin of one org cannot read another org’s drills', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'), OTHER_ORG)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path('d1', OTHER_ORG))))
  })

  it('nor write into another org', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin(ORG)), path('x1', OTHER_ORG)), drill(SITE_A, 'u1', 'x1')),
    )
  })
})

describe('who may author a drill record', () => {
  it('a Site Admin may create one at their own site', async () => {
    // Unlike /riskAssessments. Running the drill programme IS the site admin's job,
    // and SITE_ADMIN_WRITABLE in rbac.ts includes 'drill' for that reason.
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new1')), drill(SITE_A, 'u1', 'new1')),
    )
  })

  it('but not at another site', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new2')), drill(SITE_B, 'u1', 'new2')),
    )
  })

  it('an Employee may not create one', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), path('new3')), drill(SITE_A, 'u1', 'new3')),
    )
  })

  it('a Region Admin creates in their own region and not another', async () => {
    await assertSucceeds(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), path('n1')), drill(SITE_A, 'u1', 'n1')),
    )
    await assertFails(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), path('n2')), drill(SITE_B, 'u1', 'n2')),
    )
  })

  it('refuses a create attributed to somebody else', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad0')), drill(SITE_A, 'u2', 'bad0')),
    )
  })
})

describe('the shape guarantees on a drill record', () => {
  it('refuses a scenario the platform cannot compute a cadence for', async () => {
    // Not pedantry: the cadence interval, the target time and whether an assembly
    // point applies are all keyed off drillType, so a tenth scenario is a record
    // whose compliance state is undefined.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad1')),
        drill(SITE_A, 'u1', 'bad1', { drillType: 'Zombie Outbreak' }),
      ),
    )
  })

  it('refuses an unknown event type — it decides whether the drill counts', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad2')),
        drill(SITE_A, 'u1', 'bad2', { eventType: 'Fire Drill-ish' }),
      ),
    )
  })

  it('refuses a stage outside the pipeline, including a "cancelled" one', async () => {
    // DRILL_STAGES has no cancel: cancelling is how a missed drill is cleared off the
    // overdue list without the drill having happened.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad3')),
        drill(SITE_A, 'u1', 'bad3', { status: 'cancelled' }),
      ),
    )
  })

  it('refuses a filed grade the rule does not spell, and accepts all three that it does', async () => {
    // The three literals are the reference's display labels used as stored values.
    // The failure mode this test guards is quiet: a rule spelling a status no record
    // carries DENIES rather than errors, so a drift between DRILL_RECORDED_OUTCOMES
    // and the list in the rule presents as a save button that does nothing.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad5')),
        drill(SITE_A, 'u1', 'bad5', { outcome: 'pass_with_actions' }),
      ),
    )
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad6')), drill(SITE_A, 'u1', 'bad6', { outcome: 'Passed' })),
    )
    for (const [i, outcome] of ['Pass', 'Pass with actions', 'Fail'].entries()) {
      await assertSucceeds(
        setDoc(doc(db(asAdmin()), path(`ok3${i}`)), drill(SITE_A, 'u1', `ok3${i}`, { outcome })),
      )
    }
  })

  it('accepts a drill with no grade at all — a planned one has none, and neither do legacy records', async () => {
    // Read through `.get(..., '')` in the rule precisely so a record written before
    // the field existed stays writable. A missing key is an evaluation error in the
    // rules language, and an error denies.
    await assertSucceeds(
      setDoc(doc(db(asAdmin()), path('ok4')), drill(SITE_A, 'u1', 'ok4', { outcome: '' })),
    )
  })

  it('refuses a sub-type spelled as its label, and one outside the list', async () => {
    // The reference stores `flammable-liquid`, never 'Flammable Liquid / Fuel'.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad7')),
        drill(SITE_A, 'u1', 'bad7', { fireSource: 'Flammable Liquid / Fuel' }),
      ),
    )
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad8')),
        drill(SITE_A, 'u1', 'bad8', { medicalIncidentType: 'stroke' }),
      ),
    )
  })

  it('refuses a protocol score outside 0–100', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad9')), drill(SITE_A, 'u1', 'bad9', { score: 140 })),
    )
    await assertSucceeds(
      setDoc(doc(db(asAdmin()), path('ok5')), drill(SITE_A, 'u1', 'ok5', { score: null })),
    )
  })

  it('refuses a record with neither a planned nor a conducted date', async () => {
    // It would sit at 'unscheduled' for ever: never on a due list, never counted.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad4')),
        drill(SITE_A, 'u1', 'bad4', { plannedDate: null, conductedDate: null }),
      ),
    )
  })

  it('accepts a real activation nobody scheduled', async () => {
    // The mirror of the case above, and legitimate: a conducted date with no plan is
    // exactly what a real emergency looks like.
    await assertSucceeds(
      setDoc(
        doc(db(asAdmin()), path('ok1')),
        drill(SITE_A, 'u1', 'ok1', {
          plannedDate: null,
          conductedDate: '2026-08-16',
          eventType: 'Real Emergency',
        }),
      ),
    )
  })

  it('refuses a reference that disagrees with the document id', async () => {
    // Two identities for one record, and which one a printed report believes becomes
    // a coin toss.
    await assertFails(
      setDoc(doc(db(asAdmin()), path('ok2')), drill(SITE_A, 'u1', 'somethingElse')),
    )
  })

  it('refuses a negative measurement', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad5')),
        drill(SITE_A, 'u1', 'bad5', { evacuationSeconds: -1 }),
      ),
    )
  })

  it('accepts a null measurement — not measured is not zero', async () => {
    await assertSucceeds(
      setDoc(
        doc(db(asAdmin()), path('ok3')),
        drill(SITE_A, 'u1', 'ok3', { evacuationSeconds: null, headcountAccounted: null }),
      ),
    )
  })

  it('refuses a measurement that is not a number at all', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad6')),
        drill(SITE_A, 'u1', 'bad6', { responseSeconds: '45s' }),
      ),
    )
  })

  // ── KNOWN GAP, characterised rather than asserted ──────────────────────────
  //
  // The create rule's comment says "Nothing arrives already debriefed or closed,
  // because the history that would prove it was is empty" — but the only condition
  // written is `stageHistory.size() == 0`, which a record with `status: 'closed'`
  // satisfies. 53-audits.rules pins `status == 'planned'` explicitly; this fragment
  // does not, so the stated invariant is not the enforced one.
  //
  // Pinned here in the direction the rules ACTUALLY behave, so the suite stays
  // honest and green while the gap is visible in the test names. Invert this
  // assertion when rules/51-drills.rules gains the opening-stage check. Not fixed
  // here: the drills fragment is another module's, and the stage vocabulary has to
  // be reconciled with DRILL_STAGES rather than patched to make a test pass.
  it('KNOWN GAP: currently ACCEPTS a drill created already closed, with no history', async () => {
    await assertSucceeds(
      setDoc(
        doc(db(asAdmin()), path('gap1')),
        drill(SITE_A, 'u1', 'gap1', {
          status: 'closed',
          conductedDate: '2026-08-16',
          stageHistory: [],
        }),
      ),
    )
  })

  it('refuses a drill arriving with a pre-written history', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad8')),
        drill(SITE_A, 'u1', 'bad8', {
          stageHistory: [{ from: 'planned', to: 'conducted', at: NOW, by: 'u1', reason: null }],
        }),
      ),
    )
  })

  it('refuses a drill arriving already withdrawn', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad9')),
        drill(SITE_A, 'u1', 'bad9', { deletedAt: NOW }),
      ),
    )
  })
})

describe('an edit cannot rewrite where or when a drill happened', () => {
  it('a Site Admin may edit a drill at their own site', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d1')), {
        evacuationSeconds: 152,
        updatedBy: 'u1',
      }),
    )
  })

  it('and not one at another site', async () => {
    await seed('d2', drill(SITE_B, 'u9', 'd2'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d2')), {
        evacuationSeconds: 152,
        updatedBy: 'u1',
      }),
    )
  })

  it('siteId is frozen — a drill happened where it happened', async () => {
    // Unlike equipment, which is a physical object that gets carried elsewhere. This
    // is what makes a cross-scope capture impossible here rather than merely refused.
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('d1')), { siteId: SITE_B.siteId, updatedBy: 'u1' }),
    )
  })

  it('a Region Admin cannot pull another region’s drill into their own', async () => {
    await seed('d2', drill(SITE_B, 'u9', 'd2'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('d2')), {
        region: SITE_A.region,
        updatedBy: 'u1',
      }),
    )
  })

  it('the stage history cannot be shortened', async () => {
    // The entry a site would most want to remove is the one saying the debrief was
    // sent back for rework.
    await seed(
      'd1',
      drill(SITE_A, 'u9', 'd1', {
        status: 'debriefed',
        stageHistory: [
          { from: 'planned', to: 'conducted', at: NOW, by: 'u9', reason: null },
          { from: 'conducted', to: 'debriefed', at: NOW, by: 'u9', reason: null },
        ],
      }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('d1')), { stageHistory: [], updatedBy: 'u1' }),
    )
  })

  it('an edit cannot be attributed to somebody else', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('d1')), { observations: 'fine', updatedBy: 'u2' }),
    )
  })

  it('an edit cannot smuggle a withdrawal past the delete gate', async () => {
    // Without `deletedAtUnchanged`, a site admin could stamp `deletedAt` alongside
    // any other field change: `isSoftDeleteOnly` would be false, the edit branch
    // would apply, and the narrower delete authority would have been walked around.
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d1')), {
        deletedAt: NOW,
        observations: 'withdrawn',
        updatedBy: 'u1',
      }),
    )
  })
})

describe('withdrawal is held to delete authority, not edit authority', () => {
  it('a Site Admin may NOT soft-delete a drill at their own site', async () => {
    // The headline. A site admin who could withdraw a drill could make their site's
    // failed evacuation stop existing.
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('a Region Admin may', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('d1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('but not one outside their region', async () => {
    await seed('d2', drill(SITE_B, 'u9', 'd2'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('d2')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })
})

describe('nobody hard-deletes a drill record', () => {
  // A drill that failed and was then destroyed leaves a hole exactly where an
  // investigator would look. `purge` runs server-side under a retention policy.
  it('not an Admin', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(deleteDoc(doc(db(asAdmin()), path('d1'))))
  })

  it('not a Region Admin', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(deleteDoc(doc(db(asRegionAdmin(SITE_A.region)), path('d1'))))
  })

  it('not a Site Admin', async () => {
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await assertFails(deleteDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('d1'))))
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
    await seed('d1', drill(SITE_A, 'u9', 'd1'))
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), revisionPath('d1', 'r1')), revision)
    })
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), revisionPath('d1', 'r1'))))
  })

  it('a member out of scope may not', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), revisionPath('d1', 'r1')), revision)
    })
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_B.siteId)), revisionPath('d1', 'r1'))))
  })

  it('not even an Admin may author a revision', async () => {
    // History that can be authored is not history. The revision trail is the record
    // of what a drill said before somebody changed it.
    await assertFails(setDoc(doc(db(asAdmin()), revisionPath('d1', 'r2')), revision))
  })

  it('nor edit one', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), revisionPath('d1', 'r1')), revision)
    })
    await assertFails(updateDoc(doc(db(asAdmin()), revisionPath('d1', 'r1')), { by: 'u1' }))
  })
})
