// ─────────────────────────────────────────────────────────────────────────────
// Shipped schemas for Internal Audit: the audit, and the findings beneath it.
//
// Same shape and conventions as schema-defaults.ts, which owns DEFAULT_SCHEMAS.
// These two entries are declared here rather than there so a module can be built
// without editing a file every other module also edits — see the header of
// scripts/build-rules.mjs for the same reasoning applied to firestore.rules.
// Registration is one line each in schema-defaults.ts; nothing else moves.
//
// ── Which fields are encrypted, and why exactly these ────────────────────────
//
// The rule the platform follows is that anything a list filters, sorts or
// aggregates on must stay PLAIN, because an encrypted value is opaque to the
// datastore. Applied here:
//
//   PLAIN, on the AUDIT — every field. An audit is a planned activity, not an
//   allegation. The standard, the scope, the dates and the auditor are the
//   published audit programme; the people being audited are entitled to know when
//   and by whom. Sealing any of it would also make the audit register unsortable
//   by date and unfilterable by standard, which is what the register is for.
//
//   PLAIN, on a FINDING — clause, finding type and severity. These are what
//   Analytics counts: nonconformities per clause, majors per site, the trend that
//   tells an organisation whether its management system is improving. Sealing them
//   would leave the module unable to answer its own central question.
//
//   SEALED (encrypted:general) — `description`, `evidence`, `rootCause`,
//   `correction` and `capa`. A nonconformity narrative routinely names the person
//   who did not follow the procedure, quotes what they said in the interview, and
//   asserts fault before anything is verified. That is a disciplinary record in all
//   but name, and the platform operator has no business being able to read it. The
//   auditee's half reads the same way: "the supervisor had not been trained and has
//   now been" is an allegation about a named individual, so `correction` and `capa`
//   are sealed alongside the cause analysis they accompany. They are new fields,
//   replicated from the reference, and they arrive sealed rather than plain.
//
//   PLAIN, on the response — `owner` and `targetDate`. Both are what a CAPA
//   register filters, groups and sorts by, and "overdue" is a comparison against a
//   date that ciphertext cannot support. Same decision the Action Tracker makes
//   about the same two questions.
//
// The seal is APPLIED, not merely declared: apps/web/src/components/
// audit-findings-panel.tsx validates in full and then calls `sealForWrite` before
// the values leave the browser, and the server refuses a sensitive field that
// arrives unsealed (validateSealedRecord). A field marked encrypted whose form
// writes plaintext is the worst possible outcome — a declaration of protection
// that was never applied, with no error anywhere to reveal it — which is exactly
// what happened to the incident narrative for a while. See the header of
// incident-form.tsx.
//
// The `medical` key class is deliberately NOT used. It exists for clinical data
// and is wrapped only to Admin, Region Admin and Entity Admin; sealing audit
// findings under it would mean a Site Admin could raise a finding and never read
// it back, which makes an audit programme unrunnable at the site being audited.
//
// ── What the reference captures and this schema still cannot ─────────────────
//
// The fields, labels, types and option VALUES below are the reference's, taken
// from its Auditor Workplace and Auditee Workplace forms. Three things it captures
// have no equivalent here, and all three need something outside this module:
//
//   1. THE EXECUTION MATRIX. The reference's plan carries a repeating table —
//      auditor, auditee, department, area, aspect, DATE and TIME per row — so one
//      plan sends several auditors to several areas on several days. FIELD_TYPES
//      in schema.ts has no repeating-table type and no `time` type, so `dept`,
//      `area` and `aspect` are single fields on a single audit here. Adding the
//      matrix means registering a `table` field type and a renderer; both live in
//      files this module does not own.
//
//   2. EVIDENCE AS AN ATTACHMENT. The reference reads a PDF or image with
//      FileReader and stores the base64 data URL on the document (10MB cap,
//      `^(image/.*|application/pdf)$`). `evidence` here stays a SEALED textarea
//      describing what was seen, because the platform's `file` field type has no
//      upload path wired and because declassifying a narrative to store a blob
//      would break the sealing rule this module is built on.
//
//   3. PERSISTENCE OF THE NEW CAPA FIELDS. `correction`, `capa`, `owner` and
//      `targetDate` are captured and validated, but `recordFindingResponse` in
//      apps/web/src/server/audits.ts writes only `rootCause` and `actionRef`. That
//      whitelist has to grow by four keys or the auditee's answers are validated
//      and then dropped. Flagged loudly here because a field that is captured and
//      silently discarded is worse than one that was never added.
// ─────────────────────────────────────────────────────────────────────────────

import {
  AUDIT_MODULE_ID,
  AUDIT_STANDARDS,
  AUDIT_STATUSES,
  AUDIT_TYPES,
  DEFAULT_AUDIT_STANDARD,
  FINDING_MODULE_ID,
  FINDING_SEVERITIES,
  FINDING_STATES,
  FINDING_TYPES,
  ISO_45001_CLAUSE_OPTIONS,
  ISO_45001_TOP_CLAUSE_OPTIONS,
} from '../audit-finding'
import type { FieldDefinition, GranularityConfig, ModuleSchema } from '../schema'

/**
 * Matches SEEDED_AT in schema-defaults.ts.
 *
 * A fixed epoch rather than a build timestamp: a shipped default is not "updated"
 * at any moment, and a moving value would make two orgs seeded on different days
 * look like they had customised their schema differently.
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

// ── The audit ────────────────────────────────────────────────────────────────

/**
 * ── The workflow is DERIVED from AUDIT_STATUSES, not typed out again ─────────
 *
 * This is the one line in the file that has to be right. Equipment's header
 * records what the alternative cost: a module shipped a `granularity.workflow`
 * that shared not a single value with the statuses it actually stored, so
 * `refuseTransition` reported every record as sitting in an unknown stage and no
 * transition was ever permitted. Spreading the constant makes the two
 * unrepresentably different; audit-finding.test.ts asserts it as well, because a
 * later edit could replace the spread with a literal and nothing else would
 * notice.
 *
 * ── The SLAs, and how they relate to the per-finding deadline ────────────────
 *
 * These are stage SLAs for the AUDIT: how long the whole audit may sit in a
 * stage. They are intentionally not the same numbers as RESPONSE_DAYS_BY_TYPE,
 * which is the deadline for ONE finding. An audit gets 15 days in `Reported`
 * while an individual major nonconformity inside it must be answered in 7 — the
 * audit is not late until the last finding is, but a major NC is late on its own
 * schedule. Two different questions, so two different clocks.
 *
 * The keys are the reference's Title Case status literals, spaces and all,
 * because slaDays is keyed BY STATUS. That is the second place the replicated
 * label-as-value decision has to be spelled out by hand; AUDIT_STATUSES' header
 * records the cost.
 *
 * `Closed` has no SLA: a closed audit is not waiting for anything.
 */
const AUDIT_GRANULARITY: GranularityConfig = {
  // `site` and not `zone`: an audit is scoped to a management system at a site,
  // and the department or area it covered is captured as text because it is often
  // a process ("procurement") rather than a place.
  captureLevel: 'site',
  classifications: [...AUDIT_TYPES],
  workflow: [...AUDIT_STATUSES],
  slaDays: { Planned: 30, Reported: 15, 'Submitted for Verification': 21 },
  // Per-site and yearly, like incidents: an audit programme is reported per site
  // per year, and `IA-BLR001-2026-004` is what gets quoted in a certification
  // visit. `IA` rather than `AUD` to avoid being read as the audit TRAIL.
  numbering: { prefix: 'IA', scope: 'site', reset: 'yearly' },
}

const AUDIT_FIELDS: FieldDefinition[] = [
  f('auditType', 'Kind of audit', {
    type: 'select',
    required: true,
    order: 10,
    group: 'Programme',
    options: AUDIT_GRANULARITY.classifications,
    help: 'A follow-up audit exists to verify earlier corrective actions worked.',
  }),
  // ── Free text, and it used to be a select ────────────────────────────────
  //
  // The reference renders `standard` as an `<input maxLength={500}>` seeded with
  // "ISO 45001:2018" and never validates it, so an org can audit against anything
  // it writes down. Replicating that gives up the closed vocabulary this field had
  // — and with it the register's ability to filter reliably by standard, since two
  // people will type "ISO45001" and "ISO 45001:2018". AUDIT_STANDARDS survives as
  // the suggestion set named in the help text rather than as an enforced list.
  f('standard', 'Standard', {
    order: 20,
    group: 'Programme',
    help: `Defaults to ${DEFAULT_AUDIT_STANDARD}. Others in common use: ${AUDIT_STANDARDS.slice(1).join('; ')}.`,
    validation: { maxLength: 500 },
  }),
  // The reference's "Standard / Criteria Applied", captured on the finding record
  // rather than the plan — the auditor narrows the standard to what they actually
  // audited against ("ISO 45001:2018 Clause 8.1"). It sits on the audit here
  // because we have one record where the reference has two.
  f('criteria', 'Standard / Criteria Applied', {
    order: 25,
    group: 'Programme',
    help: 'e.g. ISO 45001:2018 Clause 8.1. Narrower than the standard itself.',
    validation: { maxLength: 500 },
  }),
  // Top-level clauses only. Asking an audit programme to tick 35 subclauses
  // produces a form nobody fills in honestly; findings are raised against the
  // fine-grained clause and checked back against this (see clauseIsInScope).
  f('clausesInScope', 'Clauses in scope', {
    type: 'multiselect',
    required: true,
    order: 30,
    group: 'Programme',
    options: ISO_45001_TOP_CLAUSE_OPTIONS,
    help:
      'What this audit covers. Every clause selected must have a finding recorded against it ' +
      'before the audit can be closed — silence about a clause is not evidence that it conformed.',
  }),
  f('scopeStatement', 'Scope of this audit', {
    type: 'textarea',
    required: true,
    order: 40,
    group: 'Programme',
    help: 'In one or two sentences, what was audited. This is quoted verbatim in the report.',
    validation: { maxLength: 2000 },
  }),
  f('siteId', 'Site', { type: 'site', required: true, order: 50, group: 'Where' }),
  // The reference's optional line under the site picker: a building, gate or point
  // inside the site that the site register does not model.
  f('centerCode', 'Center / Point', {
    order: 55,
    group: 'Where',
    help: 'Optional. A building, gate or point within the site.',
    validation: { maxLength: 500 },
  }),
  // ── dept / area / aspect, and why they are three fields ──────────────────
  //
  // Three columns of the reference's execution matrix, flattened. It captured them
  // per ROW, so one plan could send four auditors to four areas; we have no
  // repeating-table field type, so one audit covers one of each. Keys and labels
  // are the reference's ("Department", "Area", "Aspect / Process") so an imported
  // historical row lands in the right place.
  f('dept', 'Department', {
    order: 60,
    group: 'Where',
    validation: { maxLength: 500 },
  }),
  f('area', 'Area', {
    order: 62,
    group: 'Where',
    validation: { maxLength: 500 },
  }),
  f('aspect', 'Aspect / Process', {
    order: 64,
    group: 'Where',
    help: 'Scope or clause — often a process rather than a place, “procurement”, “contractor management”.',
    validation: { maxLength: 500 },
  }),
  // Labelled as the reference labels them. The KEYS keep their `planned` prefix:
  // apps/web/src/server/audits.ts reads `plannedStartDate` to pick the programme
  // year and orders the register by it, and firestore.indexes.json names it — none
  // of which this module owns.
  f('plannedStartDate', 'Start Date', {
    type: 'date',
    required: true,
    order: 70,
    group: 'When',
  }),
  f('plannedEndDate', 'End Date', { type: 'date', order: 80, group: 'When' }),
  // Separate from the planned dates on purpose. An audit that slipped by a week
  // is an ordinary fact about an audit programme, and overwriting the plan with
  // what happened destroys the evidence that the programme is being followed —
  // which is itself auditable under §9.2.2.
  f('auditDate', 'Date audited', {
    type: 'date',
    order: 90,
    group: 'When',
    help: 'When the fieldwork actually happened. Leave blank until it has.',
  }),
  // ── Names, not user ids, and rendered as text rather than as a picker ────
  //
  // The reference stores the plain user NAME in every people field and offers a
  // dropdown of approved org users plus an "➡️ Assign to Me" option. The STORED
  // shape is replicated — a name — and the widget is not: a `user`-typed field
  // renders a select whose values are uids, which would change what is stored, and
  // there is no field type that offers org users BY NAME. Text keeps the stored
  // value byte-compatible with the reference at the cost of the dropdown.
  f('leadAuditor', 'Lead Auditor', {
    required: true,
    order: 100,
    group: 'People',
    validation: { maxLength: 200 },
  }),
  // The reference's `team[]` — a checklist of org users, stored as an array of
  // names. Held as one comma-separated string here for the same reason: a
  // `multiselect` needs a fixed option list, and org users are not one.
  f('team', 'Audit Team Members', {
    order: 110,
    group: 'People',
    help: 'Names, comma separated.',
    validation: { maxLength: 1000 },
  }),
  f('auditee', 'Auditee', {
    required: true,
    order: 120,
    group: 'People',
    help:
      'Who answers for the area. Cannot be the lead auditor — ISO 45001 §9.2.2 requires the ' +
      'audit to be impartial, and nobody may audit their own work.',
    validation: { maxLength: 200 },
  }),
]

// ── Findings ─────────────────────────────────────────────────────────────────

/**
 * ── Findings declare a workflow they do not walk ─────────────────────────────
 *
 * `FINDING_STATES` are DERIVED from `respondedAt` and `verifiedAt` — see
 * findingState — and never stored. They are declared here because the schema
 * editor and Analytics both read `granularity.workflow` to know what states a
 * module has, and a module that reports none looks broken rather than simple.
 *
 * This is the same arrangement as injuries and equipment, neither of which drives
 * the shared stage control either. The record that DOES move through workflow.ts
 * is the audit; a finding advances by somebody recording a response or a
 * verification, which are events with authors and times, not stage moves.
 *
 * `slaDays` is empty for the same reason: a finding's deadline depends on its
 * TYPE (7 days for a major nonconformity, 15 for a minor), which a per-stage map
 * cannot express. RESPONSE_DAYS_BY_TYPE holds it instead.
 */
const FINDING_GRANULARITY: GranularityConfig = {
  captureLevel: 'site',
  classifications: [...FINDING_TYPES],
  workflow: [...FINDING_STATES],
  slaDays: {},
  // Findings take their reference from their audit (`IA-BLR001-2026-004/F03`, see
  // formatFindingRef), so this numbering block is never drawn from. It is declared
  // because GranularityConfig requires it, and `AF` matches the reference
  // implementation's own prefix so an imported historical finding still reads
  // recognisably.
  numbering: { prefix: 'AF', scope: 'site', reset: 'never' },
}

const FINDING_FIELDS: FieldDefinition[] = [
  // The full clause list including subclauses. A finding against "9" tells a
  // reader almost nothing; "9.1.2 Evaluation of compliance" tells them what
  // failed. Plain, because counting nonconformities per clause is the module's
  // central metric.
  // Labelled "Ref Clause" as the reference labels it, but kept a SELECT where the
  // reference uses a free-text box with the placeholder "e.g. 9.1.2". Free text
  // cannot be checked against the audit's declared scope, and clauseIsInScope,
  // `unassessed_clause` and the per-clause nonconformity count all depend on the
  // value being parseable. The reference's own checklist could not express what its
  // form invited — see ISO_45001_CLAUSES' header — so this is one place the select
  // is kept deliberately.
  f('clauseRef', 'Ref Clause', {
    type: 'select',
    required: true,
    order: 10,
    group: 'Against the standard',
    options: ISO_45001_CLAUSE_OPTIONS,
    help: 'Must fall within the clauses the audit declared in scope.',
  }),
  f('requirement', 'What the clause requires', {
    type: 'textarea',
    order: 20,
    group: 'Against the standard',
    help:
      'Quote or paraphrase the requirement. A finding an auditee cannot check against the ' +
      'standard is one they cannot act on.',
    validation: { maxLength: 2000 },
  }),
  // Options are the reference's four stored values, in the reference's order, with
  // the reference's long labels rendered from FINDING_TYPE_LABELS.
  f('findingType', 'Finding Type', {
    type: 'select',
    required: true,
    order: 30,
    group: 'The finding',
    options: FINDING_GRANULARITY.classifications,
    help:
      'Drives the response deadline: 30 days for an Observation or an OFI, 15 for a Minor NC, ' +
      '7 for a Major NC.',
  }),
  // Not a reference field. Kept because severity is a different axis from type —
  // the type says how far short of the requirement the organisation fell, the
  // severity says how much harm the gap could cause — and Analytics charts harm
  // across modules on one scale. No longer conditionally hidden: the reference has
  // no `conformity` type, so there is no finding here without a severity.
  f('severity', 'Severity', {
    type: 'select',
    required: true,
    order: 40,
    group: 'The finding',
    options: [...FINDING_SEVERITIES],
    help:
      'How much harm the gap could cause — a different question from how far short of the ' +
      'requirement it fell. An isolated lapse in fall protection is critical.',
  }),
  // Sealed. Names the person who did not follow the procedure, quotes interviews,
  // and asserts fault before anything is verified.
  f('description', 'Detailed Description of Finding', {
    type: 'textarea',
    required: true,
    order: 50,
    group: 'The finding',
    sensitivity: 'encrypted:general',
    help: 'Describe the specific observation or non-conformance.',
    validation: { maxLength: 4000 },
  }),
  // Sealed, and required for EVERY type — the reference enforces exactly this, in
  // its own words: "Objective evidence is mandatory — attach a file for every
  // finding (Observation, OFI, Minor NC and Major NC)." It is the rule that
  // separates an audit from an opinion, and it is what an auditee disputes first.
  //
  // A DESCRIPTION of the evidence, not the evidence itself. The reference attaches
  // the PDF or image as a base64 data URL; see item 2 in this file's header for why
  // that is not replicated and what it would take.
  f('evidence', 'Objective Evidence', {
    type: 'textarea',
    required: true,
    order: 60,
    group: 'The finding',
    sensitivity: 'encrypted:general',
    help:
      'What you actually saw, read or measured — document numbers, dates, records checked. ' +
      'Required for every finding type, an Observation included.',
    validation: { maxLength: 4000 },
  }),

  // ── Grading grounds ───────────────────────────────────────────────────────
  //
  // Plain booleans, because the grade derived from them (gradeNonconformity) has
  // to be defensible to a certification body and chartable — "how many majors
  // were legal breaches" is a question an organisation asks. Shown only for a
  // nonconformity: there is nothing to grade otherwise, and validateFinding
  // refuses a non-nonconformity that carries any of them.
  f('systemAbsent', 'No process exists for this requirement', {
    type: 'boolean',
    order: 70,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['Minor NC', 'Major NC'] },
    help: 'As opposed to a process that exists and lapsed. Either one makes this a MAJOR.',
  }),
  f('repeatOfClosedFinding', 'Repeat of a finding already closed', {
    type: 'boolean',
    order: 80,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['Minor NC', 'Major NC'] },
    help: 'The correction did not work, which is a system failure. Makes this a MAJOR.',
  }),
  f('immediateRiskOfSeriousHarm', 'Could cause death or serious injury before correction', {
    type: 'boolean',
    order: 90,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['Minor NC', 'Major NC'] },
    help: 'Makes this a MAJOR.',
  }),
  f('legalBreach', 'Is itself a breach of a legal requirement', {
    type: 'boolean',
    order: 100,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['Minor NC', 'Major NC'] },
    help: 'Makes this a MAJOR.',
  }),
  f('repeatOfFindingRef', 'Reference of the earlier finding', {
    order: 110,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'repeatOfClosedFinding', in: [true] },
    help: 'Required. “It happened before” cannot be verified without saying which one.',
    validation: { maxLength: 200 },
  }),

  // ── Response ──────────────────────────────────────────────────────────────
  //
  // The auditee's half, in the reference's own numbered order and wording. Shown
  // for EVERY finding type, not just a nonconformity: the reference opens its
  // corrective-action modal for every finding and refuses to submit until all of
  // them are answered. See requiresCorrectiveAction for why that is replicated and
  // why I think forcing a CAPA for an OFI is a mistake.
  //
  // ── Required-ness ─────────────────────────────────────────────────────────
  //
  // The reference's modal refuses to save without rootCause, correction, capa,
  // owner and targetDate. None of them is `required` HERE, because this one schema
  // covers both halves of the record and an auditor RAISING a finding has no answer
  // to give yet — marking them required would make it impossible to record a
  // finding at all. The modal-level requirement is enforced where the reference
  // enforces it, in the browser: see audit-findings-panel.tsx.
  //
  // Sealed, because a cause analysis explains why somebody did not do something,
  // and what was done about it names them again. Both read as disciplinary notes.
  f('rootCause', '1. Root Cause Analysis', {
    type: 'textarea',
    order: 120,
    group: 'Response',
    sensitivity: 'encrypted:general',
    help:
      'Why did this happen? ISO 45001 §10.2 requires the cause to be determined before the ' +
      'correction. A finding closed without one documents that it happened but not why.',
    validation: { maxLength: 4000 },
  }),
  f('correction', '2. Immediate Correction', {
    order: 122,
    group: 'Response',
    sensitivity: 'encrypted:general',
    help: 'What was done immediately. Settles what was found; does not stop it recurring.',
    validation: { maxLength: 500 },
  }),
  f('capa', '3. Corrective / Preventive Action (CAPA)', {
    type: 'textarea',
    order: 124,
    group: 'Response',
    sensitivity: 'encrypted:general',
    help: 'The long-term action that prevents recurrence.',
    validation: { maxLength: 4000 },
  }),
  // Plain, and both for the same reason: a CAPA register groups by owner and sorts
  // by target date, and derives "overdue" by comparing that date to today.
  // Ciphertext supports neither. A name, matching the reference, not a uid.
  f('owner', '4. CAPA Owner', {
    order: 126,
    group: 'Response',
    help: 'Who owns the corrective action.',
    validation: { maxLength: 200 },
  }),
  f('targetDate', '5. Target Closure Date', {
    type: 'date',
    order: 128,
    group: 'Response',
  }),
  // ── The Action Tracker boundary, and the duplication now beside it ────────
  //
  // A reference and nothing more: no owner, no due date, no status of its own —
  // the Action Tracker owns those, with one status vocabulary for the whole
  // platform. Kept, because the tracker joins on it and action.ts's header records
  // what per-module CAPA arrays cost.
  //
  // It now sits next to `owner` and `targetDate`, which answer the same two
  // questions on the finding itself. That IS the duplication this platform removed
  // and it is back because the reference captures both there; the two can disagree
  // and nothing reconciles them. Worth stating rather than hiding: if one has to
  // go, it is `owner`/`targetDate`, and the tracker keeps the answer.
  f('actionRef', 'Corrective action reference', {
    order: 130,
    group: 'Response',
    visibleWhen: { field: 'findingType', in: ['Minor NC', 'Major NC'] },
    help:
      'The action on the Action Tracker that corrects this. Progress is tracked there — one ' +
      'place for every action in the organisation.',
    validation: { maxLength: 200 },
  }),
]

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

/** The shipped `audit` schema. Register in DEFAULT_SCHEMAS under `audit`. */
export const AUDIT_SCHEMA: ModuleSchema = build(
  AUDIT_MODULE_ID,
  AUDIT_GRANULARITY,
  AUDIT_FIELDS,
)

/** The shipped `auditFindings` schema. Register under `auditFindings`. */
export const FINDING_SCHEMA: ModuleSchema = build(
  FINDING_MODULE_ID,
  FINDING_GRANULARITY,
  FINDING_FIELDS,
)

// Exported so tests and the settings UI can reach the parts without reassembling
// them, and so `assessSchemaChange` has something to diff a customised schema
// against field by field.
export { AUDIT_FIELDS, AUDIT_GRANULARITY, FINDING_FIELDS, FINDING_GRANULARITY }
