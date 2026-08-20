import { describe, expect, it } from 'vitest'
import {
  AED_DEFECTS,
  DEFECTS_BY_KIND,
  DEFECT_NOTE_MAX,
  DUE_LEVEL_LABELS,
  DUE_LEVEL_RANK,
  DUE_SOON_DAYS,
  EQUIPMENT_KINDS,
  EQUIPMENT_STATUSES,
  EXTINGUISHER_DEFECTS,
  FAS_DEFECTS,
  OTHER_DEFECT_CODE,
  applyDefectReport,
  canCreateEquipment,
  canDeleteEquipment,
  canReportEquipmentDefect,
  canUpdateEquipment,
  canViewEquipment,
  defectDefinition,
  defectsFor,
  dueLevelFor,
  dueState,
  dueSummary,
  equipmentTarget,

  isServiceable,
  isUsableSerialNo,
  sortEquipmentByUrgency,
  statusAfterDefect,
  validateDefectReport,
  validateEquipment,
  type EquipmentAsset,
  type EquipmentInput,
} from './equipment'
import { daysBetween, isCalendarDate } from './base'
import { DEFAULT_SCHEMAS } from './schema-defaults'
import { validateAgainstSchema, visibleFields } from './schema'
import type { Principal, RecordTarget } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// The boundary tests below are the point of this file. An off-by-one in dueState
// means a fire extinguisher reads as compliant when it is not, which is the one
// failure in this module that could contribute to someone being hurt.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

const extinguisher = (over: Partial<EquipmentInput> = {}): Partial<EquipmentInput> => ({
  kind: 'Fire Extinguisher',
  serialNo: 'FE-0001',
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  locationDetail: 'Ground floor, near reception',
  extinguisherType: 'ABC',
  capacity: '6 Kg',
  fasDeviceType: null,
  dateOfDeployment: '2024-01-15',
  dateOfNextRefill: shift(200),
  dateOfNextHPT: shift(400),
  dateOfNextService: null,
  status: 'active',
  defects: [],
  schemaVersion: 1,
  ...over,
})

const aed = (over: Partial<EquipmentInput> = {}): Partial<EquipmentInput> => ({
  kind: 'AED',
  serialNo: 'AED-0001',
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  locationDetail: 'Reception wall cabinet',
  extinguisherType: null,
  capacity: null,
  fasDeviceType: null,
  dateOfDeployment: '2024-01-15',
  dateOfNextRefill: null,
  dateOfNextHPT: null,
  dateOfNextService: shift(90),
  status: 'active',
  defects: [],
  schemaVersion: 1,
  ...over,
})

const fas = (over: Partial<EquipmentInput> = {}): Partial<EquipmentInput> =>
  aed({
    kind: 'Fire Alarm Device',
    serialNo: 'FAS-0001',
    fasDeviceType: 'Smoke Detector',
    ...over,
  })

/** Cast a fixture to the stored shape. The fixtures are deliberately partial. */
const asAsset = (input: Partial<EquipmentInput>): EquipmentAsset =>
  input as unknown as EquipmentAsset

const fields = (errors: ReturnType<typeof validateEquipment>) => errors.map((e) => e.field)

// ── Calendar arithmetic ──────────────────────────────────────────────────────

describe('isCalendarDate', () => {
  it('accepts a real date', () => {
    expect(isCalendarDate('2026-08-17')).toBe(true)
  })

  it('rejects a date that matches the shape but does not exist', () => {
    // The pattern alone would let this through, and a nonsense date in the store
    // makes every later due calculation unexplainable.
    expect(isCalendarDate('2026-02-30')).toBe(false)
    expect(isCalendarDate('2026-13-01')).toBe(false)
    expect(isCalendarDate('2026-00-10')).toBe(false)
  })

  it('accepts a leap day in a leap year and rejects it otherwise', () => {
    expect(isCalendarDate('2024-02-29')).toBe(true)
    expect(isCalendarDate('2026-02-29')).toBe(false)
  })

  it('rejects instants, partial dates and non-strings', () => {
    expect(isCalendarDate('2026-08-17T09:00:00.000Z')).toBe(false)
    expect(isCalendarDate('2026-8-17')).toBe(false)
    expect(isCalendarDate('2026-08')).toBe(false)
    expect(isCalendarDate('')).toBe(false)
    expect(isCalendarDate(null)).toBe(false)
    expect(isCalendarDate(20260817)).toBe(false)
  })
})

describe('daysBetween', () => {
  it('is zero for the same day', () => {
    expect(daysBetween(TODAY, TODAY)).toBe(0)
  })

  it('counts forwards and backwards', () => {
    expect(daysBetween(TODAY, shift(1))).toBe(1)
    expect(daysBetween(TODAY, shift(-1))).toBe(-1)
    expect(daysBetween(TODAY, shift(365))).toBe(365)
  })

  it('crosses a month and a year boundary correctly', () => {
    expect(daysBetween('2026-08-31', '2026-09-01')).toBe(1)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2) // leap year
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1)
  })

  it('is unaffected by a daylight-saving transition between the dates', () => {
    // Counted in UTC day numbers, so a 23- or 25-hour local day cannot round the
    // difference the wrong way.
    expect(daysBetween('2026-03-01', '2026-04-01')).toBe(31)
    expect(daysBetween('2026-10-01', '2026-11-01')).toBe(31)
  })
})

// ── dueLevelFor: the boundaries ──────────────────────────────────────────────

describe('dueLevelFor boundaries', () => {
  it('DUE_SOON_DAYS is 30', () => {
    expect(DUE_SOON_DAYS).toBe(30)
  })

  it('yesterday is overdue', () => {
    expect(dueLevelFor(shift(-1), TODAY)).toEqual({ level: 'overdue', daysUntil: -1 })
  })

  it('a year ago is overdue', () => {
    expect(dueLevelFor(shift(-365), TODAY).level).toBe('overdue')
  })

  it('exactly today is due_soon, not overdue', () => {
    // There is still a working day left in which to do it. Calling it overdue at
    // 00:01 sends someone to a contractor a day early.
    expect(dueLevelFor(TODAY, TODAY)).toEqual({ level: 'due_soon', daysUntil: 0 })
  })

  it('tomorrow is due_soon', () => {
    expect(dueLevelFor(shift(1), TODAY)).toEqual({ level: 'due_soon', daysUntil: 1 })
  })

  it('exactly 30 days away is due_soon — the window is inclusive', () => {
    // The dangerous off-by-one: an exclusive bound here means a cylinder due in
    // exactly a month reads as in date, and a monthly round never sees it.
    expect(dueLevelFor(shift(30), TODAY)).toEqual({ level: 'due_soon', daysUntil: 30 })
  })

  it('29 days away is due_soon', () => {
    expect(dueLevelFor(shift(29), TODAY).level).toBe('due_soon')
  })

  it('31 days away is ok — one day outside the window', () => {
    expect(dueLevelFor(shift(31), TODAY)).toEqual({ level: 'ok', daysUntil: 31 })
  })

  it('far in the future is ok', () => {
    expect(dueLevelFor(shift(400), TODAY).level).toBe('ok')
  })

  it('no date at all is unknown, never ok', () => {
    expect(dueLevelFor(null, TODAY)).toEqual({ level: 'unknown', daysUntil: null })
    expect(dueLevelFor(undefined, TODAY)).toEqual({ level: 'unknown', daysUntil: null })
    expect(dueLevelFor('', TODAY)).toEqual({ level: 'unknown', daysUntil: null })
  })

  it('an unparseable date is unknown rather than silently ok', () => {
    expect(dueLevelFor('2026-02-30', TODAY).level).toBe('unknown')
    expect(dueLevelFor('next tuesday', TODAY).level).toBe('unknown')
  })

  it('every date falls in exactly one bucket around the boundaries', () => {
    // Walks the whole neighbourhood of both boundaries so no gap or overlap can
    // hide between the individual cases above.
    for (let d = -3; d <= 34; d += 1) {
      const { level } = dueLevelFor(shift(d), TODAY)
      const expected = d < 0 ? 'overdue' : d <= DUE_SOON_DAYS ? 'due_soon' : 'ok'
      expect(level, `${d} days away`).toBe(expected)
    }
  })

  it('throws when today is malformed rather than reporting everything ok', () => {
    // Reassuring an operator that an entire estate is compliant because a clock
    // handed us rubbish is the worst available failure.
    expect(() => dueLevelFor(shift(400), 'not-a-date')).toThrow(/YYYY-MM-DD/)
    expect(() => dueLevelFor(null, '')).toThrow(TypeError)
  })

  it('works across a year boundary', () => {
    expect(dueLevelFor('2027-01-01', '2026-12-31').level).toBe('due_soon')
    expect(dueLevelFor('2026-12-31', '2027-01-01').level).toBe('overdue')
    // 1 Jan to 31 Jan is 30 days — inside the window, by one day.
    expect(dueLevelFor('2027-01-31', '2027-01-01')).toEqual({ level: 'due_soon', daysUntil: 30 })
    expect(dueLevelFor('2027-02-01', '2027-01-01')).toEqual({ level: 'ok', daysUntil: 31 })
  })
})

// ── dueState ─────────────────────────────────────────────────────────────────

describe('dueState for an extinguisher', () => {
  it('reports both the refill and the pressure-test clock', () => {
    const state = dueState(asAsset(extinguisher()), TODAY)
    expect(state.entries.map((e) => e.key)).toEqual(['dateOfNextRefill', 'dateOfNextHPT'])
    expect(state.entries.map((e) => e.label)).toEqual(['Refill', 'Pressure test'])
    expect(state.worst).toBe('ok')
  })

  it('takes the worst of the two', () => {
    const state = dueState(asAsset(extinguisher({ dateOfNextRefill: shift(400), dateOfNextHPT: shift(-1) })),
      TODAY,
    )
    expect(state.worst).toBe('overdue')
  })

  it('an overdue refill outranks a due-soon pressure test', () => {
    const state = dueState(asAsset(extinguisher({ dateOfNextRefill: shift(-5), dateOfNextHPT: shift(10) })),
      TODAY,
    )
    expect(state.worst).toBe('overdue')
  })

  it('a missing pressure-test date makes the asset unknown, not ok', () => {
    const state = dueState(asAsset(extinguisher({ dateOfNextRefill: shift(400), dateOfNextHPT: null })),
      TODAY,
    )
    expect(state.entries[1]?.level).toBe('unknown')
    expect(state.worst).toBe('unknown')
  })

  it('a known failure outranks a missing date', () => {
    // overdue and due_soon both rank worse than unknown: a known failure against a
    // known date is more actionable than a gap in the record.
    expect(
      dueState(asAsset(extinguisher({ dateOfNextRefill: shift(-1), dateOfNextHPT: null })),
        TODAY,
      ).worst,
    ).toBe('overdue')
    expect(
      dueState(asAsset(extinguisher({ dateOfNextRefill: shift(5), dateOfNextHPT: null })),
        TODAY,
      ).worst,
    ).toBe('due_soon')
  })

  it('ignores the AED service clock even if one is stored', () => {
    const state = dueState(asAsset(extinguisher({ dateOfNextService: shift(-500) })),
      TODAY,
    )
    expect(state.entries.map((e) => e.key)).not.toContain('dateOfNextService')
    expect(state.worst).toBe('ok')
  })

  it('carries daysUntil so a list can say how late something is', () => {
    const state = dueState(asAsset(extinguisher({ dateOfNextRefill: shift(-12), dateOfNextHPT: shift(3) })),
      TODAY,
    )
    expect(state.entries[0]?.daysUntil).toBe(-12)
    expect(state.entries[1]?.daysUntil).toBe(3)
  })
})

describe('dueState for AED and fire alarm devices', () => {
  it('reports the single service clock', () => {
    for (const asset of [aed(), fas()]) {
      const state = dueState(asAsset(asset), TODAY)
      expect(state.entries.map((e) => e.key)).toEqual(['dateOfNextService'])
      expect(state.worst).toBe('ok')
    }
  })

  it('holds the same boundaries as an extinguisher', () => {
    expect(dueState(asAsset(aed({ dateOfNextService: TODAY })), TODAY).worst).toBe('due_soon')
    expect(dueState(asAsset(aed({ dateOfNextService: shift(30) })), TODAY).worst).toBe('due_soon')
    expect(dueState(asAsset(aed({ dateOfNextService: shift(31) })), TODAY).worst).toBe('ok')
    expect(dueState(asAsset(aed({ dateOfNextService: shift(-1) })), TODAY).worst).toBe('overdue')
    expect(dueState(asAsset(aed({ dateOfNextService: null })), TODAY).worst).toBe('unknown')
  })

  it('never reports a refill clock', () => {
    const state = dueState(asAsset(fas({ dateOfNextRefill: shift(-900) })), TODAY)
    expect(state.entries).toHaveLength(1)
    expect(state.worst).toBe('ok')
  })
})

describe('dueState for an unrecognised kind', () => {
  it('is unknown with no entries, never ok', () => {
    // A record whose kind nothing recognises is a record whose compliance cannot
    // be established. Saying 'ok' would be a claim we cannot support.
    const state = dueState({ kind: 'Sprinkler' } as unknown as EquipmentAsset, TODAY)
    expect(state.entries).toEqual([])
    expect(state.worst).toBe('unknown')
  })
})

describe('urgency ordering', () => {
  it('ranks worst first, with unknown between due_soon and ok', () => {
    expect(DUE_LEVEL_RANK.overdue).toBeLessThan(DUE_LEVEL_RANK.due_soon)
    expect(DUE_LEVEL_RANK.due_soon).toBeLessThan(DUE_LEVEL_RANK.unknown)
    expect(DUE_LEVEL_RANK.unknown).toBeLessThan(DUE_LEVEL_RANK.ok)
  })

  it('gives every level a word, so colour is never the only signal', () => {
    for (const level of Object.keys(DUE_LEVEL_RANK)) {
      expect(DUE_LEVEL_LABELS[level as keyof typeof DUE_LEVEL_LABELS]).toBeTruthy()
    }
  })

  it('sorts a mixed list worst first', () => {
    const assets = [
      extinguisher({ serialNo: 'C', dateOfNextRefill: shift(400), dateOfNextHPT: shift(400) }),
      extinguisher({ serialNo: 'A', dateOfNextRefill: shift(-1), dateOfNextHPT: shift(400) }),
      extinguisher({ serialNo: 'B', dateOfNextRefill: shift(5), dateOfNextHPT: shift(400) }),
      extinguisher({ serialNo: 'D', dateOfNextRefill: shift(400), dateOfNextHPT: null }),
    ]
    expect(sortEquipmentByUrgency(assets.map(asAsset), TODAY).map((a) => a.serialNo)).toEqual([
      'A',
      'B',
      'D',
      'C',
    ])
  })

  it('breaks ties by serial so the order is stable between renders', () => {
    const assets = [
      extinguisher({ serialNo: 'FE-9' }),
      extinguisher({ serialNo: 'FE-1' }),
      extinguisher({ serialNo: 'FE-5' }),
    ]
    expect(sortEquipmentByUrgency(assets.map(asAsset), TODAY).map((a) => a.serialNo)).toEqual([
      'FE-1',
      'FE-5',
      'FE-9',
    ])
  })

  it('does not mutate the list it was given', () => {
    const assets = [extinguisher({ serialNo: 'B' }), extinguisher({ serialNo: 'A' })]
    sortEquipmentByUrgency(assets.map(asAsset), TODAY)
    expect(assets.map((a) => a.serialNo)).toEqual(['B', 'A'])
  })

  it('summarises counts per level', () => {
    const assets = [
      extinguisher({ dateOfNextRefill: shift(-1) }),
      extinguisher({ dateOfNextRefill: shift(2) }),
      extinguisher({ dateOfNextRefill: shift(400), dateOfNextHPT: null }),
      aed({ dateOfNextService: shift(400) }),
    ]
    expect(dueSummary(assets.map(asAsset), TODAY)).toEqual({
      overdue: 1,
      due_soon: 1,
      unknown: 1,
      ok: 1,
    })
  })
})

// ── Defect catalogues ────────────────────────────────────────────────────────

describe('defect catalogues', () => {
  it('covers every kind', () => {
    for (const kind of EQUIPMENT_KINDS) {
      expect(DEFECTS_BY_KIND[kind].length).toBeGreaterThan(0)
    }
  })

  it('uses unique codes within a kind', () => {
    for (const kind of EQUIPMENT_KINDS) {
      const codes = DEFECTS_BY_KIND[kind].map((d) => d.code)
      expect(new Set(codes).size).toBe(codes.length)
    }
  })

  it('lists the four physical extinguisher defects as non-triggering', () => {
    const physical = ['pin', 'stand', 'hose_pipe', 'handle']
    for (const code of physical) {
      expect(defectDefinition('Fire Extinguisher', code)?.triggersRefill).toBe(false)
    }
    expect(EXTINGUISHER_DEFECTS.filter((d) => !d.triggersRefill).map((d) => d.code)).toEqual(
      physical,
    )
  })

  it('lists Empty and Over Pressurized as refill-triggering', () => {
    expect(EXTINGUISHER_DEFECTS.filter((d) => d.triggersRefill).map((d) => d.code)).toEqual([
      'empty',
      'over_pressurized',
    ])
  })

  it('labels the extinguisher defects as the inspection sheet does', () => {
    expect(EXTINGUISHER_DEFECTS.map((d) => d.label)).toEqual([
      'PIN',
      'Stand',
      'Hose Pipe Damage',
      'Handle Damage',
      'Empty',
      'Over Pressurized',
    ])
  })

  it('carries the AED defect list', () => {
    expect(AED_DEFECTS.map((d) => d.label)).toEqual([
      'Battery Discharged',
      'Battery Expired',
      'Pads Expired',
      'Pads Damaged',
      'Key availability for AED box',
      'Other',
    ])
  })

  it('carries the fire alarm defect list', () => {
    expect(FAS_DEFECTS.map((d) => d.label)).toEqual([
      'Battery Discharged',
      'UPS / Power Issue',
      'System Unhealthy',
      'Smoke Detector Not Working',
      'Heat Detector Not Working',
      'Manual Call Point (MCP) Faulty',
      'Hooter Not Working',
      'Isolated Zone',
      'Other',
    ])
  })

  it('never triggers a refill for an AED or a fire alarm device', () => {
    // Refilling is a cylinder operation, and neither kind has a cylinder.
    for (const definition of [...AED_DEFECTS, ...FAS_DEFECTS]) {
      expect(definition.triggersRefill).toBe(false)
    }
  })

  it('does not leak one kind’s defects into another', () => {
    expect(defectDefinition('AED', 'empty')).toBeNull()
    expect(defectDefinition('Fire Extinguisher', 'pads_expired')).toBeNull()
    expect(defectDefinition('Fire Alarm Device', 'over_pressurized')).toBeNull()
  })

  it('returns nothing for an unrecognised kind', () => {
    expect(defectsFor('Sprinkler')).toEqual([])
    expect(defectDefinition('Sprinkler', 'pin')).toBeNull()
  })
})

// ── Defect routing ───────────────────────────────────────────────────────────

describe('statusAfterDefect', () => {
  const definitionOf = (kind: string, code: string) => {
    const definition = defectDefinition(kind, code)
    if (!definition) throw new Error(`test setup: no ${code} for ${kind}`)
    return definition
  }

  it('sends a refill-triggering defect to to_be_refilled', () => {
    for (const code of ['empty', 'over_pressurized']) {
      expect(statusAfterDefect('active', definitionOf('Fire Extinguisher', code))).toBe(
        'to_be_refilled',
      )
    }
  })

  it('leaves the status alone for a physical defect', () => {
    for (const code of ['pin', 'stand', 'hose_pipe', 'handle']) {
      expect(statusAfterDefect('active', definitionOf('Fire Extinguisher', code))).toBe('active')
    }
  })

  it('does not move a physical defect out of the refill pipeline either', () => {
    expect(statusAfterDefect('to_be_refilled', definitionOf('Fire Extinguisher', 'pin'))).toBe(
      'to_be_refilled',
    )
  })

  it('does not pull a cylinder back from the contractor', () => {
    // It is already away being refilled. Resetting it to to_be_refilled would put
    // it back on the send-away list and produce a second refill order.
    expect(
      statusAfterDefect('in_process_refilling', definitionOf('Fire Extinguisher', 'empty')),
    ).toBe('in_process_refilling')
  })

  it('leaves the status alone for every AED and fire alarm defect', () => {
    for (const definition of [...AED_DEFECTS, ...FAS_DEFECTS]) {
      expect(statusAfterDefect('active', definition)).toBe('active')
    }
  })
})

describe('applyDefectReport', () => {
  const NOW = Date.UTC(2026, 7, 17, 9, 30)

  it('appends a defect and moves an empty extinguisher to to_be_refilled', () => {
    const { defect, status } = applyDefectReport(
      { kind: 'Fire Extinguisher', status: 'active' },
      { code: 'empty', note: '' },
      'u1',
      NOW,
    )
    expect(status).toBe('to_be_refilled')
    expect(defect.code).toBe('empty')
    expect(defect.triggeredRefill).toBe(true)
    expect(defect.reportedBy).toBe('u1')
    expect(defect.reportedAt).toBe('2026-08-17T09:30:00.000Z')
    expect(defect.id).toMatch(/^def_/)
  })

  it('appends a physical defect without changing the status', () => {
    const { defect, status } = applyDefectReport(
      { kind: 'Fire Extinguisher', status: 'active' },
      { code: 'handle', note: 'Cracked grip' },
      'u1',
      NOW,
    )
    expect(status).toBe('active')
    expect(defect.triggeredRefill).toBe(false)
    expect(defect.note).toBe('Cracked grip')
  })

  it('records triggeredRefill as false when the status did not actually move', () => {
    // The flag says "this report is what sent it for refill". A cylinder already
    // at the contractor was not sent by this report.
    const { defect, status } = applyDefectReport(
      { kind: 'Fire Extinguisher', status: 'in_process_refilling' },
      { code: 'empty', note: '' },
      'u1',
      NOW,
    )
    expect(status).toBe('in_process_refilling')
    expect(defect.triggeredRefill).toBe(false)
  })

  it('trims the note', () => {
    const { defect } = applyDefectReport(
      { kind: 'AED', status: 'active' },
      { code: OTHER_DEFECT_CODE, note: '  Cabinet lock seized  ' },
      'u1',
      NOW,
    )
    expect(defect.note).toBe('Cabinet lock seized')
  })

  it('gives each report a distinct id', () => {
    const one = applyDefectReport(
      { kind: 'AED', status: 'active' },
      { code: 'pads_expired', note: '' },
      'u1',
      NOW,
    )
    const two = applyDefectReport(
      { kind: 'AED', status: 'active' },
      { code: 'pads_expired', note: '' },
      'u1',
      NOW + 1,
    )
    expect(one.defect.id).not.toBe(two.defect.id)
  })

  it('throws on a code the kind does not have rather than defaulting it', () => {
    // Defaulting an unrecognised code to "physical" would leave a spent
    // extinguisher on the wall marked as in service.
    expect(() =>
      applyDefectReport(
        { kind: 'AED', status: 'active' },
        { code: 'empty', note: '' },
        'u1',
        NOW,
      ),
    ).toThrow(/not a defect recorded for a AED/)
  })
})

// ── 'Other' requires a note ──────────────────────────────────────────────────

describe('validateDefectReport', () => {
  it('accepts a known code with no note', () => {
    expect(validateDefectReport('Fire Extinguisher', { code: 'pin', note: '' })).toEqual([])
  })

  it('requires a defect to be chosen', () => {
    expect(fields(validateDefectReport('AED', { code: '', note: '' }))).toContain('code')
    expect(fields(validateDefectReport('AED', { code: '   ', note: '' }))).toContain('code')
    expect(fields(validateDefectReport('AED', {}))).toContain('code')
  })

  it('rejects a code from another kind, and says what is allowed', () => {
    const [error] = validateDefectReport('AED', { code: 'empty', note: '' })
    expect(error?.field).toBe('code')
    expect(error?.message).toMatch(/Pads Expired/)
  })

  it('rejects a bare "Other"', () => {
    // "Other" on its own cannot be triaged, costed or actioned.
    const errors = validateDefectReport('AED', { code: OTHER_DEFECT_CODE, note: '' })
    expect(fields(errors)).toEqual(['note'])
    expect(errors[0]?.message).toMatch(/Describe the defect/)
  })

  it('rejects an "Other" whose note is only whitespace', () => {
    expect(
      fields(validateDefectReport('AED', { code: OTHER_DEFECT_CODE, note: '   \n  ' })),
    ).toEqual(['note'])
  })

  it('accepts "Other" once it is described', () => {
    expect(
      validateDefectReport('Fire Alarm Device', {
        code: OTHER_DEFECT_CODE,
        note: 'Zone 3 panel beeping intermittently',
      }),
    ).toEqual([])
  })

  it('does not demand a note for a code that already says what is wrong', () => {
    expect(validateDefectReport('Fire Extinguisher', { code: 'empty', note: '' })).toEqual([])
  })

  it('caps the note length', () => {
    expect(
      fields(
        validateDefectReport('AED', {
          code: OTHER_DEFECT_CODE,
          note: 'x'.repeat(DEFECT_NOTE_MAX + 1),
        }),
      ),
    ).toContain('note')
  })

  it('refuses a defect against an out-of-service asset', () => {
    // Almost always a defect logged against the wrong serial; accepting it would
    // quietly resurrect a retired asset.
    const errors = validateDefectReport('Fire Extinguisher', { code: 'pin', note: '' }, 'closed')
    expect(fields(errors)).toContain('status')
  })

  it('allows a defect against an asset already awaiting refill', () => {
    expect(
      validateDefectReport('Fire Extinguisher', { code: 'pin', note: '' }, 'to_be_refilled'),
    ).toEqual([])
  })

  it('rejects an unrecognised kind outright', () => {
    expect(fields(validateDefectReport('Sprinkler', { code: 'pin', note: '' }))).toEqual(['kind'])
  })
})

// ── Cross-field validation ───────────────────────────────────────────────────

describe('validateEquipment', () => {
  it('accepts a complete asset of each kind', () => {
    expect(validateEquipment(extinguisher())).toEqual([])
    expect(validateEquipment(aed())).toEqual([])
    expect(validateEquipment(fas())).toEqual([])
  })

  it('requires identity, placement and kind', () => {
    expect(fields(validateEquipment({}))).toEqual(
      expect.arrayContaining(['kind', 'serialNo', 'siteId', 'region', 'entity']),
    )
  })

  it('rejects an unknown kind', () => {
    expect(fields(validateEquipment(extinguisher({ kind: 'Sprinkler' as never })))).toContain(
      'kind',
    )
  })

  it('explains why region matters when it is missing', () => {
    const [error] = validateEquipment({ ...extinguisher(), region: '' }).filter(
      (e) => e.field === 'region',
    )
    expect(error?.message).toMatch(/site register/)
  })

  it('rejects a serial number that cannot be a document id', () => {
    expect(fields(validateEquipment(extinguisher({ serialNo: 'FE/0001' })))).toContain('serialNo')
    expect(fields(validateEquipment(extinguisher({ serialNo: '..' })))).toContain('serialNo')
    expect(fields(validateEquipment(extinguisher({ serialNo: '__id__' })))).toContain('serialNo')
    expect(fields(validateEquipment(extinguisher({ serialNo: 'x'.repeat(201) })))).toContain(
      'serialNo',
    )
    expect(fields(validateEquipment(extinguisher({ serialNo: '   ' })))).toContain('serialNo')
  })

  it('accepts the serials a real asset carries', () => {
    for (const serialNo of ['FE-0001', 'AED_12/', 'A.B.C', '2026-FE-42']) {
      const errors = fields(validateEquipment(extinguisher({ serialNo })))
      if (serialNo.includes('/')) expect(errors).toContain('serialNo')
      else expect(errors).not.toContain('serialNo')
    }
    expect(isUsableSerialNo('FE-0001')).toBe(true)
    expect(isUsableSerialNo('.')).toBe(false)
  })

  it('rejects an unknown status', () => {
    expect(fields(validateEquipment(extinguisher({ status: 'broken' as never })))).toContain(
      'status',
    )
  })

  it('accepts every declared status', () => {
    for (const status of EQUIPMENT_STATUSES) {
      expect(validateEquipment(extinguisher({ status }))).toEqual([])
    }
  })

  it('rejects a date that is not a date', () => {
    expect(
      fields(validateEquipment(extinguisher({ dateOfNextRefill: '17/08/2026' }))),
    ).toContain('dateOfNextRefill')
    expect(fields(validateEquipment(aed({ dateOfNextService: '2026-02-30' })))).toContain(
      'dateOfNextService',
    )
  })
})

describe('validateEquipment — the clock every asset must have', () => {
  it('refuses an extinguisher with no refill date', () => {
    // Without it the unit has a due state of unknown for ever: never on a due
    // list, never on an overdue list, so never serviced.
    const errors = validateEquipment(extinguisher({ dateOfNextRefill: null }))
    expect(fields(errors)).toEqual(['dateOfNextRefill'])
    expect(errors[0]?.message).toMatch(/never appears/)
  })

  it('allows an extinguisher with no pressure-test date', () => {
    // Not every type carries one, and the unknown due state surfaces it in the
    // list rather than blocking capture.
    expect(validateEquipment(extinguisher({ dateOfNextHPT: null }))).toEqual([])
  })

  it('refuses an AED with no service date', () => {
    expect(fields(validateEquipment(aed({ dateOfNextService: null })))).toEqual([
      'dateOfNextService',
    ])
  })

  it('refuses a fire alarm device with no service date', () => {
    expect(fields(validateEquipment(fas({ dateOfNextService: null })))).toEqual([
      'dateOfNextService',
    ])
  })
})

describe('validateEquipment — kind coherence', () => {
  it('refuses extinguisher-only fields on an AED', () => {
    expect(fields(validateEquipment(aed({ extinguisherType: 'ABC' })))).toEqual([
      'extinguisherType',
    ])
    expect(fields(validateEquipment(aed({ capacity: '6 Kg' })))).toEqual(['capacity'])
    expect(fields(validateEquipment(aed({ dateOfNextRefill: shift(10) })))).toEqual([
      'dateOfNextRefill',
    ])
    expect(fields(validateEquipment(aed({ dateOfNextHPT: shift(10) })))).toEqual(['dateOfNextHPT'])
  })

  it('refuses a fire alarm device type on an AED', () => {
    expect(fields(validateEquipment(aed({ fasDeviceType: 'Smoke Detector' })))).toEqual([
      'fasDeviceType',
    ])
  })

  it('refuses a service date on an extinguisher', () => {
    expect(fields(validateEquipment(extinguisher({ dateOfNextService: shift(10) })))).toEqual([
      'dateOfNextService',
    ])
  })

  it('refuses an extinguisher type on a fire alarm device', () => {
    expect(fields(validateEquipment(fas({ extinguisherType: 'CO2' })))).toEqual([
      'extinguisherType',
    ])
  })

  it('says which kinds the field does belong to', () => {
    const [error] = validateEquipment(extinguisher({ dateOfNextService: shift(10) }))
    expect(error?.message).toMatch(/AED and Fire Alarm Device/)
  })

  it('allows a fire alarm device its own device type', () => {
    expect(validateEquipment(fas({ fasDeviceType: 'Manual Call Point' }))).toEqual([])
  })

  it('treats an explicit null as absent rather than as a value', () => {
    // The server writes null for fields that do not apply to the kind, so null
    // must not read as "a value was supplied".
    expect(validateEquipment(aed({ capacity: null, extinguisherType: null }))).toEqual([])
  })
})

describe('validateEquipment — dates against the install date', () => {
  it('refuses a next-service date before the asset existed', () => {
    const errors = validateEquipment(
      aed({ dateOfDeployment: '2026-01-01', dateOfNextService: '2025-12-31' }),
    )
    expect(fields(errors)).toEqual(['dateOfNextService'])
    expect(errors[0]?.message).toMatch(/before the asset was installed/)
  })

  it('refuses a refill or pressure-test date before installation', () => {
    expect(
      fields(
        validateEquipment(
          extinguisher({ dateOfDeployment: '2026-01-01', dateOfNextRefill: '2025-06-01' }),
        ),
      ),
    ).toContain('dateOfNextRefill')
    expect(
      fields(
        validateEquipment(
          extinguisher({ dateOfDeployment: '2026-01-01', dateOfNextHPT: '2025-06-01' }),
        ),
      ),
    ).toContain('dateOfNextHPT')
  })

  it('accepts a due date on the day of installation', () => {
    expect(
      validateEquipment(
        extinguisher({ dateOfDeployment: '2026-01-01', dateOfNextRefill: '2026-01-01' }),
      ),
    ).toEqual([])
  })

  it('does not compare against an install date that is itself invalid', () => {
    const errors = fields(
      validateEquipment(extinguisher({ dateOfDeployment: 'yesterday' })),
    )
    expect(errors).toEqual(['dateOfDeployment'])
  })
})

// ── The schema stays the single source of truth for the form ──────────────────

describe('the equipment schema and this module agree', () => {
  const schema = DEFAULT_SCHEMAS['equipment']!

  it('offers exactly the three kinds', () => {
    const kind = schema.fields.find((f) => f.key === 'kind')
    expect(kind?.options).toEqual([...EQUIPMENT_KINDS])
  })

  it('names every field this module reads', () => {
    const keys = new Set(schema.fields.map((f) => f.key))
    for (const key of [
      'kind',
      'serialNo',
      'siteId',
      'locationDetail',
      'extinguisherType',
      'capacity',
      'fasDeviceType',
      'dateOfDeployment',
      'dateOfNextRefill',
      'dateOfNextHPT',
      'dateOfNextService',
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
  })

  it('hides the fields this module refuses for the wrong kind', () => {
    // The two checks have to agree: the schema hides them in the form, and
    // validateEquipment refuses them on a crafted payload.
    const visibleForAed = visibleFields(schema, { kind: 'AED' }).map((f) => f.key)
    expect(visibleForAed).not.toContain('capacity')
    expect(visibleForAed).not.toContain('extinguisherType')
    expect(visibleForAed).not.toContain('dateOfNextRefill')
    expect(visibleForAed).toContain('dateOfNextService')

    const visibleForExtinguisher = visibleFields(schema, { kind: 'Fire Extinguisher' }).map(
      (f) => f.key,
    )
    expect(visibleForExtinguisher).toContain('dateOfNextHPT')
    expect(visibleForExtinguisher).not.toContain('dateOfNextService')
    expect(visibleForExtinguisher).not.toContain('fasDeviceType')
  })

  it('passes the schema validator for a form-shaped submission', () => {
    // Proof the two validators are complementary rather than duplicated: the
    // schema one checks fields, this module checks the relationships.
    const values = {
      kind: 'Fire Extinguisher',
      serialNo: 'FE-0001',
      siteId: 'site_a',
      locationDetail: 'Reception',
      extinguisherType: 'ABC',
      capacity: '6 Kg',
      dateOfDeployment: '2024-01-15',
      dateOfNextRefill: shift(200),
      dateOfNextHPT: shift(400),
    }
    expect(validateAgainstSchema(schema, values)).toEqual([])
  })

  it('leaves per-field rules to the schema validator', () => {
    // An option outside the list is the schema's business, not this module's.
    expect(
      validateAgainstSchema(schema, {
        kind: 'Fire Extinguisher',
        serialNo: 'FE-1',
        siteId: 'site_a',
        capacity: '99 Kg',
        dateOfNextRefill: shift(30),
      }).map((e) => e.field),
    ).toContain('capacity')
    expect(fields(validateEquipment(extinguisher({ capacity: '99 Kg' })))).toEqual([])
  })
})

// ── Authority ────────────────────────────────────────────────────────────────

const SITE_A: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const SITE_B: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }

const principal = (
  assignments: Principal['assignments'],
  uid = 'u1',
): Principal => ({ uid, orgId: 'org_acme', assignments })

const admin = principal([{ role: 'admin', scopeId: null }])
const regionNorth = principal([{ role: 'region_admin', scopeId: 'North' }])
const entityCoco = principal([{ role: 'entity_admin', scopeId: 'COCO' }])
const siteAdminA = principal([{ role: 'site_admin', scopeId: 'site_a' }])
const employeeA = principal([{ role: 'employee', scopeId: 'site_a' }])
const nobody = principal([])

describe('who may read equipment', () => {
  it('an admin, anywhere', () => {
    expect(canViewEquipment(admin, SITE_A)).toBe(true)
    expect(canViewEquipment(admin, SITE_B)).toBe(true)
  })

  it('a region admin, in their region only', () => {
    expect(canViewEquipment(regionNorth, SITE_A)).toBe(true)
    expect(canViewEquipment(regionNorth, SITE_B)).toBe(false)
  })

  it('an entity admin, in their entity across regions', () => {
    expect(canViewEquipment(entityCoco, { ...SITE_B, entity: 'COCO' })).toBe(true)
    expect(canViewEquipment(entityCoco, SITE_B)).toBe(false)
  })

  it('a site admin and an employee, at their own site only', () => {
    expect(canViewEquipment(siteAdminA, SITE_A)).toBe(true)
    expect(canViewEquipment(siteAdminA, SITE_B)).toBe(false)
    expect(canViewEquipment(employeeA, SITE_A)).toBe(true)
    expect(canViewEquipment(employeeA, SITE_B)).toBe(false)
  })

  it('nobody with no assignments', () => {
    expect(canViewEquipment(nobody, SITE_A)).toBe(false)
  })
})

describe('who may write equipment', () => {
  it('a site admin may create and edit at their own site — unlike the site register', () => {
    expect(canCreateEquipment(siteAdminA, SITE_A)).toBe(true)
    expect(canUpdateEquipment(siteAdminA, SITE_A, SITE_A)).toBe(true)
  })

  it('a site admin may not write at another site', () => {
    expect(canCreateEquipment(siteAdminA, SITE_B)).toBe(false)
    expect(canUpdateEquipment(siteAdminA, SITE_B, SITE_B)).toBe(false)
  })

  it('an employee is view-only', () => {
    expect(canCreateEquipment(employeeA, SITE_A)).toBe(false)
    expect(canUpdateEquipment(employeeA, SITE_A, SITE_A)).toBe(false)
    expect(canReportEquipmentDefect(employeeA, SITE_A)).toBe(false)
    expect(canDeleteEquipment(employeeA, SITE_A)).toBe(false)
  })

  it('a scoped admin cannot move an asset into or out of their scope', () => {
    // Same reasoning as canUpdateSite: authority is needed over the placement as
    // it stands AND as it would be, or the check becomes a way to capture records.
    expect(canUpdateEquipment(regionNorth, SITE_B, SITE_A)).toBe(false)
    expect(canUpdateEquipment(regionNorth, SITE_A, SITE_B)).toBe(false)
    expect(canUpdateEquipment(regionNorth, SITE_A, SITE_A)).toBe(true)
    expect(canUpdateEquipment(admin, SITE_A, SITE_B)).toBe(true)
  })

  it('reporting a defect needs the same authority as an edit', () => {
    expect(canReportEquipmentDefect(siteAdminA, SITE_A)).toBe(true)
    expect(canReportEquipmentDefect(siteAdminA, SITE_B)).toBe(false)
    expect(canReportEquipmentDefect(regionNorth, SITE_A)).toBe(true)
  })

  it('a site admin may not retire an asset — delete is narrower than edit', () => {
    expect(canDeleteEquipment(siteAdminA, SITE_A)).toBe(false)
    expect(canDeleteEquipment(regionNorth, SITE_A)).toBe(true)
    expect(canDeleteEquipment(entityCoco, SITE_A)).toBe(true)
    expect(canDeleteEquipment(admin, SITE_A)).toBe(true)
  })
})

describe('equipmentTarget', () => {
  it('is exactly the three-axis shape every authority check takes', () => {
    expect(
      equipmentTarget({ siteId: 'site_a', region: 'North', entity: 'COCO', extra: 1 } as never),
    ).toEqual(SITE_A)
  })
})

describe('status vocabulary', () => {
  it('is the extinguisher refill pipeline plus out-of-service', () => {
    expect([...EQUIPMENT_STATUSES]).toEqual([
      'active',
      'to_be_refilled',
      'in_process_refilling',
      'closed',
    ])
  })

  it('treats only active as serviceable', () => {
    expect(EQUIPMENT_STATUSES.filter(isServiceable)).toEqual(['active'])
  })
})
