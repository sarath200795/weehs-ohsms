// ─────────────────────────────────────────────────────────────────────────────
// The AuthProvider port, over Firebase Auth.
// ─────────────────────────────────────────────────────────────────────────────

import type { Auth } from 'firebase-admin/auth'
import type { AuthProvider, UserDirectory } from '@weehs/ports'
import type { Principal, RoleAssignment } from '@weehs/domain'
import { buildClaims, principalFromClaims } from './claims'

export interface AuthProviderDeps {
  readonly auth: Auth
}

export function createAuthProvider({ auth }: AuthProviderDeps): AuthProvider {
  return {
    /**
     * Verify a bearer token.
     *
     * `checkRevoked: true` costs a lookup against the user record but closes the
     * window where a disabled account keeps working until its token expires. For
     * a system where revoking someone's access is a safety control — a contractor
     * removed from site, an employee who left — that window is not acceptable, and
     * an hour of stale authority is worth more than the lookup costs.
     */
    async verify(token: string): Promise<Principal | null> {
      if (!token) return null
      try {
        const decoded = await auth.verifyIdToken(token, true)
        return principalFromClaims(decoded.uid, decoded as unknown as Record<string, unknown>)
      } catch {
        // An invalid, expired or revoked token is an ordinary outcome on a public
        // route, not an exceptional one. The port returns null for all three so a
        // caller cannot accidentally treat "signed out" as a server error.
        return null
      }
    },

    /**
     * Mint a session cookie from a freshly-issued ID token.
     *
     * Firebase refuses to mint a session from an ID token older than five minutes,
     * which is a useful constraint rather than an obstacle: it means a stolen ID
     * token cannot be traded for a long-lived session hours later.
     */
    async createSession(idToken: string, expiresInMs: number): Promise<string> {
      return auth.createSessionCookie(idToken, { expiresIn: expiresInMs })
    },

    /**
     * Verify a session cookie.
     *
     * `checkRevoked: true` for the same reason as `verify`: a session cookie
     * outlives an ID token by design, so without the revocation check a suspended
     * member would keep working for as long as the cookie lasts — days, not an
     * hour. For a system where withdrawing access is a safety control, that is the
     * difference between a control and a suggestion.
     */
    async verifySession(cookie: string): Promise<Principal | null> {
      if (!cookie) return null
      try {
        const decoded = await auth.verifySessionCookie(cookie, true)
        return principalFromClaims(decoded.uid, decoded as unknown as Record<string, unknown>)
      } catch {
        return null
      }
    },

    /**
     * Force the caller's next token to carry fresh claims.
     *
     * `revokeRefreshTokens` is the part that matters. Rewriting custom claims
     * alone leaves the existing token valid with its OLD claims until it expires,
     * so a demoted admin would keep admin authority for up to an hour. Revoking
     * makes `verifyIdToken(..., true)` above reject it immediately.
     */
    async invalidateClaims(uid: string): Promise<void> {
      await auth.revokeRefreshTokens(uid)
    },

    async isTokenValid(idToken: string): Promise<boolean> {
      // Same verification as `verify`, without the claims lookup. The caller wants to
      // know whether the credential is real, not whether it maps to a member.
      try {
        await auth.verifyIdToken(idToken, true)
        return true
      } catch {
        return false
      }
    },

    async subjectOfSession(cookie: string): Promise<string | null> {
      try {
        // checkRevoked: false, deliberately. This is the sign-out path, and a member
        // whose tokens were already revoked still has to be able to sign out — refusing
        // would leave their remaining sessions alive.
        const decoded = await auth.verifySessionCookie(cookie, false)
        return decoded.sub
      } catch {
        return null
      }
    },
  }
}

/**
 * Write a member's role grants into their token claims.
 *
 * Separate from the port because it is a provisioning operation, not something a
 * request handler does — and keeping it off `AuthProvider` means no request path
 * has a method available that could escalate its own caller.
 */
export async function setMemberClaims(
  auth: Auth,
  uid: string,
  orgId: string,
  assignments: readonly RoleAssignment[],
  version: number,
): Promise<void> {
  await auth.setCustomUserClaims(uid, { ...buildClaims(orgId, assignments, version) })
  // Order matters: claims first, then revoke. Revoking first would leave a gap
  // where the member has no valid token and no new claims to mint one from.
  await auth.revokeRefreshTokens(uid)
}

/**
 * The UserDirectory port, over Firebase Auth.
 *
 * Constructed separately from `createAuthProvider` and wired only where provisioning is
 * genuinely performed, so a request handler cannot reach `createUser` or
 * `setMemberClaims`. That separation is the point — see the port's own comment.
 */
export function createUserDirectory({ auth }: AuthProviderDeps): UserDirectory {
  return {
    async findByEmail(email: string): Promise<{ uid: string } | null> {
      // A missing user is an ordinary answer here, not an error: invite calls this to
      // decide between re-inviting an existing account and creating a new one.
      const user = await auth.getUserByEmail(email).catch(() => null)
      return user ? { uid: user.uid } : null
    },

    async createUser(email: string): Promise<{ uid: string }> {
      // `emailVerified: false` deliberately. An invite does not prove the address
      // works; the member proves that by signing in.
      const user = await auth.createUser({ email, emailVerified: false })
      return { uid: user.uid }
    },

    async setMemberClaims(uid, orgId, assignments, version): Promise<void> {
      await setMemberClaims(auth, uid, orgId, assignments, version)
    },

    async revokeTokens(uid: string): Promise<void> {
      await auth.revokeRefreshTokens(uid)
    },
  }
}
