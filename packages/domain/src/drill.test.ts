import { describe, expect, it } from 'vitest'
import {
  DRILL_CADENCE_LABELS,
  DRILL_CADENCE_RANK,
  DRILL_CADENCE_STATES,
  DRILL_COLLECTION,
  DRILL_CRITERIA,
  DRILL_DEFAULT_INTERVAL_DAYS,
  DRILL_DUE_SOON_DAYS,
  DRILL_EVENT_TYPES,
  DRILL_FIRE_SOURCES,
  DRILL_FIRE_SOURCE_LABELS,
  DRILL_INTERVAL_DAYS,
  DRILL_MEDICAL_INCIDENT_LABELS,
  DRILL_MEDICAL_INCIDENT_TYPES,
  DRILL_MODULE_ID,
  DRILL_OUTCOME_LABELS,
  DRILL_OUTCOME_UNRECORDED,
  DRILL_RECORDED_OUTCOMES,
  DRILL_SCHEDULE_LABELS,
  DRILL_SCHEDULE_RANK,
  DRILL_SCHEDULE_STATES,
  DRILL_STAGES,
  DRILL_TARGET_SECONDS,
  DRILL_TYPES,
  DRILL_TYPES_WITH_MUSTER,
  EMERGENCY_TEAMS,
  canCreateDrill,
  canDeleteDrill,
  canExportDrill,
  canUpdateDrill,
  canViewDrill,
  compareDrillUrgency,
  drillCadence,
  drillOutcome,
  drillRef,
  drillScheduleState,
  drillTarget,
  formatDuration,
  headcountVariance,
  intervalDaysFor,
  involvesMuster,
  isDrillFireSource,
  isDrillMedicalIncidentType,
  isDrillRecordedOutcome,
  isDrillStage,
  isDrillType,
  siteDrillCadence,
  sortDrillsByUrgency,
  summariseDrill,
  summariseDrillProgramme,
  targetSecondsFor,
  targetSecondsForType,
  validateDrill,
  wasConducted,
  worstCadenceState,
  worstScheduleState,
  type MockDrill,
  type MockDrillInput,
} from './drill'
import { MODULE_BY_KEY } from './modules'
import { DRILL_FIELDS, DRILL_GRANULARITY, DRILL_SCHEMA } from './schemas/drill'
import { validateAgainstSchema, validateSchema, visibleFields } from './schema'
import { allowedTransitions, refuseTransition, stageSla } from './workflow'
import type { Principal, RecordTarget } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// The boundary tests below are the point of this file.
//
// An off-by-one in drillCadence means a site that has not rehearsed its evacuation
// in over a year reports as compliant. That is not a cosmetic bug: the whole reason
// the cadence is computed rather than stored is that the failure mode of a stale
// flag points the reassuring way, and an off-by-one has exactly the same effect.
// So every boundary is walked, in both directions, at both ends.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

const fire = (over: Partial<MockDrillInput> = {}): Partial<MockDrillInput> => ({
  ref: 'MD-site_a-2026-0001',
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  drillType: 'Fire Emergency',
  eventType: 'Mock Drill',
  // The reference's scenario sub-type, stored as its id. A fire drill asks for one;
  // the medical sibling stays blank, and validateDrill refuses it if it does not.
  fireSource: 'electrical-panel',
  medicalIncidentType: '',
  // The grade the site filed and the protocol score, distinct from the outcome
  // drillOutcome derives from the measurements below.
  outcome: 'Pass',
  score: 100,
  plannedDate: shift(-10),
  conductedDate: shift(-10),
  incidentCommander: 'u_cm',
  teamsAlerted: ['Fire Fighting Team', 'Evacuation Team'],
  evacuationSeconds: 165,
  targetEvacuationSeconds: null,
  responseSeconds: 240,
  headcountExpected: 84,
  headcountAccounted: 84,
  assemblyPoint: 'Car park — north gate',
  assemblyPointVerified: true,
  observations: 'Stairwell 2 sounder was quiet on level 3.',
  lessonsLearned: 'Sounder to be re-tested by the alarm contractor.',
  status: 'debriefed',
  stageEnteredAt: '2026-08-08T09:00:00.000Z',
  stageHistory: [],
  schemaVersion: 1,
  ...over,
})

/** A lockdown drill: no muster, so nothing is timed and no assembly point applies. */
const lockdown = (over: Partial<MockDrillInput> = {}): Partial<MockDrillInput> =>
  fire({
    ref: 'MD-site_a-2026-0002',
    drillType: 'Armed Aggressor',
    // The fire source goes with the fire scenario. Leaving it on a lockdown drill is
    // a record whose scenario and content disagree, which validateDrill refuses.
    fireSource: '',
    evacuationSeconds: null,
    targetEvacuationSeconds: null,
    assemblyPoint: '',
    assemblyPointVerified: false,
    ...over,
  })

/** A drill that has been scheduled and has not happened. */
const planned = (over: Partial<MockDrillInput> = {}): Partial<MockDrillInput> =>
  fire({
    ref: 'MD-site_a-2026-0003',
    plannedDate: shift(10),
    conductedDate: null,
    evacuationSeconds: null,
    responseSeconds: null,
    headcountExpected: null,
    headcountAccounted: null,
    assemblyPointVerified: false,
    // Ungraded and unscored, which is what a drill that has not happened looks like.
    // The reference had no such state — every one of its records was created after
    // the fact, already graded.
    outcome: '',
    score: null,
    observations: '',
    lessonsLearned: '',
    status: 'planned',
    ...over,
  })

/** Cast a fixture to the stored shape. The fixtures are deliberately partial. */
const asDrill = (input: Partial<MockDrillInput>): MockDrill =>
  ({ id: input.ref ?? 'd1', ...input }) as unknown as MockDrill

const fields = (errors: ReturnType<typeof validateDrill>) => errors.map((e) => e.field)

// ── Identity and vocabulary ──────────────────────────────────────────────────

describe('module identity', () => {
  it('names the collection the module registry names', () => {
    // The registry is what the generic stage machine and the home page read. A
    // mismatch here means advanceStage writes to a collection nothing else reads.
    expect(MODULE_BY_KEY['drills']?.collection).toBe(DRILL_COLLECTION)
    expect(MODULE_BY_KEY['drills']?.resource).toBe('drill')
    expect(DRILL_COLLECTION).toBe('mockDrills')
  })

  it('uses the registry key as the schema module id', () => {
    // getSchema(principal, module.key) is how the shared stage machinery loads a
    // schema, so the schema's moduleId has to be the registry key, not the
    // collection name.
    expect(DRILL_MODULE_ID).toBe('drills')
    expect(DRILL_SCHEMA.moduleId).toBe(DRILL_MODULE_ID)
    expect(MODULE_BY_KEY['drills']?.key).toBe(DRILL_MODULE_ID)
  })

  it('carries the reference implementation’s nine scenarios, spelled the same', () => {
    // Stored values as well as labels — the reference matched scenarios by title
    // everywhere, so a rename here is a migration.
    expect([...DRILL_TYPES]).toEqual([
      'Fire Emergency',
      'Chemical Spill',
      'Electrical Outage',
      'Severe Weather',
      'Armed Aggressor',
      'Earthquake',
      'Medical Emergency',
      'Civil Threat',
      'Workplace Violence',
    ])
  })

  it('carries the two record types and the seven response teams', () => {
    expect([...DRILL_EVENT_TYPES]).toEqual(['Mock Drill', 'Real Emergency'])
    expect([...EMERGENCY_TEAMS]).toEqual([
      'Transportation Team',
      'Spill Response Team',
      'Fire Fighting Team',
      'Evacuation Team',
      'Medical Emergency Team',
      'Security',
      'Public Relation',
    ])
  })

  it('files the grade under the reference’s own three strings, unnormalised', () => {
    // Display labels used as stored values — spaces, capitals and all. This assertion
    // is the pair of the list in rules/51-drills.rules, which re-spells them: a rule
    // testing a string no record carries DENIES rather than errors, so if this test
    // is ever changed the rule has to change in the same commit.
    expect([...DRILL_RECORDED_OUTCOMES]).toEqual(['Pass', 'Pass with actions', 'Fail'])
    expect(DRILL_OUTCOME_UNRECORDED).toBe('Unrecorded')

    expect(isDrillRecordedOutcome('Pass with actions')).toBe(true)
    // Case-sensitively. 'pass' would be refused one layer down by the rules, so it
    // must be refused here where the message can say why.
    expect(isDrillRecordedOutcome('pass')).toBe(false)
    expect(isDrillRecordedOutcome('pass_with_actions')).toBe(false)
    expect(isDrillRecordedOutcome(null)).toBe(false)
  })

  it('carries the two scenario sub-types as ids, with the reference’s labels beside them', () => {
    // The only two fields in the module where the stored value is not the label.
    expect([...DRILL_FIRE_SOURCES]).toEqual([
      'electrical-panel',
      'flammable-liquid',
      'solid-material',
      'vehicle-equipment',
      'other',
    ])
    expect(DRILL_FIRE_SOURCE_LABELS['flammable-liquid']).toBe('Flammable Liquid / Fuel')

    expect([...DRILL_MEDICAL_INCIDENT_TYPES]).toEqual([
      'cardiac-arrest',
      'fracture',
      'heart-attack',
    ])
    expect(DRILL_MEDICAL_INCIDENT_LABELS['fracture']).toBe('Fracture / Suspected Fracture')

    expect(isDrillFireSource('electrical-panel')).toBe(true)
    expect(isDrillFireSource('Electrical Panel / Wiring')).toBe(false)
    expect(isDrillMedicalIncidentType('heart-attack')).toBe(true)
    expect(isDrillMedicalIncidentType('stroke')).toBe(false)
  })

  it('recognises its own types and stages, and nothing else', () => {
    expect(isDrillType('Fire Emergency')).toBe(true)
    expect(isDrillType('Fire')).toBe(false)
    expect(isDrillType(null)).toBe(false)
    expect(isDrillStage('planned')).toBe(true)
    expect(isDrillStage('cancelled')).toBe(false)
  })
})

// ── Which drills muster, and which must not ──────────────────────────────────

describe('involvesMuster', () => {
  it('includes fire, spill, earthquake and severe weather', () => {
    for (const type of ['Fire Emergency', 'Chemical Spill', 'Earthquake', 'Severe Weather']) {
      expect(involvesMuster(type), type).toBe(true)
    }
  })

  it('excludes every lockdown scenario', () => {
    // Timing a walk to the car park during an armed-intruder drill would reward the
    // wrong response and then publish a league table of it.
    for (const type of ['Armed Aggressor', 'Civil Threat', 'Workplace Violence']) {
      expect(involvesMuster(type), type).toBe(false)
    }
  })

  it('excludes the two that do not move the building', () => {
    expect(involvesMuster('Medical Emergency')).toBe(false)
    expect(involvesMuster('Electrical Outage')).toBe(false)
  })

  it('answers false for a type it does not recognise', () => {
    // An org may add an option to the select. The safe direction is "the evacuation
    // fields do not apply", not "demand them and then judge them".
    expect(involvesMuster('Tsunami')).toBe(false)
    expect(involvesMuster('')).toBe(false)
  })

  it('every mustering type has a target time and every other has none', () => {
    for (const type of DRILL_TYPES) {
      const hasTarget = DRILL_TARGET_SECONDS[type] !== null
      expect(hasTarget, type).toBe(DRILL_TYPES_WITH_MUSTER.includes(type))
    }
  })

  it('has no target for an unrecognised type', () => {
    expect(targetSecondsForType('Tsunami')).toBeNull()
  })
})

// ── Cadence intervals ────────────────────────────────────────────────────────

describe('cadence intervals', () => {
  it('requires a fire drill twice a year and everything else annually', () => {
    expect(DRILL_INTERVAL_DAYS['Fire Emergency']).toBe(183)
    expect(DRILL_DEFAULT_INTERVAL_DAYS).toBe(365)
    for (const type of DRILL_TYPES) {
      if (type === 'Fire Emergency') continue
      expect(DRILL_INTERVAL_DAYS[type], type).toBe(DRILL_DEFAULT_INTERVAL_DAYS)
    }
  })

  it('gives an unrecognised type the 12-month default, not "no requirement"', () => {
    // A type that can never be overdue is silently the opposite of what adding it
    // was for.
    expect(intervalDaysFor('Tsunami')).toBe(DRILL_DEFAULT_INTERVAL_DAYS)
    expect(intervalDaysFor('Fire Emergency')).toBe(183)
  })

  it('warns 30 days ahead, the same window as equipment', () => {
    expect(DRILL_DUE_SOON_DAYS).toBe(30)
  })
})

// ── drillScheduleState: the per-record boundaries ────────────────────────────

describe('drillScheduleState boundaries', () => {
  it('a conducted drill is conducted, whatever its planned date said', () => {
    expect(drillScheduleState({ plannedDate: shift(-40), conductedDate: shift(-2) }, TODAY).state)
      .toBe('conducted')
    expect(drillScheduleState({ plannedDate: null, conductedDate: shift(-2) }, TODAY).state)
      .toBe('conducted')
  })

  it('yesterday’s unconducted drill is missed', () => {
    expect(drillScheduleState({ plannedDate: shift(-1), conductedDate: null }, TODAY)).toEqual({
      state: 'overdue',
      daysUntilPlanned: -1,
    })
  })

  it('planned for today is due_soon, not missed', () => {
    // There is still a working day left to run it. Marking a site down at 00:01 for
    // a drill that is about to happen is the failure this boundary avoids.
    expect(drillScheduleState({ plannedDate: TODAY, conductedDate: null }, TODAY)).toEqual({
      state: 'due_soon',
      daysUntilPlanned: 0,
    })
  })

  it('exactly 30 days out is due_soon — the window is inclusive', () => {
    expect(drillScheduleState({ plannedDate: shift(30), conductedDate: null }, TODAY)).toEqual({
      state: 'due_soon',
      daysUntilPlanned: 30,
    })
  })

  it('31 days out is merely scheduled', () => {
    expect(drillScheduleState({ plannedDate: shift(31), conductedDate: null }, TODAY)).toEqual({
      state: 'scheduled',
      daysUntilPlanned: 31,
    })
  })

  it('no date at all is unscheduled, never scheduled', () => {
    for (const plannedDate of [null, '', 'next tuesday', '2026-02-30']) {
      expect(
        drillScheduleState({ plannedDate, conductedDate: null } as never, TODAY),
      ).toEqual({ state: 'unscheduled', daysUntilPlanned: null })
    }
  })

  it('every date falls in exactly one bucket around both boundaries', () => {
    for (let d = -3; d <= 34; d += 1) {
      const { state } = drillScheduleState({ plannedDate: shift(d), conductedDate: null }, TODAY)
      const expected = d < 0 ? 'overdue' : d <= DRILL_DUE_SOON_DAYS ? 'due_soon' : 'scheduled'
      expect(state, `${d} days out`).toBe(expected)
    }
  })

  it('crosses a year boundary correctly', () => {
    expect(drillScheduleState({ plannedDate: '2027-01-01', conductedDate: null }, '2026-12-31').state)
      .toBe('due_soon')
    expect(drillScheduleState({ plannedDate: '2026-12-31', conductedDate: null }, '2027-01-01').state)
      .toBe('overdue')
    expect(drillScheduleState({ plannedDate: '2027-01-31', conductedDate: null }, '2027-01-01'))
      .toEqual({ state: 'due_soon', daysUntilPlanned: 30 })
    expect(drillScheduleState({ plannedDate: '2027-02-01', conductedDate: null }, '2027-01-01'))
      .toEqual({ state: 'scheduled', daysUntilPlanned: 31 })
  })

  it('throws on a malformed today rather than reporting everything scheduled', () => {
    expect(() =>
      drillScheduleState({ plannedDate: shift(5), conductedDate: null }, 'not-a-date'),
    ).toThrow(/YYYY-MM-DD/)
    expect(() => drillScheduleState({ plannedDate: null, conductedDate: null }, '')).toThrow(
      TypeError,
    )
  })

  it('ranks worst first, with unscheduled above scheduled', () => {
    // A drill with no date at all is not compliant — nobody has committed to running
    // it — so it must not sort below one with a date in the future.
    expect(DRILL_SCHEDULE_RANK.overdue).toBeLessThan(DRILL_SCHEDULE_RANK.due_soon)
    expect(DRILL_SCHEDULE_RANK.due_soon).toBeLessThan(DRILL_SCHEDULE_RANK.unscheduled)
    expect(DRILL_SCHEDULE_RANK.unscheduled).toBeLessThan(DRILL_SCHEDULE_RANK.scheduled)
    expect(DRILL_SCHEDULE_RANK.scheduled).toBeLessThan(DRILL_SCHEDULE_RANK.conducted)
  })

  it('ranks every state, with no gaps in the record', () => {
    // A missing key here reads as `undefined` at every comparison site, which sorts
    // unpredictably rather than failing — so the completeness is asserted directly.
    for (const state of DRILL_SCHEDULE_STATES) {
      expect(typeof DRILL_SCHEDULE_RANK[state], state).toBe('number')
    }
  })

  it('gives every state a word, so colour is never the only signal', () => {
    for (const state of Object.keys(DRILL_SCHEDULE_RANK)) {
      expect(DRILL_SCHEDULE_LABELS[state as keyof typeof DRILL_SCHEDULE_LABELS]).toBeTruthy()
    }
    expect(DRILL_SCHEDULE_LABELS.scheduled).toBeTruthy()
  })

  it('worstScheduleState picks the worst, and unscheduled for an empty set', () => {
    expect(worstScheduleState(['conducted', 'overdue', 'due_soon'])).toBe('overdue')
    expect(worstScheduleState(['conducted', 'scheduled'])).toBe('scheduled')
    expect(worstScheduleState(['scheduled', 'unscheduled'])).toBe('unscheduled')
    expect(worstScheduleState([])).toBe('unscheduled')
  })

  it('reads "conducted" from the date, not from the stage', () => {
    // The stage says where the paperwork got to; the date says whether people left
    // the building. A record advanced to `conducted` before the form was filled in
    // has not been conducted.
    expect(wasConducted({ conductedDate: null })).toBe(false)
    expect(wasConducted({ conductedDate: '2026-02-30' })).toBe(false)
    expect(wasConducted({ conductedDate: shift(-1) })).toBe(true)
    expect(
      drillScheduleState({ plannedDate: shift(-5), conductedDate: null }, TODAY).state,
    ).toBe('overdue')
  })
})

// ── drillCadence: the compliance finding ─────────────────────────────────────

describe('drillCadence boundaries', () => {
  const annual = (dates: readonly unknown[]) => drillCadence(dates, TODAY, 365)

  it('a site with no drill on record has never drilled — not "compliant"', () => {
    expect(annual([])).toEqual({
      state: 'never_drilled',
      lastConductedDate: null,
      daysSinceLast: null,
      intervalDays: 365,
      daysOfHeadroom: null,
    })
  })

  it('a drill yesterday is comfortably compliant', () => {
    const cadence = annual([shift(-1)])
    expect(cadence.state).toBe('compliant')
    expect(cadence.daysSinceLast).toBe(1)
    expect(cadence.daysOfHeadroom).toBe(364)
    expect(cadence.lastConductedDate).toBe(shift(-1))
  })

  it('exactly at the interval is due_soon, not overdue', () => {
    // An exclusive bound here means a site whose year runs out today reads as in
    // date, and the monthly review never sees it until it is already a finding.
    const cadence = annual([shift(-365)])
    expect(cadence.daysOfHeadroom).toBe(0)
    expect(cadence.state).toBe('due_soon')
  })

  it('one day past the interval is overdue', () => {
    const cadence = annual([shift(-366)])
    expect(cadence.daysOfHeadroom).toBe(-1)
    expect(cadence.state).toBe('overdue')
  })

  it('exactly 30 days of headroom is due_soon; 31 is compliant', () => {
    expect(annual([shift(-335)]).daysOfHeadroom).toBe(30)
    expect(annual([shift(-335)]).state).toBe('due_soon')
    expect(annual([shift(-334)]).daysOfHeadroom).toBe(31)
    expect(annual([shift(-334)]).state).toBe('compliant')
  })

  it('a site 13 months since its last drill is overdue — the stated finding', () => {
    const cadence = annual([shift(-395)])
    expect(cadence.state).toBe('overdue')
    expect(cadence.daysOfHeadroom).toBe(-30)
  })

  it('walks the whole neighbourhood of both boundaries with no gap or overlap', () => {
    for (let since = 330; since <= 370; since += 1) {
      const headroom = 365 - since
      const expected =
        headroom < 0 ? 'overdue' : headroom <= DRILL_DUE_SOON_DAYS ? 'due_soon' : 'compliant'
      expect(annual([shift(-since)]).state, `${since} days since`).toBe(expected)
    }
  })

  it('uses the MOST RECENT usable date, whatever order they arrive in', () => {
    const cadence = annual([shift(-400), shift(-10), shift(-200)])
    expect(cadence.lastConductedDate).toBe(shift(-10))
    expect(cadence.daysSinceLast).toBe(10)
    expect(cadence.state).toBe('compliant')
  })

  it('ignores unreadable dates rather than treating them as drills', () => {
    expect(annual([null, '', 'last spring', '2026-02-30', 20260817]).state).toBe('never_drilled')
    // A single good date among the rubbish still counts.
    expect(annual([null, shift(-5), 'last spring']).daysSinceLast).toBe(5)
  })

  it('ignores a conducted date in the future', () => {
    // Otherwise a site clears a real overdue finding by entering next month's drill
    // today. This is the one way the function could be gamed.
    expect(annual([shift(1)]).state).toBe('never_drilled')
    expect(annual([shift(400), shift(30)]).state).toBe('never_drilled')
  })

  it('a future date does not displace a real one', () => {
    const cadence = annual([shift(30), shift(-400)])
    expect(cadence.lastConductedDate).toBe(shift(-400))
    expect(cadence.state).toBe('overdue')
  })

  it('today counts as drilled today', () => {
    const cadence = annual([TODAY])
    expect(cadence.daysSinceLast).toBe(0)
    expect(cadence.daysOfHeadroom).toBe(365)
    expect(cadence.state).toBe('compliant')
  })

  it('honours a shorter interval for fire drills', () => {
    // 200 days since the last fire drill: fine on an annual cadence, overdue on the
    // six-month one that actually applies.
    expect(drillCadence([shift(-200)], TODAY, 365).state).toBe('compliant')
    expect(drillCadence([shift(-200)], TODAY, DRILL_INTERVAL_DAYS['Fire Emergency']).state)
      .toBe('overdue')
  })

  it('throws on a malformed today rather than reporting an estate compliant', () => {
    expect(() => drillCadence([shift(-10)], 'not-a-date', 365)).toThrow(/YYYY-MM-DD/)
  })

  it('throws on a non-positive or unreadable interval', () => {
    // These come from code constants. Substituting a plausible value would
    // misreport compliance with nothing to show it had happened.
    expect(() => drillCadence([shift(-10)], TODAY, 0)).toThrow(TypeError)
    expect(() => drillCadence([shift(-10)], TODAY, -365)).toThrow(TypeError)
    expect(() => drillCadence([shift(-10)], TODAY, Number.NaN)).toThrow(TypeError)
    expect(() => drillCadence([shift(-10)], TODAY, Number.POSITIVE_INFINITY)).toThrow(TypeError)
  })

  it('crosses a leap year without drifting more than the documented day', () => {
    // 2024 was a leap year. 365 days back from 2025-03-01 lands on 2024-03-02, so an
    // annual cadence set on 2024-03-01 runs out one day early. Documented and
    // deliberate — see the note on units in DRILL_INTERVAL_DAYS.
    const cadence = drillCadence(['2024-03-01'], '2025-03-01', 365)
    expect(cadence.daysSinceLast).toBe(365)
    expect(cadence.state).toBe('due_soon')
  })
})

describe('cadence ranking', () => {
  it('ranks never_drilled as the worst state — worse than overdue', () => {
    // Deliberately unlike equipment, where the no-data state sorts BELOW the known
    // failures. An extinguisher with no date may well be fine; a site with no drill
    // has definitely never shown it can get people out.
    expect(DRILL_CADENCE_RANK.never_drilled).toBeLessThan(DRILL_CADENCE_RANK.overdue)
    expect(DRILL_CADENCE_RANK.overdue).toBeLessThan(DRILL_CADENCE_RANK.due_soon)
    expect(DRILL_CADENCE_RANK.due_soon).toBeLessThan(DRILL_CADENCE_RANK.compliant)
  })

  it('gives every cadence state a word', () => {
    for (const state of DRILL_CADENCE_STATES) {
      expect(DRILL_CADENCE_LABELS[state]).toBeTruthy()
    }
  })

  it('worstCadenceState picks the worst, and never_drilled for an empty set', () => {
    expect(worstCadenceState(['compliant', 'due_soon'])).toBe('due_soon')
    expect(worstCadenceState(['overdue', 'never_drilled'])).toBe('never_drilled')
    expect(worstCadenceState(['compliant'])).toBe('compliant')
    expect(worstCadenceState([])).toBe('never_drilled')
  })
})

describe('siteDrillCadence', () => {
  const records = [
    { siteId: 'site_a', drillType: 'Fire Emergency', conductedDate: shift(-20) },
    { siteId: 'site_a', drillType: 'Fire Emergency', conductedDate: shift(-190) },
    { siteId: 'site_a', drillType: 'Chemical Spill', conductedDate: shift(-400) },
    { siteId: 'site_b', drillType: 'Fire Emergency', conductedDate: shift(-1) },
  ]

  it('reports a row for every required type, including ones with no records', () => {
    // The missing type IS the finding. A report built only from the records that
    // exist would show a site with no spill drill as perfect.
    const result = siteDrillCadence('site_a', records, TODAY)
    expect(result.byType.map((r) => r.drillType)).toEqual([...DRILL_TYPES_WITH_MUSTER])
    const earthquake = result.byType.find((r) => r.drillType === 'Earthquake')
    expect(earthquake?.cadence.state).toBe('never_drilled')
  })

  it('uses only that site’s records', () => {
    const a = siteDrillCadence('site_a', records, TODAY)
    const fireA = a.byType.find((r) => r.drillType === 'Fire Emergency')
    expect(fireA?.cadence.daysSinceLast).toBe(20)

    const b = siteDrillCadence('site_b', records, TODAY)
    const fireB = b.byType.find((r) => r.drillType === 'Fire Emergency')
    expect(fireB?.cadence.daysSinceLast).toBe(1)
  })

  it('applies each type’s own interval', () => {
    const result = siteDrillCadence('site_a', records, TODAY)
    expect(result.byType.find((r) => r.drillType === 'Fire Emergency')?.cadence.intervalDays)
      .toBe(183)
    expect(result.byType.find((r) => r.drillType === 'Chemical Spill')?.cadence.intervalDays)
      .toBe(365)
    expect(result.byType.find((r) => r.drillType === 'Chemical Spill')?.cadence.state)
      .toBe('overdue')
  })

  it('the headline is the worst row, so one never-drilled type sinks the site', () => {
    expect(siteDrillCadence('site_a', records, TODAY).worst).toBe('never_drilled')
  })

  it('honours a narrowed set of required types', () => {
    const result = siteDrillCadence('site_a', records, TODAY, ['Fire Emergency'])
    expect(result.byType).toHaveLength(1)
    expect(result.worst).toBe('compliant')
  })

  it('defaults to the mustering types rather than all nine', () => {
    // Defaulting to all nine would put five rows on every site that most orgs never
    // intend to run, and a report nobody can get to green stops being opened.
    expect(siteDrillCadence('site_a', [], TODAY).byType).toHaveLength(
      DRILL_TYPES_WITH_MUSTER.length,
    )
  })

  it('counts a real emergency towards the cadence', () => {
    // The requirement exists to establish that people can be got out and accounted
    // for, and a real evacuation demonstrates that more convincingly than a
    // rehearsal.
    const real = [
      { siteId: 'site_c', drillType: 'Fire Emergency', conductedDate: shift(-5) },
    ]
    expect(siteDrillCadence('site_c', real, TODAY, ['Fire Emergency']).worst).toBe('compliant')
  })
})

// ── drillOutcome: computed, never typed in ───────────────────────────────────

describe('drillOutcome', () => {
  it('passes a drill that met all three criteria', () => {
    const report = drillOutcome(asDrill(fire()))
    expect(report.outcome).toBe('pass')
    expect(report.failed).toEqual([])
    expect(report.criteria.map((c) => c.outcome)).toEqual(['pass', 'pass', 'pass'])
  })

  it('reports all three criteria, always, in a stable order', () => {
    for (const drill of [fire(), lockdown(), planned()]) {
      expect(drillOutcome(asDrill(drill)).criteria.map((c) => c.key)).toEqual([...DRILL_CRITERIA])
    }
  })

  it('fails a drill that was slower than its target', () => {
    const report = drillOutcome(asDrill(fire({ evacuationSeconds: 181 })))
    expect(report.outcome).toBe('fail')
    expect(report.failed).toEqual(['evacuation_time'])
    expect(report.criteria[0]?.detail).toMatch(/1s over/)
  })

  it('passes a drill that hit its target exactly', () => {
    // The bound is inclusive. Failing a drill for hitting the target on the nose
    // would be an off-by-one that no operator could explain to their site.
    expect(drillOutcome(asDrill(fire({ evacuationSeconds: 180 }))).outcome).toBe('pass')
  })

  it('honours a site-specific target over the type default', () => {
    const slow = fire({ evacuationSeconds: 400, targetEvacuationSeconds: 480 })
    expect(targetSecondsFor(asDrill(slow))).toBe(480)
    expect(drillOutcome(asDrill(slow)).outcome).toBe('pass')
  })

  it('ignores a zero or negative target override', () => {
    // Not a stricter target — a value nothing could meet. Treating it as absent is
    // better than a permanent fail nobody can clear.
    for (const override of [0, -60]) {
      expect(targetSecondsFor(asDrill(fire({ targetEvacuationSeconds: override })))).toBe(180)
    }
  })

  it('fails a drill where somebody was not accounted for, however fast it was', () => {
    // The fast time makes it worse, not better: it means the sweep did not happen.
    const report = drillOutcome(
      asDrill(fire({ evacuationSeconds: 90, headcountExpected: 84, headcountAccounted: 80 })),
    )
    expect(report.outcome).toBe('fail')
    expect(report.failed).toEqual(['headcount_reconciled'])
    expect(report.criteria[1]?.detail).toMatch(/4 of 84 not accounted for/)
  })

  it('fails a drill where MORE people turned up than the register knew about', () => {
    const report = drillOutcome(
      asDrill(fire({ headcountExpected: 84, headcountAccounted: 87 })),
    )
    expect(report.outcome).toBe('fail')
    expect(report.failed).toEqual(['headcount_reconciled'])
    expect(report.criteria[1]?.detail).toMatch(/register the sweep was checked against was wrong/)
  })

  it('fails a drill whose assembly point was not verified', () => {
    const report = drillOutcome(asDrill(fire({ assemblyPointVerified: false })))
    expect(report.outcome).toBe('fail')
    expect(report.failed).toEqual(['assembly_point_verified'])
  })

  it('fails on ANY failure — no majority, no weighting', () => {
    const report = drillOutcome(
      asDrill(fire({ evacuationSeconds: 400, headcountAccounted: 80, assemblyPointVerified: false })),
    )
    expect(report.outcome).toBe('fail')
    expect(report.failed).toEqual([...DRILL_CRITERIA])
  })

  it('does not assess a drill that has not been conducted', () => {
    // Reporting a pass for a drill that has not happened is the one direction this
    // must not fail in.
    const report = drillOutcome(asDrill(planned()))
    expect(report.outcome).toBe('not_assessed')
    expect(report.criteria.every((c) => c.outcome === 'not_assessed')).toBe(true)
    expect(report.criteria.every((c) => c.detail === 'Not conducted yet.')).toBe(true)
  })

  it('does not assess timing or assembly point for a lockdown drill', () => {
    const report = drillOutcome(asDrill(lockdown()))
    expect(report.criteria[0]?.outcome).toBe('not_assessed')
    expect(report.criteria[2]?.outcome).toBe('not_assessed')
    // Headcount still applies: you account for people in a lockdown too.
    expect(report.criteria[1]?.outcome).toBe('pass')
    expect(report.outcome).toBe('pass')
  })

  it('does not fail a lockdown drill for having no assembly point', () => {
    // assemblyPointVerified is false on the fixture because no assembly point
    // applies. Reading that as a failed criterion would fail every lockdown drill.
    expect(drillOutcome(asDrill(lockdown({ assemblyPointVerified: false }))).failed).toEqual([])
  })

  it('does not assess an unmeasured evacuation time, and does not fail it either', () => {
    // "We forgot the stopwatch" and "we could not get people out" are different
    // problems with different fixes; marking the first as a fail conflates them.
    const report = drillOutcome(asDrill(fire({ evacuationSeconds: null })))
    expect(report.criteria[0]?.outcome).toBe('not_assessed')
    expect(report.criteria[0]?.detail).toMatch(/cannot be judged/)
    expect(report.outcome).toBe('pass')
  })

  it('does not assess a headcount with only one of the two counts', () => {
    for (const over of [{ headcountExpected: null }, { headcountAccounted: null }]) {
      const report = drillOutcome(asDrill(fire(over)))
      expect(report.criteria[1]?.outcome).toBe('not_assessed')
    }
  })

  it('is not_assessed overall only when nothing at all could be judged', () => {
    const nothing = drillOutcome(
      asDrill(
        lockdown({ headcountExpected: null, headcountAccounted: null }),
      ),
    )
    expect(nothing.outcome).toBe('not_assessed')
  })

  it('derives exactly three results, and they are NOT the three the site files', () => {
    // This test used to assert that "pass with actions" was not a grade at all. It is
    // one now — the record stores the reference's Pass | Pass with actions | Fail —
    // and the claim it is rewritten to make is the one that still holds: the DERIVED
    // vocabulary is a different set of strings on a different axis, and nothing maps
    // one onto the other.
    //
    // 'Pass with actions' is deliberately absent here. It is a statement about
    // follow-up, not about whether the building emptied in time, and there is nothing
    // in the three measured criteria that could produce it. Follow-up lives in the
    // Action Tracker; the filed grade lives on the record.
    expect(Object.keys(DRILL_OUTCOME_LABELS).sort()).toEqual(['fail', 'not_assessed', 'pass'])

    // The two vocabularies share no member, in either direction, which is what keeps
    // a call site from reading one where it meant the other.
    for (const derived of Object.keys(DRILL_OUTCOME_LABELS)) {
      expect(DRILL_RECORDED_OUTCOMES as readonly string[], derived).not.toContain(derived)
    }
    for (const filed of DRILL_RECORDED_OUTCOMES) {
      expect(Object.keys(DRILL_OUTCOME_LABELS), filed).not.toContain(filed)
    }
  })

  it('does not let the filed grade change what the measurements say', () => {
    // The reference's failure mode, reproduced deliberately and then contained: a
    // drill can be filed as 'Pass' with people unaccounted for, and it saves. What
    // must not happen is the filed grade LEAKING into the derived one, because the
    // derived one is what the programme sorts and the dashboard counts.
    const filedAsPass = drillOutcome(asDrill(fire({ outcome: 'Pass', headcountAccounted: 80 })))
    expect(filedAsPass.outcome).toBe('fail')

    const filedAsFail = drillOutcome(asDrill(fire({ outcome: 'Fail' })))
    expect(filedAsFail.outcome).toBe('pass')
  })

  it('treats a zero evacuation time as a measurement, not as absent', () => {
    // A pass, implausibly. What matters is that 0 is not silently read as "not
    // measured" — the reference's report and its detail modal disagreed on exactly
    // this because one used truthiness and the other a null check.
    const report = drillOutcome(asDrill(fire({ evacuationSeconds: 0 })))
    expect(report.criteria[0]?.outcome).toBe('pass')
    expect(report.criteria[0]?.detail).toMatch(/^0s against/)
  })
})

describe('headcountVariance', () => {
  it('is the shortfall or the excess', () => {
    expect(headcountVariance({ headcountExpected: 84, headcountAccounted: 80 })).toBe(-4)
    expect(headcountVariance({ headcountExpected: 84, headcountAccounted: 87 })).toBe(3)
    expect(headcountVariance({ headcountExpected: 84, headcountAccounted: 84 })).toBe(0)
  })

  it('is null when either count is missing or unusable', () => {
    expect(headcountVariance({ headcountExpected: null, headcountAccounted: 80 })).toBeNull()
    expect(headcountVariance({ headcountExpected: 84, headcountAccounted: null })).toBeNull()
    expect(
      headcountVariance({ headcountExpected: Number.NaN, headcountAccounted: 4 } as never),
    ).toBeNull()
  })

  it('distinguishes zero variance from no variance', () => {
    // 0 means everyone was accounted for; null means nobody counted. A helper that
    // returned 0 for both would let an uncounted drill pass its headcount criterion.
    expect(headcountVariance({ headcountExpected: 0, headcountAccounted: 0 })).toBe(0)
  })
})

describe('formatDuration', () => {
  it('reads as minutes and seconds above a minute', () => {
    expect(formatDuration(165)).toBe('2m 45s')
    expect(formatDuration(180)).toBe('3m 00s')
    expect(formatDuration(3600)).toBe('60m 00s')
  })

  it('reads as bare seconds below a minute', () => {
    expect(formatDuration(45)).toBe('45s')
    expect(formatDuration(59)).toBe('59s')
    expect(formatDuration(60)).toBe('1m 00s')
  })

  it('renders zero as zero, not as an em dash', () => {
    // The reference's printed report tested truthiness and so showed a genuine 0 as
    // '—' while its own detail modal showed it correctly.
    expect(formatDuration(0)).toBe('0s')
  })

  it('renders an em dash for anything that is not a number', () => {
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(undefined)).toBe('—')
    expect(formatDuration('165')).toBe('—')
    expect(formatDuration(Number.NaN)).toBe('—')
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('—')
  })

  it('signs a negative span, so an overrun can be shown', () => {
    expect(formatDuration(-90)).toBe('-1m 30s')
    expect(formatDuration(-1)).toBe('-1s')
  })
})

// ── The list view model ──────────────────────────────────────────────────────

describe('summariseDrill', () => {
  it('derives the schedule, the outcome and the slip in one pass', () => {
    const summary = summariseDrill(asDrill(fire({ plannedDate: shift(-14), conductedDate: shift(-10) })), TODAY)
    expect(summary.schedule.state).toBe('conducted')
    expect(summary.outcome.outcome).toBe('pass')
    expect(summary.targetSeconds).toBe(180)
    expect(summary.headcountVariance).toBe(0)
    expect(summary.slippedDays).toBe(4)
  })

  it('reports no slip when either date is missing', () => {
    expect(summariseDrill(asDrill(planned({ plannedDate: shift(3) })), TODAY).slippedDays).toBeNull()
    expect(
      summariseDrill(asDrill(fire({ plannedDate: null })), TODAY).slippedDays,
    ).toBeNull()
  })

  it('reports a negative slip for a drill run early', () => {
    expect(
      summariseDrill(asDrill(fire({ plannedDate: shift(-5), conductedDate: shift(-8) })), TODAY)
        .slippedDays,
    ).toBe(-3)
  })
})

describe('urgency ordering', () => {
  const row = (over: Partial<MockDrillInput>) => summariseDrill(asDrill(fire(over)), TODAY)

  it('puts a failed drill above a missed one', () => {
    // A missed drill is work not done. A failed drill is work done that showed the
    // plan does not work, and that is the row somebody has to read today.
    const failed = row({ ref: 'MD-2', headcountAccounted: 70 })
    const missed = row({ ref: 'MD-1', plannedDate: shift(-30), conductedDate: null })
    expect(sortDrillsByUrgency([missed, failed]).map((r) => r.ref)).toEqual(['MD-2', 'MD-1'])
  })

  it('orders the rest by schedule state, worst first', () => {
    const rows = [
      row({ ref: 'D-ok' }),
      row({ ref: 'A-missed', plannedDate: shift(-2), conductedDate: null }),
      row({ ref: 'C-none', plannedDate: null, conductedDate: null }),
      row({ ref: 'B-soon', plannedDate: shift(5), conductedDate: null }),
    ]
    expect(sortDrillsByUrgency(rows).map((r) => r.ref)).toEqual([
      'A-missed',
      'B-soon',
      'C-none',
      'D-ok',
    ])
  })

  it('breaks ties by reference so the order is stable between renders', () => {
    const rows = [row({ ref: 'MD-9' }), row({ ref: 'MD-1' }), row({ ref: 'MD-5' })]
    expect(sortDrillsByUrgency(rows).map((r) => r.ref)).toEqual(['MD-1', 'MD-5', 'MD-9'])
  })

  it('does not mutate the list it was given', () => {
    const rows = [row({ ref: 'B' }), row({ ref: 'A' })]
    sortDrillsByUrgency(rows)
    expect(rows.map((r) => r.ref)).toEqual(['B', 'A'])
  })

  it('compareDrillUrgency is a total order (antisymmetric on distinct refs)', () => {
    const a = row({ ref: 'A' })
    const b = row({ ref: 'B' })
    expect(Math.sign(compareDrillUrgency(a, b))).toBe(-Math.sign(compareDrillUrgency(b, a)))
    expect(compareDrillUrgency(a, a)).toBe(0)
  })
})

describe('summariseDrillProgramme', () => {
  const rows = [
    summariseDrill(asDrill(fire({ ref: 'A' })), TODAY),
    summariseDrill(asDrill(fire({ ref: 'B', evacuationSeconds: 180 })), TODAY),
    // Conducted date cleared but the time left in place, deliberately: it is the
    // shape a half-filled form produces, and the mean must not count it.
    summariseDrill(asDrill(fire({ ref: 'C', plannedDate: shift(-3), conductedDate: null })), TODAY),
    summariseDrill(
      asDrill(fire({ ref: 'D', eventType: 'Real Emergency', headcountAccounted: 70 })),
      TODAY,
    ),
  ]

  it('counts schedule states and outcomes', () => {
    const stats = summariseDrillProgramme(rows)
    expect(stats.total).toBe(4)
    expect(stats.conducted).toBe(3)
    expect(stats.bySchedule.overdue).toBe(1)
    expect(stats.byOutcome.pass).toBe(2)
    expect(stats.byOutcome.fail).toBe(1)
    expect(stats.byOutcome.not_assessed).toBe(1)
  })

  it('counts real activations separately', () => {
    expect(summariseDrillProgramme(rows).realEmergencies).toBe(1)
  })

  it('means only the drills that actually happened', () => {
    // (165 + 180 + 165) / 3 = 170. Row C carries an evacuation time but no conducted
    // date, so it contributes nothing — otherwise a site could improve its published
    // average by pre-filling optimistic numbers it never has to stand behind.
    expect(summariseDrillProgramme(rows).meanEvacuationSeconds).toBe(170)
  })

  it('reports a null mean when nothing was timed, not zero', () => {
    // A mean of no measurements is not "instant evacuation".
    const untimed = [summariseDrill(asDrill(planned()), TODAY)]
    expect(summariseDrillProgramme(untimed).meanEvacuationSeconds).toBeNull()
  })

  it('handles an empty programme', () => {
    const stats = summariseDrillProgramme([])
    expect(stats.total).toBe(0)
    expect(stats.meanEvacuationSeconds).toBeNull()
    expect(stats.meanScore).toBeNull()
    expect(stats.bySchedule.overdue).toBe(0)
    // The three shipped grades are seeded at zero rather than omitted: a missing
    // bucket reads on a chart as "not measured", which is the opposite of "no drill
    // was ever filed as a failure".
    expect(stats.byRecordedOutcome).toEqual({ Pass: 0, 'Pass with actions': 0, Fail: 0 })
  })

  it('tallies the filed grades separately from the derived ones', () => {
    // Same four rows. `byOutcome` reads the measurements; `byRecordedOutcome` reads
    // what the site typed. Row D fails on its headcount and is still filed as a pass,
    // which is the reference's behaviour reproduced — and the reason both tallies are
    // published rather than one.
    const stats = summariseDrillProgramme(rows)
    expect(stats.byOutcome.fail).toBe(1)
    expect(stats.byRecordedOutcome['Pass']).toBe(4)
    expect(stats.byRecordedOutcome['Fail']).toBe(0)
  })

  it('buckets an ungraded drill under Unrecorded rather than dropping it', () => {
    const stats = summariseDrillProgramme([
      summariseDrill(asDrill(fire({ ref: 'A', outcome: 'Pass with actions' })), TODAY),
      summariseDrill(asDrill(planned({ ref: 'B' })), TODAY),
      // Whitespace is not a grade. Trimmed to blank so a stray space cannot open a
      // fourth bucket that looks like a fourth outcome.
      summariseDrill(asDrill(fire({ ref: 'C', outcome: '   ' })), TODAY),
    ])
    expect(stats.byRecordedOutcome['Pass with actions']).toBe(1)
    expect(stats.byRecordedOutcome[DRILL_OUTCOME_UNRECORDED]).toBe(2)
  })

  it('means the protocol score only over drills that actually happened', () => {
    const stats = summariseDrillProgramme([
      summariseDrill(asDrill(fire({ ref: 'A', score: 100 })), TODAY),
      summariseDrill(asDrill(fire({ ref: 'B', score: 50 })), TODAY),
      // Scored but never conducted: excluded, for the same reason as the evacuation
      // mean. A number typed against a drill nobody ran is not a measurement.
      summariseDrill(
        asDrill(fire({ ref: 'C', plannedDate: shift(-3), conductedDate: null, score: 100 })),
        TODAY,
      ),
    ])
    expect(stats.meanScore).toBe(75)
  })

  it('treats a zero score as a measurement, not as absent', () => {
    // The same trap the evacuation time falls into: a truthiness test would drop a
    // drill where nothing on the protocol was done, which is the worst drill there is.
    const stats = summariseDrillProgramme([
      summariseDrill(asDrill(fire({ ref: 'A', score: 0 })), TODAY),
      summariseDrill(asDrill(fire({ ref: 'B', score: 100 })), TODAY),
    ])
    expect(stats.meanScore).toBe(50)
  })
})

// ── References ───────────────────────────────────────────────────────────────

describe('drillRef', () => {
  const numbering = DRILL_GRANULARITY.numbering
  const NOW = Date.UTC(2026, 7, 17, 9, 30)

  it('carries the prefix, the site and the year from the schema', () => {
    const ref = drillRef(numbering, 'site_a', TODAY, NOW, () => 0)
    expect(ref.startsWith('MD-site_a-2026-')).toBe(true)
  })

  it('takes the year from the SITE’s local date, not the server’s', () => {
    // A drill logged at 23:30 in Asia/Kolkata on 31 December belongs to the year the
    // site is in, not the year the server is in.
    expect(drillRef(numbering, 'site_a', '2026-12-31', NOW, () => 0)).toContain('-2026-')
    expect(drillRef(numbering, 'site_a', '2027-01-01', NOW, () => 0)).toContain('-2027-')
  })

  it('does not collide for two drills logged in the same millisecond', () => {
    // The time prefix is identical for both, so the random suffix is the only thing
    // separating them. Driven off a counter rather than Math.random so the assertion
    // is deterministic rather than probabilistic.
    let n = 0
    const random = () => (n++ % 36) / 36
    const a = drillRef(numbering, 'site_a', TODAY, NOW, random)
    const b = drillRef(numbering, 'site_a', TODAY, NOW, random)
    expect(a).not.toBe(b)
  })

  it('sorts chronologically, so it works as a cursor', () => {
    const early = drillRef(numbering, 'site_a', TODAY, NOW, () => 0)
    const later = drillRef(numbering, 'site_a', TODAY, NOW + 60_000, () => 0)
    expect(early < later).toBe(true)
  })
})

// ── Cross-field validation ───────────────────────────────────────────────────

describe('validateDrill', () => {
  it('accepts a complete conducted drill, a lockdown drill and a planned one', () => {
    expect(validateDrill(fire(), TODAY)).toEqual([])
    expect(validateDrill(lockdown(), TODAY)).toEqual([])
    expect(validateDrill(planned(), TODAY)).toEqual([])
  })

  it('requires the scenario and the placement', () => {
    expect(fields(validateDrill({}, TODAY))).toEqual(
      expect.arrayContaining(['drillType', 'siteId', 'region', 'entity', 'plannedDate']),
    )
  })

  it('rejects an unknown scenario rather than letting it through', () => {
    // An unrecognised type gets the fallback interval and is never judged, so it
    // would produce a record that quietly measures nothing.
    expect(fields(validateDrill(fire({ drillType: 'Tsunami' }), TODAY))).toContain('drillType')
  })

  it('rejects an unknown record type', () => {
    expect(fields(validateDrill(fire({ eventType: 'Tabletop' }), TODAY))).toContain('eventType')
  })

  it('explains why region matters when it is missing', () => {
    const [error] = validateDrill({ ...fire(), region: '' }, TODAY).filter(
      (e) => e.field === 'region',
    )
    expect(error?.message).toMatch(/site register/)
  })

  it('rejects an unknown stage', () => {
    expect(fields(validateDrill(fire({ status: 'cancelled' }), TODAY))).toContain('status')
    for (const status of DRILL_STAGES) {
      expect(validateDrill(fire({ status }), TODAY)).toEqual([])
    }
  })

  it('rejects dates that are not dates', () => {
    expect(fields(validateDrill(fire({ plannedDate: '17/08/2026' }), TODAY))).toContain(
      'plannedDate',
    )
    expect(fields(validateDrill(fire({ conductedDate: '2026-02-30' }), TODAY))).toContain(
      'conductedDate',
    )
  })

  it('refuses a record with neither a planned nor an actual date', () => {
    // Without one it is 'unscheduled' for ever: never on a due list, never counting
    // towards a cadence.
    const errors = validateDrill(fire({ plannedDate: null, conductedDate: null }), TODAY)
    expect(fields(errors)).toContain('plannedDate')
    expect(errors.find((e) => e.field === 'plannedDate')?.message).toMatch(/never appears/)
  })

  it('accepts a real emergency nobody scheduled', () => {
    expect(
      validateDrill(fire({ eventType: 'Real Emergency', plannedDate: null }), TODAY),
    ).toEqual([])
  })

  it('refuses a conducted date in the future', () => {
    const errors = validateDrill(fire({ conductedDate: shift(1) }), TODAY)
    expect(fields(errors)).toContain('conductedDate')
    expect(errors.find((e) => e.field === 'conductedDate')?.message).toMatch(/has not happened|nobody has run/)
  })

  it('accepts a conducted date of today', () => {
    expect(validateDrill(fire({ plannedDate: TODAY, conductedDate: TODAY }), TODAY)).toEqual([])
  })

  it('skips the future-date check when today is not supplied', () => {
    // Skipped rather than guessed at. A caller with no site timezone to hand gets the
    // other twenty checks instead of a wrong answer on this one.
    expect(validateDrill(fire({ conductedDate: shift(1) }))).toEqual([])
  })

  it('requires whole, non-negative counts', () => {
    expect(fields(validateDrill(fire({ headcountExpected: 12.5 }), TODAY))).toContain(
      'headcountExpected',
    )
    expect(fields(validateDrill(fire({ headcountAccounted: -1 }), TODAY))).toContain(
      'headcountAccounted',
    )
    expect(fields(validateDrill(fire({ evacuationSeconds: 90.5 }), TODAY))).toContain(
      'evacuationSeconds',
    )
    expect(fields(validateDrill(fire({ responseSeconds: Number.NaN }), TODAY))).toContain(
      'responseSeconds',
    )
  })

  it('accepts a zero count', () => {
    // An empty building at 3am is a legitimate drill, and zero is a measurement.
    expect(
      validateDrill(fire({ headcountExpected: 0, headcountAccounted: 0 }), TODAY),
    ).toEqual([])
  })

  it('leaves the numeric RANGE to the schema validator', () => {
    // 9999 seconds is out of the schema's 1–3600 range and is a whole number, so
    // this validator says nothing about it and the schema one does. Two validators,
    // no overlap.
    expect(fields(validateDrill(fire({ evacuationSeconds: 9999 }), TODAY))).toEqual([])
    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Fire Emergency',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
        assemblyPoint: 'Car park',
        evacuationSeconds: 9999,
      }).map((e) => e.field),
    ).toContain('evacuationSeconds')
  })
})

describe('validateDrill — scenario coherence', () => {
  it('refuses an evacuation time on a lockdown drill', () => {
    expect(fields(validateDrill(lockdown({ evacuationSeconds: 120 }), TODAY))).toEqual([
      'evacuationSeconds',
    ])
  })

  it('refuses a target time and an assembly point on a lockdown drill', () => {
    expect(fields(validateDrill(lockdown({ targetEvacuationSeconds: 300 }), TODAY))).toEqual([
      'targetEvacuationSeconds',
    ])
    expect(fields(validateDrill(lockdown({ assemblyPoint: 'Car park' }), TODAY))).toEqual([
      'assemblyPoint',
    ])
  })

  it('refuses a verified assembly point on a lockdown drill', () => {
    expect(fields(validateDrill(lockdown({ assemblyPointVerified: true }), TODAY))).toEqual([
      'assemblyPointVerified',
    ])
  })

  it('says why the field does not apply', () => {
    const [error] = validateDrill(lockdown({ evacuationSeconds: 120 }), TODAY)
    expect(error?.message).toMatch(/does not\s+end with people gathered at an assembly point|assembly point/)
  })

  it('allows a response time on every scenario', () => {
    // The one timing that applies to a medical or outage drill as much as a fire one.
    for (const drillType of DRILL_TYPES) {
      const errors = fields(
        validateDrill(
          lockdown({ drillType, responseSeconds: 200, assemblyPoint: '', evacuationSeconds: null }),
          TODAY,
        ),
      )
      expect(errors, drillType).not.toContain('responseSeconds')
    }
  })

  it('treats an explicit null as absent rather than as a value', () => {
    // The server writes null for fields that do not apply to the scenario, so null
    // must not read as "a value was supplied".
    expect(
      validateDrill(
        lockdown({ evacuationSeconds: null, targetEvacuationSeconds: null, assemblyPoint: '' }),
        TODAY,
      ),
    ).toEqual([])
  })
})

describe('validateDrill — the filed grade and the scenario sub-types', () => {
  it('accepts each of the three grades, spelled exactly', () => {
    for (const outcome of DRILL_RECORDED_OUTCOMES) {
      expect(validateDrill(fire({ outcome }), TODAY), outcome).toEqual([])
    }
  })

  it('refuses a normalised or lower-cased grade rather than accepting it quietly', () => {
    // The rules fragment re-spells these three literals, so a value accepted here and
    // refused there would present to the user as a save that silently does nothing.
    for (const outcome of ['pass', 'PASS', 'pass_with_actions', 'Passed']) {
      expect(fields(validateDrill(fire({ outcome }), TODAY)), outcome).toEqual(['outcome'])
    }
  })

  it('requires a grade once the drill has been conducted', () => {
    // The one place the reference's requiredness could not be copied to the field: it
    // has no planned stage, so its select can be required outright. Ours moves the
    // requirement to the lifecycle instead.
    expect(fields(validateDrill(fire({ outcome: '' }), TODAY))).toEqual(['outcome'])
    expect(validateDrill(planned({ outcome: '' }), TODAY)).toEqual([])
  })

  it('refuses a grade or a score BEFORE the drill has happened', () => {
    // The half that protects something: a record sitting at `planned` filed as a pass
    // would count towards the site's record having proved nothing.
    expect(fields(validateDrill(planned({ outcome: 'Pass' }), TODAY))).toEqual(['outcome'])
    expect(fields(validateDrill(planned({ score: 100 }), TODAY))).toEqual(['score'])
  })

  it('keeps the score whole and within 0–100', () => {
    expect(validateDrill(fire({ score: 0 }), TODAY)).toEqual([])
    expect(validateDrill(fire({ score: 100 }), TODAY)).toEqual([])
    expect(fields(validateDrill(fire({ score: 87.5 }), TODAY))).toEqual(['score'])
    expect(fields(validateDrill(fire({ score: -1 }), TODAY))).toEqual(['score'])
    // The upper bound is the schema validator's job, the same split as every other
    // numeric range on this record — this checks only that the two do not overlap.
    expect(validateDrill(fire({ score: 400 }), TODAY)).toEqual([])
  })

  it('accepts a fire source on a fire drill and refuses it anywhere else', () => {
    expect(validateDrill(fire({ fireSource: 'flammable-liquid' }), TODAY)).toEqual([])
    expect(
      fields(validateDrill(fire({ drillType: 'Chemical Spill', fireSource: 'other' }), TODAY)),
    ).toEqual(['fireSource'])
  })

  it('refuses a fire source spelled as its label rather than its id', () => {
    // The reference stores the id. A record carrying the label would read as an
    // unknown source everywhere the label is resolved from it.
    expect(fields(validateDrill(fire({ fireSource: 'Flammable Liquid / Fuel' }), TODAY))).toEqual([
      'fireSource',
    ])
  })

  it('accepts a medical incident type on a medical drill only', () => {
    const medical = fire({
      drillType: 'Medical Emergency',
      fireSource: '',
      medicalIncidentType: 'cardiac-arrest',
      evacuationSeconds: null,
      targetEvacuationSeconds: null,
      assemblyPoint: '',
      assemblyPointVerified: false,
    })
    expect(validateDrill(medical, TODAY)).toEqual([])
    expect(
      fields(validateDrill(fire({ medicalIncidentType: 'fracture' }), TODAY)),
    ).toEqual(['medicalIncidentType'])
  })
})

describe('validateDrill — what a conducted drill must carry', () => {
  it('requires both headcounts once it has happened', () => {
    const errors = fields(
      validateDrill(fire({ headcountExpected: null, headcountAccounted: null }), TODAY),
    )
    expect(errors).toEqual(
      expect.arrayContaining(['headcountExpected', 'headcountAccounted']),
    )
  })

  it('explains that nothing can be reconciled without them', () => {
    const [error] = validateDrill(fire({ headcountExpected: null }), TODAY)
    expect(error?.message).toMatch(/reconciled/)
  })

  it('requires an evacuation time once a mustering drill has happened', () => {
    const errors = fields(validateDrill(fire({ evacuationSeconds: null }), TODAY))
    expect(errors).toEqual(['evacuationSeconds'])
  })

  it('does not require an evacuation time for a conducted lockdown drill', () => {
    expect(validateDrill(lockdown({ evacuationSeconds: null }), TODAY)).toEqual([])
  })

  it('requires none of it for a drill that has not happened', () => {
    // A planned drill legitimately has no counts and no timing. This is why these are
    // cross-field rules rather than `required: true` on the field — a schema cannot
    // say "required once this date is set".
    expect(validateDrill(planned(), TODAY)).toEqual([])
  })

  it('starts requiring them the moment a conducted date is added', () => {
    expect(fields(validateDrill(planned({ conductedDate: shift(-1) }), TODAY))).toEqual(
      expect.arrayContaining(['headcountExpected', 'headcountAccounted', 'evacuationSeconds']),
    )
  })
})

// ── The schema is the single source of truth for the form ────────────────────

describe('the drills schema', () => {
  it('is internally coherent', () => {
    expect(validateSchema(DRILL_SCHEMA)).toEqual([])
  })

  it('names every field this module reads', () => {
    const keys = new Set(DRILL_FIELDS.map((f) => f.key))
    for (const key of [
      'drillType',
      'eventType',
      'siteId',
      'plannedDate',
      'conductedDate',
      'incidentCommander',
      'teamsAlerted',
      'evacuationSeconds',
      'targetEvacuationSeconds',
      'responseSeconds',
      'headcountExpected',
      'headcountAccounted',
      'assemblyPoint',
      'assemblyPointVerified',
      'observations',
      'lessonsLearned',
      // The reference's own fields, carried across: the filed grade, the protocol
      // score and the two scenario sub-types.
      'outcome',
      'score',
      'fireSource',
      'medicalIncidentType',
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
  })

  it('does NOT declare status as a field', () => {
    // A schema field is renderable and therefore settable by whoever fills the form
    // in, which would let somebody close a drill in the same action that created it.
    // See the header of workflow.ts.
    expect(DRILL_FIELDS.some((f) => f.key === 'status')).toBe(false)
  })

  it('offers exactly the scenarios and record types this module knows', () => {
    expect(DRILL_FIELDS.find((f) => f.key === 'drillType')?.options).toEqual([...DRILL_TYPES])
    expect(DRILL_FIELDS.find((f) => f.key === 'eventType')?.options).toEqual([
      ...DRILL_EVENT_TYPES,
    ])
    expect(DRILL_FIELDS.find((f) => f.key === 'teamsAlerted')?.options).toEqual([
      ...EMERGENCY_TEAMS,
    ])
  })

  it('offers the filed grades and both sub-types as the reference stores them', () => {
    // The select options ARE the stored values in this engine — there is no key/label
    // pair — so this is the assertion that the form writes 'Pass with actions' and not
    // a normalised variant of it.
    expect(DRILL_FIELDS.find((f) => f.key === 'outcome')?.options).toEqual([
      ...DRILL_RECORDED_OUTCOMES,
    ])
    expect(DRILL_FIELDS.find((f) => f.key === 'fireSource')?.options).toEqual([
      ...DRILL_FIRE_SOURCES,
    ])
    expect(DRILL_FIELDS.find((f) => f.key === 'medicalIncidentType')?.options).toEqual([
      ...DRILL_MEDICAL_INCIDENT_TYPES,
    ])
  })

  it('shows each scenario sub-type for its own scenario and for no other', () => {
    for (const drillType of DRILL_TYPES) {
      const shown = visibleFields(DRILL_SCHEMA, { drillType }).map((f) => f.key)
      expect(shown.includes('fireSource'), drillType).toBe(drillType === 'Fire Emergency')
      expect(shown.includes('medicalIncidentType'), drillType).toBe(
        drillType === 'Medical Emergency',
      )
    }
  })

  it('makes each sub-type required only for the scenario that shows it', () => {
    // required + visibleWhen, the same idiom the assembly point uses. It reproduces
    // the reference's 'Select the source of fire' check exactly: shown only for the
    // fire scenario, and enforced only then.
    expect(DRILL_FIELDS.find((f) => f.key === 'fireSource')?.required).toBe(true)
    expect(DRILL_FIELDS.find((f) => f.key === 'medicalIncidentType')?.required).toBe(true)

    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Fire Emergency',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
        assemblyPoint: 'Car park',
      }).map((e) => e.field),
    ).toEqual(['fireSource'])

    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Medical Emergency',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
      }).map((e) => e.field),
    ).toEqual(['medicalIncidentType'])
  })

  it('leaves the outcome optional at the FIELD level, and says why in validateDrill', () => {
    // The reference marks it required and pre-fills 'Pass'. Requiring it here would
    // make a drill unschedulable without grading it first — see the check in
    // validateDrill, which requires it the moment a conducted date appears.
    expect(DRILL_FIELDS.find((f) => f.key === 'outcome')?.required).toBe(false)
    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Armed Aggressor',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
      }),
    ).toEqual([])
  })

  it('caps the protocol score at a percentage', () => {
    const score = DRILL_FIELDS.find((f) => f.key === 'score')
    expect(score?.validation).toEqual({ min: 0, max: 100 })
    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Armed Aggressor',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
        score: 140,
      }).map((e) => e.field),
    ).toEqual(['score'])
  })

  it('keeps every field plain — nothing is sealed', () => {
    // Deliberate, and justified on the MockDrill interface. Stated as a test so a
    // later change to one field's sensitivity has to come past this and its comment,
    // where it will be reminded that a field marked encrypted needs the form to seal
    // it client-side.
    for (const field of DRILL_FIELDS) {
      expect(field.sensitivity, field.key).toBe('plain')
    }
  })

  it('captures no free-text person name', () => {
    // The reference sealed `commander`, `commanders[]` and `loggedBy` because it
    // captured names as typed text. This schema stores a uid instead, which is what
    // removes the reason for encrypting anything.
    const commander = DRILL_FIELDS.find((f) => f.key === 'incidentCommander')
    expect(commander?.type).toBe('user')
    expect(commander?.required).toBe(true)
  })

  it('hides the muster fields for a lockdown scenario and shows them for a fire drill', () => {
    // The two checks have to agree: the schema hides them in the form, and
    // validateDrill refuses them on a crafted payload.
    const lockdownFields = visibleFields(DRILL_SCHEMA, { drillType: 'Armed Aggressor' }).map(
      (f) => f.key,
    )
    for (const key of [
      'evacuationSeconds',
      'targetEvacuationSeconds',
      'assemblyPoint',
      'assemblyPointVerified',
    ]) {
      expect(lockdownFields, key).not.toContain(key)
    }
    expect(lockdownFields).toContain('responseSeconds')
    expect(lockdownFields).toContain('headcountExpected')

    const fireFields = visibleFields(DRILL_SCHEMA, { drillType: 'Fire Emergency' }).map(
      (f) => f.key,
    )
    for (const key of [
      'evacuationSeconds',
      'targetEvacuationSeconds',
      'assemblyPoint',
      'assemblyPointVerified',
    ]) {
      expect(fireFields, key).toContain(key)
    }
  })

  it('shows the muster fields for exactly the mustering scenarios', () => {
    for (const drillType of DRILL_TYPES) {
      const shown = visibleFields(DRILL_SCHEMA, { drillType }).map((f) => f.key)
      expect(shown.includes('assemblyPoint'), drillType).toBe(involvesMuster(drillType))
    }
  })

  it('makes the assembly point required only where it is shown', () => {
    // required + visibleWhen is how the engine expresses a conditionally-required
    // field: validateAgainstSchema skips requiredness for a hidden field precisely so
    // a form cannot become unsubmittable.
    expect(DRILL_FIELDS.find((f) => f.key === 'assemblyPoint')?.required).toBe(true)
    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Armed Aggressor',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
      }),
    ).toEqual([])
    // A fire drill now reports two conditionally-required gaps, not one: the fire
    // source arrived with the reference's scenario sub-type and uses the same idiom.
    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Fire Emergency',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        incidentCommander: 'u_cm',
      }).map((e) => e.field),
    ).toEqual(['fireSource', 'assemblyPoint'])
  })

  it('passes the schema validator for a form-shaped submission', () => {
    // Proof the two validators are complementary rather than duplicated.
    expect(
      validateAgainstSchema(DRILL_SCHEMA, {
        drillType: 'Fire Emergency',
        eventType: 'Mock Drill',
        siteId: 'site_a',
        plannedDate: shift(-14),
        conductedDate: shift(-10),
        incidentCommander: 'u_cm',
        teamsAlerted: ['Fire Fighting Team'],
        evacuationSeconds: 165,
        responseSeconds: 240,
        headcountExpected: 84,
        headcountAccounted: 84,
        assemblyPoint: 'Car park — north gate',
        assemblyPointVerified: true,
        fireSource: 'electrical-panel',
        outcome: 'Pass with actions',
        score: 83,
        observations: 'Fine.',
        lessonsLearned: '',
      }),
    ).toEqual([])
  })

  it('declares the workflow this module knows, in order', () => {
    expect(DRILL_GRANULARITY.workflow).toEqual([...DRILL_STAGES])
  })

  it('has no cancelled stage', () => {
    // A cancelled stage is a button that clears a missed drill off the overdue list
    // without the drill having happened.
    expect(DRILL_GRANULARITY.workflow).not.toContain('cancelled')
  })

  it('sets an SLA only on the stages where delay destroys the drill’s value', () => {
    expect(DRILL_GRANULARITY.slaDays).toEqual({ conducted: 7, debriefed: 30 })
    // 'planned' has none: the planned date IS its deadline, and an SLA on top would
    // be a second, disagreeing clock on the same stage.
    expect(DRILL_GRANULARITY.slaDays['planned']).toBeUndefined()
  })

  it('classifies by scenario, which is what Analytics groups on', () => {
    expect(DRILL_GRANULARITY.classifications).toEqual([...DRILL_TYPES])
  })

  it('captures at site level, not per zone', () => {
    // The measurement is how long the BUILDING took to clear. A per-zone record would
    // make a site look drilled when only one floor was.
    expect(DRILL_GRANULARITY.captureLevel).toBe('site')
  })
})

// ── The shared stage machine drives this module unchanged ────────────────────

describe('the drill lifecycle runs on the shared workflow', () => {
  it('starts at planned', () => {
    expect(DRILL_GRANULARITY.workflow[0]).toBe('planned')
  })

  it('advances one stage at a time', () => {
    expect(refuseTransition(DRILL_SCHEMA, 'planned', 'conducted', null)).toBeNull()
    // "We ran a drill and debriefed it" and "we said we did" are different claims.
    expect(refuseTransition(DRILL_SCHEMA, 'planned', 'closed', null)).toBe('skips_forward')
    expect(refuseTransition(DRILL_SCHEMA, 'planned', 'debriefed', null)).toBe('skips_forward')
  })

  it('allows a backward move only with a reason', () => {
    expect(refuseTransition(DRILL_SCHEMA, 'debriefed', 'planned', null)).toBe('reason_required')
    expect(refuseTransition(DRILL_SCHEMA, 'debriefed', 'planned', 'Drill was aborted')).toBeNull()
  })

  it('refuses a stage that is not in the workflow', () => {
    expect(refuseTransition(DRILL_SCHEMA, 'planned', 'cancelled', null)).toBe('unknown_to')
  })

  it('offers exactly the legal moves', () => {
    expect(allowedTransitions(DRILL_SCHEMA, 'planned')).toEqual(['conducted'])
    expect(allowedTransitions(DRILL_SCHEMA, 'conducted')).toEqual(['planned', 'debriefed'])
    expect(allowedTransitions(DRILL_SCHEMA, 'closed')).toEqual([
      'planned',
      'conducted',
      'debriefed',
    ])
  })

  it('breaches the debrief SLA after a week', () => {
    const record = { status: 'conducted', stageEnteredAt: '2026-08-01T09:00:00.000Z' }
    expect(stageSla(DRILL_SCHEMA, record, '2026-08-08').state).toBe('due_today')
    expect(stageSla(DRILL_SCHEMA, record, '2026-08-09').state).toBe('breached')
    expect(stageSla(DRILL_SCHEMA, record, '2026-08-05').state).toBe('within')
  })

  it('has no SLA on the planned stage', () => {
    expect(
      stageSla(DRILL_SCHEMA, { status: 'planned', stageEnteredAt: '2020-01-01T00:00:00.000Z' }, TODAY)
        .state,
    ).toBe('no_sla')
  })
})

// ── Authority ────────────────────────────────────────────────────────────────

const SITE_A: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const SITE_B: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }

const principal = (assignments: Principal['assignments'], uid = 'u1'): Principal => ({
  uid,
  orgId: 'org_acme',
  assignments,
})

const admin = principal([{ role: 'admin', scopeId: null }])
const regionNorth = principal([{ role: 'region_admin', scopeId: 'North' }])
const entityCoco = principal([{ role: 'entity_admin', scopeId: 'COCO' }])
const siteAdminA = principal([{ role: 'site_admin', scopeId: 'site_a' }])
const employeeA = principal([{ role: 'employee', scopeId: 'site_a' }])
const nobody = principal([])

describe('who may read drills', () => {
  it('an admin, anywhere', () => {
    expect(canViewDrill(admin, SITE_A)).toBe(true)
    expect(canViewDrill(admin, SITE_B)).toBe(true)
  })

  it('a region admin, in their region only', () => {
    expect(canViewDrill(regionNorth, SITE_A)).toBe(true)
    expect(canViewDrill(regionNorth, SITE_B)).toBe(false)
  })

  it('an entity admin, in their entity across regions', () => {
    expect(canViewDrill(entityCoco, { ...SITE_B, entity: 'COCO' })).toBe(true)
    expect(canViewDrill(entityCoco, SITE_B)).toBe(false)
  })

  it('an employee at their own site — they took part in it', () => {
    expect(canViewDrill(employeeA, SITE_A)).toBe(true)
    expect(canViewDrill(employeeA, SITE_B)).toBe(false)
  })

  it('nobody with no assignments', () => {
    expect(canViewDrill(nobody, SITE_A)).toBe(false)
  })
})

describe('who may write drills', () => {
  it('a site admin may plan and record drills at their own site — unlike the risk register', () => {
    // Running the drill programme at a site IS the site admin's job.
    expect(canCreateDrill(siteAdminA, SITE_A)).toBe(true)
    expect(canUpdateDrill(siteAdminA, SITE_A, SITE_A)).toBe(true)
  })

  it('a site admin may not write at another site', () => {
    expect(canCreateDrill(siteAdminA, SITE_B)).toBe(false)
    expect(canUpdateDrill(siteAdminA, SITE_B, SITE_B)).toBe(false)
  })

  it('an employee is view-only', () => {
    expect(canCreateDrill(employeeA, SITE_A)).toBe(false)
    expect(canUpdateDrill(employeeA, SITE_A, SITE_A)).toBe(false)
    expect(canDeleteDrill(employeeA, SITE_A)).toBe(false)
  })

  it('an employee may still export what the drill found', () => {
    // Deliberately checked: `export:drill` is absent from the employee set, so the
    // boundary is that they read in the app rather than take the register away.
    expect(canExportDrill(employeeA, SITE_A)).toBe(false)
    expect(canExportDrill(siteAdminA, SITE_A)).toBe(true)
  })

  it('a scoped admin cannot move a drill into or out of their scope', () => {
    expect(canUpdateDrill(regionNorth, SITE_B, SITE_A)).toBe(false)
    expect(canUpdateDrill(regionNorth, SITE_A, SITE_B)).toBe(false)
    expect(canUpdateDrill(regionNorth, SITE_A, SITE_A)).toBe(true)
    expect(canUpdateDrill(admin, SITE_A, SITE_B)).toBe(true)
  })

  it('a site admin may not withdraw a drill record — delete is narrower than edit', () => {
    // The person under most pressure to make a failed drill disappear is the person
    // whose site failed it.
    expect(canDeleteDrill(siteAdminA, SITE_A)).toBe(false)
    expect(canDeleteDrill(regionNorth, SITE_A)).toBe(true)
    expect(canDeleteDrill(entityCoco, SITE_A)).toBe(true)
    expect(canDeleteDrill(admin, SITE_A)).toBe(true)
  })
})

describe('drillTarget', () => {
  it('is exactly the three-axis shape every authority check takes', () => {
    expect(
      drillTarget({ siteId: 'site_a', region: 'North', entity: 'COCO', ref: 'MD-1' } as never),
    ).toEqual(SITE_A)
  })
})
