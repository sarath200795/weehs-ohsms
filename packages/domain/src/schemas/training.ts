// ─────────────────────────────────────────────────────────────────────────────
// Training & Certifications — the five capture surfaces this module has.
//
// ── This file is a REPLICATION, not a design ─────────────────────────────────
//
// Every vocabulary below stores the reference implementation's literal value. That
// includes the ones that look wrong at a glance:
//
//   · `category` stores its own visible label ('Fire Safety', 'LOTO', 'Work at
//     Height') — spaces, capitals and all — rather than a slug.
//   · `deliveryMode` and `mode` store lowercase discriminators ('module',
//     'classroom', 'online', 'offline') on the same documents.
//   · An assignment's stored status is 'assigned' | 'completed' | 'cancelled'; a
//     request's is 'pending' | 'approved' | 'declined'. Two vocabularies, two
//     collections, deliberately not merged.
//
// Storing a display label as a value is fragile — it is what a Firestore rule
// compares against, what a composite index sorts on, and what an analytics rollup
// keys by, so a copy-editing change to the form becomes a data migration. That cost
// was raised and the decision to replicate verbatim was reaffirmed, so the labels
// are the values and every consumer in this repo was changed to match rather than
// the value being normalised here. See rules/55-training.rules and the rollup in
// packages/domain/src/analytics.ts.
//
// ── Five surfaces, five schemas ──────────────────────────────────────────────
//
//   trainingCourses     — the catalogue.        Courses page, "Add course" modal.
//   trainingSessions    — one sitting.          Sessions page, "Schedule session".
//   trainingRecords     — one person's cert.    Records page, "Log training".
//   trainingAssignments — the LMS chase.        Admin Workspace, "Assign training".
//   trainingRequests    — a place on a sitting. My Learning, "Request a place".
//
// The registry entry in modules.ts stays one `training` module — one nav tile, one
// permission resource — which is the right granularity for a person. It is not the
// right granularity for a schema: an org customising what a session captures must
// not thereby be editing what a certificate captures.
//
// ── Which fields are encrypted, and why exactly these ────────────────────────
//
// Anything a list filters, sorts or aggregates on must stay plain, because an
// encrypted value is opaque to the datastore. So the course identity, the completion
// date and the derived expiry date are plain — that is what makes "who expires
// within 30 days" a server-side query rather than a browser decrypting the whole
// register.
//
// `employeeName` and the record's free-text `notes` are sealed under the GENERAL key
// class, carried over from the previous `personName`/`notes` markings unchanged. A
// competency is personal data, not health data, and the general key is wrapped to
// every role — so sealing does not hide a colleague's name from a colleague who may
// already read the row. What it does is keep the register unreadable to anyone
// holding the database without holding a member's passphrase.
//
// `employeeUid` is deliberately PLAIN, and that is a change from the sealed,
// blind-indexed `personId` it replaces. It is not a person's identity document; it
// is a foreign key to a member record, and rules/55-training.rules compares it to
// `request.auth.uid` so somebody can check whether their own certification has
// lapsed. A sealed value cannot be compared in a rule, so sealing it would make that
// clause dead — which is exactly the silent-denial failure this rebuild is fixing.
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
 * What a course is about. Fourteen values, stored as the visible label.
 *
 * Verbatim from COURSE_CATEGORIES in the reference's lib/firestore.js, in its order.
 * 'LOTO' is the reference's spelling and stays that way; expanding it to
 * 'Lockout / Tagout' would read better and would silently orphan every stored row.
 *
 * The list mixes two axes — 'Induction', 'Statutory' and 'Refresher' say why a
 * course is run, while 'Fire Safety' and 'Confined Space' say what it covers — so a
 * fire-safety refresher has to be filed under one of them and the org loses the
 * ability to ask the other question. That is a modelling mistake and it is
 * replicated on purpose; splitting it was the previous implementation's improvement
 * and the decision was to match the reference instead.
 *
 * The form defaults to 'Induction'; a blank on write falls back to 'Other'.
 */
export const COURSE_CATEGORIES = [
  'Induction',
  'Fire Safety',
  'First Aid',
  'Work at Height',
  'Electrical Safety',
  'LOTO',
  'Chemical Handling',
  'Confined Space',
  'Emergency Response',
  'Manual Handling',
  'PPE',
  'Statutory',
  'Refresher',
  'Other',
] as const

export const DEFAULT_COURSE_CATEGORY = 'Induction'
/** What an empty category becomes on write. */
export const FALLBACK_COURSE_CATEGORY = 'Other'

/**
 * How a course reaches a learner. The stored values are the discriminators.
 *
 * Load-bearing, not decorative: only a `classroom` course can be scheduled as a
 * session or requested by a learner. A `module` course is self-paced and always
 * open, so it has nothing to schedule and nobody to admit.
 */
export const DELIVERY_MODES = ['module', 'classroom'] as const
export type DeliveryMode = (typeof DELIVERY_MODES)[number]

export const DELIVERY_MODE_LABELS: Readonly<Record<DeliveryMode, string>> = {
  module: 'Module-based',
  classroom: 'Classroom session',
}

export const DELIVERY_MODE_HINTS: Readonly<Record<DeliveryMode, string>> = {
  module: 'Self-paced material an employee completes on their own.',
  classroom: 'Runs at a set time, online or at a site.',
}

export const DEFAULT_DELIVERY_MODE: DeliveryMode = 'module'

/** Where a sitting happens. */
export const SESSION_MODES = ['online', 'offline'] as const
export type SessionMode = (typeof SESSION_MODES)[number]

export const SESSION_MODE_LABELS: Readonly<Record<SessionMode, string>> = {
  online: 'Online',
  offline: 'In person',
}

export const DEFAULT_SESSION_MODE: SessionMode = 'online'

/**
 * Who an assignment campaign targets.
 *
 * Stored on every assignment document as `groupMode`, so the Admin Workspace can
 * group a batch back into one campaign. The chosen VALUE is not stored raw — it is
 * rendered into `groupLabel` ("Department: Safety", "Site: Milton Keynes").
 */
export const ASSIGNMENT_GROUP_MODES = ['department', 'site', 'entity', 'region', 'people'] as const
export type AssignmentGroupMode = (typeof ASSIGNMENT_GROUP_MODES)[number]

export const ASSIGNMENT_GROUP_MODE_LABELS: Readonly<Record<AssignmentGroupMode, string>> = {
  department: 'Everyone in a department',
  site: 'Everyone at a site',
  entity: 'Everyone in an entity',
  region: 'Everyone in a region',
  people: 'Specific employees',
}

export const DEFAULT_ASSIGNMENT_GROUP_MODE: AssignmentGroupMode = 'department'

/** What an individual selection is labelled as, when no group was used. */
export const INDIVIDUAL_SELECTION_LABEL = 'Individual selection'

/**
 * The ONLY three values `trainingAssignments.status` ever holds.
 *
 * Stored, not derived. The urgency an admin actually works from — open, due soon,
 * overdue — is computed from `dueDate` and never written; see ASSIGNMENT_URGENCY in
 * training.ts. Conflating the two is what the previous single vocabulary did.
 */
export const ASSIGNMENT_STATUSES = ['assigned', 'completed', 'cancelled'] as const
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number]

export const ASSIGNMENT_STATUS_LABELS: Readonly<Record<AssignmentStatus, string>> = {
  assigned: 'Assigned',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

/** The ONLY three values `trainingRequests.status` ever holds. */
export const REQUEST_STATUSES = ['pending', 'approved', 'declined'] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]

/** What an administrator sees on the Sessions page. */
export const REQUEST_STATUS_LABELS: Readonly<Record<RequestStatus, string>> = {
  pending: 'Pending',
  approved: 'Approved',
  declined: 'Declined',
}

/**
 * What the LEARNER sees for the SAME stored value, in My Learning.
 *
 * Two label maps over one vocabulary, replicated as-is. An admin is deciding; a
 * learner is waiting, and "Declined" reads as a judgement where "Not this time"
 * reads as a queue. Only the label differs — the stored value is identical, which is
 * what stops the two views disagreeing.
 */
export const REQUEST_STATUS_LEARNER_LABELS: Readonly<Record<RequestStatus, string>> = {
  pending: 'Requested',
  approved: 'Place confirmed',
  declined: 'Not this time',
}

export const DEFAULT_REQUEST_STATUS: RequestStatus = 'pending'

/**
 * A record written by the learner rather than by a manager.
 *
 * The field is ABSENT when a manager logged it — the reference never wrote a
 * 'manager' counterpart — so `loggedBy === 'self'` is the whole test and a missing
 * field means "logged for them". Replicated including the asymmetry.
 */
export const SELF_LOGGED = 'self'

/** Which report the Employee Status export card produces. */
export const EXPORT_MODES = ['asof', 'range'] as const
export type ExportMode = (typeof EXPORT_MODES)[number]

export const EXPORT_MODE_LABELS: Readonly<Record<ExportMode, string>> = {
  asof: 'Status as of a date',
  range: 'Completions in a date range',
}

// ── Courses ──────────────────────────────────────────────────────────────────
//
// Labels are the reference's visible text. Where the reference wrote a trailing
// " *" it is dropped here and `required: true` is set instead, because FieldLabel
// renders the marker itself — the rendered label is character-for-character the
// same. Where the reference wrote "(optional)" INTO the label it is kept verbatim,
// because nothing in our form kit renders that and dropping it would change what a
// person reads.

export const COURSE_FIELDS: FieldDefinition[] = [
  f('name', 'Course name', {
    required: true,
    order: 10,
    group: 'Course',
    help: 'e.g. Fire Safety Awareness',
    validation: { maxLength: 200 },
  }),
  f('category', 'Category', {
    type: 'select',
    order: 20,
    group: 'Course',
    options: [...COURSE_CATEGORIES],
  }),
  // Zero means "never expires" here, which is the reference's meaning and the
  // opposite of what the previous implementation enforced. It collapses two
  // different facts — nobody has said, and somebody said zero — onto one value, and
  // it is replicated rather than fixed. See `validityPeriodOf` in training.ts.
  f('validityMonths', 'Validity (months)', {
    type: 'number',
    order: 30,
    group: 'Course',
    validation: { min: 0, max: 120 },
    help: '0 = certification never expires',
  }),
  // Rendered as two large selectable cards rather than a dropdown. The schema type
  // is `select` because our field-type set has no radio-card type; the option VALUES
  // are what matters and they are exact.
  f('deliveryMode', 'How is it delivered?', {
    type: 'select',
    order: 40,
    group: 'Course',
    options: [...DELIVERY_MODES],
    help: 'Only a classroom course can be scheduled as a session or requested by a learner.',
  }),
  f('mandatory', 'Mandatory for all employees', {
    type: 'boolean',
    order: 50,
    group: 'Course',
  }),
  f('description', 'Description (optional)', {
    type: 'textarea',
    order: 60,
    group: 'Course',
    validation: { maxLength: 4000 },
  }),
  // Image upload with a live preview of the card art. Without one the category
  // supplies the fallback art, which is the other job `category` does.
  f('thumbnail', 'Thumbnail (optional)', {
    type: 'file',
    order: 70,
    group: 'Thumbnail',
    help: 'Image up to 10 MB. Without one, the category art is used.',
  }),
  // A repeater of { id, type: 'link' | 'file', label, url, path, fileName, dataUrl }.
  // Our field-type set has no repeater, so the schema declares the surface and the
  // course form renders the add-row and the removable chips itself.
  f('content', 'Learning material (optional)', {
    type: 'file',
    order: 80,
    group: 'Learning material',
    help: 'Files up to 10 MB. Link anything larger (videos, e-learning).',
  }),
]

/**
 * Course granularity.
 *
 * `workflow` is EMPTY, and that is the replication. A reference course was live the
 * moment it was saved — there was no draft, no retired, no stage control anywhere in
 * the module. The previous implementation invented a draft|active|retired lifecycle
 * that no write path ever advanced, so every course sat at 'draft' for ever and the
 * competency matrix returned no requirements for anybody. Removing it removes the
 * bug with it.
 *
 * `captureLevel` is required by GranularityConfig and is meaningless for a catalogue
 * that belongs to no location. 'site' is the least surprising value; nothing in this
 * module reads it.
 */
export const COURSE_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...COURSE_CATEGORIES],
  workflow: [],
  slaDays: {},
  numbering: { prefix: 'CRS', scope: 'org', reset: 'never' },
}

// ── Sessions ─────────────────────────────────────────────────────────────────

export const SESSION_FIELDS: FieldDefinition[] = [
  // Declared as `text` and upgraded to a closed `select` at request time by
  // `withCatalogueOptions` in training.ts, because the choices are the org's own
  // classroom courses and a shipped schema cannot know them. It stays text while the
  // catalogue is empty, so the module is usable on the day it is switched on.
  f('courseId', 'Course', {
    required: true,
    order: 10,
    group: 'Session',
    help: 'Only courses set to “Classroom session” can be scheduled.',
    validation: { maxLength: 120 },
  }),
  f('mode', 'Where does it run?', {
    type: 'select',
    required: true,
    order: 20,
    group: 'Session',
    options: [...SESSION_MODES],
  }),
  // Required, but only while the mode is online. The write-cleaner blanks whichever
  // field the other mode owns, so switching mode cannot leave a stale join link on a
  // room booking or a room attached to a video call.
  f('meetingLink', 'Meeting link', {
    required: true,
    order: 30,
    group: 'Session',
    visibleWhen: { field: 'mode', in: ['online'] },
    help: 'Teams, Meet or Zoom — employees join from here',
    validation: { maxLength: 2000 },
  }),
  f('siteId', 'Site', {
    type: 'site',
    required: true,
    order: 40,
    group: 'Session',
    visibleWhen: { field: 'mode', in: ['offline'] },
  }),
  f('room', 'Room (optional)', {
    order: 50,
    group: 'Session',
    visibleWhen: { field: 'mode', in: ['offline'] },
    help: 'e.g. Training Room 1',
    validation: { maxLength: 200 },
  }),
  // A WINDOW, not a point in time. It is what yields the derived upcoming | open |
  // closed state; a single date could not express "running this week".
  f('validFrom', 'Valid from', { type: 'date', required: true, order: 60, group: 'When' }),
  f('validTo', 'Valid to', { type: 'date', required: true, order: 70, group: 'When' }),
  f('trainerName', 'Trainer (optional)', {
    order: 80,
    group: 'When',
    validation: { maxLength: 200 },
  }),
  // Informational only — nothing enforces the cap against approved requests. That is
  // the reference's behaviour and it is replicated; a seats field that does not
  // limit seats is a promise the form does not keep, and it is called out here
  // rather than quietly fixed.
  f('seats', 'Seats (optional)', {
    type: 'number',
    order: 90,
    group: 'When',
    validation: { min: 0, max: 10000 },
    help: '0 = no limit',
  }),
  f('notes', 'Notes (optional)', {
    type: 'textarea',
    order: 100,
    validation: { maxLength: 4000 },
  }),
]

/**
 * Session granularity.
 *
 * `workflow` is empty for the same reason a course's is: the reference stored no
 * status on a session at all. Where it sits in its window — upcoming, open, closed —
 * is derived from `validFrom`/`validTo` on every read, so it cannot go stale and
 * there is no nightly job to fail. See `sessionState` in training.ts.
 */
export const SESSION_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...SESSION_MODES],
  workflow: [],
  slaDays: {},
  numbering: { prefix: 'TRN', scope: 'site', reset: 'yearly' },
}

// ── Training records ─────────────────────────────────────────────────────────

export const TRAINING_RECORD_FIELDS: FieldDefinition[] = [
  f('courseId', 'Course', {
    required: true,
    order: 10,
    group: 'Log training',
    validation: { maxLength: 120 },
  }),
  // Capped at today on the form. A completion dated in the future is the one data
  // error that makes a certification look BETTER than it is — the validity counts
  // forward from a date that has not arrived.
  f('completedOn', 'Completion date', {
    type: 'date',
    required: true,
    order: 20,
    group: 'Log training',
    help: 'The expiry is worked out from this date plus the course’s validity.',
  }),
  // ── One submission, N documents ───────────────────────────────────────────
  //
  // The form picks several employees at once and writes ONE record per person, each
  // carrying that person's own certification lifecycle. `employeeUid` is therefore
  // singular on the stored document; the picker is a bespoke chip control in the
  // record panel, not a plain select, and it offers only approved org members.
  //
  // Plain, and see the header: rules/55-training.rules compares it to
  // `request.auth.uid` so a person can read their own record. A sealed value cannot
  // be compared in a rule.
  f('employeeUid', 'Employees', {
    required: true,
    order: 30,
    group: 'Log training',
    help: 'One record is written for each employee selected.',
    validation: { maxLength: 128 },
  }),
  // Sealed. Derived from the chosen member rather than typed, so it is not rendered
  // as an input — the record panel supplies it and seals it before the write. Its
  // marking is carried over unchanged from the `personName` it replaces.
  f('employeeName', 'Employee', {
    order: 35,
    group: 'Log training',
    sensitivity: 'encrypted:general',
    validation: { maxLength: 200 },
  }),
  // ── Site scope: optional, and that has a cost worth naming ────────────────
  //
  // The reference's SiteScopePicker was optional at every level, and it is
  // replicated optional. The consequence in our tree is not cosmetic:
  // rules/55-training.rules gates a record read on
  // canReachRecord(orgId, siteId, region, entity), so a record saved with no scope
  // is reachable only by an org admin and by its own subject. That is a silent
  // narrowing rather than an error, which is exactly the failure mode this rebuild
  // was told to hunt for — so it is stated here and in the rules fragment.
  f('region', 'Region', {
    order: 40,
    group: 'Site scope',
    validation: { maxLength: 120 },
  }),
  f('entity', 'Entity', {
    order: 50,
    group: 'Site scope',
    validation: { maxLength: 120 },
  }),
  f('siteId', 'Site', { type: 'site', order: 60, group: 'Site scope' }),
  f('trainerName', 'Trainer (optional)', {
    order: 70,
    group: 'Log training',
    help: 'e.g. Acme Fire Academy',
    validation: { maxLength: 200 },
  }),
  // A single-line input in the reference, not a textarea. Sealed, carried over
  // unchanged from the marking on the field it replaces: it is free text about one
  // named person's competency.
  f('notes', 'Notes (optional)', {
    order: 80,
    group: 'Log training',
    sensitivity: 'encrypted:general',
    help: 'e.g. Practical assessment passed',
    validation: { maxLength: 4000 },
  }),
]

/**
 * Record granularity.
 *
 * `workflow` is empty because a reference record carried no status: whether the
 * certification is valid, expiring, expired or non-expiring is derived from
 * `expiresOn` on every read. A stored compliance flag needs a nightly job to stay
 * true, and the morning that job fails every certificate in the org reports as in
 * date — a silent failure that points the wrong way.
 */
export const TRAINING_RECORD_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...COURSE_CATEGORIES],
  workflow: [],
  slaDays: {},
  numbering: { prefix: 'CERT', scope: 'org', reset: 'yearly' },
}

// ── Assignments (the LMS chase) ──────────────────────────────────────────────

export const ASSIGNMENT_FIELDS: FieldDefinition[] = [
  f('courseId', 'Course', {
    required: true,
    order: 10,
    group: 'Assign training',
    validation: { maxLength: 120 },
  }),
  f('groupMode', 'Assign to', {
    type: 'select',
    required: true,
    order: 20,
    group: 'Assign training',
    options: [...ASSIGNMENT_GROUP_MODES],
  }),
  // The visible label switches with the mode — "Department *", "Site *", "Entity *",
  // "Region *". One field, four labels, because it is one answer.
  f('groupValue', 'Department / Site / Entity / Region', {
    required: true,
    order: 30,
    group: 'Assign training',
    visibleWhen: { field: 'groupMode', in: ['department', 'site', 'entity', 'region'] },
    validation: { maxLength: 200 },
  }),
  f('employeeUids', 'Employees', {
    required: true,
    order: 40,
    group: 'Assign training',
    visibleWhen: { field: 'groupMode', in: ['people'] },
  }),
  // min = today on the form. It drives the derived urgency and nothing else; the
  // stored status stays 'assigned' until somebody completes or cancels it.
  f('dueDate', 'Due date', {
    type: 'date',
    required: true,
    order: 50,
    group: 'Assign training',
  }),
]

/**
 * Assignment granularity.
 *
 * This is the one training schema with a real stored workflow, and its stages are
 * the reference's three literals in the reference's order. `cancelled` is an
 * off-ramp rather than a step: a cancelled assignment is filtered out of the
 * campaign register entirely.
 */
export const ASSIGNMENT_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...ASSIGNMENT_GROUP_MODES],
  workflow: [...ASSIGNMENT_STATUSES],
  slaDays: {},
  numbering: { prefix: 'ASN', scope: 'org', reset: 'yearly' },
}

// ── Requests for a place ─────────────────────────────────────────────────────

/**
 * There is no form here, and that is the surface.
 *
 * A learner presses "Request a place" on one sitting; everything else — the course,
 * their name, their email, their site — is taken from the signed-in profile. The
 * schema exists so the write path has one place that says what a request document
 * is, and so the module id can be registered like the other four.
 */
export const REQUEST_FIELDS: FieldDefinition[] = [
  f('sessionId', 'Session', {
    required: true,
    order: 10,
    group: 'Request a place',
    validation: { maxLength: 120 },
  }),
]

export const REQUEST_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [],
  workflow: [...REQUEST_STATUSES],
  slaDays: {},
  numbering: { prefix: 'REQ', scope: 'org', reset: 'yearly' },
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
 * in the `moduleSchemas` collection, and the Firestore collection names under
 * `organizations/{orgId}/`.
 */
export const COURSE_MODULE_ID = 'trainingCourses'
export const SESSION_MODULE_ID = 'trainingSessions'
export const TRAINING_RECORD_MODULE_ID = 'trainingRecords'
export const ASSIGNMENT_MODULE_ID = 'trainingAssignments'
export const REQUEST_MODULE_ID = 'trainingRequests'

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

export const ASSIGNMENT_SCHEMA: ModuleSchema = build(
  ASSIGNMENT_MODULE_ID,
  ASSIGNMENT_GRANULARITY,
  ASSIGNMENT_FIELDS,
)

export const REQUEST_SCHEMA: ModuleSchema = build(
  REQUEST_MODULE_ID,
  REQUEST_GRANULARITY,
  REQUEST_FIELDS,
)

/** The five shipped schemas, keyed by module id, for registration and for tests. */
export const TRAINING_SCHEMAS: Readonly<Record<string, ModuleSchema>> = {
  [COURSE_MODULE_ID]: COURSE_SCHEMA,
  [SESSION_MODULE_ID]: SESSION_SCHEMA,
  [TRAINING_RECORD_MODULE_ID]: TRAINING_RECORD_SCHEMA,
  [ASSIGNMENT_MODULE_ID]: ASSIGNMENT_SCHEMA,
  [REQUEST_MODULE_ID]: REQUEST_SCHEMA,
}
