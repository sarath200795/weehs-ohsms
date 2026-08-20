// ─────────────────────────────────────────────────────────────────────────────
// Membership — who belongs to an org, and who may change that.
//
// ── The escalation this file exists to prevent ────────────────────────────────
//
// Role assignment is the one write in the system that can change what every other
// permission check decides. If a Region Admin for North can create a user and
// assign them `admin:*`, they have granted themselves org-wide authority in two
// steps — and every scope check elsewhere is then working correctly on a
// membership that should never have existed.
//
// So assignment is governed by a rule stronger than "do you have create:user":
//
//     Nobody may grant authority they do not themselves hold.
//
// Concretely, a granter may only assign a role of STRICTLY LOWER rank than their
// own, and only within a scope their own grant already covers. An Admin is the
// exception, being org-level: they may assign any role including another Admin,
// which is the ordinary act of an owner adding a colleague.
//
// This is deliberately stricter than the permission table alone. `create:user`
// says you may add people; it does not say what you may make them.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, Instant } from './base'
import {
  ROLE_SCOPE,
  type Principal,
  type RecordTarget,
  type Role,
  type RoleAssignment,
} from './rbac'

/**
 * Authority ranking. Higher outranks lower.
 *
 * `region_admin` and `entity_admin` share a rank because neither contains the
 * other — they are different axes of comparable breadth (see rbac.ts). Sharing a
 * rank means neither can assign the other, which is correct: a North Region Admin
 * has no business creating an Entity Admin for COCO, whose reach extends into
 * regions they do not hold.
 */
export const ROLE_RANK: Readonly<Record<Role, number>> = {
  admin: 4,
  region_admin: 3,
  entity_admin: 3,
  site_admin: 2,
  employee: 1,
}

export const MEMBER_STATUSES = ['invited', 'active', 'suspended'] as const
export type MemberStatus = (typeof MEMBER_STATUSES)[number]

export interface Member extends BaseDocument {
  /** Firebase Auth uid. Also the document id. */
  readonly uid: string
  readonly email: string
  readonly displayName: string
  readonly assignments: readonly RoleAssignment[]
  readonly status: MemberStatus
  /**
   * Bumped whenever assignments change, and written into the user's custom
   * claims. A mismatch between the token's `v` and this value means the token is
   * carrying stale authority.
   */
  readonly claimsVersion: number
  readonly invitedBy: string | null
  readonly lastSignInAt: Instant | null
}

export type MemberInput = Omit<
  Member,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

// ── Who may assign what ──────────────────────────────────────────────────────

/** The highest rank this principal holds. 0 when they hold nothing. */
export function highestRank(principal: Principal): number {
  return principal.assignments.reduce((max, a) => Math.max(max, ROLE_RANK[a.role]), 0)
}

export type AssignmentRefusal =
  | 'not_a_member'
  | 'cannot_manage_users'
  | 'outranks_granter'
  | 'outside_granter_scope'
  | 'self_assignment'

/**
 * May `granter` give `assignment` to `targetUid`?
 *
 * Returns null when permitted, or the reason it is refused. A reason rather than a
 * boolean because these refusals are not interchangeable: "you cannot manage
 * users at all" and "you cannot grant a role wider than your own" send an admin to
 * different places.
 *
 * `sites` is the org's site table, needed to decide whether a site-scoped
 * assignment falls inside a region or entity grant — the same reason
 * `accessibleSites` needs it.
 */
export function refuseAssignment(
  granter: Principal,
  targetUid: string,
  assignment: RoleAssignment,
  sites: readonly RecordTarget[],
): AssignmentRefusal | null {
  if (granter.assignments.length === 0) return 'not_a_member'

  const granterRank = highestRank(granter)
  // ── User management starts at Region / Entity Admin ────────────────────────
  //
  // A Site Admin's authority is over their site's RECORDS, not over who has
  // access to them. Letting them appoint employees would make them a gatekeeper
  // for the org's user base one site at a time, and their permission set contains
  // no `user` resource at all — so allowing it here would have put the domain and
  // the permission table into disagreement.
  //
  // This is the belt to the permission table's braces: even if a future edit
  // granted `create:user` to a narrower role, assignment would still be refused.
  if (granterRank < ROLE_RANK.region_admin) return 'cannot_manage_users'

  // ── Self-assignment is refused outright ────────────────────────────────────
  //
  // Even for an Admin. An Admin editing their own roles is how the last Admin in
  // an org accidentally demotes themselves and locks everyone out of user
  // management permanently — recoverable only by someone with database access.
  // Changing your own authority should require a second person.
  if (targetUid === granter.uid) return 'self_assignment'

  const targetRank = ROLE_RANK[assignment.role]

  // An Admin is org-level and may assign at any rank, including a peer Admin.
  // Everyone else may only assign strictly below themselves.
  if (granterRank < ROLE_RANK.admin && targetRank >= granterRank) return 'outranks_granter'

  // The assignment's scope must fall inside a scope the granter already holds.
  if (!scopeIsWithinGranters(granter, assignment, sites)) return 'outside_granter_scope'

  return null
}

export function canAssign(
  granter: Principal,
  targetUid: string,
  assignment: RoleAssignment,
  sites: readonly RecordTarget[],
): boolean {
  return refuseAssignment(granter, targetUid, assignment, sites) === null
}

/**
 * Does the granter's authority cover where this assignment would apply?
 *
 * A site-scoped assignment is inside a region grant when the site is in that
 * region — which is why the site table is needed rather than a string comparison.
 */
function scopeIsWithinGranters(
  granter: Principal,
  assignment: RoleAssignment,
  sites: readonly RecordTarget[],
): boolean {
  const dimension = ROLE_SCOPE[assignment.role]

  // Org-level assignments require an org-level granter, which the rank check has
  // already established is an Admin.
  if (dimension === 'org') {
    return granter.assignments.some((a) => ROLE_SCOPE[a.role] === 'org')
  }

  if (assignment.scopeId === null || assignment.scopeId === '') return false

  for (const held of granter.assignments) {
    const heldDimension = ROLE_SCOPE[held.role]
    if (heldDimension === 'org') return true

    if (heldDimension === dimension) {
      if (held.scopeId === assignment.scopeId) return true
      continue
    }

    // A site-scoped assignment inside a region or entity grant: look the site up
    // and compare on the granter's own axis.
    if (dimension === 'site') {
      const site = sites.find((s) => s.siteId === assignment.scopeId)
      if (!site) continue
      if (heldDimension === 'region' && held.scopeId === site.region) return true
      if (heldDimension === 'entity' && held.scopeId === site.entity) return true
    }
  }

  return false
}

/** Roles this principal may hand out at all, widest first. */
export function assignableRoles(granter: Principal): Role[] {
  const granterRank = highestRank(granter)
  // Below Region Admin, nobody manages users — so the list is empty rather than
  // "employee", keeping the dropdown and refuseAssignment in agreement.
  if (granterRank < ROLE_RANK.region_admin) return []

  if (granterRank >= ROLE_RANK.admin) {
    return (Object.keys(ROLE_RANK) as Role[]).sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])
  }
  return (Object.keys(ROLE_RANK) as Role[])
    .filter((r) => ROLE_RANK[r] < granterRank)
    .sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])
}

// ── Protecting the last Admin ───────────────────────────────────────────────

/**
 * Would this change leave the org with no active Admin?
 *
 * An org with no Admin cannot appoint one: user management is Admin-gated, so the
 * state is unrecoverable without direct database access. Cheap to check, and the
 * alternative is a support incident that requires an engineer.
 *
 * Counts only ACTIVE members: a suspended or invited Admin cannot sign in, so
 * they are not a way back in.
 */
export function wouldOrphanOrg(
  members: readonly Pick<Member, 'uid' | 'assignments' | 'status'>[],
  change: { readonly uid: string; readonly assignments: readonly RoleAssignment[] },
): boolean {
  const isActiveAdmin = (m: Pick<Member, 'assignments' | 'status'>) =>
    m.status === 'active' && m.assignments.some((a) => a.role === 'admin')

  const remaining = members.filter((m) => m.uid !== change.uid).filter(isActiveAdmin).length

  const changedIsAdmin = change.assignments.some((a) => a.role === 'admin')
  return remaining === 0 && !changedIsAdmin
}

/** Would suspending or removing this member leave the org with no active Admin? */
export function wouldOrphanOrgByRemoval(
  members: readonly Pick<Member, 'uid' | 'assignments' | 'status'>[],
  uid: string,
): boolean {
  return wouldOrphanOrg(members, { uid, assignments: [] })
}
