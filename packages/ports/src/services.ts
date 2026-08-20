// ─────────────────────────────────────────────────────────────────────────────
// The remaining infrastructure ports. Same rule as the repository: these are
// interfaces the application speaks, and only `adapters-firebase` implements
// them against a vendor SDK.
// ─────────────────────────────────────────────────────────────────────────────

import type { KeyClass, Principal, RoleAssignment } from '@weehs/domain'

/**
 * Verifies a bearer token and resolves it to a principal.
 *
 * Returns null for an absent or invalid token rather than throwing: "not signed
 * in" is an ordinary outcome on a public route, not an exceptional one.
 */
export interface AuthProvider {
  /** Verify a short-lived ID token, as sent by a client SDK immediately after sign-in. */
  verify(token: string): Promise<Principal | null>

  /**
   * Exchange a fresh ID token for a long-lived session cookie.
   *
   * ── Why a session cookie rather than the ID token ────────────────────────────
   *
   * An ID token lives an hour and is held in JavaScript, which means server
   * rendering cannot see it: the first request for a page carries no credential, so
   * every authenticated page would have to render empty and then fill in on the
   * client. That is slower, flickers, and leaks the shape of the app to anyone not
   * signed in.
   *
   * A session cookie is set httpOnly by the server, so it arrives with the very
   * first request and is unreadable by script — which also removes the XSS-steals-
   * the-token class of attack that storing a token in localStorage invites.
   */
  createSession(idToken: string, expiresInMs: number): Promise<string>

  /**
   * Verify a session cookie.
   *
   * Separate from `verify` because the two are different credentials with
   * different verification paths, and conflating them is how an implementation
   * ends up accepting one where it meant the other.
   */
  verifySession(cookie: string): Promise<Principal | null>

  /**
   * Refresh the claims cached in the token. Called when a membership changes,
   * because otherwise a revoked role stays live until the token expires.
   */
  invalidateClaims(uid: string): Promise<void>

  /**
   * Whether this ID token is genuine, regardless of whether it maps to a member.
   *
   * Exists because `verify` returns null for two different situations that need
   * different answers: a forged or expired token (401, sign in again) and a real token
   * belonging to somebody who has not been provisioned into an org yet (403, ask an
   * admin). Collapsing them sends a user to re-enter a password that was never wrong.
   */
  isTokenValid(idToken: string): Promise<boolean>

  /**
   * The uid inside a session cookie, WITHOUT requiring it to still be live.
   *
   * For sign-out. `verifySession` rejects a revoked cookie, which is right for a
   * request path and wrong here: somebody signing out with an already-revoked cookie
   * still needs their remaining tokens revoked, and refusing would leave them behind.
   */
  subjectOfSession(cookie: string): Promise<string | null>
}

export interface StoredBlob {
  readonly key: string
  readonly size: number
  readonly contentType: string
}

/**
 * Object storage for attachments.
 *
 * The interface only ever accepts and returns CIPHERTEXT. There is deliberately
 * no `put(plaintext)`: encryption happens in the browser before the bytes reach
 * this port, so a mistake here cannot write a plaintext photograph into a
 * bucket. The reference found exactly that bug in production — an inline base64
 * fallback path that both backfill jobs skipped, leaving a photo in the clear
 * while reporting success.
 */
export interface BlobStore {
  putEncrypted(key: string, ciphertext: Uint8Array, contentType: string): Promise<StoredBlob>
  getEncrypted(key: string): Promise<Uint8Array | null>
  /** Short-lived URL for a client to fetch ciphertext it will decrypt itself. */
  signedUrl(key: string, ttlSeconds: number): Promise<string>
  delete(key: string): Promise<void>
}

/**
 * A data-encryption key wrapped to one recipient's public key.
 *
 * `wrapped` is opaque here. It is produced in the browser and stored as-is; no
 * server-side code path can interpret it.
 */
export interface WrappedKey {
  readonly keyId: string
  readonly keyClass: KeyClass
  readonly recipientUid: string
  /** Ciphertext of the DEK under the recipient's public key. */
  readonly wrapped: string
  readonly alg: string
  readonly createdAt: number
}

/**
 * Storage for wrapped data-encryption keys.
 *
 * ── There is deliberately no `unwrap` on this port ───────────────────────────
 *
 * An earlier draft had `unwrap(keyClass, wrapped, privateKey: CryptoKey)`, and
 * the type error that exposed — `CryptoKey` is a browser type, unavailable in the
 * server's lib — was pointing at a design mistake rather than a missing lib
 * entry.
 *
 * The server has no private key and must never have one: that is the whole
 * property the encryption design buys. Unwrapping happens in the browser, in
 * packages/crypto, against a key derived from the user's passphrase. Putting
 * `unwrap` on a port the server implements would have made "the server cannot
 * decrypt" a comment rather than a fact, and the first implementer who needed a
 * server-side report would have been invited to hold a private key to satisfy the
 * interface.
 *
 * So this port only moves opaque blobs. The absence of a method is the control.
 */
export interface KeyStore {
  /** Persist a wrap produced client-side during a key ceremony. */
  putWrap(wrap: WrappedKey): Promise<void>

  /** Every wrap addressed to a user — useless without their private key. */
  wrapsFor(uid: string): Promise<readonly WrappedKey[]>

  /**
   * Remove a member's wraps.
   *
   * Only the first half of revocation. If the member ever held the DEK it may be
   * cached, so the class must also be rotated and re-wrapped to the remaining
   * members; deleting a wrap alone is not revocation.
   */
  removeWrapsFor(uid: string): Promise<void>
}

/**
 * Time, injected.
 *
 * Every timestamp and every id passes through here so that tests are
 * deterministic and so that "overdue" can be evaluated against a fixed date.
 * Reading the clock directly in domain logic is what makes date-boundary bugs
 * untestable.
 */
export interface Clock {
  now(): number
  /** `YYYY-MM-DD` in the org's reporting timezone, not the server's. */
  today(timeZone: string): string
}

export interface DomainEvent {
  readonly type: string
  readonly orgId: string
  readonly actorUid: string
  readonly at: number
  readonly payload: Readonly<Record<string, unknown>>
}

/** Fire-and-forget notification/side-effect dispatch. */
export interface EventBus {
  publish(event: DomainEvent): Promise<void>
}

/**
 * The append-only audit trail.
 *
 * A separate port from `Repository` on purpose: an audit entry must not be
 * updatable or deletable, and giving it the generic repository interface would
 * hand every caller an `update` and a `softDelete` it must never use.
 */
export interface AuditLog {
  append(event: DomainEvent): Promise<void>
}

/** Everything a request handler needs, assembled once per request. */
export interface Services {
  readonly auth: AuthProvider
  readonly blobs: BlobStore
  readonly keys: KeyStore
  readonly clock: Clock
  readonly events: EventBus
  readonly audit: AuditLog
}

/**
 * Provisioning operations on the user directory.
 *
 * ── Why this is a SEPARATE port from AuthProvider ────────────────────────────
 *
 * Deliberately not methods on `AuthProvider`. That one is constructed on every
 * request path, and a request handler holding `createUser` or `setMemberClaims` is a
 * request handler that could mint an account or escalate its own caller's claims. The
 * split means those operations are only reachable where a provisioning dependency was
 * deliberately wired in.
 *
 * It exists at all so the web app never imports an auth SDK. Before it, the invite and
 * role-assignment paths called `getAuth()` directly — which is exactly the seam
 * violation `no-vendor-sdk-outside-adapters` was written to catch, and did not, because
 * that rule was silently inert.
 */
export interface UserDirectory {
  /** The uid for this email, or null when nobody has that address yet. */
  findByEmail(email: string): Promise<{ uid: string } | null>

  /** Create an unverified account. Used by invite, which then assigns roles. */
  createUser(email: string): Promise<{ uid: string }>

  /**
   * Write a member's scope claims and invalidate their existing tokens.
   *
   * Both halves, in that order. Revoking first would leave a window in which the
   * member holds no valid token and no new claims to mint one from.
   */
  setMemberClaims(
    uid: string,
    orgId: string,
    assignments: readonly RoleAssignment[],
    version: number,
  ): Promise<void>

  /** Force re-authentication without changing claims. Used when suspending. */
  revokeTokens(uid: string): Promise<void>
}
