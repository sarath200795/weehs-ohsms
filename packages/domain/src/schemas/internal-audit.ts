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
//   SEALED (encrypted:general) — `description`, `evidence` and `rootCause`. A
//   nonconformity narrative routinely names the person who did not follow the
//   procedure, quotes what they said in the interview, and asserts fault before
//   anything is verified. That is a disciplinary record in all but name, and the
//   platform operator has no business being able to read it.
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
// ─────────────────────────────────────────────────────────────────────────────

import {
  AUDIT_MODULE_ID,
  AUDIT_STANDARDS,
  AUDIT_STATUSES,
  AUDIT_TYPES,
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
 * which is the deadline for ONE finding. An audit gets 15 days in `response`
 * while an individual major nonconformity inside it must be answered in 7 — the
 * audit is not late until the last finding is, but a major NC is late on its own
 * schedule. Two different questions, so two different clocks.
 *
 * `closed` has no SLA: a closed audit is not waiting for anything.
 */
const AUDIT_GRANULARITY: GranularityConfig = {
  // `site` and not `zone`: an audit is scoped to a management system at a site,
  // and the department or area it covered is captured as text because it is often
  // a process ("procurement") rather than a place.
  captureLevel: 'site',
  classifications: [...AUDIT_TYPES],
  workflow: [...AUDIT_STATUSES],
  slaDays: { planned: 30, fieldwork: 5, response: 15, verification: 21 },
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
  f('standard', 'Audited against', {
    type: 'select',
    required: true,
    order: 20,
    group: 'Programme',
    options: [...AUDIT_STANDARDS],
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
  f('departmentOrArea', 'Department, area or process', {
    order: 60,
    group: 'Where',
    help: 'Often a process rather than a place — “procurement”, “contractor management”.',
    validation: { maxLength: 500 },
  }),
  f('plannedStartDate', 'Planned start', {
    type: 'date',
    required: true,
    order: 70,
    group: 'When',
  }),
  f('plannedEndDate', 'Planned end', { type: 'date', order: 80, group: 'When' }),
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
  f('leadAuditor', 'Lead auditor', {
    required: true,
    order: 100,
    group: 'People',
    validation: { maxLength: 200 },
  }),
  f('auditTeam', 'Other auditors', {
    order: 110,
    group: 'People',
    help: 'Names, comma separated.',
    validation: { maxLength: 1000 },
  }),
  f('auditee', 'Auditee (process owner)', {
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
  f('clauseRef', 'Clause', {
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
  f('findingType', 'Type of finding', {
    type: 'select',
    required: true,
    order: 30,
    group: 'The finding',
    options: FINDING_GRANULARITY.classifications,
    help:
      'A conforming finding is still a finding — it is what evidences that the clause was ' +
      'actually looked at.',
  }),
  // Hidden for a conforming finding, and therefore not required for one: there is
  // no severity to a clause that was met. validateAgainstSchema treats a hidden
  // required field as not required, which is what makes this work.
  f('severity', 'Severity', {
    type: 'select',
    required: true,
    order: 40,
    group: 'The finding',
    options: [...FINDING_SEVERITIES],
    visibleWhen: {
      field: 'findingType',
      in: ['opportunity_for_improvement', 'observation', 'minor_nc', 'major_nc'],
    },
    help:
      'How much harm the gap could cause — a different question from how far short of the ' +
      'requirement it fell. An isolated lapse in fall protection is critical.',
  }),
  // Sealed. Names the person who did not follow the procedure, quotes interviews,
  // and asserts fault before anything is verified.
  f('description', 'What was found', {
    type: 'textarea',
    required: true,
    order: 50,
    group: 'The finding',
    sensitivity: 'encrypted:general',
    validation: { maxLength: 4000 },
  }),
  // Sealed for the same reason, and required for EVERY type — the reference
  // enforced exactly this ("Objective evidence is mandatory for every finding,
  // regardless of type"), and it is the rule that separates an audit from an
  // opinion. It is also what an auditee disputes first.
  f('evidence', 'Objective evidence', {
    type: 'textarea',
    required: true,
    order: 60,
    group: 'The finding',
    sensitivity: 'encrypted:general',
    help:
      'What you actually saw, read or measured — document numbers, dates, records checked. ' +
      'Required for a conforming finding too: it is the proof the clause was examined.',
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
    visibleWhen: { field: 'findingType', in: ['minor_nc', 'major_nc'] },
    help: 'As opposed to a process that exists and lapsed. Either one makes this a MAJOR.',
  }),
  f('repeatOfClosedFinding', 'Repeat of a finding already closed', {
    type: 'boolean',
    order: 80,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['minor_nc', 'major_nc'] },
    help: 'The correction did not work, which is a system failure. Makes this a MAJOR.',
  }),
  f('immediateRiskOfSeriousHarm', 'Could cause death or serious injury before correction', {
    type: 'boolean',
    order: 90,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['minor_nc', 'major_nc'] },
    help: 'Makes this a MAJOR.',
  }),
  f('legalBreach', 'Is itself a breach of a legal requirement', {
    type: 'boolean',
    order: 100,
    group: 'Grading (nonconformities only)',
    visibleWhen: { field: 'findingType', in: ['minor_nc', 'major_nc'] },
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
  // The auditee's half. Sealed, because a cause analysis explains why somebody
  // did not do something and reads as a disciplinary note.
  f('rootCause', 'Why did this happen?', {
    type: 'textarea',
    order: 120,
    group: 'Response',
    sensitivity: 'encrypted:general',
    visibleWhen: { field: 'findingType', in: ['minor_nc', 'major_nc'] },
    help:
      'ISO 45001 §10.2 requires the cause to be determined before the correction. A finding ' +
      'closed without one documents that it happened but not why.',
    validation: { maxLength: 4000 },
  }),
  // ── The Action Tracker boundary, in one field ─────────────────────────────
  //
  // A reference and nothing more. No owner, no due date, no status — the Action
  // Tracker owns all three, with one status vocabulary for the whole platform.
  // The reference implementation nested `{ capa, owner, targetDate, status,
  // capaStatus }` inside each finding and then had a central register
  // reconstruct a state from two of them; action.ts's header records what that
  // cost. Plain, because the tracker joins on it.
  f('actionRef', 'Corrective action reference', {
    order: 130,
    group: 'Response',
    visibleWhen: { field: 'findingType', in: ['minor_nc', 'major_nc'] },
    help:
      'The action on the Action Tracker that corrects this. Owner, due date and progress live ' +
      'there, not here — one place for every action in the organisation.',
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
