// ─────────────────────────────────────────────────────────────────────────────
// Sealing and opening whole documents.
//
// ── The policy IS the schema ──────────────────────────────────────────────────
//
// The reference implementation kept a separate table listing which fields were
// encrypted, alongside the field definitions themselves. Two lists describing one
// thing drift: a field added to the form and forgotten in the policy is stored in the
// clear, and nothing complains. Here `sealedFieldsOf` derives the list from the
// schema's own `sensitivity` flags, so they cannot disagree.
//
// Server-owned nested structures — an incident's `capa[].owner`, for instance — are
// not schema fields, so those paths are passed in explicitly. That is the one place
// two lists exist, and it is visible at the call site rather than in a file somebody
// has to remember to edit.
//
// ── Paths bind by shape, never by index ──────────────────────────────────────
//
// `capa[].owner` applies to every element of `capa`, and the path as WRITTEN is what
// goes into the AAD. Reordering, inserting at the front, or deleting an entry leaves
// the rest readable. Binding `capa[3].owner` would make a drag-to-reorder into silent
// data loss.
//
// ── An unreadable field is REMOVED, not nulled ────────────────────────────────
//
// When a reader lacks the key, the field is deleted from the returned document. The
// alternatives are worse in ways that are easy to miss: a null makes
// `(injury.bodyParts || []).map(...)` throw, and leaving the ciphertext renders a
// page of base64 where a clinical note should be. Deleting the key makes every
// existing `?? ''` and `?? []` in the renderers do the right thing without one of
// them being touched.
// ─────────────────────────────────────────────────────────────────────────────

import {
  isSealed,
  openHybrid,
  openSymmetric,
  sealHybrid,
  sealSymmetric,
  type KeyClass,
} from './envelope'

export interface SealedField {
  /** Path spec: `narrative`, `horizontal.details`, `capa[].owner`, `tags[]`. */
  readonly path: string
  readonly keyClass: KeyClass
}

/** Keys available for this operation. A null means that class is unavailable. */
export interface SealKeys {
  readonly keyId: string
  readonly generalDek: CryptoKey | null
  /** Public half — enough to SEAL medical fields. */
  readonly medicalPublicJwk: JsonWebKey | null
  /** Private half — required to OPEN medical fields. */
  readonly medicalPrivateJwk: JsonWebKey | null
}

export interface SealContext {
  readonly orgId: string
  readonly collection: string
}

/** Minimal shape needed from a schema, so this package does not depend on domain. */
export interface SensitiveFieldSource {
  readonly fields: ReadonlyArray<{ readonly key: string; readonly sensitivity: string }>
}

/**
 * The sealed-field list implied by a schema.
 *
 * Derived rather than declared, which is what stops it drifting from the fields it
 * describes.
 */
export function sealedFieldsOf(schema: SensitiveFieldSource): SealedField[] {
  const out: SealedField[] = []
  for (const field of schema.fields) {
    if (field.sensitivity === 'encrypted:general') out.push({ path: field.key, keyClass: 'general' })
    else if (field.sensitivity === 'encrypted:medical') {
      out.push({ path: field.key, keyClass: 'medical' })
    }
  }
  return out
}

// ── Path resolution ──────────────────────────────────────────────────────────

interface LeafRef {
  readonly parent: Record<string, unknown> | unknown[]
  readonly key: string | number
}

/**
 * Every place a path spec lands, as parent/key pairs.
 *
 * Missing intermediate objects and missing keys are SKIPPED rather than created. A
 * policy naming `horizontal.details` must not add a `horizontal` object to a document
 * that has none, or every save would grow the record with empty scaffolding for
 * fields nobody filled in.
 */
export function leafRefs(root: unknown, spec: string): LeafRef[] {
  const parts = spec.split('.')
  let nodes: unknown[] = [root]

  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i] as string
    const isArray = raw.endsWith('[]')
    const name = isArray ? raw.slice(0, -2) : raw
    const last = i === parts.length - 1
    const next: unknown[] = []

    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      if (name !== '' && !(name in (node as Record<string, unknown>))) continue

      const child = name === '' ? node : (node as Record<string, unknown>)[name]

      if (isArray) {
        if (!Array.isArray(child)) continue
        for (let j = 0; j < child.length; j += 1) {
          if (last) next.push({ parent: child, key: j } satisfies LeafRef)
          else next.push(child[j])
        }
      } else if (last) {
        next.push({ parent: node as Record<string, unknown>, key: name } satisfies LeafRef)
      } else {
        next.push(child)
      }
    }
    nodes = next
  }

  return nodes as LeafRef[]
}

/**
 * A copy that can be edited without touching the caller's object.
 *
 * NOT structuredClone and NOT a JSON round trip. A stored document holds Timestamp
 * instances, and both of those either throw on them or flatten them to plain objects —
 * at which point `.toDate()` is gone, code reading `.seconds` still works, and a sort
 * comparing `.seconds` silently returns 0 for every pair and leaves a list in its
 * original order. A list that looks sorted and is not is the failure this avoids.
 *
 * So plain objects and arrays are rebuilt, and anything with a prototype of its own —
 * Timestamp, Date, Blob, a FieldValue sentinel — is carried across by reference.
 */
export function cloneForEdit<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneForEdit) as unknown as T
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(value as Record<string, unknown>)) {
        out[key] = cloneForEdit((value as Record<string, unknown>)[key])
      }
      return out as unknown as T
    }
  }
  return value
}

/** Returned from a transform to mean "remove this field entirely". */
const OMIT = Symbol('omit')

async function mapSealed(
  doc: Record<string, unknown>,
  fields: readonly SealedField[],
  transform: (field: SealedField, value: unknown) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  const copy = cloneForEdit(doc)
  const jobs: Promise<void>[] = []

  for (const field of fields) {
    for (const ref of leafRefs(copy, field.path)) {
      const current = (ref.parent as Record<string | number, unknown>)[ref.key]
      jobs.push(
        Promise.resolve(transform(field, current)).then((next) => {
          if (next === OMIT) {
            // Splicing an array here would shift every later index while other jobs
            // still hold one. Arrays get undefined and are compacted afterwards.
            if (Array.isArray(ref.parent)) (ref.parent as unknown[])[ref.key as number] = undefined
            else delete (ref.parent as Record<string, unknown>)[ref.key as string]
          } else {
            ;(ref.parent as Record<string | number, unknown>)[ref.key] = next
          }
        }),
      )
    }
  }

  // Concurrent rather than sequential: sealing forty fields one await at a time is
  // forty round trips through the crypto engine on the main thread.
  await Promise.all(jobs)
  return compact(copy) as Record<string, unknown>
}

/** Drop the holes OMIT left in arrays, once every job has finished. */
function compact<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.filter((v) => v !== undefined).map(compact) as unknown as T
  }
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        ;(value as Record<string, unknown>)[key] = compact(
          (value as Record<string, unknown>)[key],
        )
      }
    }
  }
  return value
}

export class MissingSealKey extends Error {
  constructor(keyClass: KeyClass) {
    super(
      `Cannot seal a ${keyClass} field: the ${keyClass} key is not available. Refusing rather ` +
        `than writing the value in the clear.`,
    )
    this.name = 'MissingSealKey'
  }
}

/**
 * Seal every sensitive field in a document.
 *
 * Throws when a required key is missing rather than storing plaintext. That is the
 * important half: a permissive fallback here is how clinical data ends up unencrypted
 * in a system that reports itself as encrypted, which is worse than an outright
 * failure because nobody finds out.
 *
 * Values that are already sealed are left alone, so sealing twice is safe — a partial
 * write that gets retried must not double-encrypt.
 */
export async function sealDoc(
  doc: Record<string, unknown>,
  fields: readonly SealedField[],
  keys: SealKeys,
  ctx: SealContext,
): Promise<Record<string, unknown>> {
  return mapSealed(doc, fields, async (field, value) => {
    if (value === null || value === undefined || value === '') return value
    if (isSealed(value)) return value

    const location = { orgId: ctx.orgId, collection: ctx.collection, fieldPath: field.path }
    // Non-strings are JSON-encoded so arrays and numbers survive the round trip, with a
    // marker so opening knows to parse rather than guess.
    const plaintext = typeof value === 'string' ? value : `json:${JSON.stringify(value)}`

    if (field.keyClass === 'general') {
      if (!keys.generalDek) throw new MissingSealKey('general')
      return sealSymmetric(plaintext, keys.generalDek, keys.keyId, location)
    }

    if (!keys.medicalPublicJwk) throw new MissingSealKey('medical')
    return sealHybrid(plaintext, keys.medicalPublicJwk, keys.keyId, location)
  })
}

export interface OpenResult {
  readonly doc: Record<string, unknown>
  /** Fields the reader was not entitled to, so a UI can say so rather than imply absence. */
  readonly withheld: readonly string[]
}

/**
 * Open every sensitive field the reader holds a key for.
 *
 * Fields whose key is absent are REMOVED and reported in `withheld`. Removal keeps the
 * renderers working; reporting stops the UI implying the value was never entered,
 * which for a clinical record is a materially different statement.
 */
export async function openDoc(
  doc: Record<string, unknown>,
  fields: readonly SealedField[],
  keys: SealKeys,
  ctx: SealContext,
): Promise<OpenResult> {
  const withheld = new Set<string>()

  const opened = await mapSealed(doc, fields, async (field, value) => {
    if (!isSealed(value)) return value

    const location = { orgId: ctx.orgId, collection: ctx.collection, fieldPath: field.path }

    const key = field.keyClass === 'general' ? keys.generalDek : keys.medicalPrivateJwk
    if (!key) {
      withheld.add(field.path)
      return OMIT
    }

    try {
      const plaintext =
        field.keyClass === 'general'
          ? await openSymmetric(value, keys.generalDek as CryptoKey, location)
          : await openHybrid(value, keys.medicalPrivateJwk as JsonWebKey, location)

      return plaintext.startsWith('json:') ? JSON.parse(plaintext.slice(5)) : plaintext
    } catch {
      // A value sealed under a generation this reader no longer holds, or moved from
      // the field it was sealed for. Withheld rather than fatal: one unreadable field
      // must not make an entire record unopenable.
      withheld.add(field.path)
      return OMIT
    }
  })

  return { doc: opened, withheld: [...withheld] }
}
