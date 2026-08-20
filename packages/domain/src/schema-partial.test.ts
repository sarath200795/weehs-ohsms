import { describe, expect, it } from 'vitest'
import {
  SEALED_VALUE_PREFIX,
  fieldsRequiringSeal,
  looksSealed,
  validateSealedRecord,
} from './schema-partial'
import { DEFAULT_SCHEMAS } from './schema-defaults'
import type { ModuleSchema } from './schema'

const injuries = DEFAULT_SCHEMAS.injuries as ModuleSchema
const sealed = (s: string) => `${SEALED_VALUE_PREFIX}${btoa(s)}`

const validSealedInjury = () => ({
  personName: sealed('Ravi Kumar'),
  bodyPartCategory: 'Hand / Fingers',
  injuryType: 'Cut / Laceration',
  lostDays: 3,
  treatment: sealed('Sutured'),
})

const fields = (errors: { field: string }[]) => errors.map((e) => e.field)

describe('a record whose sensitive fields are sealed still validates', () => {
  it('accepts sealed values where the schema expects text', () => {
    // validateAgainstSchema alone would reject these as the wrong type.
    expect(validateSealedRecord(injuries, validSealedInjury())).toEqual([])
  })

  it('still validates the plaintext fields in full', () => {
    const errors = validateSealedRecord(injuries, {
      ...validSealedInjury(),
      bodyPartCategory: 'Left Elbow',
    })
    expect(fields(errors)).toContain('bodyPartCategory')
  })

  it('still enforces numeric bounds on plaintext fields', () => {
    const errors = validateSealedRecord(injuries, { ...validSealedInjury(), lostDays: -5 })
    expect(fields(errors)).toContain('lostDays')
  })

  it('still requires plaintext required fields', () => {
    const withoutCategory: Record<string, unknown> = { ...validSealedInjury() }
    delete withoutCategory['bodyPartCategory']
    expect(fields(validateSealedRecord(injuries, withoutCategory))).toContain('bodyPartCategory')
  })
})

describe('a sensitive field arriving unsealed is refused', () => {
  // The case that matters: a client bug or a crafted request would otherwise store
  // clinical data in the clear in a system that reports itself as encrypted.
  it('rejects plaintext in a medical field', () => {
    const errors = validateSealedRecord(injuries, {
      ...validSealedInjury(),
      personName: 'Ravi Kumar',
    })
    expect(fields(errors)).toContain('personName')
    expect(errors.find((e) => e.field === 'personName')?.message).toMatch(/encrypted before it is sent/)
  })

  it('names the likely cause, since an unlocked-keys mistake is the common one', () => {
    const errors = validateSealedRecord(injuries, {
      ...validSealedInjury(),
      treatment: 'plain text note',
    })
    expect(errors.find((e) => e.field === 'treatment')?.message).toMatch(/keys may not be unlocked/)
  })

  it('still requires a sealed field that is required', () => {
    const without: Record<string, unknown> = { ...validSealedInjury() }
    delete without['personName']
    expect(fields(validateSealedRecord(injuries, without))).toContain('personName')
  })

  it('permits an absent optional sealed field', () => {
    const without: Record<string, unknown> = { ...validSealedInjury() }
    delete without['treatment']
    expect(validateSealedRecord(injuries, without)).toEqual([])
  })
})

describe('looksSealed', () => {
  it('recognises the envelope prefix', () => {
    expect(looksSealed(sealed('x'))).toBe(true)
  })

  it('rejects plaintext, numbers and null', () => {
    expect(looksSealed('ordinary text')).toBe(false)
    expect(looksSealed(42)).toBe(false)
    expect(looksSealed(null)).toBe(false)
    expect(looksSealed(undefined)).toBe(false)
  })
})

describe('fieldsRequiringSeal', () => {
  it('lists exactly the encrypted fields, so a client can check it sealed them all', () => {
    const required = fieldsRequiringSeal(injuries)
    expect(required).toContain('personName')
    expect(required).toContain('treatment')
    expect(required).toContain('medication')
    // Plain fields must not appear: sealing lostDays would break LTIFR.
    expect(required).not.toContain('lostDays')
    expect(required).not.toContain('bodyPartCategory')
  })
})
