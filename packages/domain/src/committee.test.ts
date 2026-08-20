import { describe, expect, it } from 'vitest'
import {
  COMMITTEE_MEMBER_ROLES,
  COMMITTEE_SIDES,
  COMMITTEE_STATUSES,
  COMMITTEE_TYPES,
  COMMITTEE_TYPE_DEFINITIONS,
  DEFAULT_MEETING_TYPE,
  EXTERNAL_ATTENDEE_DEPT,
  EXTERNAL_ATTENDEE_ROLE,
  FREQUENCY_INTERVAL_DAYS,
  MEETING_CADENCE_REQUIREMENTS,
  MEETING_DUE_LEVELS,
  MEETING_DUE_LEVEL_LABELS,
  MEETING_DUE_LEVEL_RANK,
  MEETING_DUE_SOON_DAYS,
  MEETING_FREQUENCIES,
  MEETING_KINDS,
  MEETING_STATUSES,
  MEETING_TYPES,
  MONTH_NAMES,
  STATUTORY_COMPOSITION,
  STATUTORY_QUORUM,
  VOLUNTARY_QUORUM,
  activeMembers,
  assessQuorum,
  blankAttendance,
  cadenceState,
  canCreateCommittee,
  canDissolveCommittee,
  canManageMembers,
  canRecordMeeting,
  canUpdateCommittee,
  canViewCommittee,
  committeeCadence,
  committeeTarget,
  committeeTypeDefinition,
  committeeTypeLabel,
  compareCommitteeUrgency,
  compositionProblems,
  compositionRuleFor,
  defaultQuorumFor,
  externalAttendee,
  isCommitteeType,
  isExternalAttendee,
  isMeetingFrequency,
  isMeetingType,
  isStatutoryCommittee,
  lastQuorateMeetingDate,
  meetingCadenceRequirement,
  meetingHasHappened,
  meetingQuorum,
  memberIsActive,
  membersInRole,
  newCommitteeMember,
  owesMeetings,
  pendingMeetingSubject,
  pendingMeetingTypes,
  quorumRuleOf,
  rosterRemovals,
  seatsBySide,
  sortCommitteesByUrgency,
  summariseCommittee,
  summariseCommitteeRegister,
  validateAttendance,
  validateCommittee,
  validateMeeting,
  validateQuorumFields,
  validateRoster,
  type AttendanceEntry,
  type Committee,
  type CommitteeMember,
  type Meeting,
  type MeetingType,
  type QuorumRule,
} from './committee'
import {
  COMMITTEE_SCHEMA,
  COMMITTEE_SCHEMAS,
  MEETING_SCHEMA,
} from './schemas/committee'
import { validateAgainstSchema, validateSchema, isEncrypted } from './schema'
import { fieldsRequiringSeal } from './schema-partial'
import type { Principal, RecordTarget } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// The two things this file is really testing are QUORUM and CADENCE, and the join
// between them: an inquorate meeting is not a meeting, so it must not reset the
// clock. Get that wrong in the lenient direction and an organization that has held
// six gatherings with no worker representative in the room reads as fully
// compliant — which is the failure the module exists to prevent.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

const fields = (errors: readonly { field: string }[]) => errors.map((e) => e.field)
const messages = (errors: readonly { message: string }[]) => errors.map((e) => e.message).join(' | ')

// ── Fixtures ─────────────────────────────────────────────────────────────────

let seq = 0
const member = (over: Partial<CommitteeMember> = {}): CommitteeMember => ({
  id: `cm_${(seq += 1)}`,
  userId: null,
  name: `Member ${seq}`,
  designation: 'Operator',
  side: 'worker',
  role: 'member',
  appointedOn: '2026-01-01',
  steppedDownOn: null,
  ...over,
})

/** A lawfully constituted statutory committee: 3 + 3, one chair, one secretary. */
const statutoryRoster = (): CommitteeMember[] => [
  member({ id: 'm_chair', name: 'Anita Rao', side: 'management', role: 'chair' }),
  member({ id: 'm_sec', name: 'Bimal Sen', side: 'management', role: 'secretary' }),
  member({ id: 'm_mgmt', name: 'Chetan Iyer', side: 'management', role: 'member' }),
  member({ id: 'm_w1', name: 'Deepa Nair', side: 'worker', role: 'member' }),
  member({ id: 'm_w2', name: 'Elango K', side: 'worker', role: 'member' }),
  member({ id: 'm_w3', name: 'Farida Q', side: 'worker', role: 'member' }),
]

const committee = (over: Partial<Committee> = {}): Committee => ({
  id: 'c_1',
  orgId: 'org_acme',
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  schemaVersion: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u1',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u1',
  deletedAt: null,
  name: 'Bengaluru Plant Safety Committee',
  type: 'safety_committee',
  scope: 'All plant operations including contractors',
  frequency: 'quarterly',
  constitutedOn: '2026-01-01',
  quorumMinAttendees: 4,
  quorumMinManagement: 1,
  quorumMinWorkers: 1,
  quorumRequiresChair: true,
  members: statutoryRoster(),
  status: 'active',
  stageEnteredAt: '2026-01-01T00:00:00.000Z',
  stageHistory: [],
  ...over,
})

const attended = (ids: readonly string[], roster: readonly CommitteeMember[]): AttendanceEntry[] =>
  roster.map((m) => ({
    memberId: m.id,
    name: m.name,
    present: ids.includes(m.id),
    apology: ids.includes(m.id) ? '' : 'Leave',
    role: m.designation,
    dept: '',
  }))

const meeting = (over: Partial<Meeting> = {}): Meeting => ({
  id: 'mt_1',
  orgId: 'org_acme',
  committeeId: 'c_1',
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  schemaVersion: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u1',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u1',
  deletedAt: null,
  kind: 'regular',
  type: 'HSE Committee Meeting',
  heldOn: shift(-10),
  startTime: '10:30',
  venue: 'Plant conference room',
  subject: 'Monthly HSE committee — incident review',
  preRequisites: 'Monthly inspection report',
  minutes: 'enc:v1:opaque',
  decisions: 'enc:v1:opaque',
  attendance: [],
  quorumRule: null,
  nextMeetingPlannedOn: null,
  status: 'held',
  stageEnteredAt: '2026-01-01T00:00:00.000Z',
  stageHistory: [],
  ...over,
})

/** A quorate meeting of the default statutory committee, held `daysAgo` ago. */
const quorateMeeting = (daysAgo: number, over: Partial<Meeting> = {}): Meeting => {
  const roster = statutoryRoster()
  return meeting({
    id: `mt_${daysAgo}`,
    heldOn: shift(-daysAgo),
    attendance: attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], roster),
    ...over,
  })
}

// ── The catalogue of committee types ─────────────────────────────────────────

describe('committee type catalogue', () => {
  it('defines every declared type exactly once', () => {
    expect(COMMITTEE_TYPE_DEFINITIONS.map((d) => d.code)).toEqual([...COMMITTEE_TYPES])
    expect(new Set(COMMITTEE_TYPE_DEFINITIONS.map((d) => d.code)).size).toBe(
      COMMITTEE_TYPES.length,
    )
  })

  it('marks the safety committee, and only it, as statutory', () => {
    expect(COMMITTEE_TYPE_DEFINITIONS.filter((d) => d.statutory).map((d) => d.code)).toEqual([
      'safety_committee',
    ])
    expect(isStatutoryCommittee('safety_committee')).toBe(true)
    expect(isStatutoryCommittee('site_hse')).toBe(false)
  })

  it('gives every type a cadence the platform recognises', () => {
    for (const definition of COMMITTEE_TYPE_DEFINITIONS) {
      expect(isMeetingFrequency(definition.defaultFrequency), definition.code).toBe(true)
    }
  })

  it('treats an unrecognised type as non-statutory rather than guessing', () => {
    // Applying the composition rules to a type nothing recognises would produce a list
    // of violations against a standard nobody chose. validateCommittee refuses the type
    // outright instead, which is the diagnosable failure.
    expect(isStatutoryCommittee('works_council')).toBe(false)
    expect(committeeTypeDefinition('works_council')).toBeNull()
    expect(compositionRuleFor('works_council')).not.toBe(STATUTORY_COMPOSITION)
    expect(fields(validateCommittee(committee({ type: 'works_council' as never })))).toContain(
      'type',
    )
  })

  it('falls back to the raw value when labelling an unknown type', () => {
    expect(committeeTypeLabel('safety_committee')).toBe('Safety Committee (statutory)')
    expect(committeeTypeLabel('works_council')).toBe('works_council')
  })

  it('accepts only the declared type codes', () => {
    for (const type of COMMITTEE_TYPES) expect(isCommitteeType(type)).toBe(true)
    expect(isCommitteeType('Safety Committee (statutory)')).toBe(false)
    expect(isCommitteeType(null)).toBe(false)
    expect(isCommitteeType(1)).toBe(false)
  })
})

describe('cadence intervals', () => {
  it('uses the LONGEST span of that many calendar months', () => {
    // Rounding the other way would flag a perfectly compliant monthly committee every
    // January, and a compliance list that cries wolf gets ignored.
    expect(FREQUENCY_INTERVAL_DAYS).toEqual({
      monthly: 31,
      quarterly: 92,
      half_yearly: 184,
      annual: 366,
    })
  })

  it('never flags a committee that meets on the same date each period', () => {
    // Jan 1 → Feb 1 is the longest possible month; Jan 1 → Apr 1 the longest quarter.
    const spans: Array<[keyof typeof FREQUENCY_INTERVAL_DAYS, string, string]> = [
      ['monthly', '2026-01-01', '2026-02-01'],
      ['quarterly', '2026-01-01', '2026-04-01'],
      ['half_yearly', '2026-07-01', '2027-01-01'],
      ['annual', '2024-01-01', '2025-01-01'],
    ]
    for (const [frequency, from, to] of spans) {
      const elapsed = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
      expect(elapsed, `${frequency} ${from}→${to}`).toBeLessThanOrEqual(
        FREQUENCY_INTERVAL_DAYS[frequency],
      )
    }
  })

  it('covers every declared frequency', () => {
    for (const frequency of MEETING_FREQUENCIES) {
      expect(FREQUENCY_INTERVAL_DAYS[frequency]).toBeGreaterThan(0)
    }
  })
})

// ── Roster membership over time ──────────────────────────────────────────────

describe('memberIsActive', () => {
  it('counts a member appointed before the date', () => {
    expect(memberIsActive({ appointedOn: shift(-1), steppedDownOn: null }, TODAY)).toBe(true)
  })

  it('counts a member appointed ON the date', () => {
    // Somebody appointed at the start of a meeting is on the committee for it.
    expect(memberIsActive({ appointedOn: TODAY, steppedDownOn: null }, TODAY)).toBe(true)
  })

  it('excludes a member appointed after the date', () => {
    expect(memberIsActive({ appointedOn: shift(1), steppedDownOn: null }, TODAY)).toBe(false)
  })

  it('excludes a member on the day they stepped down', () => {
    // steppedDownOn is the first day they do NOT count. Somebody who attends a meeting
    // and resigns in it is recorded as stepping down the following day, which is what
    // actually happened.
    expect(memberIsActive({ appointedOn: '2026-01-01', steppedDownOn: TODAY }, TODAY)).toBe(false)
    expect(memberIsActive({ appointedOn: '2026-01-01', steppedDownOn: shift(1) }, TODAY)).toBe(true)
    expect(memberIsActive({ appointedOn: '2026-01-01', steppedDownOn: shift(-1) }, TODAY)).toBe(
      false,
    )
  })

  it('treats a missing appointment date as always having served', () => {
    // The lenient reading, deliberately: the strict one excludes every member of a
    // committee whose dates were never backfilled, which silently makes every
    // historical meeting inquorate.
    expect(memberIsActive({ appointedOn: null, steppedDownOn: null }, TODAY)).toBe(true)
  })

  it('treats an unreadable date the same way as a missing one', () => {
    expect(memberIsActive({ appointedOn: '2026-02-30', steppedDownOn: null }, TODAY)).toBe(true)
    expect(memberIsActive({ appointedOn: 'last March', steppedDownOn: null }, TODAY)).toBe(true)
    expect(memberIsActive({ appointedOn: null, steppedDownOn: 'yesterday' }, TODAY)).toBe(true)
  })

  it('is false when the date being asked about is not a date', () => {
    // Nothing sensible can be said about a roster "as of" nonsense, and saying "yes"
    // would let a malformed meeting date produce a quorate verdict.
    expect(memberIsActive({ appointedOn: null, steppedDownOn: null }, '2026-02-30')).toBe(false)
    expect(memberIsActive({ appointedOn: null, steppedDownOn: null }, '')).toBe(false)
  })
})

describe('the roster as of a date', () => {
  const roster = [
    member({ id: 'a', side: 'management', appointedOn: '2026-01-01', steppedDownOn: null }),
    member({ id: 'b', side: 'worker', appointedOn: '2026-01-01', steppedDownOn: '2026-06-01' }),
    member({ id: 'c', side: 'worker', appointedOn: '2026-07-01', steppedDownOn: null }),
  ]

  it('reconstructs who was serving at a point in the past', () => {
    expect(activeMembers(roster, '2026-03-01').map((m) => m.id)).toEqual(['a', 'b'])
    expect(activeMembers(roster, '2026-06-15').map((m) => m.id)).toEqual(['a'])
    expect(activeMembers(roster, TODAY).map((m) => m.id)).toEqual(['a', 'c'])
  })

  it('counts seats per side on that date', () => {
    expect(seatsBySide(roster, '2026-03-01')).toEqual({ management: 1, worker: 1 })
    expect(seatsBySide(roster, '2026-06-15')).toEqual({ management: 1, worker: 0 })
  })

  it('finds role holders on that date', () => {
    const withChair = [
      ...roster,
      member({ id: 'ch', role: 'chair', appointedOn: '2026-05-01', steppedDownOn: null }),
    ]
    expect(membersInRole(withChair, 'chair', '2026-03-01')).toEqual([])
    expect(membersInRole(withChair, 'chair', TODAY).map((m) => m.id)).toEqual(['ch'])
  })

  it('returns nothing for a date it cannot read, rather than the whole roster', () => {
    expect(activeMembers(roster, 'not-a-date')).toEqual([])
    expect(seatsBySide(roster, 'not-a-date')).toEqual({ management: 0, worker: 0 })
  })
})

describe('newCommitteeMember', () => {
  it('mints a time-prefixed id and keeps the rest verbatim', () => {
    const created = newCommitteeMember(
      {
        userId: 'u9',
        name: 'Gita M',
        designation: 'Welder',
        side: 'worker',
        role: 'member',
        appointedOn: TODAY,
        steppedDownOn: null,
      },
      Date.UTC(2026, 7, 17, 9, 30),
      () => 0.5,
    )
    expect(created.id).toMatch(/^cm_/)
    expect(created.name).toBe('Gita M')
    expect(created.side).toBe('worker')
  })

  it('gives two members minted at different instants different ids', () => {
    const base = {
      userId: null,
      name: 'X',
      designation: '',
      side: 'worker' as const,
      role: 'member' as const,
      appointedOn: null,
      steppedDownOn: null,
    }
    expect(newCommitteeMember(base, 1, () => 0).id).not.toBe(
      newCommitteeMember(base, 2, () => 0).id,
    )
  })
})

// ── Roster shape ─────────────────────────────────────────────────────────────

describe('validateRoster', () => {
  it('accepts a well-formed roster', () => {
    expect(validateRoster(statutoryRoster())).toEqual([])
  })

  it('rejects a duplicate member id, and says why it matters', () => {
    const errors = validateRoster([member({ id: 'dup' }), member({ id: 'dup' })])
    expect(fields(errors)).toContain('members[1]')
    expect(messages(errors)).toMatch(/count one person twice towards quorum/)
  })

  it('requires an id and a name on every row', () => {
    expect(fields(validateRoster([member({ id: '   ' })]))).toContain('members[0]')
    expect(fields(validateRoster([member({ name: '' })]))).toContain('members[0].name')
  })

  it('requires a side, because quorum depends on it', () => {
    const errors = validateRoster([member({ side: 'neither' as never })])
    expect(fields(errors)).toContain('members[0].side')
    expect(messages(errors)).toMatch(/quorum depends on it/)
  })

  it('requires a known role', () => {
    expect(fields(validateRoster([member({ role: 'treasurer' as never })]))).toContain(
      'members[0].role',
    )
  })

  it('rejects dates that are not dates', () => {
    expect(fields(validateRoster([member({ appointedOn: '01/01/2026' })]))).toContain(
      'members[0].appointedOn',
    )
    expect(fields(validateRoster([member({ steppedDownOn: '2026-02-30' })]))).toContain(
      'members[0].steppedDownOn',
    )
  })

  it('rejects leaving before being appointed', () => {
    const errors = validateRoster([
      member({ appointedOn: '2026-06-01', steppedDownOn: '2026-01-01' }),
    ])
    expect(fields(errors)).toContain('members[0].steppedDownOn')
  })

  it('allows leaving on the day of appointment', () => {
    // A one-day appointment is odd but not impossible, and refusing it would be the
    // validator having an opinion about staffing rather than about data.
    expect(
      validateRoster([member({ appointedOn: '2026-06-01', steppedDownOn: '2026-06-01' })]),
    ).toEqual([])
  })
})

describe('rosterRemovals', () => {
  it('refuses a write that drops an existing member', () => {
    const existing = statutoryRoster()
    const incoming = existing.filter((m) => m.id !== 'm_w3')
    const errors = rosterRemovals(existing, incoming)
    expect(errors).toHaveLength(1)
    expect(messages(errors)).toMatch(/Record the date they stepped down/)
    expect(messages(errors)).toMatch(/Farida Q/)
  })

  it('accepts a write that steps a member down instead', () => {
    const existing = statutoryRoster()
    const incoming = existing.map((m) =>
      m.id === 'm_w3' ? { ...m, steppedDownOn: TODAY } : m,
    )
    expect(rosterRemovals(existing, incoming)).toEqual([])
  })

  it('accepts additions', () => {
    const existing = statutoryRoster()
    expect(rosterRemovals(existing, [...existing, member({ id: 'new' })])).toEqual([])
  })

  it('reports every dropped member, not just the first', () => {
    expect(rosterRemovals(statutoryRoster(), [])).toHaveLength(6)
  })
})

// ── Composition ──────────────────────────────────────────────────────────────

describe('compositionProblems for a statutory committee', () => {
  it('is clean for a lawfully constituted 3+3', () => {
    expect(compositionProblems(committee(), TODAY)).toEqual([])
  })

  it('refuses fewer than six serving members', () => {
    const short = statutoryRoster().slice(0, 5)
    const errors = compositionProblems(committee({ members: short }), TODAY)
    expect(messages(errors)).toMatch(/at least 6 serving members; it has 5/)
  })

  it('refuses more than twelve', () => {
    const big = [
      ...statutoryRoster(),
      ...Array.from({ length: 7 }, (_, i) =>
        member({ id: `x${i}`, side: i % 2 === 0 ? 'worker' : 'management' }),
      ),
    ]
    expect(messages(compositionProblems(committee({ members: big }), TODAY))).toMatch(
      /at most 12 members/,
    )
  })

  it('refuses a management majority, and says what that makes the meeting', () => {
    const skewed = statutoryRoster().map((m) =>
      m.id === 'm_w3' ? { ...m, side: 'management' as const } : m,
    )
    const errors = compositionProblems(committee({ members: skewed }), TODAY)
    expect(messages(errors)).toMatch(/outnumbered by management/)
    expect(messages(errors)).toMatch(/briefing, not a consultation/)
  })

  it('allows the workers’ side to be LARGER than management', () => {
    // The statute says equal representation; every rule expanding on it permits more
    // worker representatives. Refusing a committee that is more representative than the
    // law demands is not a failure worth blocking.
    const workerHeavy = statutoryRoster().map((m) =>
      m.id === 'm_mgmt' ? { ...m, side: 'worker' as const } : m,
    )
    expect(compositionProblems(committee({ members: workerHeavy }), TODAY)).toEqual([])
  })

  it('requires a chair and a secretary', () => {
    const noChair = statutoryRoster().map((m) =>
      m.id === 'm_chair' ? { ...m, role: 'member' as const } : m,
    )
    expect(messages(compositionProblems(committee({ members: noChair }), TODAY))).toMatch(
      /needs a chairperson/,
    )

    const noSecretary = statutoryRoster().map((m) =>
      m.id === 'm_sec' ? { ...m, role: 'member' as const } : m,
    )
    expect(messages(compositionProblems(committee({ members: noSecretary }), TODAY))).toMatch(
      /needs a secretary/,
    )
  })

  it('refuses two chairs', () => {
    const twoChairs = statutoryRoster().map((m) =>
      m.id === 'm_mgmt' ? { ...m, role: 'chair' as const } : m,
    )
    const errors = compositionProblems(committee({ members: twoChairs }), TODAY)
    expect(messages(errors)).toMatch(/2 people recorded as chairperson/)
    expect(messages(errors)).toMatch(/only one at a time/)
  })

  it('ignores members who had stepped down by that date', () => {
    const departed = statutoryRoster().map((m) =>
      m.id === 'm_w3' ? { ...m, steppedDownOn: '2026-05-01' } : m,
    )
    expect(compositionProblems(committee({ members: departed }), '2026-04-01')).toEqual([])
    expect(messages(compositionProblems(committee({ members: departed }), TODAY))).toMatch(
      /at least 6 serving members; it has 5/,
    )
  })
})

describe('compositionProblems for a voluntary committee', () => {
  const voluntary = (members: readonly CommitteeMember[]) =>
    committee({ type: 'site_hse', members: [...members] })

  it('needs only a chair and two members', () => {
    const small = [
      member({ id: 'ch', role: 'chair', side: 'management' }),
      member({ id: 'w', role: 'member', side: 'worker' }),
    ]
    expect(compositionProblems(voluntary(small), TODAY)).toEqual([])
  })

  it('does not impose the bilateral balance', () => {
    const allManagement = [
      member({ id: 'ch', role: 'chair', side: 'management' }),
      member({ id: 'm2', role: 'member', side: 'management' }),
    ]
    expect(compositionProblems(voluntary(allManagement), TODAY)).toEqual([])
  })

  it('still needs somebody in the chair', () => {
    const chairless = [member({ id: 'a' }), member({ id: 'b' })]
    expect(messages(compositionProblems(voluntary(chairless), TODAY))).toMatch(
      /needs a chairperson/,
    )
  })
})

// ── Quorum ───────────────────────────────────────────────────────────────────

describe('the quorum rule', () => {
  it('reassembles from the committee record’s four scalars', () => {
    expect(quorumRuleOf(committee())).toEqual({
      minAttendees: 4,
      minPerSide: { management: 1, worker: 1 },
      requireChair: true,
    })
  })

  it('defaults a statutory committee to the statutory floor', () => {
    expect(defaultQuorumFor('safety_committee')).toEqual(STATUTORY_QUORUM)
    expect(defaultQuorumFor('site_hse')).toEqual(VOLUNTARY_QUORUM)
    expect(defaultQuorumFor('works_council')).toEqual(VOLUNTARY_QUORUM)
  })

  it('states the bilateral rule in the statutory floor', () => {
    expect(STATUTORY_QUORUM.minPerSide.worker).toBeGreaterThanOrEqual(1)
    expect(STATUTORY_QUORUM.minPerSide.management).toBeGreaterThanOrEqual(1)
    expect(STATUTORY_QUORUM.requireChair).toBe(true)
  })
})

describe('assessQuorum', () => {
  const roster = statutoryRoster()
  const rule = quorumRuleOf(committee())

  it('is met when the head-count, both sides and the chair are satisfied', () => {
    const verdict = assessQuorum(
      rule,
      roster,
      attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], roster),
      TODAY,
    )
    expect(verdict.met).toBe(true)
    expect(verdict.shortfalls).toEqual([])
    expect(verdict.present).toBe(4)
    expect(verdict.required).toBe(4)
    expect(verdict.rosterSize).toBe(6)
    expect(verdict.presentBySide).toEqual({ management: 2, worker: 2 })
    expect(verdict.chairPresent).toBe(true)
  })

  it('is not met one member short — the boundary', () => {
    const verdict = assessQuorum(rule, roster, attended(['m_chair', 'm_w1', 'm_w2'], roster), TODAY)
    expect(verdict.met).toBe(false)
    expect(verdict.shortfalls.map((s) => s.code)).toEqual(['head_count'])
    expect(messages(verdict.shortfalls)).toMatch(/3 of the 6 serving members attended; 4 are needed/)
  })

  it('is met exactly at the required head-count', () => {
    for (let present = 0; present <= 6; present += 1) {
      const ids = roster.slice(0, present).map((m) => m.id)
      const verdict = assessQuorum(rule, roster, attended(ids, roster), TODAY)
      const headCountOk = present >= rule.minAttendees
      expect(
        verdict.shortfalls.some((s) => s.code === 'head_count'),
        `${present} present`,
      ).toBe(!headCountOk)
    }
  })

  it('refuses a room with no worker representative, however many managers attended', () => {
    // The rule that is not an assumption: a consultation with only one side present is
    // not a consultation.
    const verdict = assessQuorum(
      { minAttendees: 3, minPerSide: { management: 1, worker: 1 }, requireChair: false },
      roster,
      attended(['m_chair', 'm_sec', 'm_mgmt'], roster),
      TODAY,
    )
    expect(verdict.met).toBe(false)
    expect(verdict.shortfalls.map((s) => s.code)).toEqual(['side'])
    expect(messages(verdict.shortfalls)).toMatch(/does not discharge the duty to consult/)
  })

  it('refuses a room with no management representative', () => {
    const verdict = assessQuorum(
      { minAttendees: 3, minPerSide: { management: 1, worker: 1 }, requireChair: false },
      roster,
      attended(['m_w1', 'm_w2', 'm_w3'], roster),
      TODAY,
    )
    expect(verdict.shortfalls.map((s) => s.code)).toEqual(['side'])
  })

  it('reports both sides separately when both are missing', () => {
    const verdict = assessQuorum(
      { minAttendees: 0, minPerSide: { management: 2, worker: 2 }, requireChair: false },
      roster,
      attended(['m_chair', 'm_w1'], roster),
      TODAY,
    )
    expect(verdict.shortfalls.filter((s) => s.code === 'side')).toHaveLength(2)
  })

  it('skips a side whose minimum is zero', () => {
    const verdict = assessQuorum(
      { minAttendees: 2, minPerSide: { management: 0, worker: 0 }, requireChair: false },
      roster,
      attended(['m_chair', 'm_sec'], roster),
      TODAY,
    )
    expect(verdict.met).toBe(true)
  })

  it('refuses a meeting the chair did not attend, when the chair is required', () => {
    const verdict = assessQuorum(
      rule,
      roster,
      attended(['m_sec', 'm_mgmt', 'm_w1', 'm_w2'], roster),
      TODAY,
    )
    expect(verdict.chairPresent).toBe(false)
    expect(verdict.shortfalls.map((s) => s.code)).toEqual(['chair'])
    expect(messages(verdict.shortfalls)).toMatch(/Anita Rao/)
  })

  it('says so distinctly when there is no chair on the roster at all', () => {
    const chairless = roster.map((m) => (m.id === 'm_chair' ? { ...m, role: 'member' as const } : m))
    const verdict = assessQuorum(
      rule,
      chairless,
      attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], chairless),
      TODAY,
    )
    expect(verdict.shortfalls.map((s) => s.code)).toEqual(['chair'])
    expect(messages(verdict.shortfalls)).toMatch(/No chairperson was serving/)
  })

  it('counts a member listed twice only once', () => {
    // An attendance register assembled by two people can duplicate a row; counting rows
    // would let one person satisfy a quorum of two.
    const duplicated: AttendanceEntry[] = [
      { memberId: 'm_chair', name: 'Anita Rao', present: true, apology: '', role: '', dept: '' },
      { memberId: 'm_chair', name: 'Anita Rao', present: true, apology: '', role: '', dept: '' },
      { memberId: 'm_w1', name: 'Deepa Nair', present: true, apology: '', role: '', dept: '' },
      { memberId: 'm_w1', name: 'Deepa Nair', present: true, apology: '', role: '', dept: '' },
    ]
    const verdict = assessQuorum(rule, roster, duplicated, TODAY)
    expect(verdict.present).toBe(2)
    expect(verdict.met).toBe(false)
  })

  it('never counts a guest towards the quorum', () => {
    const withGuests: AttendanceEntry[] = [
      { memberId: 'm_chair', name: 'Anita Rao', present: true, apology: '', role: '', dept: '' },
      { memberId: 'm_w1', name: 'Deepa Nair', present: true, apology: '', role: '', dept: '' },
      { memberId: null, name: 'External safety adviser', present: true, apology: '', role: '', dept: '' },
      { memberId: null, name: 'Contractor supervisor', present: true, apology: '', role: '', dept: '' },
      { memberId: 'not_on_this_committee', name: 'Someone else', present: true, apology: '', role: '', dept: '' },
    ]
    const verdict = assessQuorum(rule, roster, withGuests, TODAY)
    expect(verdict.present).toBe(2)
    expect(verdict.guestsPresent).toBe(3)
    expect(verdict.met).toBe(false)
    expect(messages(verdict.shortfalls)).toMatch(/3 guests present do not count/)
  })

  it('ignores members who were not serving on the meeting date', () => {
    const future = roster.map((m) =>
      m.id === 'm_w2' ? { ...m, appointedOn: shift(5) } : m,
    )
    const verdict = assessQuorum(
      rule,
      future,
      attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], future),
      TODAY,
    )
    expect(verdict.rosterSize).toBe(5)
    expect(verdict.present).toBe(3)
    // The member who had not yet been appointed is counted as a guest, not silently
    // dropped: somebody was in the room, and the register should show that.
    expect(verdict.guestsPresent).toBe(1)
  })

  it('judges an old meeting against the roster as it stood then', () => {
    // The point of appointedOn/steppedDownOn. A committee that has since lost half its
    // members must not retroactively make last year's meetings inquorate.
    const shrunk = roster.map((m) =>
      ['m_w2', 'm_w3', 'm_mgmt'].includes(m.id) ? { ...m, steppedDownOn: '2026-07-01' } : m,
    )
    const thenVerdict = assessQuorum(
      rule,
      shrunk,
      attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], shrunk),
      '2026-03-01',
    )
    expect(thenVerdict.met).toBe(true)
    expect(thenVerdict.rosterSize).toBe(6)

    const nowVerdict = assessQuorum(
      rule,
      shrunk,
      attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], shrunk),
      TODAY,
    )
    expect(nowVerdict.rosterSize).toBe(3)
    expect(nowVerdict.met).toBe(false)
  })

  it('is never met with an empty roster, even under a zero quorum', () => {
    // Would not fall out of the arithmetic: minAttendees 0 and no per-side minimum
    // would otherwise declare a meeting of nobody valid.
    const verdict = assessQuorum(
      { minAttendees: 0, minPerSide: { management: 0, worker: 0 }, requireChair: false },
      [],
      [],
      TODAY,
    )
    expect(verdict.met).toBe(false)
    expect(verdict.shortfalls.map((s) => s.code)).toEqual(['no_roster'])
  })

  it('is never met when the meeting date is unreadable', () => {
    // With no readable date there is no roster to judge against, and a "yes" here would
    // let a typo produce a quorate verdict.
    const verdict = assessQuorum(rule, roster, attended(roster.map((m) => m.id), roster), '2026-02-30')
    expect(verdict.met).toBe(false)
    expect(verdict.rosterSize).toBe(0)
  })

  it('ignores rows marked absent', () => {
    const absent = roster.map((m) => ({
      memberId: m.id,
      name: m.name,
      present: false,
      apology: 'Leave',
      role: m.designation,
      dept: '',
    }))
    expect(assessQuorum(rule, roster, absent, TODAY).present).toBe(0)
  })

  it('treats a non-boolean `present` as absent rather than as attendance', () => {
    const dodgy = [
      { memberId: 'm_chair', name: 'Anita Rao', present: 'yes' as never, apology: '', role: '', dept: '' },
    ]
    expect(assessQuorum(rule, roster, dodgy, TODAY).present).toBe(0)
  })

  it('reports every shortfall at once rather than the first', () => {
    const verdict = assessQuorum(rule, roster, attended(['m_sec'], roster), TODAY)
    expect(verdict.shortfalls.map((s) => s.code).sort()).toEqual(['chair', 'head_count', 'side'])
  })

  it('met is true exactly when there are no shortfalls', () => {
    const cases: AttendanceEntry[][] = [
      attended([], roster),
      attended(['m_chair'], roster),
      attended(['m_chair', 'm_sec', 'm_w1'], roster),
      attended(['m_chair', 'm_sec', 'm_w1', 'm_w2'], roster),
      attended(roster.map((m) => m.id), roster),
    ]
    for (const attendance of cases) {
      const verdict = assessQuorum(rule, roster, attendance, TODAY)
      expect(verdict.met).toBe(verdict.shortfalls.length === 0)
    }
  })
})

describe('meetingQuorum', () => {
  it('uses the rule snapshot the meeting carries, not today’s rule', () => {
    // A committee that tightens its quorum must not retroactively invalidate meetings
    // that were lawful under the old rule.
    const tightened = committee({
      quorumMinAttendees: 6,
      quorumMinManagement: 3,
      quorumMinWorkers: 3,
    })
    const lenient: QuorumRule = {
      minAttendees: 4,
      minPerSide: { management: 1, worker: 1 },
      requireChair: true,
    }
    const held = quorateMeeting(30, { quorumRule: lenient })

    expect(meetingQuorum(tightened, held).met).toBe(true)
    expect(meetingQuorum(tightened, { ...held, quorumRule: null }).met).toBe(false)
  })

  it('falls back to the committee’s current rule when there is no snapshot', () => {
    expect(meetingQuorum(committee(), quorateMeeting(30)).met).toBe(true)
  })
})

// ── Cadence and overdue detection ────────────────────────────────────────────

describe('meetingHasHappened', () => {
  it('excludes a scheduled meeting and includes every later stage', () => {
    // A diary entry must not satisfy the cadence, or a committee stays green for ever
    // by scheduling meetings it never holds.
    expect(meetingHasHappened({ status: 'scheduled' })).toBe(false)
    for (const status of ['held', 'minutes_circulated', 'closed']) {
      expect(meetingHasHappened({ status }), status).toBe(true)
    }
  })
})

describe('lastQuorateMeetingDate', () => {
  const parent = committee()

  it('is null when nothing has been held', () => {
    expect(lastQuorateMeetingDate(parent, [], TODAY)).toBeNull()
  })

  it('takes the most recent quorate meeting', () => {
    const meetings = [quorateMeeting(100), quorateMeeting(10), quorateMeeting(50)]
    expect(lastQuorateMeetingDate(parent, meetings, TODAY)).toBe(shift(-10))
  })

  it('does NOT count an inquorate meeting — the join this module exists for', () => {
    const roster = statutoryRoster()
    const inquorate = meeting({
      id: 'mt_bad',
      heldOn: shift(-5),
      attendance: attended(['m_chair', 'm_sec'], roster),
    })
    expect(lastQuorateMeetingDate(parent, [quorateMeeting(100), inquorate], TODAY)).toBe(shift(-100))
  })

  it('does not count a meeting with no worker representative present', () => {
    const roster = statutoryRoster()
    const oneSided = meeting({
      id: 'mt_onesided',
      heldOn: shift(-5),
      attendance: attended(['m_chair', 'm_sec', 'm_mgmt'], roster),
    })
    expect(lastQuorateMeetingDate(parent, [oneSided], TODAY)).toBeNull()
  })

  it('ignores a meeting still only scheduled', () => {
    expect(
      lastQuorateMeetingDate(parent, [quorateMeeting(5, { status: 'scheduled' })], TODAY),
    ).toBeNull()
  })

  it('ignores a meeting dated in the future even if marked held', () => {
    // A typo must not buy a committee a whole extra interval of grace.
    const future = quorateMeeting(-30, { id: 'mt_future' })
    expect(lastQuorateMeetingDate(parent, [future, quorateMeeting(40)], TODAY)).toBe(shift(-40))
  })

  it('counts a meeting held today', () => {
    expect(lastQuorateMeetingDate(parent, [quorateMeeting(0)], TODAY)).toBe(TODAY)
  })

  it('ignores a soft-deleted meeting', () => {
    const withdrawn = quorateMeeting(5, { deletedAt: '2026-08-16T00:00:00.000Z' })
    expect(lastQuorateMeetingDate(parent, [withdrawn, quorateMeeting(60)], TODAY)).toBe(shift(-60))
  })

  it('ignores a meeting whose date cannot be read', () => {
    const broken = quorateMeeting(5, { id: 'mt_broken', heldOn: '2026-02-30' })
    expect(lastQuorateMeetingDate(parent, [broken], TODAY)).toBeNull()
  })

  it('is null when today itself is unreadable', () => {
    expect(lastQuorateMeetingDate(parent, [quorateMeeting(1)], 'not-a-date')).toBeNull()
  })
})

describe('cadenceState boundaries', () => {
  const quarterly = committee({ frequency: 'quarterly' })
  const interval = FREQUENCY_INTERVAL_DAYS.quarterly

  it('the warning window is 14 days, not the 30 equipment uses', () => {
    // A monthly committee's whole interval is 31 days; a 30-day window would leave it
    // permanently amber and the warning would carry no information.
    expect(MEETING_DUE_SOON_DAYS).toBe(14)
    expect(MEETING_DUE_SOON_DAYS).toBeLessThan(FREQUENCY_INTERVAL_DAYS.monthly)
  })

  it('is ok well inside the interval', () => {
    const state = cadenceState(quarterly, shift(-10), TODAY)
    expect(state.level).toBe('ok')
    expect(state.daysSince).toBe(10)
    expect(state.daysRemaining).toBe(interval - 10)
    expect(state.reference).toBe('last_quorate_meeting')
    expect(state.referenceDate).toBe(shift(-10))
  })

  it('is due_soon exactly 14 days out — the window is inclusive', () => {
    const state = cadenceState(quarterly, shift(-(interval - 14)), TODAY)
    expect(state.daysRemaining).toBe(14)
    expect(state.level).toBe('due_soon')
  })

  it('is ok one day before the window opens', () => {
    const state = cadenceState(quarterly, shift(-(interval - 15)), TODAY)
    expect(state.daysRemaining).toBe(15)
    expect(state.level).toBe('ok')
  })

  it('is due_soon on the last permissible day, not overdue', () => {
    // There is still a day in which to hold the meeting; calling it overdue at 00:01
    // sends a chair chasing diaries a day early.
    const state = cadenceState(quarterly, shift(-interval), TODAY)
    expect(state.daysRemaining).toBe(0)
    expect(state.level).toBe('due_soon')
  })

  it('is overdue the day after', () => {
    const state = cadenceState(quarterly, shift(-(interval + 1)), TODAY)
    expect(state.daysRemaining).toBe(-1)
    expect(state.level).toBe('overdue')
  })

  it('stays overdue however late it gets', () => {
    expect(cadenceState(quarterly, shift(-(interval + 400)), TODAY).level).toBe('overdue')
  })

  it('puts every day in exactly one bucket around both boundaries', () => {
    for (let ago = interval - 20; ago <= interval + 5; ago += 1) {
      const remaining = interval - ago
      const expected = remaining < 0 ? 'overdue' : remaining <= MEETING_DUE_SOON_DAYS ? 'due_soon' : 'ok'
      expect(cadenceState(quarterly, shift(-ago), TODAY).level, `${ago} days ago`).toBe(expected)
    }
  })

  it('respects a caller-supplied window', () => {
    expect(cadenceState(quarterly, shift(-(interval - 40)), TODAY, 60).level).toBe('due_soon')
    expect(cadenceState(quarterly, shift(-(interval - 40)), TODAY, 10).level).toBe('ok')
  })

  it('applies the right interval per frequency', () => {
    for (const frequency of MEETING_FREQUENCIES) {
      const days = FREQUENCY_INTERVAL_DAYS[frequency]
      const subject = committee({ frequency })
      expect(cadenceState(subject, shift(-days), TODAY).level, frequency).toBe('due_soon')
      expect(cadenceState(subject, shift(-(days + 1)), TODAY).level, frequency).toBe('overdue')
      expect(cadenceState(subject, shift(-(days - 20)), TODAY).level, frequency).toBe('ok')
    }
  })
})

describe('cadenceState when nothing has been held yet', () => {
  it('measures from the constitution date', () => {
    const fresh = committee({ frequency: 'monthly', constitutedOn: shift(-20) })
    const state = cadenceState(fresh, null, TODAY)
    expect(state.reference).toBe('constituted')
    expect(state.referenceDate).toBe(shift(-20))
    expect(state.level).toBe('due_soon')
  })

  it('is overdue when a committee has never met inside its first interval', () => {
    const neglected = committee({ frequency: 'monthly', constitutedOn: shift(-90) })
    expect(cadenceState(neglected, null, TODAY).level).toBe('overdue')
  })

  it('is ok for a committee constituted yesterday', () => {
    const brandNew = committee({ frequency: 'monthly', constitutedOn: shift(-1) })
    expect(cadenceState(brandNew, null, TODAY).level).toBe('ok')
  })

  it('is unknown when there is no constitution date either', () => {
    // Not 'ok'. A committee whose cadence cannot be measured is not compliant, and
    // MEETING_DUE_LEVEL_RANK sorts it above a committee with a date in the future.
    const state = cadenceState(committee({ constitutedOn: null }), null, TODAY)
    expect(state.level).toBe('unknown')
    expect(state.daysSince).toBeNull()
    expect(state.reference).toBeNull()
  })

  it('is unknown when the constitution date is not a date', () => {
    expect(cadenceState(committee({ constitutedOn: '2026-02-30' }), null, TODAY).level).toBe(
      'unknown',
    )
  })
})

describe('cadenceState edge cases', () => {
  it('is not_required for a committee still being formed', () => {
    const state = cadenceState(committee({ status: 'draft' }), null, TODAY)
    expect(state.level).toBe('not_required')
  })

  it('is not_required for a dissolved committee, however long since it met', () => {
    // Including it would fill the overdue list with rows nobody can ever clear.
    const state = cadenceState(committee({ status: 'dissolved' }), shift(-2000), TODAY)
    expect(state.level).toBe('not_required')
  })

  it('is unknown for a frequency this version does not recognise', () => {
    const state = cadenceState(
      committee({ frequency: 'fortnightly' as never }),
      shift(-1),
      TODAY,
    )
    expect(state.level).toBe('unknown')
    expect(state.intervalDays).toBeNull()
  })

  it('is unknown when today cannot be read, rather than reporting compliance', () => {
    const state = cadenceState(committee(), shift(-1), '2026-02-30')
    expect(state.level).toBe('unknown')
  })

  it('handles a reference date in the future without going overdue', () => {
    const state = cadenceState(committee(), shift(30), TODAY)
    expect(state.daysSince).toBe(-30)
    expect(state.level).toBe('ok')
  })

  it('only owes meetings while active', () => {
    expect(COMMITTEE_STATUSES.filter(owesMeetings)).toEqual(['active'])
  })
})

describe('committeeCadence', () => {
  it('is overdue when the only recent meeting was inquorate', () => {
    // The whole point: six gatherings without a worker representative are not six
    // meetings, and the register must say so.
    const roster = statutoryRoster()
    const parent = committee({ frequency: 'monthly', constitutedOn: shift(-400) })
    const gatherings = [10, 40, 70, 100].map((ago) =>
      meeting({
        id: `mt_bad_${ago}`,
        heldOn: shift(-ago),
        attendance: attended(['m_chair', 'm_sec', 'm_mgmt'], roster),
      }),
    )
    expect(committeeCadence(parent, gatherings, TODAY).level).toBe('overdue')
  })

  it('is on schedule when the recent meetings were quorate', () => {
    const parent = committee({ frequency: 'monthly' })
    expect(committeeCadence(parent, [quorateMeeting(3), quorateMeeting(35)], TODAY).level).toBe('ok')
  })
})

describe('due level ordering and labels', () => {
  it('ranks worst first, with unknown between due_soon and ok', () => {
    expect(MEETING_DUE_LEVEL_RANK.overdue).toBeLessThan(MEETING_DUE_LEVEL_RANK.due_soon)
    expect(MEETING_DUE_LEVEL_RANK.due_soon).toBeLessThan(MEETING_DUE_LEVEL_RANK.unknown)
    expect(MEETING_DUE_LEVEL_RANK.unknown).toBeLessThan(MEETING_DUE_LEVEL_RANK.ok)
    expect(MEETING_DUE_LEVEL_RANK.ok).toBeLessThan(MEETING_DUE_LEVEL_RANK.not_required)
  })

  it('gives every level a word, so colour is never the only signal', () => {
    for (const level of MEETING_DUE_LEVELS) {
      expect(MEETING_DUE_LEVEL_LABELS[level], level).toBeTruthy()
    }
  })
})

// ── The register view model ──────────────────────────────────────────────────

describe('summariseCommittee', () => {
  it('derives the row a register needs', () => {
    const roster = statutoryRoster()
    const inquorate = meeting({
      id: 'mt_inq',
      heldOn: shift(-5),
      attendance: attended(['m_chair'], roster),
    })
    const summary = summariseCommittee(committee(), [quorateMeeting(40), inquorate], TODAY)

    expect(summary.statutory).toBe(true)
    expect(summary.typeLabel).toBe('Safety Committee (statutory)')
    expect(summary.rosterSize).toBe(6)
    expect(summary.seats).toEqual({ management: 3, worker: 3 })
    expect(summary.composition).toEqual([])
    expect(summary.meetingsHeld).toBe(2)
    expect(summary.quorateMeetings).toBe(1)
    expect(summary.lastMeetingOn).toBe(shift(-5))
    expect(summary.lastQuorateMeetingOn).toBe(shift(-40))
  })

  it('distinguishes the last meeting from the last VALID meeting', () => {
    // Two different numbers, and conflating them is how an inquorate gathering ends up
    // presented as compliance.
    const summary = summariseCommittee(committee(), [], TODAY)
    expect(summary.lastMeetingOn).toBeNull()
    expect(summary.lastQuorateMeetingOn).toBeNull()
  })

  it('excludes scheduled and withdrawn meetings from the counts', () => {
    const meetings = [
      quorateMeeting(5, { status: 'scheduled' }),
      quorateMeeting(6, { deletedAt: '2026-08-01T00:00:00.000Z' }),
      quorateMeeting(7),
    ]
    const summary = summariseCommittee(committee(), meetings, TODAY)
    expect(summary.meetingsHeld).toBe(1)
    expect(summary.quorateMeetings).toBe(1)
  })

  it('surfaces composition breaches rather than hiding them', () => {
    const summary = summariseCommittee(
      committee({ members: statutoryRoster().slice(0, 4) }),
      [],
      TODAY,
    )
    expect(summary.composition.length).toBeGreaterThan(0)
  })
})

describe('sorting the register', () => {
  const row = (over: Partial<ReturnType<typeof summariseCommittee>>) => ({
    ...summariseCommittee(committee(), [], TODAY),
    ...over,
  })

  it('puts the worst cadence first', () => {
    const rows = [
      row({ name: 'C', cadence: cadenceState(committee(), shift(-1), TODAY) }),
      row({ name: 'A', cadence: cadenceState(committee(), shift(-400), TODAY) }),
      row({ name: 'B', cadence: cadenceState(committee(), shift(-90), TODAY) }),
    ]
    expect(sortCommitteesByUrgency(rows).map((r) => r.name)).toEqual(['A', 'B', 'C'])
  })

  it('puts a statutory committee ahead of a voluntary one at the same level', () => {
    // Two committees a week overdue are not equally urgent when only one of them is a
    // legal obligation.
    const cadence = cadenceState(committee(), shift(-400), TODAY)
    const rows = [
      row({ name: 'Voluntary', statutory: false, cadence }),
      row({ name: 'Statutory', statutory: true, cadence }),
    ]
    expect(sortCommitteesByUrgency(rows).map((r) => r.name)).toEqual(['Statutory', 'Voluntary'])
  })

  it('breaks the remaining ties by name so the order is stable between renders', () => {
    const cadence = cadenceState(committee(), shift(-1), TODAY)
    const rows = [row({ name: 'Zeta', cadence }), row({ name: 'Alpha', cadence })]
    expect(sortCommitteesByUrgency(rows).map((r) => r.name)).toEqual(['Alpha', 'Zeta'])
    expect(compareCommitteeUrgency(rows[0]!, rows[0]!)).toBe(0)
  })

  it('does not mutate the list it was given', () => {
    const cadence = cadenceState(committee(), shift(-1), TODAY)
    const rows = [row({ name: 'B', cadence }), row({ name: 'A', cadence })]
    sortCommitteesByUrgency(rows)
    expect(rows.map((r) => r.name)).toEqual(['B', 'A'])
  })
})

describe('summariseCommitteeRegister', () => {
  it('counts committees per level, breaches and statutory obligations', () => {
    const base = summariseCommittee(committee(), [], TODAY)
    const rows = [
      { ...base, cadence: cadenceState(committee(), shift(-400), TODAY), statutory: true },
      { ...base, cadence: cadenceState(committee(), shift(-1), TODAY), statutory: false },
      {
        ...base,
        cadence: cadenceState(committee({ status: 'dissolved' }), null, TODAY),
        statutory: false,
        composition: [{ field: 'members', message: 'x' }],
      },
    ]
    const stats = summariseCommitteeRegister(rows)
    expect(stats.total).toBe(3)
    expect(stats.byLevel.overdue).toBe(1)
    expect(stats.byLevel.ok).toBe(1)
    expect(stats.byLevel.not_required).toBe(1)
    expect(stats.compositionBreaches).toBe(1)
    expect(stats.statutory).toBe(1)
  })

  it('names every level even when nothing is at it', () => {
    const stats = summariseCommitteeRegister([])
    for (const level of MEETING_DUE_LEVELS) expect(stats.byLevel[level]).toBe(0)
  })
})

// ── Cross-field validation ───────────────────────────────────────────────────

describe('validateCommittee', () => {
  it('accepts a complete committee', () => {
    expect(validateCommittee(committee())).toEqual([])
  })

  it('requires identity, placement, type and cadence', () => {
    expect(fields(validateCommittee({}))).toEqual(
      expect.arrayContaining(['name', 'type', 'frequency', 'siteId', 'region', 'entity']),
    )
  })

  it('explains why region matters when it is missing', () => {
    const errors = validateCommittee(committee({ region: '' })).filter((e) => e.field === 'region')
    expect(messages(errors)).toMatch(/site register/)
  })

  it('rejects an unknown frequency and an unknown status', () => {
    expect(fields(validateCommittee(committee({ frequency: 'weekly' as never })))).toContain(
      'frequency',
    )
    expect(fields(validateCommittee(committee({ status: 'paused' })))).toContain('status')
  })

  it('rejects a constitution date that is not a date', () => {
    expect(fields(validateCommittee(committee({ constitutedOn: '17/08/2026' })))).toContain(
      'constitutedOn',
    )
    expect(fields(validateCommittee(committee({ constitutedOn: '2026-02-30' })))).toContain(
      'constitutedOn',
    )
  })

  it('caps the name length', () => {
    expect(fields(validateCommittee(committee({ name: 'x'.repeat(201) })))).toContain('name')
  })

  it('carries roster shape errors through', () => {
    const errors = validateCommittee(committee({ members: [member({ name: '' })] }))
    expect(fields(errors)).toContain('members[0].name')
  })
})

describe('validateQuorumFields', () => {
  it('accepts the statutory defaults', () => {
    expect(
      validateQuorumFields({
        type: 'safety_committee',
        quorumMinAttendees: 4,
        quorumMinManagement: 1,
        quorumMinWorkers: 1,
        quorumRequiresChair: true,
      }),
    ).toEqual([])
  })

  it('refuses a quorum of zero', () => {
    const errors = validateQuorumFields({
      type: 'site_hse',
      quorumMinAttendees: 0,
      quorumMinManagement: 0,
      quorumMinWorkers: 0,
      quorumRequiresChair: false,
    })
    expect(fields(errors)).toContain('quorumMinAttendees')
    expect(messages(errors)).toMatch(/meeting nobody attended would count/)
  })

  it('refuses fractional or negative counts', () => {
    expect(
      fields(validateQuorumFields({ type: 'site_hse', quorumMinAttendees: 2.5 })),
    ).toContain('quorumMinAttendees')
    expect(
      fields(validateQuorumFields({ type: 'site_hse', quorumMinWorkers: -1 })),
    ).toContain('quorumMinWorkers')
  })

  it('refuses per-side minimums that exceed the stated total', () => {
    // Not a contradiction, but a misleading record: the number on the form would not be
    // the number that governs.
    const errors = validateQuorumFields({
      type: 'site_hse',
      quorumMinAttendees: 4,
      quorumMinManagement: 3,
      quorumMinWorkers: 3,
      quorumRequiresChair: false,
    })
    expect(fields(errors)).toContain('quorumMinAttendees')
    expect(messages(errors)).toMatch(/add up to 6, which is more than the 4/)
  })

  it('lets a voluntary committee set a bilateral rule of zero', () => {
    expect(
      validateQuorumFields({
        type: 'site_hse',
        quorumMinAttendees: 2,
        quorumMinManagement: 0,
        quorumMinWorkers: 0,
        quorumRequiresChair: false,
      }),
    ).toEqual([])
  })

  it('refuses a statutory committee below the statutory floor', () => {
    const errors = validateQuorumFields({
      type: 'safety_committee',
      quorumMinAttendees: 2,
      quorumMinManagement: 0,
      quorumMinWorkers: 0,
      quorumRequiresChair: false,
    })
    expect(fields(errors).sort()).toEqual([
      'quorumMinAttendees',
      'quorumMinManagement',
      'quorumMinWorkers',
      'quorumRequiresChair',
    ])
  })

  it('refuses zero worker representatives on a statutory committee, in so many words', () => {
    // Enforced at the write path rather than merely defaulted: a default is a
    // suggestion, and an org that lowered this would get green rows for meetings that
    // discharge nothing.
    const errors = validateQuorumFields({
      type: 'safety_committee',
      quorumMinAttendees: 4,
      quorumMinManagement: 1,
      quorumMinWorkers: 0,
      quorumRequiresChair: true,
    })
    expect(fields(errors)).toEqual(['quorumMinWorkers'])
    expect(messages(errors)).toMatch(/does not discharge the duty to consult/)
  })

  it('allows a statutory committee to set a HIGHER quorum than the floor', () => {
    expect(
      validateQuorumFields({
        type: 'safety_committee',
        quorumMinAttendees: 8,
        quorumMinManagement: 3,
        quorumMinWorkers: 4,
        quorumRequiresChair: true,
      }),
    ).toEqual([])
  })

  it('applies no statutory floor to a type it does not recognise', () => {
    expect(
      validateQuorumFields({
        type: 'works_council' as never,
        quorumMinAttendees: 1,
        quorumMinManagement: 0,
        quorumMinWorkers: 0,
        quorumRequiresChair: false,
      }),
    ).toEqual([])
  })
})

describe('validateMeeting', () => {
  const parent = committee()

  it('accepts a complete meeting', () => {
    expect(validateMeeting(meeting(), TODAY, parent)).toEqual([])
  })

  it('requires a kind and a date', () => {
    expect(fields(validateMeeting({}, TODAY))).toEqual(
      expect.arrayContaining(['kind', 'heldOn']),
    )
  })

  it('rejects an unknown kind and an unknown status', () => {
    expect(fields(validateMeeting(meeting({ kind: 'emergency' as never }), TODAY))).toContain('kind')
    expect(fields(validateMeeting(meeting({ status: 'draft' }), TODAY))).toContain('status')
  })

  it('rejects a date that is not a date', () => {
    expect(fields(validateMeeting(meeting({ heldOn: '17/08/2026' }), TODAY))).toContain('heldOn')
    expect(fields(validateMeeting(meeting({ heldOn: '2026-02-30' }), TODAY))).toContain('heldOn')
  })

  it('refuses a future meeting recorded as held', () => {
    const errors = validateMeeting(meeting({ heldOn: shift(1), status: 'held' }), TODAY, parent)
    expect(fields(errors)).toContain('heldOn')
    expect(messages(errors)).toMatch(/Leave it scheduled until the day/)
  })

  it('allows a future meeting that is still only scheduled', () => {
    expect(
      validateMeeting(meeting({ heldOn: shift(30), status: 'scheduled' }), TODAY, parent),
    ).toEqual([])
  })

  it('allows a meeting held today', () => {
    expect(validateMeeting(meeting({ heldOn: TODAY, status: 'held' }), TODAY, parent)).toEqual([])
  })

  it('refuses a meeting that predates the committee', () => {
    const errors = validateMeeting(
      meeting({ heldOn: '2025-06-01' }),
      TODAY,
      committee({ constitutedOn: '2026-01-01' }),
    )
    expect(fields(errors)).toContain('heldOn')
    expect(messages(errors)).toMatch(/before Bengaluru Plant Safety Committee was constituted/)
  })

  it('allows a meeting on the day the committee was constituted', () => {
    expect(
      validateMeeting(
        meeting({ heldOn: '2026-01-01' }),
        TODAY,
        committee({ constitutedOn: '2026-01-01' }),
      ),
    ).toEqual([])
  })

  it('does not compare against a constitution date it cannot read', () => {
    expect(
      validateMeeting(meeting(), TODAY, committee({ constitutedOn: 'January' })),
    ).toEqual([])
  })

  it('rejects a next-meeting date that is not a date', () => {
    expect(
      fields(validateMeeting(meeting({ nextMeetingPlannedOn: 'soon' }), TODAY, parent)),
    ).toContain('nextMeetingPlannedOn')
  })

  it('says nothing about the sealed fields', () => {
    // By the time a meeting reaches a server, minutes and decisions are envelope
    // strings. Validating their contents here would be theatre.
    const sealed = meeting({ minutes: 'enc:v1:whatever', decisions: '' })
    expect(validateMeeting(sealed, TODAY, parent)).toEqual([])
  })

  it('carries attendance shape errors through', () => {
    const errors = validateMeeting(
      meeting({
        attendance: [{ memberId: 'm_chair', name: '', present: true, apology: '', role: '', dept: '' }],
      }),
      TODAY,
      parent,
    )
    expect(fields(errors)).toContain('attendance[0].name')
  })
})

describe('validateAttendance', () => {
  it('accepts a well-formed register', () => {
    expect(validateAttendance(attended(['m_chair'], statutoryRoster()))).toEqual([])
  })

  it('accepts a guest row with a null member id', () => {
    expect(
      validateAttendance([
        { memberId: null, name: 'External adviser', present: true, apology: '', role: '', dept: '' },
      ]),
    ).toEqual([])
  })

  it('reports a member listed twice', () => {
    const errors = validateAttendance([
      { memberId: 'a', name: 'Anita', present: true, apology: '', role: '', dept: '' },
      { memberId: 'a', name: 'Anita', present: false, apology: 'Leave', role: '', dept: '' },
    ])
    expect(fields(errors)).toContain('attendance[1]')
    expect(messages(errors)).toMatch(/listed twice/)
  })

  it('requires a name and a boolean present flag', () => {
    expect(
      fields(validateAttendance([{ memberId: null, name: '  ', present: true, apology: '', role: '', dept: '' }])),
    ).toContain('attendance[0].name')
    expect(
      fields(
        validateAttendance([
          { memberId: null, name: 'X', present: 'yes' as never, apology: '', role: '', dept: '' },
        ]),
      ),
    ).toContain('attendance[0].present')
  })

  it('rejects a member id that is neither a string nor null', () => {
    expect(
      fields(validateAttendance([{ memberId: 7 as never, name: 'X', present: true, apology: '', role: '', dept: '' }])),
    ).toContain('attendance[0].memberId')
  })
})

describe('blankAttendance', () => {
  it('lists every serving member, all marked absent', () => {
    // Defaulting to present would have the form fill in the compliance answer on the
    // user's behalf, in the flattering direction.
    const rows = blankAttendance(statutoryRoster(), TODAY)
    expect(rows).toHaveLength(6)
    expect(rows.every((r) => r.present === false)).toBe(true)
    expect(rows.map((r) => r.memberId)).toContain('m_chair')
  })

  it('leaves out members who were not serving on that date', () => {
    const roster = statutoryRoster().map((m) =>
      m.id === 'm_w3' ? { ...m, steppedDownOn: '2026-05-01' } : m,
    )
    expect(blankAttendance(roster, TODAY).map((r) => r.memberId)).not.toContain('m_w3')
    expect(blankAttendance(roster, '2026-04-01')).toHaveLength(6)
  })

  it('produces a register that is never quorate on its own', () => {
    const rows = blankAttendance(statutoryRoster(), TODAY)
    expect(assessQuorum(quorumRuleOf(committee()), statutoryRoster(), rows, TODAY).met).toBe(false)
  })
})

// ── The meeting category, and the statutory calendar built on it ──────────────
//
// These values are the reference implementation's, stored verbatim — display strings,
// not codes. That makes them uniquely fragile: they are re-asserted as string literals
// in rules/52-committees.rules, and a rule that tests a value no record carries DENIES
// rather than errors. So the first test here is a byte-for-byte pin, and it is meant to
// fail loudly the moment anybody "tidies" one of them.

describe('meeting categories', () => {
  it('stores the reference’s six categories verbatim, in its order', () => {
    expect([...MEETING_TYPES]).toEqual([
      'HSE Committee Meeting',
      'Risk Assessment Review',
      'Policy Review',
      'Emergency Planning',
      'Management of Change',
      'Management Review',
    ])
  })

  it('stores the label, not a normalised code', () => {
    // Its own assertion because it is a decision, not an accident: every other select
    // in this module stores snake_case. If a future change normalises these, the rules
    // fragment and every stored record have to move with them.
    for (const type of MEETING_TYPES) {
      expect(type, type).toMatch(/[A-Z]/)
      expect(type, type).toContain(' ')
    }
  })

  it('opens a new meeting on the category the reference defaults to', () => {
    expect(DEFAULT_MEETING_TYPE).toBe('HSE Committee Meeting')
    expect(isMeetingType(DEFAULT_MEETING_TYPE)).toBe(true)
  })

  it('recognises only these six, exactly as spelled', () => {
    expect(isMeetingType('Policy Review')).toBe(true)
    expect(isMeetingType('policy_review')).toBe(false)
    expect(isMeetingType('Policy review')).toBe(false)
    expect(isMeetingType(undefined)).toBe(false)
  })

  it('refuses a meeting with no category, or an unrecognised one', () => {
    expect(fields(validateMeeting(meeting({ type: undefined as never }), TODAY))).toContain('type')
    expect(fields(validateMeeting(meeting({ type: 'Policy review' as never }), TODAY))).toContain(
      'type',
    )
    expect(validateMeeting(meeting({ type: 'Management of Change' }), TODAY)).toEqual([])
  })
})

describe('the statutory calendar', () => {
  const YEAR = 2026
  const AUGUST = 7

  const logged = (
    type: MeetingType,
    heldOn: string,
    over: Partial<Pick<Meeting, 'deletedAt'>> = {},
  ): Pick<Meeting, 'type' | 'heldOn' | 'deletedAt'> => ({
    type,
    heldOn,
    deletedAt: null,
    ...over,
  })

  it('requires every category except Management of Change', () => {
    const required = MEETING_CADENCE_REQUIREMENTS.map((r) => r.type)
    for (const type of MEETING_TYPES) {
      expect(required.includes(type), type).toBe(type !== 'Management of Change')
    }
    // Convened by an event, not by the calendar. Flagging it would put a row on the
    // list that nothing can ever clear.
    expect(meetingCadenceRequirement('Management of Change')).toBeNull()
  })

  it('keeps the reference’s wording, including its one inconsistency', () => {
    expect(meetingCadenceRequirement('HSE Committee Meeting')?.label).toBe('Monthly Requirement')
    // 'Annual' and 'Yearly' mean the same thing here and both are checked over the
    // calendar year. The difference is the reference's own and is reproduced verbatim.
    expect(meetingCadenceRequirement('Risk Assessment Review')?.label).toBe('Annual Requirement')
    expect(meetingCadenceRequirement('Risk Assessment Review')?.period).toBe('year')
    expect(meetingCadenceRequirement('Policy Review')?.label).toBe('Yearly Requirement')
  })

  it('reports every requirement pending when nothing has been logged', () => {
    expect(pendingMeetingTypes([], AUGUST, YEAR)).toEqual(
      MEETING_CADENCE_REQUIREMENTS.map((r) => r.type),
    )
  })

  it('clears the monthly requirement with a meeting in that month only', () => {
    const august = [logged('HSE Committee Meeting', '2026-08-03')]
    expect(pendingMeetingTypes(august, AUGUST, YEAR)).not.toContain('HSE Committee Meeting')
    // Same year, wrong month: the monthly duty is per calendar month.
    expect(pendingMeetingTypes(august, AUGUST - 1, YEAR)).toContain('HSE Committee Meeting')
  })

  it('clears an annual requirement from anywhere in the same calendar year', () => {
    const january = [logged('Policy Review', '2026-01-19')]
    expect(pendingMeetingTypes(january, AUGUST, YEAR)).not.toContain('Policy Review')
    expect(pendingMeetingTypes(january, AUGUST, YEAR + 1)).toContain('Policy Review')
  })

  it('does not let one category discharge another', () => {
    const rows = [logged('HSE Committee Meeting', '2026-08-03')]
    expect(pendingMeetingTypes(rows, AUGUST, YEAR)).toContain('Policy Review')
  })

  it('does not let a withdrawn meeting discharge a requirement', () => {
    // The reference hard-deletes, so a deleted meeting is simply absent from the list
    // it iterates. Ours soft-deletes, and letting a withdrawn record count would make
    // withdrawal a way to fabricate compliance.
    const withdrawn = [
      logged('Policy Review', '2026-03-02', { deletedAt: '2026-04-01T00:00:00.000Z' }),
    ]
    expect(pendingMeetingTypes(withdrawn, AUGUST, YEAR)).toContain('Policy Review')
  })

  it('ignores a meeting whose date cannot be read rather than crediting it', () => {
    for (const bad of ['', 'last Tuesday', '2026', '2026-13-01']) {
      expect(pendingMeetingTypes([logged('Policy Review', bad)], AUGUST, YEAR), bad).toContain(
        'Policy Review',
      )
    }
  })

  it('counts a meeting that has not happened yet — replicating the reference', () => {
    // Deliberate, and I think a mistake in the reference: a diary entry nobody has
    // attended discharges a statutory review here, which is exactly the failure
    // `meetingHasHappened` exists to prevent on the other cadence. Replicated rather
    // than quietly tightened, and pinned by this test so the behaviour is a decision
    // somebody can find rather than an accident.
    const diaryEntry = [logged('Policy Review', '2026-12-31')]
    expect(pendingMeetingTypes(diaryEntry, AUGUST, YEAR)).not.toContain('Policy Review')
  })

  it('composes the pre-filled subject exactly as the reference does', () => {
    expect(pendingMeetingSubject('HSE Committee Meeting', AUGUST, YEAR)).toBe(
      'HSE Committee Meeting _ August _ 2026',
    )
    expect(MONTH_NAMES).toHaveLength(12)
    expect(MONTH_NAMES[0]).toBe('January')
  })
})

describe('external attendees', () => {
  it('stamps the reference’s external role and department', () => {
    const guest = externalAttendee('  Ravi Menon  ')
    expect(guest.name).toBe('Ravi Menon')
    expect(guest.role).toBe(EXTERNAL_ATTENDEE_ROLE)
    expect(guest.dept).toBe(EXTERNAL_ATTENDEE_DEPT)
    expect(guest.memberId).toBeNull()
    // Recorded because they were there. The reference has no absent-guest concept: an
    // external attendee is only ever added to the list of people who came.
    expect(guest.present).toBe(true)
    expect(isExternalAttendee(guest)).toBe(true)
    expect(validateAttendance([guest])).toEqual([])
  })

  it('is never counted towards a quorum', () => {
    // The whole reason a guest carries a null memberId. Two members and four
    // contractors looks well attended and is not a quorate committee meeting.
    const roster = statutoryRoster()
    const verdict = assessQuorum(
      STATUTORY_QUORUM,
      roster,
      [
        ...attended(['m_chair'], roster).filter((r) => r.present),
        externalAttendee('Contractor supervisor'),
        externalAttendee('Visiting inspector'),
      ],
      TODAY,
    )
    expect(verdict.present).toBe(1)
    expect(verdict.guestsPresent).toBe(2)
    expect(verdict.met).toBe(false)
  })

  it('seeds a member’s role from the roster so the printed column is filled', () => {
    const rows = blankAttendance(statutoryRoster(), TODAY)
    // Every fixture member is an 'Operator'; the point is that the column is never
    // blank on a document somebody signs.
    expect(rows.every((r) => r.role !== '')).toBe(true)
    expect(rows.every((r) => r.dept === '')).toBe(true)
  })
})

// ── The schema stays the single source of truth for the forms ─────────────────

describe('the committee schemas and this module agree', () => {
  it('registers both schemas under the ids the module uses', () => {
    expect(Object.keys(COMMITTEE_SCHEMAS).sort()).toEqual(['committee', 'committeeMeetings'])
    expect(COMMITTEE_SCHEMAS['committee']).toBe(COMMITTEE_SCHEMA)
    expect(COMMITTEE_SCHEMAS['committeeMeetings']).toBe(MEETING_SCHEMA)
  })

  it('are structurally valid, so the form renderer cannot be handed a broken schema', () => {
    expect(validateSchema(COMMITTEE_SCHEMA)).toEqual([])
    expect(validateSchema(MEETING_SCHEMA)).toEqual([])
  })

  it('offers exactly the committee types and frequencies this module knows', () => {
    const type = COMMITTEE_SCHEMA.fields.find((f) => f.key === 'type')
    expect(type?.options).toEqual([...COMMITTEE_TYPES])
    const frequency = COMMITTEE_SCHEMA.fields.find((f) => f.key === 'frequency')
    expect(frequency?.options).toEqual([...MEETING_FREQUENCIES])
  })

  it('offers exactly the meeting kinds this module knows', () => {
    const kind = MEETING_SCHEMA.fields.find((f) => f.key === 'kind')
    expect(kind?.options).toEqual([...MEETING_KINDS])
  })

  it('declares the workflow stages this module branches on', () => {
    expect(COMMITTEE_SCHEMA.granularity.workflow).toEqual([...COMMITTEE_STATUSES])
    expect(MEETING_SCHEMA.granularity.workflow).toEqual([...MEETING_STATUSES])
  })

  it('names every field the committee record reads', () => {
    const keys = new Set(COMMITTEE_SCHEMA.fields.map((f) => f.key))
    for (const key of [
      'name',
      'type',
      'scope',
      'siteId',
      'frequency',
      'constitutedOn',
      'quorumMinAttendees',
      'quorumMinManagement',
      'quorumMinWorkers',
      'quorumRequiresChair',
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
  })

  it('names every field the meeting record reads', () => {
    const keys = new Set(MEETING_SCHEMA.fields.map((f) => f.key))
    for (const key of [
      'kind',
      'type',
      'heldOn',
      'startTime',
      'venue',
      'subject',
      'preRequisites',
      'minutes',
      'decisions',
      'nextMeetingPlannedOn',
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
  })

  it('offers the six categories as the meeting form’s options, verbatim', () => {
    const type = MEETING_SCHEMA.fields.find((f) => f.key === 'type')
    expect(type?.label).toBe('Meeting Category')
    expect(type?.type).toBe('select')
    expect(type?.required).toBe(true)
    expect(type?.options).toEqual([...MEETING_TYPES])
  })

  it('groups meetings by category, not by kind', () => {
    // `granularity.classifications` is read as "the categories this module has" by the
    // schema editor and by anything that groups records, and the reference groups by
    // category. `kind` stays a field but is not the grouping axis.
    expect(MEETING_SCHEMA.granularity.classifications).toEqual([...MEETING_TYPES])
  })

  it('captures the subject as the reference does: one line, capped, required', () => {
    const subject = MEETING_SCHEMA.fields.find((f) => f.key === 'subject')
    expect(subject?.label).toBe('Subject / Primary Agenda')
    expect(subject?.type).toBe('text')
    expect(subject?.required).toBe(true)
    expect(subject?.validation?.maxLength).toBe(200)
  })

  it('does NOT declare the roster or the attendance register as fields', () => {
    // Both are repeating groups with per-row rules, which no FieldDefinition can
    // express. They live on the interface and are validated in this module, the same
    // way an equipment asset's defect log does.
    const declared = new Set([
      ...COMMITTEE_SCHEMA.fields.map((f) => f.key),
      ...MEETING_SCHEMA.fields.map((f) => f.key),
    ])
    expect(declared.has('members')).toBe(false)
    expect(declared.has('attendance')).toBe(false)
    expect(declared.has('quorumRule')).toBe(false)
    // Nor `status`: a stage change is an attributable event with its own authority, not
    // a form field anyone filling the form in could set.
    expect(declared.has('status')).toBe(false)
  })

  it('seals the minutes and the decisions, and nothing else', () => {
    expect(fieldsRequiringSeal(MEETING_SCHEMA).sort()).toEqual(['decisions', 'minutes'])
    expect(fieldsRequiringSeal(COMMITTEE_SCHEMA)).toEqual([])
  })

  it('keeps everything a list or a chart needs in the clear', () => {
    const plain = MEETING_SCHEMA.fields.filter((f) => !isEncrypted(f.sensitivity)).map((f) => f.key)
    for (const key of ['kind', 'type', 'heldOn', 'subject']) expect(plain, key).toContain(key)
    for (const field of COMMITTEE_SCHEMA.fields) {
      expect(isEncrypted(field.sensitivity), field.key).toBe(false)
    }
  })

  it('uses the general key class, not the medical one', () => {
    // Minutes name people and record grievances; they are not clinical records, and
    // sealing them under the medical key would lock out every site admin who has to
    // write them.
    for (const field of MEETING_SCHEMA.fields) {
      expect(field.sensitivity === 'encrypted:medical', field.key).toBe(false)
    }
  })

  it('does not require the minutes, so a meeting can be put in the diary', () => {
    expect(MEETING_SCHEMA.fields.find((f) => f.key === 'minutes')?.required).toBe(false)
  })

  it('accepts a form-shaped committee submission', () => {
    // Proof the two validators are complementary rather than duplicated: the schema one
    // checks fields, this module checks the relationships and the statutory floors.
    const values = {
      name: 'Bengaluru Plant Safety Committee',
      type: 'safety_committee',
      scope: 'All plant operations',
      siteId: 'site_a',
      frequency: 'quarterly',
      constitutedOn: '2026-01-01',
      quorumMinAttendees: 4,
      quorumMinManagement: 1,
      quorumMinWorkers: 1,
      quorumRequiresChair: true,
    }
    expect(validateAgainstSchema(COMMITTEE_SCHEMA, values)).toEqual([])
  })

  it('accepts a form-shaped meeting submission', () => {
    const values = {
      kind: 'regular',
      type: 'HSE Committee Meeting',
      heldOn: shift(-1),
      startTime: '10:30',
      venue: 'Conference room',
      subject: 'Previous minutes and the ladder near-miss',
      preRequisites: 'Inspection report',
      minutes: 'Discussed the ladder near-miss.',
      decisions: 'Ladder register to be re-checked.',
    }
    expect(validateAgainstSchema(MEETING_SCHEMA, values)).toEqual([])
  })

  it('leaves per-field rules to the schema validator', () => {
    // The time format and the quorum ranges are the schema's business, not this
    // module's — so this module does not repeat them.
    expect(
      validateAgainstSchema(MEETING_SCHEMA, {
        kind: 'regular',
        type: 'HSE Committee Meeting',
        heldOn: shift(-1),
        subject: 'x',
        startTime: '9pm',
      }).map((e) => e.field),
    ).toContain('startTime')
    expect(
      validateAgainstSchema(COMMITTEE_SCHEMA, {
        name: 'X',
        type: 'site_hse',
        siteId: 'site_a',
        frequency: 'monthly',
        quorumMinAttendees: 99,
        quorumMinManagement: 0,
        quorumMinWorkers: 0,
      }).map((e) => e.field),
    ).toContain('quorumMinAttendees')
    expect(validateMeeting(meeting({ startTime: '9pm' }), TODAY)).toEqual([])
  })

  it('sets an SLA only on a stage that exists', () => {
    for (const stage of Object.keys(MEETING_SCHEMA.granularity.slaDays)) {
      expect(MEETING_SCHEMA.granularity.workflow, stage).toContain(stage)
    }
    expect(MEETING_SCHEMA.granularity.slaDays['held']).toBe(14)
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

describe('who may read a committee', () => {
  it('an admin, anywhere', () => {
    expect(canViewCommittee(admin, SITE_A)).toBe(true)
    expect(canViewCommittee(admin, SITE_B)).toBe(true)
  })

  it('a region admin in their region only, an entity admin in their entity only', () => {
    expect(canViewCommittee(regionNorth, SITE_A)).toBe(true)
    expect(canViewCommittee(regionNorth, SITE_B)).toBe(false)
    expect(canViewCommittee(entityCoco, { ...SITE_B, entity: 'COCO' })).toBe(true)
    expect(canViewCommittee(entityCoco, SITE_B)).toBe(false)
  })

  it('a site admin and an employee at their own site', () => {
    // An employee reading the committee register matters: it is how the workforce finds
    // out who represents them and whether the committee is actually meeting.
    expect(canViewCommittee(siteAdminA, SITE_A)).toBe(true)
    expect(canViewCommittee(employeeA, SITE_A)).toBe(true)
    expect(canViewCommittee(employeeA, SITE_B)).toBe(false)
  })

  it('nobody with no assignments', () => {
    expect(canViewCommittee(nobody, SITE_A)).toBe(false)
  })
})

describe('who may write a committee', () => {
  it('a site admin may create and edit at their own site', () => {
    expect(canCreateCommittee(siteAdminA, SITE_A)).toBe(true)
    expect(canUpdateCommittee(siteAdminA, SITE_A, SITE_A)).toBe(true)
    expect(canCreateCommittee(siteAdminA, SITE_B)).toBe(false)
  })

  it('an employee writes nothing', () => {
    expect(canCreateCommittee(employeeA, SITE_A)).toBe(false)
    expect(canUpdateCommittee(employeeA, SITE_A, SITE_A)).toBe(false)
    expect(canRecordMeeting(employeeA, SITE_A)).toBe(false)
    expect(canManageMembers(employeeA, SITE_A)).toBe(false)
    expect(canDissolveCommittee(employeeA, SITE_A)).toBe(false)
  })

  it('a scoped admin cannot move a committee into or out of their scope', () => {
    expect(canUpdateCommittee(regionNorth, SITE_B, SITE_A)).toBe(false)
    expect(canUpdateCommittee(regionNorth, SITE_A, SITE_B)).toBe(false)
    expect(canUpdateCommittee(regionNorth, SITE_A, SITE_A)).toBe(true)
    expect(canUpdateCommittee(admin, SITE_A, SITE_B)).toBe(true)
  })

  it('recording a meeting and managing the roster need the same authority as an edit', () => {
    // There is no separate `meeting` resource in rbac.ts, and this module does not
    // invent one: a meeting is part of its committee's record.
    expect(canRecordMeeting(siteAdminA, SITE_A)).toBe(true)
    expect(canRecordMeeting(siteAdminA, SITE_B)).toBe(false)
    expect(canManageMembers(siteAdminA, SITE_A)).toBe(true)
    expect(canManageMembers(regionNorth, SITE_A)).toBe(true)
  })

  it('a site admin may not dissolve a committee — delete is narrower than edit', () => {
    // The minutes of every meeting it ever held are what an inspector asks for, so
    // taking one off the register is a decision for the wider-scoped admins.
    expect(canDissolveCommittee(siteAdminA, SITE_A)).toBe(false)
    expect(canDissolveCommittee(regionNorth, SITE_A)).toBe(true)
    expect(canDissolveCommittee(entityCoco, SITE_A)).toBe(true)
    expect(canDissolveCommittee(admin, SITE_A)).toBe(true)
  })
})

describe('committeeTarget', () => {
  it('is exactly the three-axis shape every authority check takes', () => {
    expect(committeeTarget(committee())).toEqual(SITE_A)
    expect(
      committeeTarget({ siteId: 'site_a', region: 'North', entity: 'COCO', name: 'x' } as never),
    ).toEqual(SITE_A)
  })
})

describe('vocabularies are closed', () => {
  it('has two sides and three member roles', () => {
    expect([...COMMITTEE_SIDES]).toEqual(['management', 'worker'])
    expect([...COMMITTEE_MEMBER_ROLES]).toEqual(['chair', 'secretary', 'member'])
  })

  it('has the meeting pipeline in order, ending at closed', () => {
    expect([...MEETING_STATUSES]).toEqual(['scheduled', 'held', 'minutes_circulated', 'closed'])
  })

  it('has the committee lifecycle in order, ending at dissolved', () => {
    expect([...COMMITTEE_STATUSES]).toEqual(['draft', 'active', 'dissolved'])
  })
})
