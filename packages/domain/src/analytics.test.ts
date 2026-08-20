import { describe, expect, it } from 'vitest'

import {
  ANALYTICS_ROLLUP_VERSION,
  RATE_BASES,
  RECORDABLE_CLASSIFICATIONS,
  actionRollup,
  bucketHorizon,
  closedAtOf,
  computeRollup,
  cctvRollup,
  documentRollup,
  drillRollup,
  durationOf,
  equipmentRollup,
  findingRollup,
  harmRates,
  incidentRollup,
  injuryRollup,
  isLostTimeCase,
  isRecordableCase,
  monthOf,
  monthSeries,
  orgRollupKey,
  percentOf,
  rateOf,
  reconcile,
  riskHeatMap,
  rollupFreshness,
  siteRollupKey,
  trainingRollup,
  type ActionFact,
  type AnalyticsRollup,
  type Exposure,
  type IncidentFact,
  type InjuryFact,
  type RollupInput,
  type ServiceableAsset,
  type TrainingRequirementFact,
} from './analytics'
import type { CameraHealth } from './cctv'
import type { ReviewableDocument } from './document'
import type { DrillSummary } from './drill'
import type { FindingSummary } from './audit-finding'
import type { RiskSummary } from './risk'

// ─────────────────────────────────────────────────────────────────────────────
// Builders.
//
// Everything is spelled out at the call site EXCEPT the fields under test, so a
// test reads as the scenario it describes. The defaults here are deliberately
// boring — a plain first-aid injury with no days lost — so that any figure a test
// asserts on came from something the test itself set.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-06-30'

const incident = (over: Partial<IncidentFact> = {}): IncidentFact => ({
  id: 'inc-1',
  siteId: 'site-a',
  classification: 'near_miss',
  severity: 'low',
  hseCategory: 'Other',
  occurredAt: '2026-06-01T09:00:00.000Z',
  reportable: false,
  notifiedAt: null,
  status: 'reporting',
  closedAt: null,
  ...over,
})

const injury = (over: Partial<InjuryFact> = {}): InjuryFact => ({
  id: 'inj-1',
  incidentId: 'inc-1',
  siteId: 'site-a',
  occurredAt: '2026-06-01T09:00:00.000Z',
  classification: 'first_aid',
  bodyPartCategory: 'Hand / Fingers',
  injuryType: 'Cut / Laceration',
  personKind: 'Employee',
  lostDays: null,
  ...over,
})

const action = (over: Partial<ActionFact> = {}): ActionFact => ({
  id: 'act-1',
  siteId: 'site-a',
  status: 'open',
  dueDate: '2026-07-31',
  raisedAt: '2026-06-01T00:00:00.000Z',
  closedAt: null,
  ...over,
})

const extinguisher = (over: Partial<ServiceableAsset> = {}): ServiceableAsset => ({
  kind: 'Fire Extinguisher',
  dateOfNextRefill: null,
  dateOfNextHPT: null,
  dateOfNextService: null,
  ...over,
})

const drill = (over: Partial<DrillSummary> = {}): DrillSummary => ({
  id: 'drl-1',
  ref: 'DRL-001',
  siteId: 'site-a',
  region: 'North',
  entity: 'Ops',
  drillType: 'Fire Evacuation',
  eventType: 'Mock Drill',
  status: 'closed',
  plannedDate: '2026-05-01',
  conductedDate: '2026-05-01',
  schedule: { state: 'conducted', daysUntilPlanned: null },
  outcome: { outcome: 'pass', criteria: [], failed: [] },
  // The grade the site filed and the protocol score, distinct from the derived
  // `outcome` above. Defaulted to "nothing filed" so the rollup assertions in this
  // file keep measuring what they were written to measure.
  recordedOutcome: '',
  score: null,
  evacuationSeconds: null,
  targetSeconds: null,
  headcountVariance: null,
  slippedDays: 0,
  ...over,
})

const requirement = (over: Partial<TrainingRequirementFact> = {}): TrainingRequirementFact => ({
  personKey: 'u-aaa',
  courseId: 'FIRE-01',
  siteId: 'site-a',
  category: 'Fire Safety',
  expiresOn: '2027-01-01',
  ...over,
})

const risk = (over: Partial<RiskSummary> = {}): RiskSummary => ({
  id: 'risk-1',
  ref: 'HIRA-001',
  activity: 'Welding',
  hazard: 'Arc flash',
  hazardCategory: 'Physical',
  siteId: 'site-a',
  region: 'North',
  entity: 'Ops',
  status: 'active',
  inherent: { likelihood: 4, severity: 5, score: 20, band: 'Critical' },
  residual: { likelihood: 2, severity: 3, score: 6, band: 'Medium' },
  reduction: 14,
  reviewDueDate: '2026-12-01',
  review: 'scheduled',
  reviewInDays: 154,
  ...over,
})

// Documents still store this project's own vocabulary — draft | in_review |
// approved | published | superseded, with `reviewDueDate`. The reference's set
// (draft | active | under_review | archived) has NOT been adopted here yet: that
// module's replication agent died mid-write and its half-finished changes were
// reverted, so these assertions were restored to match what document.ts actually
// declares. When documents is replicated, this block changes with it.
//
// `published` is IN_FORCE_STATUS, so it is what puts a document into the
// compliance denominator below.
const document = (over: Partial<ReviewableDocument> = {}): ReviewableDocument => ({
  status: 'published',
  effectiveDate: '2026-01-01',
  reviewDueDate: '2027-01-01',
  expiryDate: null,
  ...over,
})

const finding = (over: Partial<FindingSummary> = {}): FindingSummary => ({
  id: 'find-1',
  refNo: 'NC-001',
  clauseRef: '6.1',
  findingType: 'Minor NC',
  severity: 'medium',
  hasEvidence: true,
  hasRootCause: false,
  hasCorrection: false,
  hasCapa: false,
  owner: '',
  targetDate: null,
  actionRef: null,
  raisedAt: '2026-06-25T00:00:00.000Z',
  respondedAt: null,
  respondedBy: null,
  verifiedAt: null,
  verifiedBy: null,
  ...over,
})

const camera = (over: Partial<CameraHealth> = {}): CameraHealth => ({
  name: 'Gate 1',
  reported: 'online',
  effective: 'online',
  cause: 'none',
  // `blamedOn` replaced the old `blamedRecorderId` when the CCTV module went back
  // to the reference's four-value cause vocabulary (self / dvr / meraki / none):
  // a dark camera can now be blamed on its DVR or on the site network above it,
  // and a bare recorder id could not say which.
  blamedOn: null,
  observedDefects: [],
  defects: [],
  recording: 'recording',
  working: true,
  healthy: true,
  evidential: true,
  orphan: false,
  ...over,
})

const EXPOSURE: Exposure = { hoursWorked: 1_000_000, headcount: 500 }

const rollupInput = (over: Partial<RollupInput> = {}): RollupInput => ({
  key: orgRollupKey,
  period: { from: '2026-01-01', to: '2026-06-30' },
  computedAt: '2026-06-30T02:00:00.000Z',
  today: TODAY,
  exposure: EXPOSURE,
  incidents: [],
  injuries: [],
  actions: [],
  equipment: [],
  drills: [],
  training: [],
  risks: [],
  documents: [],
  findings: [],
  cameras: [],
  ...over,
})

// ─────────────────────────────────────────────────────────────────────────────

describe('rateOf', () => {
  it('computes a rate over the stated basis', () => {
    // 5 cases in 1,000,000 hours, over a million-hour basis, is 5.
    expect(rateOf(5, 1_000_000, RATE_BASES.per_million_hours).value).toBe(5)
    // The same 5 cases over OSHA's 200,000-hour basis is one fifth of that.
    expect(rateOf(5, 1_000_000, RATE_BASES.osha_200k).value).toBe(1)
  })

  it('rounds to two decimal places', () => {
    expect(rateOf(1, 3_000_000, RATE_BASES.per_million_hours).value).toBe(0.33)
  })

  // The point of the whole Rate type. Infinity and NaN both RENDER, and both read
  // as a catastrophic safety record rather than as a missing timesheet.
  it('returns null rather than Infinity when nobody worked any hours', () => {
    const rate = rateOf(3, 0, RATE_BASES.per_million_hours)
    expect(rate.value).toBeNull()
    expect(rate.unavailable).toBe('no_hours')
  })

  it('returns null rather than NaN when the numerator and denominator are both zero', () => {
    expect(rateOf(0, 0, RATE_BASES.per_million_hours).value).toBeNull()
  })

  it('distinguishes an unusable hours figure from an absent one', () => {
    expect(rateOf(1, -5, RATE_BASES.per_million_hours).unavailable).toBe('unusable_hours')
    expect(rateOf(1, Number.NaN, RATE_BASES.per_million_hours).unavailable).toBe('unusable_hours')
    expect(rateOf(1, Number.POSITIVE_INFINITY, RATE_BASES.per_million_hours).unavailable).toBe(
      'unusable_hours',
    )
  })

  it('carries the basis and the inputs so the figure can be audited', () => {
    const rate = rateOf(2, 400_000, RATE_BASES.osha_200k)
    expect(rate).toMatchObject({ numerator: 2, denominator: 400_000, basis: 200_000, value: 1 })
  })

  it('is zero, not null, when there were hours and no cases', () => {
    // A genuine zero is a result. Only the denominator can make a rate unavailable.
    expect(rateOf(0, 500_000, RATE_BASES.per_million_hours).value).toBe(0)
  })
})

describe('percentOf', () => {
  // Zero out of zero is not 100%. "Everything required is in date" and "nothing is
  // required" are different statements and only one of them is reassuring.
  it('is null when there is nothing to take a percentage of', () => {
    expect(percentOf(0, 0)).toBeNull()
    expect(percentOf(3, -1)).toBeNull()
  })

  it('rounds to two decimal places', () => {
    expect(percentOf(1, 3)).toBe(33.33)
    expect(percentOf(7, 7)).toBe(100)
  })
})

describe('lost-time and recordable classification', () => {
  it('treats a lost_time incident as lost time even before the day count is entered', () => {
    expect(isLostTimeCase({ classification: 'lost_time', lostDays: null })).toBe(true)
  })

  it('treats any injury with a day lost as lost time whatever the incident was called', () => {
    expect(isLostTimeCase({ classification: 'first_aid', lostDays: 2 })).toBe(true)
  })

  it('does not treat zero days lost as lost time', () => {
    expect(isLostTimeCase({ classification: 'first_aid', lostDays: 0 })).toBe(false)
  })

  // OSHA's definition: first aid alone is expressly not recordable. Including it
  // would produce a TRIR that cannot be compared with any published benchmark,
  // which is the only reason to compute TRIR rather than a plain count.
  it('excludes a pure first-aid case from the recordable count', () => {
    expect(isRecordableCase({ classification: 'first_aid', lostDays: null })).toBe(false)
    expect(RECORDABLE_CLASSIFICATIONS).not.toContain('first_aid')
  })

  it('includes lost-time and reportable cases', () => {
    expect(isRecordableCase({ classification: 'lost_time', lostDays: null })).toBe(true)
    expect(isRecordableCase({ classification: 'reportable', lostDays: null })).toBe(true)
  })
})

describe('harmRates', () => {
  // ── The single most important test in this file ─────────────────────────────
  //
  // One event injuring four people is ONE incident and FOUR injury rows. Counting
  // incidents would report a quarter of the true harm rate, and that is the number
  // a regulator reads.
  it('counts injury RECORDS, not incidents', () => {
    const injuries = [1, 2, 3, 4].map((n) =>
      injury({ id: `inj-${n}`, incidentId: 'inc-collapse', classification: 'lost_time', lostDays: 5 }),
    )

    const rates = harmRates(injuries, { hoursWorked: 1_000_000, headcount: 500 })

    expect(rates.injuryRecords).toBe(4)
    expect(rates.lostTimeCases).toBe(4)
    expect(rates.ltifr.value).toBe(4)
    // Twenty days across the four rows, not five across one event.
    expect(rates.lostDays).toBe(20)
    expect(rates.severityRate.value).toBe(20)
  })

  it('excludes first aid from TRIR but keeps it in the record count', () => {
    const rates = harmRates(
      [
        injury({ id: 'a', classification: 'first_aid' }),
        injury({ id: 'b', classification: 'first_aid' }),
        injury({ id: 'c', classification: 'lost_time', lostDays: 3 }),
      ],
      { hoursWorked: 200_000, headcount: 100 },
    )

    expect(rates.injuryRecords).toBe(3)
    expect(rates.recordableCases).toBe(1)
    expect(rates.trir.value).toBe(1)
  })

  // Every one of these understates the severity rate. A rate quoted without saying
  // how many cases are missing from its numerator is not auditable.
  it('reports lost-time cases whose day count has not been entered', () => {
    const rates = harmRates(
      [
        injury({ id: 'a', classification: 'lost_time', lostDays: null }),
        injury({ id: 'b', classification: 'lost_time', lostDays: 4 }),
      ],
      EXPOSURE,
    )

    expect(rates.lostTimeCases).toBe(2)
    expect(rates.lostTimeCasesMissingDays).toBe(1)
    expect(rates.lostDays).toBe(4)
  })

  it('reports days per case separately from the severity rate', () => {
    const rates = harmRates(
      [
        injury({ id: 'a', classification: 'lost_time', lostDays: 10 }),
        injury({ id: 'b', classification: 'lost_time', lostDays: 20 }),
      ],
      EXPOSURE,
    )
    // The rate says how much time the organisation lost; the average says how bad a
    // typical case was. Two sites can share one figure and not the other.
    expect(rates.severityRate.value).toBe(30)
    expect(rates.averageDaysPerLostTimeCase).toBe(15)
  })

  it('produces no rate at all when no hours were reported', () => {
    const rates = harmRates([injury({ classification: 'lost_time', lostDays: 1 })], {
      hoursWorked: 0,
      headcount: 0,
    })
    expect(rates.ltifr.value).toBeNull()
    expect(rates.trir.value).toBeNull()
    expect(rates.severityRate.value).toBeNull()
    // The counts survive — only the RATES are unavailable.
    expect(rates.lostTimeCases).toBe(1)
  })

  it('ignores a negative day count rather than subtracting it', () => {
    const rates = harmRates([injury({ classification: 'lost_time', lostDays: -5 })], EXPOSURE)
    expect(rates.lostDays).toBe(0)
    expect(rates.lostTimeCasesMissingDays).toBe(1)
  })

  it('honours an overridden basis', () => {
    const rates = harmRates([injury({ classification: 'lost_time', lostDays: 1 })], EXPOSURE, {
      frequencyBasis: RATE_BASES.osha_200k,
    })
    expect(rates.ltifr.basis).toBe(200_000)
    expect(rates.ltifr.value).toBe(0.2)
  })
})

describe('monthOf / monthSeries', () => {
  it('reads the month out of an instant', () => {
    expect(monthOf('2026-03-14T22:00:00.000Z')).toBe('2026-03')
  })

  it('refuses a date it cannot read rather than guessing', () => {
    expect(monthOf('not-a-date')).toBeNull()
    expect(monthOf('2026-02-30T00:00:00.000Z')).toBeNull()
  })

  it('orders ascending and counts unreadable dates separately', () => {
    const series = monthSeries([
      '2026-03-01T00:00:00.000Z',
      '2026-01-15T00:00:00.000Z',
      '2026-03-20T00:00:00.000Z',
      'rubbish',
    ])
    expect(series.months).toEqual([
      { month: '2026-01', count: 1 },
      { month: '2026-03', count: 2 },
    ])
    // Undated rows are visible but do not distort the trend by inventing a month.
    expect(series.undated).toBe(1)
  })
})

describe('closedAtOf', () => {
  const history = [
    { from: 'reporting', to: 'investigation', at: '2026-01-02T00:00:00.000Z', by: 'u', reason: null },
    { from: 'investigation', to: 'closed', at: '2026-01-10T00:00:00.000Z', by: 'u', reason: null },
    { from: 'closed', to: 'investigation', at: '2026-02-01T00:00:00.000Z', by: 'u', reason: 'reopened' },
    { from: 'investigation', to: 'closed', at: '2026-03-01T00:00:00.000Z', by: 'u', reason: null },
  ]

  it('is null while the record is still open', () => {
    expect(closedAtOf({ status: 'investigation', stageHistory: history }, 'closed')).toBeNull()
  })

  // A reopened-and-reclosed incident closed in March, not in January. Taking the
  // first transition would report a closure that no longer stands.
  it('reports the LAST closure, not the first', () => {
    expect(closedAtOf({ status: 'closed', stageHistory: history }, 'closed')).toBe(
      '2026-03-01T00:00:00.000Z',
    )
  })

  it('is null when the status claims closed but no transition says so', () => {
    expect(closedAtOf({ status: 'closed', stageHistory: [] }, 'closed')).toBeNull()
  })
})

describe('durationOf', () => {
  it('is all nulls when nothing has closed', () => {
    // A mean of no measurements is not zero. "0 days to close" for a backlog
    // nobody has touched is the opposite of the truth.
    expect(durationOf([])).toEqual({ mean: null, median: null, count: 0, longest: null })
  })

  it('reports mean, median and longest, which disagree by design', () => {
    const d = durationOf([10, 12, 14, 700])
    expect(d.mean).toBe(184)
    expect(d.median).toBe(13)
    expect(d.longest).toBe(700)
    expect(d.count).toBe(4)
  })

  it('takes the middle value for an odd count', () => {
    expect(durationOf([5, 1, 3]).median).toBe(3)
  })

  it('drops values it cannot use', () => {
    expect(durationOf([Number.NaN, 4]).count).toBe(1)
  })
})

describe('bucketHorizon', () => {
  it('separates overdue, the three windows and the unknowns', () => {
    expect(bucketHorizon([-1, 0, 30, 31, 60, 61, 90, 91, null])).toEqual({
      overdue: 1,
      within30: 2,
      within60: 2,
      within90: 2,
      beyond90: 1,
      unknown: 1,
      total: 9,
    })
  })

  // Same reasoning as `undated` in the action tracker: something with no date
  // cannot become overdue, so folded in with the compliant it is invisible forever.
  it('keeps unknowns out of the compliant buckets', () => {
    expect(bucketHorizon([null, null]).beyond90).toBe(0)
  })
})

describe('incidentRollup', () => {
  it('counts by classification, severity, site and category', () => {
    const rollup = incidentRollup(
      [
        incident({ id: '1', classification: 'near_miss', severity: 'low', siteId: 'site-a' }),
        incident({ id: '2', classification: 'lost_time', severity: 'high', siteId: 'site-b' }),
        incident({ id: '3', classification: 'lost_time', severity: 'high', siteId: 'site-b' }),
      ],
      TODAY,
    )

    expect(rollup.total).toBe(3)
    expect(rollup.byClassification).toEqual({ near_miss: 1, lost_time: 2 })
    expect(rollup.bySeverity).toEqual({ low: 1, high: 2 })
    expect(rollup.bySite).toEqual({ 'site-a': 1, 'site-b': 2 })
  })

  it('gives the near-miss ratio against harm events', () => {
    const rollup = incidentRollup(
      [
        incident({ id: '1', classification: 'near_miss' }),
        incident({ id: '2', classification: 'near_miss' }),
        incident({ id: '3', classification: 'near_miss' }),
        incident({ id: '4', classification: 'near_miss' }),
        incident({ id: '5', classification: 'lost_time' }),
        // Property damage harmed nobody, so it is not in the denominator.
        incident({ id: '6', classification: 'property_damage' }),
      ],
      TODAY,
    )
    expect(rollup.harmEvents).toBe(1)
    expect(rollup.nearMissRatio).toBe(4)
    expect(rollup.nearMissShare).toBe(66.67)
  })

  // "∞ near misses per injury" on a tile is how a good result becomes a joke.
  it('has no ratio when nothing was harmed, but still has a share', () => {
    const rollup = incidentRollup([incident({ classification: 'near_miss' })], TODAY)
    expect(rollup.nearMissRatio).toBeNull()
    expect(rollup.nearMissShare).toBe(100)
  })

  it('counts statutory notifications that are due and overdue', () => {
    const rollup = incidentRollup(
      [
        // Occurred 6 June; the ten-day window closed on the 16th.
        incident({ id: '1', reportable: true, occurredAt: '2026-06-06T00:00:00.000Z' }),
        // Occurred 28 June; still inside the window on the 30th.
        incident({ id: '2', reportable: true, occurredAt: '2026-06-28T00:00:00.000Z' }),
        // Already notified.
        incident({
          id: '3',
          reportable: true,
          occurredAt: '2026-01-01T00:00:00.000Z',
          notifiedAt: '2026-01-02T00:00:00.000Z',
        }),
        incident({ id: '4', reportable: false }),
      ],
      TODAY,
    )

    expect(rollup.reportable).toBe(3)
    expect(rollup.notificationOverdue).toBe(1)
    // Overdue is a subset of awaiting: an overdue notification is still outstanding.
    expect(rollup.awaitingNotification).toBe(2)
  })

  it('measures closure from occurrence, over closed incidents only', () => {
    const rollup = incidentRollup(
      [
        incident({
          id: '1',
          occurredAt: '2026-01-01T00:00:00.000Z',
          closedAt: '2026-01-11T00:00:00.000Z',
        }),
        incident({
          id: '2',
          occurredAt: '2026-01-01T00:00:00.000Z',
          closedAt: '2026-01-21T00:00:00.000Z',
        }),
        incident({ id: '3' }),
      ],
      TODAY,
    )
    expect(rollup.closed).toBe(2)
    expect(rollup.open).toBe(1)
    expect(rollup.closure.mean).toBe(15)
    expect(rollup.closure.longest).toBe(20)
  })

  it('drops a closure it cannot date rather than counting it as same-day', () => {
    const rollup = incidentRollup(
      [incident({ occurredAt: 'rubbish', closedAt: '2026-01-11T00:00:00.000Z' })],
      TODAY,
    )
    expect(rollup.closed).toBe(1)
    expect(rollup.closure.count).toBe(0)
    expect(rollup.closure.mean).toBeNull()
  })

  it('is entirely empty-safe', () => {
    const rollup = incidentRollup([], TODAY)
    expect(rollup.total).toBe(0)
    expect(rollup.nearMissRatio).toBeNull()
    expect(rollup.nearMissShare).toBeNull()
    expect(rollup.closure.mean).toBeNull()
  })
})

describe('injuryRollup', () => {
  it('groups only over plain fields', () => {
    const rollup = injuryRollup([
      injury({ id: 'a', bodyPartCategory: 'Hand / Fingers', injuryType: 'Cut / Laceration' }),
      injury({ id: 'b', bodyPartCategory: 'Hand / Fingers', injuryType: 'Fracture' }),
      injury({ id: 'c', bodyPartCategory: 'Back', personKind: 'Contractor' }),
    ])

    expect(rollup.records).toBe(3)
    expect(rollup.byBodyPart).toEqual({ 'Hand / Fingers': 2, Back: 1 })
    expect(rollup.byInjuryType['Fracture']).toBe(1)
    expect(rollup.byPersonKind).toEqual({ Employee: 2, Contractor: 1 })
  })
})

describe('actionRollup', () => {
  it('reuses the tracker buckets rather than inventing its own', () => {
    const rollup = actionRollup(
      [
        action({ id: '1', dueDate: '2026-01-01' }), // long overdue
        action({ id: '2', dueDate: '2026-07-02' }), // due soon
        action({ id: '3', dueDate: null }), // undated
        action({ id: '4', status: 'done', closedAt: '2026-06-10T00:00:00.000Z' }),
      ],
      TODAY,
    )

    expect(rollup.total).toBe(4)
    expect(rollup.open).toBe(3)
    expect(rollup.overdue).toBe(1)
    expect(rollup.dueSoon).toBe(1)
    expect(rollup.undated).toBe(1)
    expect(rollup.byBucketOrdered.map((b) => b.bucket)).toContain('severely_overdue')
  })

  it('measures closure from raising, and only where both ends are known', () => {
    const rollup = actionRollup(
      [
        action({
          id: '1',
          status: 'done',
          raisedAt: '2026-06-01T00:00:00.000Z',
          closedAt: '2026-06-09T00:00:00.000Z',
        }),
        action({ id: '2', status: 'done', raisedAt: null, closedAt: '2026-06-09T00:00:00.000Z' }),
      ],
      TODAY,
    )
    expect(rollup.closure.count).toBe(1)
    expect(rollup.closure.mean).toBe(8)
  })
})

describe('equipmentRollup', () => {
  it('buckets an asset on its SOONEST clock, not on every clock', () => {
    // A refill in ten days and a pressure test in two years is one job in ten days.
    const rollup = equipmentRollup(
      [extinguisher({ dateOfNextRefill: '2026-07-10', dateOfNextHPT: '2028-06-30' })],
      TODAY,
    )
    expect(rollup.pipeline.within30).toBe(1)
    expect(rollup.pipeline.beyond90).toBe(0)
    expect(rollup.pipeline.total).toBe(1)
  })

  it('reports an asset with no dates at all as unknown, not as compliant', () => {
    const rollup = equipmentRollup([extinguisher()], TODAY)
    expect(rollup.pipeline.unknown).toBe(1)
    expect(rollup.byWorstLevel.unknown).toBe(1)
    expect(rollup.byWorstLevel.ok).toBe(0)
  })

  it('counts an overdue clock as overdue', () => {
    const rollup = equipmentRollup([extinguisher({ dateOfNextRefill: '2026-01-01' })], TODAY)
    expect(rollup.pipeline.overdue).toBe(1)
    expect(rollup.byWorstLevel.overdue).toBe(1)
  })

  it('groups by kind', () => {
    const rollup = equipmentRollup(
      [extinguisher(), extinguisher({ kind: 'AED', dateOfNextService: '2026-08-01' })],
      TODAY,
    )
    expect(rollup.byKind).toEqual({ 'Fire Extinguisher': 1, AED: 1 })
  })
})

describe('drillRollup', () => {
  it('measures completion against the whole programme, not just what was planned', () => {
    // Using "planned + conducted" as the denominator would let a site reach 100% by
    // never planning the drills it does not intend to run.
    const rollup = drillRollup([
      drill({ id: '1' }),
      drill({ id: '2', schedule: { state: 'overdue', daysUntilPlanned: -20 } }),
      drill({ id: '3', schedule: { state: 'unscheduled', daysUntilPlanned: null } }),
      drill({ id: '4', schedule: { state: 'scheduled', daysUntilPlanned: 12 } }),
    ])
    expect(rollup.conducted).toBe(1)
    expect(rollup.completionPercent).toBe(25)
  })

  it('takes the mean evacuation time only over drills that actually happened', () => {
    const rollup = drillRollup([
      drill({ id: '1', evacuationSeconds: 180 }),
      drill({ id: '2', evacuationSeconds: 240 }),
      // A time filled in against a drill that never ran is not a measurement.
      drill({
        id: '3',
        evacuationSeconds: 10,
        schedule: { state: 'scheduled', daysUntilPlanned: 5 },
      }),
    ])
    expect(rollup.meanEvacuationSeconds).toBe(210)
  })

  it('compares each drill against its own target', () => {
    const rollup = drillRollup([
      drill({ id: '1', evacuationSeconds: 180, targetSeconds: 240 }),
      drill({ id: '2', evacuationSeconds: 300, targetSeconds: 240 }),
      drill({ id: '3', evacuationSeconds: 300, targetSeconds: null }),
    ])
    expect(rollup.evacuationWithinTarget).toBe(1)
    expect(rollup.evacuationOverTarget).toBe(1)
    expect(rollup.evacuationUntimed).toBe(1)
  })

  it('has no completion percentage for an empty programme', () => {
    expect(drillRollup([]).completionPercent).toBeNull()
    expect(drillRollup([]).meanEvacuationSeconds).toBeNull()
  })
})

describe('trainingRollup', () => {
  it('divides by the REQUIREMENTS, so the figure can go down', () => {
    const rollup = trainingRollup(
      [
        requirement({ personKey: 'a' }),
        requirement({ personKey: 'b' }),
        requirement({ personKey: 'c', expiresOn: '2025-01-01' }),
        requirement({ personKey: 'd', expiresOn: '2026-01-01' }),
      ],
      TODAY,
    )
    expect(rollup.required).toBe(4)
    expect(rollup.certified).toBe(2)
    expect(rollup.compliancePercent).toBe(50)
    // Two lapsed certificates. There is no separate "attempted and failed" state:
    // the reference has no outcome axis, so a lapse is the only way to be uncertified.
    expect(rollup.byState.expired).toBe(2)
  })

  it('collapses repeat sittings of the same course to one requirement', () => {
    const rollup = trainingRollup(
      [
        // The superseded certificate must not make the person non-compliant.
        requirement({ personKey: 'a', expiresOn: '2026-01-01' }),
        requirement({ personKey: 'a', expiresOn: '2027-06-01' }),
      ],
      TODAY,
    )
    expect(rollup.required).toBe(1)
    expect(rollup.compliancePercent).toBe(100)
  })

  it('keeps requirements for the same person on different courses apart', () => {
    const rollup = trainingRollup(
      [
        requirement({ personKey: 'a', courseId: 'FIRE-01' }),
        requirement({ personKey: 'a', courseId: 'FA-01' }),
      ],
      TODAY,
    )
    expect(rollup.required).toBe(2)
  })

  // Counting them non-compliant would mean the figure never reaches 100% in any
  // organisation large enough to always have somebody inside the window.
  it('counts a certificate expiring soon as compliant, and still chases it', () => {
    const rollup = trainingRollup([requirement({ expiresOn: '2026-07-15' })], TODAY)
    expect(rollup.compliancePercent).toBe(100)
    expect(rollup.byState.expiring).toBe(1)
    expect(rollup.expiry.within30).toBe(1)
  })

  it('is null, not 100%, when nothing is required', () => {
    expect(trainingRollup([], TODAY).compliancePercent).toBeNull()
  })

  it('names the courses with gaps', () => {
    const rollup = trainingRollup(
      [
        requirement({ personKey: 'a', courseId: 'FIRE-01', expiresOn: '2025-01-01' }),
        requirement({ personKey: 'b', courseId: 'FIRE-01', expiresOn: '2025-01-01' }),
        requirement({ personKey: 'c', courseId: 'FA-01' }),
      ],
      TODAY,
    )
    expect(rollup.gapsByCourse).toEqual({ 'FIRE-01': 2 })
    expect(rollup.byCategory).toEqual({ 'Fire Safety': 3 })
  })

  it('does not chase an expiry for a course that has none', () => {
    const rollup = trainingRollup(
      [requirement({ expiresOn: null })],
      TODAY,
    )
    // 'none' is the reference's literal for a course that does not expire.
    expect(rollup.byState.none).toBe(1)
    expect(rollup.compliancePercent).toBe(100)
    expect(rollup.expiry.total).toBe(0)
  })
})

describe('riskHeatMap', () => {
  it('always returns the full 5×5 grid on both sides', () => {
    const map = riskHeatMap([])
    expect(map.inherent).toHaveLength(25)
    expect(map.residual).toHaveLength(25)
    // A matrix with holes in it reads as missing data rather than as an unoccupied
    // risk level, so every cell is present with a zero count.
    expect(map.inherent.every((c) => c.count === 0)).toBe(true)
  })

  it('places an assessment in the right cell on each side', () => {
    const map = riskHeatMap([risk()])
    const inherentCell = map.inherent.find((c) => c.likelihood === 4 && c.severity === 5)
    const residualCell = map.residual.find((c) => c.likelihood === 2 && c.severity === 3)
    expect(inherentCell?.count).toBe(1)
    expect(inherentCell?.band).toBe('Critical')
    expect(residualCell?.count).toBe(1)
  })

  // Critical→Medium and Medium→Medium look identical in a residual-only view, and
  // the second is an uncontrolled hazard wearing the first one's colour.
  it('separates hazards the controls reduced from those they did not', () => {
    const map = riskHeatMap([
      risk({ id: '1' }),
      risk({
        id: '2',
        inherent: { likelihood: 3, severity: 3, score: 9, band: 'Medium' },
        residual: { likelihood: 3, severity: 3, score: 9, band: 'Medium' },
      }),
    ])
    expect(map.reduced).toBe(1)
    expect(map.notReduced).toBe(1)
  })

  it('counts an unscorable assessment rather than dropping it', () => {
    const map = riskHeatMap([risk({ id: '1', residual: null })])
    expect(map.unscored).toBe(1)
    expect(map.total).toBe(1)
    // The readable half still lands on the grid.
    expect(map.byInherentBand.Critical).toBe(1)
    expect(map.byResidualBand.Critical).toBe(0)
  })
})

describe('documentRollup', () => {
  it('takes documents in force as the denominator', () => {
    const rollup = documentRollup(
      [
        document(),
        document({ reviewDueDate: '2026-01-01' }), // overdue → a finding
        document({ status: 'draft' }),
        document({ status: 'superseded' }),
        document({ effectiveDate: '2027-01-01' }), // not yet effective
      ],
      TODAY,
    )
    expect(rollup.total).toBe(5)
    // Drafts, superseded versions and not-yet-effective documents impose no
    // obligation, so they are not in the denominator.
    expect(rollup.inForce).toBe(2)
    expect(rollup.findings).toBe(1)
    expect(rollup.compliancePercent).toBe(50)
  })

  it('treats a document with no review date at all as a finding', () => {
    const rollup = documentRollup([document({ reviewDueDate: null, expiryDate: null })], TODAY)
    expect(rollup.findings).toBe(1)
    expect(rollup.compliancePercent).toBe(0)
  })

  it('has no percentage when nothing is in force', () => {
    expect(documentRollup([document({ status: 'draft' })], TODAY).compliancePercent).toBeNull()
  })
})

describe('findingRollup', () => {
  it('counts by severity and by type', () => {
    const rollup = findingRollup(
      [
        finding({ id: '1', severity: 'critical', findingType: 'Major NC' }),
        finding({ id: '2', severity: 'low', findingType: 'Observation' }),
        finding({ id: '3', severity: 'low', findingType: 'Minor NC' }),
      ],
      TODAY,
    )
    expect(rollup.bySeverity).toEqual({ low: 2, medium: 0, high: 0, critical: 1 })
    expect(rollup.byType['Major NC']).toBe(1)
    expect(rollup.byType.Observation).toBe(1)
  })

  // Under the reference's vocabulary every recognised type needs a response, so
  // only a finding whose type cannot be read stays out of the state counts.
  it('leaves a finding with an unreadable type out of the state counts', () => {
    const rollup = findingRollup(
      [
        finding({ id: '1', findingType: 'Observation' }),
        finding({ id: '2', findingType: 'minor_nc' }),
        finding({ id: '3', findingType: 'Major NC', respondedAt: '2026-06-26T00:00:00.000Z' }),
      ],
      TODAY,
    )
    expect(rollup.byState).toEqual({ open: 1, responded: 1, verified: 0 })
    expect(rollup.total).toBe(3)
  })

  it('counts findings past their response window', () => {
    const rollup = findingRollup(
      [
        // A major NC raised in January has long since blown its window.
        finding({ id: '1', findingType: 'Major NC', raisedAt: '2026-01-01T00:00:00.000Z' }),
        finding({ id: '2', findingType: 'Major NC', raisedAt: '2026-06-29T00:00:00.000Z' }),
      ],
      TODAY,
    )
    expect(rollup.responseOverdue).toBe(1)
  })

  it('flags a severity outside the vocabulary instead of silently dropping it', () => {
    const rollup = findingRollup([finding({ severity: 'catastrophic' })], TODAY)
    expect(rollup.unknownSeverity).toBe(1)
  })
})

describe('cctvRollup', () => {
  it('defers to the CCTV module for uptime and banding', () => {
    const rollup = cctvRollup([
      camera({ name: 'a' }),
      camera({ name: 'b', working: false, healthy: false, evidential: false, reported: 'offline' }),
    ])
    expect(rollup.total).toBe(2)
    expect(rollup.online).toBe(1)
    expect(rollup.uptime).toBe(50)
    expect(rollup.band.key).toBe('poor')
  })

  it('reports an empty estate as 100%, matching the module', () => {
    // Zero cameras genuinely has no cameras down; 0% would put an unconfigured
    // site above real outages in every worst-first list.
    expect(cctvRollup([]).uptime).toBe(100)
  })
})

describe('rollup keys and freshness', () => {
  it('names org and site rollups distinctly', () => {
    expect(orgRollupKey).toBe('org')
    expect(siteRollupKey('site-a')).toBe('site:site-a')
  })

  it('is fresh the day it was computed and the day after', () => {
    expect(
      rollupFreshness({ computedAt: '2026-06-30T02:00:00.000Z', version: 1 }, TODAY).state,
    ).toBe('fresh')
    expect(
      rollupFreshness({ computedAt: '2026-06-29T02:00:00.000Z', version: 1 }, TODAY).state,
    ).toBe('fresh')
  })

  // Two recomputations behind means the scheduler has stopped, and that is the
  // failure a dashboard has to announce rather than absorb.
  it('is stale beyond the recomputation window', () => {
    const freshness = rollupFreshness({ computedAt: '2026-06-01T02:00:00.000Z', version: 1 }, TODAY)
    expect(freshness.state).toBe('stale')
    expect(freshness.ageDays).toBe(29)
  })

  it('is unknown, never fresh, when there is no rollup or no readable date', () => {
    expect(rollupFreshness(null, TODAY).state).toBe('unknown')
    expect(rollupFreshness({ computedAt: 'rubbish', version: 1 }, TODAY).state).toBe('unknown')
  })

  it('treats a future computation date as a clock problem, not as fresh', () => {
    expect(
      rollupFreshness({ computedAt: '2027-01-01T00:00:00.000Z', version: 1 }, TODAY).state,
    ).toBe('unknown')
  })

  // A rollup computed under an older definition of TRIR is not a slightly old
  // number, it is a different metric.
  it('refuses a rollup written by a different version', () => {
    expect(
      rollupFreshness({ computedAt: '2026-06-30T02:00:00.000Z', version: 0 }, TODAY).state,
    ).toBe('wrong_version')
  })

  it('always carries the exact instant through for display', () => {
    expect(
      rollupFreshness({ computedAt: '2026-06-01T02:00:00.000Z', version: 1 }, TODAY).computedAt,
    ).toBe('2026-06-01T02:00:00.000Z')
  })
})

describe('computeRollup', () => {
  it('stamps the meta and the version', () => {
    const rollup = computeRollup(rollupInput())
    expect(rollup.meta.key).toBe('org')
    expect(rollup.meta.version).toBe(ANALYTICS_ROLLUP_VERSION)
    expect(rollup.meta.computedAt).toBe('2026-06-30T02:00:00.000Z')
    expect(rollup.meta.period).toEqual({ from: '2026-01-01', to: '2026-06-30' })
  })

  it('produces a fully empty rollup without a single NaN or Infinity', () => {
    const rollup = computeRollup(rollupInput())
    const numbers = JSON.stringify(rollup)
    // JSON.stringify writes both as `null`, so the check is on the live values.
    const bad: string[] = []
    const walk = (value: unknown, path: string): void => {
      if (typeof value === 'number' && !Number.isFinite(value)) bad.push(path)
      else if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`)
      }
    }
    walk(rollup, 'rollup')
    expect(bad).toEqual([])
    expect(numbers.length).toBeGreaterThan(0)
  })

  it('is deterministic — the same input twice gives the same rollup', () => {
    // The reconciler compares a stored rollup against a recomputation. Any
    // non-determinism here would report drift that is not there, and a drift
    // report that cries wolf is one nobody reads.
    const input = rollupInput({
      incidents: [incident({ classification: 'lost_time' })],
      injuries: [injury({ classification: 'lost_time', lostDays: 3 })],
    })
    expect(computeRollup(input)).toEqual(computeRollup(input))
  })

  it('threads the real data through to the harm rates', () => {
    const rollup = computeRollup(
      rollupInput({
        exposure: { hoursWorked: 2_000_000, headcount: 1000 },
        incidents: [incident({ id: 'i1', classification: 'lost_time' })],
        injuries: [
          injury({ id: 'a', classification: 'lost_time', lostDays: 4 }),
          injury({ id: 'b', classification: 'lost_time', lostDays: 6 }),
        ],
      }),
    )
    expect(rollup.incidents.total).toBe(1)
    expect(rollup.harm.lostTimeCases).toBe(2)
    expect(rollup.harm.ltifr.value).toBe(1)
    expect(rollup.harm.severityRate.value).toBe(5)
  })
})

describe('reconcile', () => {
  const base = computeRollup(
    rollupInput({
      injuries: [injury({ classification: 'lost_time', lostDays: 4 })],
      incidents: [incident({ classification: 'lost_time' })],
    }),
  )

  it('reports a missing rollup as missing, not as drift', () => {
    const report = reconcile(null, base)
    expect(report.missing).toBe(true)
    expect(report.inSync).toBe(false)
    expect(report.drifts).toEqual([])
  })

  it('finds no drift when the stored rollup still agrees', () => {
    const report = reconcile(base, base)
    expect(report.inSync).toBe(true)
    expect(report.drifts).toEqual([])
    expect(report.storedComputedAt).toBe(base.meta.computedAt)
  })

  // The characteristic failure of a precomputed dashboard: a late-arriving
  // incident, a backfilled timesheet, a corrected lost-day count.
  it('names the metric that moved and by how much', () => {
    const recomputed = computeRollup(
      rollupInput({
        injuries: [
          injury({ id: 'a', classification: 'lost_time', lostDays: 4 }),
          injury({ id: 'b', classification: 'lost_time', lostDays: 6 }),
        ],
        incidents: [incident({ classification: 'lost_time' })],
      }),
    )

    const report = reconcile(base, recomputed)
    expect(report.inSync).toBe(false)

    const ltifr = report.drifts.find((d) => d.metric === 'harm.ltifr.value')
    expect(ltifr).toMatchObject({ stored: 1, recomputed: 2, delta: 1 })

    const lostDays = report.drifts.find((d) => d.metric === 'harm.lostDays')
    expect(lostDays).toMatchObject({ stored: 4, recomputed: 10, delta: 6 })
  })

  it('reports a metric that appeared or disappeared with a null delta', () => {
    const withoutHours = computeRollup(
      rollupInput({
        exposure: { hoursWorked: 0, headcount: 0 },
        injuries: [injury({ classification: 'lost_time', lostDays: 4 })],
        incidents: [incident({ classification: 'lost_time' })],
      }),
    )
    const report = reconcile(withoutHours, base)
    const ltifr = report.drifts.find((d) => d.metric === 'harm.ltifr.value')
    expect(ltifr).toMatchObject({ stored: null, recomputed: 1, delta: null })
  })

  it('does not flag a rounding-level difference in a rate', () => {
    const stored: AnalyticsRollup = {
      ...base,
      harm: { ...base.harm, ltifr: { ...base.harm.ltifr, value: 1.001 } },
    }
    expect(reconcile(stored, base).drifts).toEqual([])
  })

  it('does flag a difference at the second decimal place', () => {
    const stored: AnalyticsRollup = {
      ...base,
      harm: { ...base.harm, ltifr: { ...base.harm.ltifr, value: 1.02 } },
    }
    expect(reconcile(stored, base).drifts.map((d) => d.metric)).toEqual(['harm.ltifr.value'])
  })

  // The stored document was produced by different arithmetic, so it is drift by
  // definition even when every compared figure happens to line up.
  it('is never in sync across a version change', () => {
    const stored: AnalyticsRollup = { ...base, meta: { ...base.meta, version: 0 } }
    const report = reconcile(stored, base)
    expect(report.inSync).toBe(false)
    expect(report.storedVersion).toBe(0)
  })
})
