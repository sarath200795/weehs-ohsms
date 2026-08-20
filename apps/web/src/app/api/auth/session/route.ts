import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { SESSION_COOKIE, SESSION_MAX_AGE_MS } from '@/server/session'
import { getServerAuth } from '@/server/firebase'

// ─────────────────────────────────────────────────────────────────────────────
// POST   /api/auth/session — exchange an ID token for a session cookie
// DELETE /api/auth/session — sign out
// ─────────────────────────────────────────────────────────────────────────────

export async function POST(request: Request) {
  const { idToken } = (await request.json().catch(() => ({}))) as { idToken?: unknown }

  if (typeof idToken !== 'string' || idToken === '') {
    return NextResponse.json({ error: 'missing_id_token' }, { status: 400 })
  }

  const { provider } = getServerAuth()

  // Verify BEFORE minting. createSessionCookie would reject a forged token anyway,
  // but verifying first lets us distinguish "not signed in" (401) from "signed in
  // but not provisioned into an org" (403) — which are different problems with
  // different fixes, and a single 401 for both sends the user to re-enter a
  // password that was never wrong.
  const principal = await provider.verify(idToken)
  if (!principal) {
    // A null principal has two very different causes. Tell them apart: the token
    // may be genuine but carry no org membership yet, in which case asking the user
    // to re-enter a password that was never wrong is the wrong answer.
    try {
      if (await provider.isTokenValid(idToken)) {
        return NextResponse.json({ error: 'not_provisioned' }, { status: 403 })
      }
      return NextResponse.json({ error: 'invalid_token' }, { status: 401 })
    } catch {
      return NextResponse.json({ error: 'invalid_token' }, { status: 401 })
    }
  }

  const cookie = await provider.createSession(idToken, SESSION_MAX_AGE_MS)

  const store = await cookies()
  store.set(SESSION_COOKIE, cookie, {
    httpOnly: true,
    // Unreadable by script, so an XSS cannot lift the session — the reason this
    // is a cookie and not a token in localStorage.
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(SESSION_MAX_AGE_MS / 1000),
  })

  return NextResponse.json({ uid: principal.uid, orgId: principal.orgId })
}

export async function DELETE() {
  const store = await cookies()
  const existing = store.get(SESSION_COOKIE)?.value

  // Revoke server-side as well as clearing the cookie. Clearing alone leaves the
  // session valid for anyone who captured the cookie — signing out on a shared
  // machine has to actually end the session, not just forget it locally.
  if (existing) {
    const { provider, directory } = getServerAuth()
    // subjectOfSession accepts an already-revoked cookie on purpose: somebody signing
    // out whose tokens were revoked elsewhere still needs their remaining sessions
    // ended, and refusing would leave those alive.
    const uid = await provider.subjectOfSession(existing)
    if (uid) await directory.revokeTokens(uid)
  }

  store.delete(SESSION_COOKIE)
  return NextResponse.json({ ok: true })
}
