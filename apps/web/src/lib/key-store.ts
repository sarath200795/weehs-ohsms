'use client'

import {
  addBlindIndexes,
  blindIndexQuery,
  deriveSearchKey,
  importDataKey,
  openDoc,
  sealDoc,
  sealedFieldsOf,
  type OpenResult,
  type SealKeys,
  type SealedField,
} from '@weehs/crypto'

// ─────────────────────────────────────────────────────────────────────────────
// The session key store.
//
// ── Where the keys come from ─────────────────────────────────────────────────
//
// From the server, once per tab, on first use. There is no passphrase. An earlier
// design kept the org's key material only inside per-member wraps openable by a
// passphrase that never left the browser — genuinely zero-knowledge, and genuinely a
// second password prompt standing between somebody and reporting an incident.
//
// That trade was reversed deliberately. Fields are still sealed at rest, so a leaked
// backup or an over-wide security rule still yields ciphertext; the platform operator
// can now read what it stores. packages/crypto/src/escrow.ts states the boundary.
//
// ── Still MEMORY ONLY ────────────────────────────────────────────────────────
//
// Never localStorage, never sessionStorage, never a cookie — unchanged, and unrelated
// to where the keys come from. Anything a script can read, an injected script can
// exfiltrate, and a key in site storage outlives the tab, the sign-out and the browser
// restart. The cost is one fetch after a reload.
// ─────────────────────────────────────────────────────────────────────────────

interface Session {
  readonly uid: string
  readonly orgId: string
  readonly keys: SealKeys
}

/** Module-scoped, so it is per-tab and cleared on reload. Deliberate. */
let session: Session | null = null

/** Notified when lock state changes, so UI can prompt without polling. */
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function subscribeToLock(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Whether this tab already holds the keys.
 *
 * Retained because components still ask, but it no longer gates anything: a caller that
 * needs keys calls ensureKeys() and gets them. It is now a "have they arrived yet"
 * question for a loading state, not a "may you proceed" one.
 */
export const isUnlocked = (): boolean => session !== null

export function currentKeys(): SealKeys | null {
  return session?.keys ?? null
}

/** Forget everything. Called on sign-out, and worth calling on inactivity. */
export function lock(): void {
  session = null
  notify()
}

/**
 * The keys could not be obtained.
 *
 * Kept — under its old name so call sites did not all have to change — but it now means
 * the fetch failed or the session expired, not that somebody must type something. It is
 * a fault to report, no longer a step to complete.
 */
export class NotUnlocked extends Error {
  constructor() {
    super(
      'This organization’s encryption keys could not be loaded, so encrypted fields cannot be ' +
        'read or written. Reload the page; if it persists, sign in again.',
    )
    this.name = 'NotUnlocked'
  }
}



interface SessionKeyPayload {
  readonly keyId: string
  readonly generalDek: string
  readonly medicalPublicJwk: JsonWebKey
  readonly medicalPrivateJwk: JsonWebKey | null
}

/** In flight, so ten fields sealing at once cause one fetch rather than ten. */
let pending: Promise<void> | null = null

/**
 * Make sure this tab holds the org's keys, fetching them once if it does not.
 *
 * ── No passphrase ────────────────────────────────────────────────────────────
 *
 * The server holds the key material and issues it to any authenticated member. This
 * replaced a design where the keys existed only inside per-member wraps openable by a
 * passphrase that never left the browser — genuinely zero-knowledge, and genuinely a
 * second password prompt before anybody could report an incident.
 *
 * What is kept: the fields are still encrypted at rest, so a leaked backup, a
 * misconfigured bucket or an over-wide security rule still yields ciphertext. What is
 * given up: the platform operator can now read what it stores. See
 * packages/crypto/src/escrow.ts.
 *
 * ── Still memory only ────────────────────────────────────────────────────────
 *
 * Never localStorage, never sessionStorage, never a cookie. The reasoning is unchanged
 * and unrelated to where the keys come from: anything a script can read, an injected
 * script can exfiltrate, and a key in site storage outlives the tab, the sign-out and
 * the browser restart. The cost is a fetch after a reload, which nobody notices.
 */
export async function ensureKeys(): Promise<Session> {
  if (session) return session
  if (pending) {
    await pending
    if (session) return session
  }

  pending = (async () => {
    const res = await fetch('/api/keys/session', { cache: 'no-store' })
    if (!res.ok) {
      throw new Error(
        res.status === 401
          ? 'Your session has expired. Sign in again to read or write encrypted fields.'
          : 'Could not load this organization’s encryption keys.',
      )
    }

    const payload = (await res.json()) as SessionKeyPayload

    session = {
      uid: '',
      orgId: '',
      keys: {
        keyId: payload.keyId,
        generalDek: await importDataKey(payload.generalDek),
        // The public half goes to everyone: it is what lets a Site Admin seal an injury
        // report they cannot read back. The private half arrives only if their role
        // includes the medical class — absence is still the control.
        medicalPublicJwk: payload.medicalPublicJwk,
        medicalPrivateJwk: payload.medicalPrivateJwk,
      },
    }
    notify()
  })()

  try {
    await pending
  } finally {
    pending = null
  }

  if (!session) throw new Error('Could not load this organization’s encryption keys.')
  return session
}

/** Whether this session can READ medical fields, as opposed to writing them. */
/**
 * Whether this session can READ medical fields, as opposed to writing them.
 *
 * False before the keys have arrived, which is the same answer as "no medical key" and
 * deliberately so: a caller must not render clinical detail on the strength of a
 * question asked too early.
 */
export const canReadMedical = (): boolean => session?.keys.medicalPrivateJwk != null

// ── Sealing and opening, bound to the current session ────────────────────────

interface SchemaLike {
  readonly fields: ReadonlyArray<{ readonly key: string; readonly sensitivity: string }>
}

/**
 * Seal a record's sensitive fields before it is sent to the server.
 *
 * `extraFields` covers server-owned nested structures the schema does not model — an
 * incident's `capa[].owner`, for instance. Passed at the call site so it is visible
 * rather than hidden in a table somebody has to remember to update.
 */
export async function sealForWrite(
  doc: Record<string, unknown>,
  schema: SchemaLike,
  collection: string,
  extraFields: readonly SealedField[] = [],
  blindIndexFields: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const active = await ensureKeys()
  if (!active.keys.generalDek) throw new NotUnlocked()

  // Blind indexes FIRST, while the values are still plaintext.
  //
  // Reversing these two steps would hash ciphertext instead — producing a digest that
  // matches nothing, so a retention sweep would report zero records for an employee who
  // has several, and report it as a clean result rather than an error. Keeping both steps
  // inside one function is what makes that ordering impossible to get wrong at a call site.
  let prepared = doc
  if (blindIndexFields.length > 0) {
    const searchKey = await deriveSearchKey(active.keys.generalDek, active.orgId)
    prepared = await addBlindIndexes(doc, blindIndexFields, searchKey)
  }

  return sealDoc(
    prepared,
    [...sealedFieldsOf(schema), ...extraFields],
    active.keys,
    { orgId: active.orgId, collection },
  )
}

/**
 * The digest to search a blind-indexed field for.
 *
 * Exposed so no caller hand-rolls normalisation: `E-4471` and `e4471` must produce the
 * same digest the write path stored, or the lookup finds nothing and says so confidently.
 */
export async function blindIndexFor(
  value: string,
  fieldPath: string,
): Promise<{ field: string; value: string }> {
  const active = await ensureKeys()
  if (!active.keys.generalDek) throw new NotUnlocked()
  const searchKey = await deriveSearchKey(active.keys.generalDek, active.orgId)
  return blindIndexQuery(value, searchKey, fieldPath)
}

/**
 * Open a record received from the server.
 *
 * Returns `withheld` so a caller can say "you may not see this" rather than rendering
 * a blank that implies the value was never entered — a materially different statement
 * about a clinical record.
 */
export async function openForRead(
  doc: Record<string, unknown>,
  schema: SchemaLike,
  collection: string,
  extraFields: readonly SealedField[] = [],
): Promise<OpenResult> {
  const active = await ensureKeys()

  return openDoc(
    doc,
    [...sealedFieldsOf(schema), ...extraFields],
    active.keys,
    { orgId: active.orgId, collection },
  )
}

/** Open several records. Sequential per record, concurrent across them. */
export async function openManyForRead(
  docs: ReadonlyArray<Record<string, unknown>>,
  schema: SchemaLike,
  collection: string,
  extraFields: readonly SealedField[] = [],
): Promise<OpenResult[]> {
  return Promise.all(docs.map((doc) => openForRead(doc, schema, collection, extraFields)))
}

// ── Enrolment and granting: removed ──────────────────────────────────────────
//
// enrol(), grantTo() and the CannotGrant error belonged to the passphrase design:
// a member generated a keypair, published the public half, and an existing holder
// wrapped the org material to it. None of that has anything to wrap now — the
// server issues the keys directly — so keeping the functions would leave two ways to
// obtain keys, one of which silently does nothing.
