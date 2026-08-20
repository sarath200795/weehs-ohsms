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
// rules/52-committees.rules
//
// A committee record is the evidence that an organization consulted its workforce,
// and a meeting record is the evidence of one consultation. So the checks worth
// having here are the ones that stop that evidence being manufactured or removed:
//
//   • a quorum of zero, which makes every meeting read as valid
//   • a roster that shrinks, which makes past meetings unjudgeable
//   • a held meeting re-dated, which buys a fresh cadence interval without meeting
//   • minutes stored in the clear in a system that reports itself as encrypted
//   • a site admin withdrawing their own site's committee
//
// Quorum ITSELF is deliberately not checked in rules — it is computed, never
// stored, so there is no stored field to lie about. See the fragment header.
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

const path = (id: string, orgId = ORG) => `organizations/${orgId}/committees/${id}`
const meetingPath = (id: string, mid: string, orgId = ORG) => `${path(id, orgId)}/meetings/${mid}`

const NOW = '2026-08-17T09:00:00.000Z'
const SEALED = 'enc:v1:9tQ2AAAA'

type Site = { siteId: string; region: string; entity: string }

const member = (uid: string) => ({
  uid,
  name: 'A. Person',
  side: 'worker',
  appointedOn: '2026-01-01',
  steppedDownOn: null,
})

const committee = (site: Site, uid: string, over: Record<string, unknown> = {}) => ({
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
  name: 'Site Safety Committee',
  type: 'safety_committee',
  scope: 'Warehouse and yard operations',
  frequency: 'quarterly',
  constitutedOn: '2026-01-01',
  quorumMinAttendees: 6,
  quorumMinManagement: 2,
  quorumMinWorkers: 3,
  quorumRequiresChair: true,
  members: [member('u9'), member('u8')],
  status: 'active',
  stageEnteredAt: NOW,
  stageHistory: [],
  ...over,
})

const meeting = (
  site: Site,
  uid: string,
  committeeId: string,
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
  committeeId,
  kind: 'regular',
  // The meeting CATEGORY, stored as the display string the reference stores. The rules
  // fragment re-asserts these six strings as literals, so this fixture is also the
  // check that the two spellings still match: a stray capital in either place denies
  // the write silently rather than erroring.
  type: 'HSE Committee Meeting',
  status: 'scheduled',
  heldOn: '2026-08-14',
  attendance: [{ uid: 'u9', present: true }],
  // Sealed in the browser before it is sent — see committee-meeting-form.tsx.
  minutes: SEALED,
  decisions: SEALED,
  stageEnteredAt: NOW,
  stageHistory: [],
  ...over,
})

async function seed(path_: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path_), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('the committee register is scoped, and readable by the workforce', () => {
  it('an Employee reads their own site’s committee', async () => {
    // Deliberate: the register is how the workforce finds out who represents them
    // and whether the committee is actually meeting.
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('c1'))))
  })

  it('and not another site’s', async () => {
    await seed(path('c2'), committee(SITE_B, 'u9'))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), path('c2'))))
  })

  it('a Region Admin reads inside their region only', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await seed(path('c2'), committee(SITE_B, 'u9'))
    await assertSucceeds(getDoc(doc(db(asRegionAdmin(SITE_A.region)), path('c1'))))
    await assertFails(getDoc(doc(db(asRegionAdmin(SITE_A.region)), path('c2'))))
  })

  it('an Admin of one org cannot read another org’s committees', async () => {
    await seed(path('c1', OTHER_ORG), committee(SITE_A, 'u9'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), path('c1', OTHER_ORG))))
  })
})

describe('who may constitute a committee', () => {
  it('a Site Admin may, at their own site', async () => {
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new1')), committee(SITE_A, 'u1')),
    )
  })

  it('but not at another site', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('new2')), committee(SITE_B, 'u1')),
    )
  })

  it('an Employee may not — they read the register, they do not write it', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), path('new3')), committee(SITE_A, 'u1')),
    )
  })

  it('an Entity Admin reaches its own entity across regions, and stops at its edge', async () => {
    await assertSucceeds(
      setDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('e1')), committee(SITE_C, 'u1')),
    )
    await assertFails(
      setDoc(doc(db(asEntityAdmin(SITE_A.entity)), path('e2')), committee(SITE_B, 'u1')),
    )
  })

  it('refuses a create attributed to somebody else', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), path('bad0')), committee(SITE_A, 'u2')))
  })

  it('refuses a committee labelled for another tenant than its path', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad1')), committee(SITE_A, 'u1', { orgId: OTHER_ORG })),
    )
  })
})

describe('the quorum numbers must mean something', () => {
  it('refuses a quorum of zero attendees', async () => {
    // A meeting nobody attended would count, and every meeting would read as valid —
    // the exact direction this module must not fail in.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad2')),
        committee(SITE_A, 'u1', { quorumMinAttendees: 0 }),
      ),
    )
  })

  it('refuses a fractional quorum', async () => {
    // assessQuorum's comparison would silently never match, which reads as "always
    // quorate" rather than as an error anybody notices.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad3')),
        committee(SITE_A, 'u1', { quorumMinAttendees: 2.5 }),
      ),
    )
  })

  it('refuses a negative management floor', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad4')),
        committee(SITE_A, 'u1', { quorumMinManagement: -1 }),
      ),
    )
  })

  it('refuses a non-boolean chair requirement', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad5')),
        committee(SITE_A, 'u1', { quorumRequiresChair: 'yes' }),
      ),
    )
  })

  it('refuses a sixth committee type the statutory floors are not defined for', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad6')), committee(SITE_A, 'u1', { type: 'social_club' })),
    )
  })

  it('refuses an unknown meeting frequency', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad7')),
        committee(SITE_A, 'u1', { frequency: 'whenever' }),
      ),
    )
  })

  it('refuses a nameless committee', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad8')), committee(SITE_A, 'u1', { name: '' })),
    )
  })
})

describe('a committee cannot be created with a history it never had', () => {
  it('refuses one arriving already dissolved', async () => {
    // A committee that was never active cannot have come to an end. Creating one in
    // that state fabricates a history of consultation that never happened.
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad9')), committee(SITE_A, 'u1', { status: 'dissolved' })),
    )
  })

  it('refuses one arriving with a pre-written stage history', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), path('bad10')),
        committee(SITE_A, 'u1', {
          stageHistory: [{ from: 'draft', to: 'active', at: NOW, by: 'u1', reason: null }],
        }),
      ),
    )
  })

  it('refuses one arriving already withdrawn', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), path('bad11')), committee(SITE_A, 'u1', { deletedAt: NOW })),
    )
  })
})

describe('the roster is append-only', () => {
  it('refuses an update that drops a member', async () => {
    // Deleting a member does not merely lose a name: it makes every meeting that
    // person attended unjudgeable, which is a quiet way to make an inconvenient
    // meeting stop being inconvenient.
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('c1')), { members: [member('u9')], updatedBy: 'u1' }),
    )
  })

  it('allows an update that adds one', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), path('c1')), {
        members: [member('u9'), member('u8'), member('u7')],
        updatedBy: 'u1',
      }),
    )
  })

  it('refuses an update that discards the stage history', async () => {
    await seed(
      path('c1'),
      committee(SITE_A, 'u9', {
        stageHistory: [{ from: 'draft', to: 'active', at: NOW, by: 'u9', reason: null }],
      }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('c1')), { stageHistory: [], updatedBy: 'u1' }),
    )
  })
})

describe('a committee cannot be moved out of anyone’s oversight', () => {
  it('a Site Admin edits their own site’s committee', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('c1')), {
        scope: 'Warehouse, yard and workshop',
        updatedBy: 'u1',
      }),
    )
  })

  it('and not another site’s', async () => {
    await seed(path('c2'), committee(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('c2')), {
        scope: 'anything',
        updatedBy: 'u1',
      }),
    )
  })

  it('a Region Admin cannot pull another region’s committee into their own', async () => {
    await seed(path('c2'), committee(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('c2')), {
        region: SITE_A.region,
        updatedBy: 'u1',
      }),
    )
  })

  it('nor push one of their own out to another region', async () => {
    // The mirror failure: removing a committee from anyone else's oversight.
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('c1')), {
        region: SITE_B.region,
        updatedBy: 'u1',
      }),
    )
  })

  it('an Admin may re-scope one — the correct authority for re-parenting', async () => {
    // A committee is a standing body, so unlike a drill it CAN legitimately move
    // when two sites merge. That is why this fragment does not use immutablesUnchanged.
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), path('c1')), {
        siteId: SITE_B.siteId,
        region: SITE_B.region,
        entity: SITE_B.entity,
        updatedBy: 'u1',
      }),
    )
  })

  it('createdBy stays frozen through any move', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), path('c1')), { createdBy: 'u1', updatedBy: 'u1' }),
    )
  })
})

describe('withdrawal is held to delete authority', () => {
  it('a Site Admin may NOT withdraw their own site’s committee', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('c1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('nor stamp deletedAt alongside an ordinary edit', async () => {
    // Walking around the delete gate by making the write not-a-soft-delete.
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), path('c1')), {
        deletedAt: NOW,
        scope: 'gone',
        updatedBy: 'u1',
      }),
    )
  })

  it('a Region Admin may withdraw one in their region', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), path('c1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('nobody hard-deletes one, not even an Admin', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asAdmin()), path('c1'))))
  })
})

describe('meetings carry their own placement and are checked against it', () => {
  it('a Site Admin minutes a meeting at their own site', async () => {
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertSucceeds(
      setDoc(
        doc(db(asSiteAdmin(SITE_A.siteId)), meetingPath('c1', 'm1')),
        meeting(SITE_A, 'u1', 'c1'),
      ),
    )
  })

  it('and not one recorded at another site', async () => {
    await seed(path('c2'), committee(SITE_B, 'u9'))
    await assertFails(
      setDoc(
        doc(db(asSiteAdmin(SITE_A.siteId)), meetingPath('c2', 'm1')),
        meeting(SITE_B, 'u1', 'c2'),
      ),
    )
  })

  it('an Employee reads their own site’s meetings and not another site’s', async () => {
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1'))
    await seed(meetingPath('c2', 'm2'), meeting(SITE_B, 'u9', 'c2'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), meetingPath('c1', 'm1'))))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), meetingPath('c2', 'm2'))))
  })

  it('another org’s meetings are invisible', async () => {
    await seed(meetingPath('c1', 'm1', OTHER_ORG), meeting(SITE_A, 'u9', 'c1'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), meetingPath('c1', 'm1', OTHER_ORG))))
  })

  it('refuses a meeting filed under a committee it does not name', async () => {
    // Two identities for one meeting: the path says one committee, the record says
    // another, and quorum would be judged against the wrong roster.
    await seed(path('c1'), committee(SITE_A, 'u9'))
    await assertFails(
      setDoc(doc(db(asAdmin()), meetingPath('c1', 'm2')), meeting(SITE_A, 'u1', 'c9')),
    )
  })

  it('refuses an unknown meeting status', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), meetingPath('c1', 'm3')),
        meeting(SITE_A, 'u1', 'c1', { status: 'postponed' }),
      ),
    )
  })

  it('refuses an unknown meeting category, and a mis-spelled known one', async () => {
    // The category decides which statutory review a meeting discharges, so a record
    // carrying one nothing recognises is not mislabelled — it silently satisfies
    // nothing. The second case is the one that matters here: the stored value IS the
    // display string, so a lower-case word or a lost space is a different value.
    for (const type of ['Toolbox Talk', 'policy_review', 'Policy review', null]) {
      await assertFails(
        setDoc(
          doc(db(asAdmin()), meetingPath('c1', `m_type_${String(type)}`)),
          meeting(SITE_A, 'u1', 'c1', { type }),
        ),
      )
    }
  })

  it('accepts every category the domain declares', async () => {
    const types = [
      'HSE Committee Meeting',
      'Risk Assessment Review',
      'Policy Review',
      'Emergency Planning',
      'Management of Change',
      'Management Review',
    ]
    for (const type of types) {
      await assertSucceeds(
        setDoc(
          doc(db(asAdmin()), meetingPath('c1', `m_ok_${type.replace(/\s/g, '_')}`)),
          meeting(SITE_A, 'u1', 'c1', { type }),
        ),
      )
    }
  })

  it('refuses a meeting with no attendance list', async () => {
    // Quorum is counted over it; code that reads it has no sensible answer for absent.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), meetingPath('c1', 'm4')),
        meeting(SITE_A, 'u1', 'c1', { attendance: null }),
      ),
    )
  })
})

describe('minutes declared encrypted must actually arrive encrypted', () => {
  it('refuses plaintext minutes', async () => {
    // The worst available outcome is a field marked encrypted that is stored in the
    // clear: a promise of protection that was never kept, with nothing to reveal it.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), meetingPath('c1', 'm5')),
        meeting(SITE_A, 'u1', 'c1', {
          minutes: 'Ravi raised the guarding on line 3 and named his supervisor.',
        }),
      ),
    )
  })

  it('refuses plaintext decisions even when the minutes are sealed', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), meetingPath('c1', 'm6')),
        meeting(SITE_A, 'u1', 'c1', { decisions: 'Replace the guard by Friday' }),
      ),
    )
  })

  it('accepts blank — a scheduled meeting has no minutes yet', async () => {
    await assertSucceeds(
      setDoc(
        doc(db(asAdmin()), meetingPath('c1', 'm7')),
        meeting(SITE_A, 'u1', 'c1', { minutes: '', decisions: '' }),
      ),
    )
  })

  it('refuses an update that replaces sealed minutes with plaintext', async () => {
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), meetingPath('c1', 'm1')), {
        minutes: 'in the clear',
        updatedBy: 'u1',
      }),
    )
  })
})

describe('a meeting that has happened cannot be re-dated', () => {
  it('allows moving the date of a still-scheduled meeting', async () => {
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1', { status: 'scheduled' }))
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), meetingPath('c1', 'm1')), {
        heldOn: '2026-08-20',
        updatedBy: 'u1',
      }),
    )
  })

  it('refuses moving the date once it is held', async () => {
    // Re-dating a held meeting is how a committee buys itself a fresh cadence
    // interval without meeting.
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1', { status: 'held' }))
    await assertFails(
      updateDoc(doc(db(asAdmin()), meetingPath('c1', 'm1')), {
        heldOn: '2026-09-20',
        updatedBy: 'u1',
      }),
    )
  })

  it('a meeting is never moved between sites — it happened where it happened', async () => {
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), meetingPath('c1', 'm1')), {
        siteId: SITE_B.siteId,
        updatedBy: 'u1',
      }),
    )
  })

  it('a Site Admin may not withdraw a set of minutes', async () => {
    // The person under most pressure to make an inconvenient meeting disappear is
    // the person it was inconvenient for.
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), meetingPath('c1', 'm1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })

  it('and nobody hard-deletes one', async () => {
    await seed(meetingPath('c1', 'm1'), meeting(SITE_A, 'u9', 'c1'))
    await assertFails(deleteDoc(doc(db(asAdmin()), meetingPath('c1', 'm1'))))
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

  it('a member in scope may read a committee revision', async () => {
    await seed(`${path('c1')}/revisions/r1`, revision)
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), `${path('c1')}/revisions/r1`)))
  })

  it('a member out of scope may not', async () => {
    await seed(`${path('c1')}/revisions/r1`, revision)
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_B.siteId)), `${path('c1')}/revisions/r1`)))
  })

  it('not even an Admin may author one', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), `${path('c1')}/revisions/r2`), revision))
  })

  it('nor author a meeting revision', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), `${meetingPath('c1', 'm1')}/revisions/r1`), revision),
    )
  })
})
