import { beforeAll, describe, expect, it } from 'vitest'
import {
  MIN_PASSPHRASE_LENGTH,
  PassphraseIncorrect,
  assessPassphrase,
  derivePassphraseKey,
  openPrivateKey,
  sealPrivateKey,
} from './passphrase'
import { createMemberKeyPair, type MemberKeyPair } from './keyring'

const UID = 'u_ravi'
const OTHER_UID = 'u_priya'
const GOOD = 'correct horse battery staple'

let member: MemberKeyPair

beforeAll(async () => {
  member = await createMemberKeyPair()
})

describe('sealing a private key under a passphrase', () => {
  it('round trips with the right passphrase', async () => {
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    const opened = await openPrivateKey(sealed, GOOD, UID)
    expect(opened.d).toBe(member.privateJwk.d)
  })

  it('produces something safe to store server-side', async () => {
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    const serialised = JSON.stringify(sealed)

    // The private scalar and the passphrase must appear nowhere.
    expect(serialised).not.toContain(member.privateJwk.d as string)
    expect(serialised).not.toContain(GOOD)
    expect(serialised).not.toContain('horse')
  })

  it('records which derivation was used, so parameters can change later', async () => {
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    expect(sealed.kdf).toBe('pbkdf2-sha256-600k')
  })

  it('uses a fresh IV, so sealing twice differs', async () => {
    const a = await sealPrivateKey(member.privateJwk, GOOD, UID)
    const b = await sealPrivateKey(member.privateJwk, GOOD, UID)
    expect(a.ct).not.toBe(b.ct)
    expect(a.iv).not.toBe(b.iv)
  })
})

describe('the passphrase is the only thing that opens it', () => {
  it('refuses a wrong passphrase', async () => {
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    await expect(openPrivateKey(sealed, 'some other passphrase', UID)).rejects.toThrow(
      PassphraseIncorrect,
    )
  })

  it('says it cannot be reset, because a reset the server could do is a backdoor', async () => {
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    const message = await openPrivateKey(sealed, 'wrong', UID).catch((e: Error) => e.message)
    expect(message).toMatch(/cannot be reset/)
    // And it says what it is NOT, because users will try their sign-in password first.
    expect(message).toMatch(/sign-in password/)
  })

  it('is case and whitespace sensitive — no silent normalising of content', async () => {
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    await expect(openPrivateKey(sealed, GOOD.toUpperCase(), UID)).rejects.toThrow()
    await expect(openPrivateKey(sealed, ` ${GOOD}`, UID)).rejects.toThrow()
  })

  it('normalises unicode, so the same phrase typed on two keyboards still opens', async () => {
    // Composed vs decomposed forms look identical and would otherwise lock someone out
    // of their own keys depending on which device they set the passphrase on.
    const composed = 'café passphrase here' // é as one code point
    const decomposed = 'café passphrase here' // e + combining acute
    expect(composed).not.toBe(decomposed)
    expect(composed.normalize('NFKC')).toBe(decomposed.normalize('NFKC'))

    const sealed = await sealPrivateKey(member.privateJwk, composed, UID)
    const opened = await openPrivateKey(sealed, decomposed, UID)
    expect(opened.d).toBe(member.privateJwk.d)
  })
})

describe('a sealed key is bound to its owner', () => {
  it('cannot be planted on another member and opened with their passphrase', async () => {
    // Without AAD binding, an attacker who could write to the members collection could
    // move a sealed key onto their own record and unlock it with their own passphrase.
    const sealed = await sealPrivateKey(member.privateJwk, GOOD, UID)
    await expect(openPrivateKey(sealed, GOOD, OTHER_UID)).rejects.toThrow(PassphraseIncorrect)
  })

  it('derives a different key per member from the same passphrase', async () => {
    // The salt is the uid, so one precomputed table cannot serve every member.
    const a = await sealPrivateKey(member.privateJwk, GOOD, UID)
    const b = await sealPrivateKey(member.privateJwk, GOOD, OTHER_UID)
    await expect(openPrivateKey(a, GOOD, OTHER_UID)).rejects.toThrow()
    await expect(openPrivateKey(b, GOOD, UID)).rejects.toThrow()
  })

  it('produces a usable AES key from derivation', async () => {
    const key = await derivePassphraseKey(GOOD, UID)
    expect(key.algorithm.name).toBe('AES-GCM')
    expect(key.usages.sort()).toEqual(['decrypt', 'encrypt'])
  })
})

describe('passphrase quality is judged on length, not composition rules', () => {
  // Composition rules reliably produce `Password1!` and a sticky note. Length is what
  // resists an offline attack.

  it('accepts a long ordinary phrase', () => {
    const verdict = assessPassphrase(GOOD)
    expect(verdict.acceptable).toBe(true)
    expect(verdict.strength).toBe('strong')
  })

  it('rejects anything shorter than the minimum', () => {
    const verdict = assessPassphrase('short')
    expect(verdict.acceptable).toBe(false)
    expect(verdict.strength).toBe('unusable')
    expect(verdict.problems[0]).toContain(String(MIN_PASSPHRASE_LENGTH))
  })

  it('explains that a few ordinary words beat a short complicated one', () => {
    expect(assessPassphrase('Ab1!').problems[0]).toMatch(/ordinary words/)
  })

  it('rejects the obvious phrases even when long enough', () => {
    for (const bad of ['password123', 'safetyfirst', 'adminadmin']) {
      expect(assessPassphrase(bad).acceptable, bad).toBe(false)
    }
  })

  it('rejects a long string of too few distinct characters', () => {
    // Clears any length bar while carrying almost no entropy.
    const verdict = assessPassphrase('aaaaaaaaaaaaaaaa')
    expect(verdict.acceptable).toBe(false)
    expect(verdict.problems.join(' ')).toMatch(/different characters/)
  })

  it('rejects whitespace only', () => {
    expect(assessPassphrase('              ').acceptable).toBe(false)
  })

  it('does NOT demand an uppercase, digit or symbol', () => {
    // The point of the policy: this is all lowercase letters and spaces, and it is fine.
    const verdict = assessPassphrase('the quick brown fox jumps')
    expect(verdict.acceptable).toBe(true)
  })

  it('grades a merely adequate phrase as fair rather than strong', () => {
    const verdict = assessPassphrase('abcdefghijkl')
    expect(verdict.acceptable).toBe(true)
    expect(verdict.strength).toBe('fair')
  })
})
