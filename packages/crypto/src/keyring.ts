// ─────────────────────────────────────────────────────────────────────────────
// Key material: what an org holds, and how members come to hold their share.
//
// ── The shape ────────────────────────────────────────────────────────────────
//
// An organization has, per key generation:
//
//   generalDek        a symmetric AES key. Every approved member holds it.
//   medicalKeyPair    ECDH. The PUBLIC half is not a secret and is handed to anyone
//                     who may write clinical fields. The PRIVATE half is wrapped only
//                     to members whose role grants medical read.
//
// That asymmetry is the point: a Site Admin can be given everything needed to FILE an
// injury report — the medical public key — while holding nothing that could read one
// back. See envelope.ts.
//
// ── How a member receives their share ────────────────────────────────────────
//
// Each member has their own ECDH pair. Their private key never leaves their device
// unwrapped; it is sealed under a key derived from their passphrase. Granting access
// means an existing key-holder wraps the org's material to the new member's PUBLIC
// key. The server only ever stores wrapped blobs and public keys, so it cannot read
// a record even by inspecting its own database.
//
// Wrapping reuses sealHybrid rather than implementing new wrap logic, and each wrap's
// AAD names what it contains — so a general-key wrap cannot be replayed in place of a
// medical one, which would otherwise be a way to hand someone the wrong key and have
// it silently work.
//
// ── Recovery is the existential risk, not a convenience ──────────────────────
//
// If every wrap of the medical private key is lost, every clinical record ever
// written is permanently unreadable. There is no support path, no reset, and a
// database restore returns the same ciphertext. So a recovery code is generated at
// setup and its wrap is treated as mandatory infrastructure rather than an optional
// extra.
// ─────────────────────────────────────────────────────────────────────────────

import {
  exportDataKey,
  generateDataKey,
  generateKeyPair,
  importDataKey,
  openHybrid,
  sealHybrid,
  fromBase64Url as fromBase64UrlLocal,
  toBase64Url,
  type FieldLocation,
  type KeyClass,
} from './envelope'

/** Where wraps live. Not a real collection — an AAD namespace. */
const WRAP_COLLECTION = 'keyWraps'

/**
 * What a wrap contains, bound into its AAD.
 *
 * `general` wraps the symmetric data key; `medicalPrivate` wraps the ECDH private
 * key. Naming them distinctly means a wrap cannot be substituted for the other kind.
 */
export type WrapKind = 'general' | 'medicalPrivate'

const wrapLocation = (orgId: string, kind: WrapKind): FieldLocation => ({
  orgId,
  collection: WRAP_COLLECTION,
  fieldPath: `wrap:${kind}`,
})

// ── Org key material ─────────────────────────────────────────────────────────

export interface OrgKeys {
  readonly keyId: string
  readonly generalDek: CryptoKey
  readonly medicalPublicJwk: JsonWebKey
  readonly medicalPrivateJwk: JsonWebKey
}

/**
 * A key generation identifier.
 *
 * Recorded on every sealed value so rotation can be lazy: a document still bearing an
 * older id remains readable, and re-encryption can proceed at its own pace instead of
 * requiring a stop-the-world migration.
 */
export function newKeyId(now: number, random: () => number = Math.random): string {
  const stamp = new Date(now).toISOString().slice(0, 10).replace(/-/g, '')
  const suffix = Array.from({ length: 6 }, () => Math.floor(random() * 36).toString(36)).join('')
  return `k_${stamp}_${suffix}`
}

export async function createOrgKeys(now: number): Promise<OrgKeys> {
  const [generalDek, medical] = await Promise.all([generateDataKey(), generateKeyPair()])
  return {
    keyId: newKeyId(now),
    generalDek,
    medicalPublicJwk: medical.publicKey,
    medicalPrivateJwk: medical.privateKey,
  }
}

// ── Member key pairs ─────────────────────────────────────────────────────────

export interface MemberKeyPair {
  readonly publicJwk: JsonWebKey
  readonly privateJwk: JsonWebKey
}

export async function createMemberKeyPair(): Promise<MemberKeyPair> {
  const pair = await generateKeyPair()
  return { publicJwk: pair.publicKey, privateJwk: pair.privateKey }
}

// ── Wrapping ─────────────────────────────────────────────────────────────────

export interface WrappedKey {
  readonly kind: WrapKind
  readonly keyId: string
  readonly recipient: string
  readonly wrapped: string
}

/**
 * Wrap the org's material for one recipient.
 *
 * `classes` decides what they receive. A member granted only `general` gets the data
 * key and no medical wrap at all — not a medical wrap they are trusted not to open.
 * Absence is the control.
 */
export async function wrapForRecipient(
  orgId: string,
  keys: OrgKeys,
  recipient: string,
  recipientPublicJwk: JsonWebKey,
  classes: readonly KeyClass[],
): Promise<WrappedKey[]> {
  const out: WrappedKey[] = []

  if (classes.includes('general')) {
    out.push({
      kind: 'general',
      keyId: keys.keyId,
      recipient,
      wrapped: await sealHybrid(
        await exportDataKey(keys.generalDek),
        recipientPublicJwk,
        keys.keyId,
        wrapLocation(orgId, 'general'),
      ),
    })
  }

  if (classes.includes('medical')) {
    out.push({
      kind: 'medicalPrivate',
      keyId: keys.keyId,
      recipient,
      wrapped: await sealHybrid(
        JSON.stringify(keys.medicalPrivateJwk),
        recipientPublicJwk,
        keys.keyId,
        wrapLocation(orgId, 'medicalPrivate'),
      ),
    })
  }

  return out
}

export interface UnwrappedKeys {
  readonly generalDek: CryptoKey | null
  readonly medicalPrivateJwk: JsonWebKey | null
}

/**
 * Open the wraps addressed to a recipient.
 *
 * A wrap that fails to open is SKIPPED rather than fatal. That is deliberate: after a
 * rotation a member legitimately holds wraps from several generations, and one they
 * can no longer open must not prevent them using the ones they can. A caller that
 * receives nothing has genuinely no access, which is a different and detectable state.
 */
export async function unwrapForRecipient(
  orgId: string,
  wraps: readonly WrappedKey[],
  recipientPrivateJwk: JsonWebKey,
  keyId: string,
): Promise<UnwrappedKeys> {
  let generalDek: CryptoKey | null = null
  let medicalPrivateJwk: JsonWebKey | null = null

  for (const wrap of wraps) {
    if (wrap.keyId !== keyId) continue
    try {
      const plaintext = await openHybrid(
        wrap.wrapped,
        recipientPrivateJwk,
        wrapLocation(orgId, wrap.kind),
      )
      if (wrap.kind === 'general') generalDek = await importDataKey(plaintext)
      else medicalPrivateJwk = JSON.parse(plaintext) as JsonWebKey
    } catch {
      // Not ours, or from a generation we no longer hold. Either way, not an error.
    }
  }

  return { generalDek, medicalPrivateJwk }
}

// ── Recovery codes ───────────────────────────────────────────────────────────

/**
 * Alphabet for a code a human transcribes from paper.
 *
 * `0/O`, `1/I/L` and `5/S` are excluded. Someone reading a recovery code off a printed
 * sheet under pressure — which is exactly when it gets used — will confuse them, and a
 * mistyped recovery code is indistinguishable from a wrong one.
 */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRTUVWXYZ2346789'
const RECOVERY_GROUPS = 6
const RECOVERY_GROUP_LENGTH = 5

/**
 * A recovery code with roughly 145 bits of entropy.
 *
 * 30 characters from a 29-symbol alphabet. Grouped with hyphens because an unbroken
 * 30-character string is transcribed wrongly far more often, and this is read aloud
 * and typed by hand at the worst possible moment.
 */
export function generateRecoveryCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_GROUPS * RECOVERY_GROUP_LENGTH))
  const chars = Array.from(bytes, (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length] as string)

  const groups: string[] = []
  for (let i = 0; i < RECOVERY_GROUPS; i += 1) {
    groups.push(chars.slice(i * RECOVERY_GROUP_LENGTH, (i + 1) * RECOVERY_GROUP_LENGTH).join(''))
  }
  return groups.join('-')
}

/** Accept a code however it was typed: any case, any spacing, hyphens optional. */
export function normaliseRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export const RECOVERY_CODE_LENGTH = RECOVERY_GROUPS * RECOVERY_GROUP_LENGTH

export function isPlausibleRecoveryCode(code: string): boolean {
  const normalised = normaliseRecoveryCode(code)
  return (
    normalised.length === RECOVERY_CODE_LENGTH &&
    [...normalised].every((c) => RECOVERY_ALPHABET.includes(c))
  )
}

/**
 * A symmetric key derived from a recovery code.
 *
 * ── Why symmetric, and not a derived key PAIR ────────────────────────────────
 *
 * The tidier design would derive an ECDH pair straight from the code, so recovery
 * would just be another recipient with no stored bundle. WebCrypto cannot do it: an
 * ECDH private key must be imported as a JWK carrying the public point (x/y), and
 * obtaining that from a raw scalar needs elliptic-curve arithmetic the platform does
 * not expose. Implementing point multiplication by hand to work around it would mean
 * hand-rolling the one part of this file that must not be hand-rolled.
 *
 * So recovery derives a symmetric key and seals a BUNDLE containing the org's real key
 * material. Same outcome — the code alone restores access — at the cost of one stored
 * blob, which the server cannot read either.
 *
 * ── Why 600,000 PBKDF2 iterations ────────────────────────────────────────────
 *
 * The code is high-entropy, so brute force is not the threat. The cost is there so
 * that a leaked bundle plus a partially remembered code is not cheaply searchable.
 * 600k SHA-256 iterations is the current OWASP figure and takes roughly a second on a
 * phone — acceptable for something done once, in an emergency.
 *
 * The salt is the orgId. A fixed salt would let one precomputation serve every
 * customer; a random salt would have to be stored next to the bundle it protects,
 * which buys nothing.
 */
export async function deriveRecoveryKey(recoveryCode: string, orgId: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normaliseRecoveryCode(recoveryCode)) as unknown as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(`weehs:recovery:${orgId}`) as unknown as BufferSource,
      iterations: 600_000,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** The org's key material, sealed under a recovery code. */
export interface RecoveryBundle {
  readonly keyId: string
  readonly iv: string
  readonly ct: string
}

/**
 * Seal the org's keys so a recovery code alone can restore them.
 *
 * Written once, at setup, and stored. It is the last resort: if every member wrap of
 * the medical private key is lost, this bundle plus the printed code is the only path
 * back to years of clinical records.
 */
export async function sealRecoveryBundle(
  orgId: string,
  keys: OrgKeys,
  recoveryCode: string,
): Promise<RecoveryBundle> {
  const recoveryKey = await deriveRecoveryKey(recoveryCode, orgId)
  const iv = crypto.getRandomValues(new Uint8Array(12))

  const payload = JSON.stringify({
    generalDek: await exportDataKey(keys.generalDek),
    medicalPublicJwk: keys.medicalPublicJwk,
    medicalPrivateJwk: keys.medicalPrivateJwk,
  })

  const ct = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv as unknown as BufferSource,
      // Bound to the org and to being a recovery bundle, so one org's bundle cannot be
      // presented as another's, and a bundle cannot be replayed as a field value.
      additionalData: new TextEncoder().encode(
        `weehs:recovery-bundle:${orgId}:${keys.keyId}`,
      ) as unknown as BufferSource,
    },
    recoveryKey,
    new TextEncoder().encode(payload) as unknown as BufferSource,
  )

  return { keyId: keys.keyId, iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) }
}

export class RecoveryFailed extends Error {
  constructor() {
    super(
      'That recovery code did not open the bundle. Check the code — it is case-insensitive ' +
        'and the hyphens are optional, but every character matters.',
    )
    this.name = 'RecoveryFailed'
  }
}

/** Restore the org's keys from a recovery code. */
export async function openRecoveryBundle(
  orgId: string,
  bundle: RecoveryBundle,
  recoveryCode: string,
): Promise<OrgKeys> {
  const recoveryKey = await deriveRecoveryKey(recoveryCode, orgId)

  let payload: string
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromBase64UrlLocal(bundle.iv) as unknown as BufferSource,
        additionalData: new TextEncoder().encode(
          `weehs:recovery-bundle:${orgId}:${bundle.keyId}`,
        ) as unknown as BufferSource,
      },
      recoveryKey,
      fromBase64UrlLocal(bundle.ct) as unknown as BufferSource,
    )
    payload = new TextDecoder().decode(pt)
  } catch {
    throw new RecoveryFailed()
  }

  const parsed = JSON.parse(payload) as {
    generalDek: string
    medicalPublicJwk: JsonWebKey
    medicalPrivateJwk: JsonWebKey
  }

  return {
    keyId: bundle.keyId,
    generalDek: await importDataKey(parsed.generalDek),
    medicalPublicJwk: parsed.medicalPublicJwk,
    medicalPrivateJwk: parsed.medicalPrivateJwk,
  }
}
