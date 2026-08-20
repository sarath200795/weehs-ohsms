#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Create the first Admin so real sign-in can be exercised.
//
// This is the bootstrap problem every access-controlled system has: user
// management is Admin-gated, so the first Admin cannot be created through the
// app. It has to come from outside, and the honest place for that is a script
// that visibly refuses to run against anything but an emulator.
//
// In production the equivalent step is a one-time provisioning task run by
// whoever owns the project — not a route in the app, which would be a permanent
// unauthenticated path to org-wide authority.
// ─────────────────────────────────────────────────────────────────────────────

import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080'
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099'
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE
process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH

const local = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
if (!local.test(FIRESTORE) || !local.test(AUTH)) {
  console.error(
    `seed-admin: refusing to run — emulator hosts are "${FIRESTORE}" / "${AUTH}", not local.\n` +
      `This script mints org-wide authority and must never touch a real project.`,
  )
  process.exit(1)
}

const ORG = process.env.WEEHS_ORG ?? 'org_demo'
const PROJECT = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? 'demo-weehs'
const EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@weehs.test'
const PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'weehs-dev-password'

const app = initializeApp({ projectId: PROJECT })
const auth = getAuth(app)
const db = getFirestore(app)
const now = new Date().toISOString()

/** Create or reset the Auth user, so re-running the script is idempotent. */
async function upsertUser(email, password, displayName) {
  const existing = await auth.getUserByEmail(email).catch(() => null)
  if (existing) {
    await auth.updateUser(existing.uid, { password, displayName, disabled: false })
    return existing.uid
  }
  const created = await auth.createUser({ email, password, displayName, emailVerified: true })
  return created.uid
}

async function seedMember(email, password, displayName, assignments, medical) {
  const uid = await upsertUser(email, password, displayName)

  // Scope summary denormalised for the Firestore read rule on /members, which
  // cannot walk an assignments array (see server/members.ts scopeSummary).
  const region = assignments.find((a) => a.role === 'region_admin')?.scopeId ?? ''
  const entity = assignments.find((a) => a.role === 'entity_admin')?.scopeId ?? ''

  await db.doc(`organizations/${ORG}/members/${uid}`).set({
    orgId: ORG,
    uid,
    email,
    displayName,
    assignments,
    status: 'active',
    claimsVersion: 1,
    invitedBy: null,
    lastSignInAt: null,
    siteId: null,
    scopeRegion: region,
    scopeEntity: entity,
    schemaVersion: 1,
    createdAt: now,
    createdBy: 'seed-admin',
    updatedAt: now,
    updatedBy: 'seed-admin',
    deletedAt: null,
  })

  await auth.setCustomUserClaims(uid, {
    orgId: ORG,
    grants: assignments.map((a) => `${a.role}:${a.scopeId ?? '*'}`),
    med: medical,
    v: 1,
  })

  return uid
}

// A second Admin so the last-admin protection can be exercised without locking
// the demo org, and a Region Admin to demonstrate the assignment rules.
const seeded = [
  {
    email: EMAIL,
    password: PASSWORD,
    name: 'Demo Admin',
    assignments: [{ role: 'admin', scopeId: null }],
    med: true,
  },
  {
    email: 'admin2@weehs.test',
    password: PASSWORD,
    name: 'Second Admin',
    assignments: [{ role: 'admin', scopeId: null }],
    med: true,
  },
  {
    email: 'north@weehs.test',
    password: PASSWORD,
    name: 'North Region Admin',
    assignments: [{ role: 'region_admin', scopeId: 'North' }],
    med: true,
  },
  {
    email: 'site@weehs.test',
    password: PASSWORD,
    name: 'Koramangala Site Admin',
    assignments: [{ role: 'site_admin', scopeId: 'BLR-001' }],
    med: false,
  },
]

for (const s of seeded) {
  const uid = await seedMember(s.email, s.password, s.name, s.assignments, s.med)
  const grants = s.assignments.map((a) => `${a.role}:${a.scopeId ?? '*'}`).join(', ')
  console.log(`  ${s.email.padEnd(22)} ${uid.slice(0, 12).padEnd(14)} ${grants}`)
}

console.log('')
console.log(`seed-admin: ${seeded.length} members in organizations/${ORG}/members`)
console.log(`            password for all: ${PASSWORD}`)
console.log('')
console.log('Sign in at http://localhost:3000/sign-in')
