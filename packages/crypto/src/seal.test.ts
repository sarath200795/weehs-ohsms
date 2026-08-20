import { beforeAll, describe, expect, it } from 'vitest'
import {
  MissingSealKey,
  cloneForEdit,
  leafRefs,
  openDoc,
  sealDoc,
  sealedFieldsOf,
  type SealKeys,
  type SealedField,
} from './seal'
import { createOrgKeys, type OrgKeys } from './keyring'
import { isSealed } from './envelope'

const CTX = { orgId: 'org_acme', collection: 'injuries' }

const FIELDS: SealedField[] = [
  { path: 'personName', keyClass: 'medical' },
  { path: 'treatment', keyClass: 'medical' },
  { path: 'narrative', keyClass: 'general' },
  { path: 'capa[].owner', keyClass: 'general' },
  { path: 'horizontal.details', keyClass: 'general' },
]

let org: OrgKeys
let full: SealKeys
let generalOnly: SealKeys
let writerOnly: SealKeys

beforeAll(async () => {
  org = await createOrgKeys(1_755_000_000_000)

  full = {
    keyId: org.keyId,
    generalDek: org.generalDek,
    medicalPublicJwk: org.medicalPublicJwk,
    medicalPrivateJwk: org.medicalPrivateJwk,
  }
  // What a Site Admin holds: can seal medical (public half), cannot open it.
  writerOnly = {
    keyId: org.keyId,
    generalDek: org.generalDek,
    medicalPublicJwk: org.medicalPublicJwk,
    medicalPrivateJwk: null,
  }
  // What an auditor holds: general only, no medical at all.
  generalOnly = {
    keyId: org.keyId,
    generalDek: org.generalDek,
    medicalPublicJwk: null,
    medicalPrivateJwk: null,
  }
})

const record = () => ({
  id: 'inj_1',
  bodyPartCategory: 'Hand / Fingers',
  lostDays: 3,
  personName: 'Ravi Kumar',
  treatment: 'Sutured 3cm laceration',
  narrative: 'Caught hand in the guard',
  capa: [
    { id: 'a1', owner: 'A Kumar', status: 'open' },
    { id: 'a2', owner: 'B Singh', status: 'done' },
  ],
  horizontal: { details: 'Shared with all sites', reviewed: true },
})

describe('the policy is derived from the schema', () => {
  it('picks up both encrypted classes and ignores plain fields', () => {
    const fields = sealedFieldsOf({
      fields: [
        { key: 'a', sensitivity: 'plain' },
        { key: 'b', sensitivity: 'encrypted:general' },
        { key: 'c', sensitivity: 'encrypted:medical' },
      ],
    })
    expect(fields).toEqual([
      { path: 'b', keyClass: 'general' },
      { path: 'c', keyClass: 'medical' },
    ])
  })

  it('yields nothing when no field is sensitive', () => {
    expect(sealedFieldsOf({ fields: [{ key: 'a', sensitivity: 'plain' }] })).toEqual([])
  })
})

describe('sealDoc', () => {
  it('seals sensitive fields and leaves plain ones alone', async () => {
    const sealed = await sealDoc(record(), FIELDS, full, CTX)

    expect(isSealed(sealed.personName)).toBe(true)
    expect(isSealed(sealed.treatment)).toBe(true)
    expect(isSealed(sealed.narrative)).toBe(true)
    // Plain fields untouched — these are what Analytics groups by.
    expect(sealed.bodyPartCategory).toBe('Hand / Fingers')
    expect(sealed.lostDays).toBe(3)
    expect(sealed.id).toBe('inj_1')
  })

  it('contains none of the plaintext', async () => {
    const sealed = await sealDoc(record(), FIELDS, full, CTX)
    const serialised = JSON.stringify(sealed)
    for (const secret of ['Ravi', 'Kumar', 'Sutured', 'laceration', 'guard']) {
      expect(serialised).not.toContain(secret)
    }
  })

  it('seals every element of an array path', async () => {
    const sealed = (await sealDoc(record(), FIELDS, full, CTX)) as unknown as {
      capa: Array<{ owner: string; status: string; id: string }>
    }
    expect(sealed.capa).toHaveLength(2)
    expect(isSealed(sealed.capa[0]!.owner)).toBe(true)
    expect(isSealed(sealed.capa[1]!.owner)).toBe(true)
    // Sibling keys in the same element are untouched.
    expect(sealed.capa[0]!.status).toBe('open')
    expect(sealed.capa[0]!.id).toBe('a1')
  })

  it('seals a nested object path', async () => {
    const sealed = (await sealDoc(record(), FIELDS, full, CTX)) as unknown as {
      horizontal: { details: string; reviewed: boolean }
    }
    expect(isSealed(sealed.horizontal.details)).toBe(true)
    expect(sealed.horizontal.reviewed).toBe(true)
  })

  it('does not mutate the document it was given', async () => {
    const original = record()
    await sealDoc(original, FIELDS, full, CTX)
    expect(original.personName).toBe('Ravi Kumar')
    expect(original.capa[0]!.owner).toBe('A Kumar')
  })

  it('leaves already-sealed values alone, so a retry does not double-encrypt', async () => {
    const once = await sealDoc(record(), FIELDS, full, CTX)
    const twice = await sealDoc(once, FIELDS, full, CTX)
    const opened = await openDoc(twice, FIELDS, full, CTX)
    expect(opened.doc.personName).toBe('Ravi Kumar')
  })

  it('skips absent and empty values without inventing them', async () => {
    const sparse: Record<string, unknown> = { narrative: '', treatment: null }
    const sealed = await sealDoc(sparse, FIELDS, full, CTX)
    expect(sealed.narrative).toBe('')
    expect(sealed.treatment).toBeNull()
    // A path with no value must not create scaffolding.
    expect('horizontal' in sealed).toBe(false)
    expect('personName' in sealed).toBe(false)
  })

  it('refuses to seal rather than storing plaintext when a key is missing', async () => {
    // The important half: a permissive fallback here is how clinical data ends up
    // unencrypted in a system that reports itself as encrypted.
    await expect(sealDoc(record(), FIELDS, generalOnly, CTX)).rejects.toThrow(MissingSealKey)
  })

  it('round trips non-string values', async () => {
    const fields: SealedField[] = [{ path: 'bodyParts', keyClass: 'medical' }]
    const sealed = await sealDoc({ bodyParts: ['Left hand', 'Wrist'] }, fields, full, CTX)
    expect(isSealed(sealed.bodyParts)).toBe(true)

    const opened = await openDoc(sealed, fields, full, CTX)
    expect(opened.doc.bodyParts).toEqual(['Left hand', 'Wrist'])
  })
})

describe('openDoc', () => {
  it('recovers everything for a full key holder', async () => {
    const sealed = await sealDoc(record(), FIELDS, full, CTX)
    const { doc, withheld } = await openDoc(sealed, FIELDS, full, CTX)

    expect(withheld).toEqual([])
    expect(doc.personName).toBe('Ravi Kumar')
    expect(doc.treatment).toBe('Sutured 3cm laceration')
    expect(doc.narrative).toBe('Caught hand in the guard')
    expect((doc.capa as Array<{ owner: string }>)[0]!.owner).toBe('A Kumar')
    expect((doc.horizontal as { details: string }).details).toBe('Shared with all sites')
  })

  it('REMOVES fields the reader has no key for, rather than nulling them', async () => {
    // A null makes an "x.bodyParts || []" style fallback throw; leaving ciphertext
    // renders base64. Deleting the key makes every existing fallback do the right thing.
    const sealed = await sealDoc(record(), FIELDS, full, CTX)
    const { doc, withheld } = await openDoc(sealed, FIELDS, writerOnly, CTX)

    expect('personName' in doc).toBe(false)
    expect('treatment' in doc).toBe(false)
    expect(doc.personName).toBeUndefined()
    expect([...withheld].sort()).toEqual(['personName', 'treatment'])
  })

  it('still returns the general fields and the plain ones', async () => {
    const sealed = await sealDoc(record(), FIELDS, full, CTX)
    const { doc } = await openDoc(sealed, FIELDS, writerOnly, CTX)

    expect(doc.narrative).toBe('Caught hand in the guard')
    expect(doc.bodyPartCategory).toBe('Hand / Fingers')
    expect(doc.lostDays).toBe(3)
  })

  it('withholds one unreadable field without making the record unopenable', async () => {
    const other = await createOrgKeys(1_755_000_000_000)
    const sealed = await sealDoc(record(), FIELDS, full, CTX)

    const wrongMedical: SealKeys = { ...full, medicalPrivateJwk: other.medicalPrivateJwk }
    const { doc, withheld } = await openDoc(sealed, FIELDS, wrongMedical, CTX)

    expect([...withheld].sort()).toEqual(['personName', 'treatment'])
    // The rest of the record still opened.
    expect(doc.narrative).toBe('Caught hand in the guard')
  })

  it('compacts array holes so a withheld element leaves no undefined behind', async () => {
    const fields: SealedField[] = [{ path: 'notes[]', keyClass: 'medical' }]
    const sealed = await sealDoc({ notes: ['a', 'b', 'c'] }, fields, full, CTX)
    const { doc } = await openDoc(sealed, fields, writerOnly, CTX)
    expect(doc.notes).toEqual([])
  })

  it('leaves an unsealed value as-is, so partially-migrated records still read', async () => {
    const mixed: Record<string, unknown> = { narrative: 'never sealed', personName: 'also plain' }
    const { doc, withheld } = await openDoc(mixed, FIELDS, full, CTX)
    expect(doc.narrative).toBe('never sealed')
    expect(doc.personName).toBe('also plain')
    expect(withheld).toEqual([])
  })
})

describe('leafRefs', () => {
  it('resolves a top-level key', () => {
    expect(leafRefs({ a: 1 }, 'a')).toHaveLength(1)
  })

  it('resolves a nested key', () => {
    expect(leafRefs({ a: { b: 1 } }, 'a.b')).toHaveLength(1)
  })

  it('resolves every element of an array of objects', () => {
    expect(leafRefs({ xs: [{ y: 1 }, { y: 2 }, { y: 3 }] }, 'xs[].y')).toHaveLength(3)
  })

  it('resolves scalar array elements', () => {
    expect(leafRefs({ xs: ['a', 'b'] }, 'xs[]')).toHaveLength(2)
  })

  it('skips a missing intermediate rather than creating it', () => {
    const doc: Record<string, unknown> = { other: 1 }
    expect(leafRefs(doc, 'horizontal.details')).toEqual([])
    expect('horizontal' in doc).toBe(false)
  })

  it('skips a path whose array is not an array', () => {
    expect(leafRefs({ xs: 'not an array' }, 'xs[].y')).toEqual([])
  })

  it('returns nothing for an empty array', () => {
    expect(leafRefs({ xs: [] }, 'xs[].y')).toEqual([])
  })
})

describe('cloneForEdit', () => {
  it('deep-copies plain objects and arrays', () => {
    const original = { a: { b: [1, 2] } }
    const copy = cloneForEdit(original)
    copy.a.b.push(3)
    expect(original.a.b).toEqual([1, 2])
  })

  it('carries class instances across by reference, not by flattening', () => {
    // A Firestore Timestamp flattened to a plain object loses toDate(), and a sort
    // comparing .seconds then returns 0 for every pair — a list that looks sorted and
    // is not.
    class Timestamp {
      constructor(readonly seconds: number) {}
      toDate() {
        return new Date(this.seconds * 1000)
      }
    }
    const stamp = new Timestamp(1_700_000_000)
    const copy = cloneForEdit({ at: stamp })

    expect(copy.at).toBe(stamp)
    expect(typeof copy.at.toDate).toBe('function')
  })

  it('carries Dates across intact', () => {
    const date = new Date('2026-08-17T00:00:00.000Z')
    expect(cloneForEdit({ d: date }).d).toBe(date)
  })
})
