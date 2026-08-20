import { getApps, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { createAuthProvider, createUserDirectory } from '@weehs/adapters-firebase'
import type { AuthProvider, UserDirectory } from '@weehs/ports'

// ─────────────────────────────────────────────────────────────────────────────
// Admin SDK, initialised once per server process.
//
// Next.js reloads modules on every edit in development, so a naive
// `initializeApp()` throws "app already exists" after the first save. Reusing the
// existing app makes the dev loop survive edits.
// ─────────────────────────────────────────────────────────────────────────────

let cachedAuth: { provider: AuthProvider; directory: UserDirectory } | null = null
let cached: { app: App; db: Firestore } | null = null

export function getServerFirebase(): { app: App; db: Firestore } {
  if (cached) return cached

  const projectId = process.env['NEXT_PUBLIC_FIREBASE_PROJECT_ID'] ?? 'demo-weehs'
  const app = getApps()[0] ?? initializeApp({ projectId })
  const db = getFirestore(app)

  // Ignoring undefined properties matters for `exactOptionalPropertyTypes`: a
  // patch built with an absent optional field would otherwise be rejected by the
  // SDK rather than simply omitting the field.
  try {
    db.settings({ ignoreUndefinedProperties: true })
  } catch {
    // settings() throws if called twice on the same instance; harmless here
    // because the first call already applied.
  }

  cached = { app, db }
  return cached
}

/**
 * The auth surfaces, constructed here so nothing else in the app imports an SDK.
 *
 * ── Why this file is the one permitted exception ──────────────────────────────
 *
 * Something has to construct the vendor client, and confining that to a single
 * composition root IS the seam — the point of `no-vendor-sdk-outside-adapters` is that
 * no module with business logic in it reaches for a datastore, not that the word
 * "firebase" appears nowhere.
 *
 * It is exempted explicitly in `.dependency-cruiser.cjs` rather than by accident. Until
 * recently the whole rule was inert, and `server/session.ts`, `server/members.ts` and
 * the session route had all quietly grown their own `getAuth()` imports — which is what
 * an unenforced architectural boundary looks like after a few weeks.
 */
export function getServerAuth(): { provider: AuthProvider; directory: UserDirectory } {
  if (cachedAuth) return cachedAuth

  const auth = getAuth(getServerFirebase().app)
  cachedAuth = {
    provider: createAuthProvider({ auth }),
    // Provisioning is deliberately a separate object from the request-path provider,
    // so a handler that only needs to verify a cookie cannot also mint an account.
    directory: createUserDirectory({ auth }),
  }
  return cachedAuth
}
