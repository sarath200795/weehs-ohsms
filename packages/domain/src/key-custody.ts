import type { KeyClass } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// Who holds the keys, and when taking someone's away is safe.
//
// ── The fact that makes reset possible at all ─────────────────────────────────
//
// A member's personal keypair is only ever used to RECEIVE the org's key material. No
// record is ever sealed to it — sealing uses the org's general data key and the org's
// medical public key, which every holder shares. So destroying one member's wraps
// destroys their access and nothing else: the data stays readable to everyone else, and
// re-granting restores them completely.
//
// That is worth stating explicitly because it is easy to assume the opposite, and the
// assumption leads to telling people their data is gone when it is not. Resetting a
// forgotten passphrase is an ordinary operation, not a disaster.
//
// ── The one case where it IS a disaster ──────────────────────────────────────
//
// The org's keys exist only inside the wraps. Each class — `general` and `medical` — is
// stored as N encrypted copies, one per holder, and nowhere else. Remove the last copy of
// a class and that key is gone from the system: every record sealed under it becomes
// permanently unreadable, and a database restore returns the same ciphertext.
//
// So a reset that would empty a class is refused. The recovery bundle is the only way
// back from that, and using it is a deliberate, separate operation with its own
// ceremony — not something that should happen as a side effect of somebody forgetting a
// passphrase.
//
// ── Reset is not revocation ──────────────────────────────────────────────────
//
// These look similar and are not. Reset assumes the member is still trusted and has
// simply lost their passphrase, so removing and re-issuing their wraps is the whole job.
// Revoking a departing employee additionally requires ROTATING the class key, because
// they may have cached the unwrapped value in a browser that is no longer under anyone's
// control. Deleting a wrap does not reach into a cache. Rotation is a separate operation
// and this file deliberately does not pretend to perform it.
// ─────────────────────────────────────────────────────────────────────────────

/** One member's custody of org key material, as recorded by the wraps addressed to them. */
export interface KeyCustody {
  readonly uid: string
  /** Classes this member currently holds a usable wrap for, at the current generation. */
  readonly classes: readonly KeyClass[]
  /**
   * Whether this member could still be asked to open a wrap.
   *
   * A suspended member's wrap still decrypts — suspension is an application-level state,
   * not a cryptographic one — but they cannot sign in to do it. Counting them as a holder
   * would let an org reset its last active key-holder and believe a copy survived.
   */
  readonly active: boolean
}

export const KEY_RESET_REFUSALS = [
  'not_a_holder',
  'would_orphan_general',
  'would_orphan_medical',
] as const

export type KeyResetRefusal = (typeof KEY_RESET_REFUSALS)[number]

/**
 * Which key classes would be left with no active holder if this member's wraps went away.
 *
 * Counts only OTHER active holders. The member being reset cannot vouch for a class they
 * are about to lose.
 */
export function orphanedClassesBy(
  uid: string,
  holders: readonly KeyCustody[],
): readonly KeyClass[] {
  const target = holders.find((h) => h.uid === uid)
  if (!target) return []

  const survivors = holders.filter((h) => h.uid !== uid && h.active)

  return target.classes.filter(
    (klass) => !survivors.some((h) => h.classes.includes(klass)),
  )
}

/**
 * Why this member's keys must not be reset, or null when it is safe.
 *
 * Returns a reason rather than throwing so both the UI and the server can ask the same
 * question and give the same answer — the UI to explain and disable, the server to refuse.
 */
export function refuseKeyReset(
  uid: string,
  holders: readonly KeyCustody[],
): KeyResetRefusal | null {
  const target = holders.find((h) => h.uid === uid)

  // Nothing to reset. Reported rather than treated as a success, because a caller that
  // believes it reset somebody who was never enrolled will wait for a re-grant that
  // has no reason to come.
  if (!target || target.classes.length === 0) return 'not_a_holder'

  const orphaned = orphanedClassesBy(uid, holders)
  if (orphaned.includes('general')) return 'would_orphan_general'
  if (orphaned.includes('medical')) return 'would_orphan_medical'

  return null
}

/** Whether anyone at all can still open each class. Used to warn before it is too late. */
export function custodyCoverage(
  holders: readonly KeyCustody[],
): Readonly<Record<KeyClass, number>> {
  const active = holders.filter((h) => h.active)
  return {
    general: active.filter((h) => h.classes.includes('general')).length,
    medical: active.filter((h) => h.classes.includes('medical')).length,
  }
}

/**
 * Whether a class is down to a single active holder.
 *
 * Not an error, but the state an org should be told about while it is still fixable: one
 * person leaving, or one laptop failing, is then the difference between a working system
 * and permanently unreadable clinical records.
 */
export function singlyHeldClasses(holders: readonly KeyCustody[]): readonly KeyClass[] {
  const coverage = custodyCoverage(holders)
  const out: KeyClass[] = []
  if (coverage.general === 1) out.push('general')
  if (coverage.medical === 1) out.push('medical')
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// ROTATION — the operation reset deliberately is not.
//
// Rotation generates a new generation of org key material, wraps it only to the members
// who remain, and retires the outgoing one. It is the only thing that answers a departing
// employee, because the value they may have cached is the unwrapped key itself and no
// amount of deleting rows reaches a cache.
//
// ── The three ways a rotation goes wrong ─────────────────────────────────────
//
//   1. It leaves a class with nobody holding it. Same failure `refuseKeyReset` guards,
//      arriving from the other direction: not "the last wrap was deleted" but "no wrap of
//      the new generation was ever made". Everything written afterwards is unreadable.
//
//   2. It silently strips access from someone who was supposed to keep it. A member with
//      no PUBLISHED public key cannot be wrapped to — there is nothing to wrap to — so
//      they simply do not appear in the new generation. Nobody notices until they next
//      try to open a record and find the last month missing. So they are NAMED before the
//      operator commits, and the operator has to accept each one by uid.
//
//   3. It is mistaken for revocation of what has already been written. Rotation protects
//      FUTURE writes the moment it lands. Past writes stay on the retired key until
//      re-encryption moves them, and if the departed member cached that key they can still
//      read every one of them. `revocationReach` exists so no screen can round that up.
//
// ── And the one way destroying the old key goes wrong ────────────────────────
//
// Destroying it while any record still references it is the same permanent loss this file
// exists to prevent, so `refuseKeyDestruction` requires a COMPLETE sweep that found
// nothing — not an optimistic one that stopped at its limit.
// ─────────────────────────────────────────────────────────────────────────────

/** A member as rotation sees them: entitlement, reachability, and whether they can sign in. */
export interface RotationRecipient {
  readonly uid: string
  /**
   * Classes their ROLES entitle them to — not what they hold today.
   *
   * Rotation re-wraps from entitlement rather than from current custody on purpose. Copying
   * custody forward would carry a stale grant across a generation boundary: somebody
   * demoted out of clinical work last year would receive the new medical key because they
   * still held the old one, and the permission model would have no say in it.
   */
  readonly classes: readonly KeyClass[]
  readonly active: boolean
  /** Without a published public key there is nothing to wrap to. See `stranded`. */
  readonly hasPublishedKey: boolean
}

export interface RotationRequest {
  readonly rotatedBy: string
  /** Classes the operator holds at the OUTGOING generation, from their own unlocked session. */
  readonly rotatorClasses: readonly KeyClass[]
  /** Members whose access ends with the outgoing generation. */
  readonly revoking: readonly string[]
  /**
   * Stranded uids the operator has explicitly accepted losing access.
   *
   * A plain refusal would be the safer-looking rule and it deadlocks: an org with one
   * member who wiped their laptop could then never rotate for a departing employee, which
   * is precisely when rotation is needed. So the refusal stands until the operator names
   * every affected member individually — enough friction that it cannot be clicked
   * through, and no more.
   */
  readonly acknowledgedStranded?: readonly string[] | undefined
}

export const KEY_ROTATION_REFUSALS = [
  'revoking_self',
  'revoking_unknown_member',
  'rotator_lacks_general',
  'rotator_lacks_medical',
  'would_orphan_general',
  'would_orphan_medical',
  'would_strand_holders',
] as const

export type KeyRotationRefusal = (typeof KEY_ROTATION_REFUSALS)[number]

export interface RotationPlan {
  readonly refusal: KeyRotationRefusal | null
  /** Who receives a wrap of the new generation, and which classes each gets. */
  readonly rewrap: readonly RotationRecipient[]
  /** Active, entitled members who CANNOT be re-wrapped and will lose access. Named, not counted. */
  readonly stranded: readonly string[]
  /** Deliberately cut off. */
  readonly revoked: readonly string[]
  /** Holders of each class in the NEW generation, once this rotation lands. */
  readonly coverage: Readonly<Record<KeyClass, number>>
}

/**
 * Everything that will be true after this rotation, and the reason it must not proceed.
 *
 * One function rather than a refusal check plus a separate preview, because the two must
 * agree: a preview that lists nine recipients beside a refusal computed from a different
 * set is how an operator ends up acknowledging the wrong people.
 */
export function planKeyRotation(
  recipients: readonly RotationRecipient[],
  request: RotationRequest,
): RotationPlan {
  const revoked = new Set(request.revoking)
  const acknowledged = new Set(request.acknowledgedStranded ?? [])
  const known = new Set(recipients.map((r) => r.uid))

  // Only ACTIVE members are considered. A suspended member's wrap still decrypts but they
  // cannot sign in to use it, so wrapping the new generation to them would inflate the
  // coverage count with a copy nobody can reach — the same reasoning as `KeyCustody.active`.
  const remaining = recipients.filter((r) => !revoked.has(r.uid) && r.active)
  const entitled = remaining.filter((r) => r.classes.length > 0)

  const rewrap = entitled.filter((r) => r.hasPublishedKey)
  const stranded = entitled.filter((r) => !r.hasPublishedKey).map((r) => r.uid)

  const coverage: Record<KeyClass, number> = {
    general: rewrap.filter((r) => r.classes.includes('general')).length,
    medical: rewrap.filter((r) => r.classes.includes('medical')).length,
  }

  return {
    refusal: refusalFor(request, { revoked, known, coverage, stranded, acknowledged }),
    rewrap,
    stranded,
    revoked: [...revoked],
    coverage,
  }
}

function refusalFor(
  request: RotationRequest,
  facts: {
    revoked: ReadonlySet<string>
    known: ReadonlySet<string>
    coverage: Readonly<Record<KeyClass, number>>
    stranded: readonly string[]
    acknowledged: ReadonlySet<string>
  },
): KeyRotationRefusal | null {
  // The rotation happens in the operator's own browser, from their own unlocked keys.
  // Rotating yourself out would mean generating a generation and immediately being unable
  // to complete it — and the request reads as though it worked.
  if (facts.revoked.has(request.rotatedBy)) return 'revoking_self'

  // An unrecognised uid is reported rather than skipped. Silently ignoring it would let an
  // operator finish a rotation believing somebody was cut off who was not.
  for (const uid of facts.revoked) if (!facts.known.has(uid)) return 'revoking_unknown_member'

  // A new generation is BOTH keys — one id, one medical pair, one `kid` per envelope. So
  // performing a rotation means holding the new medical private key in your browser, and
  // that must not be a way to obtain a class your roles exclude you from. It is also the
  // practical requirement: an operator who cannot open the outgoing generation cannot
  // re-encrypt anything sealed under it, and the retired key could never be destroyed.
  if (!request.rotatorClasses.includes('general')) return 'rotator_lacks_general'
  if (!request.rotatorClasses.includes('medical')) return 'rotator_lacks_medical'

  // Nobody holding the new generation means everything written after this rotation is
  // unreadable from the moment it is written. General first: without it nothing at all
  // opens, so it is the more useful thing to say.
  if (facts.coverage.general === 0) return 'would_orphan_general'
  if (facts.coverage.medical === 0) return 'would_orphan_medical'

  if (facts.stranded.some((uid) => !facts.acknowledged.has(uid))) return 'would_strand_holders'

  return null
}

/** Why this rotation must not proceed, or null. The same question the server asks. */
export function refuseKeyRotation(
  recipients: readonly RotationRecipient[],
  request: RotationRequest,
): KeyRotationRefusal | null {
  return planKeyRotation(recipients, request).refusal
}

/**
 * Members who would lose access, whatever the operator asked for.
 *
 * Separate from the plan so a screen can name them BEFORE anything is chosen — the
 * acknowledgement is only meaningful if the list was visible first.
 */
export function strandedByRotation(
  recipients: readonly RotationRecipient[],
  revoking: readonly string[],
): readonly string[] {
  const revoked = new Set(revoking)
  return recipients
    .filter((r) => !revoked.has(r.uid) && r.active && r.classes.length > 0 && !r.hasPublishedKey)
    .map((r) => r.uid)
}

// ── Re-encryption, and when the retired key may actually be destroyed ─────────

/**
 * How far re-encryption has moved records off the retired generation.
 *
 * `truncated` is the field that matters. A sweep that stopped at its limit proves nothing
 * about the documents it never reached, and treating `remaining: 0` from a partial sweep
 * as completion is how a key gets destroyed with records still depending on it.
 */
export interface ReencryptionProgress {
  readonly retiredKeyId: string
  readonly currentKeyId: string
  /** Documents examined by the last sweep. */
  readonly scanned: number
  /** Of those, how many still bear the retired generation. */
  readonly remaining: number
  /** True when the sweep hit its limit instead of reaching the end of the data. */
  readonly truncated: boolean
  readonly retiredAt?: string | undefined
  readonly lastSweepAt?: string | undefined
}

export const KEY_DESTRUCTION_REFUSALS = [
  'not_retired',
  'never_swept',
  'sweep_incomplete',
  'records_remain',
] as const

export type KeyDestructionRefusal = (typeof KEY_DESTRUCTION_REFUSALS)[number]

/**
 * Why the retired generation must not be destroyed yet, or null.
 *
 * Every refusal here is the same underlying fact — something still needs this key — and
 * each one is separate because the operator's next action differs: wait for a rotation,
 * run a sweep, finish a sweep, or finish re-encrypting.
 *
 * The default is refusal. Absence of evidence that records remain is not evidence that
 * none do, and this is the one operation in the system with no way back.
 */
export function refuseKeyDestruction(
  progress: ReencryptionProgress,
): KeyDestructionRefusal | null {
  if (progress.retiredKeyId === progress.currentKeyId) return 'not_retired'
  if (!progress.lastSweepAt) return 'never_swept'
  if (progress.truncated) return 'sweep_incomplete'
  if (progress.remaining > 0) return 'records_remain'
  return null
}

export const REVOCATION_REACH = ['future_writes_only', 'past_and_future'] as const
export type RevocationReach = (typeof REVOCATION_REACH)[number]

/**
 * What the rotation has actually taken away from someone who cached the old key.
 *
 * Exists so no screen can state more than is true. Until re-encryption has moved every
 * record, a departed member holding a cached copy of the retired key still reads
 * everything written before the rotation — and 'revoked' on its own implies otherwise.
 */
export function revocationReach(progress: ReencryptionProgress): RevocationReach {
  return refuseKeyDestruction(progress) === null ? 'past_and_future' : 'future_writes_only'
}
