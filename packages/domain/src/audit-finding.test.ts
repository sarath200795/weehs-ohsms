import { describe, expect, it } from 'vitest'
import {
  AUDIT_STATUSES,
  AUDIT_STATUS_LABELS,
  AUDIT_TYPES,
  AUDIT_TYPE_LABELS,
  FINDING_SEVERITIES,
  FINDING_STATES,
  FINDING_TYPES,
  FINDING_TYPE_LABELS,
  FINDING_TYPE_RANK,
  ISO_45001_CLAUSES,
  ISO_45001_CLAUSE_OPTIONS,
  ISO_45001_TOP_CLAUSE_OPTIONS,
  RESPONSE_DAYS_BY_TYPE,
  auditClosureBlockers,
  auditTarget,
  canCloseAudit,
  canCreateAudit,
  canDeleteAudit,
  canRaiseFinding,
  canUpdateAudit,
  canVerifyFinding,
  canViewAudit,
  clauseIsInScope,
  clauseOptionFor,
  clauseRefOf,
  findingCounterKey,
  findingState,
  findingSummary,
  findingTarget,
  formatFindingRef,
  gradeNonconformity,
  groundsOf,
  isAuditStatus,
  isFindingType,
  isNonconformity,
  openNonconformities,
  overdueResponses,
  requiresCorrectiveAction,
  responseStatus,
  sortFindingsByGrade,
  summariseFindings,
  validateAudit,
  validateFinding,
  verificationConflict,
  worstFindingType,
  type Audit,
  type AuditInput,
  type FindingInput,
  type FindingSummary,
  type NonconformityGrounds,
} from './audit-finding'
import { AUDIT_SCHEMA, FINDING_SCHEMA } from './schemas/internal-audit'
import { allowedTransitions, refuseTransition } from './workflow'
import { validateAgainstSchema, validateSchema, visibleFields } from './schema'
import { validateSealedRecord } from './schema-partial'
import type { Principal, RecordTarget } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// The tests that carry the weight in this file are the grading ones and the
// closure blockers.
//
// A minor nonconformity mis-graded as minor when it should be major shortens
// nothing and delays nothing visibly — it simply means a systemic failure gets
// fifteen days and an isolated lapse's level of attention, and the next audit
// finds it again. An audit closed with an unverified major NC is worse: it is a
// false statement to a certification body, made by the system rather than by a
// person, and it is discovered during a surveillance visit.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

const NO_GROUNDS: NonconformityGrounds = {
  systemAbsent: false,
  repeatOfClosedFinding: false,
  immediateRiskOfSeriousHarm: false,
  legalBreach: false,
}

const CLAUSE_9 = clauseOptionFor({ ref: '9', title: 'Performance evaluation' })
const CLAUSE_912 = clauseOptionFor({ ref: '9.1.2', title: 'Evaluation of compliance' })
const CLAUSE_10 = clauseOptionFor({ ref: '10', title: 'Improvement' })

const audit = (over: Partial<Audit> = {}): Audit =>
  ({
    id: 'aud_1',
    refNo: 'IA-BLR001-2026-004',
    orgId: 'org_1',
    siteId: 'site_a',
    region: 'North',
    entity: 'COCO',
    schemaVersion: 1,
    auditType: 'internal',
    standard: 'ISO 45001:2018',
    clausesInScope: [CLAUSE_9],
    scopeStatement: 'Performance evaluation across the maintenance department.',
    criteria: 'ISO 45001:2018 Clause 9.1.2',
    centerCode: '',
    dept: 'Maintenance',
    area: 'Workshop',
    aspect: 'Compliance evaluation',
    plannedStartDate: shift(-10),
    plannedEndDate: shift(-9),
    auditDate: shift(-9),
    leadAuditor: 'R. Kumar',
    team: '',
    auditee: 'S. Nair',
    status: 'Submitted for Verification',
    stageEnteredAt: `${shift(-3)}T09:00:00.000Z`,
    stageHistory: [],
    createdAt: `${shift(-12)}T09:00:00.000Z`,
    createdBy: 'uid_lead',
    updatedAt: `${shift(-3)}T09:00:00.000Z`,
    updatedBy: 'uid_lead',
    deletedAt: null,
    ...over,
  }) as Audit

const auditInput = (over: Partial<AuditInput> = {}): Record<string, unknown> => {
  const {
    id: _id,
    refNo: _refNo,
    orgId: _orgId,
    createdAt: _createdAt,
    createdBy: _createdBy,
    updatedAt: _updatedAt,
    updatedBy: _updatedBy,
    deletedAt: _deletedAt,
    status: _status,
    stageEnteredAt: _entered,
    stageHistory: _history,
    ...rest
  } = audit()
  return { ...rest, ...over }
}

const summary = (over: Partial<FindingSummary> = {}): FindingSummary => ({
  id: 'f_1',
  refNo: 'IA-BLR001-2026-004/F01',
  clauseRef: CLAUSE_912,
  findingType: 'Minor NC',
  severity: 'medium',
  hasEvidence: true,
  hasRootCause: true,
  hasCorrection: true,
  hasCapa: true,
  owner: 'S. Nair',
  targetDate: null,
  actionRef: 'ACT-0091',
  raisedAt: `${shift(-9)}T11:00:00.000Z`,
  respondedAt: `${shift(-4)}T11:00:00.000Z`,
  respondedBy: 'uid_auditee',
  verifiedAt: `${shift(-1)}T11:00:00.000Z`,
  verifiedBy: 'uid_lead',
  ...over,
})

const finding = (over: Partial<FindingInput> = {}): Record<string, unknown> => ({
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  schemaVersion: 1,
  clauseRef: CLAUSE_912,
  requirement: 'Evaluate compliance with legal requirements at a planned frequency.',
  findingType: 'Minor NC',
  severity: 'medium',
  description: 'enc:v1:opaque',
  evidence: 'enc:v1:opaque',
  rootCause: 'enc:v1:opaque',
  auditId: 'aud_1',
  systemAbsent: false,
  repeatOfClosedFinding: false,
  immediateRiskOfSeriousHarm: false,
  legalBreach: false,
  repeatOfFindingRef: '',
  actionRef: 'ACT-0091',
  ...over,
})

const principal = (assignments: Principal['assignments']): Principal => ({
  uid: 'uid_1',
  orgId: 'org_1',
  assignments,
})

const TARGET: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const ELSEWHERE: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }

// ─────────────────────────────────────────────────────────────────────────────

describe('clause references', () => {
  it('renders a clause as its number followed by its title', () => {
    expect(clauseOptionFor({ ref: '9.2', title: 'Internal audit' })).toBe('9.2 Internal audit')
  })

  it('reads the number back out of a rendered clause', () => {
    expect(clauseRefOf('9.1.2 Evaluation of compliance')).toBe('9.1.2')
    expect(clauseRefOf('10 Improvement')).toBe('10')
  })

  it('returns an empty ref rather than throwing for anything unparseable', () => {
    // A stored value predating this list, or one an org typed itself, must not take
    // a closure check down.
    for (const bad of [null, undefined, 42, '', 'Housekeeping', 'nine']) {
      expect(clauseRefOf(bad)).toBe('')
    }
  })

  it('offers only top-level clauses for declaring audit scope', () => {
    expect(ISO_45001_TOP_CLAUSE_OPTIONS.map(clauseRefOf)).toEqual([
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
    ])
  })

  it('offers subclauses for raising a finding, because "9" says nothing', () => {
    expect(ISO_45001_CLAUSE_OPTIONS.length).toBe(ISO_45001_CLAUSES.length)
    expect(ISO_45001_CLAUSE_OPTIONS).toContain('9.1.2 Evaluation of compliance')
    expect(ISO_45001_CLAUSE_OPTIONS).toContain('10.2 Incident, nonconformity and corrective action')
  })

  it('omits clauses 1 to 3, which state nothing to conform to', () => {
    const refs = ISO_45001_CLAUSES.map((c) => c.ref)
    expect(refs.some((r) => r.startsWith('1.') || r === '1' || r === '2' || r === '3')).toBe(false)
  })

  it('uses no duplicate clause refs', () => {
    const refs = ISO_45001_CLAUSES.map((c) => c.ref)
    expect(new Set(refs).size).toBe(refs.length)
  })
})

describe('clauseIsInScope', () => {
  it('accepts a subclause of a clause in scope', () => {
    expect(clauseIsInScope(CLAUSE_912, [CLAUSE_9])).toBe(true)
  })

  it('accepts the clause itself', () => {
    expect(clauseIsInScope(CLAUSE_9, [CLAUSE_9])).toBe(true)
  })

  it('rejects a clause outside the scope', () => {
    expect(clauseIsInScope(CLAUSE_912, [CLAUSE_10])).toBe(false)
  })

  // The bug a naive startsWith produces, on the two clauses an OH&S audit cites
  // most often.
  it('does not treat clause 10 as a subclause of clause 1', () => {
    expect(clauseIsInScope('10 Improvement', ['1 Scope'])).toBe(false)
  })

  it('does not treat clause 9 as covering clause 9.1 in reverse', () => {
    expect(clauseIsInScope(CLAUSE_9, [CLAUSE_912])).toBe(false)
  })

  it('rejects everything when the scope is empty', () => {
    expect(clauseIsInScope(CLAUSE_9, [])).toBe(false)
  })

  it('ignores unparseable scope entries rather than matching them', () => {
    expect(clauseIsInScope(CLAUSE_912, ['Housekeeping', CLAUSE_9])).toBe(true)
    expect(clauseIsInScope(CLAUSE_912, ['Housekeeping'])).toBe(false)
  })
})

describe('finding types', () => {
  // The stored values are the reference implementation's, byte for byte. Asserted
  // as literals rather than derived from FINDING_TYPES, because deriving them would
  // make this test agree with any vocabulary at all — including the snake_case one
  // it replaced, which rules/53-audits.rules would then silently deny.
  it('stores the reference implementation’s four literals in its order', () => {
    expect([...FINDING_TYPES]).toEqual(['Observation', 'OFI', 'Minor NC', 'Major NC'])
  })

  it('recognises exactly the four declared types', () => {
    for (const type of FINDING_TYPES) expect(isFindingType(type)).toBe(true)
    // The vocabulary this module used to store. It must not be accepted now: a
    // record carrying it would pass the domain and be refused by the rules.
    for (const other of ['minor_nc', 'major_nc', 'conformity', 'observation', 'nc', '', null, 3]) {
      expect(isFindingType(other)).toBe(false)
    }
  })

  it('labels every type', () => {
    for (const type of FINDING_TYPES) expect(FINDING_TYPE_LABELS[type]).toBeTruthy()
    expect(FINDING_TYPE_LABELS.OFI).toBe('Opp. for Improv. (OFI)')
  })

  it('treats only minor and major nonconformity as nonconformities', () => {
    expect(isNonconformity('Minor NC')).toBe(true)
    expect(isNonconformity('Major NC')).toBe(true)
    expect(isNonconformity('Observation')).toBe(false)
    expect(isNonconformity('OFI')).toBe(false)
  })

  // Replicated from the reference, which refuses to submit until EVERY finding
  // carries a completed response — an OFI included. See requiresCorrectiveAction
  // for why I think that is wrong and why it is here anyway.
  it('obliges a corrective action for every recognised type', () => {
    for (const type of FINDING_TYPES) expect(requiresCorrectiveAction(type)).toBe(true)
    expect(requiresCorrectiveAction('minor_nc')).toBe(false)
  })

  // Worst last, so the rank can be derived from the array. The reference lists
  // Observation before OFI, which ranks an OFI as worse — replicated, and wrong.
  it('ranks major worst and observation best', () => {
    expect(FINDING_TYPE_RANK['Major NC']).toBeGreaterThan(FINDING_TYPE_RANK['Minor NC'])
    expect(FINDING_TYPE_RANK['Minor NC']).toBeGreaterThan(FINDING_TYPE_RANK.OFI)
    expect(FINDING_TYPE_RANK.Observation).toBe(0)
  })
})

describe('gradeNonconformity', () => {
  it('grades an isolated lapse as minor, with nothing to justify', () => {
    expect(gradeNonconformity(NO_GROUNDS)).toEqual({ type: 'Minor NC', reasons: [] })
  })

  it.each([
    ['systemAbsent', 'no implemented process'],
    ['repeatOfClosedFinding', 'raised before'],
    ['immediateRiskOfSeriousHarm', 'death or serious injury'],
    ['legalBreach', 'breach of a legal requirement'],
  ] as const)('grades %s as major on its own', (ground, fragment) => {
    const graded = gradeNonconformity({ ...NO_GROUNDS, [ground]: true })
    expect(graded.type).toBe('Major NC')
    expect(graded.reasons).toHaveLength(1)
    expect(graded.reasons[0]).toContain(fragment)
  })

  // An auditee disputing a major NC disputes the grounds; being shown one of three
  // is how an argument gets reopened after the first is conceded.
  it('returns every applicable ground, not the first', () => {
    const graded = gradeNonconformity({
      systemAbsent: true,
      repeatOfClosedFinding: false,
      immediateRiskOfSeriousHarm: true,
      legalBreach: true,
    })
    expect(graded.type).toBe('Major NC')
    expect(graded.reasons).toHaveLength(3)
  })

  it('is pure — the same grounds grade the same way every time', () => {
    const grounds = { ...NO_GROUNDS, legalBreach: true }
    expect(gradeNonconformity(grounds)).toEqual(gradeNonconformity(grounds))
  })
})

describe('groundsOf', () => {
  it('reads only literal true as true, so a missing field is not a ground', () => {
    expect(groundsOf({})).toEqual(NO_GROUNDS)
    // 'true' and 1 are the shapes a hand-built API payload arrives in. Treating
    // them as ticked would escalate a minor NC to major on a transport artefact.
    expect(groundsOf({ legalBreach: 'true' })).toEqual(NO_GROUNDS)
    expect(groundsOf({ legalBreach: 1 })).toEqual(NO_GROUNDS)
    expect(groundsOf({ legalBreach: true })).toEqual({ ...NO_GROUNDS, legalBreach: true })
  })
})

describe('responseStatus', () => {
  it('gives a major nonconformity seven days and a minor fifteen', () => {
    expect(RESPONSE_DAYS_BY_TYPE['Major NC']).toBe(7)
    expect(RESPONSE_DAYS_BY_TYPE['Minor NC']).toBe(15)
    expect(RESPONSE_DAYS_BY_TYPE.Observation).toBe(30)
  })

  // The reference computes `auditeeDueDate` for every finding it saves, an OFI
  // included: its default is 30 days and only Minor/Major NC shorten it.
  it('gives an OFI the same thirty days as an observation', () => {
    expect(RESPONSE_DAYS_BY_TYPE.OFI).toBe(30)

    const status = responseStatus(
      summary({ findingType: 'OFI', raisedAt: `${shift(-1)}T08:00:00.000Z`, respondedAt: null }),
      TODAY,
    )
    expect(status).toEqual({ state: 'within', allowedDays: 30, daysRemaining: 29 })
  })

  // Only a type nothing recognises has no deadline now. A long fake deadline
  // would be worse than none — it puts unclassifiable rows on the overdue list.
  it('gives a type outside the vocabulary no deadline at all', () => {
    const status = responseStatus(
      summary({ findingType: 'minor_nc', respondedAt: null }),
      TODAY,
    )
    expect(status).toEqual({ state: 'not_required', allowedDays: null, daysRemaining: null })
  })

  it('reports an answered finding as answered whatever the clock says', () => {
    const status = responseStatus(
      summary({ findingType: 'Major NC', raisedAt: `${shift(-60)}T00:00:00.000Z` }),
      TODAY,
    )
    expect(status.state).toBe('answered')
    expect(status.allowedDays).toBe(7)
  })

  it('counts days remaining from when the finding was raised', () => {
    const status = responseStatus(
      summary({ findingType: 'Minor NC', raisedAt: `${shift(-5)}T08:00:00.000Z`, respondedAt: null }),
      TODAY,
    )
    expect(status.state).toBe('within')
    expect(status.daysRemaining).toBe(10)
  })

  // The day something is due there is still a working day in which to do it.
  it('treats the due day itself as due_today, not overdue', () => {
    const status = responseStatus(
      summary({ findingType: 'Major NC', raisedAt: `${shift(-7)}T08:00:00.000Z`, respondedAt: null }),
      TODAY,
    )
    expect(status.state).toBe('due_today')
    expect(status.daysRemaining).toBe(0)
  })

  it('is overdue the day after, with no gap between the two', () => {
    const status = responseStatus(
      summary({ findingType: 'Major NC', raisedAt: `${shift(-8)}T08:00:00.000Z`, respondedAt: null }),
      TODAY,
    )
    expect(status.state).toBe('overdue')
    expect(status.daysRemaining).toBe(-1)
  })

  // Re-grading has to move the deadline. The reference stored the due date at save
  // time, so a minor escalated to major kept its fifteen-day clock.
  it('moves the deadline when the finding is re-graded', () => {
    const raisedAt = `${shift(-10)}T08:00:00.000Z`
    expect(responseStatus(summary({ findingType: 'Minor NC', raisedAt, respondedAt: null }), TODAY).state)
      .toBe('within')
    expect(responseStatus(summary({ findingType: 'Major NC', raisedAt, respondedAt: null }), TODAY).state)
      .toBe('overdue')
  })

  // Reporting a finding as comfortably inside its window on the strength of an
  // unreadable date is the one direction this must not fail in.
  it('reports unknown rather than within for an unreadable raised date', () => {
    for (const raisedAt of ['', 'yesterday', '2026-02-30T00:00:00.000Z']) {
      const status = responseStatus(
        summary({ findingType: 'Major NC', raisedAt, respondedAt: null }),
        TODAY,
      )
      expect(status.state).toBe('unknown')
      expect(status.daysRemaining).toBeNull()
    }
  })

  it('treats an unrecognised finding type as having no deadline', () => {
    const status = responseStatus(
      summary({ findingType: 'Nonconformance', respondedAt: null }),
      TODAY,
    )
    expect(status.state).toBe('not_required')
  })
})

describe('findingState', () => {
  it('returns null only for a finding whose type cannot be read', () => {
    // Not a fourth state: a row nobody can classify must not be counted as `open`,
    // which is how a dashboard reports outstanding work nobody can act on. Every
    // RECOGNISED type is answerable under the reference's workflow, so an
    // Observation now has a state where it previously had none.
    expect(findingState(summary({ findingType: 'minor_nc' }))).toBeNull()
    expect(findingState(summary({ findingType: 'Observation' }))).toBe('verified')
  })

  it('walks open → responded → verified off the two timestamps', () => {
    expect(
      findingState(summary({ findingType: 'Major NC', respondedAt: null, verifiedAt: null })),
    ).toBe('open')
    expect(
      findingState(
        summary({ findingType: 'Major NC', respondedAt: '2026-08-14T00:00:00Z', verifiedAt: null }),
      ),
    ).toBe('responded')
    expect(findingState(summary({ findingType: 'Major NC' }))).toBe('verified')
  })

  it('only ever returns a value the schema declares as a state', () => {
    for (const findingType of FINDING_TYPES) {
      for (const respondedAt of [null, '2026-08-14T00:00:00Z']) {
        for (const verifiedAt of [null, '2026-08-16T00:00:00Z']) {
          const state = findingState(summary({ findingType, respondedAt, verifiedAt }))
          if (state !== null) expect(FINDING_STATES).toContain(state)
        }
      }
    }
  })
})

describe('reference numbers', () => {
  it('derives a finding reference from its audit so the link needs no lookup', () => {
    expect(formatFindingRef('IA-BLR001-2026-004', 3)).toBe('IA-BLR001-2026-004/F03')
  })

  it('pads to two digits and keeps sorting past nine', () => {
    expect(formatFindingRef('IA-X-2026-001', 9)).toBe('IA-X-2026-001/F09')
    expect(formatFindingRef('IA-X-2026-001', 10)).toBe('IA-X-2026-001/F10')
    expect(
      ['F09', 'F10'].every((_, i, all) => i === 0 || (all[i - 1] ?? '') < (all[i] ?? '')),
    ).toBe(true)
  })

  it('does not truncate a sequence past ninety-nine', () => {
    expect(formatFindingRef('IA-X-2026-001', 104)).toBe('IA-X-2026-001/F104')
  })

  it('keys the finding counter per audit, so findings number from one within it', () => {
    expect(findingCounterKey('aud_1')).toBe('auditFindings__aud_1')
    expect(findingCounterKey('aud_2')).not.toBe(findingCounterKey('aud_1'))
  })
})

describe('findingSummary', () => {
  it('reduces a stored document to what is readable without keys', () => {
    const reduced = findingSummary({
      id: 'f_9',
      refNo: 'IA-X-2026-001/F01',
      clauseRef: CLAUSE_912,
      findingType: 'Major NC',
      severity: 'high',
      description: 'enc:v1:aaa',
      evidence: 'enc:v1:bbb',
      rootCause: 'enc:v1:ccc',
      actionRef: 'ACT-1',
      raisedAt: '2026-08-08T00:00:00Z',
      respondedAt: null,
      verifiedAt: null,
    })
    expect(reduced.hasEvidence).toBe(true)
    expect(reduced.hasRootCause).toBe(true)
    // The point of the type: no caller can accidentally read the narrative.
    expect(reduced).not.toHaveProperty('description')
  })

  it('treats absent, null and blank alike as not set', () => {
    const reduced = findingSummary({ evidence: '   ', rootCause: null, actionRef: '' })
    expect(reduced.hasEvidence).toBe(false)
    expect(reduced.hasRootCause).toBe(false)
    expect(reduced.actionRef).toBeNull()
    expect(reduced.respondedAt).toBeNull()
  })
})

describe('validateAudit', () => {
  it('accepts a coherent audit', () => {
    expect(validateAudit(auditInput(), TODAY)).toEqual([])
  })

  // ISO 45001 §9.2.2. A certification body finding this does not argue about the
  // findings, it discounts the whole audit.
  it('refuses an auditor auditing their own area', () => {
    const errors = validateAudit(auditInput({ auditee: 'R. Kumar' }), TODAY)
    expect(errors.map((e) => e.field)).toContain('auditee')
    expect(errors[0]?.message).toContain('9.2.2')
  })

  it('compares auditor and auditee ignoring case and surrounding space', () => {
    const errors = validateAudit(auditInput({ auditee: '  r. KUMAR ' }), TODAY)
    expect(errors.map((e) => e.field)).toContain('auditee')
  })

  it('does not fire the independence rule when both names are blank', () => {
    // Two empty fields are two fields nobody has filled in yet, not one person.
    // Requiredness is the schema's job and reporting it here as well would produce
    // two messages for one mistake.
    const errors = validateAudit(auditInput({ leadAuditor: '', auditee: '' }), TODAY)
    expect(errors.map((e) => e.field)).not.toContain('auditee')
  })

  it('requires the placement copied from the site register', () => {
    const errors = validateAudit(auditInput({ siteId: '', region: '', entity: '' }), TODAY)
    expect(errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['siteId', 'region', 'entity']),
    )
  })

  it('refuses an audit planned to end before it starts', () => {
    const errors = validateAudit(
      auditInput({ plannedStartDate: shift(5), plannedEndDate: shift(2) }),
      TODAY,
    )
    expect(errors.map((e) => e.field)).toContain('plannedEndDate')
  })

  it('accepts a single-day audit where start and end are the same', () => {
    const errors = validateAudit(
      auditInput({ plannedStartDate: shift(-2), plannedEndDate: shift(-2) }),
      TODAY,
    )
    expect(errors).toEqual([])
  })

  // A future date on work that has supposedly been done is a typo, usually a year,
  // and it distorts every time-based metric it lands in.
  it('refuses an audit recorded as performed in the future', () => {
    const errors = validateAudit(auditInput({ auditDate: shift(1) }), TODAY)
    expect(errors.map((e) => e.field)).toContain('auditDate')
  })

  it('accepts an audit performed today', () => {
    expect(validateAudit(auditInput({ auditDate: TODAY }), TODAY)).toEqual([])
  })

  it('accepts a blank audit date, which is what a planned audit has', () => {
    expect(validateAudit(auditInput({ auditDate: null }), TODAY)).toEqual([])
  })

  it('rejects a date that matches the shape but is not a date', () => {
    const errors = validateAudit(auditInput({ auditDate: '2026-02-30' }), TODAY)
    expect(errors.map((e) => e.field)).toContain('auditDate')
  })

  it('refuses an explicitly empty clause scope', () => {
    const errors = validateAudit(auditInput({ clausesInScope: [] }), TODAY)
    expect(errors.map((e) => e.field)).toContain('clausesInScope')
  })

  // 'planned' rather than an invented word: the lowercase vocabulary this module
  // used to store is exactly what a half-migrated record would carry, and it must
  // be refused rather than accepted as a near-miss of 'Planned'.
  it('refuses a stage that is not one of the declared statuses', () => {
    const errors = validateAudit({ ...auditInput(), status: 'planned' }, TODAY)
    expect(errors.map((e) => e.field)).toContain('status')
  })
})

describe('validateFinding', () => {
  const parent = { clausesInScope: [CLAUSE_9] }

  it('accepts a coherent minor nonconformity', () => {
    expect(validateFinding(finding(), parent)).toEqual([])
  })

  // Replicated from the reference, which opens its corrective-action modal for
  // every finding: an Observation carrying an action is ordinary, not incoherent.
  it('accepts an observation carrying a corrective action', () => {
    const errors = validateFinding(
      finding({ findingType: 'Observation', actionRef: 'ACT-1', rootCause: '' }),
      parent,
    )
    expect(errors).toEqual([])
  })

  it('refuses a finding against a clause the audit never covered', () => {
    const errors = validateFinding(finding({ clauseRef: '10.2 Improvement' }), parent)
    expect(errors.map((e) => e.field)).toContain('clauseRef')
  })

  it('reports an unrecognised type once, without a cascade about grading', () => {
    // The old snake_case vocabulary, which is what a record written before this
    // module was replicated would carry.
    const errors = validateFinding(finding({ findingType: 'major_nc' }), parent)
    expect(errors).toHaveLength(1)
    expect(errors[0]?.field).toBe('findingType')
  })

  // ── The grading rules, in both directions ────────────────────────────────
  it('refuses a minor grade when a major ground is recorded', () => {
    const errors = validateFinding(finding({ legalBreach: true }), parent)
    expect(errors.map((e) => e.field)).toContain('findingType')
    expect(errors[0]?.message).toContain('MAJOR')
  })

  it('names every ground that escalates it, not just one', () => {
    const errors = validateFinding(
      finding({ legalBreach: true, immediateRiskOfSeriousHarm: true }),
      parent,
    )
    expect(errors[0]?.message).toContain('legal requirement')
    expect(errors[0]?.message).toContain('serious injury')
  })

  it('refuses a major grade with no ground recorded to justify it', () => {
    const errors = validateFinding(finding({ findingType: 'Major NC' }), parent)
    expect(errors.map((e) => e.field)).toContain('findingType')
    expect(errors[0]?.message).toContain('has to record why it is major')
  })

  it('accepts a major grade once a ground is recorded', () => {
    const errors = validateFinding(
      finding({ findingType: 'Major NC', systemAbsent: true }),
      parent,
    )
    expect(errors).toEqual([])
  })

  it('requires the earlier reference when a finding is called a repeat', () => {
    const errors = validateFinding(
      finding({ findingType: 'Major NC', repeatOfClosedFinding: true, repeatOfFindingRef: '' }),
      parent,
    )
    expect(errors.map((e) => e.field)).toContain('repeatOfFindingRef')
  })

  it('accepts a repeat that names the earlier finding', () => {
    const errors = validateFinding(
      finding({
        findingType: 'Major NC',
        repeatOfClosedFinding: true,
        repeatOfFindingRef: 'IA-BLR001-2025-002/F01',
      }),
      parent,
    )
    expect(errors).toEqual([])
  })

  // The schema HIDES the grading fields for anything that is not a nonconformity
  // and drops hidden values silently — right for a form, wrong for an API client
  // assembling a record.
  it('refuses grading grounds on something that is not a nonconformity', () => {
    const errors = validateFinding(
      finding({ findingType: 'Observation', legalBreach: true, actionRef: null }),
      parent,
    )
    expect(errors.map((e) => e.field)).toContain('findingType')
  })

  it('describes a blank type readably rather than labelling it', () => {
    const errors = validateFinding(
      finding({ findingType: '', legalBreach: true, actionRef: null }),
      parent,
    )
    expect(errors[0]?.message).toContain('no type chosen')
  })
})

describe('auditClosureBlockers', () => {
  const clean = {
    audit: { clausesInScope: [CLAUSE_9], auditDate: shift(-9) },
    findings: [summary()],
  }

  it('permits closure when everything is finished', () => {
    expect(auditClosureBlockers(clean)).toEqual([])
    expect(canCloseAudit(clean)).toBe(true)
  })

  it('reports every outstanding thing at once, not one at a time', () => {
    const blockers = auditClosureBlockers({
      audit: { clausesInScope: [CLAUSE_9, CLAUSE_10], auditDate: null },
      findings: [
        summary({
          hasEvidence: false,
          hasRootCause: false,
          hasCorrection: false,
          hasCapa: false,
          actionRef: null,
          verifiedAt: null,
        }),
      ],
    })
    expect(blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining([
        'no_audit_date',
        'unassessed_clause',
        'finding_without_evidence',
        'finding_without_root_cause',
        'finding_without_capa',
        'nonconformity_without_action',
        'nonconformity_not_verified',
      ]),
    )
  })

  it('blocks an audit with no date recorded for the fieldwork', () => {
    const blockers = auditClosureBlockers({ ...clean, audit: { ...clean.audit, auditDate: null } })
    expect(blockers.map((b) => b.code)).toContain('no_audit_date')
  })

  it('treats an empty-string audit date as no date', () => {
    const blockers = auditClosureBlockers({ ...clean, audit: { ...clean.audit, auditDate: '' } })
    expect(blockers.map((b) => b.code)).toContain('no_audit_date')
  })

  // An empty record is indistinguishable from an audit that never took place.
  it('blocks an audit that recorded nothing at all', () => {
    const blockers = auditClosureBlockers({ ...clean, findings: [] })
    expect(blockers.map((b) => b.code)).toContain('no_findings')
  })

  // Silence about a clause is not evidence that it conformed. The reference could
  // not tell "audited and fine" from "skipped" at all.
  it('blocks a clause that was in scope with nothing recorded against it', () => {
    const blockers = auditClosureBlockers({
      audit: { clausesInScope: [CLAUSE_9, CLAUSE_10], auditDate: shift(-9) },
      findings: [summary()],
    })
    const unassessed = blockers.find((b) => b.code === 'unassessed_clause')
    expect(unassessed?.message).toContain('10 Improvement')
    expect(unassessed?.message).not.toContain('9 Performance evaluation')
  })

  it('counts a subclause finding as covering the clause in scope', () => {
    const blockers = auditClosureBlockers({
      audit: { clausesInScope: [CLAUSE_9], auditDate: shift(-9) },
      findings: [summary({ clauseRef: CLAUSE_912 })],
    })
    expect(blockers.map((b) => b.code)).not.toContain('unassessed_clause')
  })

  // The reference has no way to record a plain conformity — see FINDING_TYPES —
  // so an Observation is what evidences that a clause was looked at, and it has to
  // satisfy this blocker or an audit with nothing wrong could never be closed.
  it('accepts an observation as assessing a clause', () => {
    const blockers = auditClosureBlockers({
      audit: { clausesInScope: [CLAUSE_9], auditDate: shift(-9) },
      findings: [summary({ findingType: 'Observation' })],
    })
    expect(blockers).toEqual([])
  })

  it('blocks a finding of any type with no objective evidence', () => {
    const blockers = auditClosureBlockers({
      audit: { clausesInScope: [CLAUSE_9], auditDate: shift(-9) },
      findings: [summary({ findingType: 'Observation', hasEvidence: false })],
    })
    const blocker = blockers.find((b) => b.code === 'finding_without_evidence')
    expect(blocker?.message).toContain('IA-BLR001-2026-004/F01')
  })

  // Replicated from the reference, which will not accept an auditee's submission
  // until EVERY finding is answered. The narrow half stays narrow: an Observation
  // needs a cause and a CAPA, and does NOT need a tracker action or a verification.
  it('demands a cause analysis and a CAPA of an observation, but not a tracker action', () => {
    const codes = auditClosureBlockers({
      audit: { clausesInScope: [CLAUSE_9], auditDate: shift(-9) },
      findings: [
        summary({
          findingType: 'Observation',
          actionRef: null,
          hasRootCause: false,
          hasCapa: false,
          verifiedAt: null,
        }),
      ],
    }).map((b) => b.code)
    expect(codes).toContain('finding_without_root_cause')
    expect(codes).toContain('finding_without_capa')
    expect(codes).not.toContain('nonconformity_without_action')
    expect(codes).not.toContain('nonconformity_not_verified')
  })

  it('blocks a finding answered with a cause but no corrective action text', () => {
    const blockers = auditClosureBlockers({ ...clean, findings: [summary({ hasCapa: false })] })
    expect(blockers.map((b) => b.code)).toContain('finding_without_capa')
  })

  it('blocks a nonconformity with no corrective action on the tracker', () => {
    const blockers = auditClosureBlockers({
      ...clean,
      findings: [summary({ actionRef: null })],
    })
    expect(blockers.map((b) => b.code)).toContain('nonconformity_without_action')
  })

  // §10.2 requires the EFFECTIVENESS to be reviewed, not just that something was
  // done. An unverified correction is how the same NC returns as a major one.
  it('blocks a nonconformity whose correction has not been verified', () => {
    const blockers = auditClosureBlockers({ ...clean, findings: [summary({ verifiedAt: null })] })
    expect(blockers.map((b) => b.code)).toContain('nonconformity_not_verified')
  })

  it('blocks a finding with no cause analysis', () => {
    const blockers = auditClosureBlockers({ ...clean, findings: [summary({ hasRootCause: false })] })
    const blocker = blockers.find((b) => b.code === 'finding_without_root_cause')
    expect(blocker?.message).toContain('10.2')
  })

  it('names every offending finding, so nobody fixes one and is told about the next', () => {
    const blockers = auditClosureBlockers({
      ...clean,
      findings: [
        summary({ id: 'a', refNo: 'IA-X/F01', verifiedAt: null }),
        summary({ id: 'b', refNo: 'IA-X/F02', verifiedAt: null }),
      ],
    })
    const blocker = blockers.find((b) => b.code === 'nonconformity_not_verified')
    expect(blocker?.message).toContain('IA-X/F01')
    expect(blocker?.message).toContain('IA-X/F02')
  })

  it('falls back to the id when a finding has no reference number', () => {
    const blockers = auditClosureBlockers({
      ...clean,
      findings: [summary({ refNo: '', id: 'f_orphan', verifiedAt: null })],
    })
    const blocker = blockers.find((b) => b.code === 'nonconformity_not_verified')
    expect(blocker?.message).toContain('f_orphan')
  })
})

describe('verificationConflict', () => {
  it('permits a different person verifying an answered finding', () => {
    expect(
      verificationConflict(summary({ verifiedAt: null }), 'uid_lead'),
    ).toBeNull()
  })

  // Self-certification is the loophole that makes a CAPA process theatre.
  it('refuses the person who wrote the response', () => {
    const message = verificationConflict(summary({ verifiedAt: null }), 'uid_auditee')
    expect(message).toContain('you cannot also verify it')
  })

  it('refuses when there is no response to verify', () => {
    const message = verificationConflict(
      summary({ respondedAt: null, respondedBy: null, verifiedAt: null }),
      'uid_lead',
    )
    expect(message).toContain('no response to verify')
  })

  it('refuses a second verification', () => {
    expect(verificationConflict(summary(), 'uid_lead')).toContain('already been verified')
  })

  it('permits verification when nobody is recorded as the responder', () => {
    // A record written before respondedBy existed. Refusing it would strand the
    // finding permanently; there is no conflict to detect, so there is none.
    expect(
      verificationConflict(summary({ respondedBy: null, verifiedAt: null }), 'uid_lead'),
    ).toBeNull()
  })
})

describe('summaries', () => {
  it('counts findings by type, including the types with none', () => {
    const counts = summariseFindings([
      summary({ findingType: 'Major NC' }),
      summary({ findingType: 'Major NC' }),
      summary({ findingType: 'OFI' }),
    ])
    expect(counts['Major NC']).toBe(2)
    expect(counts.OFI).toBe(1)
    expect(counts.Observation).toBe(0)
  })

  it('ignores an unrecognised type rather than inventing a bucket', () => {
    const counts = summariseFindings([summary({ findingType: 'major_nc' })])
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(0)
  })

  it('reports the worst type present', () => {
    expect(
      worstFindingType([summary({ findingType: 'Observation' }), summary({ findingType: 'Minor NC' })]),
    ).toBe('Minor NC')
  })

  // An audit with no findings has not established that anything conforms.
  it('reports null rather than the mildest type for an empty audit', () => {
    expect(worstFindingType([])).toBeNull()
  })

  // Every recognised type is answerable now, so the only row that drops out is one
  // whose type nothing can read.
  it('lists answerable findings that are not yet verified', () => {
    const open = openNonconformities([
      summary({ id: 'ok' }),
      summary({ id: 'unverified', verifiedAt: null }),
      summary({ id: 'unreadable', findingType: 'minor_nc' }),
    ])
    expect(open.map((f) => f.id)).toEqual(['unverified'])
  })

  it('lists findings whose response deadline has passed unanswered', () => {
    const overdue = overdueResponses(
      [
        summary({ id: 'late', findingType: 'Major NC', raisedAt: `${shift(-30)}T00:00:00Z`, respondedAt: null }),
        summary({ id: 'answered', findingType: 'Major NC', raisedAt: `${shift(-30)}T00:00:00Z` }),
        summary({ id: 'unreadable', findingType: 'minor_nc', respondedAt: null }),
      ],
      TODAY,
    )
    expect(overdue.map((f) => f.id)).toEqual(['late'])
  })

  it('sorts worst first, then by reference for a stable order', () => {
    const sorted = sortFindingsByGrade([
      summary({ refNo: 'F03', findingType: 'Observation' }),
      summary({ refNo: 'F02', findingType: 'Major NC' }),
      summary({ refNo: 'F01', findingType: 'Major NC' }),
    ])
    expect(sorted.map((f) => f.refNo)).toEqual(['F01', 'F02', 'F03'])
  })

  it('does not mutate the array it was given', () => {
    const input = [summary({ refNo: 'F02' }), summary({ refNo: 'F01' })]
    sortFindingsByGrade(input)
    expect(input.map((f) => f.refNo)).toEqual(['F02', 'F01'])
  })

  it('sorts unrecognised types last rather than dropping them', () => {
    const sorted = sortFindingsByGrade([
      summary({ refNo: 'F02', findingType: 'Major NC' }),
      summary({ refNo: 'F01', findingType: 'major_nc' }),
    ])
    expect(sorted.map((f) => f.refNo)).toEqual(['F02', 'F01'])
  })
})

describe('authority', () => {
  const admin = principal([{ role: 'admin', scopeId: null }])
  const siteAdmin = principal([{ role: 'site_admin', scopeId: 'site_a' }])
  const regionAdmin = principal([{ role: 'region_admin', scopeId: 'North' }])
  const employee = principal([{ role: 'employee', scopeId: 'site_a' }])

  it('lets an employee read audits at their own site and nothing more', () => {
    expect(canViewAudit(employee, TARGET)).toBe(true)
    expect(canCreateAudit(employee, TARGET)).toBe(false)
    expect(canRaiseFinding(employee, TARGET)).toBe(false)
    expect(canVerifyFinding(employee, TARGET)).toBe(false)
    expect(canDeleteAudit(employee, TARGET)).toBe(false)
  })

  it('scopes an employee to their own site', () => {
    expect(canViewAudit(employee, ELSEWHERE)).toBe(false)
  })

  it('lets a site admin run the audit programme at their site', () => {
    expect(canCreateAudit(siteAdmin, TARGET)).toBe(true)
    expect(canRaiseFinding(siteAdmin, TARGET)).toBe(true)
    expect(canVerifyFinding(siteAdmin, TARGET)).toBe(true)
  })

  // The person being audited must not be able to make the audit disappear.
  it('does not let a site admin withdraw an audit of their own site', () => {
    expect(canDeleteAudit(siteAdmin, TARGET)).toBe(false)
    expect(canDeleteAudit(regionAdmin, TARGET)).toBe(true)
    expect(canDeleteAudit(admin, TARGET)).toBe(true)
  })

  // Checking only one placement lets a scoped admin either pull another region's
  // audit into their reach or push one out of everybody else's oversight.
  it('requires authority over both placements to move an audit', () => {
    expect(canUpdateAudit(regionAdmin, TARGET, TARGET)).toBe(true)
    expect(canUpdateAudit(regionAdmin, TARGET, ELSEWHERE)).toBe(false)
    expect(canUpdateAudit(regionAdmin, ELSEWHERE, TARGET)).toBe(false)
    expect(canUpdateAudit(admin, TARGET, ELSEWHERE)).toBe(true)
  })

  it('builds the same target shape from an audit and from a finding', () => {
    expect(auditTarget(audit())).toEqual(TARGET)
    expect(findingTarget({ siteId: 'site_a', region: 'North', entity: 'COCO' })).toEqual(TARGET)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Schema agreement.
//
// These are the regression tests for the failure equipment.ts documents: a
// `granularity.workflow` disjoint from the module's own status constants, which
// made every stored record report as sitting in an unknown stage and every
// transition illegal.
// ─────────────────────────────────────────────────────────────────────────────

describe('the audit workflow and AUDIT_STATUSES agree', () => {
  // Literals, not a derivation. The point of this test is that the vocabulary
  // matches the reference implementation byte for byte and matches the hand-typed
  // copy in rules/53-audits.rules; a test written as
  // `toEqual([...AUDIT_STATUSES])` alone would pass against any vocabulary at all.
  it('stores the reference implementation’s four literals in its order', () => {
    expect([...AUDIT_STATUSES]).toEqual([
      'Planned',
      'Reported',
      'Submitted for Verification',
      'Closed',
    ])
  })

  it('refuses the lowercase vocabulary this module used to store', () => {
    for (const old of ['planned', 'fieldwork', 'response', 'verification', 'closed']) {
      expect(isAuditStatus(old)).toBe(false)
    }
  })

  it('declares exactly the statuses the module defines, in the same order', () => {
    expect(AUDIT_SCHEMA.granularity.workflow).toEqual([...AUDIT_STATUSES])
  })

  it('labels every stage, so no stage renders as a raw key', () => {
    for (const stage of AUDIT_SCHEMA.granularity.workflow) {
      expect(isAuditStatus(stage)).toBe(true)
      if (isAuditStatus(stage)) expect(AUDIT_STATUS_LABELS[stage]).toBeTruthy()
    }
  })

  it('lets every stored status find itself in the workflow', () => {
    // The exact check that failed before: refuseTransition returns 'unknown_from'
    // for a record whose status the workflow does not contain.
    for (const status of AUDIT_STATUSES) {
      expect(refuseTransition(AUDIT_SCHEMA, status, status, null)).toBe('same_stage')
    }
  })

  it('allows a one-stage move forward from every non-terminal stage', () => {
    for (const [i, status] of AUDIT_STATUSES.entries()) {
      const next = AUDIT_STATUSES[i + 1]
      if (next === undefined) {
        expect(allowedTransitions(AUDIT_SCHEMA, status)).not.toContain(status)
      } else {
        expect(refuseTransition(AUDIT_SCHEMA, status, next, null)).toBeNull()
      }
    }
  })

  // Planned → Closed would record that an audit was performed, its findings
  // answered and their effectiveness verified, none of which happened.
  it('refuses a jump from Planned straight to Closed', () => {
    expect(refuseTransition(AUDIT_SCHEMA, 'Planned', 'Closed', null)).toBe('skips_forward')
  })

  it('requires a reason to send an audit back, at any distance', () => {
    expect(refuseTransition(AUDIT_SCHEMA, 'Submitted for Verification', 'Reported', null))
      .toBe('reason_required')
    expect(
      refuseTransition(
        AUDIT_SCHEMA,
        'Submitted for Verification',
        'Reported',
        'Cause analysis inadequate',
      ),
    ).toBeNull()
    expect(
      refuseTransition(AUDIT_SCHEMA, 'Submitted for Verification', 'Planned', 'Re-audit required'),
    ).toBeNull()
  })

  it('sets an SLA only on stages that exist and only where waiting is meaningful', () => {
    for (const stage of Object.keys(AUDIT_SCHEMA.granularity.slaDays)) {
      expect(AUDIT_SCHEMA.granularity.workflow).toContain(stage)
    }
    expect(AUDIT_SCHEMA.granularity.slaDays['Closed']).toBeUndefined()
  })

  it('declares the audit types as its classifications, labelled', () => {
    expect(AUDIT_SCHEMA.granularity.classifications).toEqual([...AUDIT_TYPES])
    for (const type of AUDIT_TYPES) expect(AUDIT_TYPE_LABELS[type]).toBeTruthy()
  })
})

describe('the finding schema and the finding constants agree', () => {
  it('declares exactly the derived states the module defines', () => {
    expect(FINDING_SCHEMA.granularity.workflow).toEqual([...FINDING_STATES])
  })

  it('declares exactly the finding types as its classifications', () => {
    expect(FINDING_SCHEMA.granularity.classifications).toEqual([...FINDING_TYPES])
  })

  it('offers the finding type field exactly the classifications it declares', () => {
    const field = FINDING_SCHEMA.fields.find((f) => f.key === 'findingType')
    expect(field?.options).toEqual([...FINDING_TYPES])
  })

  it('offers the severity field exactly the severities it defines', () => {
    const field = FINDING_SCHEMA.fields.find((f) => f.key === 'severity')
    expect(field?.options).toEqual([...FINDING_SEVERITIES])
  })

  it('sets no stage SLA, because a finding deadline depends on its type', () => {
    expect(FINDING_SCHEMA.granularity.slaDays).toEqual({})
    for (const type of FINDING_TYPES) {
      expect(RESPONSE_DAYS_BY_TYPE).toHaveProperty(type)
    }
  })
})

describe('both schemas are internally coherent', () => {
  it('passes validateSchema, so the form renderer can execute them', () => {
    expect(validateSchema(AUDIT_SCHEMA)).toEqual([])
    expect(validateSchema(FINDING_SCHEMA)).toEqual([])
  })

  it('keeps every field a query, rule or report needs marked core', () => {
    for (const schema of [AUDIT_SCHEMA, FINDING_SCHEMA]) {
      for (const field of schema.fields) expect(field.core).toBe(true)
    }
  })

  // Anything a list filters, sorts or aggregates on must stay readable to the
  // datastore, or the module cannot answer its own central question.
  it('leaves clause, type and severity plain so findings can be counted', () => {
    // owner and targetDate are plain for the same reason the Action Tracker keeps
    // its owner and due date plain: a CAPA register groups by one and sorts by the
    // other, and derives 'overdue' by comparing the date to today.
    for (const key of [
      'clauseRef',
      'findingType',
      'severity',
      'actionRef',
      'repeatOfFindingRef',
      'owner',
      'targetDate',
    ]) {
      expect(FINDING_SCHEMA.fields.find((f) => f.key === key)?.sensitivity).toBe('plain')
    }
    for (const key of ['systemAbsent', 'repeatOfClosedFinding', 'legalBreach']) {
      expect(FINDING_SCHEMA.fields.find((f) => f.key === key)?.sensitivity).toBe('plain')
    }
  })

  it('seals the narrative fields, which name people and allege fault', () => {
    // correction and capa are new, replicated from the reference, and they arrive
    // sealed: 'the supervisor had not been trained and has now been' is an
    // allegation about a named individual in the same way the cause analysis is.
    for (const key of ['description', 'evidence', 'rootCause', 'correction', 'capa']) {
      expect(FINDING_SCHEMA.fields.find((f) => f.key === key)?.sensitivity).toBe('encrypted:general')
    }
  })

  // The medical key is wrapped only to Admin, Region Admin and Entity Admin.
  // Sealing findings under it would mean a Site Admin could raise one and never
  // read it back, which makes the programme unrunnable where it is run.
  it('uses no medical-class field, on either schema', () => {
    for (const schema of [AUDIT_SCHEMA, FINDING_SCHEMA]) {
      expect(schema.fields.some((f) => f.sensitivity === 'encrypted:medical')).toBe(false)
    }
  })

  it('keeps every audit field plain — an audit is a plan, not an allegation', () => {
    for (const field of AUDIT_SCHEMA.fields) expect(field.sensitivity).toBe('plain')
  })

  it('scopes audits by site and requires one', () => {
    const site = AUDIT_SCHEMA.fields.find((f) => f.key === 'siteId')
    expect(site?.type).toBe('site')
    expect(site?.required).toBe(true)
  })

  it('requires objective evidence for every finding, whatever its type', () => {
    // The reference enforced exactly this. It is the rule that separates an audit
    // from an opinion, and it is the first thing an auditee disputes.
    const evidence = FINDING_SCHEMA.fields.find((f) => f.key === 'evidence')
    expect(evidence?.required).toBe(true)
    expect(evidence?.visibleWhen).toBeUndefined()
  })
})

describe('the finding schema renders and validates the forms it promises', () => {
  const observation = { findingType: 'Observation', clauseRef: CLAUSE_912 }
  const majorNc = { findingType: 'Major NC', clauseRef: CLAUSE_912 }

  // Only the GRADING half is conditional now. The response half is shown for every
  // type, because the reference opens its corrective-action modal for every finding.
  it('hides the grading grounds for anything that is not a nonconformity', () => {
    const shown = visibleFields(FINDING_SCHEMA, observation).map((f) => f.key)
    expect(shown).not.toContain('systemAbsent')
    expect(shown).not.toContain('legalBreach')
    expect(shown).not.toContain('actionRef')
  })

  it('shows severity and the whole CAPA response for an observation', () => {
    const shown = visibleFields(FINDING_SCHEMA, observation).map((f) => f.key)
    expect(shown).toEqual(
      expect.arrayContaining([
        'severity',
        'rootCause',
        'correction',
        'capa',
        'owner',
        'targetDate',
      ]),
    )
  })

  it('shows the grading grounds for a nonconformity', () => {
    const shown = visibleFields(FINDING_SCHEMA, majorNc).map((f) => f.key)
    expect(shown).toEqual(
      expect.arrayContaining(['severity', 'systemAbsent', 'legalBreach', 'rootCause', 'actionRef']),
    )
  })

  it('reveals the earlier-finding reference only once a repeat is ticked', () => {
    expect(visibleFields(FINDING_SCHEMA, majorNc).map((f) => f.key)).not.toContain(
      'repeatOfFindingRef',
    )
    expect(
      visibleFields(FINDING_SCHEMA, { ...majorNc, repeatOfClosedFinding: true }).map((f) => f.key),
    ).toContain('repeatOfFindingRef')
  })

  // The auditor raising a finding has no CAPA to give yet, so none of the response
  // fields may be required at schema level — the reference enforces them in its
  // modal, and audit-findings-panel.tsx does the same.
  it('accepts a raised observation carrying no response at all', () => {
    const errors = validateAgainstSchema(FINDING_SCHEMA, {
      ...observation,
      severity: 'low',
      description: 'Records complete.',
      evidence: 'Checked register LR-2026-08, 14 entries.',
    })
    expect(errors).toEqual([])
  })

  it('requires evidence on an observation', () => {
    const errors = validateAgainstSchema(FINDING_SCHEMA, {
      ...observation,
      severity: 'low',
      description: 'Records complete.',
    })
    expect(errors.map((e) => e.field)).toContain('evidence')
  })

  it('accepts a record whose narrative fields arrive sealed', () => {
    const errors = validateSealedRecord(FINDING_SCHEMA, {
      ...majorNc,
      severity: 'high',
      description: 'enc:v1:aaa',
      evidence: 'enc:v1:bbb',
      systemAbsent: true,
    })
    expect(errors).toEqual([])
  })

  // The failure this guards is a field declared encrypted whose form wrote
  // plaintext: protection announced and never applied, with no error to reveal it.
  it('refuses a narrative field that arrives in the clear', () => {
    const errors = validateSealedRecord(FINDING_SCHEMA, {
      ...majorNc,
      severity: 'high',
      description: 'Warehouse staff had no idea the procedure existed.',
      evidence: 'enc:v1:bbb',
      systemAbsent: true,
    })
    expect(errors.map((e) => e.field)).toContain('description')
    expect(errors[0]?.message).toContain('must be encrypted before it is sent')
  })

  it('still catches a missing sealed field it cannot read', () => {
    const errors = validateSealedRecord(FINDING_SCHEMA, {
      ...majorNc,
      severity: 'high',
      description: 'enc:v1:aaa',
      systemAbsent: true,
    })
    expect(errors.map((e) => e.field)).toContain('evidence')
  })

  it('renders the audit form with the site picker and every group populated', () => {
    const shown = visibleFields(AUDIT_SCHEMA, {})
    expect(shown.map((f) => f.key)).toContain('siteId')
    expect(new Set(shown.map((f) => f.group))).toEqual(
      new Set(['Programme', 'Where', 'When', 'People']),
    )
  })
})
