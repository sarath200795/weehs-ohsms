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
  asAdmin,
  asEmployee,
  asEntityAdmin,
  asRegionAdmin,
  asSiteAdmin,
  makeTestEnv,
} from './helpers'

// ─────────────────────────────────────────────────────────────────────────────
// rules/20-org.rules — the three key-material collections.
//
// These are the collections where a widened rule cannot be compensated for
// anywhere else, because they ARE the compensating layer. The whole reason the
// medical boundary survives a mistake in a Firestore rule is that permission
// decides whether you get the row and the KEY decides whether the clinical fields
// inside it mean anything. That only holds while key material is unreachable.
//
//   /keys        wraps addressed to a member. READ open inside the org, write never.
//                Open on purpose: a wrap is useless without the private key it was
//                made for, and tests/integration/key-grant.test.ts proves that claim
//                rather than asserting it.
//   /memberKeys  a member's public key and their SEALED PRIVATE KEY. Closed both
//                ways, for everyone.
//   /orgKeys     the org's public material and the recovery bundle. Closed both ways.
//
// Every refusal below is asserted for an ADMIN as well as a lesser role. A rule
// that only refuses an employee has not been shown to refuse the account an
// attacker would actually want.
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

/** Note the uid: every context below signs in as u1, so "own record" means u1. */
const db = (c: Record<string, unknown>) => env.authenticatedContext('u1', c).firestore()

const keyPath = (id: string, orgId = ORG) => `organizations/${orgId}/keys/${id}`
const memberKeyPath = (uid: string, orgId = ORG) => `organizations/${orgId}/memberKeys/${uid}`
const orgKeyPath = (id: string, orgId = ORG) => `organizations/${orgId}/orgKeys/${id}`

const wrap = (recipient: string, kind = 'general') => ({
  kind,
  keyId: 'k_1755000000000',
  recipient,
  wrapped: 'enc:v1:AAAAAAAA',
})

const memberKey = (uid: string) => ({
  uid,
  publicJwk: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' },
  sealedPrivateJwk: 'enc:v1:CCCC',
  kdf: { salt: 'DDDD', iterations: 310_000 },
})

const orgKeyDoc = () => ({
  keyId: 'k_1755000000000',
  medicalPublicJwk: { kty: 'EC', crv: 'P-256', x: 'EEEE', y: 'FFFF' },
  recoveryBundle: 'enc:v1:GGGG',
})

async function seed(path_: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path_), data)
  })
}

// ─────────────────────────────────────────────────────────────────────────────

describe('/keys — readable inside the org, writable by nobody', () => {
  it('a member reads a wrap addressed to them', async () => {
    await seed(keyPath('u1__general__k1'), wrap('u1'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), keyPath('u1__general__k1'))))
  })

  it('and may read a wrap addressed to somebody else — deliberately', async () => {
    // Not an oversight. The collection is read-open because a wrap is ciphertext
    // addressed to a private key that never leaves its owner's browser. Narrowing
    // this would add a query constraint and no security; the property it relies on
    // is proved in tests/integration/key-grant.test.ts.
    await seed(keyPath('u2__medical__k1'), wrap('u2', 'medical'))
    await assertSucceeds(getDoc(doc(db(asEmployee(SITE_A.siteId)), keyPath('u2__medical__k1'))))
  })

  it('but NOT one belonging to another tenant', async () => {
    // The boundary that actually matters here. Cross-tenant read of wraps would hand
    // an attacker every ciphertext in another customer's org to grind offline.
    await seed(keyPath('u1__general__k1', OTHER_ORG), wrap('u1'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), keyPath('u1__general__k1', OTHER_ORG))))
  })

  it('and not at all without claims', async () => {
    await seed(keyPath('u1__general__k1'), wrap('u1'))
    const bare = env.authenticatedContext('u1', {}).firestore()
    await assertFails(getDoc(doc(bare, keyPath('u1__general__k1'))))
  })

  it('an Employee cannot wrap a medical key to themselves', async () => {
    await assertFails(
      setDoc(
        doc(db(asEmployee(SITE_A.siteId)), keyPath('u1__medical__k1')),
        wrap('u1', 'medical'),
      ),
    )
  })

  it('a Site Admin cannot either — that is the medical boundary', async () => {
    // A Site Admin files injury reports and cannot read them back. A writable /keys
    // would let them grant themselves the medical class and undo exactly that.
    await assertFails(
      setDoc(
        doc(db(asSiteAdmin(SITE_A.siteId)), keyPath('u1__medical__k1')),
        wrap('u1', 'medical'),
      ),
    )
  })

  it('not even an Admin may write a wrap', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), keyPath('u1__medical__k1')), wrap('u1', 'medical')))
  })

  it('nor overwrite an existing one with a wrap of their own', async () => {
    // The subtler attack: leave the document id alone and swap the ciphertext.
    await seed(keyPath('u2__medical__k1'), wrap('u2', 'medical'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), keyPath('u2__medical__k1')), { wrapped: 'enc:v1:EVIL' }),
    )
  })

  it('nor delete a wrap, which would lock its owner out silently', async () => {
    await seed(keyPath('u2__general__k1'), wrap('u2'))
    await assertFails(deleteDoc(doc(db(asAdmin()), keyPath('u2__general__k1'))))
  })
})

describe('/memberKeys — server-only in BOTH directions', () => {
  it('a member cannot read even their OWN entry', async () => {
    // Their sealed private key is useless without their passphrase, but reads are
    // server-side so there is no client path that returns one at all. Publishing
    // goes through /api/keys/publish, which is what makes refusing a SECOND publish
    // possible — an overwritten public key orphans every wrap already made to the
    // old one, silently, because the new key is perfectly valid and opens nothing.
    await seed(memberKeyPath('u1'), memberKey('u1'))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), memberKeyPath('u1'))))
  })

  it('nor another member’s', async () => {
    // A collection-wide read would hand an attacker every sealed private key in the
    // org to grind offline at leisure.
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), memberKeyPath('u2'))))
  })

  it('a Site Admin cannot read one', async () => {
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), memberKeyPath('u2'))))
  })

  it('a Region Admin cannot read one', async () => {
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(getDoc(doc(db(asRegionAdmin(SITE_A.region)), memberKeyPath('u2'))))
  })

  it('an Entity Admin cannot read one', async () => {
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(getDoc(doc(db(asEntityAdmin(SITE_A.entity)), memberKeyPath('u2'))))
  })

  it('an ADMIN cannot read one — this is server-only by design, not by scope', async () => {
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(getDoc(doc(db(asAdmin()), memberKeyPath('u2'))))
  })

  it('a member cannot publish their own key from a client', async () => {
    await assertFails(
      setDoc(doc(db(asEmployee(SITE_A.siteId)), memberKeyPath('u1')), memberKey('u1')),
    )
  })

  it('and cannot REPUBLISH over an existing one', async () => {
    // The refusal the endpoint exists for: a second publish orphans every wrap made
    // to the first key, and the member loses access to everything granted so far
    // with no error anywhere to say why.
    await seed(memberKeyPath('u1'), memberKey('u1'))
    await assertFails(
      updateDoc(doc(db(asEmployee(SITE_A.siteId)), memberKeyPath('u1')), {
        publicJwk: { kty: 'EC', crv: 'P-256', x: 'ZZZZ', y: 'YYYY' },
      }),
    )
  })

  it('an ADMIN cannot write one either', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), memberKeyPath('u2')), memberKey('u2')))
  })

  it('nor replace a member’s public key with one they hold the private half of', async () => {
    // The escalation this closes: swap a colleague's public key, wait for the next
    // grant, and read everything wrapped to them from then on.
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(
      updateDoc(doc(db(asAdmin()), memberKeyPath('u2')), {
        publicJwk: { kty: 'EC', crv: 'P-256', x: 'MINE', y: 'MINE' },
      }),
    )
  })

  it('nor delete one', async () => {
    await seed(memberKeyPath('u2'), memberKey('u2'))
    await assertFails(deleteDoc(doc(db(asAdmin()), memberKeyPath('u2'))))
  })

  it('and none of it is reachable across tenants', async () => {
    await seed(memberKeyPath('u1', OTHER_ORG), memberKey('u1'))
    await assertFails(getDoc(doc(db(asAdmin(ORG)), memberKeyPath('u1', OTHER_ORG))))
  })
})

describe('/orgKeys — the recovery bundle is handed out by an endpoint, not a rule', () => {
  it('an Employee cannot read it', async () => {
    await seed(orgKeyPath('current'), orgKeyDoc())
    await assertFails(getDoc(doc(db(asEmployee(SITE_A.siteId)), orgKeyPath('current'))))
  })

  it('a Site Admin cannot read it', async () => {
    await seed(orgKeyPath('current'), orgKeyDoc())
    await assertFails(getDoc(doc(db(asSiteAdmin(SITE_A.siteId)), orgKeyPath('current'))))
  })

  it('a Region Admin cannot read it', async () => {
    await seed(orgKeyPath('current'), orgKeyDoc())
    await assertFails(getDoc(doc(db(asRegionAdmin(SITE_A.region)), orgKeyPath('current'))))
  })

  it('an ADMIN cannot read it', async () => {
    // Sealed under the printed recovery code, so a read is not immediately fatal —
    // but it is the one artefact that unlocks everything, and it should come from an
    // endpoint that checks authority and leaves an audit entry, not from a rule.
    await seed(orgKeyPath('current'), orgKeyDoc())
    await assertFails(getDoc(doc(db(asAdmin()), orgKeyPath('current'))))
  })

  it('an ADMIN cannot write it', async () => {
    await assertFails(setDoc(doc(db(asAdmin()), orgKeyPath('current')), orgKeyDoc()))
  })

  it('nor swap the org’s medical public key for one of their own', async () => {
    // Every future injury report would be sealed to a key the attacker holds, while
    // the system continued to report itself as encrypted.
    await seed(orgKeyPath('current'), orgKeyDoc())
    await assertFails(
      updateDoc(doc(db(asAdmin()), orgKeyPath('current')), {
        medicalPublicJwk: { kty: 'EC', crv: 'P-256', x: 'MINE', y: 'MINE' },
      }),
    )
  })

  it('nor delete it, which would make every sealed record unrecoverable', async () => {
    await seed(orgKeyPath('current'), orgKeyDoc())
    await assertFails(deleteDoc(doc(db(asAdmin()), orgKeyPath('current'))))
  })

  it('and it is not reachable across tenants either', async () => {
    await seed(orgKeyPath('current', OTHER_ORG), orgKeyDoc())
    await assertFails(getDoc(doc(db(asAdmin(ORG)), orgKeyPath('current', OTHER_ORG))))
  })
})
