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
// The camera fields are taken from a working CCTV module rather than invented:
// name, location, the recorder the camera records to, channel, make, model and
// notes are all fields that estate actually captures. Three additions are called
// out where they appear, because they were NOT in the reference and are therefore
// the parts most likely to be wrong for a given customer.
//
// The footage-request fields have no reference at all. That module had no footage
// request, no approval, and no retention concept whatsoever — so every field below
// is a design decision, and is commented as one.
//
// ── Which fields are encrypted, and why exactly these ────────────────────────
//
// Same rule as the incident schema: anything a list filters, sorts or groups by
// must stay plain, because an encrypted value is opaque to the datastore.
//
// So on a camera, EVERYTHING is plain. A camera's location and coverage area are
// the two things a footage request is resolved against — "which camera saw the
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

// ── Camera register ──────────────────────────────────────────────────────────

/**
 * Camera types.
 *
 * NOT from the reference, which carried no type enum at all — only free-text
 * make and model. It is added because the type is what decides whether a coverage
 * question can even be answered: a PTZ camera's field of view depends on where it
 * was pointing at the time, so "the car park camera saw it" is a claim about a
 * fixed camera and a question about a PTZ one. Free text cannot be filtered on,
 * and this is a filter every footage request needs.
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
  // The camera's label is also its document id — see isUsableCameraName in
  // cctv.ts. The reference used auto-ids and enforced name uniqueness only on
  // bulk import, which let two `DVR-1`s be hand-created and then made every
  // later import row referencing that name fail as ambiguous.
  f('name', 'Camera name or asset tag', {
    required: true,
    order: 10,
    group: 'Identity',
    help: 'The label on the device. Used as the camera’s permanent id, so it cannot be changed later.',
  }),
  f('cameraType', 'Camera type', {
    type: 'select',
    required: true,
    order: 20,
    group: 'Identity',
    options: CAMERA_TYPES,
  }),
  f('make', 'Make', { order: 30, group: 'Identity' }),
  f('model', 'Model', { order: 40, group: 'Identity' }),

  f('siteId', 'Site', { type: 'site', required: true, order: 50, group: 'Where' }),
  // Two location fields, deliberately. The reference had one free-text
  // `location` labelled "Where it points", which conflated the two questions
  // asked of it: a technician asks where to walk to, and an investigator asks
  // what the camera can see. One field answers whichever the person who typed it
  // had in mind, and there is no way to tell which afterwards.
  f('locationDetail', 'Where the camera is mounted', {
    required: true,
    order: 60,
    group: 'Where',
    help: 'Building, floor and position — enough for a technician to find it.',
  }),
  f('coverageArea', 'What it covers', {
    required: true,
    order: 70,
    group: 'Where',
    help: 'The area in view. This is what a footage request is matched against, so name the place, not the direction.',
  }),

  // ── Recording chain ────────────────────────────────────────────────────────
  //
  // `recorderId` is what makes the health cascade possible: cameras that go dark
  // together on one recorder are one fault, not forty. See presumedRecorderOutages
  // in cctv.ts.
  f('recorderId', 'Records to', {
    required: true,
    order: 80,
    group: 'Recording',
    help: 'The DVR or NVR this camera records to. Cameras that go dark together on one recorder are reported as one fault.',
  }),
  f('channel', 'Channel', {
    order: 90,
    group: 'Recording',
    help: 'The recorder channel, as labelled on the unit — e.g. CH-04.',
  }),
  // Added: the reference held an IP address on the DVR and the Meraki switch but
  // not on the camera. A camera on an IP estate has one, and without it a dark
  // camera cannot be pinged before someone is sent to look at it.
  f('ipAddress', 'IP address', {
    order: 100,
    group: 'Recording',
    // Deliberately permissive: IPv4, IPv6 and a hostname all appear on real
    // estates, and a strict IPv4 pattern would reject a perfectly good record and
    // give the person typing it no way to save their work.
    validation: { maxLength: 60 },
    help: 'Optional. Used to check whether a camera is reachable before a visit is booked.',
  }),
  // Greenfield: the retention window. The reference had no retention concept, and
  // this is the field the whole footage-request half of the module turns on —
  // footage evaporates, so an approval that arrives after the window has closed
  // hands over nothing. Plain and numeric so "which cameras keep footage long
  // enough for a claim" is a query rather than a spreadsheet.
  f('retentionDays', 'Footage kept for (days)', {
    type: 'number',
    required: true,
    order: 110,
    group: 'Recording',
    validation: { min: 1, max: 3650 },
    help: 'How long this camera’s recordings survive before they are overwritten. A footage request outside this window cannot be fulfilled.',
  }),

  // ── Health checks ──────────────────────────────────────────────────────────
  //
  // The interval is configuration on the camera, not a global constant: a camera
  // over a till is walked past daily and one on a perimeter mast is checked
  // quarterly, and a single estate-wide cadence would either flood the due list
  // or never raise the mast.
  f('checkIntervalDays', 'Check every (days)', {
    type: 'number',
    required: true,
    order: 120,
    group: 'Health checks',
    validation: { min: 1, max: 365 },
    help: 'How often this camera is physically checked. Drives the due and overdue lists.',
  }),
  f('commissionedOn', 'Commissioned', {
    type: 'date',
    order: 130,
    group: 'Health checks',
    help: 'When the camera went live. A check or a footage window before this date is refused.',
  }),
  f('notes', 'Notes', { type: 'textarea', order: 140, group: 'Health checks' }),
]

/**
 * ── The camera lifecycle is a CYCLE, not a pipeline ──────────────────────────
 *
 * Worth stating plainly, because the obvious guess is wrong in the same way it
 * was wrong for equipment. A camera goes
 *
 *     in_service → fault_reported → under_repair → in_service
 *
 * and comes back to where it started. A repaired camera returning to service is
 * the normal outcome, not an exception — which is exactly what the reference did,
 * in its own way: it stored no camera state at all, and a camera became healthy
 * again the moment its defect list emptied.
 *
 * So CCTV deliberately does NOT use the shared stage control (workflow.ts). Its
 * one-forward-at-a-time rule is what makes an incident investigation defensible
 * and it would simply block a repaired camera from going back on the wall.
 * Transitions here are driven by health checks and repair completion through
 * `statusAfterHealthCheck` and `refuseCameraStatusChange`.
 *
 * The workflow is still DECLARED, because Analytics and the schema editor both
 * read `granularity.workflow` to learn what statuses exist. It is a set of states
 * with an explicit transition table, not an order.
 */
export const CCTV_GRANULARITY: GranularityConfig = {
  // Cameras are placed to the metre, not to the site — 'which camera' is only a
  // useful answer if the record says where in the building it is.
  captureLevel: 'zone',
  classifications: [...CAMERA_TYPES],
  workflow: ['in_service', 'fault_reported', 'under_repair', 'decommissioned'],
  // A camera left in a fault state is a blind spot in the estate, so both working
  // states carry a clock. Nothing is set for `in_service` (nothing is pending) or
  // `decommissioned` (it is over).
  slaDays: { fault_reported: 7, under_repair: 21 },
  numbering: { prefix: 'CAM', scope: 'site', reset: 'never' },
}

export const CCTV_MODULE_ID = 'cctv'

// ── Footage requests ─────────────────────────────────────────────────────────

/**
 * Why footage is being asked for.
 *
 * Entirely greenfield — the reference had no footage request of any kind. Plain
 * rather than sealed because this is the field a disclosure register is reported
 * by: "how many police requests did we serve last quarter" is a question a data
 * protection officer is asked and must be able to answer without decrypting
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
 * It moves in one direction, unlike a camera, but it does not move in a line:
 *
 *     requested ─┬─→ approved ──→ fulfilled
 *                ├─→ refused
 *                └─→ withdrawn        (also reachable from `approved`)
 *
 * `refused` is not a stage before `approved`, it is the other outcome of the same
 * decision. Declaring this list as a linear `granularity.workflow` and driving it
 * with the shared stage machine would make `refuseTransition` reject every
 * refusal as a `skips_forward`, because `refused` sits at a later index than
 * `approved`. So this module carries its own transition table
 * (FOOTAGE_REQUEST_TRANSITIONS in cctv.ts) and does not use the shared control.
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
