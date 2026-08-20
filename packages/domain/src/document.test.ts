import { describe, expect, it } from 'vitest'
import {
  ACKNOWLEDGEMENT_REFUSAL_MESSAGES,
  DOCUMENT_REVIEW_DUE_SOON_DAYS,
  DOCUMENT_REVIEW_LABELS,
  DOCUMENT_REVIEW_RANK,
  DOCUMENT_REVIEW_STATES,
  DOCUMENT_SCHEMA,
  DOCUMENT_STATUSES,
  DOCUMENT_STATUS_LABELS,
  DOCUMENT_TYPES,
  EXPIRING_DOCUMENT_TYPES,
  IN_FORCE_STATUS,
  REVISION_REFUSAL_MESSAGES,
  SDS_DOCUMENT_TYPE,
  acknowledgementState,
  canAcknowledgeDocument,
  canApproveDocument,
  canCreateDocument,
  canReviseDocument,
  canUpdateDocument,
  canViewDocument,
  canWithdrawDocument,
  compareDocumentUrgency,
  currentApproval,
  currentVersion,
  documentRef,
  documentReviewStatus,
  documentTarget,
  isDocumentInForce,
  isDocumentStatus,
  isDocumentType,
  isReviewFinding,
  isSafetyDataSheet,
  isSelfApproved,
  isUsableDocumentId,
  isUsableSourceUrl,
  lineageProblems,
  newLineageId,
  predecessorRetirement,
  recordAcknowledgement,
  refuseAcknowledgement,
  refuseRevision,
  sortDocumentsByUrgency,
  successorVersion,
  summariseDocument,
  summariseDocumentRegister,
  validateDocument,
  versionsNewestFirst,
  worstReviewState,
  type ControlledDocument,
  type DocumentInput,
  type DocumentReviewState,
} from './document'
import { daysBetween } from './base'
import { validateSchema, validateAgainstSchema, visibleFields } from './schema'
import {
  allowedTransitions,
  applyTransition,
  isTerminal,
  nextStage,
  refuseTransition,
  stageIndex,
} from './workflow'
import type { Principal, RecordTarget } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// Three groups of test here carry the module's weight, and they are the reason
// this file is long.
//
//   1. REVIEW-DUE BOUNDARIES. An off-by-one means a procedure reads as in date
//      when it is not, and the register's finding count — the number somebody
//      reports to a regulator — is wrong.
//
//   2. SUPERSESSION. The single worst thing this module could do is let a new
//      version inherit its predecessor's acknowledgements, reporting a procedure
//      as read by a workforce that has never seen it. Several tests exist only to
//      pin that.
//
//   3. WORKFLOW/STATUS AGREEMENT. A module in this codebase has already shipped a
//      `granularity.workflow` disjoint from its own status constants, which made
//      every record unmovable. The tests below assert the identity from both ends.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

const baseDoc = (over: Partial<ControlledDocument> = {}): ControlledDocument =>
  ({
    id: 'DOC-SITE_A-2026-AAAAAAAA',
    orgId: 'org_1',
    siteId: 'site_a',
    region: 'North',
    entity: 'COCO',
    schemaVersion: 1,
    createdAt: '2026-01-05T09:00:00.000Z',
    createdBy: 'author_1',
    updatedAt: '2026-01-05T09:00:00.000Z',
    updatedBy: 'author_1',
    deletedAt: null,

    ref: 'DOC-SITE_A-2026-AAAAAAAA',
    lineageId: 'lin_abc',

    title: 'Working at height',
    documentType: 'Procedure',
    documentNumber: 'HSE-SOP-012',
    ownerUserId: 'owner_1',

    versionLabel: '2',
    versionNo: 2,
    supersedesDocumentId: null,
    supersededByDocumentId: null,

    effectiveDate: shift(-100),
    reviewDueDate: shift(200),
    expiryDate: null,

    sdsProductName: null,
    sdsSupplier: null,
    sdsCasNumber: null,
    sdsSignalWord: null,
    sdsHazardClasses: [],
    sdsRevisionDate: null,

    sourceUrl: 'https://intranet.example.com/hse-sop-012',
    summary: 'How work at height is planned, permitted and supervised.',

    requiredAcknowledgerIds: [],
    acknowledgements: [],

    status: 'published',
    stageEnteredAt: '2026-05-01T09:00:00.000Z',
    stageHistory: [],
    ...over,
  }) as ControlledDocument

const inputOf = (over: Partial<DocumentInput> = {}): Partial<DocumentInput> => {
  const {
    id: _id,
    orgId: _orgId,
    createdAt: _createdAt,
    createdBy: _createdBy,
    updatedAt: _updatedAt,
    updatedBy: _updatedBy,
    deletedAt: _deletedAt,
    ...rest
  } = baseDoc()
  return { ...rest, ...over }
}

const fields = (errors: readonly { field: string }[]) => errors.map((e) => e.field)

// ── The vocabulary is bound to the schema ────────────────────────────────────

describe('workflow and status constants agree', () => {
  // The regression test the brief asks for. It is trivially true today because
  // DOCUMENT_GRANULARITY spreads DOCUMENT_STATUSES rather than retyping it — the
  // point is that it stays true after somebody hand-edits one of them, which is
  // exactly how the previous module in this codebase broke.
  it('granularity.workflow is exactly DOCUMENT_STATUSES, in order', () => {
    expect(DOCUMENT_SCHEMA.granularity.workflow).toEqual([...DOCUMENT_STATUSES])
  })

  it('every workflow stage is a recognised DocumentStatus', () => {
    for (const stage of DOCUMENT_SCHEMA.granularity.workflow) {
      expect(isDocumentStatus(stage)).toBe(true)
    }
  })

  it('every DocumentStatus is reachable in the workflow', () => {
    for (const status of DOCUMENT_STATUSES) {
      expect(stageIndex(DOCUMENT_SCHEMA, status)).toBeGreaterThanOrEqual(0)
    }
  })

  it('every status has a label — colour is never the only carrier of meaning', () => {
    for (const status of DOCUMENT_STATUSES) {
      expect(DOCUMENT_STATUS_LABELS[status]).toBeTruthy()
    }
  })

  it('classifications are exactly DOCUMENT_TYPES', () => {
    expect(DOCUMENT_SCHEMA.granularity.classifications).toEqual([...DOCUMENT_TYPES])
  })

  it('the in-force status is a real stage, and is not the first or the last', () => {
    // If IN_FORCE_STATUS were the entry stage, a document would impose an
    // obligation the moment somebody started typing it. If it were terminal,
    // nothing could ever be superseded.
    const index = stageIndex(DOCUMENT_SCHEMA, IN_FORCE_STATUS)
    expect(index).toBeGreaterThan(0)
    expect(isTerminal(DOCUMENT_SCHEMA, IN_FORCE_STATUS)).toBe(false)
  })

  it('superseded is the terminal stage', () => {
    expect(isTerminal(DOCUMENT_SCHEMA, 'superseded')).toBe(true)
  })

  it('the only stage after published is superseded', () => {
    expect(nextStage(DOCUMENT_SCHEMA, IN_FORCE_STATUS)).toBe('superseded')
  })
})

describe('DOCUMENT_SCHEMA is internally coherent', () => {
  it('passes the schema engine’s own structural validation', () => {
    expect(validateSchema(DOCUMENT_SCHEMA)).toEqual([])
  })

  it('sets an SLA only on stages that exist', () => {
    for (const stage of Object.keys(DOCUMENT_SCHEMA.granularity.slaDays)) {
      expect(DOCUMENT_SCHEMA.granularity.workflow).toContain(stage)
    }
  })

  it('keeps every field plain, so the register stays queryable', () => {
    // Encrypted values are opaque to the datastore. Sealing any of these would
    // mean review-due could not be computed server-side, which is the whole
    // feature. See the header of schemas/document.ts.
    for (const field of DOCUMENT_SCHEMA.fields) {
      expect(field.sensitivity).toBe('plain')
    }
  })

  it('requires the review date — the field the module exists for', () => {
    const review = DOCUMENT_SCHEMA.fields.find((f) => f.key === 'reviewDueDate')
    expect(review?.required).toBe(true)
  })

  it('shows the SDS fields only for a safety data sheet', () => {
    const forSds = visibleFields(DOCUMENT_SCHEMA, { documentType: SDS_DOCUMENT_TYPE })
    const forPolicy = visibleFields(DOCUMENT_SCHEMA, { documentType: 'Policy' })

    expect(forSds.map((f) => f.key)).toContain('sdsCasNumber')
    expect(forPolicy.map((f) => f.key)).not.toContain('sdsCasNumber')
  })

  it('shows the expiry date only for the types that run out', () => {
    for (const type of EXPIRING_DOCUMENT_TYPES) {
      const keys = visibleFields(DOCUMENT_SCHEMA, { documentType: type }).map((f) => f.key)
      expect(keys).toContain('expiryDate')
    }
    const policyKeys = visibleFields(DOCUMENT_SCHEMA, { documentType: 'Policy' }).map((f) => f.key)
    expect(policyKeys).not.toContain('expiryDate')
  })

  it('accepts a well-formed submission through the shared validator', () => {
    const errors = validateAgainstSchema(DOCUMENT_SCHEMA, {
      title: 'Working at height',
      documentType: 'Procedure',
      documentNumber: 'HSE-SOP-012',
      siteId: 'site_a',
      ownerUserId: 'owner_1',
      versionLabel: '2',
      effectiveDate: shift(-100),
      reviewDueDate: shift(200),
    })
    expect(errors).toEqual([])
  })

  it('rejects a CAS number of the wrong shape at the field level', () => {
    const errors = validateAgainstSchema(DOCUMENT_SCHEMA, {
      title: 'Acetone',
      documentType: SDS_DOCUMENT_TYPE,
      documentNumber: 'SDS-001',
      siteId: 'site_a',
      ownerUserId: 'owner_1',
      versionLabel: '1',
      effectiveDate: shift(-10),
      reviewDueDate: shift(300),
      sdsCasNumber: 'not-a-cas',
    })
    expect(fields(errors)).toContain('sdsCasNumber')
  })
})

describe('type and status guards', () => {
  it('recognises every shipped type', () => {
    for (const type of DOCUMENT_TYPES) expect(isDocumentType(type)).toBe(true)
  })

  it('rejects a type the register does not know', () => {
    // An org may add options through the schema editor, which is why the stored
    // field is typed `string` — but a value nothing recognises must be reported,
    // not treated as a policy by default.
    expect(isDocumentType('GFC')).toBe(false)
    expect(isDocumentType('')).toBe(false)
    expect(isDocumentType(null)).toBe(false)
    expect(isDocumentType(3)).toBe(false)
  })

  it('identifies a safety data sheet by its type', () => {
    expect(isSafetyDataSheet({ documentType: SDS_DOCUMENT_TYPE })).toBe(true)
    expect(isSafetyDataSheet({ documentType: 'Policy' })).toBe(false)
  })

  it('rejects a status outside the lifecycle', () => {
    expect(isDocumentStatus('active')).toBe(false)
    expect(isDocumentStatus('archived')).toBe(false)
    expect(isDocumentStatus('draft')).toBe(true)
  })
})

// ── Review-due detection: the boundaries ─────────────────────────────────────

describe('documentReviewStatus boundaries', () => {
  it('DOCUMENT_REVIEW_DUE_SOON_DAYS is 30', () => {
    expect(DOCUMENT_REVIEW_DUE_SOON_DAYS).toBe(30)
  })

  it('yesterday is overdue, and is a finding', () => {
    const status = documentReviewStatus(baseDoc({ reviewDueDate: shift(-1) }), TODAY)
    expect(status.state).toBe('overdue')
    expect(status.daysUntil).toBe(-1)
    expect(status.isFinding).toBe(true)
  })

  it('a year overdue is still overdue, and reports how late', () => {
    const status = documentReviewStatus(baseDoc({ reviewDueDate: shift(-365) }), TODAY)
    expect(status.state).toBe('overdue')
    expect(status.daysUntil).toBe(-365)
  })

  it('exactly today is due_soon, not overdue', () => {
    // There is still a working day left in which to do it. Calling it overdue at
    // 00:01 tells somebody they are non-compliant on the day they were going to
    // sort it out.
    const status = documentReviewStatus(baseDoc({ reviewDueDate: TODAY }), TODAY)
    expect(status.state).toBe('due_soon')
    expect(status.daysUntil).toBe(0)
    expect(status.isFinding).toBe(false)
  })

  it('tomorrow is due_soon', () => {
    expect(documentReviewStatus(baseDoc({ reviewDueDate: shift(1) }), TODAY).state).toBe('due_soon')
  })

  it('exactly the window away is INSIDE the window', () => {
    // The exclusive bound is the dangerous off-by-one: a procedure due in exactly
    // a month would read as in date, and a monthly review meeting would never see
    // it until it was late.
    const status = documentReviewStatus(
      baseDoc({ reviewDueDate: shift(DOCUMENT_REVIEW_DUE_SOON_DAYS) }),
      TODAY,
    )
    expect(status.state).toBe('due_soon')
    expect(status.daysUntil).toBe(DOCUMENT_REVIEW_DUE_SOON_DAYS)
  })

  it('one day past the window is current', () => {
    const status = documentReviewStatus(
      baseDoc({ reviewDueDate: shift(DOCUMENT_REVIEW_DUE_SOON_DAYS + 1) }),
      TODAY,
    )
    expect(status.state).toBe('current')
    expect(status.isFinding).toBe(false)
  })

  it('every date falls in exactly one bucket with no gap at the boundary', () => {
    const states = [-2, -1, 0, 1, 29, 30, 31].map(
      (d) => documentReviewStatus(baseDoc({ reviewDueDate: shift(d) }), TODAY).state,
    )
    expect(states).toEqual([
      'overdue',
      'overdue',
      'due_soon',
      'due_soon',
      'due_soon',
      'due_soon',
      'current',
    ])
  })

  it('crosses a month, a year and a leap boundary correctly', () => {
    // Delegated to base.ts's day-number arithmetic rather than reimplemented, so
    // these assert the delegation is intact rather than re-testing base.
    expect(daysBetween('2026-08-31', '2026-09-01')).toBe(1)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2)
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1)

    const status = documentReviewStatus(
      baseDoc({ effectiveDate: '2025-01-01', reviewDueDate: '2026-08-16' }),
      '2026-08-17',
    )
    expect(status.state).toBe('overdue')
    expect(status.daysUntil).toBe(-1)
  })

  it('is unaffected by a daylight-saving transition inside the span', () => {
    const status = documentReviewStatus(
      baseDoc({ effectiveDate: '2026-01-01', reviewDueDate: '2026-04-01' }),
      '2026-03-01',
    )
    expect(status.daysUntil).toBe(31)
  })
})

describe('documentReviewStatus and the lifecycle', () => {
  it('is not_in_force for every status except published', () => {
    for (const status of DOCUMENT_STATUSES) {
      if (status === IN_FORCE_STATUS) continue
      const result = documentReviewStatus(baseDoc({ status, reviewDueDate: shift(-500) }), TODAY)
      expect(result.state).toBe('not_in_force')
      // The important half: an unreviewed DRAFT is not a compliance finding. A
      // register that counted drafts would report findings nobody can clear,
      // which teaches people to ignore the number.
      expect(result.isFinding).toBe(false)
    }
  })

  it('a superseded document long past its review date is not a finding', () => {
    // Its successor carries the obligation. Counting the retired version would
    // double-count every revision the org has ever made.
    const status = documentReviewStatus(
      baseDoc({ status: 'superseded', reviewDueDate: shift(-1000) }),
      TODAY,
    )
    expect(status.state).toBe('not_in_force')
    expect(status.isFinding).toBe(false)
  })

  it('is not_yet_effective when the effective date is in the future', () => {
    const status = documentReviewStatus(
      baseDoc({ effectiveDate: shift(10), reviewDueDate: shift(-5) }),
      TODAY,
    )
    expect(status.state).toBe('not_yet_effective')
    expect(status.isFinding).toBe(false)
  })

  it('is in force on the day it takes effect, not the day after', () => {
    const status = documentReviewStatus(
      baseDoc({ effectiveDate: TODAY, reviewDueDate: shift(-5) }),
      TODAY,
    )
    expect(status.state).toBe('overdue')
  })

  it('treats an UNREADABLE effective date as in force, not as pending', () => {
    // Every ambiguity in this function resolves toward being a finding. A record
    // whose effective date is rubbish is a record whose compliance cannot be
    // established, and the honest response to that is scrutiny.
    const status = documentReviewStatus(
      baseDoc({ effectiveDate: '2026-02-30' as never, reviewDueDate: shift(-5) }),
      TODAY,
    )
    expect(status.state).toBe('overdue')
    expect(status.isFinding).toBe(true)
  })

  it('treats a missing effective date as in force', () => {
    const status = documentReviewStatus(
      baseDoc({ effectiveDate: null, reviewDueDate: shift(-5) }),
      TODAY,
    )
    expect(status.state).toBe('overdue')
  })

  it('isDocumentInForce agrees with the state', () => {
    expect(isDocumentInForce(baseDoc(), TODAY)).toBe(true)
    expect(isDocumentInForce(baseDoc({ status: 'draft' }), TODAY)).toBe(false)
    expect(isDocumentInForce(baseDoc({ effectiveDate: shift(5) }), TODAY)).toBe(false)
  })
})

describe('documentReviewStatus with no scheduled date', () => {
  it('an in-force document with no review or expiry date IS a finding', () => {
    // The most important asymmetry in the module. A blank date is not compliance
    // — nothing will ever tell anybody to look at the document — so it must not
    // read as clean. The reference flagged only a review date in the PAST, which
    // meant a document with no date at all was never flagged at all.
    const status = documentReviewStatus(
      baseDoc({ reviewDueDate: null, expiryDate: null }),
      TODAY,
    )
    expect(status.state).toBe('not_scheduled')
    expect(status.basis).toBe('none')
    expect(status.daysUntil).toBeNull()
    expect(status.isFinding).toBe(true)
  })

  it('an unparseable review date is not_scheduled rather than assumed', () => {
    const status = documentReviewStatus(
      baseDoc({ reviewDueDate: '2026-13-01' as never, expiryDate: null }),
      TODAY,
    )
    expect(status.state).toBe('not_scheduled')
    expect(status.isFinding).toBe(true)
  })

  it('an empty-string review date is not_scheduled, not overdue', () => {
    // A stored '' compares as less than any real date, so a naive string compare
    // would report every blank as overdue and fill the register with red rows
    // nobody can clear.
    const status = documentReviewStatus(
      baseDoc({ reviewDueDate: '' as never, expiryDate: null }),
      TODAY,
    )
    expect(status.state).toBe('not_scheduled')
  })

  it('a draft with no review date is still not a finding', () => {
    const status = documentReviewStatus(
      baseDoc({ status: 'draft', reviewDueDate: null }),
      TODAY,
    )
    expect(status.isFinding).toBe(false)
  })
})

describe('documentReviewStatus collapses the review and expiry clocks', () => {
  it('uses the expiry date when it falls first', () => {
    const status = documentReviewStatus(
      baseDoc({
        documentType: 'Permit',
        reviewDueDate: shift(100),
        expiryDate: shift(5),
      }),
      TODAY,
    )
    expect(status.basis).toBe('expiry')
    expect(status.date).toBe(shift(5))
    expect(status.state).toBe('due_soon')
  })

  it('uses the review date when it falls first', () => {
    const status = documentReviewStatus(
      baseDoc({ documentType: 'Permit', reviewDueDate: shift(5), expiryDate: shift(100) }),
      TODAY,
    )
    expect(status.basis).toBe('review')
    expect(status.date).toBe(shift(5))
  })

  it('prefers the review date when the two are the same day', () => {
    // Arbitrary but pinned: a caller rendering `basis` must get a stable answer,
    // and "review" is the less alarming of two equally true labels.
    const status = documentReviewStatus(
      baseDoc({ documentType: 'Permit', reviewDueDate: shift(9), expiryDate: shift(9) }),
      TODAY,
    )
    expect(status.basis).toBe('review')
  })

  it('an expired permit is overdue even though its review date is in the future', () => {
    const status = documentReviewStatus(
      baseDoc({ documentType: 'Permit', reviewDueDate: shift(300), expiryDate: shift(-1) }),
      TODAY,
    )
    expect(status.state).toBe('overdue')
    expect(status.basis).toBe('expiry')
    expect(status.isFinding).toBe(true)
  })

  it('falls back to expiry when the review date is unreadable', () => {
    const status = documentReviewStatus(
      baseDoc({
        documentType: 'Certificate',
        reviewDueDate: 'soon' as never,
        expiryDate: shift(-3),
      }),
      TODAY,
    )
    expect(status.basis).toBe('expiry')
    expect(status.state).toBe('overdue')
  })
})

describe('documentReviewStatus refuses a malformed today', () => {
  it('throws rather than reporting a reassuring answer', () => {
    // Reporting the whole register as in date because a clock handed us rubbish
    // is the failure this module exists to prevent, so it is loud.
    expect(() => documentReviewStatus(baseDoc(), 'not-a-date')).toThrow(TypeError)
    expect(() => documentReviewStatus(baseDoc(), '2026-02-30')).toThrow(TypeError)
    expect(() => documentReviewStatus(baseDoc(), '' as never)).toThrow(TypeError)
  })
})

describe('review state ranking', () => {
  it('ranks worst first, with not_scheduled below the known failures', () => {
    // Mirrors DUE_LEVELS in equipment.ts: a known failure against a known date
    // outranks a gap in the record, but a gap still outranks anything healthy.
    expect(DOCUMENT_REVIEW_RANK['overdue']).toBeLessThan(DOCUMENT_REVIEW_RANK['due_soon'])
    expect(DOCUMENT_REVIEW_RANK['due_soon']).toBeLessThan(DOCUMENT_REVIEW_RANK['not_scheduled'])
    expect(DOCUMENT_REVIEW_RANK['not_scheduled']).toBeLessThan(DOCUMENT_REVIEW_RANK['current'])
    expect(DOCUMENT_REVIEW_RANK['current']).toBeLessThan(
      DOCUMENT_REVIEW_RANK['not_yet_effective'],
    )
  })

  it('gives every state a distinct rank and a label', () => {
    const ranks = DOCUMENT_REVIEW_STATES.map((s) => DOCUMENT_REVIEW_RANK[s])
    expect(new Set(ranks).size).toBe(DOCUMENT_REVIEW_STATES.length)
    for (const state of DOCUMENT_REVIEW_STATES) {
      expect(DOCUMENT_REVIEW_LABELS[state]).toBeTruthy()
    }
  })

  it('worstReviewState picks the worst of a set', () => {
    expect(worstReviewState(['current', 'overdue', 'due_soon'])).toBe('overdue')
    expect(worstReviewState(['current', 'not_scheduled'])).toBe('not_scheduled')
  })

  it('worstReviewState is not_in_force for an empty set', () => {
    expect(worstReviewState([])).toBe('not_in_force')
  })

  it('isReviewFinding is the flag from the full status', () => {
    expect(isReviewFinding(baseDoc({ reviewDueDate: shift(-1) }), TODAY)).toBe(true)
    expect(isReviewFinding(baseDoc({ reviewDueDate: shift(90) }), TODAY)).toBe(false)
  })
})

// ── Approval, read out of the stage history ──────────────────────────────────

const approvalHistory = [
  { from: 'draft', to: 'in_review', at: '2026-02-01T09:00:00.000Z', by: 'author_1', reason: null },
  { from: 'in_review', to: 'approved', at: '2026-03-01T09:00:00.000Z', by: 'boss_1', reason: null },
  { from: 'approved', to: 'published', at: '2026-04-01T09:00:00.000Z', by: 'boss_1', reason: null },
]

describe('currentApproval', () => {
  it('reads the approver and date out of the stage history', () => {
    const doc = baseDoc({ status: 'published', stageHistory: approvalHistory })
    expect(currentApproval(DOCUMENT_SCHEMA, doc)).toEqual({
      by: 'boss_1',
      at: '2026-03-01T09:00:00.000Z',
    })
  })

  it('is null for a document that has never reached approval', () => {
    const doc = baseDoc({
      status: 'in_review',
      stageHistory: [approvalHistory[0]!],
    })
    expect(currentApproval(DOCUMENT_SCHEMA, doc)).toBeNull()
  })

  it('is null for a draft with no history at all', () => {
    expect(currentApproval(DOCUMENT_SCHEMA, baseDoc({ status: 'draft', stageHistory: [] }))).toBeNull()
  })

  it('rework VOIDS the approval, with no reset logic to forget', () => {
    // The reason approval is not a stored field. Sending a document back to draft
    // makes it unapproved automatically, because the answer is derived from where
    // the record is now rather than from a flag somebody has to remember to clear.
    const doc = baseDoc({
      status: 'draft',
      stageHistory: [
        ...approvalHistory,
        {
          from: 'published',
          to: 'draft',
          at: '2026-05-01T09:00:00.000Z',
          by: 'boss_1',
          reason: 'Scaffold section is wrong',
        },
      ],
    })
    expect(currentApproval(DOCUMENT_SCHEMA, doc)).toBeNull()
  })

  it('reports the SECOND approval after a rework and re-approval', () => {
    const doc = baseDoc({
      status: 'approved',
      stageHistory: [
        ...approvalHistory,
        { from: 'published', to: 'draft', at: '2026-05-01T09:00:00.000Z', by: 'boss_1', reason: 'x' },
        { from: 'draft', to: 'in_review', at: '2026-06-01T09:00:00.000Z', by: 'author_1', reason: null },
        { from: 'in_review', to: 'approved', at: '2026-07-01T09:00:00.000Z', by: 'boss_2', reason: null },
      ],
    })
    expect(currentApproval(DOCUMENT_SCHEMA, doc)).toEqual({
      by: 'boss_2',
      at: '2026-07-01T09:00:00.000Z',
    })
  })

  it('is null when the record sits in a stage the schema no longer contains', () => {
    const doc = baseDoc({ status: 'archived' as never, stageHistory: approvalHistory })
    expect(currentApproval(DOCUMENT_SCHEMA, doc)).toBeNull()
  })

  it('isSelfApproved reports, rather than refuses, an author signing their own work', () => {
    const bySomeoneElse = baseDoc({ status: 'published', stageHistory: approvalHistory })
    expect(isSelfApproved(DOCUMENT_SCHEMA, bySomeoneElse)).toBe(false)

    const bySelf = baseDoc({
      status: 'published',
      createdBy: 'boss_1',
      stageHistory: approvalHistory,
    })
    expect(isSelfApproved(DOCUMENT_SCHEMA, bySelf)).toBe(true)
  })

  it('isSelfApproved is false when there is no approval at all', () => {
    expect(isSelfApproved(DOCUMENT_SCHEMA, baseDoc({ status: 'draft', stageHistory: [] }))).toBe(
      false,
    )
  })
})

// ── Acknowledgement ─────────────────────────────────────────────────────────

const ack = (userId: string, versionNo: number, day = '2026-06-01T09:00:00.000Z') => ({
  userId,
  acknowledgedAt: day,
  versionNo,
})

describe('acknowledgementState', () => {
  it('splits the audience into read and outstanding', () => {
    const state = acknowledgementState({
      versionNo: 2,
      requiredAcknowledgerIds: ['u1', 'u2', 'u3'],
      acknowledgements: [ack('u1', 2), ack('u3', 2)],
    })
    expect(state.acknowledged).toEqual(['u1', 'u3'])
    expect(state.outstanding).toEqual(['u2'])
    expect(state.complete).toBe(false)
    expect(state.coverage).toBeCloseTo(2 / 3)
  })

  it('is complete when everybody required has read it', () => {
    const state = acknowledgementState({
      versionNo: 1,
      requiredAcknowledgerIds: ['u1', 'u2'],
      acknowledgements: [ack('u1', 1), ack('u2', 1)],
    })
    expect(state.complete).toBe(true)
    expect(state.coverage).toBe(1)
  })

  it('reports coverage as NULL when nobody is required, not as 1', () => {
    // "100% acknowledged" for a document nobody was asked to read is a claim
    // about compliance drawn from an empty set. A dashboard showing it green is
    // lying by arithmetic.
    const state = acknowledgementState({
      versionNo: 1,
      requiredAcknowledgerIds: [],
      acknowledgements: [],
    })
    expect(state.coverage).toBeNull()
    expect(state.hasAudience).toBe(false)
  })

  it('IGNORES an acknowledgement stamped with another version', () => {
    // The central guarantee. An entry copied across a revision counts for
    // nothing: the successor reports as unread by that person, which is true.
    const state = acknowledgementState({
      versionNo: 3,
      requiredAcknowledgerIds: ['u1', 'u2'],
      acknowledgements: [ack('u1', 2), ack('u2', 2)],
    })
    expect(state.acknowledged).toEqual([])
    expect(state.outstanding).toEqual(['u1', 'u2'])
    expect(state.complete).toBe(false)
    expect(state.coverage).toBe(0)
  })

  it('SURFACES the stale entries rather than filtering them away silently', () => {
    // If they are there, something copied acknowledgements across a revision and
    // somebody needs to know. Dropping them quietly would hide the corruption.
    const state = acknowledgementState({
      versionNo: 3,
      requiredAcknowledgerIds: ['u1'],
      acknowledgements: [ack('u1', 2), ack('u1', 3)],
    })
    expect(state.stale).toEqual([ack('u1', 2)])
    expect(state.acknowledged).toEqual(['u1'])
  })

  it('keeps a volunteer who read it without being asked', () => {
    const state = acknowledgementState({
      versionNo: 1,
      requiredAcknowledgerIds: ['u1'],
      acknowledgements: [ack('u1', 1), ack('u9', 1)],
    })
    expect(state.volunteered).toEqual(['u9'])
    expect(state.complete).toBe(true)
  })

  it('does not double-count a duplicated required id', () => {
    const state = acknowledgementState({
      versionNo: 1,
      requiredAcknowledgerIds: ['u1', 'u1', 'u2'],
      acknowledgements: [ack('u1', 1)],
    })
    expect(state.required).toEqual(['u1', 'u2'])
    expect(state.coverage).toBeCloseTo(0.5)
  })

  it('does not double-count a person who acknowledged twice', () => {
    const state = acknowledgementState({
      versionNo: 1,
      requiredAcknowledgerIds: ['u1', 'u2'],
      acknowledgements: [ack('u1', 1, '2026-06-01T09:00:00.000Z'), ack('u1', 1, '2026-06-02T09:00:00.000Z')],
    })
    expect(state.acknowledged).toEqual(['u1'])
    expect(state.coverage).toBeCloseTo(0.5)
  })
})

describe('refuseAcknowledgement', () => {
  it('permits an in-force document not yet acknowledged', () => {
    expect(refuseAcknowledgement(baseDoc(), 'u1', TODAY)).toBeNull()
  })

  it('refuses a draft — there is nothing settled to acknowledge', () => {
    expect(refuseAcknowledgement(baseDoc({ status: 'draft' }), 'u1', TODAY)).toBe('not_in_force')
  })

  it('refuses a document that has not taken effect yet', () => {
    const doc = baseDoc({ effectiveDate: shift(10) })
    expect(refuseAcknowledgement(doc, 'u1', TODAY)).toBe('not_in_force')
  })

  it('refuses a superseded version', () => {
    expect(refuseAcknowledgement(baseDoc({ status: 'superseded' }), 'u1', TODAY)).toBe(
      'not_in_force',
    )
  })

  it('refuses a second acknowledgement of the same version', () => {
    const doc = baseDoc({ acknowledgements: [ack('u1', 2)] })
    expect(refuseAcknowledgement(doc, 'u1', TODAY)).toBe('already_acknowledged')
  })

  it('permits somebody whose only acknowledgement was of an EARLIER version', () => {
    // The whole point of versioning: they read version 2, this is version 3, so
    // they have to read it again.
    const doc = baseDoc({ versionNo: 3, acknowledgements: [ack('u1', 2)] })
    expect(refuseAcknowledgement(doc, 'u1', TODAY)).toBeNull()
  })

  it('refuses an unattributable acknowledgement', () => {
    expect(refuseAcknowledgement(baseDoc(), '', TODAY)).toBe('no_user')
    expect(refuseAcknowledgement(baseDoc(), '   ', TODAY)).toBe('no_user')
  })

  it('has a message for every refusal', () => {
    for (const code of ['not_in_force', 'already_acknowledged', 'no_user'] as const) {
      expect(ACKNOWLEDGEMENT_REFUSAL_MESSAGES[code]).toBeTruthy()
    }
  })
})

describe('recordAcknowledgement', () => {
  const NOW = '2026-08-17T10:30:00.000Z'

  it('appends an entry stamped with the current version', () => {
    const result = recordAcknowledgement(baseDoc(), 'u1', NOW, TODAY)
    expect(result).toEqual([{ userId: 'u1', acknowledgedAt: NOW, versionNo: 2 }])
  })

  it('leaves existing entries untouched — the log is append-only', () => {
    const existing = [ack('u9', 2)]
    const result = recordAcknowledgement(baseDoc({ acknowledgements: existing }), 'u1', NOW, TODAY)
    expect(result).toHaveLength(2)
    expect(result[0]).toEqual(existing[0])
  })

  it('does not mutate the document’s array', () => {
    const doc = baseDoc({ acknowledgements: [ack('u9', 2)] })
    recordAcknowledgement(doc, 'u1', NOW, TODAY)
    expect(doc.acknowledgements).toHaveLength(1)
  })

  it('throws on a refused acknowledgement rather than silently doing nothing', () => {
    // Reaching here with a refusal is a programming error —
    // refuseAcknowledgement is the check — and a silent no-op would report
    // success to somebody who has not signed anything.
    expect(() => recordAcknowledgement(baseDoc({ status: 'draft' }), 'u1', NOW, TODAY)).toThrow()
    const doc = baseDoc({ acknowledgements: [ack('u1', 2)] })
    expect(() => recordAcknowledgement(doc, 'u1', NOW, TODAY)).toThrow(/already_acknowledged/)
  })

  it('completes the audience when the last person signs', () => {
    const doc = baseDoc({
      requiredAcknowledgerIds: ['u1', 'u2'],
      acknowledgements: [ack('u2', 2)],
    })
    const acknowledgements = recordAcknowledgement(doc, 'u1', NOW, TODAY)
    const state = acknowledgementState({ ...doc, acknowledgements })
    expect(state.complete).toBe(true)
    expect(state.coverage).toBe(1)
  })
})

// ── Versioning and supersession ─────────────────────────────────────────────

describe('refuseRevision', () => {
  it('permits revising a document that is in force', () => {
    expect(refuseRevision(baseDoc())).toBeNull()
  })

  it('refuses revising a draft — change it in place instead', () => {
    expect(refuseRevision(baseDoc({ status: 'draft' }))).toBe('not_published')
  })

  it('refuses revising an approved-but-unpublished version', () => {
    // Nobody is working to it, so there is nothing to preserve. Sending it back
    // to draft is the right move — and `approved → superseded` would skip
    // `published` anyway, which the stage machine refuses.
    expect(refuseRevision(baseDoc({ status: 'approved' }))).toBe('not_published')
    expect(refuseTransition(DOCUMENT_SCHEMA, 'approved', 'superseded', null)).toBe('skips_forward')
  })

  it('refuses revising a version that has already been replaced', () => {
    expect(refuseRevision(baseDoc({ status: 'superseded' }))).toBe('already_superseded')
    expect(refuseRevision(baseDoc({ supersededByDocumentId: 'DOC-2' }))).toBe(
      'already_superseded',
    )
  })

  it('refuses a SECOND open revision of the same version', () => {
    // Two competing successors is how a register publishes the wrong text.
    const open = [{ status: 'draft' as const, deletedAt: null }]
    expect(refuseRevision(baseDoc(), open)).toBe('revision_in_progress')
  })

  it('permits a new revision when the previous attempt was withdrawn', () => {
    const withdrawn = [{ status: 'draft' as const, deletedAt: '2026-07-01T00:00:00.000Z' }]
    expect(refuseRevision(baseDoc(), withdrawn)).toBeNull()
  })

  it('has a message for every refusal', () => {
    for (const code of ['not_published', 'already_superseded', 'revision_in_progress'] as const) {
      expect(REVISION_REFUSAL_MESSAGES[code]).toBeTruthy()
    }
  })
})

describe('successorVersion', () => {
  const NOW = '2026-08-17T10:30:00.000Z'
  const predecessor = baseDoc({
    versionNo: 2,
    versionLabel: '2',
    requiredAcknowledgerIds: ['u1', 'u2', 'u3'],
    acknowledgements: [ack('u1', 2), ack('u2', 2), ack('u3', 2)],
    stageHistory: approvalHistory,
  })

  const successor = successorVersion(
    predecessor,
    { versionLabel: '3', effectiveDate: shift(30), reviewDueDate: shift(395) },
    4,
    'DOC-SITE_A-2026-BBBBBBBB',
    NOW,
  )

  // ── The test this module exists for ────────────────────────────────────────
  it('carries NO acknowledgements forward', () => {
    // The text changed, so a signature against the old text says nothing about
    // the new one. Inheriting them would report a procedure as fully read by a
    // workforce that has never seen it.
    expect(successor.acknowledgements).toEqual([])
  })

  it('reports the successor as completely unread', () => {
    const state = acknowledgementState(successor)
    expect(state.outstanding).toEqual(['u1', 'u2', 'u3'])
    expect(state.coverage).toBe(0)
    expect(state.complete).toBe(false)
  })

  it('leaves the predecessor’s acknowledgements intact', () => {
    // Superseding must not silently rewrite what people acknowledged. Those
    // three signatures are the evidence that version 2's instructions were read
    // while they applied.
    expect(predecessor.acknowledgements).toHaveLength(3)
    expect(acknowledgementState(predecessor).complete).toBe(true)
  })

  it('carries the AUDIENCE forward — the obligation, not its discharge', () => {
    expect(successor.requiredAcknowledgerIds).toEqual(['u1', 'u2', 'u3'])
  })

  it('increments the version number by exactly one', () => {
    expect(successor.versionNo).toBe(3)
  })

  it('keeps the lineage id, so the chain can be found', () => {
    expect(successor.lineageId).toBe(predecessor.lineageId)
  })

  it('points back at the version it revises', () => {
    expect(successor.supersedesDocumentId).toBe(predecessor.id)
    expect(successor.supersededByDocumentId).toBeNull()
  })

  it('starts as a DRAFT with an empty history — so it is unapproved', () => {
    // Inheriting `published` would put unreviewed text into force the moment it
    // was typed. And because approval is derived from the history, an empty
    // history means unapproved by construction rather than by remembering to
    // blank a field.
    expect(successor.status).toBe('draft')
    expect(successor.stageHistory).toEqual([])
    expect(successor.stageEnteredAt).toBe(NOW)
    expect(currentApproval(DOCUMENT_SCHEMA, successor)).toBeNull()
  })

  it('takes the SCHEMA VERSION in force now, not the predecessor’s', () => {
    // The predecessor keeps its pinned version and goes on rendering as
    // captured; the successor is a new statement made under today's rules.
    expect(predecessor.schemaVersion).toBe(1)
    expect(successor.schemaVersion).toBe(4)
  })

  it('takes the new version label and dates from the revision', () => {
    expect(successor.versionLabel).toBe('3')
    expect(successor.effectiveDate).toBe(shift(30))
    expect(successor.reviewDueDate).toBe(shift(395))
  })

  it('carries identity, placement and type forward unchanged', () => {
    expect(successor.documentNumber).toBe(predecessor.documentNumber)
    expect(successor.documentType).toBe(predecessor.documentType)
    expect(successor.siteId).toBe(predecessor.siteId)
    expect(successor.region).toBe(predecessor.region)
    expect(successor.entity).toBe(predecessor.entity)
    expect(successor.ownerUserId).toBe(predecessor.ownerUserId)
  })

  it('carries the SDS detail forward, because the chemical has not changed', () => {
    const sds = baseDoc({
      documentType: SDS_DOCUMENT_TYPE,
      sdsProductName: 'Acetone',
      sdsSupplier: 'ChemCo',
      sdsCasNumber: '67-64-1',
      sdsSignalWord: 'Danger',
      sdsHazardClasses: ['Flammable liquid'],
      sdsRevisionDate: '2025-11-02',
    })
    const next = successorVersion(sds, { versionLabel: '2' }, 1, 'DOC-X', NOW)
    expect(next.sdsCasNumber).toBe('67-64-1')
    expect(next.sdsHazardClasses).toEqual(['Flammable liquid'])
    expect(next.sdsRevisionDate).toBe('2025-11-02')
  })

  it('clears dates the revision does not restate rather than inheriting them', () => {
    // Inheriting the predecessor's review date would silently give version 3 a
    // deadline set for version 2 — and, worse, one that may already be in the
    // past, so a brand new draft would arrive overdue.
    const next = successorVersion(predecessor, { versionLabel: '3' }, 1, 'DOC-X', NOW)
    expect(next.effectiveDate).toBeNull()
    expect(next.reviewDueDate).toBeNull()
  })

  it('produces a record the validator accepts once its dates are supplied', () => {
    expect(validateDocument(successor)).toEqual([])
  })
})

describe('predecessorRetirement', () => {
  it('marks the predecessor superseded and names its successor', () => {
    expect(predecessorRetirement('DOC-2')).toEqual({
      status: 'superseded',
      supersededByDocumentId: 'DOC-2',
    })
  })

  it('touches nothing else — the acknowledgements must survive retirement', () => {
    // Returning only these two fields is what stops a caller merging a whole
    // record and clobbering the evidence that the old version was read.
    expect(Object.keys(predecessorRetirement('DOC-2')).sort()).toEqual([
      'status',
      'supersededByDocumentId',
    ])
  })

  it('is a legal one-step forward transition from published', () => {
    // Retirement happens at PUBLICATION of the successor, not when the revision
    // is started — so the predecessor is still `published` at that moment and the
    // move is a legal single step.
    expect(refuseTransition(DOCUMENT_SCHEMA, IN_FORCE_STATUS, 'superseded', null)).toBeNull()
  })

  it('the retirement patch and the stage transition agree on the status', () => {
    const doc = baseDoc({ stageHistory: approvalHistory })
    const patch = applyTransition(doc, DOCUMENT_SCHEMA, 'superseded', 'boss_1', '2026-08-17T00:00:00.000Z')
    expect(patch.status).toBe(predecessorRetirement('DOC-2').status)
  })
})

// ── Lineage integrity ───────────────────────────────────────────────────────

const version = (no: number, over: Partial<ControlledDocument> = {}) =>
  baseDoc({
    id: `DOC-V${no}`,
    ref: `DOC-V${no}`,
    versionNo: no,
    versionLabel: String(no),
    status: 'superseded',
    supersedesDocumentId: no > 1 ? `DOC-V${no - 1}` : null,
    supersededByDocumentId: `DOC-V${no + 1}`,
    ...over,
  })

describe('lineageProblems', () => {
  const healthy = [
    version(1),
    version(2),
    version(3, { status: 'published', supersededByDocumentId: null }),
  ]

  it('finds nothing wrong with a healthy chain', () => {
    expect(lineageProblems(healthy)).toEqual([])
  })

  it('is empty for an empty or fully withdrawn chain', () => {
    expect(lineageProblems([])).toEqual([])
    expect(lineageProblems([version(1, { deletedAt: '2026-01-01T00:00:00.000Z' })])).toEqual([])
  })

  it('catches two versions in force at once', () => {
    // Two authoritative copies of one procedure means nobody at the sharp end can
    // tell which instructions apply.
    const broken = [
      version(1, { status: 'published', supersededByDocumentId: null }),
      version(2, { status: 'published', supersededByDocumentId: null }),
    ]
    expect(lineageProblems(broken).map((p) => p.code)).toContain('multiple_in_force')
  })

  it('catches a duplicated version number', () => {
    const broken = [
      version(1),
      version(2, { id: 'DOC-V2a', ref: 'DOC-V2a' }),
      version(2, { id: 'DOC-V2b', ref: 'DOC-V2b' }),
    ]
    expect(lineageProblems(broken).map((p) => p.code)).toContain('duplicate_version_no')
  })

  it('catches a gap in the sequence', () => {
    const broken = [version(1), version(3, { status: 'published', supersededByDocumentId: null })]
    expect(lineageProblems(broken).map((p) => p.code)).toContain('version_gap')
  })

  it('does not report a gap for a chain that legitimately starts above 1', () => {
    // An imported register whose earliest surviving version is 4 is not a gap —
    // there is simply nothing before it in the system.
    const imported = [version(4), version(5, { status: 'published', supersededByDocumentId: null })]
    expect(lineageProblems(imported).map((p) => p.code)).not.toContain('version_gap')
  })

  it('catches a chain whose links do not follow', () => {
    const broken = [
      version(1),
      version(2),
      version(3, {
        status: 'published',
        supersededByDocumentId: null,
        supersedesDocumentId: 'DOC-V1',
      }),
    ]
    expect(lineageProblems(broken).map((p) => p.code)).toContain('broken_chain')
  })

  it('catches acknowledgements inherited across a revision', () => {
    const broken = [
      version(1),
      version(2, {
        status: 'published',
        supersededByDocumentId: null,
        acknowledgements: [ack('u1', 1)],
      }),
    ]
    const problems = lineageProblems(broken)
    expect(problems.map((p) => p.code)).toContain('inherited_acknowledgements')
    expect(problems.find((p) => p.code === 'inherited_acknowledgements')?.message).toMatch(
      /count for nothing/,
    )
  })

  it('refuses to say anything else once the lineage ids disagree', () => {
    // Nothing below can be trusted, so reporting a version gap as well would send
    // somebody to fix the wrong thing.
    const mixed = [version(1), version(2, { lineageId: 'lin_other' })]
    const problems = lineageProblems(mixed)
    expect(problems).toHaveLength(1)
    expect(problems[0]?.code).toBe('mixed_lineage')
  })

  it('every problem carries a message somebody could act on', () => {
    const broken = [
      version(1, { status: 'published', supersededByDocumentId: null }),
      version(2, { status: 'published', supersededByDocumentId: null }),
    ]
    for (const problem of lineageProblems(broken)) {
      expect(problem.message.length).toBeGreaterThan(20)
    }
  })
})

describe('reading a version chain', () => {
  const chain = [
    version(1),
    version(3, { status: 'published', supersededByDocumentId: null }),
    version(2),
  ]

  it('orders newest first', () => {
    expect(versionsNewestFirst(chain).map((v) => v.versionNo)).toEqual([3, 2, 1])
  })

  it('does not mutate the input', () => {
    versionsNewestFirst(chain)
    expect(chain.map((v) => v.versionNo)).toEqual([1, 3, 2])
  })

  it('finds the version in force', () => {
    expect(currentVersion(chain)?.versionNo).toBe(3)
  })

  it('reports no current version when a chain is mid-revision', () => {
    // A register with only drafts and superseded versions genuinely has no
    // current copy, and saying so is more useful than returning the newest draft.
    const midRevision = [version(1), version(2, { status: 'draft', supersededByDocumentId: null })]
    expect(currentVersion(midRevision)).toBeNull()
  })

  it('ignores a withdrawn version when picking the current one', () => {
    const withWithdrawn = [
      version(2, { status: 'published', supersededByDocumentId: null }),
      version(3, {
        status: 'published',
        supersededByDocumentId: null,
        deletedAt: '2026-07-01T00:00:00.000Z',
      }),
    ]
    expect(currentVersion(withWithdrawn)?.versionNo).toBe(2)
  })
})

// ── The full revision lifecycle, end to end ──────────────────────────────────

describe('a revision through the stage machine', () => {
  it('walks draft → in_review → approved → published one stage at a time', () => {
    const stages = ['in_review', 'approved', 'published'] as const
    let record = baseDoc({ status: 'draft', stageHistory: [] })

    for (const [i, to] of stages.entries()) {
      expect(refuseTransition(DOCUMENT_SCHEMA, record.status, to, null)).toBeNull()
      const patch = applyTransition(
        record,
        DOCUMENT_SCHEMA,
        to,
        'boss_1',
        `2026-0${i + 2}-01T09:00:00.000Z`,
      )
      // `applyTransition` types its status as `string`, since it serves every
      // module. Re-narrowing here rather than casting also asserts the shared
      // machine put the record where this module thinks it did.
      expect(patch.status).toBe(to)
      record = baseDoc({ ...record, ...patch, status: to })
    }

    expect(record.status).toBe('published')
    expect(record.stageHistory).toHaveLength(3)
    expect(currentApproval(DOCUMENT_SCHEMA, record)?.by).toBe('boss_1')
  })

  it('refuses to publish a draft without reviewing and approving it', () => {
    // "We issued it" and "we reviewed it, approved it and then issued it" are
    // different claims, and only one is defensible. The reference allowed any
    // status to move to any other, so the two looked identical.
    expect(refuseTransition(DOCUMENT_SCHEMA, 'draft', 'published', null)).toBe('skips_forward')
    expect(refuseTransition(DOCUMENT_SCHEMA, 'draft', 'superseded', null)).toBe('skips_forward')
  })

  it('requires a reason to send a document back for rework', () => {
    expect(refuseTransition(DOCUMENT_SCHEMA, 'published', 'draft', null)).toBe('reason_required')
    expect(refuseTransition(DOCUMENT_SCHEMA, 'published', 'draft', '  ')).toBe('reason_required')
    expect(
      refuseTransition(DOCUMENT_SCHEMA, 'published', 'draft', 'Scaffold section is wrong'),
    ).toBeNull()
  })

  it('offers one stage forward and every stage backward', () => {
    expect(allowedTransitions(DOCUMENT_SCHEMA, 'approved')).toEqual([
      'draft',
      'in_review',
      'published',
    ])
    expect(allowedTransitions(DOCUMENT_SCHEMA, 'superseded')).toEqual([
      'draft',
      'in_review',
      'approved',
      'published',
    ])
  })

  it('a published version becomes a non-finding the moment it is superseded', () => {
    const overdue = baseDoc({ reviewDueDate: shift(-40) })
    expect(documentReviewStatus(overdue, TODAY).isFinding).toBe(true)

    const retired = baseDoc({ ...overdue, ...predecessorRetirement('DOC-2') })
    expect(documentReviewStatus(retired, TODAY).isFinding).toBe(false)
  })
})

// ── References and ids ───────────────────────────────────────────────────────

describe('documentRef', () => {
  const numbering = DOCUMENT_SCHEMA.granularity.numbering
  const fixedRandom = () => 0.5

  it('includes the prefix, the site and the site’s year', () => {
    const ref = documentRef(numbering, 'site_a', '2026-08-17', 1_700_000_000_000, fixedRandom)
    expect(ref.startsWith('DOC-SITE_A-2026-')).toBe(true)
  })

  it('takes the year from the SITE’s date, not the server’s', () => {
    // A document created at 23:30 in Asia/Kolkata on 31 December belongs to the
    // year the site is in, not the year UTC has rolled into.
    const ref = documentRef(numbering, 'site_a', '2026-12-31', 1_700_000_000_000, fixedRandom)
    expect(ref).toContain('-2026-')
  })

  it('omits the site when numbering is org-scoped', () => {
    const ref = documentRef(
      { prefix: 'DOC', scope: 'org', reset: 'never' },
      'site_a',
      '2026-08-17',
      1_700_000_000_000,
      fixedRandom,
    )
    expect(ref).not.toContain('SITE_A')
    expect(ref).not.toContain('2026')
  })

  it('produces distinct references for two documents created in the same millisecond', () => {
    let n = 0
    const varying = () => (n++ % 36) / 36
    const a = documentRef(numbering, 'site_a', '2026-08-17', 1_700_000_000_000, varying)
    const b = documentRef(numbering, 'site_a', '2026-08-17', 1_700_000_000_000, varying)
    expect(a).not.toBe(b)
  })

  it('produces a usable Firestore document id', () => {
    const ref = documentRef(numbering, 'site_a', '2026-08-17', 1_700_000_000_000, fixedRandom)
    expect(isUsableDocumentId(ref)).toBe(true)
  })

  it('newLineageId is distinct per call', () => {
    let n = 0
    const varying = () => (n++ % 36) / 36
    expect(newLineageId(1_700_000_000_000, varying)).not.toBe(
      newLineageId(1_700_000_000_000, varying),
    )
  })
})

describe('isUsableDocumentId', () => {
  it('accepts an ordinary document number', () => {
    expect(isUsableDocumentId('HSE-POL-004')).toBe(true)
  })

  it('rejects the ids Firestore itself refuses', () => {
    // Catching these here turns a cryptic write failure into a message beside the
    // field somebody typed it into.
    expect(isUsableDocumentId('HSE/POL/004')).toBe(false)
    expect(isUsableDocumentId('.')).toBe(false)
    expect(isUsableDocumentId('..')).toBe(false)
    expect(isUsableDocumentId('__name__')).toBe(false)
    expect(isUsableDocumentId('')).toBe(false)
    expect(isUsableDocumentId('   ')).toBe(false)
    expect(isUsableDocumentId('x'.repeat(201))).toBe(false)
  })
})

describe('isUsableSourceUrl', () => {
  it('accepts http and https', () => {
    expect(isUsableSourceUrl('https://intranet.example.com/doc.pdf')).toBe(true)
    expect(isUsableSourceUrl('http://intranet.example.com/doc.pdf')).toBe(true)
  })

  it('accepts blank — the link is optional', () => {
    expect(isUsableSourceUrl('')).toBe(true)
    expect(isUsableSourceUrl('   ')).toBe(true)
  })

  it('refuses a scheme that executes', () => {
    // This becomes a link a whole workforce clicks, so a scheme that runs code is
    // not a formatting question.
    expect(isUsableSourceUrl('javascript:alert(1)')).toBe(false)
    expect(isUsableSourceUrl('JavaScript:alert(1)')).toBe(false)
    expect(isUsableSourceUrl('data:text/html,<script>')).toBe(false)
    expect(isUsableSourceUrl('vbscript:x')).toBe(false)
    expect(isUsableSourceUrl('file:///etc/passwd')).toBe(false)
    expect(isUsableSourceUrl('about:blank')).toBe(false)
  })

  it('refuses something that is not a URL at all', () => {
    expect(isUsableSourceUrl('intranet.example.com/doc.pdf')).toBe(false)
    expect(isUsableSourceUrl('see the shared drive')).toBe(false)
  })
})

// ── Cross-field validation ──────────────────────────────────────────────────

describe('validateDocument', () => {
  it('accepts a complete record', () => {
    expect(validateDocument(inputOf())).toEqual([])
  })

  it('requires the identity fields', () => {
    const errors = fields(
      validateDocument(
        inputOf({ title: '', documentNumber: '', ownerUserId: '', versionLabel: '' }),
      ),
    )
    expect(errors).toEqual(
      expect.arrayContaining(['title', 'documentNumber', 'ownerUserId', 'versionLabel']),
    )
  })

  it('explains WHY an owner is required, not just that it is', () => {
    const error = validateDocument(inputOf({ ownerUserId: '' })).find(
      (e) => e.field === 'ownerUserId',
    )
    expect(error?.message).toMatch(/reminder has no addressee/)
  })

  it('requires the placement fields, because scope resolves through them', () => {
    const errors = fields(validateDocument(inputOf({ siteId: '', region: '', entity: '' })))
    expect(errors).toEqual(expect.arrayContaining(['siteId', 'region', 'entity']))
  })

  it('REQUIRES a review date, and says what happens without one', () => {
    const error = validateDocument(inputOf({ reviewDueDate: null })).find(
      (e) => e.field === 'reviewDueDate',
    )
    expect(error?.message).toMatch(/never appears on a review or overdue list/)
  })

  it('rejects a document number that cannot be a record id', () => {
    expect(fields(validateDocument(inputOf({ documentNumber: 'HSE/POL/004' })))).toContain(
      'documentNumber',
    )
  })

  it('rejects a status outside the lifecycle', () => {
    expect(fields(validateDocument(inputOf({ status: 'active' as never })))).toContain('status')
  })

  it('rejects a version number that is not a positive whole number', () => {
    expect(fields(validateDocument(inputOf({ versionNo: 0 })))).toContain('versionNo')
    expect(fields(validateDocument(inputOf({ versionNo: 2.5 })))).toContain('versionNo')
    expect(fields(validateDocument(inputOf({ versionNo: -1 })))).toContain('versionNo')
  })

  it('rejects a date that matches the shape but does not exist', () => {
    expect(fields(validateDocument(inputOf({ reviewDueDate: '2026-02-30' as never })))).toContain(
      'reviewDueDate',
    )
    expect(fields(validateDocument(inputOf({ effectiveDate: '2026-13-01' as never })))).toContain(
      'effectiveDate',
    )
  })

  it('rejects an unsafe source URL', () => {
    expect(fields(validateDocument(inputOf({ sourceUrl: 'javascript:alert(1)' })))).toContain(
      'sourceUrl',
    )
  })

  it('accepts a blank source URL', () => {
    expect(fields(validateDocument(inputOf({ sourceUrl: '' })))).not.toContain('sourceUrl')
  })

  describe('type coherence', () => {
    const sds = (over: Partial<DocumentInput> = {}) =>
      inputOf({
        documentType: SDS_DOCUMENT_TYPE,
        sdsProductName: 'Acetone',
        sdsSupplier: 'ChemCo',
        sdsCasNumber: '67-64-1',
        sdsSignalWord: 'Danger',
        sdsHazardClasses: ['Flammable liquid'],
        sdsRevisionDate: '2025-11-02',
        ...over,
      })

    it('accepts a complete safety data sheet', () => {
      expect(validateDocument(sds())).toEqual([])
    })

    it('refuses SDS fields on a document that is not an SDS', () => {
      // A record assembled by an API client or an import never went through the
      // form, so a policy carrying a CAS number is a record whose type and
      // content disagree — and which one an export believes is a coin toss.
      const errors = fields(
        validateDocument(inputOf({ documentType: 'Policy', sdsCasNumber: '67-64-1' })),
      )
      expect(errors).toContain('sdsCasNumber')
    })

    it('refuses an expiry date on a policy', () => {
      expect(
        fields(validateDocument(inputOf({ documentType: 'Policy', expiryDate: shift(100) }))),
      ).toContain('expiryDate')
    })

    it('REQUIRES an expiry date on a permit and a certificate', () => {
      for (const type of EXPIRING_DOCUMENT_TYPES) {
        const errors = validateDocument(inputOf({ documentType: type, expiryDate: null }))
        expect(fields(errors)).toContain('expiryDate')
      }
    })

    it('accepts a permit with an expiry date', () => {
      expect(
        validateDocument(inputOf({ documentType: 'Permit', expiryDate: shift(200) })),
      ).toEqual([])
    })

    it('rejects a CAS number of the wrong shape', () => {
      expect(fields(validateDocument(sds({ sdsCasNumber: '6764-1' })))).toContain('sdsCasNumber')
      expect(fields(validateDocument(sds({ sdsCasNumber: 'acetone' })))).toContain('sdsCasNumber')
    })

    it('says to leave a CAS number blank rather than guess it', () => {
      const error = validateDocument(sds({ sdsCasNumber: 'acetone' })).find(
        (e) => e.field === 'sdsCasNumber',
      )
      expect(error?.message).toMatch(/wrong chemical/)
    })

    it('accepts a blank CAS number — better absent than invented', () => {
      expect(fields(validateDocument(sds({ sdsCasNumber: '' })))).not.toContain('sdsCasNumber')
    })

    it('stops at the type error when the type itself is unrecognised', () => {
      // Reporting "CAS number does not apply to a GFC" on top of "type is not
      // recognised" would send somebody to fix the wrong field.
      const errors = fields(
        validateDocument(inputOf({ documentType: 'GFC', sdsCasNumber: '67-64-1' })),
      )
      expect(errors).not.toContain('sdsCasNumber')
    })
  })

  describe('date ordering', () => {
    it('rejects a review date before the document takes effect', () => {
      // Otherwise it would be a finding from the day it was issued.
      const errors = validateDocument(
        inputOf({ effectiveDate: shift(10), reviewDueDate: shift(5) }),
      )
      expect(fields(errors)).toContain('reviewDueDate')
    })

    it('rejects an expiry before the document takes effect', () => {
      const errors = validateDocument(
        inputOf({
          documentType: 'Permit',
          effectiveDate: shift(10),
          reviewDueDate: shift(20),
          expiryDate: shift(5),
        }),
      )
      expect(fields(errors)).toContain('expiryDate')
    })

    it('allows a review date on the same day it takes effect', () => {
      const errors = validateDocument(
        inputOf({ effectiveDate: shift(10), reviewDueDate: shift(10) }),
      )
      expect(fields(errors)).not.toContain('reviewDueDate')
    })

    it('allows a supplier revision date BEFORE the effective date', () => {
      // The supplier issued the sheet before we filed it, which is the normal
      // order of events.
      const errors = validateDocument(
        inputOf({
          documentType: SDS_DOCUMENT_TYPE,
          effectiveDate: shift(-10),
          sdsRevisionDate: shift(-400),
        }),
      )
      expect(fields(errors)).not.toContain('sdsRevisionDate')
    })
  })

  describe('supersession bookkeeping', () => {
    it('requires a superseded document to name its successor', () => {
      const errors = validateDocument(
        inputOf({ status: 'superseded', supersededByDocumentId: null }),
      )
      expect(fields(errors)).toContain('supersededByDocumentId')
    })

    it('explains what retiring without a successor does to the register', () => {
      const error = validateDocument(
        inputOf({ status: 'superseded', supersededByDocumentId: null }),
      ).find((e) => e.field === 'supersededByDocumentId')
      expect(error?.message).toMatch(/no current copy/)
    })

    it('refuses a live document that names a successor', () => {
      // Otherwise two versions would be authoritative at once.
      const errors = validateDocument(
        inputOf({ status: 'published', supersededByDocumentId: 'DOC-2' }),
      )
      expect(fields(errors)).toContain('supersededByDocumentId')
    })

    it('accepts a properly retired version', () => {
      expect(
        validateDocument(inputOf({ status: 'superseded', supersededByDocumentId: 'DOC-2' })),
      ).toEqual([])
    })
  })
})

// ── The register view model ─────────────────────────────────────────────────

describe('summariseDocument', () => {
  it('derives the review state and the acknowledgement state together', () => {
    const doc = baseDoc({
      reviewDueDate: shift(-5),
      requiredAcknowledgerIds: ['u1', 'u2'],
      acknowledgements: [ack('u1', 2)],
    })
    const summary = summariseDocument(doc, TODAY)
    expect(summary.review.state).toBe('overdue')
    expect(summary.acknowledgement.outstanding).toEqual(['u2'])
    expect(summary.typeRecognised).toBe(true)
  })

  it('flags a type the register does not recognise', () => {
    // A record whose type nothing recognises is a record whose applicable fields
    // cannot be established, and quietly rendering it as ordinary would hide it.
    const summary = summariseDocument(baseDoc({ documentType: 'GFC' }), TODAY)
    expect(summary.typeRecognised).toBe(false)
  })
})

describe('compareDocumentUrgency', () => {
  const summaryOf = (over: Partial<ControlledDocument>) =>
    summariseDocument(baseDoc(over), TODAY)

  it('puts the worst review state first', () => {
    const rows = [
      summaryOf({ id: 'a', ref: 'a', reviewDueDate: shift(300) }),
      summaryOf({ id: 'b', ref: 'b', reviewDueDate: shift(-5) }),
      summaryOf({ id: 'c', ref: 'c', reviewDueDate: shift(10) }),
    ]
    expect(sortDocumentsByUrgency(rows).map((r) => r.ref)).toEqual(['b', 'c', 'a'])
  })

  it('breaks a tie on outstanding acknowledgements', () => {
    // An in-date procedure nobody has read is a weaker control than one everybody
    // has.
    const read = summaryOf({ id: 'a', ref: 'a', requiredAcknowledgerIds: [] })
    const unread = summaryOf({ id: 'b', ref: 'b', requiredAcknowledgerIds: ['u1', 'u2'] })
    expect(sortDocumentsByUrgency([read, unread]).map((r) => r.ref)).toEqual(['b', 'a'])
  })

  it('breaks the remaining ties on ref, for a total order', () => {
    // Without it the list reorders between renders for rows at the same state,
    // which reads as the data changing when it has not.
    const a = summaryOf({ id: 'a', ref: 'aaa' })
    const b = summaryOf({ id: 'b', ref: 'bbb' })
    expect(compareDocumentUrgency(a, b)).toBeLessThan(0)
    expect(compareDocumentUrgency(b, a)).toBeGreaterThan(0)
    expect(compareDocumentUrgency(a, a)).toBe(0)
  })

  it('does not mutate the input array', () => {
    const rows = [summaryOf({ id: 'a', ref: 'zzz' }), summaryOf({ id: 'b', ref: 'aaa' })]
    sortDocumentsByUrgency(rows)
    expect(rows.map((r) => r.ref)).toEqual(['zzz', 'aaa'])
  })
})

describe('summariseDocumentRegister', () => {
  const rows = [
    summariseDocument(baseDoc({ id: '1', ref: '1', reviewDueDate: shift(-5) }), TODAY),
    summariseDocument(baseDoc({ id: '2', ref: '2', reviewDueDate: null }), TODAY),
    summariseDocument(baseDoc({ id: '3', ref: '3', reviewDueDate: shift(10) }), TODAY),
    summariseDocument(baseDoc({ id: '4', ref: '4', reviewDueDate: shift(300) }), TODAY),
    summariseDocument(baseDoc({ id: '5', ref: '5', status: 'draft' }), TODAY),
    summariseDocument(baseDoc({ id: '6', ref: '6', status: 'in_review' }), TODAY),
    summariseDocument(baseDoc({ id: '7', ref: '7', status: 'superseded' }), TODAY),
  ]
  const stats = summariseDocumentRegister(rows)

  it('counts the findings — overdue AND unscheduled', () => {
    // The headline number. An unscheduled in-force document is as much a control
    // gap as an overdue one, so both count.
    expect(stats.findings).toBe(2)
  })

  it('counts only in-force documents as in force', () => {
    expect(stats.inForce).toBe(4)
  })

  it('counts work in flight', () => {
    expect(stats.inProgress).toBe(2)
  })

  it('accounts for every row across the review states', () => {
    const total = Object.values(stats.byReviewState).reduce((a, b) => a + b, 0)
    expect(total).toBe(rows.length)
    expect(stats.total).toBe(rows.length)
  })

  it('gives every state a bucket, including the empty ones', () => {
    for (const state of DOCUMENT_REVIEW_STATES) {
      expect(stats.byReviewState[state as DocumentReviewState]).toBeGreaterThanOrEqual(0)
    }
  })

  it('counts outstanding acknowledgements only on documents in force', () => {
    const withAudience = [
      summariseDocument(
        baseDoc({ id: 'a', ref: 'a', requiredAcknowledgerIds: ['u1'] }),
        TODAY,
      ),
      summariseDocument(
        baseDoc({ id: 'b', ref: 'b', status: 'draft', requiredAcknowledgerIds: ['u1'] }),
        TODAY,
      ),
    ]
    expect(summariseDocumentRegister(withAudience).acknowledgementOutstanding).toBe(1)
  })

  it('is all zeroes for an empty register', () => {
    const empty = summariseDocumentRegister([])
    expect(empty.total).toBe(0)
    expect(empty.findings).toBe(0)
    expect(empty.inForce).toBe(0)
  })
})

// ── Authority ───────────────────────────────────────────────────────────────

const TARGET: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const OTHER: RecordTarget = { siteId: 'site_z', region: 'South', entity: 'FOFO' }

const principal = (
  assignments: Principal['assignments'],
  uid = 'u1',
): Principal => ({ uid, orgId: 'org_1', assignments })

const admin = principal([{ role: 'admin', scopeId: null }])
const northRegion = principal([{ role: 'region_admin', scopeId: 'North' }])
const siteAdmin = principal([{ role: 'site_admin', scopeId: 'site_a' }])
const employee = principal([{ role: 'employee', scopeId: 'site_a' }])

describe('document authority', () => {
  it('an Admin may do everything', () => {
    expect(canViewDocument(admin, TARGET)).toBe(true)
    expect(canCreateDocument(admin, TARGET)).toBe(true)
    expect(canUpdateDocument(admin, TARGET, TARGET)).toBe(true)
    expect(canWithdrawDocument(admin, TARGET)).toBe(true)
  })

  it('a Site Admin MAY author documents at their own site', () => {
    // Unlike the risk register. Issuing the local procedures and filing the SDS
    // for the chemicals actually held at the site is the job.
    expect(canCreateDocument(siteAdmin, TARGET)).toBe(true)
    expect(canUpdateDocument(siteAdmin, TARGET, TARGET)).toBe(true)
    expect(canApproveDocument(siteAdmin, TARGET)).toBe(true)
    expect(canReviseDocument(siteAdmin, TARGET)).toBe(true)
  })

  it('a Site Admin may NOT withdraw a document', () => {
    // Taking a document off the register takes the record of who acknowledged it
    // too, so it is a decision for the wider-scoped admins.
    expect(canWithdrawDocument(siteAdmin, TARGET)).toBe(false)
  })

  it('an Employee may view and acknowledge, and nothing else', () => {
    // The authority decision in this module that is not the obvious one. An
    // acknowledgement is a reader making a statement about themselves, so it is
    // gated on READ access — otherwise the feature would be unusable by exactly
    // the people it exists for.
    expect(canViewDocument(employee, TARGET)).toBe(true)
    expect(canAcknowledgeDocument(employee, TARGET)).toBe(true)
    expect(canCreateDocument(employee, TARGET)).toBe(false)
    expect(canUpdateDocument(employee, TARGET, TARGET)).toBe(false)
    expect(canApproveDocument(employee, TARGET)).toBe(false)
    expect(canWithdrawDocument(employee, TARGET)).toBe(false)
  })

  it('nobody reaches a site outside their scope', () => {
    expect(canViewDocument(siteAdmin, OTHER)).toBe(false)
    expect(canViewDocument(northRegion, OTHER)).toBe(false)
    expect(canAcknowledgeDocument(employee, OTHER)).toBe(false)
  })

  it('moving a document across a region boundary needs authority over BOTH', () => {
    // Checking only the incoming placement would let a North Region Admin pull
    // another region's procedure into their own scope; checking only the existing
    // one would let them push one out of anyone else's oversight.
    expect(canUpdateDocument(northRegion, TARGET, TARGET)).toBe(true)
    expect(canUpdateDocument(northRegion, TARGET, OTHER)).toBe(false)
    expect(canUpdateDocument(northRegion, OTHER, TARGET)).toBe(false)
    expect(canUpdateDocument(admin, TARGET, OTHER)).toBe(true)
  })

  it('a principal with no assignments can do nothing', () => {
    const nobody = principal([])
    expect(canViewDocument(nobody, TARGET)).toBe(false)
    expect(canAcknowledgeDocument(nobody, TARGET)).toBe(false)
  })

  it('documentTarget produces the shape every check takes', () => {
    expect(documentTarget(baseDoc())).toEqual(TARGET)
  })
})
