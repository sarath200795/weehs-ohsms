import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  ORG_WIDE,
  ROLE_SCOPE,
  can,
  refuseAssignment,
  wouldOrphanOrg,
  wouldOrphanOrgByRemoval,
  type Member,
  type MemberStatus,
  type Principal,
  type RecordTarget,
  type RoleAssignment,
  type Site,
  assignableRoles,
  assignmentCovers,
} from '@weehs/domain'
import { asc, type Repository } from '@weehs/ports'
import { getServerAuth, getServerFirebase } from './firebase'

// ─────────────────────────────────────────────────────────────────────────────
// Membership reads and writes.
//
// `/members` has no client write path at all (rules/20-org.rules), so this module
// is the ONLY way a role assignment can change. Everything here therefore has to
// assume it is the last line of defence, because it is.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_LIMIT = 500

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

export class MemberNotFound extends Error {
  readonly status = 404
  constructor(uid: string) {
    super(`No member ${uid}`)
    this.name = 'MemberNotFound'
  }
}

export class AssignmentRefused extends Error {
  readonly status = 403
  constructor(readonly refusal: string, message: string) {
    super(message)
    this.name = 'AssignmentRefused'
  }
}

export class WouldOrphanOrganization extends Error {
  readonly status = 409
  constructor() {
    super(
      'This would leave the organization with no active Admin. Appoint another Admin first — ' +
        'an organization with none cannot appoint one, because user management is Admin-gated.',
    )
    this.name = 'WouldOrphanOrganization'
  }
}

/** Human-readable explanation per refusal reason. */
const REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  not_a_member: 'You are not a member of this organization.',
  cannot_manage_users:
    'Managing users requires Region Admin authority or above. A Site Admin administers their ' +
    'site’s records, not who may reach them.',
  outranks_granter:
    'You cannot grant a role at or above your own. Nobody may hand out authority they do not ' +
    'themselves hold.',
  outside_granter_scope: 'That scope is outside the region or entity you administer.',
  self_assignment:
    'You cannot change your own roles. Changing your own authority requires a second person — ' +
    'it is also how the last Admin accidentally locks everyone out.',
}

async function sitesFor(principal: Principal): Promise<RecordTarget[]> {
  // The full site table, not the caller's accessible subset: refuseAssignment
  // needs to resolve a site-scoped grant against the granter's region or entity,
  // and a site missing from the list reads as "outside your scope" rather than as
  // the lookup failure it actually is.
  const page = await repoFor(principal).query<Site>('sites', {
    limit: PAGE_LIMIT,
    orderBy: [asc('code')],
  })
  return page.rows.map((s) => ({ siteId: s.siteId, region: s.region, entity: s.entity }))
}

/**
 * Members the caller may see.
 *
 * Anyone may read themselves; user-managing roles see the directory within their
 * scope. Scope for a member is derived from their assignments — a member is
 * "within" a Region Admin's view when any of their grants lands in that region.
 */
export async function listMembers(principal: Principal): Promise<readonly Member[]> {
  const canManage = can(principal, 'view:user', ORG_WIDE) || hasScopedUserView(principal)
  const repo = repoFor(principal)

  if (!canManage) {
    const self = await repo.get<Member>('members', principal.uid)
    return self ? [self] : []
  }

  const [page, sites] = await Promise.all([
    repo.query<Member>('members', { limit: PAGE_LIMIT, orderBy: [asc('email')] }),
    sitesFor(principal),
  ])

  if (can(principal, 'view:user', ORG_WIDE)) return page.rows

  return page.rows.filter(
    (m) => m.uid === principal.uid || m.assignments.some((a) => grantIsInScope(principal, a, sites)),
  )
}

function hasScopedUserView(principal: Principal): boolean {
  return principal.assignments.some(
    (a) =>
      (a.role === 'region_admin' || a.role === 'entity_admin') &&
      can(principal, 'view:user', {
        siteId: a.scopeId ?? '',
        region: a.scopeId ?? '',
        entity: a.scopeId ?? '',
      }),
  )
}

/** Does one of the granter's grants cover where this assignment applies? */
function grantIsInScope(
  principal: Principal,
  assignment: RoleAssignment,
  sites: readonly RecordTarget[],
): boolean {
  // Reuse the assignment rule rather than reimplementing containment: a directory
  // filter that disagrees with the write check would show people you cannot edit,
  // or hide people you can.
  return refuseAssignment(principal, `__probe_${assignment.role}`, assignment, sites) !== 'outside_granter_scope'
}

export interface InviteInput {
  readonly email: string
  readonly displayName: string
  readonly assignments: readonly RoleAssignment[]
}

/**
 * Invite a member.
 *
 * Creates the Auth user if absent, writes the membership, and mints claims. The
 * order matters and is deliberate: claims are written LAST, because a member
 * document without claims is merely unable to sign in, whereas claims without a
 * member document is authority with no record of who granted it.
 */
export async function inviteMember(
  principal: Principal,
  input: InviteInput,
): Promise<{ uid: string }> {
  if (input.assignments.length === 0) {
    throw new AssignmentRefused('no_role', 'An invited member needs at least one role.')
  }

  const sites = await sitesFor(principal)
  const { directory } = getServerAuth()

  // Resolve the uid first: the assignment check needs a target uid, and an existing
  // user being re-invited must not be treated as a self-assignment by accident.
  const existing = await directory.findByEmail(input.email)
  const uid = existing?.uid ?? (await directory.createUser(input.email)).uid

  for (const assignment of input.assignments) {
    const refusal = refuseAssignment(principal, uid, assignment, sites)
    if (refusal) {
      throw new AssignmentRefused(
        refusal,
        REFUSAL_MESSAGES[refusal] ?? 'That assignment is not permitted.',
      )
    }
  }

  const repo = repoFor(principal)
  if (await repo.get<Member>('members', uid)) {
    throw new AssignmentRefused(
      'already_member',
      `${input.email} is already a member. Edit their roles instead.`,
    )
  }

  await repo.create<Omit<Member, 'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'>>(
    'members',
    {
      uid,
      email: input.email,
      displayName: input.displayName,
      assignments: input.assignments,
      status: 'invited',
      claimsVersion: 1,
      invitedBy: principal.uid,
      lastSignInAt: null,
      siteId: null,
      schemaVersion: 1,
      ...scopeSummary(input.assignments, sites),
    } as never,
    uid,
  )

  await directory.setMemberClaims(uid, principal.orgId, input.assignments, 1)
  return { uid }
}

/** Change a member's roles. */
export async function setAssignments(
  principal: Principal,
  uid: string,
  assignments: readonly RoleAssignment[],
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Member>('members', uid)
  if (!current || current.deletedAt !== null) throw new MemberNotFound(uid)

  const sites = await sitesFor(principal)

  for (const assignment of assignments) {
    const refusal = refuseAssignment(principal, uid, assignment, sites)
    if (refusal) {
      throw new AssignmentRefused(
        refusal,
        REFUSAL_MESSAGES[refusal] ?? 'That assignment is not permitted.',
      )
    }
  }

  // Removing a role is as consequential as adding one: the granter must also hold
  // authority over what is being taken away, or a Region Admin could strip a
  // colleague's grant in a region they do not administer.
  for (const removed of current.assignments) {
    if (assignments.some((a) => a.role === removed.role && a.scopeId === removed.scopeId)) continue
    const refusal = refuseAssignment(principal, uid, removed, sites)
    if (refusal) {
      throw new AssignmentRefused(
        refusal,
        `You cannot remove a role you could not grant: ${REFUSAL_MESSAGES[refusal] ?? ''}`.trim(),
      )
    }
  }

  const all = await repo.query<Member>('members', { limit: PAGE_LIMIT })
  if (wouldOrphanOrg(all.rows, { uid, assignments })) throw new WouldOrphanOrganization()

  const nextVersion = current.claimsVersion + 1
  await repo.update<Member>('members', uid, {
    assignments,
    claimsVersion: nextVersion,
    ...scopeSummary(assignments, sites),
  } as Partial<Member>)

  await getServerAuth().directory.setMemberClaims(
    uid,
    principal.orgId,
    assignments,
    nextVersion,
  )
}

/** Suspend or reinstate a member. */
export async function setMemberStatus(
  principal: Principal,
  uid: string,
  status: MemberStatus,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Member>('members', uid)
  if (!current || current.deletedAt !== null) throw new MemberNotFound(uid)

  if (uid === principal.uid) {
    throw new AssignmentRefused('self_assignment', REFUSAL_MESSAGES['self_assignment'] as string)
  }

  const sites = await sitesFor(principal)
  // Suspending someone requires authority over what they hold — otherwise a
  // Region Admin could disable an Admin.
  for (const held of current.assignments) {
    const refusal = refuseAssignment(principal, uid, held, sites)
    if (refusal) {
      throw new AssignmentRefused(
        refusal,
        REFUSAL_MESSAGES[refusal] ?? 'You cannot change this member.',
      )
    }
  }

  if (status !== 'active') {
    const all = await repo.query<Member>('members', { limit: PAGE_LIMIT })
    if (wouldOrphanOrgByRemoval(all.rows, uid)) throw new WouldOrphanOrganization()
  }

  await repo.update<Member>('members', uid, { status } as Partial<Member>)

  // Suspension has to take effect now, not when the session cookie expires in five
  // days. Revoking makes the next verifySession call reject it.
  if (status !== 'active') {
    await getServerAuth().directory.revokeTokens(uid)
  }
}

/**
 * Flattened scope, denormalised onto the member document.
 *
 * The Firestore read rule on /members tests `scopeRegion` and `scopeEntity` so a
 * Region or Entity Admin can read their slice of the directory. Rules cannot walk
 * an assignments array and join it against the site table, so the answer is
 * computed here and stored.
 */
function scopeSummary(
  assignments: readonly RoleAssignment[],
  sites: readonly RecordTarget[],
): { scopeRegion: string; scopeEntity: string } {
  for (const a of assignments) {
    if (ROLE_SCOPE[a.role] === 'region' && a.scopeId) return { scopeRegion: a.scopeId, scopeEntity: '' }
    if (ROLE_SCOPE[a.role] === 'entity' && a.scopeId) return { scopeRegion: '', scopeEntity: a.scopeId }
  }
  // A site-scoped member inherits their site's region and entity, so a Region
  // Admin can see the employees at their sites.
  for (const a of assignments) {
    if (ROLE_SCOPE[a.role] === 'site' && a.scopeId) {
      const site = sites.find((s) => s.siteId === a.scopeId)
      if (site) return { scopeRegion: site.region, scopeEntity: site.entity }
    }
  }
  return { scopeRegion: '', scopeEntity: '' }
}

/**
 * Whether this principal has authority over another member's membership.
 *
 * Exported because key granting needs exactly the same answer. Gating keys on org-wide
 * `edit:user` — which is Admin-only — meant a Region Admin could invite somebody and then
 * not finish the job, sending every new hire to an Admin for a second step. Keys follow
 * the role model, so they follow the authority that governs the role model too.
 */
export function canManageMember(principal: Principal, member: Member): boolean {
  if (member.uid === principal.uid) return false
  if (assignableRoles(principal).length === 0) return false
  if (can(principal, 'edit:user', ORG_WIDE)) return true

  // A member with no assignments yet is in scope for anyone who can assign roles: they
  // were just invited and have nothing to be out of scope of.
  if (member.assignments.length === 0) return true

  return member.assignments.some((a) => grantIsInScopeOf(principal, a))
}

/** Scope containment without the site list, using the assignment rule directly. */
function grantIsInScopeOf(principal: Principal, assignment: RoleAssignment): boolean {
  return principal.assignments.some((mine) =>
    assignmentCovers(mine, {
      siteId: assignment.scopeId ?? '',
      region: assignment.scopeId ?? '',
      entity: assignment.scopeId ?? '',
    }),
  )
}

/** One member by uid, without any authority check — callers apply their own. */
export async function getMember(principal: Principal, uid: string): Promise<Member | null> {
  return repoFor(principal).get<Member>('members', uid)
}
