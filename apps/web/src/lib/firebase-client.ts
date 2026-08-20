'use client'

import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app'
import {
  connectAuthEmulator,
  getAuth,
  signInWithEmailAndPassword,
  type Auth,
} from 'firebase/auth'

// ─────────────────────────────────────────────────────────────────────────────
// The client SDK, used for ONE thing: signing in.
//
// The client never reads or writes Firestore. Every read and write in this app
// goes through server route handlers and the Admin SDK, which is what gives one
// place to enforce authorization, one place to write the audit trail, and no
// dependence on security rules as the authorization mechanism (see
// packages/ports/src/repository.ts).
//
// So this file exists to obtain an ID token and hand it straight to
// /api/auth/session, which exchanges it for an httpOnly cookie. After that the
// token is not needed and is not stored anywhere script can reach.
// ─────────────────────────────────────────────────────────────────────────────

function config() {
  return {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? 'demo-api-key',
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? 'localhost',
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? 'demo-weehs',
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? 'demo-app-id',
  }
}

function clientApp(): FirebaseApp {
  return getApps().length > 0 ? getApp() : initializeApp(config())
}

let emulatorConnected = false

export function clientAuth(): Auth {
  const auth = getAuth(clientApp())

  // Guarded because connectAuthEmulator throws if called twice on one instance,
  // and Next's dev-time module reloading will call this repeatedly.
  if (!emulatorConnected && process.env.NEXT_PUBLIC_USE_EMULATORS === 'true') {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
    emulatorConnected = true
  }

  return auth
}

/**
 * Sign in and return a fresh ID token.
 *
 * Returns the token rather than the SDK's UserCredential so that no caller needs
 * the SDK's types, and therefore no caller needs the SDK import. SignInForm used
 * to call `signInWithEmailAndPassword` itself, which put a second file inside the
 * seam for the sake of one function call.
 *
 * The token is returned, not stored. Its only destination is /api/auth/session,
 * which exchanges it for the httpOnly cookie; after that it is dropped.
 */
export async function signIn(email: string, password: string): Promise<string> {
  const credential = await signInWithEmailAndPassword(clientAuth(), email, password)
  return credential.user.getIdToken()
}
