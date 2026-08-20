// ─────────────────────────────────────────────────────────────────────────────
// Resetting a forgotten passphrase.
//
// Two claims are being tested, and the second is the one that matters:
//
//   1. A reset restores a member completely. Nothing is sealed to a personal key, so
//      clearing one destroys access and no data. Re-enrol, re-grant, read everything.
//
//   2. A reset that would empty a key class is REFUSED. Each class exists only as N
//      encrypted copies, one per holder. Remove the last copy and the key is gone from the
//      system — every record sealed under it becomes permanently unreadable, and a restore
//      returns the same ciphertext.
//
// The second is why the domain rule counts other ACTIVE holders rather than just other
// rows, and why these tests read the raw wrap documents rather than trusting a helper.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  custodyCoverage,
  refuseKeyReset,
  singlyHeldClasses,
  type KeyCustody,
} from '@weehs/domain'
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

const ORG = 'org_reset_test'
const PROJECT = 'demo-weehs-rules'
const NARRATIVE = [{ path: 'narrative', keyClass: 'general' }] as const
const CTX = { orgId: ORG, collection: 'incidents' }

let app: App
let db: Firestore
let org: OrgKeys

beforeAll(async () => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `reset-test-${Date.now()}`)
  db = getFirestore(app)
  org = await createOrgKeys(1_755_000_000_000)
})

afterAll(async () => {
  await deleteApp(app)
})

/** Each test gets its own org path so one test's wraps cannot alter another's custody. */
let ns: string
beforeEach(() => {
  ns = `${ORG}_${Math.floor(Math.random() * 1e9)}`
})

const keysPath = () => `organizations/${ns}/keys`
const memberKeysPath = (uid: string) => `organizations/${ns}/memberKeys/${uid}`

async function enrol(uid: string): Promise<MemberKeyPair> {
  const pair = await createMemberKeyPair()
  await db.doc(memberKeysPath(uid)).set({ uid, publicJwk: pair.publicJwk })
  return pair
}

async function grant(uid: string, publicJwk: JsonWebKey, classes: readonly ('general' | 'medical')[]) {
  const wraps = await wrapForRecipient(ORG, org, uid, publicJwk, classes)
  await Promise.all(
    wraps.map((w) =>
      db.doc(`${keysPath()}/${uid}__${w.kind}__${org.keyId}`).set({
        kind: w.kind,
        keyId: w.keyId,
        recipient: uid,
        wrapped: w.wrapped,
      }),
    ),
  )
}

/** The custody picture, read the way the server reads it: from the wraps themselves. */
async function custody(active: Record<string, boolean> = {}): Promise<KeyCustody[]> {
  const snap = await db.collection(keysPath()).get()
  const held = new Map<string, Set<'general' | 'medical'>>()

  for (const doc of snap.docs) {
    const w = doc.data() as { recipient?: string; kind?: string; keyId?: string; wrapped?: string | null }
    // A revoked wrap keeps its row and holds no ciphertext, so it is not custody.
    if (!w.recipient || w.keyId !== org.keyId || !w.wrapped) continue
    const klass = w.kind === 'medicalPrivate' ? 'medical' : 'general'
    held.set(w.recipient, (held.get(w.recipient) ?? new Set()).add(klass))
  }

  return [...held].map(([uid, classes]) => ({
    uid,
    classes: [...classes],
    active: active[uid] ?? true,
  }))
}

/** What the server does on reset: revoke the ciphertext, keep the row, drop the keypair. */
async function performReset(uid: string) {
  const snap = await db.collection(keysPath()).where('recipient', '==', uid).get()
  const batch = db.batch()
  for (const doc of snap.docs) {
    batch.update(doc.ref, { wrapped: null, revokedAt: '2026-08-18T00:00:00.000Z' })
  }
  batch.delete(db.doc(memberKeysPath(uid)))
  await batch.commit()
}

describe('a reset destroys access and no data', () => {
  it('leaves the record readable to everyone else', async () => {
    const keeper = await enrol('u_keeper')
    await grant('u_keeper', keeper.publicJwk, ['general'])
    const loser = await enrol('u_loser')
    await grant('u_loser', loser.publicJwk, ['general'])

    const sealed = await sealDoc(
      { narrative: 'Guard removed from the press without isolation.' },
      NARRATIVE,
      {
        keyId: org.keyId,
        generalDek: org.generalDek,
        medicalPublicJwk: org.medicalPublicJwk,
        // Sealing medical fields needs only the PUBLIC half. Stated as null rather than
        // omitted so the sealer holding no private key is asserted, not merely implied.
        medicalPrivateJwk: null,
      },
      CTX,
    )

    await performReset('u_loser')

    const keeperKeys = await unwrapForRecipient(
      ORG,
      await wrapsFor('u_keeper'),
      keeper.privateJwk,
      org.keyId,
    )
    const opened = await openDoc(
      sealed,
      NARRATIVE,
      { keyId: org.keyId, ...keeperKeys, medicalPublicJwk: org.medicalPublicJwk },
      CTX,
    )

    expect(opened.doc['narrative']).toBe('Guard removed from the press without isolation.')
    expect(opened.withheld).toEqual([])
  })

  it('leaves the reset member holding nothing', async () => {
    const loser = await enrol('u_loser')
    await grant('u_loser', loser.publicJwk, ['general', 'medical'])
    const keeper = await enrol('u_keeper')
    await grant('u_keeper', keeper.publicJwk, ['general', 'medical'])

    await performReset('u_loser')

    const result = await unwrapForRecipient(
      ORG,
      await wrapsFor('u_loser'),
      loser.privateJwk,
      org.keyId,
    )

    expect(result.generalDek).toBeNull()
    expect(result.medicalPrivateJwk).toBeNull()
  })

  it('frees the member to enrol again with a brand new keypair', async () => {
    const keeper = await enrol('u_keeper')
    await grant('u_keeper', keeper.publicJwk, ['general'])
    const first = await enrol('u_again')
    await grant('u_again', first.publicJwk, ['general'])

    await performReset('u_again')
    // publishMyKeyMaterial refuses a second publish while a doc exists, so the reset MUST
    // remove it or re-enrolment is impossible and the member is permanently stuck.
    expect((await db.doc(memberKeysPath('u_again')).get()).exists).toBe(false)

    const second = await enrol('u_again')
    await grant('u_again', second.publicJwk, ['general'])

    const restored = await unwrapForRecipient(
      ORG,
      await wrapsFor('u_again'),
      second.privateJwk,
      org.keyId,
    )
    expect(restored.generalDek).not.toBeNull()

    // And the old keypair is worthless, which is the point of re-issuing.
    const stale = await unwrapForRecipient(ORG, await wrapsFor('u_again'), first.privateJwk, org.keyId)
    expect(stale.generalDek).toBeNull()
  })

  it('keeps the revoked wrap row as an audit fact, with the key material gone', async () => {
    const keeper = await enrol('u_keeper')
    await grant('u_keeper', keeper.publicJwk, ['general'])
    const loser = await enrol('u_loser')
    await grant('u_loser', loser.publicJwk, ['general'])

    await performReset('u_loser')

    const rows = await db.collection(keysPath()).where('recipient', '==', 'u_loser').get()

    // The row survives — deleting it would erase the record that access ever existed,
    // which is what the audit trail is for. The ciphertext does not survive, which is the
    // part that had to actually go.
    expect(rows.empty).toBe(false)
    for (const doc of rows.docs) {
      const data = doc.data() as { wrapped: string | null; revokedAt?: string }
      expect(data.wrapped).toBeNull()
      expect(data.revokedAt).toBeTruthy()
    }
  })
})

describe('the refusal that prevents permanent loss', () => {
  it('refuses to reset the only holder of the general key', async () => {
    const solo = await enrol('u_solo')
    await grant('u_solo', solo.publicJwk, ['general'])

    expect(refuseKeyReset('u_solo', await custody())).toBe('would_orphan_general')
  })

  it('refuses to reset the only holder of the medical key', async () => {
    const officer = await enrol('u_officer')
    await grant('u_officer', officer.publicJwk, ['general', 'medical'])
    const site = await enrol('u_site')
    await grant('u_site', site.publicJwk, ['general'])

    expect(refuseKeyReset('u_officer', await custody())).toBe('would_orphan_medical')
  })

  it('allows it once a second person holds the same class', async () => {
    const officer = await enrol('u_officer')
    await grant('u_officer', officer.publicJwk, ['general', 'medical'])
    const second = await enrol('u_second')
    await grant('u_second', second.publicJwk, ['general', 'medical'])

    expect(refuseKeyReset('u_officer', await custody())).toBeNull()
  })

  it('does not count a SUSPENDED colleague as the surviving copy', async () => {
    const active = await enrol('u_active')
    await grant('u_active', active.publicJwk, ['general'])
    const suspended = await enrol('u_suspended')
    await grant('u_suspended', suspended.publicJwk, ['general'])

    // Their wrap still decrypts, but they cannot sign in to do it. Counting them would let
    // an org reset its last usable holder believing a copy remained.
    const held = await custody({ u_suspended: false })
    expect(refuseKeyReset('u_active', held)).toBe('would_orphan_general')
  })

  it('refuses again after a reset has already emptied the other copy', async () => {
    const a = await enrol('u_a')
    await grant('u_a', a.publicJwk, ['general'])
    const b = await enrol('u_b')
    await grant('u_b', b.publicJwk, ['general'])

    await performReset('u_b')

    // u_b's row still exists but carries no ciphertext. If custody counted rows rather
    // than usable wraps, this would wrongly report a survivor and allow the org to
    // destroy its last key.
    expect(refuseKeyReset('u_a', await custody())).toBe('would_orphan_general')
  })
})

describe('custody reporting', () => {
  it('counts who can open each class', async () => {
    const a = await enrol('u_a')
    await grant('u_a', a.publicJwk, ['general', 'medical'])
    const b = await enrol('u_b')
    await grant('u_b', b.publicJwk, ['general'])

    expect(custodyCoverage(await custody())).toEqual({ general: 2, medical: 1 })
  })

  it('flags a class only one person can open, while it is still fixable', async () => {
    const a = await enrol('u_a')
    await grant('u_a', a.publicJwk, ['general', 'medical'])
    const b = await enrol('u_b')
    await grant('u_b', b.publicJwk, ['general'])

    expect(singlyHeldClasses(await custody())).toEqual(['medical'])
  })
})

async function wrapsFor(uid: string) {
  const snap = await db.collection(keysPath()).where('recipient', '==', uid).get()
  return snap.docs
    .map((d) => d.data() as { kind: string; keyId: string; recipient: string; wrapped: string | null })
    .filter((w): w is { kind: 'general' | 'medicalPrivate'; keyId: string; recipient: string; wrapped: string } =>
      typeof w.wrapped === 'string',
    )
}
