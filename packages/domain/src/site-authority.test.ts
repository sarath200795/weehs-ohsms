import { describe, expect, it } from 'vitest'
import { canCreateSite, canUpdateSite, isRelocation } from './site'
import type { Principal, RecordTarget, Role } from './rbac'

const NORTH_COCO: RecordTarget = { siteId: 'DEL-001', region: 'North', entity: 'COCO' }
const NORTH_FOFO: RecordTarget = { siteId: 'GUR-002', region: 'North', entity: 'FOFO' }
const SOUTH_COCO: RecordTarget = { siteId: 'BLR-001', region: 'South', entity: 'COCO' }
const SOUTH_FOFO: RecordTarget = { siteId: 'BLR-002', region: 'South', entity: 'FOFO' }

const who = (role: Role, scopeId: string | null = null): Principal => ({
  uid: 'u1',
  orgId: 'org1',
  assignments: [{ role, scopeId }],
})

const northAdmin = who('region_admin', 'North')
const cocoAdmin = who('entity_admin', 'COCO')
const admin = who('admin')

describe('Region Admin edits only their own region', () => {
  it('may edit a site in their region', () => {
    expect(canUpdateSite(northAdmin, NORTH_COCO, NORTH_COCO)).toBe(true)
  })

  it('may edit any entity within their region', () => {
    // The region grant crosses entities — that is what makes it a region grant.
    expect(canUpdateSite(northAdmin, NORTH_FOFO, NORTH_FOFO)).toBe(true)
  })

  it('may NOT edit a site in another region', () => {
    expect(canUpdateSite(northAdmin, SOUTH_COCO, SOUTH_COCO)).toBe(false)
    expect(canUpdateSite(northAdmin, SOUTH_FOFO, SOUTH_FOFO)).toBe(false)
  })

  it('may not edit a South site even when it shares their entity', () => {
    // SOUTH_COCO is COCO, but a REGION grant does not follow the entity axis.
    expect(canUpdateSite(northAdmin, SOUTH_COCO, SOUTH_COCO)).toBe(false)
  })

  it('may create in their region but not elsewhere', () => {
    expect(canCreateSite(northAdmin, NORTH_COCO)).toBe(true)
    expect(canCreateSite(northAdmin, SOUTH_COCO)).toBe(false)
  })
})

describe('a scoped admin cannot re-parent a site into or out of their scope', () => {
  it('cannot pull a South site into North', () => {
    // The escalation: rewrite the region on a site you do not hold, and it — plus
    // every record scoped to it — lands in your authority.
    const incoming = { ...SOUTH_COCO, region: 'North' }
    expect(canUpdateSite(northAdmin, SOUTH_COCO, incoming)).toBe(false)
  })

  it('cannot push one of its own sites out to South', () => {
    // The mirror failure: moving it out removes it from anyone else's oversight.
    const incoming = { ...NORTH_COCO, region: 'South' }
    expect(canUpdateSite(northAdmin, NORTH_COCO, incoming)).toBe(false)
  })

  it('an entity admin cannot re-parent between entities', () => {
    const incoming = { ...SOUTH_FOFO, entity: 'COCO' }
    expect(canUpdateSite(cocoAdmin, SOUTH_FOFO, incoming)).toBe(false)
    const outgoing = { ...SOUTH_COCO, entity: 'FOFO' }
    expect(canUpdateSite(cocoAdmin, SOUTH_COCO, outgoing)).toBe(false)
  })

  it('an admin may re-parent — the correct authority for it', () => {
    expect(canUpdateSite(admin, SOUTH_COCO, { ...SOUTH_COCO, region: 'North' })).toBe(true)
  })
})

describe('Entity Admin crosses regions, within one entity', () => {
  it('may edit their entity’s sites in any region', () => {
    expect(canUpdateSite(cocoAdmin, NORTH_COCO, NORTH_COCO)).toBe(true)
    expect(canUpdateSite(cocoAdmin, SOUTH_COCO, SOUTH_COCO)).toBe(true)
  })

  it('may not edit another entity’s site in the same region', () => {
    expect(canUpdateSite(cocoAdmin, SOUTH_FOFO, SOUTH_FOFO)).toBe(false)
  })
})

describe('Site Admin does not own the registry entry that defines their site', () => {
  // A site's region and entity are the inputs every scope decision resolves
  // through. A site admin who could edit their own entry could change their own
  // scope and reach records they were never granted.
  const siteAdmin = who('site_admin', 'BLR-001')

  it('may not edit their own site’s registry entry', () => {
    expect(canUpdateSite(siteAdmin, SOUTH_COCO, SOUTH_COCO)).toBe(false)
  })

  it('may not create sites', () => {
    expect(canCreateSite(siteAdmin, SOUTH_COCO)).toBe(false)
  })
})

describe('Employee', () => {
  const employee = who('employee', 'BLR-001')

  it('may not create or edit sites', () => {
    expect(canCreateSite(employee, SOUTH_COCO)).toBe(false)
    expect(canUpdateSite(employee, SOUTH_COCO, SOUTH_COCO)).toBe(false)
  })
})

describe('isRelocation', () => {
  it('is false for an edit that leaves placement alone', () => {
    expect(isRelocation(NORTH_COCO, { ...NORTH_COCO, siteId: 'renamed' })).toBe(false)
  })

  it('detects a region change', () => {
    expect(isRelocation(NORTH_COCO, { ...NORTH_COCO, region: 'South' })).toBe(true)
  })

  it('detects an entity change', () => {
    expect(isRelocation(NORTH_COCO, { ...NORTH_COCO, entity: 'FOFO' })).toBe(true)
  })
})

describe('a principal holding both axes', () => {
  it('reaches the union but still cannot re-parent across the boundary', () => {
    const both: Principal = {
      uid: 'u2',
      orgId: 'org1',
      assignments: [
        { role: 'region_admin', scopeId: 'North' },
        { role: 'entity_admin', scopeId: 'COCO' },
      ],
    }
    // Both placements are individually reachable — North via region, South-COCO
    // via entity — so this move IS permitted for this principal. Worth asserting
    // explicitly: the rule is "authority over both", not "admin only".
    expect(canUpdateSite(both, SOUTH_COCO, NORTH_COCO)).toBe(true)
    // But a placement neither grant covers is still refused.
    expect(canUpdateSite(both, NORTH_COCO, SOUTH_FOFO)).toBe(false)
  })
})
