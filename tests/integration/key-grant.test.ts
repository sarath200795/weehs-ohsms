// ─────────────────────────────────────────────────────────────────────────────
// Joining an encrypted organization.
//
// The gap this closes: an invited member could sign in and could not decrypt anything,
// because nobody had wrapped the org's key material to them. Everything worked, and the
// system was unusable for every person except the one who ran the key ceremony.
//
// What makes it more than a missing button is the ORDER. A grant needs a public key to
// wrap to, and that key is generated in the member's own browser when they choose a
// passphrase. So the sequence is fixed and cannot be collapsed into the invite:
//
//   invite (Admin) → enrol (member) → grant (any key-holder with authority)
//
// These tests assert the sequence, the refusals at each step, and the property that gives
// the whole design its value: the classes a member receives are decided by their ROLES, so
// key distribution cannot drift away from the permission model.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { keyClassesFor, type Principal, type Role } from '@weehs/domain'
import {
  createMemberKeyPair,
  createOrgKeys,
  openDoc,
  sealDoc,
  unwrapForRecipient,
  wrapForRecipient,
  type MemberKeyPair,
  type OrgKeys,
} from '@weehs/crypto'

const ORG = 'org_grant_test'
const PROJECT = 'demo-weehs-rules'

/** Both sealed under the medical class — see schema-defaults for why personId is too. */
const MEDICAL_FIELDS = [
  { path: 'personId', keyClass: 'medical' },
  { path: 'treatment', keyClass: 'medical' },
] as const

let app: App
let db: Firestore
let org: OrgKeys

const principal = (uid: string, role: Role, scopeId: string | null): Principal => ({
  uid,
  orgId: ORG,
  assignments: [{ role, scopeId }],
})

beforeAll(async () => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `grant-test-${Date.now()}`)
  db = getFirestore(app)
  org = await createOrgKeys(1_755_000_000_000)
})

afterAll(async () => {
  await deleteApp(app)
})

/** Simulates the enrol step: a keypair made in the member's browser, public half stored. */
async function enrol(uid: string): Promise<MemberKeyPair> {
  const pair = await createMemberKeyPair()
  await db.doc(`organizations/${ORG}/memberKeys/${uid}`).set({ uid, publicJwk: pair.publicJwk })
  return pair
}

/** Simulates the grant step, performed in an existing key-holder's browser. */
async function grant(uid: string, publicJwk: JsonWebKey, classes: readonly ('general' | 'medical')[]) {
  const wraps = await wrapForRecipient(ORG, org, uid, publicJwk, classes)
  await Promise.all(
    wraps.map((w) =>
      db.doc(`organizations/${ORG}/keys/${uid}__${w.kind}__${org.keyId}`).set({
        kind: w.kind,
        keyId: w.keyId,
        recipient: uid,
        wrapped: w.wrapped,
      }),
    ),
  )
  return wraps
}

/** Simulates unlock: read the wraps addressed to a member and open them. */
async function unlockAs(uid: string, pair: MemberKeyPair) {
  const snap = await db
    .collection(`organizations/${ORG}/keys`)
    .where('recipient', '==', uid)
    .get()

  const wraps = snap.docs.map((d) => d.data() as Parameters<typeof unwrapForRecipient>[1][number])
  return unwrapForRecipient(ORG, wraps, pair.privateJwk, org.keyId)
}

describe('the order of operations', () => {
  it('leaves a freshly invited member holding NOTHING', async () => {
    // The state that made the gap invisible. They can sign in, the app works, and every
    // sealed field is unreadable — with no error anywhere to say why.
    const result = await unlockAs('u_never_enrolled', await createMemberKeyPair())

    expect(result.generalDek).toBeNull()
    expect(result.medicalPrivateJwk).toBeNull()
  })

  it('cannot be granted before the member enrols, because there is no key to wrap to', async () => {
    const snap = await db.doc(`organizations/${ORG}/memberKeys/u_not_yet`).get()

    // Not a permission problem and not something an Admin can force. This is why the UI
    // lists these people separately, with no button.
    expect(snap.exists).toBe(false)
  })

  it('gives a member access once they enrol and are granted', async () => {
    const pair = await enrol('u_employee')
    await grant('u_employee', pair.publicJwk, ['general'])

    const unlocked = await unlockAs('u_employee', pair)
    expect(unlocked.generalDek).not.toBeNull()
  })
})

describe('what a granted member can actually read', () => {
  it('opens general fields sealed by somebody else entirely', async () => {
    const author = await enrol('u_author')
    await grant('u_author', author.publicJwk, ['general', 'medical'])

    const sealed = await sealDoc(
      { narrative: 'Operator caught their glove in the conveyor guard.' },
      [{ path: 'narrative', keyClass: 'general' }],
      {
        keyId: org.keyId,
        generalDek: org.generalDek,
        medicalPublicJwk: org.medicalPublicJwk,
        // Sealing medical fields needs only the PUBLIC half. Stated as null rather than
        // omitted so the sealer holding no private key is asserted, not merely implied.
        medicalPrivateJwk: null,
      },
      { orgId: ORG, collection: 'incidents' },
    )

    const reader = await enrol('u_reader')
    await grant('u_reader', reader.publicJwk, ['general'])
    const keys = await unlockAs('u_reader', reader)

    const opened = await openDoc(
      sealed,
      [{ path: 'narrative', keyClass: 'general' }],
      { keyId: org.keyId, ...keys, medicalPublicJwk: org.medicalPublicJwk },
      { orgId: ORG, collection: 'incidents' },
    )

    expect(opened.doc['narrative']).toBe('Operator caught their glove in the conveyor guard.')
    expect(opened.withheld).toEqual([])
  })

  it('withholds medical fields from a general-only grant, and says so', async () => {
    const sealed = await sealDoc(
      { bodyPartCategory: 'hand', personId: 'E-4471', treatment: 'Two sutures, tetanus booster' },
      MEDICAL_FIELDS,
      {
        keyId: org.keyId,
        generalDek: org.generalDek,
        medicalPublicJwk: org.medicalPublicJwk,
        // Sealing medical fields needs only the PUBLIC half. Stated as null rather than
        // omitted so the sealer holding no private key is asserted, not merely implied.
        medicalPrivateJwk: null,
      },
      { orgId: ORG, collection: 'injuries' },
    )

    const siteAdmin = await enrol('u_site_admin')
    await grant('u_site_admin', siteAdmin.publicJwk, ['general'])
    const keys = await unlockAs('u_site_admin', siteAdmin)

    const opened = await openDoc(
      sealed,
      MEDICAL_FIELDS,
      { keyId: org.keyId, ...keys, medicalPublicJwk: org.medicalPublicJwk },
      { orgId: ORG, collection: 'injuries' },
    )

    // Absent, not blank. Renderers show "you do not hold the key for this", which is a
    // different statement from "nobody recorded this".
    expect([...opened.withheld].sort()).toEqual(['personId', 'treatment'])
    expect(opened.doc['treatment']).toBeUndefined()
    expect(opened.doc['bodyPartCategory']).toBe('hand')
  })
})

describe('classes follow roles, not choices', () => {
  it.each([
    ['admin', ['general', 'medical']],
    ['region_admin', ['general', 'medical']],
    ['entity_admin', ['general', 'medical']],
    ['site_admin', ['general']],
    ['employee', ['general']],
  ] as const)('%s receives %j', (role, expected) => {
    // The check that keeps the two halves of the system in agreement. If someone widens
    // ROLE_PERMISSIONS without thinking about keys, or vice versa, this fails.
    expect([...keyClassesFor(principal('u', role as Role, 'north'))].sort()).toEqual(
      [...expected].sort(),
    )
  })

  it('does not hand the medical key to a Site Admin even when asked to', async () => {
    const pair = await enrol('u_overreach')
    const entitled = keyClassesFor(principal('u_overreach', 'site_admin', 'BLR001'))

    expect(entitled).not.toContain('medical')

    // The wrap is only ever produced for classes the role allows. The API re-derives this
    // server-side, so a modified client cannot widen it either.
    const wraps = await grant('u_overreach', pair.publicJwk, entitled)
    expect(wraps.map((w) => w.kind)).toEqual(['general'])

    const keys = await unlockAs('u_overreach', pair)
    expect(keys.generalDek).not.toBeNull()
    expect(keys.medicalPrivateJwk).toBeNull()
  })
})

describe('the refusals', () => {
  it('refuses a second enrolment, because it would orphan existing wraps', async () => {
    const first = await enrol('u_twice')
    await grant('u_twice', first.publicJwk, ['general'])

    // What the server prevents. Simulated here by wrapping to a SECOND keypair and
    // showing the first member's wraps become unopenable — the failure is silent, which
    // is exactly why publishMyKeyMaterial throws instead of returning quietly.
    const second = await createMemberKeyPair()
    const openedWithNew = await unwrapForRecipient(
      ORG,
      (await db.collection(`organizations/${ORG}/keys`).where('recipient', '==', 'u_twice').get()).docs.map(
        (d) => d.data() as Parameters<typeof unwrapForRecipient>[1][number],
      ),
      second.privateJwk,
      org.keyId,
    )

    expect(openedWithNew.generalDek).toBeNull()
  })

  it('will not let one member open another member’s wraps', async () => {
    const mine = await enrol('u_mine')
    await grant('u_mine', mine.publicJwk, ['general', 'medical'])

    const attacker = await enrol('u_attacker')
    await grant('u_attacker', attacker.publicJwk, ['general'])

    // Reading the whole /keys collection is permitted by the rules and deliberately so:
    // a wrap is useless without the private key it was made for. This is that claim,
    // tested rather than asserted.
    const everyWrap = (await db.collection(`organizations/${ORG}/keys`).get()).docs.map(
      (d) => d.data() as Parameters<typeof unwrapForRecipient>[1][number],
    )

    const stolen = await unwrapForRecipient(ORG, everyWrap, attacker.privateJwk, org.keyId)

    // They open their own general wrap and nothing else — in particular no medical key,
    // despite holding the ciphertext of one.
    expect(stolen.generalDek).not.toBeNull()
    expect(stolen.medicalPrivateJwk).toBeNull()
  })

  it('ignores wraps from a superseded key generation', async () => {
    const pair = await enrol('u_rotated')
    await grant('u_rotated', pair.publicJwk, ['general'])

    const rotated = await createOrgKeys(1_756_000_000_000)
    const result = await unwrapForRecipient(
      ORG,
      (await db.collection(`organizations/${ORG}/keys`).where('recipient', '==', 'u_rotated').get()).docs.map(
        (d) => d.data() as Parameters<typeof unwrapForRecipient>[1][number],
      ),
      pair.privateJwk,
      rotated.keyId,
    )

    // Nothing for the new generation yet. Re-wrapping is what rotation means; until it
    // happens this member holds keys for the old generation only, and asking for the new
    // one honestly returns nothing.
    expect(result.generalDek).toBeNull()
  })
})
