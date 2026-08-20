// ─────────────────────────────────────────────────────────────────────────────
// The module registry — one entry per module, operational and administrative.
//
// A module is DATA here, not code. It declares its collection, its permission
// resource, which section it belongs to, and whether it raises actions.
// Everything the platform needs from a module is derived from this entry.
//
// This is the file that stops the reference implementation's shape from
// recurring: there, each module arrived as a ported app with its own auth
// context, service layer, UI kit and nav wiring, and `module-kit` — the shared
// abstraction meant to prevent exactly that — ended up used by one module out of
// sixteen. Here the home page, the permission checks and the Action Tracker all
// read this list, so a new module cannot arrive with its own version of any of
// them.
//
// `built` is honest rather than aspirational: the home page renders unbuilt
// modules as visibly unavailable instead of linking to a 404. A nav full of dead
// links is worse than a short nav.
// ─────────────────────────────────────────────────────────────────────────────

import type { Resource } from './rbac'
import type { ActionSource } from './action'

export const MODULE_GROUPS = ['operational', 'administration'] as const
export type ModuleGroup = (typeof MODULE_GROUPS)[number]

export const MODULE_GROUP_LABELS: Readonly<Record<ModuleGroup, string>> = {
  operational: 'Operational',
  administration: 'Administration',
}

export const MODULE_GROUP_DESCRIPTIONS: Readonly<Record<ModuleGroup, string>> = {
  operational: 'Day-to-day health and safety work — reporting, inspection, review and follow-up.',
  administration: 'Configuration and control — the estate, who may reach it, and what gets captured.',
}

export interface ModuleDefinition {
  readonly key: string
  readonly label: string
  /** Collection name under `organizations/{orgId}/`, or null for a settings area. */
  readonly collection: string | null
  readonly resource: Resource
  readonly group: ModuleGroup
  /** Route. Only meaningful when `built` is true. */
  readonly href: string
  /** One line, plain language — what a safety officer would call it. */
  readonly description: string
  /** Set when records in this module can raise CAPA actions. */
  readonly actionSource: ActionSource | null
  /** Sensitivity class its sealed fields use, if any. */
  readonly keyClass: 'general' | 'medical' | null
  /** Whether the module actually exists yet. */
  readonly built: boolean
}

export const MODULES: readonly ModuleDefinition[] = [
  // ── Operational ────────────────────────────────────────────────────────────
  {
    key: 'incidents',
    label: 'Incidents & Investigation',
    collection: 'incidents',
    resource: 'incident',
    group: 'operational',
    href: '/incidents',
    description:
      'Report incidents and near misses, classify severity, investigate root cause and track to closure.',
    actionSource: 'incident',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'injuries',
    label: 'Injury & Illness Records',
    collection: 'injuries',
    resource: 'injury',
    group: 'operational',
    href: '/incidents',
    description:
      'Per-person clinical records behind an incident. Readable only by roles holding the medical key.',
    actionSource: 'illness',
    keyClass: 'medical',
    built: true,
  },
  {
    key: 'equipment',
    label: 'Emergency Equipment',
    collection: 'equipment',
    resource: 'equipment',
    group: 'operational',
    href: '/equipment',
    description:
      'Extinguishers, AEDs and fire alarm devices — inspection rounds, service dates and defects.',
    actionSource: 'equipment',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'cctv',
    label: 'CCTV Management',
    collection: 'cctvCameras',
    resource: 'cctv',
    group: 'operational',
    href: '/cctv',
    description: 'Camera register, health checks and footage requests.',
    actionSource: 'cctv',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'drills',
    label: 'Mock Drills',
    collection: 'mockDrills',
    resource: 'drill',
    group: 'operational',
    href: '/drills',
    description: 'Plan and record evacuation drills, muster times and debrief actions.',
    actionSource: 'drill',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'committee',
    label: 'HSE Committee',
    collection: 'consultations',
    resource: 'committee',
    group: 'operational',
    href: '/committees',
    description: 'Committee meetings, attendance, minutes and the actions they raise.',
    actionSource: 'committee',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'risk',
    label: 'Risk Assessment',
    collection: 'riskAssessments',
    resource: 'risk',
    group: 'operational',
    href: '/risk',
    description: 'Hazard register with a likelihood-by-severity matrix and control effectiveness.',
    actionSource: 'risk',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'audit',
    label: 'Internal Audit',
    collection: 'auditFindings',
    resource: 'audit_finding',
    group: 'operational',
    href: '/audits',
    description: 'ISO 45001 audit plans, findings against clauses, and corrective actions.',
    actionSource: 'audit_finding',
    keyClass: 'general',
    built: true,
  },
  {
    key: 'actions',
    label: 'Action Tracker',
    collection: 'actions',
    resource: 'action',
    group: 'operational',
    href: '/actions',
    description:
      'Every corrective and preventive action from every module, in one list, with owners and due dates.',
    actionSource: null,
    keyClass: 'general',
    built: true,
  },
  {
    key: 'documents',
    label: 'Documents & SDS',
    collection: 'documents',
    resource: 'document',
    group: 'operational',
    href: '/documents',
    description: 'Controlled policies, procedures and safety data sheets with version history.',
    actionSource: null,
    keyClass: 'general',
    built: true,
  },
  {
    key: 'training',
    label: 'Training & Certification',
    collection: 'trainings',
    resource: 'training',
    group: 'operational',
    href: '/training',
    description: 'Courses, competency records and certificate expiry.',
    actionSource: null,
    keyClass: 'general',
    built: true,
  },
  {
    key: 'analytics',
    label: 'Analytics',
    collection: null,
    resource: 'analytics',
    group: 'operational',
    href: '/analytics',
    description: 'Safety metrics across sites — LTIFR, severity rate, compliance and trends.',
    actionSource: null,
    keyClass: null,
    built: true,
  },

  // ── Administration ─────────────────────────────────────────────────────────
  {
    key: 'sites',
    label: 'Site Repository',
    collection: 'sites',
    resource: 'site',
    group: 'administration',
    href: '/sites',
    description:
      'The estate, on a map and in a register. Every scope decision in the platform resolves through it.',
    actionSource: null,
    keyClass: 'general',
    built: true,
  },
  {
    key: 'users',
    label: 'Users & Roles',
    collection: 'members',
    resource: 'user',
    group: 'administration',
    href: '/users',
    description: 'Who belongs to the organization, and the roles and scopes they hold.',
    actionSource: null,
    keyClass: 'general',
    built: true,
  },
  {
    key: 'orgSettings',
    label: 'Organization Settings',
    collection: 'moduleSchemas',
    resource: 'org_settings',
    group: 'administration',
    href: '/settings',
    description:
      'Custom fields, reporting granularity and workflow stages — per module, per organization.',
    actionSource: null,
    keyClass: null,
    built: true,
  },
  {
    key: 'auditLog',
    label: 'Audit Trail',
    collection: 'auditLog',
    resource: 'audit_log',
    group: 'administration',
    href: '/audit-log',
    description: 'Append-only record of every change. Cannot be edited or deleted by anyone.',
    actionSource: null,
    keyClass: null,
    built: true,
  },
]

export const MODULE_BY_KEY: Readonly<Record<string, ModuleDefinition>> = Object.fromEntries(
  MODULES.map((m) => [m.key, m]),
)

/** Modules in one section, in declaration order. */
export const modulesInGroup = (group: ModuleGroup): ModuleDefinition[] =>
  MODULES.filter((m) => m.group === group)

/** Modules that feed the Action Tracker, derived rather than listed twice. */
export const ACTION_SOURCE_MODULES = MODULES.filter((m) => m.actionSource !== null)
