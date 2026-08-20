import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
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
// rules/45-risk.rules
//
// The register's read reach is the ordinary one — a Site Admin and an Employee can
// see the hazards at their own site, because they are the people who have to work
// to them. The WRITE reach is narrower than every other operational collection: a
// Site Admin may not author a risk assessment. That is decided in
// packages/domain/src/rbac.ts (SITE_ADMIN_WRITABLE excludes 'risk') and mirrored
// here, and the mirroring is what these tests exist to hold in place.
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
const riskPath = (orgId: string, id: string) => `organizations/${orgId}/riskAssessments/${id}`

const NOW = '2026-08-17T09:00:00.000Z'

/**
 * A valid assessment body. Tests override single fields to probe one rule at a
 * time — and every override that is meant to SUCCEED must keep `updatedBy` as the
 * caller's uid, because the rules refuse a write attributed to somebody else.
 */
function riskDoc(
  site: { siteId: string; region: string; entity: string },
  uid: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    orgId: ORG,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    ref: `HIRA-${site.siteId}-AAA`,
    schemaVersion: 1,
    createdAt: NOW,
    createdBy: uid,
    updatedAt: NOW,
    updatedBy: uid,
    deletedAt: null,
    activity: 'Racking replenishment',
    hazard: 'Pallet falling from upper beams',
    hazardCategory: 'Mechanical',
    whoIsAtRisk: ['Employees'],
    inherentLikelihood: 4,
    inherentSeverity: 5,
    existingControls: 'Exclusion zone, trained operators',
    additionalControls: '',
    residualLikelihood: 2,
    residualSeverity: 5,
    reviewDueDate: '2027-01-31',
    status: 'active',
    ...overrides,
  }
}

async function seed(id: string, data: Record<string, unknown>, orgId = ORG) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), riskPath(orgId, id)), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('a Site Admin may READ the risk register', () => {
  it('reads an assessment at its own site', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'r1'))))
  })

  it('but not one at another site', async () => {
    await seed('r2', riskDoc(SITE_B, 'u9'))
    await assertFails(getDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'r2'))))
  })
})

describe('a Site Admin may NOT WRITE the risk register', () => {
  // The headline of this module. A residual score decides which control regime a
  // site must operate, and the person under most pressure to make that number
  // smaller is the person running the site — so authorship sits above them.
  it('cannot create one, even at its own site', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'new1')), riskDoc(SITE_A, 'u1')),
    )
  })

  it('cannot edit one, even at its own site', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'r1')), {
        residualLikelihood: 1,
        updatedBy: 'u1',
      }),
    )
  })

  it('cannot even change something harmless like the review date', async () => {
    // Not a partial exception: the whole document is closed to them. A rule that
    // allowed "harmless" fields would need a field-level policy the rules language
    // cannot express reliably, and the first field misclassified as harmless would
    // be the one that mattered.
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'r1')), {
        reviewDueDate: '2030-01-01',
        updatedBy: 'u1',
      }),
    )
  })

  it('cannot soft-delete one either', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'r1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })
})

describe('an Employee may read and nothing else', () => {
  it('reads its own site’s assessments', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertSucceeds(getDoc(doc(db(asEmployee('site_a')), riskPath(ORG, 'r1'))))
  })

  it('cannot create', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee('site_a')), riskPath(ORG, 'new1')), riskDoc(SITE_A, 'u1')),
    )
  })

  it('cannot update', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asEmployee('site_a')), riskPath(ORG, 'r1')), {
        residualSeverity: 1,
        updatedBy: 'u1',
      }),
    )
  })

  it('cannot read another site’s assessments', async () => {
    await seed('r2', riskDoc(SITE_B, 'u9'))
    await assertFails(getDoc(doc(db(asEmployee('site_a')), riskPath(ORG, 'r2'))))
  })
})

describe('a Region Admin writes inside their own region only', () => {
  it('creates in its own region', async () => {
    await assertSucceeds(
      setDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'n1')), riskDoc(SITE_A, 'u1')),
    )
  })

  it('does not create in another region', async () => {
    await assertFails(
      setDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'n2')), riskDoc(SITE_B, 'u1')),
    )
  })

  it('updates in its own region', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'r1')), {
        residualLikelihood: 1,
        updatedBy: 'u1',
      }),
    )
  })

  it('does not update in another region', async () => {
    await seed('r2', riskDoc(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'r2')), {
        residualLikelihood: 1,
        updatedBy: 'u1',
      }),
    )
  })

  it('cannot pull an assessment in from another region', async () => {
    // Checking only the INCOMING region would let a North admin take over a South
    // assessment by relabelling it — along with the hazard it describes.
    await seed('r2', riskDoc(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'r2')), {
        region: 'North',
        updatedBy: 'u1',
      }),
    )
  })

  it('cannot push one of its own out to another region', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'r1')), {
        region: 'South',
        updatedBy: 'u1',
      }),
    )
  })

  it('may soft-delete — withdrawal is a status stamp on the update path', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'r1')), {
        deletedAt: NOW,
        updatedBy: 'u1',
      }),
    )
  })
})

describe('an Entity Admin crosses regions within their entity', () => {
  it('writes its own entity in another region', async () => {
    // SITE_C is COCO in South — the axes are independent, neither contains the other.
    await assertSucceeds(
      setDoc(doc(db(asEntityAdmin('COCO')), riskPath(ORG, 'n3')), riskDoc(SITE_C, 'u1')),
    )
  })

  it('does not write another entity', async () => {
    await assertFails(
      setDoc(doc(db(asEntityAdmin('COCO')), riskPath(ORG, 'n4')), riskDoc(SITE_B, 'u1')),
    )
  })
})

describe('nobody can hard-delete a risk assessment', () => {
  // A hazard that was assessed and then destroyed leaves a hole in the audit trail
  // exactly where an investigator would look. Withdrawal is a soft delete;
  // `purge` runs server-side under a retention policy no client can reach.
  it('not an Admin', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asAdmin()), riskPath(ORG, 'r1'))))
  })

  it('not a Region Admin', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asRegionAdmin('North')), riskPath(ORG, 'r1'))))
  })

  it('not an Entity Admin', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asEntityAdmin('COCO')), riskPath(ORG, 'r1'))))
  })

  it('not a Site Admin', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asSiteAdmin('site_a')), riskPath(ORG, 'r1'))))
  })

  it('not an Employee', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asEmployee('site_a')), riskPath(ORG, 'r1'))))
  })
})

describe('the matrix invariants are enforced by the datastore too', () => {
  // Repeated here from packages/domain/src/risk.ts because a residual score above
  // the inherent one could never be legitimate from any client by any path, which
  // is the standard for putting something in a security rule.
  it('refuses a residual score above the inherent one on create', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), riskPath(ORG, 'bad1')),
        riskDoc(SITE_A, 'u1', {
          inherentLikelihood: 1,
          inherentSeverity: 2,
          residualLikelihood: 5,
          residualSeverity: 5,
        }),
      ),
    )
  })

  it('refuses it on update as well', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9', { inherentLikelihood: 2, inherentSeverity: 2 }))
    await assertFails(
      updateDoc(doc(db(asAdmin()), riskPath(ORG, 'r1')), {
        residualLikelihood: 5,
        residualSeverity: 5,
        updatedBy: 'u1',
      }),
    )
  })

  it('ALLOWS residual equal to inherent — an ineffective control is honest', async () => {
    await assertSucceeds(
      setDoc(
        doc(db(asAdmin()), riskPath(ORG, 'eq1')),
        riskDoc(SITE_A, 'u1', {
          inherentLikelihood: 3,
          inherentSeverity: 3,
          residualLikelihood: 3,
          residualSeverity: 3,
        }),
      ),
    )
  })

  it('refuses a rating above 5', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), riskPath(ORG, 'bad2')),
        riskDoc(SITE_A, 'u1', { inherentSeverity: 6 }),
      ),
    )
  })

  it('refuses a rating of 0 — that is "not answered", not "no risk"', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), riskPath(ORG, 'bad3')),
        riskDoc(SITE_A, 'u1', { residualLikelihood: 0 }),
      ),
    )
  })

  it('refuses a rating that is not a number at all', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), riskPath(ORG, 'bad4')),
        riskDoc(SITE_A, 'u1', { residualSeverity: 'high' }),
      ),
    )
  })

  it('refuses a document with no reference', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), riskPath(ORG, 'bad5')), riskDoc(SITE_A, 'u1', { ref: null })),
    )
  })
})

describe('history cannot be rewritten', () => {
  it('siteId is frozen, so an assessment cannot be moved between sites', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), riskPath(ORG, 'r1')), {
        siteId: 'site_b',
        updatedBy: 'u1',
      }),
    )
  })

  it('createdBy and createdAt are frozen', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), riskPath(ORG, 'r1')), { createdBy: 'u1', updatedBy: 'u1' }),
    )
    await assertFails(
      updateDoc(doc(db(asAdmin()), riskPath(ORG, 'r1')), {
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedBy: 'u1',
      }),
    )
  })

  it('a write cannot be attributed to somebody else', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), riskPath(ORG, 'r1')), {
        residualLikelihood: 1,
        updatedBy: 'u2',
      }),
    )
  })

  it('a create cannot omit the base fields a record needs to render', async () => {
    // schemaVersion pins the schema a record was captured under. Without it the
    // record cannot be rendered as it was written.
    await assertFails(
      setDoc(
        doc(db(asAdmin()), riskPath(ORG, 'bad6')),
        riskDoc(SITE_A, 'u1', { schemaVersion: null }),
      ),
    )
  })
})

describe('tenant isolation', () => {
  it('an admin of one org cannot read another org’s register', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'), OTHER_ORG)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), riskPath(OTHER_ORG, 'r1'))))
  })

  it('nor write into it', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin(ORG)), riskPath(OTHER_ORG, 'n9')), riskDoc(SITE_A, 'u1')),
    )
  })

  it('a caller with no claims reaches nothing', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, riskPath(ORG, 'r1'))))
  })
})

describe('an Admin has full authority short of destruction', () => {
  it('creates anywhere', async () => {
    await assertSucceeds(
      setDoc(doc(db(asAdmin()), riskPath(ORG, 'a1')), riskDoc(SITE_B, 'u1')),
    )
  })

  it('and may re-parent between regions — the correct level of authority for it', async () => {
    await seed('r1', riskDoc(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asAdmin()), riskPath(ORG, 'r1')), { region: 'South', updatedBy: 'u1' }),
    )
  })
})
