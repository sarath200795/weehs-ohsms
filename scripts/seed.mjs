#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Seed a demo estate into the Firestore emulator.
//
// Deliberately spans both scope axes so the authorization model can be exercised
// by hand, not just by tests: sites in the same region under different entities,
// and the same entity across different regions. Without that shape a Region Admin
// and an Entity Admin look identical when you click around.
//
// Emulator only. It refuses to run against a real project — a seed script that can
// reach production is how a customer's site register acquires a "Koramangala
// Centre" it did not have.
// ─────────────────────────────────────────────────────────────────────────────

import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080'
if (!process.env.FIRESTORE_EMULATOR_HOST) process.env.FIRESTORE_EMULATOR_HOST = EMULATOR

if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(EMULATOR)) {
  console.error(
    `seed: refusing to run — FIRESTORE_EMULATOR_HOST is "${EMULATOR}", which is not local.\n` +
      `This script writes demo data and must never reach a real project.`,
  )
  process.exit(1)
}

const ORG = process.env.WEEHS_ORG ?? 'org_demo'
const PROJECT = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? 'demo-weehs'
const NOW = new Date().toISOString()

const app = initializeApp({ projectId: PROJECT })
const db = getFirestore(app)

const base = {
  orgId: ORG,
  schemaVersion: 1,
  createdAt: NOW,
  createdBy: 'seed',
  updatedAt: NOW,
  updatedBy: 'seed',
  deletedAt: null,
  timeZone: 'Asia/Kolkata',
  status: 'active',
}

/** code, name, region, entity, address, lat, lng */
const SITES = [
  ['BLR-001', 'Koramangala Centre', 'South', 'COCO', '80 Feet Road, Koramangala, Bengaluru', 12.9352, 77.6245],
  ['BLR-002', 'Indiranagar Studio', 'South', 'FOFO', '100 Feet Road, Indiranagar, Bengaluru', 12.9784, 77.6408],
  ['BLR-003', 'Whitefield Hub', 'South', 'Fitso', 'ITPL Main Road, Whitefield, Bengaluru', 12.9698, 77.75],
  ['DEL-001', 'Connaught Place', 'North', 'COCO', 'Block A, Connaught Place, New Delhi', 28.6315, 77.2167],
  ['DEL-002', 'Saket Centre', 'North', 'FOCO', 'District Centre, Saket, New Delhi', 28.5245, 77.2066],
  ['GUR-001', 'Cyber City', 'North', 'COCO', 'DLF Cyber City, Gurugram', 28.4949, 77.0895],
  ['MUM-001', 'Andheri West', 'West', 'FOFO', 'Lokhandwala Complex, Andheri West, Mumbai', 19.1364, 72.8296],
  ['MUM-002', 'Lower Parel', 'West', 'EBO', 'Senapati Bapat Marg, Lower Parel, Mumbai', 19.0044, 72.8296],
  ['PUN-001', 'Koregaon Park', 'West', 'Marketplace', 'North Main Road, Koregaon Park, Pune', 18.5362, 73.8939],
  ['KOL-001', 'Salt Lake Sector V', 'East', 'COCO', 'Sector V, Salt Lake, Kolkata', 22.5697, 88.4324],
  ['KOL-002', 'Park Street', 'East', 'Pilate', 'Park Street, Kolkata', 22.5535, 88.3533],
  // Deliberately unlocated: exercises the map's "no coordinates" path and the
  // register's em-dash cell, both of which are easy to get wrong when every
  // fixture is fully populated.
  ['HYD-001', 'Gachibowli Annexe', 'South', 'FOCO', 'Gachibowli, Hyderabad', null, null],
  ['CHN-001', 'T Nagar Centre', 'South', 'FOFO', 'Theagaraya Road, T Nagar, Chennai', null, null],
]

const batch = db.batch()
for (const [code, name, region, entity, address, lat, lng] of SITES) {
  const ref = db.doc(`organizations/${ORG}/sites/${code}`)
  batch.set(ref, {
    ...base,
    code,
    name,
    region,
    entity,
    address,
    siteId: code,
    location: lat === null || lng === null ? null : { lat, lng },
  })
}
await batch.commit()

const regions = [...new Set(SITES.map((s) => s[2]))].sort()
const entities = [...new Set(SITES.map((s) => s[3]))].sort()
const located = SITES.filter((s) => s[5] !== null).length

console.log(`seed: wrote ${SITES.length} sites into organizations/${ORG}/sites`)
console.log(`      ${located} located, ${SITES.length - located} without coordinates`)
console.log(`      regions:  ${regions.join(', ')}`)
console.log(`      entities: ${entities.join(', ')}`)
console.log('')
console.log('Then create sign-in accounts with: npm run seed:admin')
