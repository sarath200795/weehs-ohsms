import { describe, expect, it } from 'vitest'
import {
  ROLE_RANK,
  assignableRoles,
  canAssign,
  highestRank,
  refuseAssignment,
  wouldOrphanOrg,
  wouldOrphanOrgByRemoval,
  type Member,
} from './membership'
import type { Principal, RecordTarget, Role, RoleAssignment } from './rbac'

const SITES: RecordTarget[] = [
  { siteId: 'DEL-001', region: 'North', entity: 'COCO' },
  { siteId: 'GUR-001', region: 'North', entity: 'FOFO' },
  { siteId: 'BLR-001', region: 'South', entity: 'COCO' },
  { siteId: 'MUM-001', region: 'West', entity: 'EBO' },
]

const who = (uid: string, ...assignments: RoleAssignment[]): Principal => ({
  uid,
  orgId: 'org1',
  assignments,
})

const grant = (role: Role, scopeId: string | null = null): RoleAssignment => ({ role, scopeId })

const admin = who('u_admin', grant('admin'))
const northAdmin = who('u_north', grant('region_admin', 'North'))
const cocoAdmin = who('u_coco', grant('entity_admin', 'COCO'))
const siteAdmin = who('u_site', grant('site_admin', 'DEL-001'))
const employee = who('u_emp', grant('employee', 'DEL-001'))

const refuse = (g: Principal, target: string, a: RoleAssignment) =>
  refuseAssignment(g, target, a, SITES)

describe('nobody may grant authority they do not hold', () => {
  it('a region admin cannot create an Admin', () => {
    // The two-step escalation this rule exists to stop: create a user, make them
    // Admin, and you hold org-wide authority without anyone granting it to you.
    expect(refuse(northAdmin, 'u_new', grant('admin'))).toBe('outranks_granter')
  })

  it('a region admin cannot create another region admin, even for their own region', () => {
    // A peer is not strictly below. Allowing it would let one compromised account
    // multiply itself, and the audit trail would show only legitimate-looking grants.
    expect(refuse(northAdmin, 'u_new', grant('region_admin', 'North'))).toBe('outranks_granter')
  })

  it('a region admin cannot create an entity admin — different axis, comparable breadth', () => {
    // entity_admin:COCO reaches South and West sites the North admin does not hold.
    expect(refuse(northAdmin, 'u_new', grant('entity_admin', 'COCO'))).toBe('outranks_granter')
  })

  it('an entity admin cannot create a region admin', () => {
    expect(refuse(cocoAdmin, 'u_new', grant('region_admin', 'North'))).toBe('outranks_granter')
  })

  it('a site admin cannot manage users at all', () => {
    // A Site Admin's authority is over their site's RECORDS, not over who may
    // reach them — and their permission set contains no `user` resource, so
    // allowing it here would put the domain and the permission table into
    // disagreement.
    expect(refuse(siteAdmin, 'u_new', grant('employee', 'DEL-001'))).toBe('cannot_manage_users')
    expect(refuse(siteAdmin, 'u_new', grant('site_admin', 'DEL-001'))).toBe('cannot_manage_users')
  })

  it('an employee cannot manage users at all', () => {
    expect(refuse(employee, 'u_new', grant('employee', 'DEL-001'))).toBe('cannot_manage_users')
  })

  it('somebody with no membership cannot assign anything', () => {
    expect(refuse(who('u_nobody'), 'u_new', grant('employee', 'DEL-001'))).toBe('not_a_member')
  })
})

describe('an Admin may assign at any rank', () => {
  it('including another Admin — the ordinary act of adding a colleague', () => {
    expect(refuse(admin, 'u_new', grant('admin'))).toBeNull()
  })

  it('and every scoped role anywhere', () => {
    expect(refuse(admin, 'u_new', grant('region_admin', 'South'))).toBeNull()
    expect(refuse(admin, 'u_new', grant('entity_admin', 'EBO'))).toBeNull()
    expect(refuse(admin, 'u_new', grant('site_admin', 'MUM-001'))).toBeNull()
    expect(refuse(admin, 'u_new', grant('employee', 'BLR-001'))).toBeNull()
  })
})

describe('scope must fall inside the granter’s own', () => {
  it('a region admin may appoint a site admin for a site in their region', () => {
    expect(refuse(northAdmin, 'u_new', grant('site_admin', 'DEL-001'))).toBeNull()
    // GUR-001 is North but a different entity — a region grant crosses entities.
    expect(refuse(northAdmin, 'u_new', grant('site_admin', 'GUR-001'))).toBeNull()
  })

  it('a region admin may not appoint anyone at a site outside their region', () => {
    expect(refuse(northAdmin, 'u_new', grant('site_admin', 'BLR-001'))).toBe(
      'outside_granter_scope',
    )
    expect(refuse(northAdmin, 'u_new', grant('employee', 'MUM-001'))).toBe('outside_granter_scope')
  })

  it('an entity admin may appoint across regions within their entity', () => {
    // COCO holds DEL-001 (North) and BLR-001 (South).
    expect(refuse(cocoAdmin, 'u_new', grant('site_admin', 'DEL-001'))).toBeNull()
    expect(refuse(cocoAdmin, 'u_new', grant('site_admin', 'BLR-001'))).toBeNull()
  })

  it('an entity admin may not appoint at another entity’s site in a region they touch', () => {
    // GUR-001 is North/FOFO. Being in a region COCO also occupies is irrelevant.
    expect(refuse(cocoAdmin, 'u_new', grant('site_admin', 'GUR-001'))).toBe(
      'outside_granter_scope',
    )
  })

  it('a site admin cannot appoint anyone, even at their own site', () => {
    expect(refuse(siteAdmin, 'u_new', grant('employee', 'DEL-001'))).toBe('cannot_manage_users')
  })

  it('an unknown site cannot be used to slip past the scope check', () => {
    expect(refuse(northAdmin, 'u_new', grant('site_admin', 'GHOST-001'))).toBe(
      'outside_granter_scope',
    )
  })

  it('a scoped assignment with no scope value is refused', () => {
    expect(refuse(admin, 'u_new', grant('site_admin', null))).toBe('outside_granter_scope')
    expect(refuse(admin, 'u_new', grant('employee', ''))).toBe('outside_granter_scope')
  })
})

describe('self-assignment is always refused', () => {
  // Including for an Admin: an Admin editing their own roles is how the last Admin
  // demotes themselves and locks everyone out of user management for good.
  it('refuses an admin changing their own roles', () => {
    expect(refuse(admin, 'u_admin', grant('admin'))).toBe('self_assignment')
  })

  it('refuses a region admin granting themselves anything', () => {
    expect(refuse(northAdmin, 'u_north', grant('site_admin', 'DEL-001'))).toBe('self_assignment')
    expect(refuse(northAdmin, 'u_north', grant('admin'))).toBe('self_assignment')
  })

  it('is checked before rank, so the reason is the useful one', () => {
    // Both refusals apply to an admin self-grant; self_assignment is the honest
    // explanation, and rank would be misleading.
    expect(refuse(northAdmin, 'u_north', grant('employee', 'DEL-001'))).toBe('self_assignment')
  })
})

describe('assignableRoles', () => {
  it('gives an Admin every role, widest first', () => {
    expect(assignableRoles(admin)).toEqual([
      'admin',
      'region_admin',
      'entity_admin',
      'site_admin',
      'employee',
    ])
  })

  it('gives a region admin only what is strictly below', () => {
    expect(assignableRoles(northAdmin)).toEqual(['site_admin', 'employee'])
  })

  it('gives an entity admin the same', () => {
    expect(assignableRoles(cocoAdmin)).toEqual(['site_admin', 'employee'])
  })

  it('gives a site admin nothing — they do not manage users', () => {
    expect(assignableRoles(siteAdmin)).toEqual([])
  })

  it('gives an employee nothing', () => {
    expect(assignableRoles(employee)).toEqual([])
  })

  it('never offers a role that would then be refused', () => {
    // The dropdown and the check must agree, or the UI invites a submission it
    // already knows will fail.
    for (const granter of [admin, northAdmin, cocoAdmin, siteAdmin, employee]) {
      for (const role of assignableRoles(granter)) {
        const scopeId =
          role === 'admin'
            ? null
            : role === 'region_admin'
              ? 'North'
              : role === 'entity_admin'
                ? 'COCO'
                : 'DEL-001'
        const reason = refuse(granter, 'u_fresh', grant(role, scopeId))
        // Scope may still refuse it for a specific site, but never rank or
        // manage-users — those are what assignableRoles claims to have filtered.
        expect(reason, `${role} offered to ${granter.uid} but refused as ${reason}`).not.toBe(
          'outranks_granter',
        )
        expect(reason).not.toBe('cannot_manage_users')
      }
    }
  })
})

describe('the org cannot be left without an Admin', () => {
  const members: Array<Pick<Member, 'uid' | 'assignments' | 'status'>> = [
    { uid: 'a1', assignments: [grant('admin')], status: 'active' },
    { uid: 'a2', assignments: [grant('admin')], status: 'active' },
    { uid: 'r1', assignments: [grant('region_admin', 'North')], status: 'active' },
  ]

  it('allows demoting one Admin while another remains', () => {
    expect(wouldOrphanOrg(members, { uid: 'a1', assignments: [grant('employee', 'DEL-001')] })).toBe(
      false,
    )
  })

  it('refuses demoting the last Admin', () => {
    const one = members.filter((m) => m.uid !== 'a2')
    expect(wouldOrphanOrg(one, { uid: 'a1', assignments: [grant('employee', 'DEL-001')] })).toBe(
      true,
    )
  })

  it('allows a change that keeps them an Admin', () => {
    const one = members.filter((m) => m.uid !== 'a2')
    expect(
      wouldOrphanOrg(one, { uid: 'a1', assignments: [grant('admin'), grant('employee', 'DEL-001')] }),
    ).toBe(false)
  })

  it('does not count a suspended Admin as a way back in', () => {
    const suspended: Array<Pick<Member, 'uid' | 'assignments' | 'status'>> = [
      { uid: 'a1', assignments: [grant('admin')], status: 'active' },
      { uid: 'a2', assignments: [grant('admin')], status: 'suspended' },
    ]
    expect(wouldOrphanOrg(suspended, { uid: 'a1', assignments: [] })).toBe(true)
  })

  it('does not count an invited Admin who has never signed in', () => {
    const invited: Array<Pick<Member, 'uid' | 'assignments' | 'status'>> = [
      { uid: 'a1', assignments: [grant('admin')], status: 'active' },
      { uid: 'a2', assignments: [grant('admin')], status: 'invited' },
    ]
    expect(wouldOrphanOrg(invited, { uid: 'a1', assignments: [] })).toBe(true)
  })

  it('refuses suspending the last Admin', () => {
    const one = members.filter((m) => m.uid !== 'a2')
    expect(wouldOrphanOrgByRemoval(one, 'a1')).toBe(true)
    expect(wouldOrphanOrgByRemoval(members, 'a1')).toBe(false)
  })
})

describe('highestRank', () => {
  it('takes the widest grant held', () => {
    const mixed = who('u', grant('employee', 'DEL-001'), grant('region_admin', 'North'))
    expect(highestRank(mixed)).toBe(ROLE_RANK.region_admin)
  })

  it('is zero for no membership', () => {
    expect(highestRank(who('u'))).toBe(0)
  })
})

describe('canAssign mirrors refuseAssignment', () => {
  it('agrees on the permitted case', () => {
    expect(canAssign(northAdmin, 'u_new', grant('employee', 'DEL-001'), SITES)).toBe(true)
  })
  it('agrees on the refused case', () => {
    expect(canAssign(northAdmin, 'u_new', grant('admin'), SITES)).toBe(false)
  })
})
