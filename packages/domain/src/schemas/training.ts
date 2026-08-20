// ─────────────────────────────────────────────────────────────────────────────
// Training & Certification — the three schemas this module captures.
//
// ── Why three schemas and not one ────────────────────────────────────────────
//
// A course, a session and a certification record are three different things with
// three different lifetimes. A course is a definition ("First Aid at Work, valid
// 36 months"). A session is one delivery of it on one day at one site. A record is
// one named person's certification, and it is the only one of the three that
// expires. Folding them into one schema would mean every attendance row re-stating
// the course's validity period, and the first time two rows disagreed there would
// be no way to say which was right.
//
// ── Where each one lives ─────────────────────────────────────────────────────
//
// COURSES are org-level. A catalogue duplicated per site is exactly the
// duplication this rebuild exists to remove, so the course schema has no `site`
// field at all — unlike every other module's. `TrainingCourse.siteId` is null.
//
// SESSIONS and RECORDS are placed: a delivery happens somewhere, and a person is
// employed somewhere, and both facts are what every scope decision resolves
// through (see RecordTarget in rbac.ts).
//
// ── Which fields are encrypted, and why exactly these ────────────────────────
//
// The split follows the same rule as the injury schema in schema-defaults.ts:
// anything a list filters, sorts or aggregates on must stay plain, because an
// encrypted value is opaque to the datastore.
//
// So the COURSE IDENTITY, the OUTCOME and the EXPIRY DATE are plain. That is not
// a concession — it is the whole point. "Who is certified, who expires within 60
// days, who is overdue" is a query, computed server-side over those three fields
// and nothing else. Sealing `expiresOn` would mean every compliance figure in the
// platform had to be assembled in a browser after decrypting every record, which
// in practice means it would not be assembled at all.
//
// The PERSON'S IDENTITY is sealed: `personName`, `personId`, `certificateNo` and
// the free-text note. `personId` additionally carries a blind index so exact-match
// lookup still works — see packages/crypto/src/blind-index.ts and the write path in
// apps/web/src/components/training-record-panel.tsx.
//
// Sealed under the GENERAL key class, not medical. A competency is personal data,
// not health data, and the general key is wrapped to every role — so sealing here
// does not hide a colleague's name from another colleague who may already read the
// row. What it does is keep the register unreadable to anyone holding the database
// without holding a member's passphrase. Stating that plainly matters: reading the
// badge on the form as access control would be a mistake.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldDefinition, GranularityConfig, ModuleSchema } from '../schema'

/**
 * Same seeded timestamp the other shipped schemas use, so a default schema is
 * recognisable as never-edited rather than appearing to have been published.
 */
const SEEDED_AT = '1970-01-01T00:00:00.000Z'

/**
 * Field-definition shorthand.
 *
 * Duplicated from schema-defaults.ts rather than imported because the helper there
 * is a module-private local. Three lines of defaults is the cheaper duplication;
 * exporting it would mean touching a file this module does not own.
 */
const f = (
  key: string,
  label: string,
  over: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  key,
  label,
  type: 'text',
  required: false,
  sensitivity: 'plain',
  order: 0,
  core: true,
  ...over,
})

// ── Vocabularies ─────────────────────────────────────────────────────────────
//
// These live here, beside the schemas that use them, and training.ts imports them
// from this file rather than the other way round. The direction is deliberate: the
// reverse would make schemas/training.ts and training.ts import each other, and
// `no-circular` in .dependency-cruiser.cjs is an error, not a warning.

/**
 * Why a course exists — its PURPOSE, not its subject.
 *
 * The reference implementation carried a single 14-value `category` list that mixed
 * the two ("Induction", "Statutory" and "Refresher" sat beside "Fire Safety" and
 * "LOTO"). That reads fine on a form and falls apart on a report: a fire-safety
 * refresher has to be filed under one of them, so the org loses the ability to ask
 * either "how much statutory training are we short of" or "how is our fire cover
 * training". Splitting purpose from subject costs one field and answers both.
 *
 * `Statutory / Regulatory` matters most: it is the only purpose whose absence is an
 * offence rather than a shortfall, and a compliance report has to say which gaps
 * are which.
 */
export const COURSE_TYPES = [
  'Induction',
  'Statutory / Regulatory',
  'Job-Specific Competency',
  'Refresher',
  'Toolbox Talk',
  'Awareness',
] as const

/** What the course is about. The reference's subject list, kept as its own axis. */
export const COURSE_TOPICS = [
  'Fire Safety',
  'First Aid',
  'Work at Height',
  'Electrical Safety',
  'Lockout / Tagout',
  'Chemical Handling',
  'Confined Space',
  'Emergency Response',
  'Manual Handling',
  'PPE',
  'Machine Safety',
  'Driving / MHE',
  'Occupational Health',
  'Environment',
  'Other',
] as const

export const DELIVERY_MODES = [
  'Classroom',
  'On-the-Job',
  'E-Learning',
  'Virtual Classroom',
  'External Provider',
  'Practical Assessment',
] as const

/**
 * Who a course is required for, by function rather than by platform role.
 *
 * NOT `ROLES` from rbac.ts. Those are authorization roles — who may edit an
 * incident — and have nothing to do with which competencies a job needs. Reusing
 * them would tie "must hold a forklift licence" to "may delete records", which is
 * a coupling that would be discovered the first time somebody was promoted.
 */
export const REQUIRED_FOR_GROUPS = [
  'All Employees',
  'New Starters',
  'Managers & Supervisors',
  'HSE Team',
  'First Aiders',
  'Fire Marshals',
  'Emergency Response Team',
  'Contractors',
] as const

/** Job functions, for the competency matrix. Org-customisable through Settings. */
export const JOB_FUNCTIONS = [
  'Production Operator',
  'Maintenance Technician',
  'Electrician',
  'Forklift / MHE Operator',
  'Driver',
  'Warehouse / Logistics',
  'Housekeeping',
  'Security',
  'Laboratory',
  'Office / Administration',
  'Working at Height',
  'Confined Space Entrant',
  'Hot Work Operative',
] as const

/**
 * What happened to one person on one course.
 *
 * `Attended (not assessed)` exists because a toolbox talk has no assessment and
 * collapsing it into `Passed` would claim a competency nobody tested. It is treated
 * as certified only when the course itself declares no pass mark — see
 * `certificationState` in training.ts.
 */
export const TRAINING_OUTCOMES = [
  'Passed',
  'Failed',
  'Attended (not assessed)',
  'Did not attend',
  'Withdrawn',
] as const

export const PERSON_KINDS = ['Employee', 'Contractor', 'Agency', 'Visitor'] as const

// ── Courses ──────────────────────────────────────────────────────────────────

export const COURSE_FIELDS: FieldDefinition[] = [
  // The course code is the document id, so it is the natural key: a duplicate
  // create fails instead of quietly producing a second catalogue entry that half
  // the records point at. Same decision as a site's `code` and an asset's serial.
  f('code', 'Course code', {
    required: true,
    order: 10,
    group: 'Identity',
    help: 'Short, permanent reference. It becomes the record id and cannot be changed later.',
    validation: { maxLength: 40 },
  }),
  f('title', 'Course title', { required: true, order: 20, group: 'Identity', validation: { maxLength: 200 } }),
  f('courseType', 'Type of training', {
    type: 'select',
    required: true,
    order: 30,
    group: 'Identity',
    options: [...COURSE_TYPES],
    help: 'Why it is run. The subject is recorded separately.',
  }),
  f('topic', 'Subject', {
    type: 'select',
    order: 40,
    group: 'Identity',
    options: [...COURSE_TOPICS],
  }),
  f('deliveryMode', 'How it is delivered', {
    type: 'select',
    order: 50,
    group: 'Identity',
    options: [...DELIVERY_MODES],
  }),
  f('awardingBody', 'Awarding body or provider', {
    order: 55,
    group: 'Identity',
    validation: { maxLength: 200 },
  }),

  // ── Validity: the field the whole module turns on ─────────────────────────
  //
  // Blank means the certification does not expire. Zero does NOT — a validity of
  // zero months would expire a certificate on the day it was issued, which is
  // never what anyone means, so validateTrainingCourse refuses it rather than
  // treating it as a synonym for blank.
  f('validityMonths', 'Certificate valid for (months)', {
    type: 'number',
    order: 60,
    group: 'Validity',
    validation: { min: 1, max: 600 },
    help:
      'Leave blank if the certification never expires. Every record created from this ' +
      'course takes its expiry date from this number and keeps it, so changing it later ' +
      'does not move an existing certificate.',
  }),
  f('refresherMonths', 'Refresher due after (months)', {
    type: 'number',
    order: 70,
    group: 'Validity',
    validation: { min: 1, max: 600 },
    help:
      'When the refresher should be taken — normally a little before the certificate ' +
      'lapses. Leave blank to be prompted only at expiry.',
  }),
  f('passMark', 'Pass mark (%)', {
    type: 'number',
    order: 80,
    group: 'Validity',
    validation: { min: 0, max: 100 },
    help: 'Leave blank for a course with no assessment, such as a toolbox talk.',
  }),

  // ── Who needs it ─────────────────────────────────────────────────────────
  f('mandatory', 'Mandatory', {
    type: 'boolean',
    order: 90,
    group: 'Who needs it',
    help: 'A gap in a mandatory course is a compliance failure, not a development need.',
  }),
  f('requiredForGroups', 'Required for', {
    type: 'multiselect',
    order: 100,
    group: 'Who needs it',
    options: [...REQUIRED_FOR_GROUPS],
  }),
  f('requiredForJobs', 'Required for these jobs', {
    type: 'multiselect',
    order: 110,
    group: 'Who needs it',
    options: [...JOB_FUNCTIONS],
  }),

  f('description', 'What it covers', {
    type: 'textarea',
    order: 120,
    validation: { maxLength: 4000 },
  }),
]

/**
 * Course granularity.
 *
 * `captureLevel` is required by GranularityConfig and is meaningless for a
 * catalogue that belongs to no location. 'site' is the least surprising value; it
 * is not read by anything in this module.
 *
 * The workflow is a genuine lifecycle: a course is drafted, made available, and
 * eventually retired when the standard behind it changes. Retiring is NOT a delete
 * — the records already issued under it must still resolve their course title.
 */
export const COURSE_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...COURSE_TYPES],
  workflow: ['draft', 'active', 'retired'],
  slaDays: {},
  numbering: { prefix: 'CRS', scope: 'org', reset: 'never' },
}

// ── Sessions ─────────────────────────────────────────────────────────────────

export const SESSION_FIELDS: FieldDefinition[] = [
  // Declared as `text`, upgraded to a closed `select` at request time by
  // `withCatalogueOptions` in training.ts, because the choices are the org's own
  // course codes and a shipped schema cannot know them. It stays text while the
  // catalogue is empty, so the module is usable on the day it is switched on.
  f('courseCode', 'Course', {
    required: true,
    order: 10,
    group: 'Delivery',
    help: 'The course from the catalogue that this session delivers.',
    validation: { maxLength: 40 },
  }),
  f('heldOn', 'Date delivered', {
    type: 'date',
    required: true,
    order: 20,
    group: 'Delivery',
    help: 'Every certificate issued from this session dates its expiry from here.',
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 30, group: 'Delivery' }),
  f('venue', 'Where', { order: 40, group: 'Delivery', validation: { maxLength: 200 } }),
  f('deliveryMode', 'How it was delivered', {
    type: 'select',
    order: 50,
    group: 'Delivery',
    options: [...DELIVERY_MODES],
  }),
  f('durationHours', 'Duration (hours)', {
    type: 'number',
    order: 60,
    group: 'Delivery',
    validation: { min: 0, max: 100 },
  }),

  // Plain, deliberately. A trainer's name and their organisation are what an
  // auditor checks a certificate against, they appear on the certificate itself,
  // and they are a professional rather than a personal attribution. Sealing them
  // would make the audit trail unreadable server-side and buy nothing.
  f('trainerName', 'Trainer', {
    required: true,
    order: 70,
    group: 'Trainer',
    validation: { maxLength: 200 },
  }),
  f('trainerOrg', 'Trainer’s organisation', {
    order: 80,
    group: 'Trainer',
    validation: { maxLength: 200 },
  }),

  f('notes', 'Notes', { type: 'textarea', order: 90, validation: { maxLength: 4000 } }),
]

/**
 * Session granularity.
 *
 * `planned → delivered` is a real forward-only progression, and `cancelled` is
 * terminal. Unlike equipment there is no cycle here: a session that ran cannot
 * un-run, so this module can use the shared stage control if one is wired up later.
 */
export const SESSION_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...DELIVERY_MODES],
  workflow: ['planned', 'delivered', 'cancelled'],
  slaDays: {},
  numbering: { prefix: 'TRN', scope: 'site', reset: 'yearly' },
}

// ── Training records ─────────────────────────────────────────────────────────

export const TRAINING_RECORD_FIELDS: FieldDefinition[] = [
  // ── Identity: sealed ──────────────────────────────────────────────────────
  //
  // A record links a NAMED PERSON to a competency. Left in the clear beside
  // `courseCode` and `expiresOn` — both of which must stay plain for compliance to
  // be computable at all — it reads as "Jane Okafor's confined-space certification
  // lapsed in March", which is a statement about a colleague that the platform
  // operator has no business being able to make.
  f('personName', 'Person', {
    required: true,
    order: 10,
    group: 'Person',
    sensitivity: 'encrypted:general',
  }),
  // Sealed AND blind-indexed. The competency matrix has to find every record for
  // one employee, and a leaver's records have to be findable by the retention
  // sweep — a record nothing can find is a record nothing can erase when the law
  // says it must be. The digest gives exact-match lookup without readability; see
  // packages/crypto/src/blind-index.ts for exactly what it leaks.
  f('personId', 'Employee or contractor ID', {
    order: 20,
    group: 'Person',
    sensitivity: 'encrypted:general',
    help: 'Encrypted. Still searchable by exact match, for the matrix and for retention.',
    validation: { maxLength: 60 },
  }),
  f('personKind', 'Employment', {
    type: 'select',
    order: 30,
    group: 'Person',
    options: [...PERSON_KINDS],
  }),
  // Plain, and worth being explicit about the cost. The competency matrix groups
  // by job function — "which forklift operators are out of date" is the question
  // the module exists to answer — and grouping needs a plaintext value. At a small
  // site a job function can narrow the field to one or two people, so this is a
  // real, accepted leak rather than an overlooked one. The individual's NAME and
  // ID are still sealed, which is what stops the row naming anyone.
  f('jobFunction', 'Job function', {
    type: 'select',
    order: 40,
    group: 'Person',
    options: [...JOB_FUNCTIONS],
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 50, group: 'Person' }),

  // ── Certification: plain, because compliance is a query ───────────────────
  f('courseCode', 'Course', {
    required: true,
    order: 60,
    group: 'Certification',
    validation: { maxLength: 40 },
  }),
  f('sessionId', 'From session', {
    order: 70,
    group: 'Certification',
    help: 'Leave blank for a certification obtained elsewhere, such as one a new starter arrives with.',
    validation: { maxLength: 80 },
  }),
  f('outcome', 'Outcome', {
    type: 'select',
    required: true,
    order: 80,
    group: 'Certification',
    options: [...TRAINING_OUTCOMES],
  }),
  f('completedOn', 'Completed on', {
    type: 'date',
    order: 90,
    group: 'Certification',
    help: 'The expiry date is counted from this date plus the course’s validity period.',
  }),
  f('score', 'Score (%)', {
    type: 'number',
    order: 100,
    group: 'Certification',
    validation: { min: 0, max: 100 },
  }),
  // Plain and derived, never typed. Kept queryable because "who expires in the
  // next 60 days" is an indexed range query over this field and nothing else — an
  // encrypted expiry date would make the one report that prevents a silent lapse
  // impossible to produce.
  f('expiresOn', 'Expires on', {
    type: 'date',
    order: 110,
    group: 'Certification',
    help: 'Worked out from the completion date and the course’s validity. Blank means it does not expire.',
  }),
  // Sealed without a blind index: it is another handle on a named individual, and
  // nothing in this module looks a record up by certificate number. If that need
  // appears, index it then — an index nobody queries is leakage for free.
  f('certificateNo', 'Certificate number', {
    order: 120,
    group: 'Certification',
    sensitivity: 'encrypted:general',
    validation: { maxLength: 120 },
  }),
  // Free text about one person's competency — restrictions, assessor comments,
  // reasons for a fail. Sealed for the same reason an incident narrative is.
  f('notes', 'Notes', {
    type: 'textarea',
    order: 130,
    sensitivity: 'encrypted:general',
    validation: { maxLength: 4000 },
  }),
]

/**
 * Record granularity.
 *
 * `superseded` is not a delete: when somebody re-sits a course the old certificate
 * stays, because an auditor asking "was this person certified in March 2025" needs
 * the certificate that was current then, not only the current one. `revoked` is
 * separate because a withdrawn competency is a different fact from a replaced one.
 */
export const TRAINING_RECORD_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...TRAINING_OUTCOMES],
  workflow: ['active', 'superseded', 'revoked'],
  slaDays: {},
  numbering: { prefix: 'CERT', scope: 'org', reset: 'yearly' },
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

/**
 * Module ids, which are also the keys these schemas are stored and looked up under
 * in the `moduleSchemas` collection.
 *
 * Three ids rather than one `training`, because an org customising what a session
 * captures must not also be editing what a certificate captures. The registry
 * entry in modules.ts stays a single `training` module — one nav tile, one
 * permission resource — and that is the right granularity for a user. It is not
 * the right granularity for a schema.
 */
export const COURSE_MODULE_ID = 'trainingCourses'
export const SESSION_MODULE_ID = 'trainingSessions'
export const TRAINING_RECORD_MODULE_ID = 'trainingRecords'

export const COURSE_SCHEMA: ModuleSchema = build(
  COURSE_MODULE_ID,
  COURSE_GRANULARITY,
  COURSE_FIELDS,
)

export const SESSION_SCHEMA: ModuleSchema = build(
  SESSION_MODULE_ID,
  SESSION_GRANULARITY,
  SESSION_FIELDS,
)

export const TRAINING_RECORD_SCHEMA: ModuleSchema = build(
  TRAINING_RECORD_MODULE_ID,
  TRAINING_RECORD_GRANULARITY,
  TRAINING_RECORD_FIELDS,
)

/** The three shipped schemas, keyed by module id, for registration and for tests. */
export const TRAINING_SCHEMAS: Readonly<Record<string, ModuleSchema>> = {
  [COURSE_MODULE_ID]: COURSE_SCHEMA,
  [SESSION_MODULE_ID]: SESSION_SCHEMA,
  [TRAINING_RECORD_MODULE_ID]: TRAINING_RECORD_SCHEMA,
}
