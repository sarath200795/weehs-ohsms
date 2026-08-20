// ─────────────────────────────────────────────────────────────────────────────
// Internal audit — audits against a management-system standard, and the findings
// raised beneath them.
//
// The file is called `audit-finding` rather than `audit` deliberately: the
// platform already has an audit TRAIL (the append-only change log, resource
// `audit_log`), and two files called "audit" meaning two unrelated things is a
// mistake somebody makes at 6pm.
//
// ── What is NOT here, and why ────────────────────────────────────────────────
//
// The capture forms are not here. Every field, its type, its options and its
// conditional visibility live in schemas/internal-audit.ts and are rendered by
// SchemaForm and checked by validateAgainstSchema. A second per-field validator
// would give the platform two things that can disagree about what a valid finding
// is — the duplication the schema engine exists to prevent.
//
// The corrective action is not here either, and that is the more important
// omission. The Action Tracker is the platform's single CAPA spine: one status
// vocabulary, one owner field, one due date, one overdue rule (see action.ts,
// whose header records what per-module CAPA arrays cost the reference
// implementation). A finding therefore carries a REFERENCE to its action and
// nothing else — no private status enum, no owner, no due date. The reference
// implementation had `capaStatus: 'Open'` nested inside a finding's `response`
// alongside a separate record-level status, and its CAPA register had to
// reconstruct a state from both. That is the specific duplication this rebuild
// removes.
//
// What IS here is what neither a schema nor the Action Tracker can express:
//
//   1. NONCONFORMITY GRADING — when a lapse is a minor NC and when it is a major
//      one. This is the single most consequential judgement in an audit (a major
//      NC can suspend a certificate) and the grounds for it are auditable, so
//      they are recorded as data and the grade is derived from them.
//
//   2. RESPONSE DEADLINES — how long an auditee has to answer, which depends on
//      the finding's type. Computed from stored dates, never stored.
//
//   3. CLOSURE CONDITIONS — what must be true before an audit may be called
//      finished. An audit closed with an unverified major NC is a false statement
//      to a certification body.
//
//   4. AUDITOR INDEPENDENCE — ISO 45001:2018 §9.2.2 requires objectivity and
//      impartiality; auditors must not audit their own work. A schema cannot say
//      "these two fields must differ".
//
//   5. AUTHORITY — thin wrappers over can(), so a caller asks "may this principal
//      do this here" and never "what role is this".
// ─────────────────────────────────────────────────────────────────────────────

import type { CalendarDate, Instant } from './base'
import { calendarDateOf, daysBetween } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import type { FieldError } from './site'
import type { Staged } from './workflow'

/**
 * Module id, so getSchema/validateAgainstSchema callers never spell it twice.
 *
 * It is `audit` and not `audits` because the shared stage machine resolves a
 * schema by the module registry's KEY (see advanceStage: `getSchema(principal,
 * module.key)`), and MODULES already carries `key: 'audit'`.
 */
export const AUDIT_MODULE_ID = 'audit'

/** Collection under `organizations/{orgId}/`. */
export const AUDIT_COLLECTION = 'audits'

/**
 * Findings hang UNDER their audit rather than in a top-level collection.
 *
 * A finding has no meaning apart from the audit that raised it — its clause, its
 * scope and its auditee all come from the parent — and the reference
 * implementation's flat `findings` collection had to denormalise all three onto
 * every row and keep them in step by hand. A subcollection also means a finding
 * cannot outlive or be re-parented away from its audit, which is what makes the
 * audit report reproducible years later. Same shape as incidents → injuries.
 */
export const FINDINGS_SUBCOLLECTION = 'findings'

/** Findings have their own schema: different fields, different sensitivity. */
export const FINDING_MODULE_ID = 'auditFindings'

// ── Standards and clauses ────────────────────────────────────────────────────

/**
 * Standards an internal audit can be run against.
 *
 * ISO 45001 first because that is what this module is shaped around, but the
 * list is deliberately not just that one: an organisation running an integrated
 * management system audits 45001, 14001 and 9001 in the same visit, and forcing
 * three separate modules on them is how the reference ended up with sixteen.
 */
export const AUDIT_STANDARDS = [
  'ISO 45001:2018',
  'ISO 14001:2015',
  'ISO 9001:2015',
  'Legal and other requirements',
  'Company standard / internal procedure',
] as const

/**
 * What the `standard` field is pre-filled with.
 *
 * The reference's scheduler seeds `standard: 'ISO 45001:2018'` into its plan state
 * and renders it as a FREE TEXT input, not a select — so AUDIT_STANDARDS is now a
 * suggestion list rather than a closed vocabulary. See the `standard` field in
 * schemas/internal-audit.ts for why the select was given up.
 */
export const DEFAULT_AUDIT_STANDARD: string = AUDIT_STANDARDS[0]

export interface ClauseDefinition {
  /** Clause number as it is cited, e.g. `9.1.2`. */
  readonly ref: string
  readonly title: string
}

/**
 * ISO 45001:2018 auditable clauses, down to the subclauses that get cited.
 *
 * The reference carried only the seven top-level clauses (4–10) in its checklist
 * builder while its finding form's own placeholder said "e.g. 9.1.2" — so the
 * checklist could not express the thing the form invited. Subclauses are included
 * here for that reason: a finding raised against "9" tells a reader almost
 * nothing, and "9.1.2 Evaluation of compliance" tells them exactly what failed.
 *
 * Clauses 1–3 (scope, normative references, terms) are absent because they state
 * nothing an organisation can conform to.
 */
export const ISO_45001_CLAUSES: readonly ClauseDefinition[] = [
  { ref: '4', title: 'Context of the organization' },
  { ref: '4.1', title: 'Understanding the organization and its context' },
  { ref: '4.2', title: 'Needs and expectations of workers and interested parties' },
  { ref: '4.3', title: 'Scope of the OH&S management system' },
  { ref: '4.4', title: 'OH&S management system' },
  { ref: '5', title: 'Leadership and worker participation' },
  { ref: '5.1', title: 'Leadership and commitment' },
  { ref: '5.2', title: 'OH&S policy' },
  { ref: '5.3', title: 'Organizational roles, responsibilities and authorities' },
  { ref: '5.4', title: 'Consultation and participation of workers' },
  { ref: '6', title: 'Planning' },
  { ref: '6.1', title: 'Actions to address risks and opportunities' },
  { ref: '6.1.2', title: 'Hazard identification and assessment of risks' },
  { ref: '6.1.3', title: 'Determination of legal and other requirements' },
  { ref: '6.2', title: 'OH&S objectives and planning to achieve them' },
  { ref: '7', title: 'Support' },
  { ref: '7.1', title: 'Resources' },
  { ref: '7.2', title: 'Competence' },
  { ref: '7.3', title: 'Awareness' },
  { ref: '7.4', title: 'Communication' },
  { ref: '7.5', title: 'Documented information' },
  { ref: '8', title: 'Operation' },
  { ref: '8.1', title: 'Operational planning and control' },
  { ref: '8.1.2', title: 'Eliminating hazards and reducing OH&S risks' },
  { ref: '8.1.3', title: 'Management of change' },
  { ref: '8.1.4', title: 'Procurement, contractors and outsourcing' },
  { ref: '8.2', title: 'Emergency preparedness and response' },
  { ref: '9', title: 'Performance evaluation' },
  { ref: '9.1', title: 'Monitoring, measurement, analysis and evaluation' },
  { ref: '9.1.2', title: 'Evaluation of compliance' },
  { ref: '9.2', title: 'Internal audit' },
  { ref: '9.3', title: 'Management review' },
  { ref: '10', title: 'Improvement' },
  { ref: '10.2', title: 'Incident, nonconformity and corrective action' },
  { ref: '10.3', title: 'Continual improvement' },
]

/**
 * How a clause is written into a stored value: `"9.1.2 Evaluation of compliance"`.
 *
 * ── Why the title travels with the number ────────────────────────────────────
 *
 * The alternative is storing the bare ref and looking the title up for display.
 * That is tidier right up to the point where the standard is revised or an org
 * audits against something this list does not know, and then every historical
 * finding renders as a naked number. A record must read correctly under the
 * schema it was captured with (see BaseDocument.schemaVersion), and a value that
 * needs a lookup table to be legible does not satisfy that on its own.
 *
 * The cost is that the ref has to be parsed back out for scope arithmetic, which
 * is what `clauseRefOf` is for — one place, tested, rather than a `split(' ')[0]`
 * at every call site.
 */
export const clauseOptionFor = (clause: ClauseDefinition): string =>
  `${clause.ref} ${clause.title}`

/** Every clause as a stored/selectable value, in standard order. */
export const ISO_45001_CLAUSE_OPTIONS: readonly string[] =
  ISO_45001_CLAUSES.map(clauseOptionFor)

/**
 * The top-level clauses, for declaring what an audit COVERS.
 *
 * Scope is declared coarsely and findings are raised finely: an audit says "we
 * looked at clause 8" and a finding says "8.1.3 Management of change failed".
 * Asking an audit programme to tick 35 subclauses would produce a form nobody
 * fills in honestly.
 */
export const ISO_45001_TOP_CLAUSE_OPTIONS: readonly string[] = ISO_45001_CLAUSES.filter(
  (c) => !c.ref.includes('.'),
).map(clauseOptionFor)

/**
 * The clause number out of a stored clause value.
 *
 * Returns '' rather than throwing for anything unparseable: a stored value that
 * predates this list, or one an org typed itself, must not take a closure check
 * down. Callers treat '' as "not matchable", which fails towards reporting a
 * problem rather than towards silently passing.
 */
export function clauseRefOf(value: unknown): string {
  if (typeof value !== 'string') return ''
  const first = value.trim().split(/\s+/)[0] ?? ''
  return /^[0-9]+(\.[0-9]+)*$/.test(first) ? first : ''
}

/**
 * Is this clause covered by an audit whose scope is `scope`?
 *
 * True when the scope names the clause itself or any ancestor of it, so a finding
 * against `9.1.2` is in scope for an audit covering `9`. The ancestor test is a
 * dotted-prefix test and not a string prefix: `'10'.startsWith('1')` is true and
 * clause 10 has nothing to do with clause 1, which is the bug a naive
 * `startsWith` produces on exactly the two clauses an OH&S audit cites most.
 */
export function clauseIsInScope(clause: unknown, scope: readonly unknown[]): boolean {
  const ref = clauseRefOf(clause)
  if (ref === '') return false

  return scope.some((entry) => {
    const scopeRef = clauseRefOf(entry)
    if (scopeRef === '') return false
    return ref === scopeRef || ref.startsWith(`${scopeRef}.`)
  })
}

// ── What kind of audit ───────────────────────────────────────────────────────

/**
 * Audit types, which are this module's `granularity.classifications`.
 *
 * `follow_up` is not decoration: a follow-up audit exists solely to verify that
 * corrective actions from an earlier audit worked, and a certification body reads
 * the two differently. Collapsing them would make the audit programme look
 * fuller than it is.
 */
export const AUDIT_TYPES = ['internal', 'follow_up', 'supplier', 'pre_certification'] as const
export type AuditType = (typeof AUDIT_TYPES)[number]

export const AUDIT_TYPE_LABELS: Readonly<Record<AuditType, string>> = {
  internal: 'Internal audit',
  follow_up: 'Follow-up audit',
  supplier: 'Supplier or contractor audit',
  pre_certification: 'Pre-certification readiness',
}

// ── The audit lifecycle ──────────────────────────────────────────────────────

/**
 * Audit stages, in order. This IS the module's `granularity.workflow`.
 *
 * ── Bound, not merely parallel ───────────────────────────────────────────────
 *
 * schemas/internal-audit.ts spreads THIS array into `granularity.workflow`
 * rather than repeating the strings. Equipment's header records why: an earlier
 * module shipped a workflow that shared not one value with the statuses the
 * module used, so `refuseTransition` reported every record as sitting in an
 * unknown stage and no transition was ever legal. Deriving one from the other
 * makes that unrepresentable; a test in audit-finding.test.ts asserts it anyway,
 * because the derivation is one careless edit away from becoming a copy.
 *
 * ── Why these four, and why it is a pipeline ─────────────────────────────────
 *
 * Unlike equipment — whose statuses form a cycle, so it cannot use the shared
 * stage control — an audit runs strictly forwards, and each stage is a distinct
 * claim the organisation is making:
 *
 *   Planned                     scheduled, scope agreed, not yet performed
 *   Reported                    findings issued; the auditee is correcting them
 *   Submitted for Verification  the auditee has answered; the auditor is checking
 *   Closed                      verified and finished
 *
 * That is exactly why the one-forward-at-a-time rule in workflow.ts matters here:
 * `Planned → Closed` in one move would record that an audit was performed,
 * findings answered and effectiveness verified, none of which happened. Backward
 * moves are allowed at any distance with a reason, which is what sending an
 * inadequate response back to the auditee is.
 *
 * ── These are the REFERENCE's literals, byte for byte ────────────────────────
 *
 * They are Title Case with spaces because the reference implementation stored its
 * DISPLAY LABELS as its status values (`status: 'Submitted for Verification'`),
 * and the decision to replicate the reference exactly was taken deliberately after
 * the cost was raised. So this is a replicated mistake, recorded as one:
 *
 *   · a value with spaces and capitals is fragile in a Firestore rule (`status in
 *     ['Submitted for Verification', …]` is one typo away from a rule that denies
 *     silently rather than erroring),
 *   · it is fragile as a composite-index key and as a rollup key,
 *   · and it cannot be relabelled without a data migration, because the label IS
 *     the value.
 *
 * A normalised vocabulary (`submitted_for_verification`) with a separate label map
 * would fix all three. It is not done here, on purpose. If it is ever revisited,
 * every literal below has to move together with `rules/53-audits.rules`
 * (`isKnownStage` and the `status == 'Planned'` create pin) and this file's tests.
 *
 * An earlier build of this module split the reference's overloaded `Reported` into
 * `fieldwork` + `response` so an SLA could sit on each. That split is given up
 * here: the reference has one state covering both, and `slaDays` now hangs the
 * response window off `Reported` alone.
 */
export const AUDIT_STATUSES = [
  'Planned',
  'Reported',
  'Submitted for Verification',
  'Closed',
] as const
export type AuditStatus = (typeof AUDIT_STATUSES)[number]

/**
 * The words the AUDITOR sees on a task card, which is where the stage is acted on.
 *
 * The reference showed a different label for the same stored value on every screen
 * — the auditor's card said "Verify Now" where the register said "In Verification"
 * — so one label map cannot be right for both. This is the auditor's set;
 * AUDIT_STATUS_REGISTER_LABELS below is the register's.
 */
export const AUDIT_STATUS_LABELS: Readonly<Record<AuditStatus, string>> = {
  Planned: 'Needs Audit',
  Reported: 'Correction Pending',
  'Submitted for Verification': 'Verify Now',
  Closed: 'Closed',
}

/**
 * The words a READ-ONLY register or dashboard row uses for the same stored value.
 *
 * From the reference's FindingsRegister (`RECORD_LABEL`): a list is read by
 * somebody scanning for outstanding work, and "Correction Pending" in a status
 * column reads as an instruction to the reader rather than a state of the record.
 */
export const AUDIT_STATUS_REGISTER_LABELS: Readonly<Record<AuditStatus, string>> = {
  Planned: 'Planned',
  Reported: 'Open',
  'Submitted for Verification': 'In Verification',
  Closed: 'Closed',
}

export const isAuditStatus = (value: unknown): value is AuditStatus =>
  typeof value === 'string' && (AUDIT_STATUSES as readonly string[]).includes(value)

// ── Finding types ────────────────────────────────────────────────────────────

/**
 * What an auditor recorded against a clause.
 *
 * ── The reference's four stored values, in the reference's own order ─────────
 *
 * `'Observation' | 'OFI' | 'Minor NC' | 'Major NC'`, taken verbatim from the
 * `<select>` in the reference's Auditor Workplace. Same replication decision, and
 * the same cost, as AUDIT_STATUSES: the stored value is a label, so it cannot be
 * relabelled and it is duplicated into `rules/53-audits.rules` (`isKnownType`) as
 * a string list a typo would silently break.
 *
 * ── What replicating this gave up ────────────────────────────────────────────
 *
 * An earlier build carried a fifth type, `conformity`, for recording that a clause
 * WAS looked at and found satisfactory. The reference has no such type — it can
 * only record problems — which means an audit report of three nonconformities and
 * silence about the other thirty clauses does not evidence that the other thirty
 * were audited: "no finding" and "not audited" look identical. I think that is a
 * real defect in the reference and it is replicated here on purpose. The
 * `unassessed_clause` closure blocker survives it, because ANY finding against a
 * clause satisfies it and `Observation` — the reference's default type — is the
 * lightest way to say "checked, nothing wrong".
 *
 * ── The order is the reference's, and it is odd ──────────────────────────────
 *
 * `FINDING_TYPE_RANK` is derived from this array's order, so worst must be last.
 * The reference lists Observation before OFI, which makes an OFI rank as WORSE
 * than an observation — backwards, since an observation is a drift towards a
 * nonconformity and an OFI is a suggestion where nothing is wrong. Replicated as
 * found; `worstFindingType` inherits it.
 */
export const FINDING_TYPES = ['Observation', 'OFI', 'Minor NC', 'Major NC'] as const
export type FindingType = (typeof FINDING_TYPES)[number]

/**
 * The long labels the reference's capture `<select>` shows.
 *
 * Its read-only registers show the stored value itself ("OFI", "Minor NC") rather
 * than these, which is why nothing here is a second map: a register renders
 * `finding.findingType` directly.
 */
export const FINDING_TYPE_LABELS: Readonly<Record<FindingType, string>> = {
  Observation: 'Observation',
  OFI: 'Opp. for Improv. (OFI)',
  'Minor NC': 'Minor Non-Conformance',
  'Major NC': 'Major Non-Conformance',
}

/** What a new finding starts as, matching the reference's `type: 'Observation'`. */
export const DEFAULT_FINDING_TYPE: FindingType = 'Observation'

/** Higher is worse. Derived from FINDING_TYPES order so the two cannot disagree. */
export const FINDING_TYPE_RANK: Readonly<Record<FindingType, number>> = Object.fromEntries(
  FINDING_TYPES.map((type, index) => [type, index]),
) as Record<FindingType, number>

export const isFindingType = (value: unknown): value is FindingType =>
  typeof value === 'string' && (FINDING_TYPES as readonly string[]).includes(value)

/** A nonconformity is a failure to meet a requirement. The other two are not. */
export const isNonconformity = (type: unknown): boolean =>
  type === 'Minor NC' || type === 'Major NC'

/**
 * Does this finding oblige the auditee to do something?
 *
 * ── Every finding does, and I think that is wrong ────────────────────────────
 *
 * True for all four types, because the reference's Auditee Workplace refuses to
 * submit until EVERY finding carries a completed response ("Please provide a
 * response for ALL findings before submitting"), regardless of type — and it
 * computes an `auditeeDueDate` for every one, an OFI included.
 *
 * An earlier build returned true only for a nonconformity, on the reasoning that
 * forcing a corrective action for an observation teaches people that mentioning
 * anything creates paperwork, so the next auditor stops mentioning things. That
 * reasoning still looks right to me, and it is given up here because replicating
 * the reference's workflow was the decision. The consequence is real and worth
 * naming: `auditClosureBlockers` now demands a cause analysis and an action for an
 * OFI as well as for a major nonconformity.
 *
 * `isNonconformity` is unchanged and stays the narrow test — grading grounds still
 * belong to Minor/Major NC alone.
 */
export const requiresCorrectiveAction = (type: unknown): boolean => isFindingType(type)

// ── Severity ───────────────────────────────────────────────────────────────

/**
 * Severity, in the same words incidents use.
 *
 * Deliberately identical to the incident schema's `severity` options rather than
 * an audit-specific scale. Analytics compares harm across modules, and two
 * four-point scales with different labels are two scales that have to be mapped
 * — the reference had four status vocabularies in play for one concept and paid
 * for every mapping (see action.ts).
 *
 * Severity is NOT the same axis as `findingType`, and conflating them is a common
 * mistake: the type says how far short of the requirement the organisation fell,
 * the severity says how much harm the gap could cause. An isolated lapse (minor
 * NC) in fall protection is critical; a systemic failure (major NC) in document
 * numbering is low.
 */
export const FINDING_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]

export const FINDING_SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> =
  Object.fromEntries(FINDING_SEVERITIES.map((s, i) => [s, i])) as Record<FindingSeverity, number>

// ── Nonconformity grading ────────────────────────────────────────────────────

/**
 * The grounds on which a nonconformity is judged major.
 *
 * Held as data on the finding rather than left to the auditor's adjective,
 * because the grade has consequences a certification body will ask about — a
 * major NC can suspend a certificate and shortens the response window from
 * fifteen days to seven. "The auditor felt it was major" is not an answer to
 * "why was this major"; "the requirement had no implemented process at all" is.
 *
 * Each flag is one of the four grounds recognised in accredited-audit practice.
 * They are independent: any one is sufficient.
 */
export interface NonconformityGrounds {
  /** No process exists for the requirement at all, as opposed to one that lapsed. */
  readonly systemAbsent: boolean
  /** The same nonconformity was raised before and its corrective action closed. */
  readonly repeatOfClosedFinding: boolean
  /** The gap could cause death or serious injury before it is corrected. */
  readonly immediateRiskOfSeriousHarm: boolean
  /** The gap is itself a breach of a legal requirement. */
  readonly legalBreach: boolean
}

export interface NonconformityGrade {
  /** One of FINDING_TYPES' two nonconformity literals. */
  readonly type: 'Minor NC' | 'Major NC'
  /**
   * Why, in the words shown to the auditor. Empty for a minor NC — there is
   * nothing to justify.
   */
  readonly reasons: readonly string[]
}

const GROUND_REASONS: Readonly<Record<keyof NonconformityGrounds, string>> = {
  systemAbsent:
    'the requirement has no implemented process at all, which is a system failure rather than a lapse',
  repeatOfClosedFinding:
    'the same nonconformity was raised before and its corrective action was closed, so the correction did not work',
  immediateRiskOfSeriousHarm:
    'the gap could cause death or serious injury before it is corrected',
  legalBreach: 'the gap is itself a breach of a legal requirement',
}

/**
 * Grade a nonconformity from its recorded grounds.
 *
 * ── The rule ─────────────────────────────────────────────────────────────────
 *
 *   any ground true  → major_nc, with every applicable ground as a reason
 *   no ground true   → minor_nc, an isolated lapse in a process that otherwise works
 *
 * Every applicable reason is returned rather than the first, because an auditee
 * disputing a major NC disputes the grounds, and being shown one of three is how
 * an argument gets reopened after the first is conceded.
 *
 * PURE, and pointedly so: this decides the same way for the same inputs whoever
 * asks and whenever. A grade that depended on who was looking is the thing an
 * accreditation body is checking for.
 */
export function gradeNonconformity(grounds: NonconformityGrounds): NonconformityGrade {
  const reasons = (Object.keys(GROUND_REASONS) as Array<keyof NonconformityGrounds>)
    .filter((key) => grounds[key])
    .map((key) => GROUND_REASONS[key])

  return reasons.length > 0 ? { type: 'Major NC', reasons } : { type: 'Minor NC', reasons: [] }
}

/** The grounds as recorded on a finding, with anything unset read as false. */
export function groundsOf(values: Readonly<Record<string, unknown>>): NonconformityGrounds {
  return {
    systemAbsent: values['systemAbsent'] === true,
    repeatOfClosedFinding: values['repeatOfClosedFinding'] === true,
    immediateRiskOfSeriousHarm: values['immediateRiskOfSeriousHarm'] === true,
    legalBreach: values['legalBreach'] === true,
  }
}

// ── Response deadlines ───────────────────────────────────────────────────────

/**
 * Days an auditee has to answer a finding, by type.
 *
 * Exactly the reference's `handleSave` arithmetic: `days = 30`, then 15 for a
 * Minor NC and 7 for a Major NC, added to today and stored as `auditeeDueDate`.
 * So an Observation and an OFI both get 30 — every finding carries a deadline,
 * which is the other half of `requiresCorrectiveAction` returning true for all
 * four. The figures are conventional rather than statutory, and they are named
 * constants for that reason: an org whose certification body sets different
 * windows changes them here, once.
 *
 * The type still admits `null` ("nothing to answer, so no deadline rather than a
 * very long one") even though no entry uses it. `responseStatus` reaches that
 * branch for an UNRECOGNISED type, which is the case that must not be reported as
 * comfortably inside a window it does not have.
 */
export const RESPONSE_DAYS_BY_TYPE: Readonly<Record<FindingType, number | null>> = {
  Observation: 30,
  OFI: 30,
  'Minor NC': 15,
  'Major NC': 7,
}

export type ResponseState = 'not_required' | 'answered' | 'unknown' | 'within' | 'due_today' | 'overdue'

export interface ResponseStatus {
  readonly state: ResponseState
  readonly allowedDays: number | null
  /** Days left to answer; negative when late. Null when there is no deadline. */
  readonly daysRemaining: number | null
}

/**
 * How the auditee is doing against the response deadline.
 *
 * ── Why there is no stored due date ──────────────────────────────────────────
 *
 * The reference computed `auditeeDueDate` at save time by adding days to `new
 * Date()` and storing the result. Two consequences it lived with: the deadline
 * was fixed against the SERVER's clock rather than the site's, and re-grading a
 * finding from minor to major left the old fifteen-day deadline in place — the
 * urgency changed and the date did not.
 *
 * Here the allowance is data and the state is arithmetic, so re-grading moves the
 * deadline automatically and nothing can go stale. Same reasoning as `dueState`
 * in equipment.ts and `isOverdue` in action.ts.
 *
 * `today` is a parameter because "today" at a national chain depends on the
 * SITE's timezone (see Site.timeZone), and a domain function has no business
 * guessing which one. An unreadable date yields 'unknown' rather than 'within':
 * daysBetween returns null for input it cannot parse, and reporting a finding as
 * comfortably inside its window on the strength of an unparseable date is the one
 * direction this must not fail in.
 */
export function responseStatus(
  finding: Pick<FindingSummary, 'findingType' | 'raisedAt' | 'respondedAt'>,
  today: CalendarDate,
): ResponseStatus {
  const allowedDays = isFindingType(finding.findingType)
    ? RESPONSE_DAYS_BY_TYPE[finding.findingType]
    : null

  if (allowedDays === null) {
    return { state: 'not_required', allowedDays: null, daysRemaining: null }
  }
  if (finding.respondedAt !== null) {
    return { state: 'answered', allowedDays, daysRemaining: null }
  }

  const elapsed = daysBetween(calendarDateOf(finding.raisedAt), today)
  if (elapsed === null) return { state: 'unknown', allowedDays, daysRemaining: null }

  const daysRemaining = allowedDays - elapsed
  // Due TODAY is not yet late: the day something is due there is still a working
  // day in which to do it. The day after is 'overdue', with no gap between them.
  const state: ResponseState =
    daysRemaining < 0 ? 'overdue' : daysRemaining === 0 ? 'due_today' : 'within'

  return { state, allowedDays, daysRemaining }
}

// ── Where a finding has got to ───────────────────────────────────────────────

/**
 * The states a finding requiring corrective action passes through.
 *
 * ── Derived, never stored, and NOT a workflow ────────────────────────────────
 *
 * These are read off `respondedAt` and `verifiedAt`, which are facts with times
 * attached. A stored `status` beside them would be a fourth copy of the same
 * information and the one that goes wrong: the reference kept `capaStatus` on the
 * finding, a `status` on the audit record and derived a third label in its CAPA
 * register from the second, and its Findings register showed "Provided" from a
 * fourth field again.
 *
 * FINDING_SCHEMA declares this as its `granularity.workflow` so the schema editor
 * and Analytics know what states exist — same as injuries and equipment, neither
 * of which drives the shared stage control either. Findings are advanced by
 * recording a response or a verification, not by a stage move; the AUDIT is what
 * moves through workflow.ts.
 */
export const FINDING_STATES = ['open', 'responded', 'verified'] as const
export type FindingState = (typeof FINDING_STATES)[number]

export const FINDING_STATE_LABELS: Readonly<Record<FindingState, string>> = {
  open: 'Awaiting response',
  responded: 'Response given, not verified',
  verified: 'Verified',
}

/**
 * Where a finding has got to, or null when it needs no corrective action.
 *
 * Under the reference's vocabulary every recognised type needs one, so the null
 * branch is now reached only by a finding whose type is unreadable — a record
 * written against a schema this build does not know. Null rather than a fourth
 * state, because a row that cannot be classified must not be counted as `open`:
 * that is how a dashboard reports outstanding work that nobody can act on.
 */
export function findingState(
  finding: Pick<FindingSummary, 'findingType' | 'respondedAt' | 'verifiedAt'>,
): FindingState | null {
  if (!requiresCorrectiveAction(finding.findingType)) return null
  if (finding.verifiedAt !== null) return 'verified'
  if (finding.respondedAt !== null) return 'responded'
  return 'open'
}

// ── The stored records ───────────────────────────────────────────────────────

/**
 * An audit.
 *
 * `Staged`, because it moves through AUDIT_STATUSES under workflow.ts. `region`
 * and `entity` are denormalised from the site register for the same reason as
 * every other record: it lets `can()` and the Firestore rules decide authority
 * from the document alone, with no lookup on every read. See RecordTarget.
 *
 * Every field here is PLAIN. Nothing on an audit is an allegation about a person
 * — the standard, the scope, the dates and the auditor are the published audit
 * programme, and a site's own staff are supposed to know when they are being
 * audited and by whom. The sensitive material is in the findings, and that is
 * where the sealing is.
 */
export interface Audit extends Staged {
  readonly id: string
  /** `IA-BLR001-2026-004`. Allocated atomically — see counterKey in incident.ts. */
  readonly refNo: string
  readonly orgId: string
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly schemaVersion: number

  readonly auditType: string
  /**
   * Free text, not a closed list — the reference renders it as an `<input>`
   * seeded with DEFAULT_AUDIT_STANDARD. AUDIT_STANDARDS is the suggestion set.
   */
  readonly standard: string
  /** `criteria` in the reference: "Standard / Criteria Applied", e.g. a clause. */
  readonly criteria: string
  /** Top-level clauses this audit covers, as `clauseOptionFor` values. */
  readonly clausesInScope: readonly string[]
  readonly scopeStatement: string

  /** The reference's `centerCode` — "Center / Point" beneath the site. */
  readonly centerCode: string
  /**
   * The reference's three matrix columns, flattened onto the audit.
   *
   * It captured `dept`, `area` and `aspect` per ROW of an execution matrix, so one
   * plan could send four auditors to four areas. We have no repeating-table field
   * type, so they are three fields on one audit and one audit covers one area. See
   * the header of schemas/internal-audit.ts.
   */
  readonly dept: string
  readonly area: string
  readonly aspect: string

  readonly plannedStartDate: CalendarDate | null
  readonly plannedEndDate: CalendarDate | null
  /** When fieldwork actually happened. Null while the audit is only planned. */
  readonly auditDate: CalendarDate | null

  readonly leadAuditor: string
  /** The reference's `team[]`, held as names. See the schema for why not a list. */
  readonly team: string
  /** The process owner answering for the area. Must not be the lead auditor. */
  readonly auditee: string

  readonly createdAt: Instant
  readonly createdBy: string
  readonly updatedAt: Instant
  readonly updatedBy: string
  readonly deletedAt: Instant | null
}

/**
 * One finding beneath an audit.
 *
 * ── Which fields are ciphertext by the time anything server-side sees them ───
 *
 * `description`, `evidence` and `rootCause` are `encrypted:general` in
 * FINDING_SCHEMA and are sealed in the browser before they are sent. Their type
 * here is `string` because that is what they are on the wire and in the store: an
 * envelope. Nothing on the server can read them, and no function in this file
 * looks inside them — closure checks test PRESENCE only, which is all that
 * survives sealing. See FindingSummary.
 *
 * `clauseRef`, `findingType` and `severity` stay plain, because a chart cannot
 * group by ciphertext and the whole reason to seal the narrative is that the
 * counts still work.
 */
export interface AuditFinding {
  readonly id: string
  /** `IA-BLR001-2026-004/F03`. Quoted in the audit report and in correspondence. */
  readonly refNo: string
  readonly orgId: string
  readonly auditId: string
  /** Copied from the audit so a rule and can() can judge a finding alone. */
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly schemaVersion: number

  readonly clauseRef: string
  readonly requirement: string
  readonly findingType: string
  readonly severity: string

  /** Sealed. What was found. */
  readonly description: string
  /** Sealed. The objective evidence — what was seen, read or measured. */
  readonly evidence: string
  /** Sealed. The auditee's cause analysis. Empty until they answer. */
  readonly rootCause: string
  /**
   * Sealed. "2. Immediate Correction" — what was done on the spot. Empty until
   * the auditee answers.
   */
  readonly correction: string
  /**
   * Sealed. "3. Corrective / Preventive Action (CAPA)" — the long-term fix.
   * Empty until the auditee answers.
   */
  readonly capa: string
  /**
   * "4. CAPA Owner". PLAIN, because a register filters and groups by it — the
   * same rule that keeps the Action Tracker's owner plain. A name, matching the
   * reference, not a uid.
   */
  readonly owner: string
  /**
   * "5. Target Closure Date". PLAIN, because the CAPA register sorts by it and
   * derives "Overdue" from it, and ciphertext cannot be compared to a date.
   */
  readonly targetDate: CalendarDate | null

  readonly systemAbsent: boolean
  readonly repeatOfClosedFinding: boolean
  readonly immediateRiskOfSeriousHarm: boolean
  readonly legalBreach: boolean
  /** Reference of the earlier finding, when this repeats one. */
  readonly repeatOfFindingRef: string

  /**
   * Reference of the corrective action in the Action Tracker.
   *
   * A string, and only a string. No owner, no due date, no status — those belong
   * to the action and the tracker owns them. See the file header.
   */
  readonly actionRef: string | null

  readonly raisedAt: Instant
  readonly raisedBy: string
  readonly respondedAt: Instant | null
  readonly respondedBy: string | null
  readonly verifiedAt: Instant | null
  readonly verifiedBy: string | null

  readonly createdAt: Instant
  readonly createdBy: string
  readonly updatedAt: Instant
  readonly updatedBy: string
  readonly deletedAt: Instant | null
}

/** Fields a caller supplies for an audit; the rest are stamped by the server. */
export type AuditInput = Omit<
  Audit,
  | 'id'
  | 'refNo'
  | 'orgId'
  | 'createdAt'
  | 'createdBy'
  | 'updatedAt'
  | 'updatedBy'
  | 'deletedAt'
  | 'status'
  | 'stageEnteredAt'
  | 'stageHistory'
>

/** Fields a caller supplies for a finding. */
export type FindingInput = Omit<
  AuditFinding,
  | 'id'
  | 'refNo'
  | 'orgId'
  | 'createdAt'
  | 'createdBy'
  | 'updatedAt'
  | 'updatedBy'
  | 'deletedAt'
  | 'raisedAt'
  | 'raisedBy'
  | 'respondedAt'
  | 'respondedBy'
  | 'verifiedAt'
  | 'verifiedBy'
>

/**
 * The part of a finding that survives encryption, which is all any server-side
 * or aggregate logic may depend on.
 *
 * Written as its own type rather than a `Pick` so it is obvious at the call site
 * that `hasEvidence` is a boolean derived from presence and not the evidence
 * itself. Every function below that summarises, sorts or blocks takes this.
 */
export interface FindingSummary {
  readonly id: string
  readonly refNo: string
  readonly clauseRef: string
  readonly findingType: string
  readonly severity: string
  /** Whether a sealed evidence envelope is present. Its contents are unreadable. */
  readonly hasEvidence: boolean
  /** Whether a sealed cause analysis is present. */
  readonly hasRootCause: boolean
  /** Whether a sealed "immediate correction" is present. */
  readonly hasCorrection: boolean
  /** Whether a sealed corrective/preventive action is present. */
  readonly hasCapa: boolean
  readonly owner: string
  readonly targetDate: CalendarDate | null
  readonly actionRef: string | null
  readonly raisedAt: Instant
  readonly respondedAt: Instant | null
  readonly respondedBy: string | null
  readonly verifiedAt: Instant | null
  readonly verifiedBy: string | null
}

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''

/**
 * Reduce a stored finding to what is readable without keys.
 *
 * Takes a loose record because the caller is holding a Firestore document whose
 * sealed fields the type system has not actually checked — the same reason
 * base.ts's date helpers take `unknown`.
 */
export function findingSummary(values: Readonly<Record<string, unknown>>): FindingSummary {
  const str = (key: string): string => (typeof values[key] === 'string' ? (values[key] as string) : '')
  // Absent, null and empty-string all mean "not set". Firestore documents written
  // by different code paths use all three, and treating '' as a real value here
  // would report a finding as answered by nobody at no time.
  const orNull = (key: string): string | null => (filled(values[key]) ? (values[key] as string) : null)

  return {
    id: str('id'),
    refNo: str('refNo'),
    clauseRef: str('clauseRef'),
    findingType: str('findingType'),
    severity: str('severity'),
    hasEvidence: filled(values['evidence']),
    hasRootCause: filled(values['rootCause']),
    hasCorrection: filled(values['correction']),
    hasCapa: filled(values['capa']),
    owner: str('owner'),
    targetDate: orNull('targetDate'),
    actionRef: orNull('actionRef'),
    raisedAt: str('raisedAt'),
    respondedAt: orNull('respondedAt'),
    respondedBy: orNull('respondedBy'),
    verifiedAt: orNull('verifiedAt'),
    verifiedBy: orNull('verifiedBy'),
  }
}

/** An audit's scope target, in the one shape every authority check takes. */
export const auditTarget = (
  record: Pick<Audit, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: record.siteId,
  region: record.region,
  entity: record.entity,
})

/** A finding's target. Identical shape; separate name so call sites read right. */
export const findingTarget = (
  record: Pick<AuditFinding, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: record.siteId,
  region: record.region,
  entity: record.entity,
})

// ── Reference numbers ────────────────────────────────────────────────────────

/**
 * A finding's reference, derived from its audit's.
 *
 * `IA-BLR001-2026-004/F03`. Deriving it rather than allocating an independent
 * sequence is what makes the reference self-describing: quoted in a corrective
 * action or an email, it says which audit raised it without a lookup. The
 * reference implementation generated finding ids as `AF-` plus
 * `Date.now() % 90000`, which collides for two findings raised in the same
 * millisecond window and carries no link to the audit at all.
 */
export function formatFindingRef(auditRefNo: string, sequence: number): string {
  return `${auditRefNo}/F${String(sequence).padStart(2, '0')}`
}

/**
 * Counter document key for a finding sequence, one per audit.
 *
 * Per-audit rather than per-site: findings number from 1 within their audit, so
 * an audit report reads F01, F02, F03. The caller must increment this inside a
 * transaction — two auditors on the same audit at the same moment is ordinary,
 * and read-the-max-and-add-one produces two F03s. Same reasoning as counterKey in
 * incident.ts, which the audit's own reference number uses.
 */
export const findingCounterKey = (auditId: string): string => `${FINDING_MODULE_ID}__${auditId}`

// ── Cross-field validation ───────────────────────────────────────────────────

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/** Case- and space-insensitive, so "R. Kumar" and "r. kumar " are one person. */
const samePerson = (a: unknown, b: unknown): boolean =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.trim().toLowerCase() !== '' &&
  a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Coherence checks that sit ON TOP of validateAgainstSchema.
 *
 * Deliberately does not repeat what the schema already states — requiredness,
 * select options, types, conditional visibility. Run both: the schema validator
 * for each field against its own definition, this for the relationships between
 * them. Repeating a rule here would produce two messages for one mistake.
 *
 * Takes a loose record rather than `Partial<AuditInput>`. These values arrive from
 * a form submission, a JSON body or a Firestore document, none of which the type
 * system has actually checked — a validator that can only be handed a
 * well-typed object cannot reject the inputs worth rejecting. Same contract as
 * base.ts's date helpers, which take `unknown` for the same reason.
 */
export function validateAudit(
  input: Readonly<Record<string, unknown>>,
  today: CalendarDate,
): FieldError[] {
  const errors: FieldError[] = []

  // region and entity are copied from the site register rather than typed, so a
  // blank one means the link to the site was never made — and an audit with no
  // placement is an audit no scoped role can reach.
  for (const [field, label] of [
    ['siteId', 'Site'],
    ['region', 'Region'],
    ['entity', 'Entity'],
  ] as const) {
    if (blank(input[field])) {
      errors.push({
        field,
        message:
          `${label} is required. It is taken from the site register — an audit without it ` +
          `would be invisible to everyone scoped to that ${field === 'siteId' ? 'site' : field}.`,
      })
    }
  }

  if (input['status'] !== undefined && !isAuditStatus(input['status'])) {
    errors.push({
      field: 'status',
      message: `Stage must be one of: ${AUDIT_STATUSES.join(', ')}`,
    })
  }

  // ── Auditor independence: ISO 45001:2018 §9.2.2 ────────────────────────────
  //
  // "ensure objectivity and the impartiality of the audit process". An auditor
  // signing off the area they run is the failure that voids an internal audit
  // programme entirely — a certification body finding it does not argue about the
  // findings, it discounts the whole audit. Refused at capture, because
  // discovering it afterwards means re-running the audit.
  if (samePerson(input['leadAuditor'], input['auditee'])) {
    errors.push({
      field: 'auditee',
      message:
        'The lead auditor and the auditee cannot be the same person. ISO 45001 §9.2.2 requires ' +
        'the audit process to be impartial, and an auditor cannot audit their own work — a ' +
        'certification body will discount the whole audit, not just this finding.',
    })
  }

  // ── Dates ─────────────────────────────────────────────────────────────────
  const start = input['plannedStartDate']
  const end = input['plannedEndDate']
  if (!blank(start) && !blank(end)) {
    const span = daysBetween(start, end)
    if (span === null) {
      errors.push({
        field: 'plannedEndDate',
        message: 'Planned start and end must both be real dates, as YYYY-MM-DD.',
      })
    } else if (span < 0) {
      errors.push({
        field: 'plannedEndDate',
        message: `The audit is planned to end (${String(end)}) before it starts (${String(start)}).`,
      })
    }
  }

  // A future date on work that has supposedly been done is a typo — usually a
  // year — and it silently distorts every time-based metric it lands in. Same
  // rule as an incident's occurredAt.
  if (!blank(input['auditDate'])) {
    const ahead = daysBetween(today, input['auditDate'])
    if (ahead === null) {
      errors.push({
        field: 'auditDate',
        message: 'Date audited must be a real date, as YYYY-MM-DD.',
      })
    } else if (ahead > 0) {
      errors.push({
        field: 'auditDate',
        message:
          'The audit cannot have been performed in the future. Leave this blank until the ' +
          'fieldwork is done — a planned date belongs in "planned start".',
      })
    }
  }

  // ── Scope ─────────────────────────────────────────────────────────────────
  //
  // An audit covering no clause has no criteria, so nothing it reports can be a
  // conformity or a nonconformity against anything. The schema marks the field
  // required; this catches the shape a non-form client can still send — an empty
  // array, which a `required` check on a multiselect treats as empty but an API
  // caller may send as `[]` deliberately.
  if (Array.isArray(input['clausesInScope']) && input['clausesInScope'].length === 0) {
    errors.push({
      field: 'clausesInScope',
      message:
        'Choose at least one clause. An audit with no clause in scope has no criteria to ' +
        'audit against, so nothing it finds can be recorded as conforming or not.',
    })
  }

  return errors
}

/**
 * A finding's coherence, including against the audit that raised it.
 *
 * The audit is passed in because two of these rules are relationships between a
 * finding and its parent, and a finding validated alone cannot see them. Same
 * reason `validateEquipment` takes the whole assembled record rather than a patch.
 */
export function validateFinding(
  input: Readonly<Record<string, unknown>>,
  audit: Pick<Audit, 'clausesInScope'>,
): FieldError[] {
  const errors: FieldError[] = []

  const type = input['findingType']
  if (!blank(type) && !isFindingType(type)) {
    errors.push({
      field: 'findingType',
      message: `Finding type must be one of: ${FINDING_TYPES.join(', ')}`,
    })
    // Everything below branches on the type, so a nonsense type would produce a
    // cascade of confusing follow-on messages about grading and evidence.
    return errors
  }

  // ── The clause must be one the audit actually covered ──────────────────────
  //
  // A finding against a clause outside the declared scope is either a scope that
  // was written down wrongly or an auditor who wandered. Both are worth fixing
  // before the report goes out: the audit report states its own scope, and a
  // finding outside it is the first thing a reviewer notices.
  if (!blank(input['clauseRef']) && !clauseIsInScope(input['clauseRef'], audit.clausesInScope)) {
    errors.push({
      field: 'clauseRef',
      message:
        `Clause "${String(input['clauseRef'])}" is not within this audit's declared scope ` +
        `(${audit.clausesInScope.join('; ') || 'nothing selected'}). Either widen the audit's ` +
        `scope or raise this finding against the audit that covered the clause.`,
    })
  }

  const grounds = groundsOf(input)
  const anyGround =
    grounds.systemAbsent ||
    grounds.repeatOfClosedFinding ||
    grounds.immediateRiskOfSeriousHarm ||
    grounds.legalBreach

  if (isNonconformity(type)) {
    const graded = gradeNonconformity(grounds)

    // ── Grading, checked in BOTH directions ─────────────────────────────────
    //
    // Only checking one is the mistake. Refusing a minor NC that ticked a major
    // ground stops the commonest under-grading — an auditor who does not want the
    // argument that a major NC starts. Refusing a major NC with no ground stops
    // the mirror failure, which is worse in a different way: a major NC nobody can
    // justify is one the auditee gets overturned, and every future major NC is
    // then negotiable.
    if (type === 'Minor NC' && graded.type === 'Major NC') {
      errors.push({
        field: 'findingType',
        message:
          `This is graded minor, but ${graded.reasons.join('; and ')}. Any one of those makes it ` +
          `a MAJOR nonconformity — change the grade, or untick the ground if it does not apply.`,
      })
    }
    if (type === 'Major NC' && !anyGround) {
      errors.push({
        field: 'findingType',
        message:
          'A major nonconformity has to record why it is major: no process at all, a repeat of a ' +
          'closed finding, an immediate risk of serious harm, or a legal breach. Without one of ' +
          'those the grade cannot be defended, and an auditee who overturns it makes every later ' +
          'major finding negotiable.',
      })
    }

    if (grounds.repeatOfClosedFinding && blank(input['repeatOfFindingRef'])) {
      errors.push({
        field: 'repeatOfFindingRef',
        message:
          'Give the reference of the earlier finding this repeats. "It happened before" is the ' +
          'ground that makes this major, and it cannot be verified without saying which one.',
      })
    }
  } else {
    // ── Grounds on something that is not a nonconformity ───────────────────
    //
    // The schema HIDES these fields for a conforming finding and
    // validateAgainstSchema drops hidden values silently — right for a form where
    // someone changed their answer. A record assembled by an API client never
    // went through that form, and a `conformity` carrying
    // `immediateRiskOfSeriousHarm: true` is a record whose type and content
    // disagree. Which one a trend chart believes is then a coin toss. Same
    // reasoning as KIND_ONLY_FIELDS in equipment.ts.
    if (anyGround) {
      // `type` is either a valid non-nonconformity type or blank at this point —
      // an unrecognised one returned above. Blank is described rather than
      // labelled, because "A  cannot carry…" reads as a bug in the message.
      const described = isFindingType(type)
        ? `A ${FINDING_TYPE_LABELS[type].toLowerCase()}`
        : 'A finding with no type chosen'
      errors.push({
        field: 'findingType',
        message:
          `${described} cannot carry major-nonconformity grounds. If the requirement really is ` +
          `unmet, record it as a nonconformity; if it is not, untick the grounds.`,
      })
    }

    // ── There is deliberately no "only a nonconformity takes an action" rule ──
    //
    // An earlier build refused `actionRef` on anything that was not a
    // nonconformity. The reference opens its corrective-action modal for EVERY
    // finding and will not let the auditee submit until all of them are answered,
    // so an Observation carrying a CAPA is ordinary here rather than incoherent.
  }

  // `targetDate` is not checked here: the schema declares it as a `date`, and
  // validateAgainstSchema already rejects anything that is not one. A second
  // message for the same mistake is the duplication this validator avoids.

  return errors
}

// ── Closure ──────────────────────────────────────────────────────────────────

/**
 * A reason an audit may not be closed.
 *
 * Structurally the same `{ code, message }` the incident closure guard uses, so
 * the shared stage machine's `TerminalGuard` accepts it — but declared here
 * rather than imported from incident.ts, because one module importing another's
 * types is the coupling that makes a module impossible to remove.
 */
export interface AuditClosureBlocker {
  readonly code: string
  readonly message: string
}

export interface AuditClosureContext {
  readonly audit: Pick<Audit, 'clausesInScope' | 'auditDate'>
  /** Every finding beneath the audit, reduced to what is readable. */
  readonly findings: readonly FindingSummary[]
}

/**
 * What stops this audit being closed?
 *
 * Closure is the organisation's statement that the audit is complete and its
 * findings are resolved, and a certification body reads it exactly that way.
 * These are the conditions under which that statement would not be true.
 *
 * Returned as a list rather than a boolean so whoever is trying to close it sees
 * everything outstanding at once, instead of fixing one thing and being told
 * about the next. Same contract as closureBlockers in incident.ts.
 *
 * ── Everything checked here survives encryption ─────────────────────────────
 *
 * `description`, `evidence` and `rootCause` are sealed in the browser, so this
 * cannot read a word of them — it tests PRESENCE, via FindingSummary's
 * `hasEvidence` / `hasRootCause`. That is a real limit and worth stating plainly:
 * a finding whose evidence field contains a sealed empty string passes this
 * check. The full check runs in the browser before sealing, which is the only
 * place it can. See schema-partial.ts for the same split applied to injuries.
 */
export function auditClosureBlockers(context: AuditClosureContext): AuditClosureBlocker[] {
  const { audit, findings } = context
  const blockers: AuditClosureBlocker[] = []

  if (audit.auditDate === null || audit.auditDate === '') {
    blockers.push({
      code: 'no_audit_date',
      message:
        'No date has been recorded for when the audit was actually performed. An audit report ' +
        'without one cannot be placed in a programme or shown to have happened at all.',
    })
  }

  if (findings.length === 0) {
    blockers.push({
      code: 'no_findings',
      message:
        'Nothing was recorded against any clause. A clean audit is not an empty one — record an ' +
        'Observation for each clause you checked, or an empty record is indistinguishable from ' +
        'an audit that never took place.',
    })
  }

  // ── Every clause in scope must have been reported on ───────────────────────
  //
  // Silence about a clause is not evidence that it conformed. The reference cannot
  // tell the two apart — its finding types record only problems, so a clause with
  // nothing against it might have been audited and found fine, or skipped, and the
  // report reads identically either way. This blocker is what closes that gap
  // without adding a type the reference does not have: an `Observation` against
  // the clause is the lightest way to evidence that it was looked at.
  const unassessed = audit.clausesInScope.filter(
    (clause) => !findings.some((f) => clauseIsInScope(f.clauseRef, [clause])),
  )
  if (unassessed.length > 0) {
    blockers.push({
      code: 'unassessed_clause',
      message:
        `${unassessed.length === 1 ? 'One clause was' : `${unassessed.length} clauses were`} in ` +
        `scope with nothing recorded against ${unassessed.length === 1 ? 'it' : 'them'}: ` +
        `${unassessed.join('; ')}. Record a finding — an Observation is a finding — or take the ` +
        `clause out of scope. Saying nothing does not evidence that it conformed.`,
    })
  }

  const withoutEvidence = findings.filter((f) => !f.hasEvidence)
  if (withoutEvidence.length > 0) {
    blockers.push({
      code: 'finding_without_evidence',
      message:
        `${withoutEvidence.map((f) => f.refNo || f.id).join(', ')} ` +
        `${withoutEvidence.length === 1 ? 'has' : 'have'} no objective evidence recorded. A ` +
        `finding without it is an opinion, and it is the first thing an auditee disputes and a ` +
        `certification body asks for.`,
    })
  }

  // ── Two populations, deliberately different ───────────────────────────────
  //
  // `answerable` is every finding, because the reference will not let an auditee
  // submit until all of them carry a completed response — an OFI included. See
  // requiresCorrectiveAction, which records why that is replicated and why I think
  // it is wrong.
  //
  // `nonconformities` stays the narrow set. A tracked Action Tracker entry and a
  // verification are demanded only of a real nonconformity: raising a tracker
  // action for every observation would fill the tracker with rows nobody can close,
  // which is the pressure that stops auditors mentioning things at all.
  const answerable = findings.filter((f) => requiresCorrectiveAction(f.findingType))
  const nonconformities = findings.filter((f) => isNonconformity(f.findingType))

  const withoutRootCause = answerable.filter((f) => !f.hasRootCause)
  if (withoutRootCause.length > 0) {
    blockers.push({
      code: 'finding_without_root_cause',
      message:
        `${withoutRootCause.map((f) => f.refNo || f.id).join(', ')} ` +
        `${withoutRootCause.length === 1 ? 'has' : 'have'} no cause analysis. ISO 45001 §10.2 ` +
        `requires the cause to be determined before the correction, because a finding closed ` +
        `without one documents that it happened but not why — which is the part that prevents ` +
        `the next one.`,
    })
  }

  // The reference's CAPA modal will not save without both: "2. Immediate
  // Correction" (what was done on the spot) and "3. Corrective / Preventive Action"
  // (what stops it recurring). They are separate questions and answering only the
  // first is how the same finding comes back.
  const withoutCapa = answerable.filter((f) => !f.hasCorrection || !f.hasCapa)
  if (withoutCapa.length > 0) {
    blockers.push({
      code: 'finding_without_capa',
      message:
        `${withoutCapa.map((f) => f.refNo || f.id).join(', ')} ` +
        `${withoutCapa.length === 1 ? 'is' : 'are'} missing an immediate correction or a ` +
        `corrective/preventive action. Both are needed: the correction settles what was found, ` +
        `the CAPA is what stops it happening again.`,
    })
  }

  const withoutAction = nonconformities.filter((f) => f.actionRef === null)
  if (withoutAction.length > 0) {
    blockers.push({
      code: 'nonconformity_without_action',
      message:
        `${withoutAction.map((f) => f.refNo || f.id).join(', ')} ` +
        `${withoutAction.length === 1 ? 'has' : 'have'} no corrective action on the Action ` +
        `Tracker. Closing an audit whose nonconformities nobody owns records that the work was ` +
        `finished when it was never started.`,
    })
  }

  const unverified = nonconformities.filter((f) => f.verifiedAt === null)
  if (unverified.length > 0) {
    blockers.push({
      code: 'nonconformity_not_verified',
      message:
        `${unverified.map((f) => f.refNo || f.id).join(', ')} ` +
        `${unverified.length === 1 ? 'has' : 'have'} not been verified. §10.2 requires the ` +
        `EFFECTIVENESS of the corrective action to be reviewed, not just that something was done ` +
        `— an unverified correction is how the same nonconformity comes back as a major one.`,
    })
  }

  return blockers
}

export const canCloseAudit = (context: AuditClosureContext): boolean =>
  auditClosureBlockers(context).length === 0

/**
 * Why this person may not verify this finding, or null if they may.
 *
 * ── The rule, and why it is not a permission ────────────────────────────────
 *
 * Verification is the auditor's statement that the auditee's correction worked.
 * The person who WROTE the response cannot be the person who confirms it — that
 * is self-certification, and it is the loophole that makes a CAPA process
 * theatre.
 *
 * This cannot be expressed with `can()`, because it is not about what role
 * somebody holds: the same Site Admin may legitimately verify a colleague's
 * response and not their own. So it is a domain rule about two fields on one
 * record, checked in addition to `edit:audit_finding`.
 *
 * A message rather than a boolean, because "you cannot verify this" needs to say
 * which of the two reasons applies to be actionable.
 */
export function verificationConflict(
  finding: Pick<FindingSummary, 'respondedBy' | 'verifiedAt' | 'respondedAt'>,
  verifierUid: string,
): string | null {
  if (finding.respondedAt === null) {
    return 'There is no response to verify yet. The auditee has not answered this finding.'
  }
  if (finding.verifiedAt !== null) {
    return 'This finding has already been verified.'
  }
  if (finding.respondedBy !== null && finding.respondedBy === verifierUid) {
    return (
      'You wrote the response to this finding, so you cannot also verify it. Verification is ' +
      'somebody else confirming the correction worked — signing off your own is what makes a ' +
      'corrective-action process unauditable.'
    )
  }
  return null
}

// ── Summaries, for the register and the dashboard ────────────────────────────

/** How many findings of each type. For the audit header and Analytics. */
export function summariseFindings(
  findings: readonly Pick<FindingSummary, 'findingType'>[],
): Readonly<Record<FindingType, number>> {
  const counts = Object.fromEntries(FINDING_TYPES.map((t) => [t, 0])) as Record<FindingType, number>
  for (const finding of findings) {
    if (isFindingType(finding.findingType)) counts[finding.findingType] += 1
  }
  return counts
}

/**
 * The worst finding type present, or null when there are none.
 *
 * `null` for an empty list rather than 'Observation': an audit with no findings
 * has not established that anything conforms, and reporting it as the mildest
 * grade is the reassuring-answer failure this module exists to avoid.
 */
export function worstFindingType(
  findings: readonly Pick<FindingSummary, 'findingType'>[],
): FindingType | null {
  let worst: FindingType | null = null
  for (const finding of findings) {
    if (!isFindingType(finding.findingType)) continue
    if (worst === null || FINDING_TYPE_RANK[finding.findingType] > FINDING_TYPE_RANK[worst]) {
      worst = finding.findingType
    }
  }
  return worst
}

/** Nonconformities still awaiting verification. What the audit is waiting on. */
export function openNonconformities(
  findings: readonly FindingSummary[],
): readonly FindingSummary[] {
  return findings.filter((f) => findingState(f) !== null && findingState(f) !== 'verified')
}

/** Findings whose response deadline has passed unanswered. */
export function overdueResponses(
  findings: readonly FindingSummary[],
  today: CalendarDate,
): readonly FindingSummary[] {
  return findings.filter((f) => responseStatus(f, today).state === 'overdue')
}

/**
 * Worst finding type first, then by reference.
 *
 * The tie-break is not cosmetic: without a total order the list reorders between
 * renders for findings of the same type, which reads as the data changing when it
 * has not. Same reasoning as sortEquipmentByUrgency.
 */
export function sortFindingsByGrade<T extends Pick<FindingSummary, 'findingType' | 'refNo'>>(
  findings: readonly T[],
): T[] {
  const rank = (type: string): number => (isFindingType(type) ? -FINDING_TYPE_RANK[type] : 1)
  return [...findings].sort(
    (a, b) => rank(a.findingType) - rank(b.findingType) || a.refNo.localeCompare(b.refNo),
  )
}

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads
// as intent, and so there is no temptation to reach for a role name — there is
// deliberately no hasRole() in rbac.ts and this module adds no substitute.
//
// Both the audit and its findings use the `audit_finding` resource, which already
// exists in RESOURCES. One resource for both is right: a principal who may read
// an audit and not its findings would see an audit report with the findings
// removed, which is not a smaller version of the truth but a different claim.
//
// Worth stating for this module: a Site Admin CAN create and edit audits and
// findings at their own site (ROLE_PERMISSIONS grants create and edit over every
// non-administrative resource except risk and site), and CANNOT delete one. An
// Employee holds view:audit_finding and nothing else — findings name people and
// allege failures, and read access to them at your own site is what the role
// model grants.

export const canViewAudit = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:audit_finding', target)

export const canCreateAudit = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:audit_finding', target)

/**
 * May this principal edit this audit, given where it sits and where it would end up?
 *
 * Both placements are required, for the same reason as canUpdateEquipment:
 * checking only the incoming placement would let a North Region Admin move
 * another region's audit into their own scope, and checking only the existing one
 * would let them push an audit out of anyone else's oversight.
 */
export const canUpdateAudit = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean =>
  can(principal, 'edit:audit_finding', existing) && can(principal, 'edit:audit_finding', incoming)

/**
 * Raising a finding is an edit to the audit, not a separate capability.
 *
 * The alternative — a `create:audit_finding` check against the finding itself —
 * looks tidier and is wrong: a finding is created as part of performing an audit,
 * and anyone who may perform the audit may record what they found. Requiring a
 * second capability would mean an auditor able to open an audit and unable to
 * write down its result.
 */
export const canRaiseFinding = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:audit_finding', target)

/**
 * Verifying a finding.
 *
 * `edit:audit_finding` at the record's placement, matching the decision recorded
 * in apps/web/src/server/workflow.ts: closure is an edit, because the role
 * specification grants a Site Admin "Create, Edit, Export" over their site's
 * records and says nothing about sign-off being wider. The second-pair-of-eyes
 * requirement that verification really does need is enforced by
 * `verificationConflict`, which is about WHO wrote the response rather than what
 * role they hold — a distinction no permission can make.
 */
export const canVerifyFinding = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:audit_finding', target)

/**
 * Removing an audit from the programme. Soft delete only.
 *
 * `delete:audit_finding` is narrower than edit: a Site Admin holds create and
 * edit but not delete, so withdrawing an audit — and with it every finding
 * raised against their own site — is a decision for the wider-scoped admins.
 * That asymmetry is the point: the person being audited must not be able to make
 * the audit disappear.
 */
export const canDeleteAudit = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:audit_finding', target)
