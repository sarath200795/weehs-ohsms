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
// rules/50-cctv.rules
//
// Two collections with deliberately different postures, and the difference is the
// whole point of the fragment:
//
//   A CAMERA is infrastructure. Org-wide readable, site-admin writable.
//   A FOOTAGE REQUEST is a request to look at people. Scoped read, NO client write.
//
// So the tests worth having are the ones that prove the second half actually
// refuses. A client that could create its own approved footage request could
// authorise itself to watch recordings of staff, and the justification field is
// sealed client-side so no rule can inspect it — leaving refusal as the only
// available safeguard.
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

const cameraPath = (id: string, orgId = ORG) => `organizations/${orgId}/cctvCameras/${id}`
const checkPath = (cameraId: string, id: string, orgId = ORG) =>
  `${cameraPath(cameraId, orgId)}/healthChecks/${id}`
const requestPath = (id: string, orgId = ORG) => `organizations/${orgId}/cctvFootageRequests/${id}`

const NOW = '2026-08-17T09:00:00.000Z'

type Site = { siteId: string; region: string; entity: string }

const camera = (site: Site, uid: string, over: Record<string, unknown> = {}) => ({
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
  // The stored shape, as packages/domain/src/cctv.ts defines it. None of these
  // fields is read by a rule — the fragment only judges placement, authorship and
  // the immutables — but a fixture carrying a vocabulary the module does not have
  // is a fixture that reads as documentation and lies. It previously said
  // `status: 'active'` and `recording: true`, neither of which is a value this
  // module stores.
  name: 'CAM-001',
  siteName: 'Bengaluru Plant',
  cameraType: 'Fixed Dome',
  location: 'Dock doors 1–3 and the pedestrian walkway',
  dvrId: 'NVR-01',
  retentionDays: 30,
  checkIntervalDays: 30,
  // One of exactly three: online | offline | unknown.
  status: 'online',
  statusAt: NOW,
  recording: 'recording',
  defects: [],
  defectReportedOn: '',
  checks: [],
  ...over,
})

const footageRequest = (site: Site, uid: string, over: Record<string, unknown> = {}) => ({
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
  cameraId: 'cam1',
  // Sealed in the browser, which is exactly why no rule here can judge it.
  justification: 'enc:v1:AAAA',
  releaseTo: 'enc:v1:BBBB',
  status: 'requested',
  ...over,
})

async function seed(path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('the camera register is readable across the org, and only within it', () => {
  it('an Employee reads a camera at another site — the register is infrastructure', async () => {
    // Deliberately org-wide: a record referencing a camera has to be able to render
    // its label, and where the cameras are is not a secret from the workforce.
    await seed(cameraPath('cam1'), camera(SITE_B, 'u9'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), cameraPath('cam1'))))
  })

  it('but an Admin of one org cannot read another org’s cameras', async () => {
    // The camera layout of a site is a map of where it is and is not observed.
    // Org-wide read must never mean world-wide read.
    await seed(cameraPath('cam1', OTHER_ORG), camera(SITE_A, 'u9'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), cameraPath('cam1', OTHER_ORG))))
  })

  it('a caller carrying no claims reaches nothing', async () => {
    // A half-provisioned account must fail closed rather than inherit org-wide read.
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, cameraPath('cam1'))))
  })
})

describe('who may install a camera', () => {
  it('a Site Admin may create one at their own site', async () => {
    await assertSucceeds(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), cameraPath('new1')), camera(SITE_A, 'u1')),
    )
  })

  it('but not at another site', async () => {
    await assertFails(
      setDoc(doc(db(asSiteAdmin(SITE_A.siteId)), cameraPath('new2')), camera(SITE_B, 'u1')),
    )
  })

  it('an Employee may not create one anywhere', async () => {
    // `canWriteRecord` excludes employees entirely. A camera record decides what a
    // site claims to observe, which is not a workforce edit.
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), cameraPath('new3')), camera(SITE_A, 'u1')),
    )
  })

  it('a Region Admin creates in their own region and not another', async () => {
    await assertSucceeds(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), cameraPath('n1')), camera(SITE_A, 'u1')),
    )
    await assertFails(
      setDoc(doc(db(asRegionAdmin(SITE_A.region)), cameraPath('n2')), camera(SITE_B, 'u1')),
    )
  })

  it('an Entity Admin reaches its own entity across regions, and no further', async () => {
    // SITE_C is COCO in South: the two axes are independent, neither contains the other.
    await assertSucceeds(
      setDoc(doc(db(asEntityAdmin(SITE_A.entity)), cameraPath('e1')), camera(SITE_C, 'u1')),
    )
    await assertFails(
      setDoc(doc(db(asEntityAdmin(SITE_A.entity)), cameraPath('e2')), camera(SITE_B, 'u1')),
    )
  })

  it('refuses a camera labelled for a different tenant than its path', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), cameraPath('bad1')),
        camera(SITE_A, 'u1', { orgId: OTHER_ORG }),
      ),
    )
  })

  it('refuses a create that attributes authorship to someone else', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), cameraPath('bad2')), camera(SITE_A, 'u2')),
    )
  })

  it('refuses a create with no schemaVersion — the record could not be rendered later', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), cameraPath('bad3')), camera(SITE_A, 'u1', { schemaVersion: null })),
    )
  })
})

describe('editing a camera cannot move it out of reach', () => {
  it('a Site Admin edits a camera at their own site', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), cameraPath('cam1')), {
        location: 'Dock doors 1–4',
        updatedBy: 'u1',
      }),
    )
  })

  it('and not one at another site', async () => {
    await seed(cameraPath('cam2'), camera(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), cameraPath('cam2')), {
        location: 'anything',
        updatedBy: 'u1',
      }),
    )
  })

  it('a Region Admin cannot relabel another region’s camera into their own', async () => {
    // Checking only the INCOMING placement would let a North admin claim a South
    // camera by writing `region: "North"` — and with it the record of what that site
    // does and does not observe.
    await seed(cameraPath('cam2'), camera(SITE_B, 'u9'))
    await assertFails(
      updateDoc(doc(db(asRegionAdmin(SITE_A.region)), cameraPath('cam2')), {
        region: SITE_A.region,
        updatedBy: 'u1',
      }),
    )
  })

  it('siteId is frozen — a camera is not moved between sites by an edit', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), cameraPath('cam1')), {
        siteId: SITE_B.siteId,
        updatedBy: 'u1',
      }),
    )
  })

  it('createdBy cannot be rewritten', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), cameraPath('cam1')), { createdBy: 'u1', updatedBy: 'u1' }),
    )
  })

  // ── KNOWN GAP, characterised rather than asserted ──────────────────────────
  //
  // Every other fragment requires `isAuthoredByCaller(request.resource.data)` on
  // update, so a write cannot be attributed to somebody else. The cctvCameras
  // `allow update` in rules/50-cctv.rules requires only `immutablesUnchanged()` and
  // the two `canWriteRecord` calls — no `isAuthoredByCaller`, and no
  // `hasBaseFields`. So a site admin can edit a camera and stamp a colleague's uid
  // on the edit, which is the audit trail saying somebody else moved the camera or
  // recorded that it stopped writing to disk.
  //
  // The CREATE path does check it (see the create tests above), which is what makes
  // this an omission rather than a stance. Pinned in the direction the rules
  // ACTUALLY behave so the suite stays green and the gap stays visible; invert when
  // the fragment gains the check. Not fixed here — the cctv fragment is another
  // module's.
  it('KNOWN GAP: an edit can currently be attributed to somebody else', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertSucceeds(
      updateDoc(doc(db(asSiteAdmin(SITE_A.siteId)), cameraPath('cam1')), {
        recording: 'not_recording',
        updatedBy: 'u2',
      }),
    )
  })
})

describe('nobody hard-deletes a camera', () => {
  // A camera that was removed from the register leaves no evidence it ever existed,
  // and "was that area covered on the day" is precisely what an investigation asks.
  it('not an Admin', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asAdmin()), cameraPath('cam1'))))
  })

  it('not a Site Admin', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asSiteAdmin(SITE_A.siteId)), cameraPath('cam1'))))
  })
})

describe('health checks are append-only from a client', () => {
  const check = { checkedAt: NOW, checkedBy: 'u9', working: false, note: 'No signal' }

  it('a member may read them', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await seed(checkPath('cam1', 'h1'), check)
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), checkPath('cam1', 'h1'))))
  })

  it('not even an Admin may write one', async () => {
    // A failed check that can be authored — or edited away — is worth less than no
    // check at all, because it turns the absence of a problem into a claim nobody
    // can verify.
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await assertFails(setDoc(doc(db(asAdmin()), checkPath('cam1', 'h2')), check))
  })

  it('nor edit an existing one to say the camera was working', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await seed(checkPath('cam1', 'h1'), check)
    await assertFails(
      updateDoc(doc(db(asAdmin()), checkPath('cam1', 'h1')), { working: true }),
    )
  })

  it('nor delete one', async () => {
    await seed(cameraPath('cam1'), camera(SITE_A, 'u9'))
    await seed(checkPath('cam1', 'h1'), check)
    await assertFails(deleteDoc(doc(db(asAdmin()), checkPath('cam1', 'h1'))))
  })

  it('another org’s health checks are invisible', async () => {
    await seed(checkPath('cam1', 'h1', OTHER_ORG), check)
    await assertFails(getDoc(doc(db(asAdmin(ORG)), checkPath('cam1', 'h1', OTHER_ORG))))
  })
})

describe('footage requests are scoped, unlike the camera register', () => {
  it('a Site Admin reads a request at their own site', async () => {
    await seed(requestPath('fr1'), footageRequest(SITE_A, 'u9'))
    await assertSucceeds(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), requestPath('fr1'))))
  })

  it('and NOT one at another site', async () => {
    // The difference from /cctvCameras. A footage request names who asked to watch
    // recordings of whom, which is not information the whole organization needs.
    await seed(requestPath('fr2'), footageRequest(SITE_B, 'u9'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), requestPath('fr2'))))
  })

  it('a Region Admin reads inside their region only', async () => {
    await seed(requestPath('fr1'), footageRequest(SITE_A, 'u9'))
    await seed(requestPath('fr2'), footageRequest(SITE_B, 'u9'))
    await assertSucceeds(getDoc(doc(db(asRegionAdmin(SITE_A.region)), requestPath('fr1'))))
    await assertFails(getDoc(doc(db(asRegionAdmin(SITE_A.region)), requestPath('fr2'))))
  })

  it('an Admin of another org reads nothing', async () => {
    await seed(requestPath('fr1', OTHER_ORG), footageRequest(SITE_A, 'u9'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), requestPath('fr1', OTHER_ORG))))
  })
})

describe('a footage request has NO client write path', () => {
  // The headline of this fragment. Whether a release is justified depends on sealed
  // fields a rule cannot read, so the only safe posture is for the server to own the
  // write outright. A client that could create an already-approved request could
  // authorise itself to watch staff.
  it('a Site Admin cannot raise one', async () => {
    await assertFails(
      setDoc(
        doc(db(asSiteAdmin(SITE_A.siteId)), requestPath('new1')),
        footageRequest(SITE_A, 'u1'),
      ),
    )
  })

  it('an Employee cannot raise one', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), requestPath('new2')), footageRequest(SITE_A, 'u1')),
    )
  })

  it('not even an Admin can create one from a client', async () => {
    await assertFails(
      setDoc(doc(db(asAdmin()), requestPath('new3')), footageRequest(SITE_A, 'u1')),
    )
  })

  it('not even an Admin can create one already approved', async () => {
    await assertFails(
      setDoc(
        doc(db(asAdmin()), requestPath('new4')),
        footageRequest(SITE_A, 'u1', { status: 'approved', approvedBy: 'u1' }),
      ),
    )
  })

  it('nor approve an existing one', async () => {
    await seed(requestPath('fr1'), footageRequest(SITE_A, 'u9'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), requestPath('fr1')), { status: 'approved', updatedBy: 'u1' }),
    )
  })

  it('nor delete the record that a release was asked for', async () => {
    await seed(requestPath('fr1'), footageRequest(SITE_A, 'u9'))
    await assertFails(deleteDoc(doc(db(asAdmin()), requestPath('fr1'))))
  })
})
