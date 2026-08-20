import { generateDataKey, exportDataKey, importDataKey, generateKeyPair } from './envelope'
import { sealSymmetric, openSymmetric } from './envelope'
import { newKeyId, type OrgKeys } from './keyring'

// ─────────────────────────────────────────────────────────────────────────────
// Server-held org keys.
//
// ── What this changes, stated plainly ────────────────────────────────────────
//
// This is NOT zero-knowledge, and it replaces a design that was. Previously the org's
// key material existed only as copies wrapped to each member's public key, openable
// only by a passphrase that never left their browser — so the server could not read a
// sealed field even in principle.
//
// Here the server holds the keys, escrowed under a master secret it also holds, and
// hands them to any authenticated member on request. That is the reference
// implementation's model, and its own keyring.js is explicit about what it buys:
// protection against everything that reaches the STORE rather than the app — an
// exported backup, a misconfigured bucket, a support engineer with project Viewer, and
// the next security rule that turns out to be one `match` too wide.
//
// It does NOT protect against the platform operator, and nothing in this file should be
// described as if it does. The trade was made deliberately: a passphrase prompt on
// every session was blocking incident reporting, and an incident that goes unreported
// because the form asked for a second password is a worse safety outcome than a
// narrative an operator could technically read.
//
// ── The medical class still means something ──────────────────────────────────
//
// The general/medical split survives. The server decides, from the caller's ROLE, which
// classes to hand over — so a Site Admin still writes an injury record they cannot read
// back, exactly as before. What changed is who holds the root of that boundary: the
// application, rather than mathematics. It is now an access-control decision that the
// server enforces, not one it is incapable of subverting.
//
// ── The master secret ────────────────────────────────────────────────────────
//
// Read from the environment, never stored beside the ciphertext it protects. An escrow
// blob and its key in the same database is not an escrow, it is a longer way of writing
// plaintext.
// ─────────────────────────────────────────────────────────────────────────────

const ESCROW_LOCATION = (orgId: string) => ({
  orgId,
  collection: '__escrow',
  fieldPath: 'orgKeys',
})

/**
 * Derive the escrow key from the master secret.
 *
 * Bound to `orgId`, so one tenant's escrow blob cannot be opened against another's
 * record even by a caller holding the master secret — the same AAD-binding principle
 * the field envelopes use.
 */
async function escrowKey(masterSecret: string, orgId: string): Promise<CryptoKey> {
  if (!masterSecret || masterSecret.length < 32) {
    throw new Error(
      'The encryption master secret is missing or too short. It must be at least 32 ' +
        'characters and must come from the environment, never from the database.',
    )
  }

  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(masterSecret),
    'HKDF',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(`weehs:escrow:${orgId}`),
      info: new TextEncoder().encode('org-key-escrow:v1'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** The escrowed blob, as stored. Opaque without the master secret. */
export interface EscrowedOrgKeys {
  readonly keyId: string
  readonly medicalPublicJwk: JsonWebKey
  /** Sealed under the master secret: the general DEK and the medical private key. */
  readonly sealed: string
  readonly createdAt: string
}

interface EscrowPayload {
  readonly generalDek: string
  readonly medicalPrivateJwk: JsonWebKey
}

/** Generate a fresh set of org keys and escrow the secret half. */
export async function createEscrowedOrgKeys(
  masterSecret: string,
  orgId: string,
  now: number,
): Promise<EscrowedOrgKeys> {
  const [generalDek, medical] = await Promise.all([generateDataKey(), generateKeyPair()])
  const keyId = newKeyId(now)

  const payload: EscrowPayload = {
    generalDek: await exportDataKey(generalDek),
    medicalPrivateJwk: medical.privateKey,
  }

  const sealed = await sealSymmetric(
    JSON.stringify(payload),
    await escrowKey(masterSecret, orgId),
    keyId,
    ESCROW_LOCATION(orgId),
  )

  return {
    keyId,
    medicalPublicJwk: medical.publicKey,
    sealed,
    createdAt: new Date(now).toISOString(),
  }
}

/**
 * Open the escrow.
 *
 * `includeMedical` is the access-control decision, applied at the point the material is
 * produced rather than after. A caller whose role excludes the medical class never
 * receives the private half at all — absence is the control, as it was when the key was
 * wrapped rather than escrowed.
 */
export async function openEscrowedOrgKeys(
  masterSecret: string,
  orgId: string,
  record: EscrowedOrgKeys,
  includeMedical: boolean,
): Promise<OrgKeys> {
  const plaintext = await openSymmetric(
    record.sealed,
    await escrowKey(masterSecret, orgId),
    ESCROW_LOCATION(orgId),
  )

  const payload = JSON.parse(plaintext) as EscrowPayload

  return {
    keyId: record.keyId,
    generalDek: await importDataKey(payload.generalDek),
    medicalPublicJwk: record.medicalPublicJwk,
    // Everyone gets the public half — it is what lets a Site Admin seal an injury
    // report they cannot read back.
    medicalPrivateJwk: includeMedical ? payload.medicalPrivateJwk : null,
  } as OrgKeys
}
