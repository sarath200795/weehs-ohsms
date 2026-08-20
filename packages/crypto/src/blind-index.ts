// ─────────────────────────────────────────────────────────────────────────────
// Blind indexes: querying a field you cannot read.
//
// ── The problem, found by a test rather than by review ───────────────────────
//
// An employee id looks like a harmless join key, and there is a real reason to keep it
// queryable: the retention sweep finds records by it, and a record nothing can find is a
// record nothing can delete when the law says it must be.
//
// But leaving it in plaintext beside `bodyPartCategory` and `lostDays` — both of which
// must stay plaintext for LTIFR — yields "employee E-4471 had a hand injury and lost
// three days" in the clear. Each field is individually defensible; together they
// re-identify. That is the shape of most real privacy failures.
//
// A blind index resolves it: store HMAC(searchKey, normalised value) alongside the
// sealed value. An exact-match lookup still works, because the same input always gives
// the same digest, while the digest itself reveals nothing about the input.
//
// ── What it leaks, stated plainly ────────────────────────────────────────────
//
// Equality and frequency. Two records for the same employee share a digest, so an
// attacker with the database learns how many injuries each (unidentified) person has,
// and can confirm a GUESSED id by computing its digest — if they also hold the search
// key, which is derived from the org's data key and therefore is not available to them
// without it.
//
// That is acceptable for an identifier and NOT acceptable for a low-cardinality clinical
// value. Blind-indexing `injuryType` across a dozen options would let anyone with the
// key group every record by injury in seconds. So this is deliberately opt-in per field,
// and the guidance is: identifiers yes, clinical detail no.
// ─────────────────────────────────────────────────────────────────────────────

import { toBase64Url } from './envelope'

/**
 * Derive the search key from the org's general data key.
 *
 * A separate key rather than reusing the DEK directly: the same secret should not both
 * encrypt values and produce digests over them, because a weakness in one use would
 * then compromise the other. HKDF with a fixed info string gives a distinct key from the
 * same material.
 */
export async function deriveSearchKey(generalDek: CryptoKey, orgId: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.exportKey('raw', generalDek)

  const material = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(`weehs:blind-index:${orgId}`) as unknown as BufferSource,
      info: new TextEncoder().encode('search-key-v1') as unknown as BufferSource,
    },
    material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  )
}

/**
 * Normalise before hashing.
 *
 * `E-4471`, `e4471` and ` E 4471 ` are the same employee to a human filling in a form,
 * and a lookup that missed them would send someone to conclude the record does not
 * exist. Case is folded, and anything that is not alphanumeric is dropped — which suits
 * identifiers and is the reason this is not offered for free text.
 */
export function normaliseForIndex(value: string): string {
  return value.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * The digest to store beside a sealed value.
 *
 * The field path is bound in, so the same identifier indexed under two different fields
 * produces different digests. Without that, an attacker could tell that a value in one
 * field equalled a value in another — which is a correlation nobody asked to publish.
 */
export async function blindIndex(
  value: string,
  searchKey: CryptoKey,
  fieldPath: string,
): Promise<string> {
  const normalised = normaliseForIndex(value)
  if (normalised === '') return ''

  const signature = await crypto.subtle.sign(
    'HMAC',
    searchKey,
    new TextEncoder().encode(`${fieldPath}${normalised}`) as unknown as BufferSource,
  )

  // Truncated to 128 bits. Full width buys nothing here — the digest is a lookup key,
  // not a MAC defending against forgery — and halves the index size.
  return toBase64Url(new Uint8Array(signature).slice(0, 16))
}

/** The field name a digest is stored under, derived so callers cannot disagree. */
export const blindIndexField = (fieldPath: string): string =>
  `idx_${fieldPath.replace(/[^A-Za-z0-9]/g, '_')}`

/**
 * Add blind indexes for the named fields, reading their PLAINTEXT values.
 *
 * Must be called before sealing, while the values are still readable. Returns a new
 * object; the caller then seals it.
 */
export async function addBlindIndexes(
  doc: Readonly<Record<string, unknown>>,
  fields: readonly string[],
  searchKey: CryptoKey,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...doc }

  await Promise.all(
    fields.map(async (fieldPath) => {
      const value = doc[fieldPath]
      if (typeof value !== 'string' || value.trim() === '') return
      out[blindIndexField(fieldPath)] = await blindIndex(value, searchKey, fieldPath)
    }),
  )

  return out
}

/** The digest to search for, so a caller need not reimplement normalisation. */
export async function blindIndexQuery(
  value: string,
  searchKey: CryptoKey,
  fieldPath: string,
): Promise<{ field: string; value: string }> {
  return {
    field: blindIndexField(fieldPath),
    value: await blindIndex(value, searchKey, fieldPath),
  }
}
