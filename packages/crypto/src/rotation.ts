// ─────────────────────────────────────────────────────────────────────────────
// Key-class rotation — the half of revocation that deleting a wrap cannot do.
//
// ── What rotation is for ─────────────────────────────────────────────────────
//
// `resetMemberKeys` clears a member's wraps. That is the whole job when somebody has
// forgotten a passphrase and is still trusted. It is NOT the job when somebody leaves,
// because the unwrapped data key may already be sitting in a browser nobody controls any
// more, and clearing a row in a database does not reach into a cache.
//
// Rotation answers that: a NEW generation of org key material is generated, wrapped only
// to the members who remain, and the outgoing generation is retired. From that moment
// every new write is sealed under a key the departed member never held.
//
// ── What rotation does NOT achieve, and the trap that follows ────────────────
//
// Records already written still carry the OLD `kid` and are still opened by the OLD key.
// If the departed member cached it, they can still read everything written before the
// rotation. Rotation protects FUTURE writes immediately and PAST writes only once
// re-encryption has moved them onto the new generation.
//
// This is the single most important fact in this file, because the tempting shortcut —
// rotate, tell the operator "access revoked", move on — produces a system that reports a
// security property it does not have. Every function here is shaped so that the honest
// state is the one that falls out: `resealDoc` reports what it could not move,
// `scanGenerations` lets the SERVER count remaining old-generation records without
// holding any key, and nothing in this file can destroy the old material.
//
// ── Why re-encryption is lazy, and why that is safe ──────────────────────────
//
// Every envelope carries its own `kid` (see envelope.ts), so a document sealed under a
// retired generation stays readable as long as that generation's key material is still
// held. There is no stop-the-world migration and no window where records are
// unreadable — a rotation of an org with ten years of incident history completes in
// under a second, and the re-encryption behind it proceeds in batches at whatever pace
// the operator's browser manages.
//
// The price is that the old key must survive until the last record has moved. So a
// rotation that "finished" is not the same as a key that can be destroyed, and those two
// facts are reported separately rather than collapsed into one.
//
// ── Everything here runs in the BROWSER ──────────────────────────────────────
//
// Except `keyIdOf` / `scanGenerations`, which read only the envelope HEADER and need no
// key at all. That asymmetry is deliberate and load-bearing: it is what lets the server
// measure re-encryption progress — the number an operator needs before destroying a key —
// while still being unable to read a single sealed value.
// ─────────────────────────────────────────────────────────────────────────────

import {
  fromBase64Url,
  isSealed,
  openHybrid,
  openSymmetric,
  sealHybrid,
  sealSymmetric,
  type FieldLocation,
} from './envelope'
import { createOrgKeys, type OrgKeys } from './keyring'
import {
  cloneForEdit,
  leafRefs,
  type OpenResult,
  type SealContext,
  type SealedField,
  type SealKeys,
} from './seal'

/**
 * Repeated from envelope.ts rather than exported from it.
 *
 * `isSealed` is the real guard and is imported, so the two cannot disagree about WHETHER
 * a value is an envelope. This constant only says how many characters to skip once
 * `isSealed` has already said yes, and a mismatch would fail loudly at the JSON parse
 * rather than silently returning the wrong generation.
 */
const PREFIX = 'enc:v1:'

// ── Reading a generation off a value, without any key ────────────────────────

/**
 * Which key generation sealed this value, or null if it is not a sealed value.
 *
 * Needs no key material, because `kid` lives in the envelope header in the clear. That is
 * what makes rotation progress observable server-side: the server can say "4,812 records
 * still reference the retired key" while remaining unable to read any of them.
 *
 * Returns null rather than throwing for anything unparseable. A caller asking "which
 * generation is this?" about a plaintext string, a number or a corrupt envelope wants
 * "none", not an exception it has to wrap — and the alternative would make one damaged
 * document abort an entire progress sweep.
 */
export function keyIdOf(value: unknown): string | null {
  if (!isSealed(value)) return null
  try {
    const header = JSON.parse(
      new TextDecoder().decode(fromBase64Url(value.slice(PREFIX.length))),
    ) as { kid?: unknown }
    return typeof header.kid === 'string' ? header.kid : null
  } catch {
    return null
  }
}

/**
 * Every generation referenced anywhere inside a value, however deeply nested.
 *
 * Schema-free on purpose. The re-SEALING path must know the exact field paths, because
 * the path is bound into the AAD — but the COUNTING path must not need them, or a field
 * that was sealed and later dropped from the schema would stop being counted and the
 * sweep would report a key as safe to destroy while records still referenced it.
 *
 * Only plain objects and arrays are walked. A Timestamp or Blob has a prototype of its
 * own and holds no envelopes, and recursing into one would walk platform internals.
 */
export function scanGenerations(value: unknown, into: Set<string> = new Set()): Set<string> {
  const found = keyIdOf(value)
  if (found !== null) {
    into.add(found)
    return into
  }

  if (Array.isArray(value)) {
    for (const item of value) scanGenerations(item, into)
    return into
  }

  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        scanGenerations((value as Record<string, unknown>)[key], into)
      }
    }
  }

  return into
}

/** The generations present in the fields a schema declares sealed. */
export function generationsIn(
  doc: Record<string, unknown>,
  fields: readonly SealedField[],
): readonly string[] {
  const found = new Set<string>()
  for (const field of fields) {
    for (const ref of leafRefs(doc, field.path)) {
      const kid = keyIdOf((ref.parent as Record<string | number, unknown>)[ref.key])
      if (kid !== null) found.add(kid)
    }
  }
  return [...found].sort()
}

// ── Generating the next generation ───────────────────────────────────────────

/**
 * A fresh generation: new symmetric data key, new medical pair, new id.
 *
 * Both classes rotate together because a generation IS both keys — `orgKeys/current`
 * records one id and one medical public key, and every envelope names one `kid`. Rotating
 * one class alone would mean two independent generation counters on the same id, which is
 * the kind of book-keeping that eventually seals a value under a key nothing looks for.
 *
 * The loop guards the one thing that must not happen. `newKeyId` is a date plus six
 * base36 characters, so a same-day collision is unlikely rather than impossible — and a
 * new generation that reused the outgoing id would make every historical record look
 * current, so re-encryption would report itself complete having moved nothing and the old
 * key would then be destroyed with records still depending on it.
 */
export async function rotateOrgKeys(previousKeyId: string, now: number): Promise<OrgKeys> {
  let next = await createOrgKeys(now)
  while (next.keyId === previousKeyId) next = await createOrgKeys(now)
  return next
}

// ── Walking the sealed leaves of a document ──────────────────────────────────
//
// seal.ts keeps its equivalent walker private, so this is a deliberate second copy rather
// than an import. Reusing `openDoc` + `sealDoc` instead was the obvious alternative and is
// unsafe: `openDoc` DELETES a field it cannot open, so an operator lacking the medical key
// would open an injury record, lose the clinical fields, re-seal what was left, and write
// back a permanently redacted record. Re-encryption has to be able to leave a value it
// cannot read exactly as it found it, which needs a walker that never omits on failure.

/** Returned from a transform to mean "remove this field entirely". */
const OMIT = Symbol('omit')

async function mapLeaves(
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
            // Splicing here would shift indices other pending jobs still hold. Arrays get
            // a hole and are compacted once every job has settled.
            if (Array.isArray(ref.parent)) (ref.parent as unknown[])[ref.key as number] = undefined
            else delete (ref.parent as Record<string, unknown>)[ref.key as string]
          } else {
            ;(ref.parent as Record<string | number, unknown>)[ref.key] = next
          }
        }),
      )
    }
  }

  await Promise.all(jobs)
  return compact(copy) as Record<string, unknown>
}

function compact<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.filter((v) => v !== undefined).map(compact) as unknown as T
  }
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        ;(value as Record<string, unknown>)[key] = compact((value as Record<string, unknown>)[key])
      }
    }
  }
  return value
}

/**
 * Open one sealed leaf, or null.
 *
 * Null covers every failure without distinguishing them: no key for that class, a key that
 * does not open it, a tampered ciphertext, a value moved from the field it was sealed for.
 * envelope.ts is careful to give those one indistinguishable message precisely so they
 * cannot be told apart, and a re-encryption pass that reported "wrong key" separately from
 * "tampered" would put that oracle back.
 */
async function openLeaf(
  sealed: string,
  field: SealedField,
  from: SealKeys,
  location: FieldLocation,
): Promise<string | null> {
  try {
    if (field.keyClass === 'general') {
      if (!from.generalDek) return null
      return await openSymmetric(sealed, from.generalDek, location)
    }
    if (!from.medicalPrivateJwk) return null
    return await openHybrid(sealed, from.medicalPrivateJwk, location)
  } catch {
    return null
  }
}

/** Seal one leaf under the target generation, or null when that class is unavailable. */
async function sealLeaf(
  plaintext: string,
  field: SealedField,
  target: SealKeys,
  location: FieldLocation,
): Promise<string | null> {
  if (field.keyClass === 'general') {
    if (!target.generalDek) return null
    return sealSymmetric(plaintext, target.generalDek, target.keyId, location)
  }
  if (!target.medicalPublicJwk) return null
  return sealHybrid(plaintext, target.medicalPublicJwk, target.keyId, location)
}

// ── Reading across generations ───────────────────────────────────────────────

/**
 * Open a document whose fields may belong to several generations.
 *
 * This is what keeps history readable during a rotation. `unwrapForRecipient` filters
 * wraps by `keyId`, so a session holds each generation separately; the right one is chosen
 * per FIELD rather than per document, because a half-migrated record — general fields
 * moved, clinical fields left behind by an operator without the medical key — is a normal
 * intermediate state rather than a corruption.
 *
 * Semantics match `openDoc` exactly: a field nobody present can open is REMOVED and
 * reported in `withheld`, so renderers keep working and the UI can say "you may not see
 * this" instead of implying the value was never entered.
 */
export async function openAcrossGenerations(
  doc: Record<string, unknown>,
  fields: readonly SealedField[],
  generations: readonly SealKeys[],
  ctx: SealContext,
): Promise<OpenResult> {
  const byId = new Map(generations.map((g) => [g.keyId, g]))
  const withheld = new Set<string>()

  const opened = await mapLeaves(doc, fields, async (field, value) => {
    if (!isSealed(value)) return value

    const kid = keyIdOf(value)
    const from = kid === null ? undefined : byId.get(kid)
    if (!from) {
      withheld.add(field.path)
      return OMIT
    }

    const plaintext = await openLeaf(value, field, from, {
      orgId: ctx.orgId,
      collection: ctx.collection,
      fieldPath: field.path,
    })
    if (plaintext === null) {
      withheld.add(field.path)
      return OMIT
    }

    return plaintext.startsWith('json:') ? JSON.parse(plaintext.slice(5)) : plaintext
  })

  return { doc: opened, withheld: [...withheld] }
}

// ── Re-encrypting a document onto the new generation ─────────────────────────

export interface ResealedLeaf {
  /** The value to store: the re-sealed one, or the original when it could not be moved. */
  readonly value: string
  readonly moved: boolean
  /** The generation it was found on. */
  readonly from: string
}

/**
 * Move one sealed value onto the target generation, or leave it exactly as found.
 *
 * The leaf-level operation, exposed because the batch re-encryption path works in leaves
 * rather than documents: the server hands over sealed strings and their field paths and
 * takes back sealed strings, so a stored document never has to make a round trip through
 * JSON — which would flatten every Timestamp in it.
 *
 * Returns null for anything that is not a sealed value, so a caller cannot accidentally
 * seal plaintext that was deliberately left in the clear.
 */
export async function resealValue(
  value: unknown,
  keyClass: SealedField['keyClass'],
  generations: readonly SealKeys[],
  target: SealKeys,
  location: FieldLocation,
): Promise<ResealedLeaf | null> {
  const from = keyIdOf(value)
  if (from === null) return null

  const sealed = value as string
  if (from === target.keyId) return { value: sealed, moved: false, from }

  const field: SealedField = { path: location.fieldPath, keyClass }
  const source = generations.find((g) => g.keyId === from)
  const plaintext = source ? await openLeaf(sealed, field, source, location) : null
  if (plaintext === null) return { value: sealed, moved: false, from }

  const next = await sealLeaf(plaintext, field, target, location)
  return next === null ? { value: sealed, moved: false, from } : { value: next, moved: true, from }
}

export interface ResealResult {
  readonly doc: Record<string, unknown>
  /** Paths moved onto the target generation. */
  readonly resealed: readonly string[]
  /**
   * Paths left byte-for-byte as they were found, because this operator could not open
   * them. The old ciphertext survives: a re-encryption pass must never be able to destroy
   * a value it was unable to read.
   */
  readonly carried: readonly string[]
  /** Retired generations still referenced after this pass. Empty means fully migrated. */
  readonly staleKeyIds: readonly string[]
  /** False when nothing moved, so a caller can skip the write entirely. */
  readonly changed: boolean
}

/**
 * Move a document's sealed fields onto the target generation.
 *
 * ── Why the plaintext is re-sealed verbatim ───────────────────────────────────
 *
 * `sealDoc` JSON-encodes non-strings with a `json:` marker on the way in and `openDoc`
 * strips it on the way out. Re-encryption stays at the envelope level and re-seals exactly
 * the string it opened, marker included. Round-tripping through the decoded value instead
 * would re-encode it — and `json:"5"` versus `json:5` is the difference between a number
 * field that still sorts and one that no longer does.
 *
 * ── Why a field that cannot be opened is left alone ───────────────────────────
 *
 * An operator holding only the general key runs a sweep over injury records. The clinical
 * fields are opened by nobody in that session, so they are carried forward untouched and
 * named in `carried`. Anything else loses data: omitting them writes back a redacted
 * record, and refusing the whole document would stall the sweep on the first injury and
 * leave the general fields on the retired key too.
 *
 * The consequence is reported rather than hidden — `staleKeyIds` non-empty after a full
 * sweep means the retired generation is still load-bearing and must not be destroyed.
 */
export async function resealDoc(
  doc: Record<string, unknown>,
  fields: readonly SealedField[],
  generations: readonly SealKeys[],
  target: SealKeys,
  ctx: SealContext,
): Promise<ResealResult> {
  const resealed = new Set<string>()
  const carried = new Set<string>()
  const stale = new Set<string>()
  let changed = false

  const next = await mapLeaves(doc, fields, async (field, value) => {
    const outcome = await resealValue(value, field.keyClass, generations, target, {
      orgId: ctx.orgId,
      collection: ctx.collection,
      fieldPath: field.path,
    })

    // Plaintext, absent, or something this policy names but nothing ever sealed. Sealing it
    // here would be a policy change smuggled into a migration, so it is left as found.
    if (outcome === null) return value

    if (outcome.moved) {
      resealed.add(field.path)
      changed = true
    } else if (outcome.from !== target.keyId) {
      carried.add(field.path)
      stale.add(outcome.from)
    }

    return outcome.value
  })

  return {
    doc: next,
    resealed: [...resealed],
    carried: [...carried],
    staleKeyIds: [...stale].sort(),
    changed,
  }
}
