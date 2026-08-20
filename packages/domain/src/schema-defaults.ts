// ─────────────────────────────────────────────────────────────────────────────
// Default schemas, seeded per organization.
//
// Every module ships with a working schema so an org is usable before anyone opens
// Organization Settings. The field definitions come from a real production OHSMS
// rather than being invented — including the parts that look arbitrary and are not,
// like the ~70 body-part regions and the five formal RCA methods.
//
// `core: true` marks fields defined in code: anything a query filters on, a
// security rule reads, or a statutory report needs. Org admins may relabel,
// reorder and add help to a core field, but not delete it or change its type or
// sensitivity — see assessSchemaChange.
//
// ── Which fields are encrypted, and why these ────────────────────────────────
//
// The split follows the rule that anything a list filters, sorts or aggregates on
// must stay plain, because encrypted values are opaque to the datastore. So
// classification, severity, dates, site and the coarse body-part CATEGORY are
// plain; the injured person's identity, the clinical detail and the free-text
// narrative are sealed. That is what lets Analytics work at all while keeping
// special-category health data out of reach of the platform operator.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldDefinition, GranularityConfig, ModuleSchema } from './schema'
import { CCTV_SCHEMAS } from './schemas/cctv'
import { COMMITTEE_SCHEMAS } from './schemas/committee'
import { TRAINING_SCHEMAS } from './schemas/training'
import { DRILL_MODULE_ID } from './drill'
import { DRILL_SCHEMA } from './schemas/drill'
import { DOCUMENT_MODULE_ID, DOCUMENT_SCHEMA } from './schemas/document'
import { AUDIT_MODULE_ID, FINDING_MODULE_ID } from './audit-finding'
import { AUDIT_SCHEMA, FINDING_SCHEMA } from './schemas/internal-audit'

const SEEDED_AT = '1970-01-01T00:00:00.000Z'

const f = (key: string, label: string, over: Partial<FieldDefinition> = {}): FieldDefinition => ({
  key,
  label,
  type: 'text',
  required: false,
  sensitivity: 'plain',
  order: 0,
  core: true,
  ...over,
})

// ── Incidents ────────────────────────────────────────────────────────────────

/** RIDDOR-aligned categories of accident. */
const HSE_CATEGORIES = [
  'Slip, Trip or Fall (same level)',
  'Fall from Height',
  'Struck by Moving / Falling Object',
  'Contact with Machinery',
  'Manual Handling / Lifting',
  'Struck by Vehicle',
  'Contact with Electricity',
  'Exposure to Harmful Substance',
  'Fire / Explosion',
  'Act of Violence / Assault',
  'Other',
]

/** The five formal root-cause methods the reference supported. */
const RCA_METHODS = [
  '5-Why Analysis',
  'Fishbone (Ishikawa)',
  'Bow-Tie Analysis',
  'Fault Tree Analysis',
  'Event Tree Analysis',
]

/**
 * Kinds of place a lesson gets deployed to, carried over from the reference.
 *
 * A controlled list rather than free text, and kinds of place rather than the org's own
 * sites: horizontal deployment answers "where else does this hazard exist", and the
 * answer is usually "every loading dock", not "the Bengaluru loading dock". A dynamic
 * list of sites also cannot live in a schema, which is fixed at publish time.
 */
const HORIZONTAL_LOCATIONS = [
  'Office',
  'Production Floor',
  'Warehouse',
  'Loading Dock',
  'Workshop',
  'Laboratory',
  'Construction Site',
  'Car Park',
  'Canteen / Kitchen',
  'Outdoor / Yard',
  'Other',
]

const INCIDENT_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: ['near_miss', 'first_aid', 'lost_time', 'reportable', 'property_damage'],
  workflow: ['reporting', 'investigation_team', 'investigation', 'capa', 'horizontal', 'closed'],
  slaDays: { reporting: 1, investigation: 7, capa: 30 },
  numbering: { prefix: 'INC', scope: 'site', reset: 'yearly' },
}

const INCIDENT_FIELDS: FieldDefinition[] = [
  f('classification', 'Type of incident', {
    type: 'select',
    required: true,
    order: 10,
    group: 'What happened',
    options: INCIDENT_GRANULARITY.classifications,
    help: 'Near miss and property damage need no per-person injury report.',
  }),
  f('severity', 'Severity', {
    type: 'select',
    required: true,
    order: 20,
    group: 'What happened',
    options: ['low', 'medium', 'high', 'critical'],
  }),
  f('hseCategory', 'Kind of accident', {
    type: 'select',
    order: 30,
    group: 'What happened',
    options: HSE_CATEGORIES,
  }),
  // ONE stored field, TWO inputs. The label says "date" because that is what this
  // control's date half captures; the wizard renders a time picker beside it and stores
  // the combined wall-clock instant here. Everything downstream — the reference-number
  // year, the statutory clock, the analytics buckets — reads this one value, so splitting
  // it into two stored fields would create two things to keep in step. See
  // combineOccurredAt in incident.ts for why no time zone is applied.
  f('occurredAt', 'Date of incident', {
    type: 'date',
    required: true,
    order: 40,
    group: 'When',
    help: 'The time of day is captured beside it — shift, handover and fatigue are the factors it reveals.',
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 50, group: 'Where' }),
  f('locationDetail', 'Where on site', {
    order: 60,
    group: 'Where',
    help: 'Building, floor, zone or a landmark someone unfamiliar could find.',
  }),
  // Free text describing the event. Sealed: it routinely names people and
  // speculates about fault.
  f('narrative', 'What happened', {
    type: 'textarea',
    required: true,
    order: 70,
    group: 'What happened',
    sensitivity: 'encrypted:general',
  }),
  f('immediateAction', 'Immediate action taken', {
    type: 'textarea',
    order: 80,
    group: 'What happened',
    sensitivity: 'encrypted:general',
  }),
  // Sealed for the same reason as the narrative: it is a list of named colleagues placed
  // at the scene of something that went wrong, and being on it is not a fact the whole
  // organisation needs to be able to read.
  f('affectedPersonnel', 'Affected personnel', {
    type: 'textarea',
    order: 85,
    group: 'People',
    sensitivity: 'encrypted:general',
    icon: 'Users',
    help: 'Everyone involved — staff, contractors, visitors or members of the public.',
  }),
  f('injuryOccurred', 'Was anyone hurt?', {
    type: 'boolean',
    order: 90,
    group: 'Injury',
    help: 'Injury detail is recorded per person, under a separate medical key.',
  }),
  // Plain, unlike the affected personnel above. Who investigated is an administrative
  // fact the organisation is expected to be able to show — an investigation whose team
  // cannot be named reads as one nobody is accountable for.
  f('investigationLead', 'Lead investigator', {
    type: 'user',
    order: 95,
    group: 'Investigation team',
  }),
  f('investigationTeam', 'Investigation team', {
    type: 'textarea',
    order: 97,
    group: 'Investigation team',
    icon: 'Users',
    help: 'Everyone on the team and the role each holds. External experts included.',
  }),
  f('rcaMethod', 'Investigation method', {
    type: 'select',
    order: 100,
    group: 'Investigation',
    options: RCA_METHODS,
    visibleWhen: {
      field: 'classification',
      in: ['first_aid', 'lost_time', 'reportable', 'property_damage'],
    },
  }),
  f('probableCause', 'Probable cause', {
    type: 'textarea',
    order: 110,
    group: 'Investigation',
    sensitivity: 'encrypted:general',
    visibleWhen: {
      field: 'classification',
      in: ['first_aid', 'lost_time', 'reportable', 'property_damage'],
    },
  }),
  f('reportable', 'Reportable to the authority', {
    type: 'boolean',
    order: 120,
    group: 'Investigation',
    help: 'Statutory notification. Check your jurisdiction’s threshold.',
  }),
  // Horizontal deployment: the step that decides whether anybody else benefits. An
  // investigation that fixes one loading dock and never asks about the other eleven has
  // done the paperwork and not the work.
  f('horizontalRequired', 'Apply this learning elsewhere', {
    type: 'boolean',
    order: 130,
    group: 'Horizontal deployment',
    icon: 'CheckSquare',
    help: 'Does the same hazard exist at other locations?',
  }),
  f('horizontalLocations', 'Deploy to', {
    type: 'multiselect',
    order: 140,
    group: 'Horizontal deployment',
    options: HORIZONTAL_LOCATIONS,
    visibleWhen: { field: 'horizontalRequired', in: [true] },
  }),
  f('horizontalPlan', 'Deployment plan', {
    type: 'textarea',
    order: 150,
    group: 'Horizontal deployment',
    icon: 'ListChecks',
    help: 'How and when the change reaches those locations, and who confirms it landed.',
  }),
]

// ── Injuries: the clinical record behind an incident ─────────────────────────

/**
 * Body parts, coarse categories only.
 *
 * The reference carried ~70 individually-addressable regions down to single
 * fingers and toes, driven by an interactive body map. That granularity is kept
 * PLAIN as a category here because Analytics groups by it; the specific region and
 * the clinical description are sealed. Charting "left ring finger" is not what a
 * safety dashboard needs, and keeping it plain would leak more than it informs.
 */
const BODY_PART_CATEGORIES = [
  'Head',
  'Face / Eyes',
  'Neck',
  'Torso',
  'Back',
  'Arm / Shoulder',
  'Hand / Fingers',
  'Leg / Hip',
  'Foot / Toes',
  'Internal',
  'Multiple',
]

const INJURY_TYPES = [
  'Cut / Laceration',
  'Fracture',
  'Burn (Heat / Chemical)',
  'Sprain / Strain',
  'Bruise / Contusion',
  'Dislocation',
  'Amputation',
  'Crush Injury',
  'Eye Injury',
  'Electric Shock',
  'Concussion / Head Injury',
  'Other',
]

const INJURY_FIELDS: FieldDefinition[] = [
  // Identity — sealed under the medical key. A Site Admin fills this in and cannot
  // read it back, which is the boundary the encryption enforces cryptographically.
  f('personName', 'Injured person', {
    required: true,
    order: 10,
    group: 'Person',
    sensitivity: 'encrypted:medical',
  }),
  // Sealed, despite being a join key. A test caught the reason: left in plaintext beside
  // bodyPartCategory and lostDays — both of which must stay readable for LTIFR — it yields
  // "employee E-4471 had a hand injury and lost three days" in the clear. Each field is
  // individually defensible; together they re-identify.
  //
  // The retention sweep still needs to find records by employee, so this field carries a
  // blind index (see packages/crypto/src/blind-index.ts): exact-match lookup without
  // readability.
  f('personId', 'Employee or contractor ID', {
    order: 20,
    group: 'Person',
    sensitivity: 'encrypted:medical',
    help: 'Encrypted. Searchable by exact match for retention and case lookup.',
  }),
  f('personKind', 'Employment', {
    type: 'select',
    order: 30,
    group: 'Person',
    options: ['Employee', 'Contractor', 'Visitor', 'Public'],
  }),
  // Plain: Analytics groups by it. Coarse enough not to identify anyone.
  f('bodyPartCategory', 'Part of body affected', {
    type: 'select',
    required: true,
    order: 40,
    group: 'Injury',
    options: BODY_PART_CATEGORIES,
  }),
  f('bodyPartDetail', 'Exactly where', {
    order: 50,
    group: 'Injury',
    sensitivity: 'encrypted:medical',
  }),
  f('injuryType', 'Nature of injury', {
    type: 'select',
    required: true,
    order: 60,
    group: 'Injury',
    options: INJURY_TYPES,
  }),
  f('treatment', 'Treatment given', {
    type: 'textarea',
    order: 70,
    group: 'Injury',
    sensitivity: 'encrypted:medical',
  }),
  f('medication', 'Medication administered', {
    order: 80,
    group: 'Injury',
    sensitivity: 'encrypted:medical',
  }),
  // Plain: LTIFR and severity rate are computed from it.
  f('lostDays', 'Days unable to work', {
    type: 'number',
    order: 90,
    group: 'Outcome',
    validation: { min: 0, max: 3650 },
    help: 'Used to calculate lost-time frequency and severity rate.',
  }),
  f('returnToWorkDate', 'Returned to work', { type: 'date', order: 100, group: 'Outcome' }),
]

// ── Emergency equipment ──────────────────────────────────────────────────────

const EQUIPMENT_FIELDS: FieldDefinition[] = [
  f('kind', 'Asset type', {
    type: 'select',
    required: true,
    order: 10,
    options: ['Fire Extinguisher', 'AED', 'Fire Alarm Device'],
  }),
  f('serialNo', 'Serial number', { required: true, order: 20 }),
  f('siteId', 'Site', { type: 'site', required: true, order: 30 }),
  f('locationDetail', 'Where it is', {
    order: 40,
    help: 'Building, floor and zone — enough for someone to find it in an emergency.',
  }),
  f('extinguisherType', 'Extinguisher type', {
    type: 'select',
    order: 50,
    options: ['ABC', 'CO2', 'Modular'],
    visibleWhen: { field: 'kind', in: ['Fire Extinguisher'] },
  }),
  f('capacity', 'Capacity', {
    type: 'select',
    order: 60,
    options: ['2 Kg', '4.5 Kg', '5 Kg', '6 Kg'],
    visibleWhen: { field: 'kind', in: ['Fire Extinguisher'] },
  }),
  f('fasDeviceType', 'Device type', {
    type: 'select',
    order: 70,
    options: [
      'Control Panel',
      'Smoke Detector',
      'Heat Detector',
      'Manual Call Point',
      'Sounder / Hooter',
      'Beam Detector',
      'Repeater Panel',
      'Other',
    ],
    visibleWhen: { field: 'kind', in: ['Fire Alarm Device'] },
  }),
  f('dateOfDeployment', 'Installed', { type: 'date', order: 80, group: 'Service' }),
  f('dateOfNextRefill', 'Next refill due', {
    type: 'date',
    order: 90,
    group: 'Service',
    visibleWhen: { field: 'kind', in: ['Fire Extinguisher'] },
  }),
  f('dateOfNextHPT', 'Next pressure test due', {
    type: 'date',
    order: 100,
    group: 'Service',
    visibleWhen: { field: 'kind', in: ['Fire Extinguisher'] },
    help: 'Hydrostatic pressure test.',
  }),
  f('dateOfNextService', 'Next service due', {
    type: 'date',
    order: 110,
    group: 'Service',
    visibleWhen: { field: 'kind', in: ['AED', 'Fire Alarm Device'] },
  }),
]

/**
 * ── Equipment's lifecycle is a CYCLE, not a pipeline ─────────────────────────
 *
 * An earlier version of this listed `['active','defect_reported','in_service',
 * 'retired']`, which was invented here and shared not one value with the statuses
 * the module actually uses. `refuseTransition` would have rejected every real
 * asset as sitting in an unknown stage.
 *
 * These are the real ones (EQUIPMENT_STATUSES in equipment.ts). More importantly,
 * they do not form a pipeline: a cylinder goes
 *
 *     active → to_be_refilled → in_process_refilling → active
 *
 * and comes back to where it started, which is the whole point of a refillable
 * extinguisher. So equipment deliberately does NOT use the shared stage control —
 * its transitions are driven by defect reports and refill completion through
 * `setEquipmentStatus`, and the one-forward-at-a-time rule that makes an incident
 * defensible would simply block a serviced extinguisher from returning to use.
 *
 * The workflow is still declared, because Analytics and the schema editor both read
 * it to know what statuses exist. It is a set of states, not an order.
 */
const EQUIPMENT_GRANULARITY: GranularityConfig = {
  captureLevel: 'zone',
  classifications: ['Fire Extinguisher', 'AED', 'Fire Alarm Device'],
  workflow: ['active', 'to_be_refilled', 'in_process_refilling', 'closed'],
  slaDays: { to_be_refilled: 7, in_process_refilling: 14 },
  numbering: { prefix: 'EQP', scope: 'site', reset: 'never' },
}

// ── Risk assessment ──────────────────────────────────────────────────────────

const RISK_FIELDS: FieldDefinition[] = [
  f('activity', 'Activity or process', { required: true, order: 10 }),
  f('hazard', 'Hazard', { type: 'textarea', required: true, order: 20 }),
  f('hazardCategory', 'Hazard category', {
    type: 'select',
    required: true,
    order: 30,
    options: [
      'Mechanical',
      'Electrical',
      'Chemical',
      'Biological',
      'Ergonomic',
      'Physical',
      'Psychosocial',
      'Fire & Explosion',
      'Environmental',
      'Other',
    ],
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 40 }),
  f('whoIsAtRisk', 'Who is at risk', {
    type: 'multiselect',
    order: 50,
    options: [
      'Employees',
      'Contractors',
      'Visitors',
      'Public',
      'Young Workers',
      'Pregnant Workers',
    ],
  }),
  f('inherentLikelihood', 'Likelihood before controls', {
    type: 'number',
    required: true,
    order: 60,
    group: 'Inherent risk',
    validation: { min: 1, max: 5 },
  }),
  f('inherentSeverity', 'Severity before controls', {
    type: 'number',
    required: true,
    order: 70,
    group: 'Inherent risk',
    validation: { min: 1, max: 5 },
  }),
  f('existingControls', 'Controls in place', { type: 'textarea', order: 80, group: 'Controls' }),
  f('additionalControls', 'Further controls needed', {
    type: 'textarea',
    order: 90,
    group: 'Controls',
  }),
  f('residualLikelihood', 'Likelihood after controls', {
    type: 'number',
    required: true,
    order: 100,
    group: 'Residual risk',
    validation: { min: 1, max: 5 },
  }),
  f('residualSeverity', 'Severity after controls', {
    type: 'number',
    required: true,
    order: 110,
    group: 'Residual risk',
    validation: { min: 1, max: 5 },
    help: 'Residual risk cannot exceed inherent risk — controls reduce risk.',
  }),
  f('reviewDueDate', 'Review due', { type: 'date', order: 120 }),
]

const RISK_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: ['Low', 'Medium', 'High', 'Critical'],
  workflow: ['draft', 'active', 'under_review', 'archived'],
  slaDays: { under_review: 14 },
  numbering: { prefix: 'HIRA', scope: 'site', reset: 'never' },
}

// ── Assembly ─────────────────────────────────────────────────────────────────

const build = (
  moduleId: string,
  granularity: GranularityConfig,
  fields: FieldDefinition[],
): ModuleSchema => ({
  moduleId,
  version: 1,
  granularity,
  fields,
  updatedAt: SEEDED_AT,
  updatedBy: 'system',
})

export const DEFAULT_SCHEMAS: Readonly<Record<string, ModuleSchema>> = {
  incidents: build('incidents', INCIDENT_GRANULARITY, INCIDENT_FIELDS),
  injuries: build(
    'injuries',
    {
      captureLevel: 'site',
      classifications: ['injury', 'illness'],
      workflow: ['open', 'under_treatment', 'closed'],
      slaDays: {},
      numbering: { prefix: 'INJ', scope: 'org', reset: 'yearly' },
    },
    INJURY_FIELDS,
  ),
  equipment: build('equipment', EQUIPMENT_GRANULARITY, EQUIPMENT_FIELDS),
  risk: build('risk', RISK_GRANULARITY, RISK_FIELDS),

  // ── Modules that declare their own fields ──────────────────────────────────
  //
  // Spread from `./schemas/*` rather than written out here. This file is a contention
  // point every module needs to touch, so each one declares its fields in its own file
  // and the registry imports them — the same reasoning as `rules/NN-<module>.rules`.
  //
  // Spreading the module's own map, rather than naming each schema, is deliberate: a
  // module with two halves (a camera register and its footage requests, a committee and
  // its meetings) cannot have one registered and the other forgotten, which would leave
  // the second half throwing SchemaMissing at runtime.
  ...CCTV_SCHEMAS,
  ...COMMITTEE_SCHEMAS,
  ...TRAINING_SCHEMAS,
  [DRILL_MODULE_ID]: DRILL_SCHEMA,
  [DOCUMENT_MODULE_ID]: DOCUMENT_SCHEMA,
  [AUDIT_MODULE_ID]: AUDIT_SCHEMA,
  [FINDING_MODULE_ID]: FINDING_SCHEMA,
}

export const defaultSchemaFor = (moduleId: string): ModuleSchema | null =>
  DEFAULT_SCHEMAS[moduleId] ?? null
