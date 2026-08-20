import { describe, expect, it } from 'vitest'
import {
  MATRIX_KEYS,
  RISK_BANDS,
  asRiskTarget,
  bandForScore,
  canCreateRiskAssessment,
  canDeleteRiskAssessment,
  canExportRisk,
  canUpdateRiskAssessment,
  canViewRisk,
  compareRiskUrgency,

  isMatrixRating,
  isReviewOverdue,
  residualExceedsInherent,
  reviewState,
  riskBand,
  riskRef,
  riskScore,
  sortRiskByUrgency,
  summariseRegister,
  summariseRisk,
  validateRiskAssessment,
  type RiskAssessment,
  type RiskBand,
} from './risk'
import { daysUntil } from './base'
import { DEFAULT_SCHEMAS } from './schema-defaults'
import type { Principal, RecordTarget, Role } from './rbac'
import type { ModuleSchema } from './schema'

const SCHEMA: ModuleSchema = DEFAULT_SCHEMAS['risk'] as ModuleSchema

// ─────────────────────────────────────────────────────────────────────────────
// The matrix.
//
// Every band boundary is asserted at both sides. A band is what a safety
// committee acts on — whether work continues, whether a control regime is
// required — so an off-by-one here misreports a hazard rather than merely
// rendering a wrong colour.
// ─────────────────────────────────────────────────────────────────────────────

describe('band boundaries', () => {
  it('maps every score in the matrix to exactly one band', () => {
    for (let score = 1; score <= 25; score += 1) {
      expect(RISK_BANDS).toContain(bandForScore(score) as RiskBand)
    }
  })

  it('is Low from 1 to 4', () => {
    expect(bandForScore(1)).toBe('Low')
    expect(bandForScore(2)).toBe('Low')
    expect(bandForScore(3)).toBe('Low')
    expect(bandForScore(4)).toBe('Low')
  })

  it('turns Medium at 5 — the 4/5 boundary', () => {
    expect(bandForScore(4)).toBe('Low')
    expect(bandForScore(5)).toBe('Medium')
  })

  it('is Medium from 5 to 9', () => {
    for (const score of [5, 6, 7, 8, 9]) expect(bandForScore(score)).toBe('Medium')
  })

  it('turns High at 10 — the 9/10 boundary', () => {
    expect(bandForScore(9)).toBe('Medium')
    expect(bandForScore(10)).toBe('High')
  })

  it('is High from 10 to 15', () => {
    for (const score of [10, 11, 12, 13, 14, 15]) expect(bandForScore(score)).toBe('High')
  })

  it('turns Critical at 16 — the 15/16 boundary', () => {
    expect(bandForScore(15)).toBe('High')
    expect(bandForScore(16)).toBe('Critical')
  })

  it('is Critical from 16 to 25', () => {
    for (const score of [16, 17, 20, 24, 25]) expect(bandForScore(score)).toBe('Critical')
  })

  it('holds at the extremes', () => {
    expect(bandForScore(1)).toBe('Low')
    expect(bandForScore(25)).toBe('Critical')
  })

  it('refuses a score outside the matrix rather than guessing', () => {
    // 0 would otherwise read as "Low", i.e. as a risk judgement, when it means
    // the ratings were not answered.
    expect(bandForScore(0)).toBeNull()
    expect(bandForScore(-1)).toBeNull()
    expect(bandForScore(26)).toBeNull()
    expect(bandForScore(30)).toBeNull()
    expect(bandForScore(6.25)).toBeNull()
    expect(bandForScore(Number.NaN)).toBeNull()
    expect(bandForScore(Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('riskBand over likelihood × severity', () => {
  it('scores every legal pair into a band, and the band matches the product', () => {
    for (let likelihood = 1; likelihood <= 5; likelihood += 1) {
      for (let severity = 1; severity <= 5; severity += 1) {
        const scored = riskScore(likelihood, severity)
        expect(scored).not.toBeNull()
        expect(scored?.score).toBe(likelihood * severity)
        expect(scored?.band).toBe(bandForScore(likelihood * severity))
      }
    }
  })

  it('reaches every band boundary from real ratings', () => {
    expect(riskBand(1, 1)).toBe('Low') //  1 — the floor
    expect(riskBand(2, 2)).toBe('Low') //  4 — top of Low
    expect(riskBand(1, 5)).toBe('Medium') //  5 — bottom of Medium
    expect(riskBand(3, 3)).toBe('Medium') //  9 — top of Medium
    expect(riskBand(2, 5)).toBe('High') // 10 — bottom of High
    expect(riskBand(3, 5)).toBe('High') // 15 — top of High
    expect(riskBand(4, 4)).toBe('Critical') // 16 — bottom of Critical
    expect(riskBand(5, 5)).toBe('Critical') // 25 — the ceiling
  })

  it('is symmetric — likelihood and severity multiply', () => {
    expect(riskBand(2, 5)).toBe(riskBand(5, 2))
    expect(riskBand(1, 4)).toBe(riskBand(4, 1))
  })
})

describe('matrix inputs outside 1..5 are refused', () => {
  it('rejects zero and above five', () => {
    expect(riskBand(0, 3)).toBeNull()
    expect(riskBand(3, 0)).toBeNull()
    expect(riskBand(6, 1)).toBeNull()
    expect(riskBand(1, 6)).toBeNull()
    expect(riskBand(-2, 3)).toBeNull()
  })

  it('rejects non-integers', () => {
    // A number input yields 2.5 happily, and 2.5 × 3 = 7.5 lands in no band.
    expect(riskBand(2.5, 3)).toBeNull()
    expect(riskBand(3, 4.999)).toBeNull()
  })

  it('rejects NaN and Infinity', () => {
    // Number('') is 0 and Number('abc') is NaN — both reachable from a form.
    expect(riskBand(Number.NaN, 3)).toBeNull()
    expect(riskBand(3, Number.NaN)).toBeNull()
    expect(riskBand(Number.POSITIVE_INFINITY, 1)).toBeNull()
  })

  it('rejects values that are not numbers at all', () => {
    expect(riskBand('3', '4')).toBeNull()
    expect(riskBand(null, 3)).toBeNull()
    expect(riskBand(undefined, undefined)).toBeNull()
    expect(riskBand(true, 3)).toBeNull()
    expect(riskBand([3], 3)).toBeNull()
  })

  it('isMatrixRating agrees with the boundaries', () => {
    expect(isMatrixRating(1)).toBe(true)
    expect(isMatrixRating(5)).toBe(true)
    expect(isMatrixRating(0)).toBe(false)
    expect(isMatrixRating(6)).toBe(false)
    expect(isMatrixRating(3.5)).toBe(false)
    expect(isMatrixRating('3')).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Residual ≤ inherent — the most consequential rule in the module.
// ─────────────────────────────────────────────────────────────────────────────

const ratings = (
  il: unknown,
  is: unknown,
  rl: unknown,
  rs: unknown,
): Record<string, unknown> => ({
  inherentLikelihood: il,
  inherentSeverity: is,
  residualLikelihood: rl,
  residualSeverity: rs,
})

describe('residual risk must not exceed inherent risk', () => {
  it('accepts a genuine reduction', () => {
    expect(residualExceedsInherent(ratings(5, 5, 2, 2))).toBeNull()
    expect(residualExceedsInherent(ratings(4, 4, 1, 1))).toBeNull()
  })

  it('ALLOWS residual equal to inherent — an ineffective control is an honest answer', () => {
    // Forcing a reduction would teach assessors to knock a point off to get past
    // the validator, which is the dishonest number the rule exists to prevent.
    expect(residualExceedsInherent(ratings(3, 3, 3, 3))).toBeNull()
    expect(residualExceedsInherent(ratings(5, 5, 5, 5))).toBeNull()
    expect(residualExceedsInherent(ratings(1, 1, 1, 1))).toBeNull()
  })

  it('allows equal SCORES reached by different ratings', () => {
    // 2×5 and 5×2 are both 10. The matrix means the product, so this is a wash,
    // not an increase.
    expect(residualExceedsInherent(ratings(2, 5, 5, 2))).toBeNull()
  })

  it('rejects an increase by one point', () => {
    // 3×3 = 9 → 2×5 = 10. The smallest possible violation must still fail.
    expect(residualExceedsInherent(ratings(3, 3, 2, 5))).not.toBeNull()
  })

  it('rejects the classic mistake — the two pairs entered the wrong way round', () => {
    const excess = residualExceedsInherent(ratings(1, 2, 5, 5))
    expect(excess?.inherent.score).toBe(2)
    expect(excess?.residual.score).toBe(25)
  })

  it('rejects an increase in likelihood alone', () => {
    expect(residualExceedsInherent(ratings(2, 4, 3, 4))).not.toBeNull()
  })

  it('rejects an increase in severity alone', () => {
    expect(residualExceedsInherent(ratings(4, 2, 4, 3))).not.toBeNull()
  })

  it('allows severity to stay put while likelihood falls', () => {
    // Controls often cannot touch severity — a fall from height is still fatal —
    // so comparing each rating rather than the product would refuse an honest
    // assessment.
    expect(residualExceedsInherent(ratings(5, 5, 1, 5))).toBeNull()
  })

  it('allows severity to RISE if the product does not', () => {
    // 5×1 = 5 → 1×4 = 4. Odd-looking, and legitimate: the product is the matrix.
    expect(residualExceedsInherent(ratings(5, 1, 1, 4))).toBeNull()
  })

  it('says nothing when a rating is unusable — the per-field error already does', () => {
    expect(residualExceedsInherent(ratings(0, 3, 5, 5))).toBeNull()
    expect(residualExceedsInherent(ratings(3, 3, Number.NaN, 5))).toBeNull()
    expect(residualExceedsInherent({})).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// The two layers together: the schema validates each field, this adds the rest.
// ─────────────────────────────────────────────────────────────────────────────

const complete = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  activity: 'Warehouse racking replenishment',
  hazard: 'Pallet falling from height while loading upper racking beams',
  hazardCategory: 'Mechanical',
  siteId: 'site_a',
  whoIsAtRisk: ['Employees', 'Contractors'],
  inherentLikelihood: 4,
  inherentSeverity: 5,
  existingControls: 'Trained operators, exclusion zone, daily rack inspection',
  additionalControls: 'Install rack-end protection',
  residualLikelihood: 2,
  residualSeverity: 5,
  reviewDueDate: '2027-01-31',
  ...over,
})

const fieldsInError = (values: Record<string, unknown>) =>
  validateRiskAssessment(SCHEMA, values).map((e) => e.field)

describe('validateRiskAssessment layers on validateAgainstSchema', () => {
  it('accepts a complete assessment', () => {
    expect(validateRiskAssessment(SCHEMA, complete())).toEqual([])
  })

  it('still enforces the schema’s own required fields', () => {
    // Not re-implemented here — this proves the shared validator is doing it.
    expect(fieldsInError({})).toEqual(
      expect.arrayContaining([
        'activity',
        'hazard',
        'hazardCategory',
        'siteId',
        'inherentLikelihood',
        'inherentSeverity',
        'residualLikelihood',
        'residualSeverity',
      ]),
    )
  })

  it('still enforces the schema’s select options', () => {
    expect(fieldsInError(complete({ hazardCategory: 'Vibes' }))).toContain('hazardCategory')
  })

  it('reports a rating above the matrix once, not twice', () => {
    // The schema's max says "at most 5"; the cross-field check must not pile a
    // second message onto the same field.
    const errors = validateRiskAssessment(SCHEMA, complete({ inherentLikelihood: 6 }))
    expect(errors.filter((e) => e.field === 'inherentLikelihood')).toHaveLength(1)
  })

  it('catches a non-integer rating the schema’s min/max cannot', () => {
    // 2.5 satisfies min 1 and max 5, so only the cross-field layer refuses it.
    const errors = validateRiskAssessment(SCHEMA, complete({ residualLikelihood: 2.5 }))
    expect(errors.map((e) => e.field)).toContain('residualLikelihood')
  })

  it('refuses a residual score above the inherent one', () => {
    const errors = validateRiskAssessment(SCHEMA, complete({ residualLikelihood: 5, residualSeverity: 5 }))
    expect(errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['residualLikelihood', 'residualSeverity']),
    )
  })

  it('explains the consequence and says equality is allowed', () => {
    const [error] = validateRiskAssessment(
      SCHEMA,
      complete({ residualLikelihood: 5, residualSeverity: 5 }),
    )
    expect(error?.message).toMatch(/cannot be higher than/)
    expect(error?.message).toMatch(/Equal scores are fine/)
  })

  it('accepts residual equal to inherent through the full validator', () => {
    expect(
      validateRiskAssessment(SCHEMA, complete({ residualLikelihood: 4, residualSeverity: 5 })),
    ).toEqual([])
  })

  it('does not require a review date — not every hazard has one scheduled', () => {
    expect(validateRiskAssessment(SCHEMA, complete({ reviewDueDate: '' }))).toEqual([])
  })

  it('rejects an unknown field rather than dropping what was typed', () => {
    expect(fieldsInError(complete({ residualBand: 'Low' }))).toContain('residualBand')
  })

  it('names every matrix field when all four are missing', () => {
    const errors = fieldsInError(complete({
      inherentLikelihood: undefined,
      inherentSeverity: undefined,
      residualLikelihood: undefined,
      residualSeverity: undefined,
    }))
    for (const key of MATRIX_KEYS) expect(errors).toContain(key)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Review dates.
// ─────────────────────────────────────────────────────────────────────────────

describe('review dates are compared, never stored as a flag', () => {
  const today = '2026-08-17'

  it('counts the days either side of today', () => {
    expect(daysUntil('2026-08-17', today)).toBe(0)
    expect(daysUntil('2026-08-18', today)).toBe(1)
    expect(daysUntil('2026-08-16', today)).toBe(-1)
    expect(daysUntil('2026-09-16', today)).toBe(30)
  })

  it('counts across a month and a year boundary', () => {
    expect(daysUntil('2026-09-01', '2026-08-31')).toBe(1)
    expect(daysUntil('2027-01-01', '2026-12-31')).toBe(1)
  })

  it('counts across a leap day', () => {
    expect(daysUntil('2028-03-01', '2028-02-28')).toBe(2)
  })

  it('is overdue only once the date has passed', () => {
    expect(reviewState('2026-08-16', today)).toBe('overdue')
    // Due today is NOT overdue. There is still a day to do it in.
    expect(reviewState('2026-08-17', today)).toBe('due_soon')
    expect(reviewState('2026-08-18', today)).toBe('due_soon')
  })

  it('warns inside the notice window and not outside it', () => {
    expect(reviewState('2026-09-16', today)).toBe('due_soon') // exactly 30 days
    expect(reviewState('2026-09-17', today)).toBe('scheduled') // 31 days
    expect(reviewState('2027-06-01', today)).toBe('scheduled')
  })

  it('honours a different notice window', () => {
    expect(reviewState('2026-08-24', today, 7)).toBe('due_soon')
    expect(reviewState('2026-08-25', today, 7)).toBe('scheduled')
  })

  it('treats a missing date as not scheduled, never as overdue', () => {
    // The bug this guards: '' < '2026-08-17' is TRUE as a string comparison, so a
    // blank date would turn the whole register red with rows nobody can clear.
    expect(reviewState(null, today)).toBe('not_scheduled')
    expect(reviewState('', today)).toBe('not_scheduled')
    expect(isReviewOverdue({ reviewDueDate: '' }, today)).toBe(false)
    expect(isReviewOverdue({ reviewDueDate: null }, today)).toBe(false)
  })

  it('treats an unreadable date as not scheduled', () => {
    expect(reviewState('31/01/2027', today)).toBe('not_scheduled')
    expect(reviewState('2027-1-5', today)).toBe('not_scheduled')
    expect(reviewState('2027-02-31', today)).toBe('not_scheduled')
    expect(reviewState('not a date', today)).toBe('not_scheduled')
  })

  it('does not claim overdue when today itself is unusable', () => {
    expect(reviewState('2026-01-01', 'yesterday')).toBe('not_scheduled')
  })

  it('is timezone-agnostic because the caller supplies the date', () => {
    // The same record is overdue in a site whose local date has rolled over and
    // not in one whose has not. That is the whole reason `today` is a parameter:
    // Clock.today(site.timeZone) decides, not the server's clock.
    const record = { reviewDueDate: '2026-08-17' }
    expect(isReviewOverdue(record, '2026-08-17')).toBe(false)
    expect(isReviewOverdue(record, '2026-08-18')).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// The list view model.
// ─────────────────────────────────────────────────────────────────────────────

const assessment = (over: Partial<RiskAssessment> = {}): RiskAssessment => ({
  id: 'HIRA-site_a-AAA',
  orgId: 'org1',
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  ref: 'HIRA-site_a-AAA',
  schemaVersion: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u1',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u1',
  deletedAt: null,
  activity: 'Racking replenishment',
  hazard: 'Falling pallet',
  hazardCategory: 'Mechanical',
  whoIsAtRisk: ['Employees'],
  inherentLikelihood: 4,
  inherentSeverity: 5,
  existingControls: 'Exclusion zone',
  additionalControls: '',
  residualLikelihood: 2,
  residualSeverity: 5,
  reviewDueDate: '2026-12-01',
  status: 'active',
  ...over,
})

describe('summariseRisk', () => {
  it('derives both bands and the reduction', () => {
    const summary = summariseRisk(assessment(), '2026-08-17')
    expect(summary.inherent).toMatchObject({ score: 20, band: 'Critical' })
    expect(summary.residual).toMatchObject({ score: 10, band: 'High' })
    expect(summary.reduction).toBe(10)
    expect(summary.review).toBe('scheduled')
  })

  it('reports no reduction rather than zero when a rating is unusable', () => {
    // "0 reduction" is a claim about the controls; null is a claim about the data.
    const summary = summariseRisk(assessment({ residualLikelihood: 0 }), '2026-08-17')
    expect(summary.residual).toBeNull()
    expect(summary.reduction).toBeNull()
  })

  it('reports an equal assessment as no reduction, which is a real answer', () => {
    const summary = summariseRisk(
      assessment({ residualLikelihood: 4, residualSeverity: 5 }),
      '2026-08-17',
    )
    expect(summary.reduction).toBe(0)
    expect(summary.residual?.band).toBe('Critical')
  })
})

describe('the register lists the worst first', () => {
  const rows = [
    summariseRisk(assessment({ ref: 'A', residualLikelihood: 1, residualSeverity: 1 }), '2026-08-17'),
    summariseRisk(assessment({ ref: 'B', residualLikelihood: 5, residualSeverity: 5 }), '2026-08-17'),
    summariseRisk(assessment({ ref: 'C', residualLikelihood: 2, residualSeverity: 5 }), '2026-08-17'),
  ]

  it('orders by residual score descending', () => {
    expect(sortRiskByUrgency(rows).map((r) => r.ref)).toEqual(['B', 'C', 'A'])
  })

  it('puts an overdue review ahead of an in-date one at the same score', () => {
    const inDate = summariseRisk(assessment({ ref: 'X', reviewDueDate: '2027-01-01' }), '2026-08-17')
    const late = summariseRisk(assessment({ ref: 'Y', reviewDueDate: '2026-01-01' }), '2026-08-17')
    expect(compareRiskUrgency(late, inDate)).toBeLessThan(0)
  })

  it('is stable on reference when everything else ties', () => {
    const a = summariseRisk(assessment({ ref: 'HIRA-1' }), '2026-08-17')
    const b = summariseRisk(assessment({ ref: 'HIRA-2' }), '2026-08-17')
    expect(compareRiskUrgency(a, b)).toBeLessThan(0)
    expect(compareRiskUrgency(b, a)).toBeGreaterThan(0)
  })

  it('does not mutate its input', () => {
    const before = rows.map((r) => r.ref)
    sortRiskByUrgency(rows)
    expect(rows.map((r) => r.ref)).toEqual(before)
  })

  it('counts the register by residual band and review state', () => {
    const stats = summariseRegister([
      ...rows,
      summariseRisk(assessment({ ref: 'D', reviewDueDate: '2026-01-01' }), '2026-08-17'),
      summariseRisk(assessment({ ref: 'E', reviewDueDate: null }), '2026-08-17'),
    ])
    expect(stats.total).toBe(5)
    expect(stats.byResidualBand).toEqual({ Low: 1, Medium: 0, High: 3, Critical: 1 })
    expect(stats.reviewsOverdue).toBe(1)
    expect(stats.reviewsNotScheduled).toBe(1)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// References.
// ─────────────────────────────────────────────────────────────────────────────

describe('riskRef', () => {
  const numbering = SCHEMA.granularity.numbering
  const fixedRandom = () => 0.5

  it('uses the schema’s prefix and scopes by site', () => {
    const ref = riskRef(numbering, 'site_a', '2026-08-17', 1_760_000_000_000, fixedRandom)
    expect(ref.startsWith('HIRA-site_a-')).toBe(true)
  })

  it('does not carry a year when numbering never resets', () => {
    const ref = riskRef(numbering, 'site_a', '2026-08-17', 1_760_000_000_000, fixedRandom)
    expect(ref).not.toContain('2026')
  })

  it('carries the site’s local year when numbering resets yearly', () => {
    // The year comes from the site's date, not the server's: a record created at
    // 23:30 in Asia/Kolkata on 31 December belongs to the year the site is in.
    const ref = riskRef(
      { prefix: 'HIRA', scope: 'org', reset: 'yearly' },
      'site_a',
      '2026-12-31',
      1_760_000_000_000,
      fixedRandom,
    )
    expect(ref.startsWith('HIRA-2026-')).toBe(true)
    expect(ref).not.toContain('site_a')
  })

  it('sorts chronologically, so a raw listing reads in order', () => {
    const earlier = riskRef(numbering, 'site_a', '2026-08-17', 1_760_000_000_000, fixedRandom)
    const later = riskRef(numbering, 'site_a', '2026-08-17', 1_760_000_001_000, fixedRandom)
    expect(earlier < later).toBe(true)
  })

  it('does not collide within the same millisecond', () => {
    let n = 0
    const random = () => ((n += 1) % 36) / 36
    const refs = new Set(
      Array.from({ length: 50 }, () =>
        riskRef(numbering, 'site_a', '2026-08-17', 1_760_000_000_000, random),
      ),
    )
    expect(refs.size).toBeGreaterThan(1)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Authority. The whole point of this section is the Site Admin case.
// ─────────────────────────────────────────────────────────────────────────────

const SITE_A: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const SITE_B: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }
/** Same entity as A, different region — proves the two axes are independent. */
const SITE_C: RecordTarget = { siteId: 'site_c', region: 'South', entity: 'COCO' }

const principal = (role: Role, scopeId: string | null): Principal => ({
  uid: 'u1',
  orgId: 'org1',
  assignments: [{ role, scopeId }],
})

describe('a Site Admin may read and export the risk register but not write it', () => {
  // Encoded in rbac.ts: SITE_ADMIN_WRITABLE excludes 'risk'. Asserted here
  // explicitly because it is the one thing about this module that surprises
  // people, and because a "helpful" widening of that list would otherwise pass
  // every other test in the suite.
  const siteAdmin = principal('site_admin', 'site_a')

  it('may view its own site’s assessments', () => {
    expect(canViewRisk(siteAdmin, SITE_A)).toBe(true)
  })

  it('may export them — they run the controls, so they need the register', () => {
    expect(canExportRisk(siteAdmin, SITE_A)).toBe(true)
  })

  it('may NOT create one, even at its own site', () => {
    expect(canCreateRiskAssessment(siteAdmin, SITE_A)).toBe(false)
  })

  it('may NOT edit one, even at its own site', () => {
    // The score they would be most tempted to change is the one that decides
    // whether their site has to operate a control regime.
    expect(canUpdateRiskAssessment(siteAdmin, SITE_A, SITE_A)).toBe(false)
  })

  it('may NOT delete one', () => {
    expect(canDeleteRiskAssessment(siteAdmin, SITE_A)).toBe(false)
  })

  it('cannot view another site’s assessments either', () => {
    expect(canViewRisk(siteAdmin, SITE_B)).toBe(false)
  })
})

describe('an Employee may only view', () => {
  const employee = principal('employee', 'site_a')

  it('views their own site', () => {
    expect(canViewRisk(employee, SITE_A)).toBe(true)
  })

  it('cannot create, edit, delete or export', () => {
    expect(canCreateRiskAssessment(employee, SITE_A)).toBe(false)
    expect(canUpdateRiskAssessment(employee, SITE_A, SITE_A)).toBe(false)
    expect(canDeleteRiskAssessment(employee, SITE_A)).toBe(false)
    expect(canExportRisk(employee, SITE_A)).toBe(false)
  })

  it('cannot view another site', () => {
    expect(canViewRisk(employee, SITE_B)).toBe(false)
  })
})

describe('a Region Admin has full authority inside their region only', () => {
  const north = principal('region_admin', 'North')

  it('creates and edits in their own region', () => {
    expect(canCreateRiskAssessment(north, SITE_A)).toBe(true)
    expect(canUpdateRiskAssessment(north, SITE_A, SITE_A)).toBe(true)
    expect(canDeleteRiskAssessment(north, SITE_A)).toBe(true)
  })

  it('cannot reach another region', () => {
    expect(canViewRisk(north, SITE_B)).toBe(false)
    expect(canCreateRiskAssessment(north, SITE_B)).toBe(false)
    expect(canUpdateRiskAssessment(north, SITE_B, SITE_B)).toBe(false)
  })

  it('cannot move an assessment into its own region', () => {
    // Authority is required over the placement as it STANDS and as it WOULD BE.
    // Checking only the incoming one would let a North admin capture a South
    // assessment by relabelling it.
    expect(canUpdateRiskAssessment(north, SITE_B, SITE_A)).toBe(false)
  })

  it('cannot push one of its own out to another region', () => {
    expect(canUpdateRiskAssessment(north, SITE_A, SITE_B)).toBe(false)
  })
})

describe('an Entity Admin crosses regions within their entity', () => {
  const coco = principal('entity_admin', 'COCO')

  it('reaches its entity in another region', () => {
    expect(canCreateRiskAssessment(coco, SITE_C)).toBe(true)
    expect(canUpdateRiskAssessment(coco, SITE_C, SITE_C)).toBe(true)
  })

  it('does not reach another entity', () => {
    expect(canCreateRiskAssessment(coco, SITE_B)).toBe(false)
  })
})

describe('an Admin has full authority', () => {
  const admin = principal('admin', null)

  it('everywhere', () => {
    for (const target of [SITE_A, SITE_B, SITE_C]) {
      expect(canViewRisk(admin, target)).toBe(true)
      expect(canCreateRiskAssessment(admin, target)).toBe(true)
      expect(canUpdateRiskAssessment(admin, target, target)).toBe(true)
      expect(canDeleteRiskAssessment(admin, target)).toBe(true)
      expect(canExportRisk(admin, target)).toBe(true)
    }
  })

  it('including moving one between regions', () => {
    expect(canUpdateRiskAssessment(admin, SITE_A, SITE_B)).toBe(true)
  })
})

describe('asRiskTarget', () => {
  it('takes the placement off the record, with no site lookup', () => {
    expect(asRiskTarget(assessment())).toEqual(SITE_A)
  })
})
