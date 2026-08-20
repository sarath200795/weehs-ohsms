import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCOPE_VOCABULARY as VOCAB,
  isValidGeoPoint,
  isValidTimeZone,
  normalizeEntity,
  validateSite,
  type SiteInput,
} from './site'
import { accessibleSites, can, type Principal } from './rbac'

const valid: Partial<SiteInput> = {
  code: 'BLR-001',
  name: 'Koramangala Centre',
  region: 'North',
  entity: 'COCO',
  address: '80 Feet Road, Bengaluru',
  location: { lat: 12.9352, lng: 77.6245 },
  timeZone: 'Asia/Kolkata',
  status: 'active',
}

const errorFields = (input: Partial<SiteInput>) =>
  validateSite(input, VOCAB).map((e) => e.field)

describe('validateSite', () => {
  it('accepts a complete site', () => {
    expect(validateSite(valid, VOCAB)).toEqual([])
  })

  it('requires the identifying and locating fields', () => {
    expect(errorFields({})).toEqual(
      expect.arrayContaining(['code', 'name', 'address', 'region', 'entity']),
    )
  })

  it('treats whitespace as blank', () => {
    expect(errorFields({ ...valid, name: '   ' })).toContain('name')
  })

  it('accepts a site with no location — not every site is mapped yet', () => {
    expect(validateSite({ ...valid, location: null }, VOCAB)).toEqual([])
  })
})

describe('region and entity are validated against the org vocabulary', () => {
  // The failure mode is not a blank field but a plausible wrong value: a site in
  // region "Northern" is reachable by nobody scoped to "North", which presents to
  // the user as records having disappeared rather than as a validation problem.
  it('rejects a region outside the vocabulary', () => {
    const errors = validateSite({ ...valid, region: 'Northern' }, VOCAB)
    expect(errors.map((e) => e.field)).toContain('region')
  })

  it('explains the consequence, not just the rule', () => {
    const [error] = validateSite({ ...valid, region: 'Northern' }, VOCAB)
    expect(error?.message).toMatch(/Region Admins/)
    expect(error?.message).toMatch(/North, South, East, West/)
  })

  it('rejects an entity outside the vocabulary', () => {
    expect(errorFields({ ...valid, entity: 'JointVenture' })).toContain('entity')
  })

  it('accepts every configured region and entity', () => {
    for (const region of VOCAB.regions) {
      expect(validateSite({ ...valid, region }, VOCAB)).toEqual([])
    }
    for (const entity of VOCAB.entities) {
      expect(validateSite({ ...valid, entity }, VOCAB)).toEqual([])
    }
  })

  it('honours a different tenant’s vocabulary', () => {
    const other = {
      regions: ['EMEA', 'APAC'],
      entities: ['Owned'],
      legacyEntityAliases: {},
    }
    expect(validateSite({ ...valid, region: 'North' }, other).map((e) => e.field)).toContain(
      'region',
    )
    expect(validateSite({ ...valid, region: 'APAC', entity: 'Owned' }, other)).toEqual([])
  })
})

describe('legacy entity aliases', () => {
  // Equipment arrived from a standalone system labelled 1P/2P/3P. The mapping is
  // approximate by design and gets corrected when an asset is linked to its site;
  // rejecting the file outright would be worse.
  it('maps the legacy labels', () => {
    expect(normalizeEntity('1P', VOCAB)).toBe('COCO')
    expect(normalizeEntity('2P', VOCAB)).toBe('FOFO')
    expect(normalizeEntity('3P', VOCAB)).toBe('Marketplace')
  })

  it('trims before matching', () => {
    expect(normalizeEntity('  1P  ', VOCAB)).toBe('COCO')
  })

  it('passes current labels through unchanged', () => {
    expect(normalizeEntity('COCO', VOCAB)).toBe('COCO')
  })

  it('passes unknown labels through so validation can report them', () => {
    // Silently substituting a default here would put a site under the wrong
    // entity, which is an authorization error rather than a cosmetic one.
    expect(normalizeEntity('9P', VOCAB)).toBe('9P')
    expect(errorFields({ ...valid, entity: normalizeEntity('9P', VOCAB) })).toContain('entity')
  })

  it('does not offer legacy labels as valid entities', () => {
    expect(errorFields({ ...valid, entity: '1P' })).toContain('entity')
  })
})

describe('coordinates', () => {
  it('accepts in-range values', () => {
    expect(isValidGeoPoint({ lat: 12.9352, lng: 77.6245 })).toBe(true)
    expect(isValidGeoPoint({ lat: -90, lng: -180 })).toBe(true)
    expect(isValidGeoPoint({ lat: 90, lng: 180 })).toBe(true)
  })

  it('rejects out-of-range values', () => {
    expect(isValidGeoPoint({ lat: 91, lng: 0 })).toBe(false)
    expect(isValidGeoPoint({ lat: 0, lng: 181 })).toBe(false)
  })

  it('rejects NaN and Infinity', () => {
    // Number('') is 0, and Number('abc') is NaN — both reachable from an import.
    expect(isValidGeoPoint({ lat: Number.NaN, lng: 0 })).toBe(false)
    expect(isValidGeoPoint({ lat: 0, lng: Number.POSITIVE_INFINITY })).toBe(false)
  })

  it('surfaces a bad location through validateSite', () => {
    expect(errorFields({ ...valid, location: { lat: 999, lng: 0 } })).toContain('location')
  })
})

describe('timezone', () => {
  // An unrecognised zone makes Clock.today throw, and it throws inside the
  // overdue calculation — so a typo would take out the Action Tracker for that
  // site rather than merely showing a wrong date.
  it('accepts real zones', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
  })

  it('rejects nonsense and blanks', () => {
    expect(isValidTimeZone('Asia/Bengaluru')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
  })

  it('surfaces a bad zone through validateSite', () => {
    expect(errorFields({ ...valid, timeZone: 'Mars/Olympus' })).toContain('timeZone')
  })
})

describe('a site record is reachable through the ordinary scope path', () => {
  // siteId on a site document is its own id, so `assignmentCovers` works on a
  // site with no special case for "the record that IS a site".
  const target = { siteId: 'site_a', region: 'North', entity: 'COCO' }
  const principal = (role: 'employee' | 'region_admin', scopeId: string): Principal => ({
    uid: 'u1',
    orgId: 'org1',
    assignments: [{ role, scopeId }],
  })

  it('lets an employee view their own site record', () => {
    expect(can(principal('employee', 'site_a'), 'view:site', target)).toBe(true)
  })

  it('does not let them view another site', () => {
    expect(
      can(principal('employee', 'site_a'), 'view:site', {
        siteId: 'site_b',
        region: 'South',
        entity: 'FOFO',
      }),
    ).toBe(false)
  })

  it('lets a region admin enumerate their region’s sites', () => {
    const sites = [
      target,
      { siteId: 'site_b', region: 'South', entity: 'FOFO' },
      { siteId: 'site_c', region: 'North', entity: 'Fitso' },
    ]
    expect(accessibleSites(principal('region_admin', 'North'), sites).map((s) => s.siteId)).toEqual(
      ['site_a', 'site_c'],
    )
  })
})
