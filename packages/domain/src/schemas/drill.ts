// ─────────────────────────────────────────────────────────────────────────────
// The shipped `drills` schema.
//
// ── Why this lives in its own file rather than in schema-defaults.ts ─────────
//
// schema-defaults.ts is one file that every module needs to add an entry to, which
// makes it the worst contention point in the repository when several modules are
// built in parallel — the same reason rules/ is a directory of fragments rather than
// one firestore.rules. So the drill schema is declared here, in the module's own
// file, and `DEFAULT_SCHEMAS` picks it up with a one-line entry.
//
// ── What is declared here, and what is not ───────────────────────────────────
//
// Here: the fields, their types, their options, their ranges and their conditional
// visibility. This is the whole of the capture form — SchemaForm renders it and
// validateAgainstSchema validates it, and there is no hand-written per-field JSX
// anywhere in the drills module.
//
// Not here: the relationships BETWEEN fields, which a field definition has no
// vocabulary for. "A conducted drill must carry both headcounts and a filed grade",
// "an evacuation time cannot be recorded for a lockdown drill", "a fire source
// cannot be recorded for a spill drill", "a conducted date cannot be in the future"
// all live in validateDrill (../drill.ts). Both run on every write.
//
// Also not here, and this is a gap rather than a decision: four things the reference
// captured that no FieldType in this engine can express. Its `actionLog[]` and
// `capa[]` are arrays of objects; its `checklistStatus` is a map keyed by array
// index into a `checklist` snapshot; its `time` is a time-of-day. FIELD_TYPES has
// text/textarea/number/boolean/date/select/multiselect/site/user/file and nothing
// that holds any of those shapes. The `score` field below is what survives of the
// checklist — the number, without the evidence behind it.
//
// The option lists and the stage vocabulary are imported from ../drill rather than
// spelled again, so the schema and the module logic cannot disagree about what a
// drill type is. The dependency runs one way — this file imports the module, never
// the reverse — because a cycle between them would fail dependency-cruiser's
// no-circular rule, and more usefully because the module's arithmetic has no
// business depending on the form.
//
// ── Every field is `plain`, and that is a decision, not an oversight ─────────
//
// The full reasoning is on the MockDrill interface in ../drill.ts. In short: the
// reference sealed its debrief and commander fields because it captured commander
// names as free text; this schema captures the commander as a `user` field holding a
// uid, so there is no free-text name on a drill record to protect. Everything
// numeric — both timings, both headcounts, the score — must stay plain because an
// encrypted value is opaque to the datastore and could never appear on a trend line,
// which is the entire reason the evacuation time is captured. `outcome` stays plain
// for the same reason: it is what the programme rollup groups by.
//
// `medicalIncidentType` is the one that deserved an argument and got one — see the
// note on the MockDrill interface. It is plain here because the reference left it
// plain, and because this module's write path posts plaintext, so marking it sealed
// would label it protected without protecting it.
// ─────────────────────────────────────────────────────────────────────────────

import {
  DRILL_EVENT_TYPES,
  DRILL_FIRE_SOURCES,
  DRILL_MEDICAL_INCIDENT_TYPES,
  DRILL_MODULE_ID,
  DRILL_RECORDED_OUTCOMES,
  DRILL_SCORE_MAX,
  DRILL_SCORE_MIN,
  DRILL_STAGES,
  DRILL_TYPE_WITH_FIRE_SOURCE,
  DRILL_TYPE_WITH_MEDICAL_INCIDENT,
  DRILL_TYPES,
  DRILL_TYPES_WITH_MUSTER,
  EMERGENCY_TEAMS,
} from '../drill'
import type { FieldDefinition, GranularityConfig, ModuleSchema } from '../schema'

/**
 * The same `SEEDED_AT` as the other shipped schemas.
 *
 * A fixed epoch rather than a build timestamp, so the shipped default is byte-identical
 * between deployments and a diff against an org's stored override shows only the
 * org's own changes.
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

/**
 * Shown only for drill types that end at an assembly point.
 *
 * Spread into the fields that measure or verify a muster. `visibleWhen` plus
 * `required` is how the schema engine expresses a conditionally-required field:
 * validateAgainstSchema skips requiredness for a field that is currently hidden,
 * precisely so a form cannot become unsubmittable through a rule the user has no way
 * to satisfy.
 */
const WHEN_MUSTERING = {
  field: 'drillType',
  in: [...DRILL_TYPES_WITH_MUSTER],
} as const

export const DRILL_FIELDS: FieldDefinition[] = [
  // ── What was rehearsed ─────────────────────────────────────────────────────
  f('drillType', 'Scenario', {
    type: 'select',
    required: true,
    order: 10,
    group: 'The drill',
    options: [...DRILL_TYPES],
    help:
      'Chosen first, because it decides what gets measured. A lockdown scenario is not timed to ' +
      'an assembly point — moving people outside is the wrong response to an armed intruder.',
  }),
  // ── The two scenario sub-types ─────────────────────────────────────────────
  //
  // `visibleWhen` + `required: true` is the engine's idiom for a conditionally
  // required field — the same one WHEN_MUSTERING uses below — and it reproduces the
  // reference's behaviour exactly: the select is shown only for its scenario, and its
  // submit-time check ('Select the source of fire') fires only then, because
  // validateAgainstSchema skips requiredness for a field that is currently hidden.
  //
  // The OPTIONS are stored as the reference's ids, not its labels. These two fields
  // are the only place in the module where those differ, and the ids are what an
  // imported reference record carries. The consequence is visible: this engine has no
  // key/label pair for an option, so the form renders `electrical-panel` as
  // "Electrical panel" rather than the reference's "Electrical Panel / Wiring".
  // Storing the label instead would read better and would silently break any record
  // that arrived from the reference, so the id wins.
  f('fireSource', 'Source of fire', {
    type: 'select',
    required: true,
    order: 12,
    group: 'The drill',
    visibleWhen: { field: 'drillType', in: [DRILL_TYPE_WITH_FIRE_SOURCE] },
    options: [...DRILL_FIRE_SOURCES],
    help:
      'What was burning. A site that has only ever rehearsed a bin fire has not shown it can ' +
      'handle a fuel store — the response, the extinguishing agent and the exclusion zone all ' +
      'differ by source.',
  }),
  f('medicalIncidentType', 'Medical incident type', {
    type: 'select',
    required: true,
    order: 14,
    group: 'The drill',
    visibleWhen: { field: 'drillType', in: [DRILL_TYPE_WITH_MEDICAL_INCIDENT] },
    options: [...DRILL_MEDICAL_INCIDENT_TYPES],
    help:
      'Which emergency was rehearsed. Cardiac arrest is timed to the AED arriving; a suspected ' +
      'fracture is judged on not moving the casualty. They are not the same drill.',
  }),
  f('eventType', 'Record type', {
    type: 'select',
    required: true,
    order: 20,
    group: 'The drill',
    options: [...DRILL_EVENT_TYPES],
    help:
      'A real activation counts towards the site’s drill cadence. It is stronger evidence that ' +
      'the plan works than a rehearsal, so it resets the clock.',
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 30, group: 'The drill' }),

  // ── When ───────────────────────────────────────────────────────────────────
  f('plannedDate', 'Planned for', {
    type: 'date',
    order: 40,
    group: 'When',
    help:
      'Leave blank only for a real emergency nobody scheduled. A drill with neither a planned nor ' +
      'an actual date never appears on a due list.',
  }),
  f('conductedDate', 'Date it happened', {
    type: 'date',
    order: 50,
    group: 'When',
    help:
      'Blank until it actually has. This is the date the cadence is measured from, so it must not ' +
      'be filled in ahead of time.',
  }),

  // ── Who ran it ─────────────────────────────────────────────────────────────
  //
  // A `user` field, not text. The reference offered a person picker AND a free-text
  // "Or type a name…" box and stored the result twice — once as an array and once
  // joined into a string — then sealed both. Storing a uid the platform already
  // holds removes the free text, the duplicate and the reason for encrypting it.
  f('incidentCommander', 'Who ran it', {
    type: 'user',
    required: true,
    order: 60,
    group: 'Who ran it',
    help:
      'The person in charge on the day. Chosen from the member list rather than typed, so the ' +
      'record carries an identity the platform already holds.',
  }),
  f('teamsAlerted', 'Teams put on notice', {
    type: 'multiselect',
    order: 70,
    group: 'Who ran it',
    options: [...EMERGENCY_TEAMS],
  }),

  // ── The measurements ───────────────────────────────────────────────────────
  f('evacuationSeconds', 'Time to clear, in seconds', {
    type: 'number',
    order: 80,
    group: 'What was measured',
    visibleWhen: WHEN_MUSTERING,
    // 1 to 3600. Zero is refused because nobody clears a building instantly, and an
    // hour is refused because a four-figure entry is a unit mistake — somebody typing
    // minutes into a seconds field.
    validation: { min: 1, max: 3600 },
    help:
      'From the alarm sounding to the last person being accounted for. Seconds, not minutes: the ' +
      'target is three minutes, so a whole-minute figure cannot tell a comfortable pass from a ' +
      'near miss.',
  }),
  f('targetEvacuationSeconds', 'Target for this site, in seconds', {
    type: 'number',
    order: 90,
    group: 'What was measured',
    visibleWhen: WHEN_MUSTERING,
    validation: { min: 30, max: 3600 },
    help:
      'Leave blank to use the standard target for the scenario. Set it only where the building ' +
      'makes the standard unachievable — a twenty-storey tower cannot clear in three minutes, and ' +
      'judging it against three minutes produces a permanent fail everybody learns to ignore.',
  }),
  f('responseSeconds', 'Response team on scene, in seconds', {
    type: 'number',
    order: 100,
    group: 'What was measured',
    validation: { min: 1, max: 3600 },
    help: 'From the alarm to the emergency response team arriving. Recorded for every scenario.',
  }),
  f('headcountExpected', 'People expected on site', {
    type: 'number',
    order: 110,
    group: 'What was measured',
    validation: { min: 0, max: 100000 },
    help: 'From the attendance and visitor registers — everyone who should have been in the building.',
  }),
  f('headcountAccounted', 'People accounted for', {
    type: 'number',
    order: 120,
    group: 'What was measured',
    validation: { min: 0, max: 100000 },
    help:
      'Counted at the assembly point. More than expected is a finding too: it means the register ' +
      'the sweep was checked against was wrong.',
  }),
  f('assemblyPoint', 'Assembly point', {
    required: true,
    order: 130,
    group: 'What was measured',
    visibleWhen: WHEN_MUSTERING,
    validation: { maxLength: 200 },
    help: 'Where people were counted. For example: car park — north gate.',
  }),
  f('assemblyPointVerified', 'Assembly point reached, safe and usable', {
    type: 'boolean',
    order: 140,
    group: 'What was measured',
    visibleWhen: WHEN_MUSTERING,
    help:
      'Tick only if somebody confirmed it on the day. An assembly point blocked by a delivery ' +
      'lorry or downwind of the fire is a failed drill however fast the building emptied.',
  }),

  // ── The grade the site files ───────────────────────────────────────────────
  //
  // `required: false` here and required-once-conducted in validateDrill, which is the
  // one place the reference's requiredness could not be copied verbatim. The reference
  // marks it required and pre-fills 'Pass', which is safe there because its recorder
  // only ever opens after the drill has been run. This module has a `planned` stage,
  // and a grade demanded at plan time would be a drill graded before it happened —
  // with 'Pass' as the value somebody clicks past. The reason is written out in full
  // at the check itself.
  f('outcome', 'Outcome', {
    type: 'select',
    order: 142,
    group: 'What was measured',
    options: [...DRILL_RECORDED_OUTCOMES],
    help:
      'The grade the site stands behind, filed once the drill has happened. It sits beside the ' +
      'pass or fail worked out from the measurements rather than replacing it — where the two ' +
      'disagree, that disagreement is itself worth reading.',
  }),
  f('score', 'Protocol score', {
    type: 'number',
    order: 144,
    group: 'What was measured',
    validation: { min: DRILL_SCORE_MIN, max: DRILL_SCORE_MAX },
    help:
      'How much of the scenario’s protocol was actually carried out, as a percentage. The ' +
      'reference computed this from a ticked step-by-step checklist; this platform’s schema ' +
      'engine has no checklist field type, so it is entered rather than derived.',
  }),

  // ── Debrief ────────────────────────────────────────────────────────────────
  //
  // Plain, deliberately. See the header of this file and the MockDrill interface.
  f('observations', 'What happened', {
    type: 'textarea',
    order: 150,
    group: 'Debrief',
    validation: { maxLength: 5000 },
    help:
      'What worked and what did not — a blocked stairwell, an inaudible sounder, a door that was ' +
      'locked. Describe the arrangements rather than individuals: this record is readable by ' +
      'everyone at the site, and a named criticism belongs in a line-management conversation.',
  }),
  f('lessonsLearned', 'What changes as a result', {
    type: 'textarea',
    order: 160,
    group: 'Debrief',
    validation: { maxLength: 5000 },
    help:
      'The corrective actions themselves belong in the Action Tracker, where they get an owner ' +
      'and a due date. This is the summary an auditor reads beside the drill.',
  }),
]

/**
 * ── Granularity ──────────────────────────────────────────────────────────────
 *
 * `captureLevel: 'site'` — a drill is a whole-site event. Capturing it per zone
 * would be wrong: the measurement is how long the BUILDING took to clear, and a
 * per-zone drill record would make a site look drilled when only one floor was.
 *
 * `classifications` are the scenarios, which is what Analytics groups by and what
 * the reference's own `drillAnalytics()` bucketed on (`byScenario`).
 *
 * `workflow` is DRILL_STAGES from the module. See the note there on why there is no
 * `cancelled` stage.
 *
 * `slaDays` covers the two stages where delay destroys the value of the drill:
 *
 *   conducted → debriefed in 7 days. A debrief written a month later is a
 *   reconstruction. Nobody remembers which sounder was inaudible.
 *
 *   debriefed → closed in 30 days. Long enough to get a contractor in for a
 *   blocked exit, short enough that a finding cannot sit open for a year.
 *
 * `planned` deliberately has no SLA. The planned date IS its deadline, and an SLA on
 * top of it would be a second, disagreeing clock on the same stage.
 */
export const DRILL_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...DRILL_TYPES],
  workflow: [...DRILL_STAGES],
  slaDays: { conducted: 7, debriefed: 30 },
  // 'MD' rather than the reference's 'DRL': it is what a mock drill report is called
  // out loud, and the prefix appears on printouts people read.
  numbering: { prefix: 'MD', scope: 'site', reset: 'yearly' },
}

export const DRILL_SCHEMA: ModuleSchema = {
  moduleId: DRILL_MODULE_ID,
  version: 1,
  granularity: DRILL_GRANULARITY,
  fields: DRILL_FIELDS,
  updatedAt: SEEDED_AT,
  updatedBy: 'system',
}
