import { describe, expect, it } from 'vitest'
import {
  CERTIFICATION_STATES,
  CERTIFICATION_STATE_LABELS,
  CERTIFICATION_STATE_RANK,
  CERTIFIED_STATES,
  CERTIFYING_OUTCOMES,
  COURSE_FIELDS,
  COURSE_MODULE_ID,
  COURSE_SCHEMA,
  COURSE_TYPES,
  EXPIRY_QUERY_FLOOR,
  SESSION_MODULE_ID,
  SESSION_SCHEMA,
  TRAINING_EXPIRY_SOON_DAYS,
  TRAINING_OUTCOMES,
  TRAINING_RECORD_MODULE_ID,
  TRAINING_RECORD_SCHEMA,
  TRAINING_SCHEMAS,
  addMonths,
  attendanceOf,
  bestCertificationState,
  canCreateTrainingCourse,
  canCreateTrainingRecord,
  canDeleteTrainingRecord,
  canUpdateTrainingCourse,
  canUpdateTrainingSession,
  canViewTraining,
  canViewTrainingCatalogue,
  certificationState,
  competencyRow,
  courseCrossFieldErrors,
  courseTerms,
  expiringWithin,
  expiryFrom,
  governingRecord,
  isCertified,
  isCertifyingOutcome,
  isRequiredFor,
  isTrainingOutcome,
  isUsableCourseCode,
  lastDayOfMonth,
  recordAgainstCourseErrors,
  refresherDueFrom,
  requiredCoursesFor,
  sessionCrossFieldErrors,
  sortByCertificationUrgency,
  summariseTraining,
  trainingRecordCrossFieldErrors,
  trainingTarget,
  validateTrainingCourse,
  validateTrainingRecordBeforeSealing,
  validateTrainingSession,
  validityPeriodOf,
  withCatalogueOptions,
  worstCertificationState,
  type CertificationInputs,
  type CertificationState,
  type CourseRequirement,
} from './training'
import { isCalendarDate } from './base'
import { validateSchema, validateAgainstSchema, isEncrypted, orderedFields } from './schema'
import { fieldsRequiringSeal, validateSealedRecord } from './schema-partial'
import type { Principal, RecordTarget, Role } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// The boundary tests below are the point of this file.
//
// A wrong answer in `certificationState` does not look like a bug. It looks like a
// compliant workforce. An off-by-one at the expiry boundary means somebody with a
// lapsed confined-space certificate reads as in date on the day they enter a vessel,
// and nobody finds out until the investigation. So every boundary is pinned from
// both sides, and every "no expiry" case is separated from every "expiry unknown"
// case — because those two look identical on a screen and mean opposite things.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

/** A certifying record with a live expiry, overridable per test. */
const cert = (over: Partial<CertificationInputs> = {}): CertificationInputs => ({
  outcome: 'Passed',
  expiresOn: shift(365),
  validityMonths: 12,
  ...over,
})

const fields = (errors: readonly { field: string }[]) => errors.map((e) => e.field)
const messageFor = (errors: readonly { field: string; message: string }[], field: string) =>
  errors.find((e) => e.field === field)?.message ?? ''

// ── Calendar facts ───────────────────────────────────────────────────────────

describe('lastDayOfMonth', () => {
  it('knows the ordinary months', () => {
    expect(lastDayOfMonth(2026, 1)).toBe(31)
    expect(lastDayOfMonth(2026, 4)).toBe(30)
    expect(lastDayOfMonth(2026, 12)).toBe(31)
  })

  it('gets February right in a leap year and a common year', () => {
    expect(lastDayOfMonth(2024, 2)).toBe(29)
    expect(lastDayOfMonth(2026, 2)).toBe(28)
  })

  it('applies the century rule, which a naive "divisible by 4" would not', () => {
    expect(lastDayOfMonth(1900, 2)).toBe(28)
    expect(lastDayOfMonth(2000, 2)).toBe(29)
  })
})

// ── addMonths: the month-arithmetic decision ─────────────────────────────────

describe('addMonths', () => {
  it('adds whole months when the day exists in the target month', () => {
    expect(addMonths('2026-01-15', 12)).toBe('2027-01-15')
    expect(addMonths('2026-03-10', 6)).toBe('2026-09-10')
    expect(addMonths('2026-08-17', 1)).toBe('2026-09-17')
    expect(addMonths('2026-08-17', 0)).toBe('2026-08-17')
  })

  it('crosses the year boundary', () => {
    expect(addMonths('2026-11-30', 2)).toBe('2027-01-30')
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-31')
  })

  // ── The documented decision ────────────────────────────────────────────────
  //
  // The day is CLAMPED to the last day of the target month. It never rolls over.
  // Stated three ways because this is the one behaviour in the module that a future
  // change is most likely to "fix" in the wrong direction.
  it('clamps 29 February + 12 months to 28 February, not 1 March', () => {
    // A leap-day certification with a one-year validity. Clamping expires it on the
    // 28th; rolling over would extend it to 1 March and give one extra day of
    // validity the certificate was never granted. For a safety competency, early is
    // the safe direction to be wrong in.
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28')
  })

  it('clamps 31 January + 1 month to the end of February', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29') // leap year
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28') // common year
  })

  it('clamps 31 May + 1 month to 30 June', () => {
    expect(addMonths('2026-05-31', 1)).toBe('2026-06-30')
  })

  it('never produces a date base.ts would reject', () => {
    // This is the second reason clamping is not merely a preference: dayNumber
    // refuses 2026-02-30, so an un-clamped result would be a string the rest of the
    // platform treats as corrupt.
    for (const day of [28, 29, 30, 31]) {
      for (let months = 1; months <= 24; months += 1) {
        const result = addMonths(`2024-01-${day}`, months)
        expect(result, `2024-01-${day} + ${months}m`).not.toBeNull()
        expect(isCalendarDate(result)).toBe(true)
      }
    }
  })

  it('collapses the 29th, 30th and 31st onto one expiry, which is accepted', () => {
    // Clamping is not injective. Recorded here so it is a known property rather
    // than a surprise: an expiry date is a deadline, not an identifier, and nothing
    // infers the completion date back out of it.
    expect(addMonths('2024-01-29', 1)).toBe('2024-02-29')
    expect(addMonths('2024-01-30', 1)).toBe('2024-02-29')
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
  })

  it('goes backwards for a negative count, including across January', () => {
    expect(addMonths('2026-08-17', -1)).toBe('2026-07-17')
    expect(addMonths('2026-01-17', -1)).toBe('2025-12-17')
    expect(addMonths('2026-01-17', -13)).toBe('2024-12-17')
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
  })

  it('returns null for anything that is not a real date', () => {
    expect(addMonths('2026-02-30', 12)).toBeNull()
    expect(addMonths('2026-13-01', 12)).toBeNull()
    expect(addMonths('2026-8-17', 12)).toBeNull()
    expect(addMonths('2026-08-17T09:00:00.000Z', 12)).toBeNull()
    expect(addMonths('', 12)).toBeNull()
    expect(addMonths(null, 12)).toBeNull()
    expect(addMonths(undefined, 12)).toBeNull()
    expect(addMonths(20260817, 12)).toBeNull()
  })

  it('returns null for a month count that is not a whole number', () => {
    expect(addMonths('2026-08-17', 1.5)).toBeNull()
    expect(addMonths('2026-08-17', NaN)).toBeNull()
    expect(addMonths('2026-08-17', '12')).toBeNull()
    expect(addMonths('2026-08-17', null)).toBeNull()
  })

  it('refuses to leave the four-digit year range base.ts can store', () => {
    expect(addMonths('9999-12-31', 1)).toBeNull()
    expect(addMonths('1000-01-01', -12)).toBeNull()
  })
})

// ── validityPeriodOf and expiryFrom ──────────────────────────────────────────

describe('validityPeriodOf', () => {
  it('accepts a positive whole number of months', () => {
    expect(validityPeriodOf(36)).toBe(36)
    expect(validityPeriodOf(1)).toBe(1)
  })

  it('treats blank, null and undefined as "never expires"', () => {
    expect(validityPeriodOf(null)).toBeNull()
    expect(validityPeriodOf(undefined)).toBeNull()
    expect(validityPeriodOf('')).toBeNull()
  })

  it('does NOT treat 0 as "never expires"', () => {
    // The reference collapsed blank and 0 into one value. Here 0 is refused by the
    // validator with a message; this pins that it is not silently reinterpreted.
    expect(validityPeriodOf(0)).toBeNull()
    expect(courseCrossFieldErrors({ code: 'C1', validityMonths: 0 }).map((e) => e.field)).toContain(
      'validityMonths',
    )
  })

  it('rejects fractions, negatives and strings', () => {
    expect(validityPeriodOf(12.5)).toBeNull()
    expect(validityPeriodOf(-12)).toBeNull()
    expect(validityPeriodOf('12')).toBeNull()
    expect(validityPeriodOf(NaN)).toBeNull()
  })
})

describe('expiryFrom', () => {
  it('is completion plus the validity period', () => {
    expect(expiryFrom('2026-08-17', 36)).toBe('2029-08-17')
    expect(expiryFrom('2026-01-15', 12)).toBe('2027-01-15')
  })

  it('clamps the month end, exactly as addMonths does', () => {
    expect(expiryFrom('2024-02-29', 12)).toBe('2025-02-28')
    expect(expiryFrom('2026-01-31', 1)).toBe('2026-02-28')
  })

  it('is null when the course has no validity period', () => {
    expect(expiryFrom('2026-08-17', null)).toBeNull()
    expect(expiryFrom('2026-08-17', 0)).toBeNull()
  })

  it('is null when the completion date is missing or unreadable', () => {
    // Null rather than throwing: a mistyped date in one CSV row must produce one
    // record flagged as `unknown`, not abort the whole import.
    expect(expiryFrom(null, 12)).toBeNull()
    expect(expiryFrom('', 12)).toBeNull()
    expect(expiryFrom('2026-02-30', 12)).toBeNull()
    expect(expiryFrom('17/08/2026', 12)).toBeNull()
  })
})

describe('refresherDueFrom', () => {
  it('uses the refresher interval when there is one', () => {
    expect(
      refresherDueFrom('2026-08-17', { validityMonths: 36, refresherMonths: 33 }),
    ).toBe('2029-05-17')
  })

  it('falls back to the validity period, so an unset field does not mean "never"', () => {
    expect(
      refresherDueFrom('2026-08-17', { validityMonths: 36, refresherMonths: null }),
    ).toBe('2029-08-17')
  })

  it('is null when nothing expires', () => {
    expect(
      refresherDueFrom('2026-08-17', { validityMonths: null, refresherMonths: null }),
    ).toBeNull()
  })
})

// ── Outcomes ─────────────────────────────────────────────────────────────────

describe('outcomes', () => {
  it('recognises exactly the declared outcomes', () => {
    for (const outcome of TRAINING_OUTCOMES) expect(isTrainingOutcome(outcome)).toBe(true)
    expect(isTrainingOutcome('passed')).toBe(false)
    expect(isTrainingOutcome('')).toBe(false)
    expect(isTrainingOutcome(null)).toBe(false)
    expect(isTrainingOutcome(1)).toBe(false)
  })

  it('certifies a pass and an unassessed attendance, and nothing else', () => {
    expect(isCertifyingOutcome('Passed')).toBe(true)
    expect(isCertifyingOutcome('Attended (not assessed)')).toBe(true)
    expect(isCertifyingOutcome('Failed')).toBe(false)
    expect(isCertifyingOutcome('Did not attend')).toBe(false)
    expect(isCertifyingOutcome('Withdrawn')).toBe(false)
    expect(isCertifyingOutcome('Something else')).toBe(false)
  })

  it('keeps CERTIFYING_OUTCOMES a subset of TRAINING_OUTCOMES', () => {
    // A certifying outcome the form cannot offer would be unreachable; one the form
    // offers and this list has never heard of would silently never certify.
    for (const outcome of CERTIFYING_OUTCOMES) {
      expect(TRAINING_OUTCOMES as readonly string[]).toContain(outcome)
    }
  })
})

// ── certificationState: the boundaries ───────────────────────────────────────

describe('certificationState boundaries', () => {
  it('the default warning window is 30 days', () => {
    expect(TRAINING_EXPIRY_SOON_DAYS).toBe(30)
  })

  it('expiring TODAY is expiring, not expired', () => {
    // The certificate is valid for the whole of the day printed on it. Calling it
    // expired at 00:01 stands somebody down from a shift they are certified for.
    const status = certificationState(cert({ expiresOn: TODAY }), TODAY)
    expect(status.state).toBe('expiring')
    expect(status.daysUntilExpiry).toBe(0)
  })

  it('expired YESTERDAY is expired, with no gap between the buckets', () => {
    const status = certificationState(cert({ expiresOn: shift(-1) }), TODAY)
    expect(status.state).toBe('expired')
    expect(status.daysUntilExpiry).toBe(-1)
  })

  it('a year ago is expired', () => {
    expect(certificationState(cert({ expiresOn: shift(-365) }), TODAY).state).toBe('expired')
  })

  it('exactly 30 days away is INSIDE the window', () => {
    // The dangerous off-by-one is the other direction: an exclusive bound means a
    // certificate expiring in exactly a month reads as in date, and a monthly
    // compliance review never sees it until it has already lapsed.
    const status = certificationState(cert({ expiresOn: shift(30) }), TODAY)
    expect(status.state).toBe('expiring')
    expect(status.daysUntilExpiry).toBe(30)
  })

  it('31 days away is valid', () => {
    const status = certificationState(cert({ expiresOn: shift(31) }), TODAY)
    expect(status.state).toBe('valid')
    expect(status.daysUntilExpiry).toBe(31)
  })

  it('tomorrow is expiring', () => {
    expect(certificationState(cert({ expiresOn: shift(1) }), TODAY).state).toBe('expiring')
  })

  it('honours a caller-supplied window at both of its edges', () => {
    expect(certificationState(cert({ expiresOn: shift(90) }), TODAY, 90).state).toBe('expiring')
    expect(certificationState(cert({ expiresOn: shift(91) }), TODAY, 90).state).toBe('valid')
    // A window of 0 leaves only today itself inside it.
    expect(certificationState(cert({ expiresOn: TODAY }), TODAY, 0).state).toBe('expiring')
    expect(certificationState(cert({ expiresOn: shift(1) }), TODAY, 0).state).toBe('valid')
  })

  it('every state in CERTIFICATION_STATES has a rank and a label', () => {
    // Colour must never be the only carrier of meaning, and a missing rank would
    // make the sort silently place a state first.
    for (const state of CERTIFICATION_STATES) {
      expect(typeof CERTIFICATION_STATE_RANK[state]).toBe('number')
      expect(CERTIFICATION_STATE_LABELS[state].length).toBeGreaterThan(0)
    }
  })
})

describe('certificationState: no expiry versus unknown expiry', () => {
  it('no expiry on a course with no validity period is never_expires', () => {
    const status = certificationState(
      cert({ expiresOn: null, validityMonths: null }),
      TODAY,
    )
    expect(status.state).toBe('never_expires')
    expect(status.daysUntilExpiry).toBeNull()
  })

  it('no expiry on a course that DOES expire is unknown, not compliant', () => {
    // The whole reason the record snapshots its validity period. Both rows have a
    // blank expiry column and they mean opposite things.
    const status = certificationState(cert({ expiresOn: null, validityMonths: 36 }), TODAY)
    expect(status.state).toBe('unknown')
    expect(status.daysUntilExpiry).toBeNull()
  })

  it('an unparseable expiry is unknown, never valid', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '17/08/2026', '2026-08', 'soon', '']) {
      expect(
        certificationState(cert({ expiresOn: bad as string, validityMonths: 36 }), TODAY).state,
        bad,
      ).toBe('unknown')
    }
  })

  it('an unparseable expiry on a never-expiring course is still never_expires', () => {
    // The validity period is the authority on whether it lapses at all, so rubbish
    // in the date field cannot turn "does not expire" into a compliance gap.
    expect(
      certificationState(cert({ expiresOn: 'rubbish' as string, validityMonths: null }), TODAY)
        .state,
    ).toBe('never_expires')
  })

  it('unknown ranks below valid but above expired', () => {
    expect(CERTIFICATION_STATE_RANK.unknown).toBeLessThan(CERTIFICATION_STATE_RANK.valid)
    expect(CERTIFICATION_STATE_RANK.unknown).toBeGreaterThan(CERTIFICATION_STATE_RANK.expired)
    expect(CERTIFICATION_STATE_RANK.unknown).toBeGreaterThan(CERTIFICATION_STATE_RANK.expiring)
  })

  it('unknown is not a certified state', () => {
    expect(isCertified('unknown')).toBe(false)
  })
})

describe('certificationState: the outcome gate', () => {
  it('a failed assessment is not_certified whatever the dates say', () => {
    const status = certificationState(
      { outcome: 'Failed', expiresOn: shift(365), validityMonths: 12 },
      TODAY,
    )
    expect(status.state).toBe('not_certified')
    expect(status.expiresOn).toBeNull()
    expect(status.daysUntilExpiry).toBeNull()
  })

  it('a non-attendance is not_certified', () => {
    expect(
      certificationState({ outcome: 'Did not attend', expiresOn: null, validityMonths: 36 }, TODAY)
        .state,
    ).toBe('not_certified')
  })

  it('an unrecognised outcome is not_certified, not valid', () => {
    // Fails closed. A record carrying an outcome this version has never heard of is
    // a record whose competency cannot be established.
    expect(
      certificationState({ outcome: 'Completed?', expiresOn: shift(365), validityMonths: 12 }, TODAY)
        .state,
    ).toBe('not_certified')
  })

  it('an unassessed attendance certifies, and expires like any other', () => {
    const status = certificationState(
      { outcome: 'Attended (not assessed)', expiresOn: shift(10), validityMonths: 12 },
      TODAY,
    )
    expect(status.state).toBe('expiring')
  })
})

describe('certificationState: today itself', () => {
  it('throws on a malformed today rather than reporting a reassuring answer', () => {
    // Reporting an entire workforce as certified because a clock handed us rubbish
    // is the exact failure this module exists to prevent.
    expect(() => certificationState(cert(), 'not-a-date')).toThrow(TypeError)
    expect(() => certificationState(cert(), '2026-02-30')).toThrow(TypeError)
    expect(() => certificationState(cert(), '')).toThrow(TypeError)
    expect(() => certificationState(cert(), undefined as unknown as string)).toThrow(TypeError)
  })

  it('judges the same record differently at two different sites', () => {
    // "Overdue" is a comparison of calendar dates, and a server in UTC disagrees
    // with a site in Asia/Kolkata about the date for five and a half hours a day.
    const record = cert({ expiresOn: '2026-08-17' })
    expect(certificationState(record, '2026-08-17').state).toBe('expiring')
    expect(certificationState(record, '2026-08-18').state).toBe('expired')
  })
})

describe('certificationState: the refresher clock', () => {
  it('reports days until the refresher independently of the expiry', () => {
    const status = certificationState(
      cert({ expiresOn: shift(200), refresherDueOn: shift(20) }),
      TODAY,
    )
    // Still valid on the certificate, already inside the refresher window. That gap
    // is the whole point of separating the two intervals.
    expect(status.state).toBe('valid')
    expect(status.daysUntilRefresher).toBe(20)
  })

  it('is null when no refresher date is stored or it is unreadable', () => {
    expect(certificationState(cert(), TODAY).daysUntilRefresher).toBeNull()
    expect(
      certificationState(cert({ refresherDueOn: '2026-02-30' }), TODAY).daysUntilRefresher,
    ).toBeNull()
    expect(certificationState(cert({ refresherDueOn: null }), TODAY).refresherDueOn).toBeNull()
  })
})

// ── Ranking helpers ──────────────────────────────────────────────────────────

describe('worstCertificationState / bestCertificationState', () => {
  it('picks the worst and the best of a set', () => {
    const states: CertificationState[] = ['valid', 'expiring', 'never_expires']
    expect(worstCertificationState(states)).toBe('expiring')
    expect(bestCertificationState(states)).toBe('never_expires')
  })

  it('treats an empty set as not_recorded rather than as fine', () => {
    expect(worstCertificationState([])).toBe('not_recorded')
    expect(bestCertificationState([])).toBe('not_recorded')
  })

  it('ranks not_recorded as the worst state of all', () => {
    // A person with no record at all against a mandatory course is the single most
    // important row in this module.
    expect(worstCertificationState([...CERTIFICATION_STATES])).toBe('not_recorded')
  })

  it('counts valid, expiring and never_expires as certified and nothing else', () => {
    for (const state of CERTIFICATION_STATES) {
      expect(isCertified(state), state).toBe(
        (CERTIFIED_STATES as readonly string[]).includes(state),
      )
    }
    // Stated explicitly: an expiring certificate is valid TODAY, so counting it as
    // a failure would make the compliance figure useless as a measure of legality.
    expect(isCertified('expiring')).toBe(true)
    expect(isCertified('expired')).toBe(false)
    expect(isCertified('not_certified')).toBe(false)
  })
})

// ── governingRecord ──────────────────────────────────────────────────────────

describe('governingRecord', () => {
  const passed = {
    id: 'r1',
    outcome: 'Passed',
    completedOn: '2026-01-10',
    expiresOn: '2029-01-10',
    validityMonths: 36,
  }
  const failedLater = {
    id: 'r2',
    outcome: 'Failed',
    completedOn: '2026-02-10',
    expiresOn: null,
    validityMonths: 36,
  }

  it('keeps a valid certificate when a LATER re-assessment was failed', () => {
    // This is why the state ranking wins and the date only breaks ties. The
    // reference kept the greatest completion date, which would pick the February
    // failure and stand down somebody whose January certificate is valid for
    // another two and a half years.
    expect(governingRecord([passed, failedLater], TODAY)?.id).toBe('r1')
    expect(governingRecord([failedLater, passed], TODAY)?.id).toBe('r1')
  })

  it('prefers the furthest expiry between two valid certificates', () => {
    const renewed = { ...passed, id: 'r3', completedOn: '2026-06-01', expiresOn: '2029-06-01' }
    expect(governingRecord([passed, renewed], TODAY)?.id).toBe('r3')
  })

  it('prefers a valid certificate over an expired one', () => {
    const lapsed = { ...passed, id: 'r4', expiresOn: shift(-1) }
    expect(governingRecord([lapsed, passed], TODAY)?.id).toBe('r1')
  })

  it('prefers an expired certificate over a failure — the gap is different', () => {
    const lapsed = { ...passed, id: 'r4', expiresOn: shift(-1) }
    expect(governingRecord([failedLater, lapsed], TODAY)?.id).toBe('r4')
  })

  it('is null for no records', () => {
    expect(governingRecord([], TODAY)).toBeNull()
  })

  it('is stable: the same set in any order gives the same answer', () => {
    const set = [passed, failedLater, { ...passed, id: 'r5' }]
    const first = governingRecord(set, TODAY)?.id
    expect(governingRecord([...set].reverse(), TODAY)?.id).toBe(first)
  })
})

describe('attendanceOf', () => {
  it('picks the records for one session and leaves external certifications out', () => {
    const rows = [
      { id: 'a', sessionId: 's1' },
      { id: 'b', sessionId: 's2' },
      { id: 'c', sessionId: null },
    ]
    expect(attendanceOf(rows, 's1').map((r) => r.id)).toEqual(['a'])
  })
})

// ── Requirements and the competency matrix ───────────────────────────────────

const course = (over: Partial<CourseRequirement> = {}): CourseRequirement => ({
  code: 'FA-1',
  title: 'First Aid at Work',
  mandatory: true,
  requiredForGroups: ['First Aiders'],
  requiredForJobs: [],
  status: 'active',
  ...over,
})

describe('isRequiredFor', () => {
  it('matches on a group', () => {
    expect(
      isRequiredFor(course(), { groups: ['First Aiders'], jobFunction: 'Driver' }),
    ).toBe(true)
  })

  it('matches on a job function', () => {
    const mhe = course({
      code: 'MHE-1',
      requiredForGroups: [],
      requiredForJobs: ['Forklift / MHE Operator'],
    })
    expect(isRequiredFor(mhe, { groups: [], jobFunction: 'Forklift / MHE Operator' })).toBe(true)
    expect(isRequiredFor(mhe, { groups: [], jobFunction: 'Driver' })).toBe(false)
  })

  it('needs only one axis to match — they are independent questions', () => {
    const both = course({ requiredForGroups: ['All Employees'], requiredForJobs: ['Driver'] })
    expect(isRequiredFor(both, { groups: ['All Employees'], jobFunction: null })).toBe(true)
    expect(isRequiredFor(both, { groups: [], jobFunction: 'Driver' })).toBe(true)
  })

  it('requires nothing of anybody when the course is retired or still a draft', () => {
    // Retiring a superseded standard must not make the whole workforce
    // non-compliant against a course that no longer exists to be taken.
    const person = { groups: ['First Aiders'], jobFunction: null }
    expect(isRequiredFor(course({ status: 'retired' }), person)).toBe(false)
    expect(isRequiredFor(course({ status: 'draft' }), person)).toBe(false)
  })

  it('requires nothing of somebody in no group with no job function', () => {
    expect(isRequiredFor(course(), { groups: [], jobFunction: null })).toBe(false)
  })
})

describe('requiredCoursesFor', () => {
  it('narrows the catalogue to what this person needs', () => {
    const catalogue = [
      course({ code: 'IND-1', requiredForGroups: ['All Employees'] }),
      course({ code: 'FA-1', requiredForGroups: ['First Aiders'] }),
      course({ code: 'MHE-1', requiredForGroups: [], requiredForJobs: ['Driver'] }),
    ]
    expect(
      requiredCoursesFor(catalogue, { groups: ['All Employees'], jobFunction: 'Driver' }).map(
        (c) => c.code,
      ),
    ).toEqual(['IND-1', 'MHE-1'])
  })
})

describe('competencyRow', () => {
  const catalogue = [
    course({ code: 'IND-1', title: 'Induction', requiredForGroups: ['All Employees'] }),
    course({ code: 'FA-1', title: 'First Aid', requiredForGroups: ['All Employees'] }),
  ]
  const person = { groups: ['All Employees'], jobFunction: null }

  it('reports a missing record as not_recorded, the worst state', () => {
    const row = competencyRow(catalogue, [], person, TODAY)
    expect(row.cells.map((c) => c.state)).toEqual(['not_recorded', 'not_recorded'])
    expect(row.held).toBe(0)
    expect(row.required).toBe(2)
    expect(row.percent).toBe(0)
    expect(row.gaps).toHaveLength(2)
    expect(row.worst).toBe('not_recorded')
  })

  it('counts an expiring certificate as held', () => {
    const records = [
      { id: 'a', courseCode: 'IND-1', outcome: 'Passed', completedOn: '2026-01-01', expiresOn: shift(5), validityMonths: 12 },
      { id: 'b', courseCode: 'FA-1', outcome: 'Passed', completedOn: '2026-01-01', expiresOn: shift(500), validityMonths: 36 },
    ]
    const row = competencyRow(catalogue, records, person, TODAY)
    expect(row.cells.map((c) => c.state)).toEqual(['expiring', 'valid'])
    expect(row.held).toBe(2)
    expect(row.percent).toBe(100)
    expect(row.gaps).toHaveLength(0)
  })

  it('does not count an expired certificate as held', () => {
    const records = [
      { id: 'a', courseCode: 'IND-1', outcome: 'Passed', completedOn: '2020-01-01', expiresOn: shift(-2), validityMonths: 12 },
    ]
    const row = competencyRow(catalogue, records, person, TODAY)
    expect(row.held).toBe(0)
    expect(row.percent).toBe(0)
    expect(row.worst).toBe('not_recorded') // FA-1 has no record at all
  })

  it('reports percent as null, not 100, when nothing is required', () => {
    // 100% would tell an organization that has not yet said what compliance means
    // that it is perfectly compliant — a flattering number that would sit on a
    // dashboard indefinitely.
    const row = competencyRow([], [], person, TODAY)
    expect(row.percent).toBeNull()
    expect(row.required).toBe(0)
    expect(row.worst).toBe('not_recorded')
  })

  it('ignores records for courses this person does not need', () => {
    const records = [
      { id: 'x', courseCode: 'MHE-1', outcome: 'Passed', completedOn: '2026-01-01', expiresOn: shift(500), validityMonths: 36 },
    ]
    expect(competencyRow(catalogue, records, person, TODAY).held).toBe(0)
  })

  it('rounds the percentage', () => {
    const three = [...catalogue, course({ code: 'X-1', requiredForGroups: ['All Employees'] })]
    const records = [
      { id: 'a', courseCode: 'IND-1', outcome: 'Passed', completedOn: '2026-01-01', expiresOn: shift(500), validityMonths: 36 },
    ]
    expect(competencyRow(three, records, person, TODAY).percent).toBe(33)
  })
})

// ── Register views ───────────────────────────────────────────────────────────

describe('summariseTraining', () => {
  it('counts records at each state, and counts records not people', () => {
    const records: CertificationInputs[] = [
      cert({ expiresOn: shift(-1) }),
      cert({ expiresOn: shift(-40) }),
      cert({ expiresOn: TODAY }),
      cert({ expiresOn: shift(400) }),
      cert({ expiresOn: null, validityMonths: null }),
      cert({ expiresOn: null, validityMonths: 12 }),
      { outcome: 'Failed', expiresOn: null, validityMonths: 12 },
    ]
    expect(summariseTraining(records, TODAY)).toEqual({
      not_recorded: 0,
      not_certified: 1,
      expired: 2,
      expiring: 1,
      unknown: 1,
      valid: 1,
      never_expires: 1,
    })
  })

  it('is all zeroes for an empty register', () => {
    const summary = summariseTraining([], TODAY)
    for (const state of CERTIFICATION_STATES) expect(summary[state]).toBe(0)
  })
})

describe('expiringWithin', () => {
  const records = [
    { id: 'gone', ...cert({ expiresOn: shift(-90) }) },
    { id: 'yesterday', ...cert({ expiresOn: shift(-1) }) },
    { id: 'today', ...cert({ expiresOn: TODAY }) },
    { id: 'edge', ...cert({ expiresOn: shift(30) }) },
    { id: 'outside', ...cert({ expiresOn: shift(31) }) },
    { id: 'forever', ...cert({ expiresOn: null, validityMonths: null }) },
    { id: 'failed', outcome: 'Failed', expiresOn: shift(1), validityMonths: 12 },
  ]

  it('includes the already-expired ones', () => {
    // A forward-only window silently drops the most urgent items in the module.
    expect(expiringWithin(records, TODAY).map((r) => r.id)).toEqual([
      'gone',
      'yesterday',
      'today',
      'edge',
    ])
  })

  it('excludes certifications that never expire and outcomes that never certified', () => {
    const ids = expiringWithin(records, TODAY).map((r) => r.id)
    expect(ids).not.toContain('forever')
    expect(ids).not.toContain('failed')
  })

  it('honours a wider window', () => {
    expect(expiringWithin(records, TODAY, 31).map((r) => r.id)).toContain('outside')
  })
})

describe('sortByCertificationUrgency', () => {
  it('puts the worst first and orders equals by soonest expiry', () => {
    const rows = [
      { id: 'v', courseCode: 'C', ...cert({ expiresOn: shift(400) }) },
      { id: 'e2', courseCode: 'B', ...cert({ expiresOn: shift(-5) }) },
      { id: 'e1', courseCode: 'A', ...cert({ expiresOn: shift(-50) }) },
      { id: 'f', courseCode: 'D', outcome: 'Failed', expiresOn: null, validityMonths: 12 },
      { id: 's', courseCode: 'E', ...cert({ expiresOn: shift(3) }) },
    ]
    expect(sortByCertificationUrgency(rows, TODAY).map((r) => r.id)).toEqual([
      'f',
      'e1',
      'e2',
      's',
      'v',
    ])
  })

  it('does not mutate its input', () => {
    const rows = [
      { id: 'a', courseCode: 'A', ...cert({ expiresOn: shift(400) }) },
      { id: 'b', courseCode: 'B', ...cert({ expiresOn: shift(-1) }) },
    ]
    sortByCertificationUrgency(rows, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('is a total order, so the list does not reorder between renders', () => {
    const rows = [
      { id: 'b', courseCode: 'SAME', ...cert({ expiresOn: shift(10) }) },
      { id: 'a', courseCode: 'SAME', ...cert({ expiresOn: shift(10) }) },
    ]
    expect(sortByCertificationUrgency(rows, TODAY).map((r) => r.id)).toEqual(['a', 'b'])
  })
})

describe('EXPIRY_QUERY_FLOOR', () => {
  it('is a real date below anything a certificate could carry', () => {
    // It exists so a range query on `expiresOn` cannot also match the records whose
    // expiry is null — reporting certifications that never lapse as about to.
    expect(isCalendarDate(EXPIRY_QUERY_FLOOR)).toBe(true)
    expect(EXPIRY_QUERY_FLOOR < TODAY).toBe(true)
  })
})

// ── Runtime schema options ───────────────────────────────────────────────────

describe('withCatalogueOptions', () => {
  it('upgrades a text reference field to a closed choice', () => {
    const upgraded = withCatalogueOptions(SESSION_SCHEMA, { courseCode: ['FA-1', 'MHE-1'] })
    const field = upgraded.fields.find((x) => x.key === 'courseCode')
    expect(field?.type).toBe('select')
    expect(field?.options).toEqual(['FA-1', 'MHE-1'])
  })

  it('makes the schema engine reject a code that is not in the catalogue', () => {
    // The point of the upgrade: reference validation for free, from the same
    // validator the form already runs.
    const upgraded = withCatalogueOptions(SESSION_SCHEMA, { courseCode: ['FA-1'] })
    const errors = validateAgainstSchema(upgraded, {
      courseCode: 'NOPE',
      heldOn: '2026-08-17',
      siteId: 'site_a',
      trainerName: 'A Trainer',
    })
    expect(fields(errors)).toContain('courseCode')
  })

  it('leaves the field as text when there is nothing to offer', () => {
    // Day one matters: an org with an empty catalogue must still be able to record
    // the certifications its staff already hold.
    for (const options of [{}, { courseCode: [] }]) {
      const same = withCatalogueOptions(SESSION_SCHEMA, options)
      expect(same.fields.find((x) => x.key === 'courseCode')?.type).toBe('text')
    }
  })

  it('leaves a field an org has already made a select alone', () => {
    const upgraded = withCatalogueOptions(TRAINING_RECORD_SCHEMA, { outcome: ['Anything'] })
    expect(upgraded.fields.find((x) => x.key === 'outcome')?.options).toEqual([
      ...TRAINING_OUTCOMES,
    ])
  })

  it('does not mutate the shipped schema', () => {
    withCatalogueOptions(SESSION_SCHEMA, { courseCode: ['FA-1'] })
    expect(SESSION_SCHEMA.fields.find((x) => x.key === 'courseCode')?.type).toBe('text')
  })

  it('leaves the result structurally valid', () => {
    expect(
      validateSchema(withCatalogueOptions(SESSION_SCHEMA, { courseCode: ['FA-1'] })),
    ).toEqual([])
  })
})

// ── Course validation ────────────────────────────────────────────────────────

describe('isUsableCourseCode', () => {
  it('accepts a normal code', () => {
    expect(isUsableCourseCode('FA-1')).toBe(true)
    expect(isUsableCourseCode('  FA-1  ')).toBe(true)
  })

  it('rejects codes Firestore cannot use as a document id', () => {
    expect(isUsableCourseCode('')).toBe(false)
    expect(isUsableCourseCode('   ')).toBe(false)
    expect(isUsableCourseCode('FA/1')).toBe(false)
    expect(isUsableCourseCode('.')).toBe(false)
    expect(isUsableCourseCode('..')).toBe(false)
    expect(isUsableCourseCode('__name__')).toBe(false)
    expect(isUsableCourseCode('x'.repeat(41))).toBe(false)
  })
})

describe('courseCrossFieldErrors', () => {
  const base = {
    code: 'FA-1',
    title: 'First Aid at Work',
    courseType: 'Statutory / Regulatory',
    mandatory: false,
    requiredForGroups: [],
    requiredForJobs: [],
  }

  it('accepts a coherent course', () => {
    expect(
      courseCrossFieldErrors({ ...base, validityMonths: 36, refresherMonths: 33 }),
    ).toEqual([])
  })

  it('refuses a refresher interval longer than the validity', () => {
    // The prompt to retrain would arrive after the certificate had already lapsed,
    // which is the gap the field exists to close.
    const errors = courseCrossFieldErrors({ ...base, validityMonths: 12, refresherMonths: 24 })
    expect(fields(errors)).toEqual(['refresherMonths'])
    expect(messageFor(errors, 'refresherMonths')).toContain('already expired')
  })

  it('allows a refresher interval EQUAL to the validity', () => {
    // "Retrain at expiry" is a legitimate if tight policy, and it is also what
    // leaving the field blank does.
    expect(
      courseCrossFieldErrors({ ...base, validityMonths: 12, refresherMonths: 12 }),
    ).toEqual([])
  })

  it('refuses a refresher interval on a course that never expires', () => {
    const errors = courseCrossFieldErrors({ ...base, validityMonths: null, refresherMonths: 12 })
    expect(fields(errors)).toEqual(['refresherMonths'])
  })

  it('accepts a course with no validity and no refresher', () => {
    expect(
      courseCrossFieldErrors({ ...base, validityMonths: null, refresherMonths: null }),
    ).toEqual([])
  })

  it('names zero specifically, in both interval fields', () => {
    expect(
      fields(courseCrossFieldErrors({ ...base, validityMonths: 0, refresherMonths: null })),
    ).toEqual(['validityMonths'])
    expect(
      fields(courseCrossFieldErrors({ ...base, validityMonths: 12, refresherMonths: 0 })),
    ).toEqual(['refresherMonths'])
  })

  it('refuses a mandatory course that applies to nobody', () => {
    const errors = courseCrossFieldErrors({ ...base, mandatory: true, validityMonths: 12 })
    expect(fields(errors)).toContain('requiredForGroups')
    expect(messageFor(errors, 'requiredForGroups')).toContain('applies to nobody')
  })

  it('accepts a mandatory course targeted by group OR by job', () => {
    expect(
      courseCrossFieldErrors({
        ...base,
        mandatory: true,
        validityMonths: 12,
        requiredForGroups: ['All Employees'],
      }),
    ).toEqual([])
    expect(
      courseCrossFieldErrors({
        ...base,
        mandatory: true,
        validityMonths: 12,
        requiredForJobs: ['Driver'],
      }),
    ).toEqual([])
  })

  it('reports a missing or unusable code', () => {
    expect(fields(courseCrossFieldErrors({ ...base, code: '' }))).toContain('code')
    expect(fields(courseCrossFieldErrors({ ...base, code: 'FA/1' }))).toContain('code')
  })

  it('does not report a field the schema validator already rejected', () => {
    expect(
      courseCrossFieldErrors({ ...base, code: '' }, new Set(['code'])),
    ).toEqual([])
  })
})

describe('validateTrainingCourse', () => {
  it('runs the schema validator and the cross-field rules together', () => {
    const errors = validateTrainingCourse(COURSE_SCHEMA, {
      code: 'FA-1',
      // title is required by the schema; the refresher rule is cross-field. One
      // call has to surface both or a write path could skip one of them.
      courseType: 'Statutory / Regulatory',
      validityMonths: 12,
      refresherMonths: 24,
    })
    expect(fields(errors)).toContain('title')
    expect(fields(errors)).toContain('refresherMonths')
  })

  it('accepts a complete course', () => {
    expect(
      validateTrainingCourse(COURSE_SCHEMA, {
        code: 'FA-1',
        title: 'First Aid at Work',
        courseType: 'Statutory / Regulatory',
        topic: 'First Aid',
        deliveryMode: 'Classroom',
        awardingBody: 'Red Cross',
        validityMonths: 36,
        refresherMonths: 33,
        passMark: 70,
        mandatory: true,
        requiredForGroups: ['First Aiders'],
        requiredForJobs: [],
        description: 'Three-day certificated course.',
      }),
    ).toEqual([])
  })
})

describe('courseTerms', () => {
  it('normalises the three governing numbers', () => {
    expect(courseTerms({ validityMonths: 36, refresherMonths: 33, passMark: 70 })).toEqual({
      validityMonths: 36,
      refresherMonths: 33,
      passMark: 70,
    })
  })

  it('turns a zero or fractional interval into null but keeps a zero pass mark', () => {
    // A pass mark of 0 is meaningful — everyone passes — where a validity of 0 is
    // not, so the two are normalised differently on purpose.
    expect(courseTerms({ validityMonths: 0, refresherMonths: 12.5, passMark: 0 })).toEqual({
      validityMonths: null,
      refresherMonths: null,
      passMark: 0,
    })
  })
})

// ── Session validation ───────────────────────────────────────────────────────

describe('sessionCrossFieldErrors', () => {
  it('accepts a coherent session', () => {
    expect(
      sessionCrossFieldErrors({ courseCode: 'FA-1', heldOn: '2026-08-10' }, TODAY),
    ).toEqual([])
  })

  it('requires a course', () => {
    expect(fields(sessionCrossFieldErrors({ heldOn: '2026-08-10' }))).toEqual(['courseCode'])
  })

  it('rejects a date that is not a date', () => {
    expect(
      fields(sessionCrossFieldErrors({ courseCode: 'FA-1', heldOn: '2026-02-30' })),
    ).toEqual(['heldOn'])
  })

  it('allows a future date for a planned session', () => {
    // A coordinator drafting next month's schedule must not be argued with.
    expect(
      sessionCrossFieldErrors(
        { courseCode: 'FA-1', heldOn: shift(30), status: 'planned' },
        TODAY,
      ),
    ).toEqual([])
  })

  it('refuses a future date on a session marked delivered', () => {
    const errors = sessionCrossFieldErrors(
      { courseCode: 'FA-1', heldOn: shift(30), status: 'delivered' },
      TODAY,
    )
    expect(fields(errors)).toEqual(['heldOn'])
    expect(messageFor(errors, 'heldOn')).toContain('30 days')
  })

  it('accepts a session delivered today', () => {
    expect(
      sessionCrossFieldErrors({ courseCode: 'FA-1', heldOn: TODAY, status: 'delivered' }, TODAY),
    ).toEqual([])
  })

  it('skips the future check when no date for today is supplied', () => {
    expect(
      sessionCrossFieldErrors({ courseCode: 'FA-1', heldOn: shift(30), status: 'delivered' }),
    ).toEqual([])
  })
})

describe('validateTrainingSession', () => {
  it('layers the schema validator over the cross-field rules', () => {
    const errors = validateTrainingSession(
      SESSION_SCHEMA,
      { courseCode: 'FA-1', heldOn: shift(5), siteId: 'site_a', status: 'delivered' },
      TODAY,
    )
    // `status` is not a schema field, so the schema validator reports it as unknown
    // AND the cross-field rule uses it. Both are correct and both surface.
    expect(fields(errors)).toContain('trainerName')
    expect(fields(errors)).toContain('heldOn')
  })
})

// ── Record validation ────────────────────────────────────────────────────────

describe('trainingRecordCrossFieldErrors', () => {
  const passing = {
    outcome: 'Passed',
    courseCode: 'FA-1',
    completedOn: '2026-08-10',
    expiresOn: '2029-08-10',
    validityMonths: 36,
  }

  it('accepts a coherent certification', () => {
    expect(trainingRecordCrossFieldErrors(passing, { today: TODAY })).toEqual([])
  })

  it('accepts a certification that never expires', () => {
    expect(
      trainingRecordCrossFieldErrors(
        { outcome: 'Attended (not assessed)', completedOn: '2026-08-10', expiresOn: null, validityMonths: null },
        { today: TODAY },
      ),
    ).toEqual([])
  })

  it('requires a completion date for anything that certifies', () => {
    const errors = trainingRecordCrossFieldErrors({ ...passing, completedOn: null })
    expect(fields(errors)).toContain('completedOn')
  })

  it('does not require a completion date for a non-attendance', () => {
    expect(
      trainingRecordCrossFieldErrors({
        outcome: 'Did not attend',
        completedOn: null,
        expiresOn: null,
        validityMonths: 36,
      }),
    ).toEqual([])
  })

  it('refuses an expiry date on an outcome that certifies nothing', () => {
    // Stored, the row would sit among the real certificates on a register sorted by
    // expiry and read as "lapsed and needs renewing" rather than "never held".
    const errors = trainingRecordCrossFieldErrors({
      outcome: 'Failed',
      completedOn: '2026-08-10',
      expiresOn: '2029-08-10',
      validityMonths: 36,
    })
    expect(fields(errors)).toContain('expiresOn')
    expect(messageFor(errors, 'expiresOn')).toContain('does not produce a certification')
  })

  it('refuses an expiry before the completion date', () => {
    const errors = trainingRecordCrossFieldErrors({
      ...passing,
      completedOn: '2026-08-10',
      expiresOn: '2026-08-09',
    })
    expect(fields(errors)).toContain('expiresOn')
    expect(messageFor(errors, 'expiresOn')).toContain('expired the day it was issued')
  })

  it('allows an expiry equal to the completion date', () => {
    // A one-day permit-style certification is unusual but not incoherent, and
    // refusing it would be inventing a rule nobody asked for.
    expect(
      trainingRecordCrossFieldErrors({
        ...passing,
        completedOn: '2026-08-10',
        expiresOn: '2026-08-10',
      }),
    ).toEqual([])
  })

  it('refuses a missing expiry when the course’s certification lapses', () => {
    // The loop-closing check. Without it the record sits as `unknown` for ever,
    // appears on no expiry report, and prompts nobody.
    const errors = trainingRecordCrossFieldErrors({ ...passing, expiresOn: null })
    expect(fields(errors)).toContain('expiresOn')
    expect(messageFor(errors, 'expiresOn')).toContain('no expiry report')
  })

  it('skips that check when the record carries no validity snapshot', () => {
    const { validityMonths: _dropped, ...withoutSnapshot } = passing
    expect(
      trainingRecordCrossFieldErrors({ ...withoutSnapshot, expiresOn: null }),
    ).toEqual([])
  })

  it('rejects dates that are not dates', () => {
    const errors = trainingRecordCrossFieldErrors({
      outcome: 'Passed',
      completedOn: '2026-02-30',
      expiresOn: '17/08/2029',
      refresherDueOn: 'soon',
      validityMonths: 36,
    })
    expect(fields(errors)).toContain('completedOn')
    expect(fields(errors)).toContain('expiresOn')
    expect(fields(errors)).toContain('refresherDueOn')
  })

  it('refuses a completion date in the future', () => {
    // A mistyped year is the one data error that makes a certification look BETTER
    // than it is.
    const errors = trainingRecordCrossFieldErrors(
      { ...passing, completedOn: shift(1), expiresOn: shift(1000) },
      { today: TODAY },
    )
    expect(fields(errors)).toContain('completedOn')
    expect(messageFor(errors, 'completedOn')).toContain('1 day in the future')
  })

  it('accepts a completion date of today', () => {
    expect(
      trainingRecordCrossFieldErrors(
        { ...passing, completedOn: TODAY, expiresOn: '2029-08-17' },
        { today: TODAY },
      ),
    ).toEqual([])
  })

  it('skips the future check when today is not supplied', () => {
    expect(
      trainingRecordCrossFieldErrors({ ...passing, completedOn: shift(400), expiresOn: shift(1000) }),
    ).toEqual([])
  })

  it('reports an unrecognised outcome', () => {
    expect(fields(trainingRecordCrossFieldErrors({ ...passing, outcome: 'Done' }))).toContain(
      'outcome',
    )
  })

  it('bounds the score', () => {
    expect(fields(trainingRecordCrossFieldErrors({ ...passing, score: 101 }))).toContain('score')
    expect(fields(trainingRecordCrossFieldErrors({ ...passing, score: -1 }))).toContain('score')
    expect(trainingRecordCrossFieldErrors({ ...passing, score: 0 })).toEqual([])
  })

  it('never inspects a sealed field, so an envelope string is not an error', () => {
    // The server sees `enc:v1:…` for these. A rule that tested their shape would
    // reject every real submission.
    expect(
      trainingRecordCrossFieldErrors({
        ...passing,
        personName: 'enc:v1:abc',
        personId: 'enc:v1:def',
        certificateNo: 'enc:v1:ghi',
        notes: 'enc:v1:jkl',
      }),
    ).toEqual([])
  })

  it('honours alreadyInvalid so a field never collects two messages', () => {
    expect(
      trainingRecordCrossFieldErrors(
        { ...passing, expiresOn: 'nonsense' },
        { alreadyInvalid: new Set(['expiresOn']) },
      ),
    ).toEqual([])
  })
})

describe('recordAgainstCourseErrors', () => {
  it('accepts a pass at or above the pass mark', () => {
    expect(
      recordAgainstCourseErrors(
        { outcome: 'Passed', score: 70 },
        { validityMonths: 36, refresherMonths: null, passMark: 70 },
      ),
    ).toEqual([])
  })

  it('refuses a pass recorded below the pass mark', () => {
    // Certifying it would put an unqualified person on the matrix as qualified.
    const errors = recordAgainstCourseErrors(
      { outcome: 'Passed', score: 69 },
      { validityMonths: 36, refresherMonths: null, passMark: 70 },
    )
    expect(fields(errors)).toEqual(['score', 'outcome'])
    expect(messageFor(errors, 'score')).toContain('below this course’s pass mark')
  })

  it('refuses an unassessed attendance on a course that has an assessment', () => {
    // Otherwise the outcome list is a way to walk through the assessment.
    const errors = recordAgainstCourseErrors(
      { outcome: 'Attended (not assessed)' },
      { validityMonths: 36, refresherMonths: null, passMark: 70 },
    )
    expect(fields(errors)).toEqual(['outcome'])
  })

  it('allows an unassessed attendance on a course with no pass mark', () => {
    expect(
      recordAgainstCourseErrors(
        { outcome: 'Attended (not assessed)' },
        { validityMonths: null, refresherMonths: null, passMark: null },
      ),
    ).toEqual([])
  })

  it('does not fabricate a pass-mark check when no score was recorded', () => {
    expect(
      recordAgainstCourseErrors(
        { outcome: 'Passed' },
        { validityMonths: 36, refresherMonths: null, passMark: 70 },
      ),
    ).toEqual([])
  })

  it('allows a failure below the pass mark, which is the normal case', () => {
    expect(
      recordAgainstCourseErrors(
        { outcome: 'Failed', score: 40 },
        { validityMonths: 36, refresherMonths: null, passMark: 70 },
      ),
    ).toEqual([])
  })
})

describe('validateTrainingRecordBeforeSealing', () => {
  const complete = {
    personName: 'Jane Okafor',
    personId: 'E-4471',
    personKind: 'Employee',
    jobFunction: 'Production Operator',
    siteId: 'site_a',
    courseCode: 'FA-1',
    outcome: 'Passed',
    completedOn: '2026-08-10',
    score: 82,
    expiresOn: '2029-08-10',
    certificateNo: 'RC/2026/8871',
    notes: 'Practical assessment passed.',
  }

  it('accepts a complete record', () => {
    expect(
      validateTrainingRecordBeforeSealing(TRAINING_RECORD_SCHEMA, complete, { today: TODAY }),
    ).toEqual([])
  })

  it('reports both a schema failure and a cross-field failure at once', () => {
    const errors = validateTrainingRecordBeforeSealing(
      TRAINING_RECORD_SCHEMA,
      { ...complete, personName: '', expiresOn: '2026-08-09' },
      { today: TODAY },
    )
    expect(fields(errors)).toContain('personName')
    expect(fields(errors)).toContain('expiresOn')
  })
})

// ── The server's half of the encrypted write path ────────────────────────────

describe('sealed record handling', () => {
  it('names exactly the four fields the browser must seal', () => {
    expect(fieldsRequiringSeal(TRAINING_RECORD_SCHEMA).sort()).toEqual([
      'certificateNo',
      'notes',
      'personId',
      'personName',
    ])
  })

  it('keeps every field compliance is computed from PLAIN', () => {
    // If any of these ever became encrypted, the expiry report could not be
    // produced server-side at all — which is the failure that matters more than
    // any single leak this schema accepts.
    const byKey = new Map(TRAINING_RECORD_SCHEMA.fields.map((x) => [x.key, x]))
    for (const key of ['courseCode', 'expiresOn', 'completedOn', 'outcome', 'siteId', 'jobFunction']) {
      const field = byKey.get(key)
      expect(field, key).toBeDefined()
      expect(isEncrypted(field?.sensitivity ?? 'plain'), key).toBe(false)
    }
  })

  it('seals nothing under the medical key', () => {
    // A competency is personal data, not health data. The medical key is wrapped to
    // three roles only; using it here would lock Site Admins out of their own
    // training register.
    for (const field of TRAINING_RECORD_SCHEMA.fields) {
      expect(field.sensitivity, field.key).not.toBe('encrypted:medical')
    }
  })

  it('accepts a record whose sealed fields arrived sealed', () => {
    expect(
      validateSealedRecord(TRAINING_RECORD_SCHEMA, {
        personName: 'enc:v1:AAAA',
        personId: 'enc:v1:BBBB',
        certificateNo: 'enc:v1:CCCC',
        notes: 'enc:v1:DDDD',
        personKind: 'Employee',
        jobFunction: 'Production Operator',
        siteId: 'site_a',
        courseCode: 'FA-1',
        outcome: 'Passed',
        completedOn: '2026-08-10',
        expiresOn: '2029-08-10',
        score: 82,
      }),
    ).toEqual([])
  })

  it('refuses a person’s name that arrived in the clear', () => {
    // The worst possible outcome for this module: a field marked encrypted whose
    // write path stored plaintext. This is the server-side backstop for it.
    const errors = validateSealedRecord(TRAINING_RECORD_SCHEMA, {
      personName: 'Jane Okafor',
      siteId: 'site_a',
      courseCode: 'FA-1',
      outcome: 'Passed',
    })
    expect(fields(errors)).toContain('personName')
    expect(messageFor(errors, 'personName')).toContain('must be encrypted')
  })

  it('still enforces that a required sealed field is present', () => {
    const errors = validateSealedRecord(TRAINING_RECORD_SCHEMA, {
      siteId: 'site_a',
      courseCode: 'FA-1',
      outcome: 'Passed',
    })
    expect(fields(errors)).toContain('personName')
  })
})

// ── The schemas themselves ───────────────────────────────────────────────────

describe('the three shipped schemas', () => {
  it('are structurally valid', () => {
    // A duplicate key, a dangling visibility condition or an optionless select
    // produces a form that cannot be filled in rather than an error message.
    for (const [moduleId, schema] of Object.entries(TRAINING_SCHEMAS)) {
      expect(validateSchema(schema), moduleId).toEqual([])
    }
  })

  it('carry the module id they are keyed under', () => {
    for (const [moduleId, schema] of Object.entries(TRAINING_SCHEMAS)) {
      expect(schema.moduleId).toBe(moduleId)
    }
    expect(Object.keys(TRAINING_SCHEMAS).sort()).toEqual(
      [COURSE_MODULE_ID, SESSION_MODULE_ID, TRAINING_RECORD_MODULE_ID].sort(),
    )
  })

  it('declare an SLA only for stages that exist', () => {
    for (const schema of Object.values(TRAINING_SCHEMAS)) {
      for (const stage of Object.keys(schema.granularity.slaDays)) {
        expect(schema.granularity.workflow).toContain(stage)
      }
    }
  })

  it('give the course catalogue no site field, because it belongs to no site', () => {
    expect(COURSE_FIELDS.some((x) => x.type === 'site')).toBe(false)
  })

  it('place sessions and records at a site', () => {
    for (const schema of [SESSION_SCHEMA, TRAINING_RECORD_SCHEMA]) {
      const site = schema.fields.find((x) => x.key === 'siteId')
      expect(site?.type).toBe('site')
      expect(site?.required).toBe(true)
    }
  })

  it('classify courses by the same list the vocabulary declares', () => {
    expect(COURSE_SCHEMA.granularity.classifications).toEqual([...COURSE_TYPES])
  })

  it('orders every field distinctly, so the form does not reshuffle', () => {
    for (const [moduleId, schema] of Object.entries(TRAINING_SCHEMAS)) {
      const orders = orderedFields(schema).map((x) => x.order)
      expect(new Set(orders).size, moduleId).toBe(orders.length)
    }
  })

  it('marks every shipped field as core', () => {
    // Anything a query filters on, a rule reads or a compliance report needs is
    // defined in code. An org that could delete `expiresOn` would break the one
    // report that prevents a silent lapse.
    for (const schema of Object.values(TRAINING_SCHEMAS)) {
      for (const field of schema.fields) expect(field.core, field.key).toBe(true)
    }
  })
})

// ── Authority ────────────────────────────────────────────────────────────────

const principal = (assignments: ReadonlyArray<[Role, string | null]>): Principal => ({
  uid: 'u1',
  orgId: 'org1',
  assignments: assignments.map(([role, scopeId]) => ({ role, scopeId })),
})

const NORTH_SITE: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const SOUTH_SITE: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }

const admin = principal([['admin', null]])
const regionAdmin = principal([['region_admin', 'North']])
const entityAdmin = principal([['entity_admin', 'COCO']])
const siteAdmin = principal([['site_admin', 'site_a']])
const employee = principal([['employee', 'site_a']])

describe('authority: the course catalogue is org-wide', () => {
  it('lets an Admin author it', () => {
    expect(canCreateTrainingCourse(admin)).toBe(true)
    expect(canUpdateTrainingCourse(admin)).toBe(true)
  })

  it('refuses every scoped role, including a Region Admin', () => {
    // Not a policy in this file: a course has no placement, so its target is
    // ORG_WIDE and `assignmentCovers` returns false for any scoped grant. Pinned
    // here because it is surprising and because it is deliberate — a course's
    // validity period is the definition of compliance for every site at once.
    for (const p of [regionAdmin, entityAdmin, siteAdmin, employee]) {
      expect(canCreateTrainingCourse(p)).toBe(false)
      expect(canUpdateTrainingCourse(p)).toBe(false)
    }
  })

  it('lets everyone with any training grant READ it', () => {
    // Otherwise a Site Admin could not see the courses their own people must take.
    for (const p of [admin, regionAdmin, entityAdmin, siteAdmin, employee]) {
      expect(canViewTrainingCatalogue(p)).toBe(true)
    }
  })

  it('refuses a principal with no assignments at all', () => {
    expect(canViewTrainingCatalogue(principal([]))).toBe(false)
  })
})

describe('authority: sessions and records are scoped', () => {
  it('lets a Site Admin author training at their own site', () => {
    // Unlike the risk register: SITE_ADMIN_WRITABLE includes 'training'.
    expect(canCreateTrainingRecord(siteAdmin, NORTH_SITE)).toBe(true)
    expect(canUpdateTrainingSession(siteAdmin, NORTH_SITE, NORTH_SITE)).toBe(true)
  })

  it('confines a Site Admin to their own site', () => {
    expect(canCreateTrainingRecord(siteAdmin, SOUTH_SITE)).toBe(false)
  })

  it('gives an Employee read and nothing else', () => {
    expect(canViewTraining(employee, NORTH_SITE)).toBe(true)
    expect(canCreateTrainingRecord(employee, NORTH_SITE)).toBe(false)
    expect(canDeleteTrainingRecord(employee, NORTH_SITE)).toBe(false)
  })

  it('withholds delete from a Site Admin', () => {
    // Removing a certification from the register is a wider decision than
    // recording one: an audit asks "was this person trained on the day".
    expect(canDeleteTrainingRecord(siteAdmin, NORTH_SITE)).toBe(false)
    expect(canDeleteTrainingRecord(regionAdmin, NORTH_SITE)).toBe(true)
  })

  it('needs authority over BOTH placements to move a session', () => {
    // Checking only the incoming placement would let a North Region Admin pull a
    // South session into their own scope; checking only the existing one would let
    // them push one out of anyone else's oversight.
    expect(canUpdateTrainingSession(regionAdmin, NORTH_SITE, SOUTH_SITE)).toBe(false)
    expect(canUpdateTrainingSession(regionAdmin, SOUTH_SITE, NORTH_SITE)).toBe(false)
    expect(canUpdateTrainingSession(admin, NORTH_SITE, SOUTH_SITE)).toBe(true)
  })

  it('lets an Entity Admin reach across regions within their entity', () => {
    // Region and entity are independent axes, not levels of one hierarchy.
    expect(canViewTraining(entityAdmin, NORTH_SITE)).toBe(true)
    expect(canViewTraining(entityAdmin, SOUTH_SITE)).toBe(false)
  })
})

describe('trainingTarget', () => {
  it('is the placement and nothing else', () => {
    expect(
      trainingTarget({ siteId: 'site_a', region: 'North', entity: 'COCO' }),
    ).toEqual(NORTH_SITE)
  })
})
