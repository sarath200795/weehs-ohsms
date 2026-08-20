import { describe, expect, it } from 'vitest'
import {
  ORG_WIDE,
  ROLES,
  ROLE_PERMISSIONS,
  accessibleSites,
  can,
  keyClassesFor,
  permissionsFor,
  type Principal,
  type RecordTarget,
  type Role,
} from './rbac'

// A small site table spanning both scope axes, so region and entity coverage can
// be told apart. Note site_c: same entity as site_a, different region.
const SITE_A: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const SITE_B: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }
const SITE_C: RecordTarget = { siteId: 'site_c', region: 'South', entity: 'COCO' }
const SITES = [SITE_A, SITE_B, SITE_C]

const principal = (role: Role, scopeId: string | null = null): Principal => ({
  uid: 'u1',
  orgId: 'org1',
  assignments: [{ role, scopeId }],
})

describe('Admin', () => {
  const admin = principal('admin')

  it('may create, edit, delete, export and import anywhere', () => {
    for (const site of SITES) {
      expect(can(admin, 'create:incident', site)).toBe(true)
      expect(can(admin, 'edit:incident', site)).toBe(true)
      expect(can(admin, 'delete:incident', site)).toBe(true)
      expect(can(admin, 'export:incident', site)).toBe(true)
      expect(can(admin, 'import:equipment', site)).toBe(true)
    }
  })

  it('may act org-wide', () => {
    expect(can(admin, 'edit:org_settings', ORG_WIDE)).toBe(true)
    expect(can(admin, 'create:user', ORG_WIDE)).toBe(true)
  })

  it('may write risk assessments', () => {
    expect(can(admin, 'create:risk', SITE_A)).toBe(true)
  })
})

describe('Region Admin — scoped to a region, across entities', () => {
  const north = principal('region_admin', 'North')

  it('has full authority inside its region', () => {
    expect(can(north, 'create:incident', SITE_A)).toBe(true)
    expect(can(north, 'delete:incident', SITE_A)).toBe(true)
    expect(can(north, 'import:equipment', SITE_A)).toBe(true)
    expect(can(north, 'create:risk', SITE_A)).toBe(true)
  })

  it('has none outside its region, regardless of entity', () => {
    // SITE_C shares SITE_A's entity but sits in another region.
    expect(can(north, 'view:incident', SITE_B)).toBe(false)
    expect(can(north, 'view:incident', SITE_C)).toBe(false)
  })

  it('cannot act org-wide', () => {
    expect(can(north, 'edit:org_settings', ORG_WIDE)).toBe(false)
  })

  it('has no org_settings permission at all, at any scope', () => {
    // Not merely unreachable by scope: excluded from the permission set. Relying on
    // the scope check alone let the home page offer a settings tile that the
    // settings page then refused — a working boundary that looked like a bug.
    expect(can(north, 'view:org_settings', SITE_A)).toBe(false)
    expect(can(north, 'edit:org_settings', SITE_A)).toBe(false)
    expect(
      ROLE_PERMISSIONS.region_admin.some((p) => p.endsWith(':org_settings')),
      'region_admin should hold no org_settings permission',
    ).toBe(false)
    expect(ROLE_PERMISSIONS.entity_admin.some((p) => p.endsWith(':org_settings'))).toBe(false)
  })

  it('only Admin holds org_settings', () => {
    const holders = ROLES.filter((r) =>
      ROLE_PERMISSIONS[r].some((p) => p.endsWith(':org_settings')),
    )
    expect(holders).toEqual(['admin'])
  })

  it('reaches every site in its region', () => {
    expect(accessibleSites(north, SITES).map((s) => s.siteId)).toEqual(['site_a'])
  })
})

describe('Entity Admin — scoped to an entity, across regions', () => {
  const coco = principal('entity_admin', 'COCO')

  it('has full authority inside its entity, in any region', () => {
    expect(can(coco, 'create:incident', SITE_A)).toBe(true)
    expect(can(coco, 'delete:incident', SITE_C)).toBe(true)
    expect(can(coco, 'create:risk', SITE_C)).toBe(true)
  })

  it('has none outside its entity', () => {
    expect(can(coco, 'view:incident', SITE_B)).toBe(false)
  })

  it('reaches sites across regions — proving entity is a separate axis', () => {
    expect(accessibleSites(coco, SITES).map((s) => s.siteId)).toEqual(['site_a', 'site_c'])
  })
})

describe('region and entity are independent, overlapping axes', () => {
  it('neither dimension contains the other', () => {
    const north = principal('region_admin', 'North')
    const fofo = principal('entity_admin', 'FOFO')

    // North reaches site_a (COCO) but not site_b (FOFO/South).
    expect(can(north, 'view:incident', SITE_A)).toBe(true)
    expect(can(north, 'view:incident', SITE_B)).toBe(false)
    // FOFO reaches site_b but not site_a.
    expect(can(fofo, 'view:incident', SITE_B)).toBe(true)
    expect(can(fofo, 'view:incident', SITE_A)).toBe(false)
  })

  it('a principal holding both grants reaches the union', () => {
    const both: Principal = {
      uid: 'u2',
      orgId: 'org1',
      assignments: [
        { role: 'region_admin', scopeId: 'North' },
        { role: 'entity_admin', scopeId: 'FOFO' },
      ],
    }
    expect(accessibleSites(both, SITES).map((s) => s.siteId)).toEqual(['site_a', 'site_b'])
  })
})

describe('Site Admin — create, edit, export on own site, except Risk Assessment', () => {
  const sa = principal('site_admin', 'site_a')

  it('may create, edit and export its own site records', () => {
    expect(can(sa, 'create:incident', SITE_A)).toBe(true)
    expect(can(sa, 'edit:incident', SITE_A)).toBe(true)
    expect(can(sa, 'export:incident', SITE_A)).toBe(true)
    expect(can(sa, 'create:equipment', SITE_A)).toBe(true)
  })

  it('may NOT delete or import', () => {
    expect(can(sa, 'delete:incident', SITE_A)).toBe(false)
    expect(can(sa, 'import:equipment', SITE_A)).toBe(false)
  })

  it('may NOT author risk assessments', () => {
    expect(can(sa, 'create:risk', SITE_A)).toBe(false)
    expect(can(sa, 'edit:risk', SITE_A)).toBe(false)
  })

  it('may view AND export risk assessments for its own site', () => {
    // Authorship was withheld; access to the information was not. Site staff
    // need the risk register for toolbox talks and audit evidence.
    expect(can(sa, 'view:risk', SITE_A)).toBe(true)
    expect(can(sa, 'export:risk', SITE_A)).toBe(true)
  })

  it('cannot export another site’s risk register', () => {
    expect(can(sa, 'export:risk', SITE_B)).toBe(false)
  })

  it('has no reach beyond its own site', () => {
    expect(can(sa, 'view:incident', SITE_B)).toBe(false)
    expect(can(sa, 'view:incident', SITE_C)).toBe(false)
    expect(can(sa, 'edit:org_settings', ORG_WIDE)).toBe(false)
  })
})

describe('Employee — view own site records only', () => {
  const emp = principal('employee', 'site_a')

  it('may view its own site records', () => {
    expect(can(emp, 'view:incident', SITE_A)).toBe(true)
    expect(can(emp, 'view:equipment', SITE_A)).toBe(true)
    expect(can(emp, 'view:document', SITE_A)).toBe(true)
  })

  it('may not modify anything', () => {
    expect(can(emp, 'create:incident', SITE_A)).toBe(false)
    expect(can(emp, 'edit:incident', SITE_A)).toBe(false)
    expect(can(emp, 'delete:incident', SITE_A)).toBe(false)
    expect(can(emp, 'export:incident', SITE_A)).toBe(false)
    expect(can(emp, 'import:equipment', SITE_A)).toBe(false)
  })

  it('may not view another site', () => {
    expect(can(emp, 'view:incident', SITE_B)).toBe(false)
  })
})

describe('regression: no role may be silently powerless', () => {
  // The reference mapped `auditor` onto a vocabulary that did not contain it, so
  // every check returned false and a read-only role could read nothing. Checking
  // permissions directly removes the vocabulary; this asserts the property.
  it('every role grants at least one permission', () => {
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role].length, `${role} has no permissions`).toBeGreaterThan(0)
    }
  })

  it('every role can actually exercise a permission at its own scope', () => {
    const cases: ReadonlyArray<readonly [Role, string | null]> = [
      ['admin', null],
      ['region_admin', 'North'],
      ['entity_admin', 'COCO'],
      ['site_admin', 'site_a'],
      ['employee', 'site_a'],
    ]
    for (const [role, scopeId] of cases) {
      expect(can(principal(role, scopeId), 'view:incident', SITE_A), `${role} cannot view`).toBe(
        true,
      )
    }
  })
})

describe('sensitive-field key classes', () => {
  it('the wider admins hold the medical key', () => {
    expect(keyClassesFor(principal('admin'))).toEqual(['general', 'medical'])
    expect(keyClassesFor(principal('region_admin', 'North'))).toEqual(['general', 'medical'])
    expect(keyClassesFor(principal('entity_admin', 'COCO'))).toEqual(['general', 'medical'])
  })

  it('site admin and employee do not — write-but-not-read on clinical detail', () => {
    expect(keyClassesFor(principal('site_admin', 'site_a'))).toEqual(['general'])
    expect(keyClassesFor(principal('employee', 'site_a'))).toEqual(['general'])
  })

  it('a site admin can create an injury record without reading its detail back', () => {
    const sa = principal('site_admin', 'site_a')
    expect(can(sa, 'create:injury', SITE_A)).toBe(true)
    expect(keyClassesFor(sa)).not.toContain('medical')
  })
})

describe('permissionsFor', () => {
  it('unions across assignments and ignores scope', () => {
    const p = permissionsFor([
      { role: 'employee', scopeId: 'site_a' },
      { role: 'site_admin', scopeId: 'site_a' },
    ])
    expect(p.has('view:incident')).toBe(true)
    expect(p.has('create:incident')).toBe(true)
    expect(p.has('delete:incident')).toBe(false)
  })
})

describe('scoped grants never leak org-wide', () => {
  it('no non-admin role reaches an org-wide target', () => {
    for (const [role, scopeId] of [
      ['region_admin', 'North'],
      ['entity_admin', 'COCO'],
      ['site_admin', 'site_a'],
      ['employee', 'site_a'],
    ] as const) {
      expect(can(principal(role, scopeId), 'view:site', ORG_WIDE), role).toBe(false)
    }
  })

  it('a scoped assignment with a null scopeId reaches nothing', () => {
    // Guards against a half-provisioned membership document granting broad access.
    expect(can(principal('region_admin', null), 'view:incident', SITE_A)).toBe(false)
    expect(can(principal('site_admin', null), 'view:incident', SITE_A)).toBe(false)
  })
})
