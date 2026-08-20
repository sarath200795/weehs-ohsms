// ─────────────────────────────────────────────────────────────────────────────
// Default schemas for the HSE Committee module: the committee itself, and the
// meetings held under it.
//
// These belong in DEFAULT_SCHEMAS alongside incidents, injuries, equipment and
// risk. They live in their own file because schema-defaults.ts is a contention
// point every module needs to touch — the same reasoning as rules/NN-<module>.rules
// — so a module declares its fields here and the registry imports them. See the
// registration notes at the bottom of this file.
//
// ── Which fields are encrypted, and why exactly these ────────────────────────
//
// The rule the platform follows is that anything a list filters, sorts, counts or
// charts must stay PLAIN, because encrypted values are opaque to the datastore.
// Applied to a committee that gives a clean split:
//
//   PLAIN    the committee's name, type, remit, cadence and quorum numbers; a
//            meeting's category, kind, date, time, venue, subject and attendance.
//            Every one of these is either a filter, a count, or something that has to
//            be visible without a key — quorum in particular is judged server-side,
//            and the server holds no keys at all.
//
//   SEALED   `minutes` and `decisions`, under the GENERAL key class.
//
// Minutes are the field that made this module worth encrypting. They are where a
// grievance gets recorded by name, where somebody's performance is discussed, and
// where a near-miss gets attributed. `decisions` is sealed for the same reason and
// not because it is more sensitive: a decision reads as "X to be retrained by
// month-end", which is the grievance again in one line. The subject line is
// deliberately NOT sealed — it is circulated in advance to everyone invited, it is
// what the register lists, and sealing a document that is already public would cost
// the list its usefulness for nothing. That is a knowing departure from the reference,
// which seals it; the field's own comment below sets out the full argument.
//
// ── Encryption here is APPLIED, not merely declared ──────────────────────────
//
// A field marked encrypted whose write path stores plaintext is the worst available
// outcome: a promise of protection that was never kept, with nothing anywhere to
// reveal it. So the meeting form is a client component that seals before sending
// (apps/web/src/components/committee-meetings.tsx) and posts JSON to an API
// route, exactly as the incident form does; the server validates with
// validateSealedRecord and refuses a sensitive field that arrives unsealed. The
// committee form has no sealed fields and therefore stays a plain server action.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldDefinition, GranularityConfig, ModuleSchema } from '../schema'
import {
  COMMITTEE_MODULE_ID,
  COMMITTEE_TYPES,
  COMMITTEE_TYPE_DEFINITIONS,
  COMMITTEE_STATUSES,
  MEETING_CADENCE_REQUIREMENTS,
  MEETING_FREQUENCIES,
  MEETING_KINDS,
  MEETING_MODULE_ID,
  MEETING_STATUSES,
  MEETING_TYPES,
  STATUTORY_QUORUM,
} from '../committee'

const SEEDED_AT = '1970-01-01T00:00:00.000Z'

/**
 * Field builder.
 *
 * A local copy of the one in schema-defaults.ts, which does not export it. Ten lines
 * of defaults duplicated is the cheaper trade than widening that file's public
 * surface for one caller — and a divergence between the two would show up as a field
 * with the wrong sensitivity, which `validateSchema` and the module's tests catch.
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

// ── Committees ───────────────────────────────────────────────────────────────

export const COMMITTEE_FIELDS: readonly FieldDefinition[] = [
  f('name', 'Committee name', {
    required: true,
    order: 10,
    group: 'Identity',
    help: 'What the committee is called on its own minutes, e.g. “Bengaluru Plant Safety Committee”.',
  }),
  // Codes, not labels, are the stored values. A committee's type decides whether the
  // statutory composition and quorum floors apply, so the value has to survive an org
  // admin relabelling the option — which the schema editor allows and which would
  // silently un-statutory a safety committee if the label were the key.
  f('type', 'Kind of committee', {
    type: 'select',
    required: true,
    order: 20,
    group: 'Identity',
    options: [...COMMITTEE_TYPES],
    help: COMMITTEE_TYPE_DEFINITIONS.map(
      (d) => `${d.code} — ${d.label}${d.statutory ? ' (composition and quorum are fixed by statute)' : ''}`,
    ).join('; '),
  }),
  f('scope', 'What this committee covers', {
    type: 'textarea',
    order: 30,
    group: 'Identity',
    help: 'Its remit — which operations, which contractors, which parts of the site.',
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 40, group: 'Identity' }),
  f('frequency', 'How often it must meet', {
    type: 'select',
    required: true,
    order: 50,
    group: 'Cadence',
    options: [...MEETING_FREQUENCIES],
    help: 'Overdue detection measures from the last QUORATE meeting against this interval.',
  }),
  f('constitutedOn', 'Constituted on', {
    type: 'date',
    order: 60,
    group: 'Cadence',
    help:
      'Until the committee has held a quorate meeting, the cadence clock runs from this date. ' +
      'Leave it blank and the committee can never appear on an overdue list.',
  }),

  // ── The quorum rule, as four scalars ───────────────────────────────────────
  //
  // Flattened rather than nested so SchemaForm can render it and a query can filter on
  // it: the schema engine has no field type for a nested object, and inventing one for
  // a single module is how a shared engine acquires a special case per module.
  // `quorumRuleOf` in committee.ts reassembles them.
  f('quorumMinAttendees', 'Members needed for a quorum', {
    type: 'number',
    required: true,
    order: 70,
    group: 'Quorum',
    validation: { min: 1, max: 50 },
    help:
      'A meeting with fewer serving members present is not a valid meeting: it does not count ' +
      'towards the required cadence.',
  }),
  f('quorumMinManagement', 'Management representatives needed', {
    type: 'number',
    required: true,
    order: 80,
    group: 'Quorum',
    validation: { min: 0, max: 25 },
  }),
  f('quorumMinWorkers', 'Worker representatives needed', {
    type: 'number',
    required: true,
    order: 90,
    group: 'Quorum',
    validation: { min: 0, max: 25 },
    help:
      `A statutory safety committee needs at least ${STATUTORY_QUORUM.minPerSide.worker}. ` +
      'A meeting with nobody from the workforce present does not discharge the duty to consult.',
  }),
  f('quorumRequiresChair', 'The chairperson must attend', {
    type: 'boolean',
    order: 100,
    group: 'Quorum',
  }),
]

/**
 * ── A committee's lifecycle is a short pipeline, and it does use the stage machine ──
 *
 * draft → active → dissolved, in that order and one step at a time. Unlike equipment
 * — whose statuses form a cycle, so the shared stage control would block a serviced
 * extinguisher from returning to use — a committee never goes back to being formed,
 * and a dissolved committee that could be reactivated would leave a gap in the record
 * where the cadence obligation lapsed. So the generic one-forward-at-a-time rule in
 * workflow.ts is exactly right here, and a backward move needs a reason, which is
 * what makes "we reconstituted the committee" legible two years later.
 *
 * `classifications` carries the committee TYPES, because that is what the Analytics
 * roll-up and the schema editor both read as "the categories this module has".
 *
 * No SLA. A committee does not sit in a stage waiting for something; its clock is the
 * meeting cadence, which `cadenceState` computes and no per-stage day count can
 * express.
 */
export const COMMITTEE_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...COMMITTEE_TYPES],
  workflow: [...COMMITTEE_STATUSES],
  slaDays: {},
  numbering: { prefix: 'HSEC', scope: 'site', reset: 'never' },
}

// ── Meetings ─────────────────────────────────────────────────────────────────

export const MEETING_FIELDS: readonly FieldDefinition[] = [
  // The stored values are the labels, spaces and capitals included. That is the
  // reference implementation's vocabulary reproduced verbatim, and the reason is in
  // the header of committee.ts along with what it costs. Note what follows from it:
  // an org admin who relabels one of these options in the schema editor changes what
  // is STORED, and the compliance calendar keys off the stored value — so a relabelled
  // option silently stops satisfying its statutory requirement. Every other select in
  // this module stores a code precisely to avoid that; this one is the exception, on
  // purpose.
  f('type', 'Meeting Category', {
    type: 'select',
    required: true,
    order: 5,
    group: 'When',
    options: [...MEETING_TYPES],
    help: MEETING_CADENCE_REQUIREMENTS.map((r) => `${r.type} — ${r.label}`).join('; '),
  }),
  f('kind', 'Kind of meeting', {
    type: 'select',
    required: true,
    order: 10,
    group: 'When',
    options: [...MEETING_KINDS],
    help: 'An extraordinary meeting is convened outside the normal cadence — after an incident, say.',
  }),
  f('heldOn', 'Date', { type: 'date', required: true, order: 20, group: 'When' }),
  f('startTime', 'Start time', {
    order: 30,
    group: 'When',
    // 24-hour, anchored at both ends. Left unanchored, `9:00 pm on the 3rd` would
    // match and be stored as a time nothing can sort by.
    validation: { pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
    help: '24-hour, as HH:MM.',
  }),
  f('venue', 'Where it was held', { order: 40, group: 'When' }),
  // ── `subject`, and the one place this module knowingly departs from the reference ──
  //
  // Key, label, type, requiredness and the 200-character cap are the reference's
  // exactly. What is NOT the reference's is the sensitivity: it seals `subject` under
  // the GENERAL class and this keeps it plain.
  //
  // Stated rather than buried, because it is a real difference. The subject is the
  // title on every register row, the tooltip on every calendar tile and the heading on
  // the printed minutes; sealing it means the register renders as a column of
  // ciphertext to anyone whose keys are locked, and the compliance calendar — which is
  // computed server-side, where there are no keys at all — could no longer group
  // meetings at all. The reference gets away with it because its list is assembled in
  // the browser after decryption; ours is not. The confidential content of a meeting
  // is the minutes and the decisions, and both of those ARE sealed.
  f('subject', 'Subject / Primary Agenda', {
    required: true,
    order: 50,
    group: 'Business',
    validation: { maxLength: 200 },
    help: 'The main topic of discussion, in one line. Circulated before the meeting, so this is not treated as confidential.',
  }),
  f('preRequisites', 'Pre-Requisites / Inputs', {
    type: 'textarea',
    order: 60,
    group: 'Business',
    validation: { maxLength: 5000 },
    help: 'Reference materials, incident IDs or data inputs required for this meeting.',
  }),
  // Sealed. Minutes routinely name individuals, record grievances and attribute fault.
  // NOT required: a scheduled meeting has no minutes yet, and a required field would
  // make it impossible to put one in the diary.
  f('minutes', 'Official Discussion Minutes', {
    type: 'textarea',
    order: 70,
    group: 'Business',
    validation: { maxLength: 5000 },
    sensitivity: 'encrypted:general',
  }),
  f('decisions', 'Decisions and resolutions', {
    type: 'textarea',
    order: 80,
    group: 'Business',
    sensitivity: 'encrypted:general',
    help: 'Sealed alongside the minutes — a resolution names the person it is about.',
  }),
  f('nextMeetingPlannedOn', 'Next meeting planned for', {
    type: 'date',
    order: 90,
    group: 'When',
  }),
]

/**
 * ── The one SLA in this module, and why it is on `held` ───────────────────────
 *
 * 14 days from the meeting to the minutes being circulated. Minutes that arrive two
 * months later are not a record of a consultation, they are a reconstruction of one:
 * nobody can correct them, and the actions they raise have already gone stale. The
 * stage machine's `stageSla` surfaces the breach, computed against the site's own
 * date.
 *
 * `scheduled` carries no SLA — a meeting can legitimately be in the diary for next
 * quarter. `minutes_circulated` carries none either: the gap between circulating
 * minutes and formally closing them is a matter of the next meeting approving them,
 * which the cadence already governs.
 */
/**
 * `classifications` carries the meeting CATEGORIES, not the two kinds.
 *
 * `granularity.classifications` is read as "the categories this module has" by the
 * schema editor and by anything that groups records, and the reference's categories are
 * the six MEETING_TYPES — that is what its dashboard's "Meetings by Type" donut and its
 * "All Categories" filter are built on. `kind` (regular / extraordinary) stays a field
 * but is not the grouping axis.
 */
export const MEETING_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...MEETING_TYPES],
  workflow: [...MEETING_STATUSES],
  slaDays: { held: 14 },
  numbering: { prefix: 'MOM', scope: 'site', reset: 'yearly' },
}

// ── Assembly ─────────────────────────────────────────────────────────────────

const build = (
  moduleId: string,
  granularity: GranularityConfig,
  fields: readonly FieldDefinition[],
): ModuleSchema => ({
  moduleId,
  version: 1,
  granularity,
  fields: [...fields],
  updatedAt: SEEDED_AT,
  updatedBy: 'system',
})

export const COMMITTEE_SCHEMA: ModuleSchema = build(
  COMMITTEE_MODULE_ID,
  COMMITTEE_GRANULARITY,
  COMMITTEE_FIELDS,
)

export const MEETING_SCHEMA: ModuleSchema = build(
  MEETING_MODULE_ID,
  MEETING_GRANULARITY,
  MEETING_FIELDS,
)

/**
 * Both schemas, keyed by module id, ready to spread into DEFAULT_SCHEMAS.
 *
 * Exported as a map so the registration is one spread rather than two lines that can
 * be half-applied — a `committee` schema registered without its `committeeMeetings`
 * counterpart would leave the meeting form unrenderable, and the failure would show up
 * as an empty form rather than a missing schema.
 *
 *   // packages/domain/src/schema-defaults.ts
 *   import { COMMITTEE_SCHEMAS } from './schemas/committee'
 *   export const DEFAULT_SCHEMAS = { …existing, ...COMMITTEE_SCHEMAS }
 */
export const COMMITTEE_SCHEMAS: Readonly<Record<string, ModuleSchema>> = {
  [COMMITTEE_MODULE_ID]: COMMITTEE_SCHEMA,
  [MEETING_MODULE_ID]: MEETING_SCHEMA,
}
