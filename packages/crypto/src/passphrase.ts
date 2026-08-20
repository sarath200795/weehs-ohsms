// ─────────────────────────────────────────────────────────────────────────────
// The encryption passphrase: what unlocks a member's private key.
//
// ── Why this is separate from the login password ─────────────────────────────
//
// A member signs in with a password that Firebase necessarily receives. If the same
// secret sealed their private key, anyone able to observe authentication could derive
// the key-encryption key, and "the platform operator cannot read this data" would
// become "we cannot, but our identity provider theoretically could".
//
// So there is a second secret, used only here, which is never transmitted. The server
// stores the SEALED private key and has no way to open it. That is what makes the
// encryption zero-knowledge rather than merely strong.
//
// The cost is real and worth stating plainly: members have a second thing to remember
// and an unlock step each session. Recovery from a forgotten passphrase is either the
// org's printed recovery code or another key-holder re-wrapping to a fresh key pair —
// there is no reset, because a reset the server could perform is a backdoor.
// ─────────────────────────────────────────────────────────────────────────────

import { fromBase64Url, toBase64Url } from './envelope'

/**
 * ── Why 600,000 iterations ───────────────────────────────────────────────────
 *
 * Unlike the recovery code, a passphrase is human-chosen and therefore the weakest
 * link in the whole design. The iteration count is the only thing standing between a
 * leaked sealed key and an offline dictionary attack, so it is set at the current OWASP
 * figure for PBKDF2-SHA256 rather than something that feels fast.
 *
 * Roughly a second on a mid-range phone. That is paid once per session, at unlock.
 */
const ITERATIONS = 600_000

/**
 * The salt is the member's uid.
 *
 * Not secret, and does not need to be: its job is to stop one precomputed table
 * serving every member of every org. A shared constant salt would let an attacker who
 * obtained a database build one table and attack everyone at once.
 */
function saltFor(uid: string): Uint8Array {
  return new TextEncoder().encode(`weehs:passphrase:v1:${uid}`)
}

export async function derivePassphraseKey(passphrase: string, uid: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase.normalize('NFKC')) as unknown as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltFor(uid) as unknown as BufferSource,
      iterations: ITERATIONS,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** A member's private key, sealed under their passphrase. Safe to store server-side. */
export interface SealedPrivateKey {
  readonly iv: string
  readonly ct: string
  /** Which derivation produced it, so the parameters can change without guessing. */
  readonly kdf: 'pbkdf2-sha256-600k'
}

export class PassphraseIncorrect extends Error {
  constructor() {
    super(
      'That passphrase did not unlock your keys. It is not the same as your sign-in password, ' +
        'and it cannot be reset — if it is lost, an Admin must re-issue your access.',
    )
    this.name = 'PassphraseIncorrect'
  }
}

const AAD = (uid: string) =>
  new TextEncoder().encode(`weehs:member-private-key:${uid}`) as unknown as BufferSource

/**
 * Seal a member's private key under their passphrase.
 *
 * The AAD binds the sealed key to the member it belongs to, so one member's sealed key
 * cannot be planted on another's record and unlocked with that member's passphrase.
 */
export async function sealPrivateKey(
  privateJwk: JsonWebKey,
  passphrase: string,
  uid: string,
): Promise<SealedPrivateKey> {
  const key = await derivePassphraseKey(passphrase, uid)
  const iv = crypto.getRandomValues(new Uint8Array(12))

  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource, additionalData: AAD(uid) },
    key,
    new TextEncoder().encode(JSON.stringify(privateJwk)) as unknown as BufferSource,
  )

  return {
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(ct)),
    kdf: 'pbkdf2-sha256-600k',
  }
}

export async function openPrivateKey(
  sealed: SealedPrivateKey,
  passphrase: string,
  uid: string,
): Promise<JsonWebKey> {
  const key = await derivePassphraseKey(passphrase, uid)

  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromBase64Url(sealed.iv) as unknown as BufferSource,
        additionalData: AAD(uid),
      },
      key,
      fromBase64Url(sealed.ct) as unknown as BufferSource,
    )
    return JSON.parse(new TextDecoder().decode(pt)) as JsonWebKey
  } catch {
    throw new PassphraseIncorrect()
  }
}

// ── Passphrase quality ───────────────────────────────────────────────────────

export const MIN_PASSPHRASE_LENGTH = 12

/**
 * A short list of passphrases that must not be used.
 *
 * Deliberately short. A full breach corpus belongs behind an API, and shipping a large
 * list here would bloat the client bundle for modest benefit. These are the ones people
 * reach for when told "make up a passphrase" while already irritated at being asked.
 */
const REFUSED = new Set([
  'password',
  'passphrase',
  'password123',
  'letmein',
  'changeme',
  'qwertyuiop',
  '123456789012',
  'iloveyou',
  'welcome1234',
  'adminadmin',
  'safetyfirst',
])

export interface PassphraseVerdict {
  readonly acceptable: boolean
  readonly problems: readonly string[]
  /** Rough guidance for a strength meter. Not a security guarantee. */
  readonly strength: 'unusable' | 'weak' | 'fair' | 'strong'
}

/**
 * Assess a passphrase.
 *
 * ── Why length and not character classes ─────────────────────────────────────
 *
 * Composition rules — an uppercase, a digit, a symbol — reliably produce `Password1!`
 * and a sticky note. Length is what actually resists an offline attack, so the rule is
 * a real minimum plus a check that the phrase is not one of the obvious ones and not a
 * single repeated character.
 *
 * The one composition-ish check kept is variety of distinct characters, because
 * `aaaaaaaaaaaa` clears any length bar while carrying almost no entropy.
 */
export function assessPassphrase(passphrase: string): PassphraseVerdict {
  const value = passphrase.normalize('NFKC')
  const problems: string[] = []

  if (value.length < MIN_PASSPHRASE_LENGTH) {
    problems.push(
      `Use at least ${MIN_PASSPHRASE_LENGTH} characters. Length is what protects this, so a ` +
        `few ordinary words together works better than a short complicated one.`,
    )
  }

  if (REFUSED.has(value.toLowerCase())) {
    problems.push('That is one of the first phrases anyone would try. Choose something else.')
  }

  const distinct = new Set(value).size
  if (value.length > 0 && distinct < 5) {
    problems.push('Too few different characters — this is easier to guess than its length suggests.')
  }

  if (/^\s+$/.test(value)) problems.push('A passphrase cannot be only whitespace.')

  const strength: PassphraseVerdict['strength'] =
    problems.length > 0
      ? value.length < MIN_PASSPHRASE_LENGTH
        ? 'unusable'
        : 'weak'
      : value.length >= 20 && distinct >= 10
        ? 'strong'
        : 'fair'

  return { acceptable: problems.length === 0, problems, strength }
}
