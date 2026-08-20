// ─────────────────────────────────────────────────────────────────────────────
// Custom-claim encoding — the one place the token format is defined.
//
// The Firestore rules and the API layer both read a caller's grants, and they
// must agree exactly. `rules/10-helpers.rules` tests membership with
// `grants.hasAny([role + ':' + scopeId])`, so this file owns the string format
// that produces, and its tests are what stop the two from drifting.
//
// ── Why a list of strings ────────────────────────────────────────────────────
//
// Custom claims are capped at 1000 bytes and the rules language has no support
// for a list of maps, so `[{role, scopeId}]` is not an option. `role:scopeId`
// strings are comparable with `hasAny` and compact.
//
// This encoding is only viable because of the role model: every grant is ONE role
// at ONE scope value. A model where a site admin held an arbitrary list of sites
// would overflow the claim budget for a large org and force a per-document
// `get()` in the rules — a document read on every row of every query.
// ─────────────────────────────────────────────────────────────────────────────

import {
  KEY_CLASS_ROLES,
  ROLES,
  ROLE_SCOPE,
  type KeyClass,
  type Principal,
  type Role,
  type RoleAssignment,
} from '@weehs/domain'

/** Admin is org-wide, so it has no scope value. `*` marks that in the claim. */
export const ORG_SCOPE_TOKEN = '*'

const ROLE_SET = new Set<string>(ROLES)

export interface WeehsClaims {
  readonly orgId: string
  readonly grants: readonly string[]
  /** Whether the caller holds the medical key class. Read by storage.rules. */
  readonly med: boolean
  /** Bumped to force a token refresh when a membership changes. */
  readonly v: number
}

export function encodeGrant(assignment: RoleAssignment): string {
  const scope =
    ROLE_SCOPE[assignment.role] === 'org' ? ORG_SCOPE_TOKEN : (assignment.scopeId ?? '')
  return `${assignment.role}:${scope}`
}

/**
 * Parse the grant list from a token.
 *
 * Anything unrecognised is DROPPED rather than coerced. A malformed claim is
 * either a provisioning bug or a forged token, and the safe reading of "I don't
 * understand this grant" is "you don't have it". The reference implementation
 * failed the other way round: its role adapter mapped an unknown role to a
 * default (`ROLE_MAP[a.role] || 'reporter'`), which silently invented an
 * authority level for a value nobody had checked.
 */
export function parseGrants(raw: unknown): RoleAssignment[] {
  if (!Array.isArray(raw)) return []

  const out: RoleAssignment[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue

    // Split on the FIRST colon only: a site id could in principle contain one,
    // and splitting on all of them would silently truncate the scope.
    const sep = entry.indexOf(':')
    if (sep <= 0) continue

    const role = entry.slice(0, sep)
    const scope = entry.slice(sep + 1)
    if (!ROLE_SET.has(role)) continue

    const typedRole = role as Role
    if (ROLE_SCOPE[typedRole] === 'org') {
      out.push({ role: typedRole, scopeId: null })
      continue
    }

    // A scoped role with no scope value reaches nothing, so it is not an
    // assignment. Keeping it would create a grant whose coverage depends on every
    // downstream null check being right.
    if (scope === '' || scope === ORG_SCOPE_TOKEN) continue
    out.push({ role: typedRole, scopeId: scope })
  }
  return out
}

/** Key classes implied by a set of assignments. Derived, never taken on trust. */
export function keyClassesForAssignments(assignments: readonly RoleAssignment[]): KeyClass[] {
  return (Object.keys(KEY_CLASS_ROLES) as KeyClass[]).filter((k) =>
    assignments.some((a) => KEY_CLASS_ROLES[k].includes(a.role)),
  )
}

/** Build the claim payload for a member. Called when a membership changes. */
export function buildClaims(
  orgId: string,
  assignments: readonly RoleAssignment[],
  version: number,
): WeehsClaims {
  return {
    orgId,
    grants: assignments.map(encodeGrant),
    med: keyClassesForAssignments(assignments).includes('medical'),
    v: version,
  }
}

/**
 * Build a Principal from a verified token's claims.
 *
 * Returns null when the token carries no usable identity — an account that
 * authenticated but has not been provisioned into an org. Null rather than a
 * Principal with no assignments, because an empty-assignment Principal reads as
 * "a member with no permissions" and would flow through the app as a legitimate
 * caller; the honest answer is that there is no principal here yet.
 *
 * Note what is NOT trusted: the `med` claim is recomputed from the assignments
 * rather than read. The claim exists so storage.rules can test it without
 * resolving a record's region, but rules are defence in depth — the API layer
 * derives authority from the role model itself, so a stale or tampered `med` in a
 * token cannot widen access on the path that matters.
 */
export function principalFromClaims(uid: string, claims: Record<string, unknown>): Principal | null {
  const orgId = claims['orgId']
  if (typeof orgId !== 'string' || orgId === '') return null

  const assignments = parseGrants(claims['grants'])
  if (assignments.length === 0) return null

  return { uid, orgId, assignments }
}
