// ─────────────────────────────────────────────────────────────────────────────
// The membership WRITE path, against the emulator.
//
// `/members` has no client write path at all (rules/20-org.rules), so
// apps/web/src/server/members.ts is the only way a role assignment can change —
// which makes it the last line of defence rather than one of several. The rank and
// scope rules it calls are unit-tested in packages/domain/src/membership.test.ts;
// what is untested there is everything around them:
//
//   • that a refusal happens BEFORE anything is written, so a rejected invite
//     leaves no half-created member behind
//   • that the last-active-Admin check reads the members actually stored, not a
//     list a caller supplied
//   • that `scopeRegion` / `scopeEntity` are denormalised onto the document,
//     because the Firestore read rule on /members tests those two fields and a
//     rule cannot walk an assignments array and join it against the site table
//
// Mirrors members.ts rather than importing it: that module is `server-only` and
// pulls in Next's request context. The DOMAIN functions it calls are the real
// ones, which is where the authority decisions actually live.
//
// The Auth half of each write — creating the user, minting claims, revoking
// refresh tokens — is deliberately absent. `npm run rules:test` starts the
// Firestore emulator only (`emulators:exec --only firestore`), so calling Auth
// here would either fail or, worse, reach a real project. What that costs is
// coverage of claim minting; what it buys is a suite with no external dependency
// and no intermittent failure, and claims are asserted separately in the rules
// tests, which run against tokens shaped exactly as setMemberClaims mints them.
//
// Every test runs in its OWN org namespace. Members are queried collection-wide by
// wouldOrphanOrg, so a member left behind by a neighbouring test would change
// another test's verdict — the classic way an emulator suite becomes order-dependent.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ORG_WIDE,
  ROLE_SCOPE,
  assignableRoles,
  assignmentCovers,
  can,
  refuseAssignment,
  wouldOrphanOrg,
  wouldOrphanOrgByRemoval,
  type Member,
  type MemberStatus,
  type Principal,
  type RecordTarget,
  type Role,
  type RoleAssignment,
  type Site,
} from '@weehs/domain'
import { asc, type Repository } from '@weehs/ports'
import { createFirestoreRepository } from '../../packages/adapters-firebase/src/firestore-repository'

const PROJECT = 'demo-weehs-rules'
const NOW = '2026-08-17T09:00:00.000Z'
const PAGE_LIMIT = 500

let app: App
let db: Firestore

beforeAll(() => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `membership-test-${Date.now()}`)
  db = getFirestore(app)
})
afterAll(async () => {
  await deleteApp(app)
})

// ── The site table every namespace is seeded with ────────────────────────────
//
// Two regions and two entities that deliberately cross, so "inside my region" and
// "inside my entity" cannot both be satisfied by the same accident.
const SITES: readonly (RecordTarget & { code: string })[] = [
  { code: 'BLR001', siteId: 'BLR001', region: 'North', entity: 'COCO' },
  { code: 'DEL001', siteId: 'DEL001', region: 'North', entity: 'FOFO' },
  { code: 'MAA001', siteId: 'MAA001', region: 'South', entity: 'COCO' },
]

let namespaceCounter = 0
/**
 * Salted per run as well as per test.
 *
 * `emulators:exec` starts a clean emulator, so the counter alone would do — but a
 * suite that only passes because the datastore happened to be empty is one
 * `emulators:start` away from failing for a reason nobody would look for.
 */
const RUN = Date.now().toString(36)

/** A fresh, empty org for one test. See the header for why this is per-test. */
async function freshOrg(): Promise<string> {
  namespaceCounter += 1
  const orgId = `org_membership_${RUN}_${namespaceCounter}`
  const batch = db.batch()
  for (const site of SITES) {
    batch.set(db.doc(`organizations/${orgId}/sites/${site.code}`), {
      ...site,
      name: site.code,
      status: 'active',
      schemaVersion: 1,
      createdAt: NOW,
      createdBy: 'seed',
      updatedAt: NOW,
      updatedBy: 'seed',
      deletedAt: null,
      orgId,
    })
  }
  await batch.commit()
  return orgId
}

const repoFor = (p: Principal): Repository =>
  createFirestoreRepository({ db, now: () => NOW }, { orgId: p.orgId, actorUid: p.uid })

const who = (orgId: string, uid: string, assignments: readonly RoleAssignment[]): Principal => ({
  uid,
  orgId,
  assignments,
})

const grant = (role: Role, scopeId: string | null = null): RoleAssignment => ({ role, scopeId })

/** Seeds an existing member directly, bypassing the write path under test. */
async function seedMember(
  orgId: string,
  uid: string,
  assignments: readonly RoleAssignment[],
  status: MemberStatus = 'active',
): Promise<void> {
  await db.doc(`organizations/${orgId}/members/${uid}`).set({
    uid,
    email: `${uid}@example.com`,
    displayName: uid,
    assignments,
    status,
    claimsVersion: 1,
    invitedBy: null,
    lastSignInAt: null,
    schemaVersion: 1,
    orgId,
    createdAt: NOW,
    createdBy: 'seed',
    updatedAt: NOW,
    updatedBy: 'seed',
    deletedAt: null,
    ...scopeSummary(assignments, SITES),
  })
}

const readMember = async (orgId: string, uid: string): Promise<Member | null> => {
  const snap = await db.doc(`organizations/${orgId}/members/${uid}`).get()
  return snap.exists ? ({ id: snap.id, ...snap.data() } as Member) : null
}

// ── The mirrored write path ──────────────────────────────────────────────────

class Refused extends Error {
  constructor(readonly refusal: string) {
    super(refusal)
  }
}

/** Mirrors sitesFor: the FULL table, not the caller's accessible subset. */
async function sitesFor(principal: Principal): Promise<RecordTarget[]> {
  const page = await repoFor(principal).query<Site>('sites', {
    limit: PAGE_LIMIT,
    orderBy: [asc('code')],
  })
  return page.rows.map((s) => ({ siteId: s.siteId, region: s.region, entity: s.entity }))
}

/** Mirrors scopeSummary — the denormalisation the /members read rule depends on. */
function scopeSummary(
  assignments: readonly RoleAssignment[],
  sites: readonly RecordTarget[],
): { scopeRegion: string; scopeEntity: string } {
  for (const a of assignments) {
    if (ROLE_SCOPE[a.role] === 'region' && a.scopeId) {
      return { scopeRegion: a.scopeId, scopeEntity: '' }
    }
    if (ROLE_SCOPE[a.role] === 'entity' && a.scopeId) {
      return { scopeRegion: '', scopeEntity: a.scopeId }
    }
  }
  for (const a of assignments) {
    if (ROLE_SCOPE[a.role] === 'site' && a.scopeId) {
      const site = sites.find((s) => s.siteId === a.scopeId)
      if (site) return { scopeRegion: site.region, scopeEntity: site.entity }
    }
  }
  return { scopeRegion: '', scopeEntity: '' }
}

/** Mirrors inviteMember, minus the Auth user creation and claim minting. */
async function inviteMember(
  principal: Principal,
  input: { uid: string; email: string; displayName: string; assignments: readonly RoleAssignment[] },
): Promise<{ uid: string }> {
  if (input.assignments.length === 0) throw new Refused('no_role')

  const sites = await sitesFor(principal)
  for (const assignment of input.assignments) {
    const refusal = refuseAssignment(principal, input.uid, assignment, sites)
    if (refusal) throw new Refused(refusal)
  }

  const repo = repoFor(principal)
  if (await repo.get<Member>('members', input.uid)) throw new Refused('already_member')

  await repo.create<Record<string, unknown>>(
    'members',
    {
      uid: input.uid,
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
    },
    input.uid,
  )
  return { uid: input.uid }
}

/** Mirrors setAssignments, minus the claim refresh. */
async function setAssignments(
  principal: Principal,
  uid: string,
  assignments: readonly RoleAssignment[],
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Member>('members', uid)
  if (!current || current.deletedAt !== null) throw new Refused('not_found')

  const sites = await sitesFor(principal)

  for (const assignment of assignments) {
    const refusal = refuseAssignment(principal, uid, assignment, sites)
    if (refusal) throw new Refused(refusal)
  }

  // Removing a role is as consequential as adding one.
  for (const removed of current.assignments) {
    if (assignments.some((a) => a.role === removed.role && a.scopeId === removed.scopeId)) continue
    const refusal = refuseAssignment(principal, uid, removed, sites)
    if (refusal) throw new Refused(refusal)
  }

  const all = await repo.query<Member>('members', { limit: PAGE_LIMIT })
  if (wouldOrphanOrg(all.rows, { uid, assignments })) throw new Refused('would_orphan')

  await repo.update<Member>('members', uid, {
    assignments,
    claimsVersion: current.claimsVersion + 1,
    ...scopeSummary(assignments, sites),
  } as Partial<Member>)
}

/** Mirrors setMemberStatus, minus the refresh-token revocation. */
async function setMemberStatus(
  principal: Principal,
  uid: string,
  status: MemberStatus,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Member>('members', uid)
  if (!current || current.deletedAt !== null) throw new Refused('not_found')

  if (uid === principal.uid) throw new Refused('self_assignment')

  const sites = await sitesFor(principal)
  for (const held of current.assignments) {
    const refusal = refuseAssignment(principal, uid, held, sites)
    if (refusal) throw new Refused(refusal)
  }

  if (status !== 'active') {
    const all = await repo.query<Member>('members', { limit: PAGE_LIMIT })
    if (wouldOrphanOrgByRemoval(all.rows, uid)) throw new Refused('would_orphan')
  }

  await repo.update<Member>('members', uid, { status } as Partial<Member>)
}

/** Mirrors canManageMember. Pure, but exercised here against STORED members. */
function canManageMember(principal: Principal, member: Member): boolean {
  if (member.uid === principal.uid) return false
  if (assignableRoles(principal).length === 0) return false
  if (can(principal, 'edit:user', ORG_WIDE)) return true
  if (member.assignments.length === 0) return true

  return member.assignments.some((a) =>
    principal.assignments.some((mine) =>
      assignmentCovers(mine, {
        siteId: a.scopeId ?? '',
        region: a.scopeId ?? '',
        entity: a.scopeId ?? '',
      }),
    ),
  )
}

/** Runs `fn`, returning the refusal reason or null when it succeeded. */
async function refusalOf(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn()
    return null
  } catch (error) {
    if (error instanceof Refused) return error.refusal
    throw error
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('inviting a member writes a complete record, or nothing at all', () => {
  it('an Admin invites an employee and the document lands with its scope summary', async () => {
    const org = await freshOrg()
    const admin = who(org, 'u_admin', [grant('admin', null)])

    await inviteMember(admin, {
      uid: 'u_new',
      email: 'new@example.com',
      displayName: 'New Person',
      assignments: [grant('employee', 'BLR001')],
    })

    const stored = await readMember(org, 'u_new')
    expect(stored?.status).toBe('invited')
    expect(stored?.invitedBy).toBe('u_admin')
    expect(stored?.claimsVersion).toBe(1)
    // Denormalised from the site table, because the Firestore read rule on
    // /members tests these two fields and cannot perform the join itself.
    expect(stored).toMatchObject({ scopeRegion: 'North', scopeEntity: 'COCO' })
  })

  it('a Region Admin invites inside their own region', async () => {
    const org = await freshOrg()
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    await inviteMember(north, {
      uid: 'u_hire',
      email: 'hire@example.com',
      displayName: 'Hire',
      assignments: [grant('employee', 'DEL001')],
    })

    expect((await readMember(org, 'u_hire'))?.status).toBe('invited')
  })

  it('a refused invite leaves NOTHING behind', async () => {
    // The property the mirrored ordering exists for: every refusal is decided
    // before the create. A half-written member would be a person who cannot sign in
    // and cannot be re-invited, because the duplicate check would find them.
    const org = await freshOrg()
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    const refusal = await refusalOf(() =>
      inviteMember(north, {
        uid: 'u_south',
        email: 'south@example.com',
        displayName: 'South',
        assignments: [grant('employee', 'MAA001')],
      }),
    )

    expect(refusal).toBe('outside_granter_scope')
    expect(await readMember(org, 'u_south')).toBeNull()
  })

  it('refuses an invite with no role at all', async () => {
    // A member with no assignments is a person the permission model has no answer
    // for: every check returns false and nothing explains why.
    const org = await freshOrg()
    const admin = who(org, 'u_admin', [grant('admin', null)])

    expect(
      await refusalOf(() =>
        inviteMember(admin, {
          uid: 'u_nobody',
          email: 'nobody@example.com',
          displayName: 'Nobody',
          assignments: [],
        }),
      ),
    ).toBe('no_role')
    expect(await readMember(org, 'u_nobody')).toBeNull()
  })

  it('refuses a second invite for somebody already a member', async () => {
    const org = await freshOrg()
    const admin = who(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_existing', [grant('employee', 'BLR001')])

    expect(
      await refusalOf(() =>
        inviteMember(admin, {
          uid: 'u_existing',
          email: 'existing@example.com',
          displayName: 'Existing',
          assignments: [grant('site_admin', 'BLR001')],
        }),
      ),
    ).toBe('already_member')

    // And the existing record is untouched — a re-invite must not quietly overwrite
    // somebody's roles.
    expect((await readMember(org, 'u_existing'))?.assignments).toEqual([
      { role: 'employee', scopeId: 'BLR001' },
    ])
  })
})

describe('nobody changes their own authority', () => {
  it('an ADMIN cannot re-assign their own roles', async () => {
    // Refused even at the top, and deliberately. An Admin editing their own roles is
    // how the last Admin demotes themselves and locks everyone out of user
    // management permanently — recoverable only with direct database access.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    const admin = who(org, 'u_admin', [grant('admin', null)])

    expect(await refusalOf(() => setAssignments(admin, 'u_admin', [grant('employee', 'BLR001')])))
      .toBe('self_assignment')

    expect((await readMember(org, 'u_admin'))?.assignments).toEqual([
      { role: 'admin', scopeId: null },
    ])
  })

  it('an Admin cannot re-grant themselves the same role either', async () => {
    // The refusal is on the TARGET, not on whether the change is harmful — because
    // deciding harm case by case is what lets the harmful case through.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    const admin = who(org, 'u_admin', [grant('admin', null)])

    expect(await refusalOf(() => setAssignments(admin, 'u_admin', [grant('admin', null)]))).toBe(
      'self_assignment',
    )
  })

  it('a Region Admin cannot promote themselves', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_north', [grant('region_admin', 'North')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(await refusalOf(() => setAssignments(north, 'u_north', [grant('admin', null)]))).toBe(
      'self_assignment',
    )
  })

  it('nor suspend themselves', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_north', [grant('region_admin', 'North')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(await refusalOf(() => setMemberStatus(north, 'u_north', 'suspended'))).toBe(
      'self_assignment',
    )
    expect((await readMember(org, 'u_north'))?.status).toBe('active')
  })
})

describe('nobody hands out authority they do not hold', () => {
  it('a Region Admin cannot make somebody an Admin', async () => {
    // The two-step escalation this rule exists to prevent: create a user, make them
    // an Admin, and every scope check elsewhere is then working correctly on a
    // membership that should never have existed.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(await refusalOf(() => setAssignments(north, 'u_target', [grant('admin', null)]))).toBe(
      'outranks_granter',
    )
    expect((await readMember(org, 'u_target'))?.assignments).toEqual([
      { role: 'employee', scopeId: 'BLR001' },
    ])
  })

  it('nor another Region Admin — a peer rank is still not strictly below', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(
      await refusalOf(() => setAssignments(north, 'u_target', [grant('region_admin', 'North')])),
    ).toBe('outranks_granter')
  })

  it('nor an Entity Admin, whose reach extends into regions they do not hold', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(
      await refusalOf(() => setAssignments(north, 'u_target', [grant('entity_admin', 'COCO')])),
    ).toBe('outranks_granter')
  })

  it('a Site Admin cannot manage users at all', async () => {
    // Their authority is over their site's RECORDS, not over who may reach them.
    // Their permission set contains no `user` resource, so allowing it here would
    // put the domain and the permission table into disagreement.
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const siteAdmin = who(org, 'u_site', [grant('site_admin', 'BLR001')])

    expect(
      await refusalOf(() => setAssignments(siteAdmin, 'u_target', [grant('employee', 'BLR001')])),
    ).toBe('cannot_manage_users')
  })

  it('a Region Admin CAN grant a site admin inside their region', async () => {
    // The positive case, so the refusals above are shown to be about rank and scope
    // rather than about the path being closed altogether.
    const org = await freshOrg()
    // An active Admin has to exist, or the orphan guard refuses every write in the
    // org — including ones that have nothing to do with the admin role.
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    await setAssignments(north, 'u_target', [grant('site_admin', 'BLR001')])

    const stored = await readMember(org, 'u_target')
    expect(stored?.assignments).toEqual([{ role: 'site_admin', scopeId: 'BLR001' }])
    // Bumped, because the token now carries different authority. A stale token that
    // still matched would be authority nobody granted.
    expect(stored?.claimsVersion).toBe(2)
  })
})

describe('a grant must land inside a scope the granter already holds', () => {
  it('a North Region Admin cannot grant at a South site', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(
      await refusalOf(() => setAssignments(north, 'u_target', [grant('site_admin', 'MAA001')])),
    ).toBe('outside_granter_scope')
  })

  it('a COCO Entity Admin reaches a COCO site in another region', async () => {
    // The axes are independent: MAA001 is COCO in South. Resolving this requires the
    // SITE TABLE, which is why sitesFor reads the whole register rather than the
    // caller's accessible subset.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const coco = who(org, 'u_coco', [grant('entity_admin', 'COCO')])

    await setAssignments(coco, 'u_target', [grant('site_admin', 'MAA001')])
    expect((await readMember(org, 'u_target'))?.assignments).toEqual([
      { role: 'site_admin', scopeId: 'MAA001' },
    ])
  })

  it('and stops at a FOFO site in its own region', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const coco = who(org, 'u_coco', [grant('entity_admin', 'COCO')])

    expect(
      await refusalOf(() => setAssignments(coco, 'u_target', [grant('site_admin', 'DEL001')])),
    ).toBe('outside_granter_scope')
  })

  it('a grant at a site that is not in the register is refused, not silently allowed', async () => {
    // A missing site must read as "outside your scope" rather than fall through to
    // permitted, which is the failure mode of a lookup that returns undefined.
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(
      await refusalOf(() => setAssignments(north, 'u_target', [grant('site_admin', 'GHOST01')])),
    ).toBe('outside_granter_scope')
  })

  it('removing a role needs the same authority as granting it', async () => {
    // Otherwise a North Region Admin could strip a colleague's grant in a region
    // they do not administer — a demotion they could not have made in the first place.
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('site_admin', 'MAA001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(
      await refusalOf(() => setAssignments(north, 'u_target', [grant('employee', 'BLR001')])),
    ).toBe('outside_granter_scope')

    expect((await readMember(org, 'u_target'))?.assignments).toEqual([
      { role: 'site_admin', scopeId: 'MAA001' },
    ])
  })
})

describe('the last active Admin cannot be removed', () => {
  it('demoting an Admin is allowed while another active Admin remains', async () => {
    // An org with no Admin cannot appoint one, because user management is
    // Admin-gated. The state is unrecoverable without direct database access, so it
    // is checked against what is actually STORED rather than against a caller's list.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_other', [grant('admin', null)])
    const other = who(org, 'u_other', [grant('admin', null)])

    // u_other demotes u_admin; u_other themselves is an active Admin, so this must
    // succeed — the check is about the org's remaining Admins, not about the target.
    await setAssignments(other, 'u_admin', [grant('employee', 'BLR001')])
    expect((await readMember(org, 'u_admin'))?.assignments).toEqual([
      { role: 'employee', scopeId: 'BLR001' },
    ])
  })

  it('and refuses once that leaves nobody', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_other', [grant('admin', null)])
    const admin = who(org, 'u_admin', [grant('admin', null)])

    // u_admin demotes the only OTHER Admin, leaving themselves — allowed.
    await setAssignments(admin, 'u_other', [grant('employee', 'BLR001')])
    // Now u_other, still holding an Admin principal from a token minted before the
    // change, tries to demote u_admin. Nobody would be left.
    const other = who(org, 'u_other', [grant('admin', null)])
    expect(
      await refusalOf(() => setAssignments(other, 'u_admin', [grant('employee', 'BLR001')])),
    ).toBe('would_orphan')

    expect((await readMember(org, 'u_admin'))?.assignments).toEqual([
      { role: 'admin', scopeId: null },
    ])
  })

  it('suspending the last active Admin is refused', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_peer', [grant('admin', null)])
    const peer = who(org, 'u_peer', [grant('admin', null)])

    // Suspend one of the two: fine, one active Admin remains.
    await setMemberStatus(peer, 'u_admin', 'suspended')
    expect((await readMember(org, 'u_admin'))?.status).toBe('suspended')

    // Now the reverse, which would leave none.
    const admin = who(org, 'u_admin', [grant('admin', null)])
    expect(await refusalOf(() => setMemberStatus(admin, 'u_peer', 'suspended'))).toBe(
      'would_orphan',
    )
    expect((await readMember(org, 'u_peer'))?.status).toBe('active')
  })

  it('an INVITED Admin is not a way back in', async () => {
    // Counting them would leave the org locked out while the check reported it safe:
    // an invited Admin has never signed in, and a suspended one cannot.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_pending', [grant('admin', null)], 'invited')
    await seedMember(org, 'u_peer', [grant('admin', null)])

    const peer = who(org, 'u_peer', [grant('admin', null)])
    await setAssignments(peer, 'u_admin', [grant('employee', 'BLR001')])

    // Only u_peer is an active Admin now. Demoting them is refused despite u_pending
    // holding the admin role on paper.
    const admin = who(org, 'u_admin', [grant('admin', null)])
    expect(
      await refusalOf(() => setAssignments(admin, 'u_peer', [grant('employee', 'BLR001')])),
    ).toBe('would_orphan')
  })

  it('reinstating a suspended member is never blocked by the orphan check', async () => {
    // The check applies to removal only. Refusing a reinstatement would be a
    // one-way door out of the exact state it exists to prevent.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_suspended', [grant('employee', 'BLR001')], 'suspended')
    const admin = who(org, 'u_admin', [grant('admin', null)])

    await setMemberStatus(admin, 'u_suspended', 'active')
    expect((await readMember(org, 'u_suspended'))?.status).toBe('active')
  })

  it('a Region Admin cannot suspend an Admin', async () => {
    // Suspending somebody requires authority over what they HOLD. Without it, a
    // Region Admin could disable every Admin one at a time and inherit the org.
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(await refusalOf(() => setMemberStatus(north, 'u_admin', 'suspended'))).toBe(
      'outranks_granter',
    )
    expect((await readMember(org, 'u_admin'))?.status).toBe('active')
  })

  it('a Region Admin cannot suspend somebody scoped outside their region', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_south', [grant('site_admin', 'MAA001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    expect(await refusalOf(() => setMemberStatus(north, 'u_south', 'suspended'))).toBe(
      'outside_granter_scope',
    )
  })

  it('but may suspend a site admin inside it', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_site', [grant('site_admin', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])

    await setMemberStatus(north, 'u_site', 'suspended')
    expect((await readMember(org, 'u_site'))?.status).toBe('suspended')
  })
})

describe('canManageMember answers the same question as the write path', () => {
  // Exported so key granting can ask it too: gating keys on org-wide `edit:user`
  // meant a Region Admin could invite somebody and then not finish the job.
  it('is false for yourself, whatever your rank', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    const admin = who(org, 'u_admin', [grant('admin', null)])
    const self = await readMember(org, 'u_admin')

    expect(canManageMember(admin, self as Member)).toBe(false)
  })

  it('is false for a Site Admin, who manages records rather than people', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('employee', 'BLR001')])
    const siteAdmin = who(org, 'u_site', [grant('site_admin', 'BLR001')])
    const target = await readMember(org, 'u_target')

    expect(canManageMember(siteAdmin, target as Member)).toBe(false)
  })

  it('is true for an Admin over anybody else', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_target', [grant('region_admin', 'North')])
    const admin = who(org, 'u_admin', [grant('admin', null)])
    const target = await readMember(org, 'u_target')

    expect(canManageMember(admin, target as Member)).toBe(true)
  })

  it('is false for a Region Admin looking at an Admin', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])
    const target = await readMember(org, 'u_admin')

    expect(canManageMember(north, target as Member)).toBe(false)
  })

  // ── KNOWN GAP, characterised rather than asserted ──────────────────────────
  //
  // `canManageMember` is documented as the answer key granting asks, precisely so a
  // Region Admin who invites somebody can finish the job rather than "sending every
  // new hire to an Admin for a second step" (apps/web/src/server/members.ts, the
  // docblock above canManageMember). It does not deliver that.
  //
  // `grantIsInScopeOf` compares WITHOUT the site table: it builds the probe target
  // as `{ siteId: scopeId, region: scopeId, entity: scopeId }`, so a Region Admin
  // for 'North' looking at a member scoped to site 'BLR001' compares 'North' with
  // 'BLR001' and gets false — for every site-scoped member, in every region. The
  // WRITE path resolves the same question correctly, because refuseAssignment is
  // given the site register.
  //
  // Pinned in the direction the code ACTUALLY behaves so the suite stays honest.
  // Not fixed here: members.ts is under apps/web/src, which this task does not own,
  // and the fix (pass the site table through, as sitesFor already does for the
  // write path) changes who may grant keys — a change that belongs beside
  // packages/domain/src/rbac.ts rather than in a test.
  it('KNOWN GAP: is false for a Region Admin looking at a site admin IN their region', async () => {
    const org = await freshOrg()
    await seedMember(org, 'u_admin', [grant('admin', null)])
    await seedMember(org, 'u_site', [grant('site_admin', 'BLR001')])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])
    const target = await readMember(org, 'u_site')

    expect(canManageMember(north, target as Member)).toBe(false)

    // …even though the write path lets that same Region Admin set exactly this
    // assignment, which is what makes the disagreement a bug rather than a policy.
    await setAssignments(north, 'u_site', [grant('site_admin', 'BLR001')])
    expect((await readMember(org, 'u_site'))?.assignments).toEqual([
      { role: 'site_admin', scopeId: 'BLR001' },
    ])
  })

  it('is true for a freshly invited member with no assignments yet', async () => {
    // They were just invited and have nothing to be out of scope of. Returning false
    // here is what previously sent every new hire to an Admin for a second step.
    const org = await freshOrg()
    await seedMember(org, 'u_fresh', [])
    const north = who(org, 'u_north', [grant('region_admin', 'North')])
    const target = await readMember(org, 'u_fresh')

    expect(canManageMember(north, target as Member)).toBe(true)
  })
})

describe('membership writes stay inside their tenant', () => {
  it('a principal bound to one org cannot see another org’s members', async () => {
    // The repository binds the orgId into every path, so there is no call site that
    // can forget it. Asserted here because membership is the collection where a
    // cross-tenant read would be a directory of another customer's staff.
    const orgA = await freshOrg()
    const orgB = await freshOrg()
    await seedMember(orgB, 'u_theirs', [grant('admin', null)])

    const admin = who(orgA, 'u_admin', [grant('admin', null)])
    const page = await repoFor(admin).query<Member>('members', { limit: 50 })

    expect(page.rows.map((m) => m.uid)).not.toContain('u_theirs')
  })

  it('and the orphan check counts only its own org’s Admins', async () => {
    // If it counted across tenants, a busy neighbouring org would make it possible to
    // remove the last Admin here — the failure that a shared emulator makes easy to
    // introduce and hard to notice.
    const orgA = await freshOrg()
    const orgB = await freshOrg()
    await seedMember(orgB, 'u_elsewhere', [grant('admin', null)])
    await seedMember(orgA, 'u_admin', [grant('admin', null)])
    await seedMember(orgA, 'u_peer', [grant('admin', null)])

    const peer = who(orgA, 'u_peer', [grant('admin', null)])
    await setAssignments(peer, 'u_admin', [grant('employee', 'BLR001')])

    const admin = who(orgA, 'u_admin', [grant('admin', null)])
    expect(
      await refusalOf(() => setAssignments(admin, 'u_peer', [grant('employee', 'BLR001')])),
    ).toBe('would_orphan')
  })
})
