import { beforeAll, describe, expect, it } from 'vitest'
import {
  addBlindIndexes,
  blindIndex,
  blindIndexField,
  blindIndexQuery,
  deriveSearchKey,
  normaliseForIndex,
} from './blind-index'
import { createOrgKeys, type OrgKeys } from './keyring'

const ORG = 'org_acme'
let keys: OrgKeys
let searchKey: CryptoKey
let otherSearchKey: CryptoKey

beforeAll(async () => {
  keys = await createOrgKeys(1_755_000_000_000)
  searchKey = await deriveSearchKey(keys.generalDek, ORG)
  const other = await createOrgKeys(1_755_000_000_001)
  otherSearchKey = await deriveSearchKey(other.generalDek, ORG)
})

describe('a blind index makes exact lookup work without readability', () => {
  it('is stable for the same input', async () => {
    const a = await blindIndex('E-4471', searchKey, 'personId')
    const b = await blindIndex('E-4471', searchKey, 'personId')
    expect(a).toBe(b)
  })

  it('differs for different inputs', async () => {
    const a = await blindIndex('E-4471', searchKey, 'personId')
    const b = await blindIndex('E-4472', searchKey, 'personId')
    expect(a).not.toBe(b)
  })

  it('reveals nothing of the input', async () => {
    const digest = await blindIndex('E-4471', searchKey, 'personId')
    expect(digest).not.toContain('4471')
    expect(digest).not.toContain('E-')
  })

  it('is url-safe and short', async () => {
    const digest = await blindIndex('E-4471', searchKey, 'personId')
    expect(digest).not.toMatch(/[+/=]/)
    // 128 bits, base64url — enough for a lookup key, half the size of full width.
    expect(digest.length).toBeLessThanOrEqual(24)
  })
})

describe('normalisation matches how people actually type an id', () => {
  // A lookup that missed these would send someone to conclude the record does not exist.
  it('folds case, spacing and punctuation', () => {
    const forms = ['E-4471', 'e4471', ' E 4471 ', 'e-4471', 'E_4471']
    const normalised = forms.map(normaliseForIndex)
    expect(new Set(normalised).size).toBe(1)
  })

  it('produces the same digest for every one of those forms', async () => {
    const digests = await Promise.all(
      ['E-4471', 'e4471', ' E 4471 '].map((v) => blindIndex(v, searchKey, 'personId')),
    )
    expect(new Set(digests).size).toBe(1)
  })

  it('returns an empty digest for an empty value rather than hashing nothing', async () => {
    expect(await blindIndex('   ', searchKey, 'personId')).toBe('')
  })
})

describe('the digest is scoped, so it cannot be correlated across contexts', () => {
  it('differs per field, so the same id in two fields does not match', async () => {
    // Otherwise an attacker could tell that a value in one field equalled a value in
    // another — a correlation nobody asked to publish.
    const a = await blindIndex('E-4471', searchKey, 'personId')
    const b = await blindIndex('E-4471', searchKey, 'reportedBy')
    expect(a).not.toBe(b)
  })

  it('differs per org, so digests cannot be compared across tenants', async () => {
    const a = await blindIndex('E-4471', searchKey, 'personId')
    const b = await blindIndex('E-4471', otherSearchKey, 'personId')
    expect(a).not.toBe(b)
  })

  it('cannot be computed without the search key', async () => {
    // The search key comes from the org data key, which an attacker with only the
    // database does not have.
    const a = await blindIndex('E-4471', searchKey, 'personId')
    const b = await blindIndex('E-4471', otherSearchKey, 'personId')
    expect(a).not.toBe(b)
  })
})

describe('addBlindIndexes', () => {
  it('adds a digest beside the plaintext, before sealing', async () => {
    const doc = { personId: 'E-4471', personName: 'Ravi Kumar', lostDays: 3 }
    const indexed = await addBlindIndexes(doc, ['personId'], searchKey)

    expect(indexed[blindIndexField('personId')]).toBeTypeOf('string')
    // Original values untouched — sealing happens after this.
    expect(indexed.personId).toBe('E-4471')
    expect(indexed.lostDays).toBe(3)
  })

  it('skips absent and blank values', async () => {
    const indexed = await addBlindIndexes({ personId: '' }, ['personId'], searchKey)
    expect(blindIndexField('personId') in indexed).toBe(false)
  })

  it('does not mutate the input', async () => {
    const doc = { personId: 'E-4471' }
    await addBlindIndexes(doc, ['personId'], searchKey)
    expect(Object.keys(doc)).toEqual(['personId'])
  })

  it('produces a field name safe to use as a Firestore key', () => {
    expect(blindIndexField('personId')).toBe('idx_personId')
    expect(blindIndexField('capa[].owner')).toMatch(/^idx_[A-Za-z0-9_]+$/)
  })
})

describe('blindIndexQuery', () => {
  it('gives the field and digest to search for', async () => {
    const query = await blindIndexQuery('e 4471', searchKey, 'personId')
    expect(query.field).toBe('idx_personId')
    // Matches what addBlindIndexes stored for the differently-typed original.
    const stored = await addBlindIndexes({ personId: 'E-4471' }, ['personId'], searchKey)
    expect(stored[query.field]).toBe(query.value)
  })
})
