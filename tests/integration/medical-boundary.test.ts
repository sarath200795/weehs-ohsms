// ─────────────────────────────────────────────────────────────────────────────
// The claim the entire encryption layer exists to support:
//
//   A Site Admin can FILE an injury report and cannot READ IT BACK.
//
// Everything else in packages/crypto is machinery in service of that sentence. It has
// been asserted at the unit level; this proves it end to end, with records actually
// stored in Firestore and read back through the same paths the app uses.
//
// The distinction that matters throughout: PERMISSION decides whether you get the row,
// THE KEY decides whether the clinical fields inside it mean anything. A Site Admin has
// the first and not the second, so widening a Firestore rule by accident cannot widen
// what is readable.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_SCHEMAS,
  fieldsRequiringSeal,
  looksSealed,
  validateSealedRecord,
  type ModuleSchema,
} from '@weehs/domain'
import {
  createMemberKeyPair,
  createOrgKeys,
  openDoc,
  sealDoc,
  sealedFieldsOf,
  unwrapForRecipient,
  wrapForRecipient,
  type MemberKeyPair,
  type OrgKeys,
  type SealKeys,
} from '@weehs/crypto'
import { createFirestoreRepository } from '../../packages/adapters-firebase/src/firestore-repository'
import type { Repository } from '@weehs/ports'

const ORG = 'org_medical_test'
const PROJECT = 'demo-weehs-rules'
const COLLECTION = 'injuries'
const CTX = { orgId: ORG, collection: COLLECTION }

const schema = DEFAULT_SCHEMAS.injuries as ModuleSchema
const sealedFields = sealedFieldsOf(schema)

let app: App
let db: Firestore
let repo: Repository

let org: OrgKeys
let medicalOfficer: MemberKeyPair
let siteAdmin: MemberKeyPair

/** What each person's browser ends up holding after unlocking. */
let officerKeys: SealKeys
let siteAdminKeys: SealKeys

beforeAll(async () => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `medical-test-${Date.now()}`)
  db = getFirestore(app)
  repo = createFirestoreRepository(
    { db, now: () => '2026-08-18T09:00:00.000Z' },
    { orgId: ORG, actorUid: 'u_site_admin' },
  )

  org = await createOrgKeys(1_755_000_000_000)
  medicalOfficer = await createMemberKeyPair()
  siteAdmin = await createMemberKeyPair()

  // The ceremony grants an Admin both classes; a Site Admin gets only `general`.
  const officerWraps = await wrapForRecipient(ORG, org, 'u_officer', medicalOfficer.publicJwk, [
    'general',
    'medical',
  ])
  const siteAdminWraps = await wrapForRecipient(ORG, org, 'u_site_admin', siteAdmin.publicJwk, [
    'general',
  ])

  const officerUnwrapped = await unwrapForRecipient(
    ORG,
    officerWraps,
    medicalOfficer.privateJwk,
    org.keyId,
  )
  const siteAdminUnwrapped = await unwrapForRecipient(
    ORG,
    siteAdminWraps,
    siteAdmin.privateJwk,
    org.keyId,
  )

  officerKeys = {
    keyId: org.keyId,
    generalDek: officerUnwrapped.generalDek,
    medicalPublicJwk: org.medicalPublicJwk,
    medicalPrivateJwk: officerUnwrapped.medicalPrivateJwk,
  }
  siteAdminKeys = {
    keyId: org.keyId,
    generalDek: siteAdminUnwrapped.generalDek,
    // The public half is handed to everyone: it is what lets them file a report.
    medicalPublicJwk: org.medicalPublicJwk,
    medicalPrivateJwk: siteAdminUnwrapped.medicalPrivateJwk,
  }
})

afterAll(async () => {
  await deleteApp(app)
})

const injury = () => ({
  personName: 'Ravi Kumar',
  personId: 'E-4471',
  personKind: 'Employee',
  bodyPartCategory: 'Hand / Fingers',
  bodyPartDetail: 'Left ring finger, distal phalanx',
  injuryType: 'Cut / Laceration',
  treatment: 'Cleaned and sutured, three stitches',
  medication: 'Paracetamol 500mg',
  lostDays: 3,
  returnToWorkDate: '2026-08-21',
})

describe('a Site Admin files an injury report', () => {
  let storedId: string

  it('holds no medical private key after unlocking', () => {
    expect(siteAdminKeys.generalDek).not.toBeNull()
    expect(siteAdminKeys.medicalPrivateJwk).toBeNull()
    // But does hold the public half, which is what makes filing possible.
    expect(siteAdminKeys.medicalPublicJwk).not.toBeNull()
  })

  it('can seal the record in their browser', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)

    for (const field of fieldsRequiringSeal(schema)) {
      expect(looksSealed(sealed[field]), field).toBe(true)
    }
  })

  it('the sealed record passes the server-side check', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)
    expect(validateSealedRecord(schema, sealed)).toEqual([])
  })

  it('stores it, with no plaintext reaching the database', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)
    const { id } = await repo.create<Record<string, unknown>>(COLLECTION, sealed)
    storedId = id

    // Read the raw document, bypassing every application layer.
    const raw = await db.doc(`organizations/${ORG}/${COLLECTION}/${id}`).get()
    const serialised = JSON.stringify(raw.data())

    for (const secret of [
      'Ravi Kumar',
      'Left ring finger',
      'sutured',
      'Paracetamol',
      'E-4471',
    ]) {
      expect(serialised, `"${secret}" must not appear in the stored document`).not.toContain(secret)
    }
  })

  it('CANNOT read back the clinical fields it just wrote', async () => {
    // The sentence this whole layer exists for.
    const stored = await repo.get<Record<string, unknown>>(COLLECTION, storedId)
    const { doc, withheld } = await openDoc(stored!, sealedFields, siteAdminKeys, CTX)

    expect('personName' in doc).toBe(false)
    expect('treatment' in doc).toBe(false)
    expect('medication' in doc).toBe(false)
    expect('bodyPartDetail' in doc).toBe(false)
    // The employee id too: on its own a join key, but beside the plaintext metrics it
    // re-identifies the person the record is about.
    expect('personId' in doc).toBe(false)

    expect([...withheld].sort()).toEqual([
      'bodyPartDetail',
      'medication',
      'personId',
      'personName',
      'treatment',
    ])
  })

  it('still sees the fields the safety metrics are computed from', async () => {
    // Withholding these would break LTIFR and severity rate, which is why the split
    // between plaintext and sealed was drawn where it was.
    const stored = await repo.get<Record<string, unknown>>(COLLECTION, storedId)
    const { doc } = await openDoc(stored!, sealedFields, siteAdminKeys, CTX)

    expect(doc.bodyPartCategory).toBe('Hand / Fingers')
    expect(doc.injuryType).toBe('Cut / Laceration')
    expect(doc.lostDays).toBe(3)
    expect(doc.returnToWorkDate).toBe('2026-08-21')
  })
})

describe('a medical key holder reads the same record in full', () => {
  it('recovers every clinical field the Site Admin wrote', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)
    const { id } = await repo.create<Record<string, unknown>>(COLLECTION, sealed)

    const stored = await repo.get<Record<string, unknown>>(COLLECTION, id)
    const { doc, withheld } = await openDoc(stored!, sealedFields, officerKeys, CTX)

    expect(withheld).toEqual([])
    expect(doc.personName).toBe('Ravi Kumar')
    expect(doc.bodyPartDetail).toBe('Left ring finger, distal phalanx')
    expect(doc.treatment).toBe('Cleaned and sutured, three stitches')
    expect(doc.medication).toBe('Paracetamol 500mg')
  })
})

describe('the server refuses clinical data that arrives unsealed', () => {
  // A client bug or a crafted request. Without this the record would be stored in the
  // clear in a system that reports itself as encrypted — the failure nobody notices.
  it('rejects a plaintext personName', () => {
    const errors = validateSealedRecord(schema, {
      ...injury(),
      bodyPartCategory: 'Hand / Fingers',
    })
    expect(errors.map((e) => e.field)).toContain('personName')
  })

  it('rejects a partially sealed record', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)
    const tampered = { ...sealed, medication: 'Paracetamol 500mg' }

    const errors = validateSealedRecord(schema, tampered)
    expect(errors.map((e) => e.field)).toEqual(['medication'])
  })
})

describe('a sealed value cannot be moved to somewhere it would be readable', () => {
  it('refuses to open a value relocated to another field', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)

    // Move the sealed personName into treatment and try to read it as treatment.
    const relocated = { ...sealed, treatment: sealed.personName }
    const { doc, withheld } = await openDoc(relocated, sealedFields, officerKeys, CTX)

    expect(withheld).toContain('treatment')
    expect('treatment' in doc).toBe(false)
    // The genuine field still opens.
    expect(doc.personName).toBe('Ravi Kumar')
  })

  it('refuses to open a record copied into another tenant', async () => {
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)
    const { withheld } = await openDoc(sealed, sealedFields, officerKeys, {
      orgId: 'org_somewhere_else',
      collection: COLLECTION,
    })

    // Every sealed field refuses: the AAD binds them to the org they were written in.
    expect([...withheld].sort()).toEqual([
      'bodyPartDetail',
      'medication',
      'personId',
      'personName',
      'treatment',
    ])
  })
})

describe('losing the medical key loses the data, not the record', () => {
  it('a new key generation cannot open the old records', async () => {
    // What a rotation without re-encryption means, and why plain -> encrypted changes
    // are blocked in assessSchemaChange: the ciphertext is still there and is now noise.
    const sealed = await sealDoc(injury(), sealedFields, siteAdminKeys, CTX)
    const replacement = await createOrgKeys(1_755_000_000_001)

    const { doc, withheld } = await openDoc(
      sealed,
      sealedFields,
      {
        keyId: replacement.keyId,
        generalDek: replacement.generalDek,
        medicalPublicJwk: replacement.medicalPublicJwk,
        medicalPrivateJwk: replacement.medicalPrivateJwk,
      },
      CTX,
    )

    // Nothing sealed survives, but the plaintext metrics do — so the incident is still
    // countable even when its clinical detail is gone.
    expect(withheld.length).toBeGreaterThan(0)
    expect(doc.lostDays).toBe(3)
    expect(doc.bodyPartCategory).toBe('Hand / Fingers')
  })
})
