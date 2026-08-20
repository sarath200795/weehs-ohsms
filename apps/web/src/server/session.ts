import { cookies, headers } from 'next/headers'
import type { Principal } from '@weehs/domain'
import { getServerAuth } from './firebase'

// ─────────────────────────────────────────────────────────────────────────────
// Who is calling.
//
// Resolution order:
//
//   1. The session cookie — the normal path. httpOnly, set by
//      /api/auth/session, present on the very first request so pages render
//      server-side already knowing who you are.
//   2. A bearer ID token — for API clients and scripts with no cookie jar.
//
// There is no third path. A DEV_PRINCIPAL stand-in lived here while Sites was
// built ahead of Users & Roles, and it has been removed now that real sign-in is
// verified. It is worth recording why it went rather than being left behind a
// flag: a stub identity that reaches a deployed build hands every anonymous
// visitor an admin principal, and the guards protecting it (NODE_ENV checks, an
// explicit env var, a loud log) are all things a future change can defeat.
// Deleting it is the only version that cannot be defeated.
//
// If a principal is needed for local work, sign in as one — `npm run seed:admin`
// creates real accounts in the Auth emulator.
// ─────────────────────────────────────────────────────────────────────────────

export const SESSION_COOKIE = '__session'

/**
 * Five days.
 *
 * Long enough that a safety officer doing weekly inspection rounds is not
 * re-authenticating constantly, short enough that a forgotten session on a shared
 * site terminal expires within the week. Revocation does not wait for expiry —
 * verifySession checks it on every request.
 */
export const SESSION_MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000

const BEARER = /^Bearer\s+(.+)$/i

function provider() {
  return getServerAuth().provider
}

async function fromSessionCookie(): Promise<Principal | null> {
  const store = await cookies()
  const cookie = store.get(SESSION_COOKIE)?.value
  if (!cookie) return null
  return provider().verifySession(cookie)
}

async function fromBearerToken(): Promise<Principal | null> {
  const headerList = await headers()
  const authorization = headerList.get('authorization')
  if (!authorization) return null

  const match = BEARER.exec(authorization)
  const token = match?.[1]
  if (!token) return null

  return provider().verify(token)
}

/** The caller, or null when nobody is signed in. */
export async function getPrincipal(): Promise<Principal | null> {
  return (await fromSessionCookie()) ?? (await fromBearerToken())
}

/**
 * The caller, or a thrown error.
 *
 * Throws rather than returning null so a caller cannot forget the null check and
 * proceed with `undefined` as an orgId — which in a multi-tenant query is a
 * cross-tenant read.
 */
export async function requirePrincipal(): Promise<Principal> {
  const principal = await getPrincipal()
  if (!principal) throw new UnauthenticatedError()
  return principal
}

export class UnauthenticatedError extends Error {
  readonly status = 401
  constructor() {
    super('Not signed in')
    this.name = 'UnauthenticatedError'
  }
}

export class ForbiddenError extends Error {
  readonly status = 403
  constructor(reason: string) {
    super(`Missing permission: ${reason}`)
    this.name = 'ForbiddenError'
  }
}
