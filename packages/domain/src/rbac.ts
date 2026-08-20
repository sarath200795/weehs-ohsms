// ─────────────────────────────────────────────────────────────────────────────
// One role vocabulary for the whole platform.
//
// ── Why this file exists in this shape ───────────────────────────────────────
//
// The reference implementation carried EIGHT `AuthContext.jsx` adapters, one per
// ported module, each translating platform roles into that module's own private
// vocabulary. From src/modules/incidents/context/AuthContext.jsx:
//
//     "Adapter: the ported incident-ira code imports `useAuth` from its own
//      AuthContext (role vocabulary: reporter < investigator < admin). Map the
//      unified platform roles onto that vocabulary so the module's permission
//      checks (can(role, …)) work unchanged."
//
// Those adapters were the correct local fix for a structural problem: modules
// asked *what role is this person* and then decided for themselves what that
// role may do. Any two modules that disagree about the vocabulary then need a
// translation layer, and every new module needs another one.
//
// The bug that produced is visible in the reference: `auditor` had no counterpart
// in the incidents vocabulary, so it mapped to a value the module's `can()` did
// not recognise and EVERY check silently returned false. The adapter comment
// admits it — "read-only: unknown to the module's can() → all checks false".
//
// So: modules never ask about roles. Modules ask whether a principal holds a
// PERMISSION at a TARGET. Roles are named permission sets, defined once, here.
// There is no vocabulary to translate, so there is nothing for an adapter to do,
// and a module has no way to introduce a role vocabulary of its own.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Platform roles, as specified. This list is closed.
 *
 * Each role implies the ONE dimension it is scoped by (see ROLE_SCOPE). That
 * pairing is deliberate: it makes "an employee with org-wide reach" or "an
 * entity admin scoped to a site" unrepresentable rather than merely discouraged.
 */
export const ROLES = ['admin', 'region_admin', 'entity_admin', 'site_admin', 'employee'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  admin: 'Admin',
  region_admin: 'Region Admin',
  entity_admin: 'Entity Admin',
  site_admin: 'Site Admin',
  employee: 'Employee',
}

/**
 * The axes a grant can be scoped by.
 *
 * `region` and `entity` are INDEPENDENT axes above `site`, not levels of one
 * hierarchy. A site belongs to exactly one region and exactly one entity, so a
 * Region Admin covers their region across every entity, and an Entity Admin
 * covers their entity across every region. Their coverage overlaps without
 * either containing the other.
 *
 * This is why a scope check cannot be a level comparison: deciding whether a
 * region grant covers a record requires knowing which region that record's site
 * is in. Callers pass the record's placement (see `RecordTarget`).
 */
export const SCOPE_DIMENSIONS = ['org', 'region', 'entity', 'site'] as const
export type ScopeDimension = (typeof SCOPE_DIMENSIONS)[number]

export const ROLE_SCOPE: Readonly<Record<Role, ScopeDimension>> = {
  admin: 'org',
  region_admin: 'region',
  entity_admin: 'entity',
  site_admin: 'site',
  employee: 'site',
}

/**
 * One role held over one scope value.
 *
 * `scopeId` is the region name, entity name or site id, per the role's dimension.
 * It is null only for `admin`, whose dimension is the whole org.
 */
export interface RoleAssignment {
  readonly role: Role
  readonly scopeId: string | null
}

// ── Permissions ──────────────────────────────────────────────────────────────

export const PERMISSION_ACTIONS = ['view', 'create', 'edit', 'delete', 'export', 'import'] as const
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number]

export const RESOURCES = [
  'incident',
  'injury',
  'illness',
  'equipment',
  'cctv',
  'drill',
  'committee',
  'risk',
  'action',
  'document',
  'training',
  'audit_finding',
  'site',
  'user',
  'org_settings',
  'analytics',
  'audit_log',
] as const
export type Resource = (typeof RESOURCES)[number]

/** `verb:resource`, kept as a flat string so it is greppable in logs and tests. */
export type Permission = `${PermissionAction}:${Resource}`

export const ALL_PERMISSIONS: readonly Permission[] = PERMISSION_ACTIONS.flatMap((a) =>
  RESOURCES.map((r) => `${a}:${r}` as Permission),
)

const every = (actions: readonly PermissionAction[], resources: readonly Resource[]) =>
  actions.flatMap((a) => resources.map((r) => `${a}:${r}` as Permission))

/** Administrative resources no site-level role touches. */
const ADMIN_ONLY: readonly Resource[] = ['user', 'org_settings', 'audit_log']
const notAdminOnly = (r: Resource) => !ADMIN_ONLY.includes(r)

/** A Site Admin may see everything at their site. */
const SITE_ADMIN_VIEWABLE: readonly Resource[] = RESOURCES.filter(notAdminOnly)

/**
 * A Site Admin may AUTHOR everything at their site except two things.
 *
 * `risk` — the risk register is theirs to read and export but not to write.
 *
 * `site` — the registry entry that DEFINES their site. A site admin runs the
 * site; they do not decide what it is. This one is not a nicety: a site's region
 * and entity are the inputs every scope decision resolves through, so a site
 * admin who could edit their own registry entry could change their own scope, and
 * from there reach records they were never granted. Authority over the registry
 * belongs to the roles whose scope contains it.
 */
const SITE_ADMIN_WRITABLE: readonly Resource[] = RESOURCES.filter(
  (r) => notAdminOnly(r) && r !== 'risk' && r !== 'site',
)

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  // Full authority, org-wide.
  admin: ALL_PERMISSIONS,

  // Full authority over RECORDS, confined to their region by scope.
  //
  // `org_settings` is excluded entirely, not merely unreachable by scope. A module
  // schema decides what every site in the organization captures, so it is not a
  // regional decision — and relying on the scope check to refuse it left the
  // permission table saying one thing and the settings page another. The home page
  // then offered a tile that the page itself rejected, which reads as a broken app
  // rather than a working boundary.
  region_admin: ALL_PERMISSIONS.filter(
    (p) => !p.endsWith(':org_settings') && (!p.endsWith(':audit_log') || p === 'view:audit_log'),
  ),

  // Full authority over records, confined to their entity by scope.
  entity_admin: ALL_PERMISSIONS.filter(
    (p) => !p.endsWith(':org_settings') && (!p.endsWith(':audit_log') || p === 'view:audit_log'),
  ),

  // Create, Edit and Export on their own site's records, except that the risk
  // register is read-only to them: they may VIEW and EXPORT it but not author it.
  // No Delete and no Import at all — both are bulk, hard-to-reverse operations
  // reserved to the wider-scoped admins.
  site_admin: [
    ...every(['view', 'export'], SITE_ADMIN_VIEWABLE),
    ...every(['create', 'edit'], SITE_ADMIN_WRITABLE),
  ],

  // View their own site's records. Nothing else.
  employee: every(['view'], [
    'incident',
    'injury',
    'illness',
    'equipment',
    'cctv',
    'drill',
    'committee',
    'risk',
    'action',
    'document',
    'training',
    'audit_finding',
    'site',
  ]),
}

// ── Sensitive-field key classes ──────────────────────────────────────────────
//
// Reading a sealed field is a SEPARATE capability from reading the record. A
// principal can hold `view:injury` and still not see the clinical detail,
// because the medical key is only wrapped to the roles listed here — enforcement
// is cryptographic, the key is simply absent.
//
// Keeping this beside the permissions is what stops the two from drifting, which
// is the failure the reference's crypto/policy.js header warns about: a key
// class that does not line up with its access rule "either locks people out of
// data they are entitled to or hands it to people the rules refuse".

export const KEY_CLASSES = ['general', 'medical'] as const
export type KeyClass = (typeof KEY_CLASSES)[number]

export const KEY_CLASS_ROLES: Readonly<Record<KeyClass, readonly Role[]>> = {
  general: ['admin', 'region_admin', 'entity_admin', 'site_admin', 'employee'],
  // Clinical detail — injured person's identity, medication, first-aid detail,
  // medical records. Site Admin and Employee are deliberately absent: a Site
  // Admin CREATES and EDITS injury records without being able to read the
  // clinical fields back. Enforcement is cryptographic, not policy — the key is
  // never wrapped to them, so widening a Firestore rule by accident yields
  // ciphertext rather than a colleague's medication.
  medical: ['admin', 'region_admin', 'entity_admin'],
}

// ── Checking ─────────────────────────────────────────────────────────────────

/** The authenticated caller, built server-side from a verified token. */
export interface Principal {
  readonly uid: string
  readonly orgId: string
  readonly assignments: readonly RoleAssignment[]
}

/**
 * Where a record sits, so a grant on any axis can be tested against it.
 *
 * Every scoped record carries all three. Denormalising `region` and `entity`
 * onto the record — rather than resolving them from `siteId` at check time — is
 * what lets an authorization decision be made without a database read, which
 * matters because the decision happens on every request.
 */
export interface RecordTarget {
  readonly siteId: string
  readonly region: string
  readonly entity: string
}

/** Org-wide operations that belong to no single site. */
export const ORG_WIDE = 'org' as const
export type Target = RecordTarget | typeof ORG_WIDE

/** Does one assignment reach `target`? */
export function assignmentCovers(assignment: RoleAssignment, target: Target): boolean {
  const dimension = ROLE_SCOPE[assignment.role]
  if (dimension === 'org') return true
  // A scoped grant never reaches an org-wide operation.
  if (target === ORG_WIDE) return false
  if (assignment.scopeId === null) return false

  switch (dimension) {
    case 'region':
      return assignment.scopeId === target.region
    case 'entity':
      return assignment.scopeId === target.entity
    case 'site':
      return assignment.scopeId === target.siteId
    default:
      return false
  }
}

/**
 * The only authorization question a module may ask.
 *
 * There is deliberately no `hasRole()` export. Offering one would let a module
 * branch on role again and re-create the vocabulary problem this file removes.
 */
export function can(principal: Principal, permission: Permission, target: Target): boolean {
  for (const a of principal.assignments) {
    if (!ROLE_PERMISSIONS[a.role].includes(permission)) continue
    if (assignmentCovers(a, target)) return true
  }
  return false
}

/** Union of everything a principal may do, ignoring scope. For UI gating only. */
export function permissionsFor(assignments: readonly RoleAssignment[]): Set<Permission> {
  const out = new Set<Permission>()
  for (const a of assignments) for (const p of ROLE_PERMISSIONS[a.role]) out.add(p)
  return out
}

/** Which key classes this principal may hold a wrap for. */
export function keyClassesFor(principal: Principal): KeyClass[] {
  return KEY_CLASSES.filter((k) =>
    principal.assignments.some((a) => KEY_CLASS_ROLES[k].includes(a.role)),
  )
}

/** The site ids an assignment set reaches, given the org's site table. */
export function accessibleSites(
  principal: Principal,
  sites: readonly RecordTarget[],
): RecordTarget[] {
  return sites.filter((s) => principal.assignments.some((a) => assignmentCovers(a, s)))
}
