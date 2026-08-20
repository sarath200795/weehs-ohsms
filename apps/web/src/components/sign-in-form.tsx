'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { signIn } from '@/lib/firebase-client'

// ─────────────────────────────────────────────────────────────────────────────
// Sign in.
//
// The ID token from lib/firebase-client is handed straight to /api/auth/session,
// exchanged for an httpOnly cookie, and then dropped — it is never written to
// localStorage, where an XSS could lift it.
//
// The client SDK itself is no longer imported here. It lives behind
// lib/firebase-client, which is the one file per runtime permitted to touch it
// (see no-vendor-sdk-outside-adapters in .dependency-cruiser.cjs).
// ─────────────────────────────────────────────────────────────────────────────

export function SignInForm() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)

    try {
      const idToken = await signIn(email, password)

      const res = await fetch('/api/auth/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken }),
      })

      if (res.ok) {
        // Refresh so the server re-renders with the new cookie in place.
        router.replace('/')
        router.refresh()
        return
      }

      const body = (await res.json().catch(() => ({}))) as { error?: string }
      // These two are genuinely different situations and must not share a message:
      // one means the password was wrong, the other means it was right and nobody
      // has added you to an organization yet.
      setError(
        body.error === 'not_provisioned'
          ? 'Your sign-in worked, but this account has not been added to an organization yet. Ask an administrator to invite you.'
          : 'Could not start a session. Please try again.',
      )
    } catch (caught) {
      setError(messageFor(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="mt-6 space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-md border p-3 text-sm"
          style={{ borderColor: 'var(--color-severity-critical)' }}
        >
          {error}
        </div>
      )}

      <div>
        <label htmlFor="email" className="block text-sm font-medium text-white/80">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1.5 w-full rounded-2xl border border-white/20 bg-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 outline-none transition focus:border-brand-300 focus:ring-2 focus:ring-brand-400/40"
        />
      </div>

      <div>
        <label htmlFor="password" className="block text-sm font-medium text-white/80">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1.5 w-full rounded-2xl border border-white/20 bg-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 outline-none transition focus:border-brand-300 focus:ring-2 focus:ring-brand-400/40"
        />
      </div>

      <button
        type="submit"
        disabled={busy}
        className="btn-primary w-full"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}

/**
 * Map Firebase's error codes to something readable.
 *
 * Wrong-email and wrong-password deliberately share one message. Distinguishing
 * them tells an attacker which addresses are registered, which is an account
 * enumeration oracle — and Firebase's own `auth/invalid-credential` collapses them
 * for the same reason.
 */
function messageFor(caught: unknown): string {
  const code = typeof caught === 'object' && caught !== null && 'code' in caught
    ? String((caught as { code: unknown }).code)
    : ''

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
    case 'auth/invalid-email':
      return 'That email and password combination is not recognised.'
    case 'auth/user-disabled':
      return 'This account has been suspended. Contact an administrator.'
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes and try again.'
    case 'auth/network-request-failed':
      return 'Could not reach the authentication service. Check your connection.'
    default:
      return 'Sign-in failed. Please try again.'
  }
}
