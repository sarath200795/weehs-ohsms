import { describe, expect, it } from 'vitest'
import {
  INCIDENT_CLASSIFICATIONS,
  NOTIFICATION_DAYS,
  canClose,
  closureBlockers,
  counterKey,
  formatRefNo,
  combineOccurredAt,
  formatPeople,
  incidentCrossFieldErrors,
  notificationStatus,
  parsePeople,
  splitOccurredAt,
  requiresInjuryRecord,
  warrantsInvestigation,
  yearOf,
  type ClosureContext,
  type IncidentPerson,
} from './incident'
import type { ModuleSchema } from './schema'

const TODAY = '2026-08-17'

const context = (over: Partial<ClosureContext> = {}): ClosureContext => ({
  incident: {
    classification: 'lost_time',

    reportable: false,
    notifiedAt: null,
  },
  injuryCount: 1,
  hasProbableCause: true,
  openActionCount: 0,
  ...over,
})

const codes = (c: ClosureContext) => closureBlockers(c).map((b) => b.code)

describe('when an injury record is mandatory', () => {
  // LTIFR and severity rate are counted per injured person, so a missing injury row
  // silently understates the organisation's harm rate — the metric a regulator reads.
  it('requires one for the three harm classifications', () => {
    expect(requiresInjuryRecord('first_aid')).toBe(true)
    expect(requiresInjuryRecord('lost_time')).toBe(true)
    expect(requiresInjuryRecord('reportable')).toBe(true)
  })

  it('does not require one where nobody was hurt', () => {
    expect(requiresInjuryRecord('near_miss')).toBe(false)
    expect(requiresInjuryRecord('property_damage')).toBe(false)
  })

  it('does not require one for an unrecognised classification', () => {
    // An org's custom classification must not inherit a mandatory injury report by
    // accident.
    expect(requiresInjuryRecord('custom_thing')).toBe(false)
  })
})

describe('when an investigation is warranted', () => {
  it('is warranted for everything except a near miss', () => {
    for (const c of INCIDENT_CLASSIFICATIONS) {
      expect(warrantsInvestigation(c)).toBe(c !== 'near_miss')
    }
  })

  it('deliberately does not force investigation of near misses', () => {
    // Forcing it suppresses reporting, which costs more than the investigations gain.
    // An org that wants it can require probable cause through their own schema.
    expect(warrantsInvestigation('near_miss')).toBe(false)
  })
})

describe('reference numbers', () => {
  it('formats as prefix-site-year-sequence, zero-padded', () => {
    expect(formatRefNo({ prefix: 'INC', siteCode: 'BLR-001', year: 2026, sequence: 14 })).toBe(
      'INC-BLR001-2026-014',
    )
  })

  it('strips punctuation so a reference survives being read aloud and typed back', () => {
    expect(formatRefNo({ prefix: 'INC', siteCode: 'del/002 ', year: 2026, sequence: 7 })).toBe(
      'INC-DEL002-2026-007',
    )
  })

  it('does not truncate a sequence past three digits', () => {
    expect(formatRefNo({ prefix: 'INC', siteCode: 'BLR001', year: 2026, sequence: 1234 })).toBe(
      'INC-BLR001-2026-1234',
    )
  })
})

describe('counter keys encode exactly what the schema resets on', () => {
  const schema = (scope: 'org' | 'site', reset: 'never' | 'yearly'): ModuleSchema => ({
    moduleId: 'incidents',
    version: 1,
    granularity: {
      captureLevel: 'site',
      classifications: [],
      workflow: ['reporting'],
      slaDays: {},
      numbering: { prefix: 'INC', scope, reset },
    },
    fields: [],
    updatedAt: '',
    updatedBy: '',
  })

  it('separates per-site yearly counters', () => {
    expect(counterKey(schema('site', 'yearly'), 'BLR-001', 2026)).toBe('incidents__BLR001__2026')
    // A different site and a different year must not share a counter, or two
    // incidents would receive the same reference.
    expect(counterKey(schema('site', 'yearly'), 'DEL-001', 2026)).not.toBe(
      counterKey(schema('site', 'yearly'), 'BLR-001', 2026),
    )
    expect(counterKey(schema('site', 'yearly'), 'BLR-001', 2027)).not.toBe(
      counterKey(schema('site', 'yearly'), 'BLR-001', 2026),
    )
  })

  it('collapses the site when numbering is org-wide', () => {
    expect(counterKey(schema('org', 'yearly'), 'BLR-001', 2026)).toBe('incidents__ORG__2026')
    expect(counterKey(schema('org', 'yearly'), 'DEL-001', 2026)).toBe('incidents__ORG__2026')
  })

  it('collapses the year when the sequence never resets', () => {
    expect(counterKey(schema('site', 'never'), 'BLR-001', 2026)).toBe('incidents__BLR001__ALL')
    expect(counterKey(schema('site', 'never'), 'BLR-001', 2027)).toBe('incidents__BLR001__ALL')
  })
})

describe('yearOf', () => {
  it('reads the year from the occurrence instant', () => {
    expect(yearOf('2026-08-17T09:00:00.000Z', TODAY)).toBe(2026)
  })

  it('falls back to the SUPPLIED date for an unreadable occurrence, not the clock', () => {
    // A counter key containing NaN would collide across every bad record.
    // Falls back to the supplied date, not the server's clock. The previous assertion
    // here was `toBeGreaterThan(2000)`, which passes in any year and would have kept
    // passing if the fallback broke completely.
    expect(yearOf('nonsense', TODAY)).toBe(2026)
    expect(yearOf('nonsense', '1999-01-01')).toBe(1999)
  })
})

describe('statutory notification', () => {
  const base = { reportable: true, notifiedAt: null, occurredAt: '2026-08-10T09:00:00.000Z' }

  it('is not applicable when the incident is not reportable', () => {
    expect(notificationStatus({ ...base, reportable: false }, TODAY).state).toBe('not_reportable')
  })

  it('is settled once a notification date is recorded', () => {
    expect(
      notificationStatus({ ...base, notifiedAt: '2026-08-11T00:00:00.000Z' }, TODAY).state,
    ).toBe('notified')
  })

  it('counts down to the deadline', () => {
    const status = notificationStatus(base, TODAY)
    expect(status.state).toBe('due')
    expect(status.deadline).toBe('2026-08-20')
    expect(status.daysRemaining).toBe(3)
  })

  it('is due, not overdue, on the deadline itself', () => {
    const status = notificationStatus(base, '2026-08-20')
    expect(status.state).toBe('due')
    expect(status.daysRemaining).toBe(0)
  })

  it('is overdue the day after', () => {
    const status = notificationStatus(base, '2026-08-21')
    expect(status.state).toBe('overdue')
    expect(status.daysRemaining).toBe(-1)
  })

  it('treats an unreadable occurrence date as due now, not as plenty of time', () => {
    // Being early costs an email; being late costs a prosecution.
    const status = notificationStatus({ ...base, occurredAt: 'nonsense' }, TODAY)
    expect(status.state).toBe('due')
    expect(status.daysRemaining).toBeNull()
  })

  it('uses the named window rather than scattered arithmetic', () => {
    expect(NOTIFICATION_DAYS).toBe(10)
  })
})

describe('closure blockers', () => {
  it('permits closing a complete incident', () => {
    expect(closureBlockers(context())).toEqual([])
    expect(canClose(context())).toBe(true)
  })

  it('blocks a harm classification with no injury record', () => {
    expect(codes(context({ injuryCount: 0 }))).toContain('missing_injury_record')
  })

  it('does not demand an injury record for a near miss', () => {
    const nearMiss = context({
      incident: { classification: 'near_miss', reportable: false, notifiedAt: null },
      injuryCount: 0,
      hasProbableCause: false,
    })
    // Also no probable cause demanded — near misses are not forced to be investigated.
    expect(closureBlockers(nearMiss)).toEqual([])
  })

  it('blocks while any corrective action is open', () => {
    const withOpen = context({
      incident: {
        classification: 'lost_time',
        reportable: false,
        notifiedAt: null,
      },
      openActionCount: 1,
    })
    expect(codes(withOpen)).toContain('open_actions')
  })

  it('permits closing when every action is done', () => {
    const allDone = context({
      incident: {
        classification: 'lost_time',
        reportable: false,
        notifiedAt: null,
      },
      openActionCount: 0,
    })
    expect(closureBlockers(allDone)).toEqual([])
  })

  it('counts open actions in the message so the number is actionable', () => {
    const withOpen = context({
      incident: {
        classification: 'lost_time',
        reportable: false,
        notifiedAt: null,
      },
      openActionCount: 3,
    })
    expect(closureBlockers(withOpen).find((b) => b.code === 'open_actions')?.message).toContain('3')
  })

  it('blocks an investigable incident with no probable cause', () => {
    expect(codes(context({ hasProbableCause: false }))).toContain('no_probable_cause')
  })

  it('blocks a reportable incident that has not been notified', () => {
    const unnotified = context({
      incident: {
        classification: 'reportable',
        reportable: true,
        notifiedAt: null,
      },
    })
    expect(codes(unnotified)).toContain('not_notified')
  })

  it('permits closing once the notification is recorded', () => {
    const notified = context({
      incident: {
        classification: 'reportable',
        reportable: true,
        notifiedAt: '2026-08-12T00:00:00.000Z',
      },
    })
    expect(closureBlockers(notified)).toEqual([])
  })

  it('reports every blocker at once, not one at a time', () => {
    // Fixing one thing and being told about the next is the worst version of this.
    const bad = context({
      incident: {
        classification: 'reportable',
        reportable: true,
        notifiedAt: null,
      },
      injuryCount: 0,
      hasProbableCause: false,
      openActionCount: 1,
    })
    expect(codes(bad).sort()).toEqual([
      'missing_injury_record',
      'no_probable_cause',
      'not_notified',
      'open_actions',
    ])
  })
})

describe('cross-field validation', () => {
  it('rejects an occurrence date in the future', () => {
    // Usually a mistyped year, and it silently distorts every time-based metric.
    const errors = incidentCrossFieldErrors({ occurredAt: '2027-01-01T00:00:00.000Z' }, TODAY)
    expect(errors.map((e) => e.field)).toContain('occurredAt')
  })

  it('accepts today', () => {
    expect(incidentCrossFieldErrors({ occurredAt: `${TODAY}T09:00:00.000Z` }, TODAY)).toEqual([])
  })

  it('accepts a past date', () => {
    expect(incidentCrossFieldErrors({ occurredAt: '2020-01-01T00:00:00.000Z' }, TODAY)).toEqual([])
  })

  it('rejects a reportable near miss', () => {
    const errors = incidentCrossFieldErrors(
      { classification: 'near_miss', reportable: true },
      TODAY,
    )
    expect(errors.map((e) => e.field)).toContain('reportable')
  })

  it('accepts a reportable lost-time incident', () => {
    expect(
      incidentCrossFieldErrors({ classification: 'lost_time', reportable: true }, TODAY),
    ).toEqual([])
  })

  it('says nothing about fields the schema already validates', () => {
    // No duplicate messages for a missing required field.
    expect(incidentCrossFieldErrors({}, TODAY)).toEqual([])
  })
})

describe('the date and the time it happened', () => {
  // The defect this replaces: the field was labelled "Date and time it happened" and
  // rendered a date picker, so the time of day could not be recorded at all.
  it('combines a date and a wall-clock time into one stored instant', () => {
    expect(combineOccurredAt('2026-03-04', '23:40')).toBe('2026-03-04T23:40')
  })

  it('does not apply a time zone, so the calendar date cannot move', () => {
    // A late-evening incident normalised to UTC would change its DATE, and with it the
    // year on the reference number and the day the statutory clock starts.
    const stored = combineOccurredAt('2026-03-04', '23:40')
    expect(yearOf(stored, TODAY)).toBe(2026)
    expect(stored.slice(0, 10)).toBe('2026-03-04')
  })

  it('keeps the date alone when no time was recorded', () => {
    // Better an honest date than a fabricated midnight.
    expect(combineOccurredAt('2026-03-04', '')).toBe('2026-03-04')
  })

  it('keeps the date alone when the time is unreadable', () => {
    expect(combineOccurredAt('2026-03-04', '25:00')).toBe('2026-03-04')
    expect(combineOccurredAt('2026-03-04', 'half nine')).toBe('2026-03-04')
  })

  it('produces nothing at all without a date to anchor to', () => {
    expect(combineOccurredAt('', '09:15')).toBe('')
  })

  it('splits its own output back into the two inputs', () => {
    expect(splitOccurredAt('2026-03-04T23:40')).toEqual({ date: '2026-03-04', time: '23:40' })
  })

  it('splits a full ISO instant written before the split existed', () => {
    // Records created by the old single-date form, and by the server's own fallback.
    expect(splitOccurredAt('2026-03-04T09:00:00.000Z')).toEqual({
      date: '2026-03-04',
      time: '09:00',
    })
  })

  it('reports no time for a date-only value rather than inventing midnight', () => {
    expect(splitOccurredAt('2026-03-04')).toEqual({ date: '2026-03-04', time: '' })
  })

  it('reports nothing for a value it cannot read', () => {
    expect(splitOccurredAt(null)).toEqual({ date: '', time: '' })
    expect(splitOccurredAt('')).toEqual({ date: '', time: '' })
    expect(splitOccurredAt(20260304)).toEqual({ date: '', time: '' })
  })

  it('round-trips every hour of the day', () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const time = `${String(hour).padStart(2, '0')}:07`
      expect(splitOccurredAt(combineOccurredAt('2026-03-04', time)).time).toBe(time)
    }
  })
})

describe('people named on an incident', () => {
  const person = (over: Partial<IncidentPerson> = {}): IncidentPerson => ({
    name: '',
    role: '',
    organisation: '',
    ...over,
  })

  it('writes one legible line per person', () => {
    expect(
      formatPeople([
        person({ name: 'Priya Nair', role: 'Lead investigator' }),
        person({ name: 'Tom Reilly', role: 'Witness', organisation: 'Delta Contracting' }),
      ]),
    ).toBe('Priya Nair — Lead investigator\nTom Reilly — Witness — Delta Contracting')
  })

  it('drops trailing empty parts rather than leaving punctuation', () => {
    expect(formatPeople([person({ name: 'Priya Nair' })])).toBe('Priya Nair')
  })

  it('keeps an empty part that has a filled one after it', () => {
    // Positions are what the parser reads; collapsing the gap would move an employer
    // into the role column.
    const rows = [person({ name: 'Tom Reilly', organisation: 'Delta Contracting' })]
    expect(parsePeople(formatPeople(rows))).toEqual(rows)
  })

  it('drops a row somebody added and never filled in', () => {
    expect(formatPeople([person({ name: '  ' }), person({ name: 'Priya Nair' })])).toBe(
      'Priya Nair',
    )
  })

  it('round-trips a full roster', () => {
    const rows = [
      person({ name: 'Priya Nair', role: 'Lead investigator', organisation: 'Acme' }),
      person({ name: 'Tom Reilly', role: 'Witness' }),
      person({ name: 'Sam Okafor' }),
    ]
    expect(parsePeople(formatPeople(rows))).toEqual(rows)
  })

  it('reads a line that was typed by hand without the separator', () => {
    // The value may predate the editor. Refusing to parse it would delete a person
    // from the record on the next save.
    expect(parsePeople('Priya Nair')).toEqual([{ name: 'Priya Nair', role: '', organisation: '' }])
  })

  it('ignores blank lines', () => {
    expect(parsePeople('Priya Nair\n\n   \nTom Reilly')).toHaveLength(2)
  })

  it('reads nothing from a value that is not text', () => {
    expect(parsePeople(null)).toEqual([])
    expect(parsePeople(undefined)).toEqual([])
    expect(parsePeople(['Priya Nair'])).toEqual([])
  })
})
