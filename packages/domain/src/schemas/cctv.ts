// ─────────────────────────────────────────────────────────────────────────────
// CCTV: the shipped schemas for the camera register and for footage requests.
//
// Two schemas, because there are two records with genuinely different shapes and
// different sensitivity. A camera is an asset; a footage request is a disclosure
// decision about identifiable people. Folding them into one schema would produce a
// document where half the fields are always blank and where a field marked
// `encrypted:general` on a camera would seal nothing.
//
// ── Where these fields came from ─────────────────────────────────────────────
//
// The camera block is a VERBATIM replication of the reference module's add/edit
// modal (src/modules/cctv/pages/Inventory.jsx): the same eight fields, in the same
// order, with the same visible labels, the same requiredness and the same stored
// option values. Where the reference's label is odd — "Make / model" over an input
// that writes only `model` — the oddity is reproduced rather than corrected, and
// said out loud in a comment. Replicating the reference was a deliberate decision;
// silently improving it would leave nobody able to see what was changed.
//
// A second, clearly separated block holds the five fields this system adds. Each
// one is justified where it appears. The reference had no retention concept, no
// check cadence and no camera type, so none of them can be checked against it.
//
// ── The reference's own separate modals are NOT here ─────────────────────────
//
// The reference captured `defects[]` and `defectReportedOn` through a SECOND modal
// opened per row ("Defects — {device}"), not through the add/edit form. They are
// stored on the camera and are reproduced faithfully, but they are not schema
// fields here for the same reason they were not inputs there: raising a fault is an
// observation about the device, not data entry about the record. See
// CAMERA_DEFECTS and setCameraDefects in ../cctv.ts.
//
// ── Which fields are encrypted, and why exactly these ────────────────────────
//
// Same rule as the incident schema: anything a list filters, sorts or groups by
// must stay plain, because an encrypted value is opaque to the datastore.
//
// So on a camera, EVERYTHING is plain — as it was in the reference. A camera's
// location is what a footage request is resolved against; "which camera saw the
// loading bay" is a query, and sealing it would mean answering it by downloading
// the whole register and decrypting it in a browser.
//
// On a footage request, `purpose` is plain (it is the category a disclosure log is
// reported by) while `justification` and `releaseTo` are sealed. A justification
// names people and alleges what they did; a list of who CCTV footage was handed to
// is itself a record about individuals. Those two are the only fields in this
// module that carry that, and the write path seals them client-side — see
// apps/web/src/components/cctv-footage-request-form.tsx.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldDefinition, GranularityConfig, ModuleSchema } from '../schema'

/**
 * The seed timestamp, matching the other shipped schemas.
 *
 * A fixed epoch rather than a build date: a shipped default that changes its
 * `updatedAt` on every deploy would show as "recently edited" in Organization
 * Settings when nobody has touched it.
 */
const SEEDED_AT = '1970-01-01T00:00:00.000Z'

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

// ── The camera's status vocabulary ───────────────────────────────────────────

/**
 * What the device itself last reported. THE reference vocabulary, verbatim.
 *
 * Three values and no more. The reference module states plainly that it has no
 * workflow or stage field of any kind — a camera has no lifecycle, it has a
 * reported state, and it becomes healthy again the moment its defect list empties.
 *
 * An earlier version of this file declared a four-value lifecycle
 * (`in_service | fault_reported | under_repair | decommissioned`) that was invented
 * here and appears nowhere in the reference. It is gone. Nothing in the estate ever
 * moved along it except through code this system wrote, so it described a process
 * no customer had.
 *
 * Declared here rather than in ../cctv.ts because these are the stored option
 * values of the `status` field below, and cctv.ts imports from this file — the
 * other direction would be a cycle. cctv.ts re-exports them so a caller has one
 * import site.
 */
export const CAMERA_STATUSES = ['online', 'offline', 'unknown'] as const
export type CameraStatus = (typeof CAMERA_STATUSES)[number]

/**
 * The dropdown labels, from the reference's STATUS_OPTIONS.
 *
 * "Not reported" rather than "Unknown", verbatim from the reference and right for
 * the same reason: nothing has checked, which is a different statement from "we
 * checked and could not tell".
 */
export const CAMERA_STATUS_LABELS: Readonly<Record<CameraStatus, string>> = {
  online: 'Online',
  offline: 'Offline',
  unknown: 'Not reported',
}

// ── Camera register ──────────────────────────────────────────────────────────

/**
 * Camera types.
 *
 * NOT from the reference, which carried no type enum at all — only free-text make
 * and model. It is kept for one concrete reason: `GranularityConfig.classifications`
 * may not be empty (assessGranularityChange blocks publishing a schema with none),
 * and the classification axis has to be SOMETHING. A camera's type is the only
 * honest candidate on this record.
 *
 * It is also the field that decides whether a coverage question can be answered at
 * all: a PTZ camera's field of view depends on where it was pointing at the time,
 * so "the car park camera saw it" is a claim about a fixed camera and a question
 * about a PTZ one.
 *
 * Flagged as an assumption: no customer form was supplied, so the list is the
 * common estate vocabulary rather than a captured one.
 */
export const CAMERA_TYPES = [
  'Fixed Dome',
  'Fixed Bullet',
  'PTZ',
  'Thermal',
  'ANPR',
  'Other',
] as const

export const CCTV_CAMERA_FIELDS: FieldDefinition[] = [
  // ── The reference's add/edit modal, field for field ───────────────────────
  //
  // Reference order: Name, then the camera-specific block (Location, Records to
  // DVR, then a two-column grid of Channel and Make / model), then the shared grid
  // (Site, Reported status), then Notes.

  // The camera's label is also its document id — see isUsableCameraName in
  // cctv.ts. The reference used auto-ids and enforced name uniqueness only on
  // bulk import, which let two `DVR-1`s be hand-created and then made every
  // later import row referencing that name fail as ambiguous. Using the name as
  // the id closes that on every write path, and is the ONE deliberate departure
  // inside this block.
  f('name', 'Name', {
    required: true,
    order: 10,
    group: 'Camera',
    help: 'The label on the device — CAM-01. Used as the camera’s permanent id, so it cannot be changed later.',
  }),
  // Not in the reference modal. Present because the platform requires at least one
  // classification — see CAMERA_TYPES above. Placed here rather than appended so
  // the two identity questions stay together on screen.
  f('cameraType', 'Camera type', {
    type: 'select',
    required: true,
    order: 15,
    group: 'Camera',
    options: CAMERA_TYPES,
  }),
  // ONE free-text location field, not two.
  //
  // An earlier version of this file split it into `locationDetail` ("where the
  // camera is mounted") and `coverageArea` ("what it covers") on the argument that
  // a technician and an investigator ask different questions of it. The reference
  // asks one question and stores one answer, so that is what is stored — including
  // the reference's own hint text, which is the best statement of what belongs in
  // it that anybody wrote.
  f('location', 'Location', {
    order: 20,
    group: 'Camera',
    help: 'Where it points — the thing a guard would say. For example “Main gate, east approach”.',
  }),

  // ── Recording chain ───────────────────────────────────────────────────────
  //
  // In the reference this was a SELECT over the DVR register, and picking one is
  // what made the health cascade possible. There is no DVR register in this
  // system, so it is free text and the outage is inferred from the cameras
  // instead — see presumedDvrOutages in cctv.ts, and the report note about the two
  // registers that were not built.
  f('dvrId', 'Records to DVR', {
    required: true,
    order: 30,
    group: 'Recording',
    help: 'Health cascades down this link. Cameras that go dark together on one DVR are reported as one fault.',
  }),
  f('channel', 'Channel', {
    order: 40,
    group: 'Recording',
    help: 'The recorder channel, as labelled on the unit — for example CH-04.',
  }),
  // The label really does say "Make / model" while the input writes only `model`.
  //
  // That is the reference's wording over the reference's binding, reproduced
  // deliberately. It is a mistake — the reference also stores a separate `make`,
  // capturable only through its CSV import — and it is left in place rather than
  // quietly split, because the decision to replicate was made with the cost known.
  // The consequence here is that `make` has no capture path at all until the bulk
  // import is built; see the Camera interface in cctv.ts.
  f('model', 'Make / model', { order: 50, group: 'Recording' }),

  // ── Placement ─────────────────────────────────────────────────────────────
  //
  // Required, where the reference's was optional. The reference let a camera
  // inherit its site from the DVR it recorded to, which cannot work here: there is
  // no DVR record to inherit from, and this platform derives `region` and `entity`
  // from the site register to decide who may read the camera at all. A camera with
  // no site would be invisible to every scoped role.
  f('siteId', 'Site', { type: 'site', required: true, order: 60, group: 'Placement' }),
  // On the form, exactly as it was in the reference.
  //
  // An earlier version of this file kept the reported status off the schema on the
  // argument that "a form that could set it would let whoever registered a camera
  // declare it healthy". The reference disagrees and puts it in the modal, so it is
  // in the modal. The form default there is 'online'; ours defaults a NEW camera to
  // 'unknown' when the field is left alone, which is the reference's own stored
  // fallback and the more honest of its two answers.
  f('status', 'Reported status', {
    type: 'select',
    required: true,
    order: 70,
    group: 'Placement',
    options: CAMERA_STATUSES,
    help: 'What the device itself last said. Whether it is actually usable is worked out from this and from its DVR — it is never typed in.',
  }),
  f('notes', 'Notes', { type: 'textarea', order: 80, group: 'Placement' }),

  // ── Fields the reference does not have ────────────────────────────────────
  //
  // Kept, and kept together, because the reference has no equivalent to check them
  // against. Every one of them exists to serve the footage-request half of this
  // module, which the reference has no equivalent to at all.

  // The retention window. This is the field the whole footage-request flow turns
  // on — footage evaporates, so an approval that arrives after the window has
  // closed hands over nothing. Plain and numeric so "which cameras keep footage
  // long enough for a claim" is a query rather than a spreadsheet.
  f('retentionDays', 'Footage kept for (days)', {
    type: 'number',
    required: true,
    order: 90,
    group: 'Retention and checks',
    validation: { min: 1, max: 3650 },
    help: 'How long this camera’s recordings survive before they are overwritten. A footage request outside this window cannot be fulfilled.',
  }),
  // The interval is configuration on the camera, not a global constant: a camera
  // over a till is walked past daily and one on a perimeter mast is checked
  // quarterly, and a single estate-wide cadence would either flood the due list or
  // never raise the mast.
  f('checkIntervalDays', 'Check every (days)', {
    type: 'number',
    required: true,
    order: 100,
    group: 'Retention and checks',
    validation: { min: 1, max: 365 },
    help: 'How often this camera is physically checked. Drives the due and overdue lists.',
  }),
  f('commissionedOn', 'Commissioned', {
    type: 'date',
    order: 110,
    group: 'Retention and checks',
    help: 'When the camera went live. A check or a footage window before this date is refused.',
  }),
  // The reference held an IP address on the DVR and the Meraki switch, not on the
  // camera. Since neither of those registers exists here, this is the only network
  // handle on the estate, and without it a dark camera cannot be pinged before
  // somebody is sent to look at it.
  f('ipAddress', 'IP address', {
    order: 120,
    group: 'Retention and checks',
    // Deliberately permissive: IPv4, IPv6 and a hostname all appear on real
    // estates, and a strict IPv4 pattern would reject a perfectly good record and
    // give the person typing it no way to save their work.
    validation: { maxLength: 60 },
    help: 'Optional. Used to check whether a camera is reachable before a visit is booked.',
  }),
]

/**
 * ── A camera has no lifecycle ────────────────────────────────────────────────
 *
 * `workflow` is the reference's three reported statuses and nothing else. That is
 * not a pipeline and it is not a cycle — it is a set of states a device reports
 * itself to be in, and it moves when a person looks at the camera or a monitoring
 * integration writes to it. Nothing advances it, and nothing can be "overdue in a
 * stage", which is why `slaDays` is empty.
 *
 * It is DECLARED because Analytics and the schema editor both read
 * `granularity.workflow` to learn what statuses exist. A schema that declared
 * stages the module does not have is a schema that lies to the workflow engine —
 * see the equipment note in schema-defaults.ts for what that cost last time.
 *
 * CCTV deliberately does not use the shared stage control (workflow.ts): its
 * one-forward-at-a-time rule would refuse `offline → online`, which is what
 * "somebody fixed it" looks like.
 */
export const CCTV_GRANULARITY: GranularityConfig = {
  // Cameras are placed to the metre, not to the site — "which camera" is only a
  // useful answer if the record says where in the building it is.
  captureLevel: 'zone',
  classifications: [...CAMERA_TYPES],
  workflow: [...CAMERA_STATUSES],
  // Empty, and that is the point: none of the three statuses is a stage anybody
  // is working through, so none of them can be late. The previous version set
  // SLAs against `fault_reported` and `under_repair`, two statuses that no longer
  // exist because they never existed in the reference.
  slaDays: {},
  numbering: { prefix: 'CAM', scope: 'site', reset: 'never' },
}

export const CCTV_MODULE_ID = 'cctv'

// ── Footage requests ─────────────────────────────────────────────────────────

/**
 * Why footage is being asked for.
 *
 * Entirely greenfield — the reference had no footage request of any kind, no
 * approval and no retention concept. Everything in this half of the module is
 * therefore a design decision rather than a replication, and it is kept because the
 * reference has nothing to replace it with.
 *
 * Plain rather than sealed because this is the field a disclosure register is
 * reported by: "how many police requests did we serve last quarter" is a question a
 * data protection officer is asked and must be able to answer without decrypting
 * anything.
 */
export const FOOTAGE_REQUEST_PURPOSES = [
  'Incident investigation',
  'Injury investigation',
  'Security incident or theft',
  'Health and safety observation',
  'Insurance claim',
  'Police or regulator request',
  'Subject access request',
  'Other',
] as const

export const CCTV_FOOTAGE_REQUEST_FIELDS: FieldDefinition[] = [
  f('purpose', 'Why the footage is needed', {
    type: 'select',
    required: true,
    order: 10,
    group: 'Request',
    options: FOOTAGE_REQUEST_PURPOSES,
  }),
  // Sealed. A justification names people and states what they are believed to
  // have done, written by someone who does not yet know whether it is true. Same
  // reasoning as an incident narrative.
  f('justification', 'What you need it for', {
    type: 'textarea',
    required: true,
    order: 20,
    group: 'Request',
    sensitivity: 'encrypted:general',
    validation: { maxLength: 4000 },
    help: 'Encrypted before it leaves this device. Say what you are looking for and why — an approver cannot weigh a request that does not say.',
  }),
  // Sealed. A plaintext list of who footage was released to is a disclosure log
  // about named individuals, and it is precisely the list that must not be
  // readable by everyone who can read the camera register.
  f('releaseTo', 'Who it will be released to', {
    required: true,
    order: 30,
    group: 'Request',
    sensitivity: 'encrypted:general',
    validation: { maxLength: 300 },
  }),
  f('linkedRecordRef', 'Related record', {
    order: 40,
    group: 'Request',
    help: 'The incident, injury or audit reference this belongs to, if there is one.',
  }),

  // ── The footage window ─────────────────────────────────────────────────────
  //
  // Day granularity, and that is a limitation rather than a choice: the schema
  // engine has no datetime field type, and adding one is a change to schema.ts
  // which this module does not own. `timeWindowNote` carries the hours until it
  // does, and is deliberately free text rather than a fake pair of time fields
  // that nothing validates.
  f('footageFrom', 'Footage from', {
    type: 'date',
    required: true,
    order: 50,
    group: 'Footage window',
    help: 'The earliest day you need. This is the day the retention window is measured from.',
  }),
  f('footageTo', 'Footage to', {
    type: 'date',
    required: true,
    order: 60,
    group: 'Footage window',
  }),
  f('timeWindowNote', 'Time of day', {
    order: 70,
    group: 'Footage window',
    validation: { maxLength: 200 },
    help: 'Optional, free text — e.g. “around 14:00 to 15:30”. Narrowing it means less footage has to be reviewed and released.',
  }),
]

/**
 * ── The footage-request lifecycle is a BRANCHING pipeline ────────────────────
 *
 * The camera has no lifecycle; this record does, because it is a decision somebody
 * has to make. It moves in one direction, but it does not move in a line:
 *
 *     requested ─┬─→ approved ──→ fulfilled
 *                ├─→ refused
 *                └─→ withdrawn        (also reachable from `approved`)
 *
 * `refused` is not a stage before `approved`, it is the other outcome of the same
 * decision. Declaring this list as a linear `granularity.workflow` and driving it
 * with the shared stage machine would make `refuseTransition` reject every refusal
 * as a `skips_forward`, because `refused` sits at a later index than `approved`. So
 * this module carries its own transition table (FOOTAGE_REQUEST_TRANSITIONS in
 * cctv.ts) and does not use the shared control.
 *
 * There is deliberately no `expired` status. Whether the footage still exists is
 * COMPUTED from the footage window, the camera's retention days and today — never
 * stored. A stored expiry flag needs a nightly job to stay true, and the morning
 * that job does not run every dead request reports as actionable. Same reasoning
 * as dueState in equipment.ts and stageSla in workflow.ts.
 */
export const CCTV_FOOTAGE_REQUEST_GRANULARITY: GranularityConfig = {
  // A request is about a camera, and the camera already pins the zone. Set to
  // 'site' because a request is raised, approved and answered at site level.
  captureLevel: 'site',
  classifications: [...FOOTAGE_REQUEST_PURPOSES],
  workflow: ['requested', 'approved', 'refused', 'fulfilled', 'withdrawn'],
  // Footage is being overwritten while a request sits waiting for a decision, so
  // this SLA is not administrative tidiness — it is the difference between a
  // decision and nothing to decide about.
  slaDays: { requested: 3, approved: 7 },
  numbering: { prefix: 'FR', scope: 'site', reset: 'yearly' },
}

export const CCTV_FOOTAGE_REQUEST_MODULE_ID = 'cctvFootageRequests'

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

export const CCTV_SCHEMA: ModuleSchema = build(
  CCTV_MODULE_ID,
  CCTV_GRANULARITY,
  CCTV_CAMERA_FIELDS,
)

export const CCTV_FOOTAGE_REQUEST_SCHEMA: ModuleSchema = build(
  CCTV_FOOTAGE_REQUEST_MODULE_ID,
  CCTV_FOOTAGE_REQUEST_GRANULARITY,
  CCTV_FOOTAGE_REQUEST_FIELDS,
)

/**
 * Both shipped schemas, keyed by module id.
 *
 * Exported as a pair so whoever registers them in DEFAULT_SCHEMAS cannot register
 * one and forget the other — a camera register with no footage-request schema is
 * a module whose second half throws SchemaMissing at runtime.
 */
export const CCTV_SCHEMAS: Readonly<Record<string, ModuleSchema>> = {
  [CCTV_MODULE_ID]: CCTV_SCHEMA,
  [CCTV_FOOTAGE_REQUEST_MODULE_ID]: CCTV_FOOTAGE_REQUEST_SCHEMA,
}
