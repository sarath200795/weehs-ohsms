// ─────────────────────────────────────────────────────────────────────────────
// Field-level envelope encryption.
//
// WebCrypto primitives only. Nothing here implements an algorithm — AES-GCM and
// ECDH come from the platform, and the work is in how they are composed, what is
// bound into the ciphertext, and what happens when something does not verify.
//
// ── The two key classes, and why they differ in kind ─────────────────────────
//
// `general` is SYMMETRIC. One org data key, held by everyone who is approved to read
// the collection anyway. It buys nothing against a member and is not meant to: it is
// what stands between this data and everything that reaches the STORE rather than
// the app — an exported backup, a misconfigured bucket, a support engineer with
// project Viewer, and the next security rule that turns out to be one `match` too
// wide.
//
// `medical` is HYBRID, and this is the interesting one. A Site Admin must be able to
// FILE an injury report and must not be able to read it back. A symmetric key cannot
// express that: anything that can encrypt can decrypt. So the content key is
// generated fresh per value, the value is sealed under it, and the content key is
// then wrapped to the READERS' public key. Writers need only the public half, which
// is not a secret. Readers hold the private half.
//
// That is what makes "write but not read" a cryptographic property rather than a
// policy someone could widen by editing a rule.
//
// ── What is bound into every ciphertext ──────────────────────────────────────
//
// The AAD is `orgId|collection|fieldPath|keyClass`. AES-GCM authenticates it without
// storing it, so a sealed value cannot be moved to another field, another
// collection, another tenant, or reinterpreted under the other key class — any of
// those makes the tag fail and decryption throw. Binding the FIELD PATH rather than
// a concrete array index is deliberate: `capa[].owner`, not `capa[3].owner`, so
// reordering or deleting an array entry leaves the rest readable. Binding the index
// would turn a drag-to-reorder into silent data loss.
// ─────────────────────────────────────────────────────────────────────────────

export const ENVELOPE_VERSION = 1

export const KEY_CLASSES = ['general', 'medical'] as const
export type KeyClass = (typeof KEY_CLASSES)[number]

/** Hybrid is required wherever writers must not be able to read. */
export const isHybridClass = (keyClass: KeyClass): boolean => keyClass === 'medical'

const AES = 'AES-GCM'
const AES_BITS = 256
/** 12 bytes is the GCM-recommended nonce length; longer is rehashed internally. */
const IV_BYTES = 12
const ECDH = 'ECDH'
const CURVE = 'P-256'

export class DecryptionFailed extends Error {
  constructor(reason: string) {
    super(`Could not decrypt: ${reason}`)
    this.name = 'DecryptionFailed'
  }
}

export class MalformedEnvelope extends Error {
  constructor(reason: string) {
    super(`Malformed envelope: ${reason}`)
    this.name = 'MalformedEnvelope'
  }
}

// ── Envelope wire format ─────────────────────────────────────────────────────

/**
 * A sealed value.
 *
 * Self-describing and versioned, so a later format can be introduced without a
 * stop-the-world migration: a reader sees `v` and knows how to interpret the rest.
 * `wk` is present only for the hybrid class.
 */
export interface Envelope {
  readonly v: number
  readonly alg: 'AES-GCM-256'
  readonly kc: KeyClass
  /** Which key generation sealed this, so rotation can be lazy. */
  readonly kid: string
  readonly iv: string
  readonly ct: string
  /** Wrapped content key, hybrid only. */
  readonly wk?: string
  /** Ephemeral public key used to wrap, hybrid only. */
  readonly epk?: JsonWebKey
}

const PREFIX = 'enc:v1:'

/** Is this value a sealed envelope rather than plaintext? */
export function isSealed(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

function encode(envelope: Envelope): string {
  return PREFIX + toBase64Url(new TextEncoder().encode(JSON.stringify(envelope)))
}

function decode(value: string): Envelope {
  if (!isSealed(value)) throw new MalformedEnvelope('missing envelope prefix')
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(value.slice(PREFIX.length))))
  } catch {
    throw new MalformedEnvelope('payload is not valid base64url JSON')
  }

  const e = parsed as Partial<Envelope>
  if (
    typeof e.v !== 'number' ||
    e.alg !== 'AES-GCM-256' ||
    (e.kc !== 'general' && e.kc !== 'medical') ||
    typeof e.kid !== 'string' ||
    typeof e.iv !== 'string' ||
    typeof e.ct !== 'string'
  ) {
    throw new MalformedEnvelope('missing or invalid header fields')
  }
  if (e.v > ENVELOPE_VERSION) {
    // Refuse rather than guess. A newer envelope may bind different AAD, and
    // decrypting it under the old interpretation could silently return the wrong
    // plaintext for the wrong field.
    throw new MalformedEnvelope(
      `envelope version ${e.v} is newer than this build understands (${ENVELOPE_VERSION})`,
    )
  }
  return e as Envelope
}

// ── Additional authenticated data ────────────────────────────────────────────

export interface FieldLocation {
  readonly orgId: string
  readonly collection: string
  /**
   * Path as WRITTEN in the schema, never a concrete index — `capa[].owner`, so an
   * array can be reordered without stranding its contents.
   */
  readonly fieldPath: string
}

export function buildAad(location: FieldLocation, keyClass: KeyClass): Uint8Array {
  const parts = [location.orgId, location.collection, location.fieldPath, keyClass]
  // Unit separator rather than a printable delimiter: it cannot occur in an orgId,
  // collection name or field path, so two different locations can never produce the
  // same AAD by concatenation.
  return new TextEncoder().encode(parts.join(''))
}

// ── Symmetric class ──────────────────────────────────────────────────────────

export async function generateDataKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: AES, length: AES_BITS }, true, ['encrypt', 'decrypt'])
}

export async function exportDataKey(key: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', key)))
}

export async function importDataKey(raw: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    fromBase64Url(raw) as unknown as ArrayBuffer,
    { name: AES, length: AES_BITS },
    true,
    ['encrypt', 'decrypt'],
  )
}

/** Seal a value under the org's symmetric data key. */
export async function sealSymmetric(
  plaintext: string,
  key: CryptoKey,
  keyId: string,
  location: FieldLocation,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const aad = buildAad(location, 'general')

  const ct = await crypto.subtle.encrypt(
    { name: AES, iv: iv as unknown as BufferSource, additionalData: aad as unknown as BufferSource },
    key,
    new TextEncoder().encode(plaintext) as unknown as BufferSource,
  )

  return encode({
    v: ENVELOPE_VERSION,
    alg: 'AES-GCM-256',
    kc: 'general',
    kid: keyId,
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(ct)),
  })
}

export async function openSymmetric(
  sealed: string,
  key: CryptoKey,
  location: FieldLocation,
): Promise<string> {
  const envelope = decode(sealed)
  if (envelope.kc !== 'general') {
    throw new DecryptionFailed(`this value is sealed under the ${envelope.kc} key, not general`)
  }

  const aad = buildAad(location, 'general')
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: AES,
        iv: fromBase64Url(envelope.iv) as unknown as BufferSource,
        additionalData: aad as unknown as BufferSource,
      },
      key,
      fromBase64Url(envelope.ct) as unknown as BufferSource,
    )
    return new TextDecoder().decode(pt)
  } catch {
    // GCM does not distinguish a wrong key from tampered ciphertext from wrong AAD,
    // and neither should the message: telling an attacker which of the three failed
    // is an oracle.
    throw new DecryptionFailed(
      'wrong key, altered ciphertext, or the value was moved from the field it was sealed for',
    )
  }
}

// ── Hybrid class ─────────────────────────────────────────────────────────────

export interface KeyPairJwk {
  readonly publicKey: JsonWebKey
  readonly privateKey: JsonWebKey
}

export async function generateKeyPair(): Promise<KeyPairJwk> {
  const pair = await crypto.subtle.generateKey({ name: ECDH, namedCurve: CURVE }, true, [
    'deriveKey',
  ])
  return {
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
  }
}

const importPublic = (jwk: JsonWebKey) =>
  crypto.subtle.importKey('jwk', jwk, { name: ECDH, namedCurve: CURVE }, true, [])

const importPrivate = (jwk: JsonWebKey) =>
  crypto.subtle.importKey('jwk', jwk, { name: ECDH, namedCurve: CURVE }, true, ['deriveKey'])

/** Derive the AES key that wraps a content key, from one side of an ECDH pair. */
async function deriveWrappingKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: ECDH, public: publicKey },
    privateKey,
    { name: AES, length: AES_BITS },
    false,
    ['encrypt', 'decrypt'],
  )
}

/**
 * Seal a value so that only holders of the private key can read it.
 *
 * The writer needs nothing secret — just the recipients' public key. An ephemeral
 * key pair is generated per value and its public half travels in the envelope, which
 * is standard ECIES: the ephemeral private key is discarded immediately, so even the
 * writer cannot reverse what they just sealed.
 */
export async function sealHybrid(
  plaintext: string,
  recipientPublicJwk: JsonWebKey,
  keyId: string,
  location: FieldLocation,
): Promise<string> {
  const contentKey = await generateDataKey()
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const aad = buildAad(location, 'medical')

  const ct = await crypto.subtle.encrypt(
    { name: AES, iv: iv as unknown as BufferSource, additionalData: aad as unknown as BufferSource },
    contentKey,
    new TextEncoder().encode(plaintext) as unknown as BufferSource,
  )

  const ephemeral = await crypto.subtle.generateKey({ name: ECDH, namedCurve: CURVE }, true, [
    'deriveKey',
  ])
  const wrappingKey = await deriveWrappingKey(
    ephemeral.privateKey,
    await importPublic(recipientPublicJwk),
  )

  const wrapIv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const rawContentKey = new Uint8Array(await crypto.subtle.exportKey('raw', contentKey))
  const wrapped = await crypto.subtle.encrypt(
    { name: AES, iv: wrapIv as unknown as BufferSource },
    wrappingKey,
    rawContentKey as unknown as BufferSource,
  )

  return encode({
    v: ENVELOPE_VERSION,
    alg: 'AES-GCM-256',
    kc: 'medical',
    kid: keyId,
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(ct)),
    // The wrap IV is prepended to the wrapped key rather than given its own field:
    // one fewer thing a malformed envelope can be missing.
    wk: toBase64Url(concat(wrapIv, new Uint8Array(wrapped))),
    epk: await crypto.subtle.exportKey('jwk', ephemeral.publicKey),
  })
}

export async function openHybrid(
  sealed: string,
  recipientPrivateJwk: JsonWebKey,
  location: FieldLocation,
): Promise<string> {
  const envelope = decode(sealed)
  if (envelope.kc !== 'medical') {
    throw new DecryptionFailed(`this value is sealed under the ${envelope.kc} key, not medical`)
  }
  if (!envelope.wk || !envelope.epk) {
    throw new MalformedEnvelope('hybrid envelope is missing its wrapped key')
  }

  const aad = buildAad(location, 'medical')

  try {
    const wrappingKey = await deriveWrappingKey(
      await importPrivate(recipientPrivateJwk),
      await importPublic(envelope.epk),
    )

    const wk = fromBase64Url(envelope.wk)
    const wrapIv = wk.slice(0, IV_BYTES)
    const wrappedKey = wk.slice(IV_BYTES)

    const rawContentKey = await crypto.subtle.decrypt(
      { name: AES, iv: wrapIv as unknown as BufferSource },
      wrappingKey,
      wrappedKey as unknown as BufferSource,
    )
    const contentKey = await crypto.subtle.importKey(
      'raw',
      rawContentKey,
      { name: AES, length: AES_BITS },
      false,
      ['decrypt'],
    )

    const pt = await crypto.subtle.decrypt(
      {
        name: AES,
        iv: fromBase64Url(envelope.iv) as unknown as BufferSource,
        additionalData: aad as unknown as BufferSource,
      },
      contentKey,
      fromBase64Url(envelope.ct) as unknown as BufferSource,
    )
    return new TextDecoder().decode(pt)
  } catch (error) {
    if (error instanceof MalformedEnvelope) throw error
    throw new DecryptionFailed(
      'wrong private key, altered ciphertext, or the value was moved from the field it was sealed for',
    )
  }
}

// ── Encoding helpers ─────────────────────────────────────────────────────────

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}
