import { describe, expect, it } from 'vitest'
import { can, keyClassesFor, type RoleAssignment } from '@weehs/domain'
import {
  ORG_SCOPE_TOKEN,
  buildClaims,
  encodeGrant,
  keyClassesForAssignments,
  parseGrants,
  principalFromClaims,
} from './claims'

const SITE_A = { siteId: 'site_a', region: 'North', entity: 'COCO' }

describe('grant encoding matches what the rules test', () => {
  // rules/10-helpers.rules does `grants.hasAny([role + ':' + scopeId])`. If this
  // format drifts, every rule silently denies and the app appears to have lost
  // all permissions at once.
  it('encodes admin with the org token', () => {
    expect(encodeGrant({ role: 'admin', scopeId: null })).toBe(`admin:${ORG_SCOPE_TOKEN}`)
  })

  it('ignores a stray scopeId on an org-wide role', () => {
    expect(encodeGrant({ role: 'admin', scopeId: 'North' })).toBe('admin:*')
  })

  it('encodes scoped roles as role:scopeId', () => {
    expect(encodeGrant({ role: 'region_admin', scopeId: 'North' })).toBe('region_admin:North')
    expect(encodeGrant({ role: 'entity_admin', scopeId: 'COCO' })).toBe('entity_admin:COCO')
    expect(encodeGrant({ role: 'site_admin', scopeId: 'site_a' })).toBe('site_admin:site_a')
    expect(encodeGrant({ role: 'employee', scopeId: 'site_a' })).toBe('employee:site_a')
  })
})

describe('parseGrants round-trips', () => {
  it('recovers the assignments it encoded', () => {
    const assignments: RoleAssignment[] = [
      { role: 'region_admin', scopeId: 'North' },
      { role: 'entity_admin', scopeId: 'COCO' },
    ]
    expect(parseGrants(assignments.map(encodeGrant))).toEqual(assignments)
  })

  it('recovers admin as an org-wide assignment', () => {
    expect(parseGrants(['admin:*'])).toEqual([{ role: 'admin', scopeId: null }])
  })

  it('preserves a scope value containing a colon', () => {
    // Splitting on every colon would truncate the scope and silently point the
    // grant at a different site.
    expect(parseGrants(['site_admin:site:with:colons'])).toEqual([
      { role: 'site_admin', scopeId: 'site:with:colons' },
    ])
  })
})

describe('malformed grants are dropped, never coerced', () => {
  // The reference did the opposite: `ROLE_MAP[a.role] || 'reporter'` invented an
  // authority level for any unrecognised role.
  it('drops an unknown role rather than defaulting it', () => {
    expect(parseGrants(['wizard:site_a'])).toEqual([])
  })

  it('drops a scoped role with an empty scope', () => {
    expect(parseGrants(['site_admin:'])).toEqual([])
    expect(parseGrants(['region_admin:'])).toEqual([])
  })

  it('drops a scoped role claiming the org-wide token', () => {
    // Otherwise `site_admin:*` would read as a site admin over every site.
    expect(parseGrants(['site_admin:*'])).toEqual([])
  })

  it('drops entries with no separator, or a leading separator', () => {
    expect(parseGrants(['admin', ':site_a', ''])).toEqual([])
  })

  it('drops non-string entries', () => {
    expect(parseGrants([42, null, undefined, { role: 'admin' }])).toEqual([])
  })

  it('returns nothing for a non-array claim', () => {
    expect(parseGrants(undefined)).toEqual([])
    expect(parseGrants('admin:*')).toEqual([])
    expect(parseGrants({ 0: 'admin:*' })).toEqual([])
  })

  it('keeps the valid entries alongside invalid ones', () => {
    expect(parseGrants(['wizard:x', 'employee:site_a', 'site_admin:'])).toEqual([
      { role: 'employee', scopeId: 'site_a' },
    ])
  })
})

describe('buildClaims', () => {
  it('sets med for the roles that hold the medical key', () => {
    expect(buildClaims('org1', [{ role: 'admin', scopeId: null }], 1).med).toBe(true)
    expect(buildClaims('org1', [{ role: 'region_admin', scopeId: 'North' }], 1).med).toBe(true)
    expect(buildClaims('org1', [{ role: 'entity_admin', scopeId: 'COCO' }], 1).med).toBe(true)
  })

  it('does not set med for site admin or employee', () => {
    expect(buildClaims('org1', [{ role: 'site_admin', scopeId: 'site_a' }], 1).med).toBe(false)
    expect(buildClaims('org1', [{ role: 'employee', scopeId: 'site_a' }], 1).med).toBe(false)
  })

  it('agrees with the domain model’s own key-class calculation', () => {
    // Two implementations of the same question; this is the test that keeps them
    // from diverging as roles are added.
    const assignments: RoleAssignment[] = [{ role: 'site_admin', scopeId: 'site_a' }]
    const principal = { uid: 'u1', orgId: 'org1', assignments }
    expect(keyClassesForAssignments(assignments)).toEqual(keyClassesFor(principal))
  })

  it('carries the version so a membership change can force a refresh', () => {
    expect(buildClaims('org1', [], 7).v).toBe(7)
  })
})

describe('principalFromClaims', () => {
  it('builds a usable principal', () => {
    const p = principalFromClaims('u1', { orgId: 'org1', grants: ['site_admin:site_a'], med: false })
    expect(p).not.toBeNull()
    expect(p?.uid).toBe('u1')
    expect(can(p!, 'create:incident', SITE_A)).toBe(true)
  })

  it('returns null for a token with no org — authenticated but unprovisioned', () => {
    // Not a principal with zero assignments: that would flow through the app as a
    // legitimate caller who merely lacks permissions.
    expect(principalFromClaims('u1', {})).toBeNull()
    expect(principalFromClaims('u1', { orgId: '' })).toBeNull()
    expect(principalFromClaims('u1', { orgId: 123, grants: ['admin:*'] })).toBeNull()
  })

  it('returns null when no grant survives parsing', () => {
    expect(principalFromClaims('u1', { orgId: 'org1', grants: ['wizard:x'] })).toBeNull()
    expect(principalFromClaims('u1', { orgId: 'org1', grants: [] })).toBeNull()
  })

  it('does not trust a forged med claim', () => {
    // A tampered token claiming medical access must not get it on the API path.
    const p = principalFromClaims('u1', {
      orgId: 'org1',
      grants: ['employee:site_a'],
      med: true,
    })
    expect(keyClassesFor(p!)).toEqual(['general'])
  })

  it('does not grant cross-site reach from a single site grant', () => {
    const p = principalFromClaims('u1', { orgId: 'org1', grants: ['site_admin:site_a'] })
    expect(can(p!, 'view:incident', { siteId: 'site_b', region: 'South', entity: 'FOFO' })).toBe(
      false,
    )
  })
})
