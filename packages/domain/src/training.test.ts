import { describe, expect, it } from 'vitest'
import {
  ASSIGNMENT_DUE_SOON_DAYS,
  ASSIGNMENT_GROUP_MODES,
  ASSIGNMENT_META,
  ASSIGNMENT_SCHEMA,
  ASSIGNMENT_STATUSES,
  ASSIGNMENT_URGENCY,
  CELL_LABEL,
  CELL_TONE,
  CERTIFIED_STATES,
  COURSE_CATEGORIES,
  COURSE_SCHEMA,
  DELIVERY_MODES,
  EXPIRING_WINDOW_DAYS,
  MATRIX_CELL_STATUSES,
  RECORD_STATUSES,
  RECORD_STATUS_RANK,
  REPORT_COLUMNS,
  REPORT_STATUSES,
  REQUEST_SCHEMA,
  REQUEST_STATUSES,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_LEARNER_LABELS,
  SESSION_MODES,
  SESSION_SCHEMA,
  SESSION_STATES,
  SESSION_STATE_LABELS,
  SESSION_STATE_LEARNER_LABELS,
  STATUS_META,
  TRAINING_RECORD_SCHEMA,
  TRAINING_SCHEMAS,
  addMonths,
  assignmentCrossFieldErrors,
  assignmentUrgency,
  buildMatrix,
  buildStatusReport,
  canRequestPlace,
  categoryOrFallback,
  computeExpiry,
  countRequests,
  countRequestsByCourse,
  courseCrossFieldErrors,
  csvCell,
  expiringWithin,
  groupLabelFor,
  isCertified,
  isClassroom,
  lastDayOfMonth,
  latestByEmployeeCourse,
  myRequest,
  recordStatus,
  reportWindowErrors,
  sessionProblems,
  sessionState,
  sessionWhere,
  sortSessions,
  summarize,
  summarizeAssignments,
  toTrainingCsv,
  trainingRecordCrossFieldErrors,
  validateTrainingCourse,
  validateTrainingSession,
  validityPeriodOf,
  withCatalogueOptions,
} from './training'
import { orderedFields, validateSchema, type FieldDefinition } from './schema'

// ─────────────────────────────────────────────────────────────────────────────
// Training & Certifications.
//
// These tests exist to pin the REPLICATED vocabulary. Every literal asserted below
// — 'valid', 'expiring', 'expired', 'none', 'missing', 'assigned', 'completed',
// 'cancelled', 'pending', 'approved', 'declined', 'module', 'classroom', 'online',
// 'offline', 'open', 'due_soon', 'overdue', 'upcoming', 'closed' — is a value the
// reference implementation stores or derives, and several of them are compared as
// string literals inside rules/55-training.rules. A status a rule tests but a record
// never carries fails SILENTLY: it denies rather than errors. So these assertions
// are the tripwire, and they are written as literals rather than as references to the
// constants under test, because a test that reads the value it is checking cannot
// notice the value changing.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-06-15'

// ── Vocabularies ─────────────────────────────────────────────────────────────

describe('the stored vocabularies are the reference’s, verbatim', () => {
  it('a course category stores its own visible label, spaces and capitals intact', () => {
    expect([...COURSE_CATEGORIES]).toEqual([
      'Induction',
      'Fire Safety',
      'First Aid',
      'Work at Height',
      'Electrical Safety',
      'LOTO',
      'Chemical Handling',
      'Confined Space',
      'Emergency Response',
      'Manual Handling',
      'PPE',
      'Statutory',
      'Refresher',
      'Other',
    ])
  })

  it('“LOTO” is not expanded — the abbreviation IS the stored value', () => {
    expect(COURSE_CATEGORIES).toContain('LOTO')
    expect(COURSE_CATEGORIES as readonly string[]).not.toContain('Lockout / Tagout')
  })

  it('delivery is a two-value lowercase discriminator', () => {
    expect([...DELIVERY_MODES]).toEqual(['module', 'classroom'])
  })

  it('a sitting runs online or offline', () => {
    expect([...SESSION_MODES]).toEqual(['online', 'offline'])
  })

  it('an assignment’s STORED status is exactly three values, in lifecycle order', () => {
    expect([...ASSIGNMENT_STATUSES]).toEqual(['assigned', 'completed', 'cancelled'])
  })

  it('a request’s STORED status is exactly three values, in lifecycle order', () => {
    expect([...REQUEST_STATUSES]).toEqual(['pending', 'approved', 'declined'])
  })

  it('a campaign targets one of five group modes', () => {
    expect([...ASSIGNMENT_GROUP_MODES]).toEqual([
      'department',
      'site',
      'entity',
      'region',
      'people',
    ])
  })

  it('the derived certification states are four, plus “missing” for the matrix', () => {
    expect([...RECORD_STATUSES]).toEqual(['valid', 'expiring', 'expired', 'none'])
    expect([...MATRIX_CELL_STATUSES]).toEqual(['valid', 'expiring', 'expired', 'none', 'missing'])
  })

  it('the derived assignment urgency and session state keep their colliding “open”', () => {
    // The collision is the reference's. Renaming either would put a value in the
    // database the reference never wrote.
    expect([...ASSIGNMENT_URGENCY]).toEqual(['open', 'due_soon', 'overdue'])
    expect([...SESSION_STATES]).toEqual(['upcoming', 'open', 'closed'])
  })

  it('the labels are the reference’s, including its colours', () => {
    expect(STATUS_META.valid).toEqual({ label: 'Valid', tone: 'green', color: '#16a34a' })
    expect(STATUS_META.expiring).toEqual({
      label: 'Expiring soon',
      tone: 'amber',
      color: '#d97706',
    })
    expect(STATUS_META.expired).toEqual({ label: 'Expired', tone: 'red', color: '#dc2626' })
    expect(STATUS_META.none).toEqual({ label: 'No expiry', tone: 'gray', color: '#8a7660' })
  })

  it('the matrix relabels “none” as Completed and “missing” as Not trained', () => {
    expect(CELL_LABEL).toEqual({
      valid: 'Valid',
      expiring: 'Expiring soon',
      expired: 'Expired',
      none: 'Completed',
      missing: 'Not trained',
    })
    expect(CELL_TONE.none).toBe('green')
    expect(CELL_TONE.missing).toBe('gray')
  })

  it('one request status renders two ways, for the admin and for the learner', () => {
    expect(REQUEST_STATUS_LABELS).toEqual({
      pending: 'Pending',
      approved: 'Approved',
      declined: 'Declined',
    })
    expect(REQUEST_STATUS_LEARNER_LABELS).toEqual({
      pending: 'Requested',
      approved: 'Place confirmed',
      declined: 'Not this time',
    })
  })

  it('a session state reads differently to an admin and to a learner', () => {
    expect(SESSION_STATE_LABELS.open).toBe('Open now')
    expect(SESSION_STATE_LEARNER_LABELS.open).toBe('Running now')
    expect(SESSION_STATE_LABELS.closed).toBe('Finished')
  })

  it('an open assignment reads as “Assigned”, not as “Open”', () => {
    expect(ASSIGNMENT_META.open.label).toBe('Assigned')
    expect(ASSIGNMENT_META.due_soon.label).toBe('Due soon')
    expect(ASSIGNMENT_META.overdue.label).toBe('Overdue')
  })

  it('the windows are 30 days for expiry and 7 for a due date', () => {
    expect(EXPIRING_WINDOW_DAYS).toBe(30)
    expect(ASSIGNMENT_DUE_SOON_DAYS).toBe(7)
  })
})

// ── The five schemas ─────────────────────────────────────────────────────────

const keysOf = (fields: readonly FieldDefinition[]): string[] =>
  orderedFields({ ...COURSE_SCHEMA, fields }).map((f) => f.key)

describe('the five capture surfaces', () => {
  it('every shipped schema is internally valid', () => {
    for (const schema of Object.values(TRAINING_SCHEMAS)) {
      expect(validateSchema(schema)).toEqual([])
    }
  })

  it('is five collections, not one', () => {
    expect(Object.keys(TRAINING_SCHEMAS).sort()).toEqual([
      'trainingAssignments',
      'trainingCourses',
      'trainingRecords',
      'trainingRequests',
      'trainingSessions',
    ])
  })

  it('a course captures the reference’s eight fields, in its order', () => {
    expect(keysOf(COURSE_SCHEMA.fields)).toEqual([
      'name',
      'category',
      'validityMonths',
      'deliveryMode',
      'mandatory',
      'description',
      'thumbnail',
      'content',
    ])
  })

  it('a sitting captures its window, its mode and the field that mode needs', () => {
    expect(keysOf(SESSION_SCHEMA.fields)).toEqual([
      'courseId',
      'mode',
      'meetingLink',
      'siteId',
      'room',
      'validFrom',
      'validTo',
      'trainerName',
      'seats',
      'notes',
    ])
  })

  it('the meeting link shows only for an online sitting, and the site only offline', () => {
    const link = SESSION_SCHEMA.fields.find((f) => f.key === 'meetingLink')
    const site = SESSION_SCHEMA.fields.find((f) => f.key === 'siteId')
    expect(link?.visibleWhen).toEqual({ field: 'mode', in: ['online'] })
    expect(site?.visibleWhen).toEqual({ field: 'mode', in: ['offline'] })
  })

  it('a record captures the employee, the course, the date and the optional scope', () => {
    expect(keysOf(TRAINING_RECORD_SCHEMA.fields)).toEqual([
      'courseId',
      'completedOn',
      'employeeUid',
      'employeeName',
      'region',
      'entity',
      'siteId',
      'trainerName',
      'notes',
    ])
  })

  it('an assignment captures the course, the target group and the due date', () => {
    expect(keysOf(ASSIGNMENT_SCHEMA.fields)).toEqual([
      'courseId',
      'groupMode',
      'groupValue',
      'employeeUids',
      'dueDate',
    ])
  })

  it('a request captures the sitting and nothing else — it has no form', () => {
    expect(keysOf(REQUEST_SCHEMA.fields)).toEqual(['sessionId'])
  })

  // ── The markings that must not be lost ────────────────────────────────────
  it('the person’s name and the record note stay sealed', () => {
    const byKey = new Map(TRAINING_RECORD_SCHEMA.fields.map((f) => [f.key, f]))
    expect(byKey.get('employeeName')?.sensitivity).toBe('encrypted:general')
    expect(byKey.get('notes')?.sensitivity).toBe('encrypted:general')
  })

  it('the employee uid stays PLAIN, because a rule compares it to auth.uid', () => {
    // Sealing it would make the self-read clause in rules/55-training.rules dead,
    // and a dead rule clause denies silently.
    const uid = TRAINING_RECORD_SCHEMA.fields.find((f) => f.key === 'employeeUid')
    expect(uid?.sensitivity).toBe('plain')
    expect(uid?.required).toBe(true)
  })

  it('the expiry-bearing fields stay plain, or compliance stops being a query', () => {
    for (const key of ['courseId', 'completedOn', 'siteId']) {
      expect(TRAINING_RECORD_SCHEMA.fields.find((f) => f.key === key)?.sensitivity).toBe('plain')
    }
  })

  it('site scope on a record is optional, exactly as the reference’s picker is', () => {
    for (const key of ['region', 'entity', 'siteId']) {
      expect(TRAINING_RECORD_SCHEMA.fields.find((f) => f.key === key)?.required).toBe(false)
    }
  })

  it('only the assignment and the request have a stored workflow', () => {
    expect(COURSE_SCHEMA.granularity.workflow).toEqual([])
    expect(SESSION_SCHEMA.granularity.workflow).toEqual([])
    expect(TRAINING_RECORD_SCHEMA.granularity.workflow).toEqual([])
    expect(ASSIGNMENT_SCHEMA.granularity.workflow).toEqual([
      'assigned',
      'completed',
      'cancelled',
    ])
    expect(REQUEST_SCHEMA.granularity.workflow).toEqual(['pending', 'approved', 'declined'])
  })
})

// ── Expiry derivation ────────────────────────────────────────────────────────

describe('addMonths clamps to the month end and never rolls over', () => {
  it('12 months from a leap day lands on 28 February, not 1 March', () => {
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28')
  })

  it('1 month from 31 January lands on 29 February in a leap year', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
  })

  it('and on 28 February when it is not', () => {
    expect(addMonths('2025-01-31', 1)).toBe('2025-02-28')
  })

  it('crosses a year boundary in both directions', () => {
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15')
    expect(addMonths('2026-01-15', -3)).toBe('2025-10-15')
  })

  it('refuses anything that is not a real date or a whole number of months', () => {
    expect(addMonths('2026-02-30', 1)).toBeNull()
    expect(addMonths('not a date', 1)).toBeNull()
    expect(addMonths('2026-01-01', 1.5)).toBeNull()
    expect(addMonths(null, 1)).toBeNull()
  })

  it('knows the length of every month without a leap-year rule of its own', () => {
    expect(lastDayOfMonth(2024, 2)).toBe(29)
    expect(lastDayOfMonth(2025, 2)).toBe(28)
    expect(lastDayOfMonth(2026, 4)).toBe(30)
    expect(lastDayOfMonth(2026, 12)).toBe(31)
  })
})

describe('validityPeriodOf treats 0 as “never expires”', () => {
  // Replicated, not chosen. The reference coerced with `Number(x) || 0` and read 0
  // as never — which leaves an org that means "expires immediately" with no way to
  // say it, and collapses a blank field onto a typed zero.
  it('0 is null, i.e. no expiry', () => {
    expect(validityPeriodOf(0)).toBeNull()
  })

  it('a positive whole number is itself', () => {
    expect(validityPeriodOf(36)).toBe(36)
  })

  it('a blank, a fraction or a negative is null', () => {
    expect(validityPeriodOf('')).toBeNull()
    expect(validityPeriodOf(1.5)).toBeNull()
    expect(validityPeriodOf(-12)).toBeNull()
    expect(validityPeriodOf(undefined)).toBeNull()
  })

  it('a numeric string is coerced, because the form submits strings', () => {
    expect(validityPeriodOf('24')).toBe(24)
  })
})

describe('computeExpiry', () => {
  it('is the completion date plus the course’s validity', () => {
    expect(computeExpiry('2026-06-15', 12)).toBe('2027-06-15')
  })

  it('is null for a course that never expires', () => {
    expect(computeExpiry('2026-06-15', 0)).toBeNull()
  })

  it('is null when the completion date is unreadable, rather than throwing', () => {
    // A CSV row with a mistyped date produces a record flagged as having no expiry,
    // which is visible on the register — rather than aborting the whole import.
    expect(computeExpiry('15/06/2026', 12)).toBeNull()
  })
})

// ── Certification status ─────────────────────────────────────────────────────

describe('recordStatus', () => {
  it('a certificate expiring TODAY is expiring, not expired', () => {
    // It is valid for the whole of the day printed on it. Calling it expired at
    // 00:01 stops somebody working a shift they are lawfully certified for.
    expect(recordStatus(TODAY, TODAY)).toBe('expiring')
  })

  it('the day after is expired, with no gap between the two', () => {
    expect(recordStatus('2026-06-14', TODAY)).toBe('expired')
  })

  it('exactly 30 days away is inside the window', () => {
    expect(recordStatus('2026-07-15', TODAY)).toBe('expiring')
  })

  it('31 days away is valid', () => {
    expect(recordStatus('2026-07-16', TODAY)).toBe('valid')
  })

  it('no expiry date at all is “none” — the course does not expire', () => {
    expect(recordStatus(null, TODAY)).toBe('none')
    expect(recordStatus('', TODAY)).toBe('none')
  })

  it('an UNREADABLE expiry also reads as “none”, which is a replicated weakness', () => {
    // The reference cannot tell "this course does not expire" from "this record's
    // expiry was never stored", and neither can this. A record for a 36-month course
    // with no expiry therefore reads as safe. Asserted so the loss is visible rather
    // than discovered.
    expect(recordStatus('not-a-date', TODAY)).toBe('none')
  })

  it('throws on a malformed today rather than answering reassuringly', () => {
    expect(() => recordStatus('2026-07-01', 'yesterday')).toThrow(TypeError)
  })

  it('takes a wider window when the caller asks for one', () => {
    expect(recordStatus('2026-08-01', TODAY, 90)).toBe('expiring')
  })
})

describe('what counts as certified', () => {
  it('valid, expiring and non-expiring all count', () => {
    expect([...CERTIFIED_STATES]).toEqual(['valid', 'expiring', 'none'])
    expect(isCertified('expiring')).toBe(true)
    expect(isCertified('none')).toBe(true)
  })

  it('expired and missing do not', () => {
    expect(isCertified('expired')).toBe(false)
    expect(isCertified('missing')).toBe(false)
  })

  it('the rank puts a person with no record at all first', () => {
    expect(RECORD_STATUS_RANK.missing).toBeLessThan(RECORD_STATUS_RANK.expired)
    expect(RECORD_STATUS_RANK.expired).toBeLessThan(RECORD_STATUS_RANK.expiring)
    expect(RECORD_STATUS_RANK.expiring).toBeLessThan(RECORD_STATUS_RANK.valid)
  })
})

describe('summarize counts records, not people', () => {
  it('a person with three lapsed certificates contributes three to expired', () => {
    const rows = [
      { expiresOn: '2026-01-01' },
      { expiresOn: '2026-02-01' },
      { expiresOn: '2026-03-01' },
      { expiresOn: '2027-01-01' },
      { expiresOn: null },
    ]
    expect(summarize(rows, TODAY)).toEqual({
      total: 5,
      valid: 1,
      expiring: 0,
      expired: 3,
      none: 1,
    })
  })
})

describe('expiringWithin includes the already-lapsed', () => {
  it('because a forward-only window drops the most urgent items', () => {
    const rows = [
      { expiresOn: '2026-01-01' },
      { expiresOn: '2026-07-01' },
      { expiresOn: '2027-01-01' },
    ]
    expect(expiringWithin(rows, TODAY).map((r) => r.expiresOn)).toEqual([
      '2026-01-01',
      '2026-07-01',
    ])
  })
})

// ── Assignment urgency ───────────────────────────────────────────────────────

describe('assignmentUrgency', () => {
  it('past the due date is overdue', () => {
    expect(assignmentUrgency('2026-06-14', TODAY)).toBe('overdue')
  })

  it('due today is due_soon', () => {
    expect(assignmentUrgency(TODAY, TODAY)).toBe('due_soon')
  })

  it('exactly seven days out is due_soon', () => {
    expect(assignmentUrgency('2026-06-22', TODAY)).toBe('due_soon')
  })

  it('eight days out is open', () => {
    expect(assignmentUrgency('2026-06-23', TODAY)).toBe('open')
  })

  it('no due date is open, not overdue', () => {
    // An assignment with no deadline is outstanding, not late. Marking it late would
    // put items on the chase list that nobody agreed a date for.
    expect(assignmentUrgency(null, TODAY)).toBe('open')
  })
})

describe('summarizeAssignments counts only the OPEN ones', () => {
  it('completed and cancelled are not chased', () => {
    const rows = [
      { status: 'assigned', dueDate: '2026-06-01' },
      { status: 'assigned', dueDate: '2026-06-18' },
      { status: 'assigned', dueDate: '2026-12-01' },
      { status: 'completed', dueDate: '2026-01-01' },
      { status: 'cancelled', dueDate: '2026-01-01' },
    ]
    expect(summarizeAssignments(rows, TODAY)).toEqual({ open: 3, due_soon: 1, overdue: 1 })
  })
})

// ── Session state ────────────────────────────────────────────────────────────

describe('sessionState', () => {
  const window_ = { validFrom: '2026-06-10', validTo: '2026-06-20' }

  it('today inside the window is open', () => {
    expect(sessionState(window_, TODAY)).toBe('open')
  })

  it('the first and last days are inclusive', () => {
    expect(sessionState(window_, '2026-06-10')).toBe('open')
    expect(sessionState(window_, '2026-06-20')).toBe('open')
  })

  it('before it is upcoming and after it is closed', () => {
    expect(sessionState(window_, '2026-06-09')).toBe('upcoming')
    expect(sessionState(window_, '2026-06-21')).toBe('closed')
  })

  it('a sitting with no dates is upcoming, never closed', () => {
    // An incomplete draft must not read as something that has already happened.
    expect(sessionState({ validFrom: '', validTo: '' }, TODAY)).toBe('upcoming')
    expect(sessionState(null, TODAY)).toBe('upcoming')
  })

  it('a place can be asked for until the sitting has finished', () => {
    expect(canRequestPlace(window_, TODAY)).toBe(true)
    expect(canRequestPlace(window_, '2026-06-21')).toBe(false)
  })
})

describe('sortSessions', () => {
  it('running now first, then upcoming, then finished — never dropped', () => {
    const rows = [
      { id: 'past', validFrom: '2026-01-01', validTo: '2026-01-05' },
      { id: 'soon', validFrom: '2026-08-01', validTo: '2026-08-05' },
      { id: 'now', validFrom: '2026-06-10', validTo: '2026-06-20' },
    ]
    expect(sortSessions(rows, TODAY).map((r) => r.id)).toEqual(['now', 'soon', 'past'])
  })
})

describe('sessionWhere', () => {
  const sites = [{ siteId: 'site-a', name: 'Milton Keynes' }]

  it('an online sitting with a link reads simply as Online', () => {
    expect(sessionWhere({ mode: 'online', meetingLink: 'https://x' }, sites)).toBe('Online')
  })

  it('and one without says the link is to follow', () => {
    expect(sessionWhere({ mode: 'online', meetingLink: '' }, sites)).toBe('Online — link to follow')
  })

  it('an in-person sitting names the site and the room', () => {
    expect(sessionWhere({ mode: 'offline', siteId: 'site-a', room: 'Room 1' }, sites)).toBe(
      'Milton Keynes · Room 1',
    )
  })
})

// ── Which record governs, and the matrix ─────────────────────────────────────

describe('latestByEmployeeCourse keeps the newest completion', () => {
  it('one entry per employee and course', () => {
    const rows = [
      { id: 'r1', employeeUid: 'u1', courseId: 'c1', completedOn: '2025-01-01' },
      { id: 'r2', employeeUid: 'u1', courseId: 'c1', completedOn: '2026-01-01' },
      { id: 'r3', employeeUid: 'u1', courseId: 'c2', completedOn: '2025-06-01' },
      { id: 'r4', employeeUid: 'u2', courseId: 'c1', completedOn: '2025-06-01' },
    ]
    const map = latestByEmployeeCourse(rows)
    expect(map.size).toBe(3)
    expect(map.get('u1:c1')?.id).toBe('r2')
  })

  it('rows with no employee or no course are ignored', () => {
    expect(latestByEmployeeCourse([{ employeeUid: '', courseId: 'c1' }]).size).toBe(0)
    expect(latestByEmployeeCourse([{ employeeUid: 'u1', courseId: '' }]).size).toBe(0)
  })
})

describe('buildMatrix', () => {
  const users = [{ uid: 'u1' }, { uid: 'u2' }]
  const courses = [{ id: 'c1' }, { id: 'c2' }]

  it('gives every employee a cell for every course, trained or not', () => {
    const rows = buildMatrix(
      users,
      courses,
      [{ id: 'r1', employeeUid: 'u1', courseId: 'c1', completedOn: '2026-01-01', expiresOn: '2027-01-01' }],
      TODAY,
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]?.cells.map((c) => c.status)).toEqual(['valid', 'missing'])
    expect(rows[1]?.cells.map((c) => c.status)).toEqual(['missing', 'missing'])
  })

  it('a person with no record is “missing”, which is the worst state', () => {
    // Rendering it as an empty cell is how the most important row gets scrolled past.
    const rows = buildMatrix(users, courses, [], TODAY)
    expect(rows[0]?.cells[0]?.status).toBe('missing')
    expect(RECORD_STATUS_RANK.missing).toBe(0)
  })
})

// ── Requests ─────────────────────────────────────────────────────────────────

describe('counting requests', () => {
  const requests = [
    { sessionId: 's1', courseId: 'c1', employeeUid: 'u1', status: 'pending' },
    { sessionId: 's1', courseId: 'c1', employeeUid: 'u2', status: 'approved' },
    { sessionId: 's2', courseId: 'c1', employeeUid: 'u3', status: 'declined' },
  ]

  it('groups by sitting', () => {
    const counts = countRequests(requests)
    expect(counts.get('s1')).toEqual({ total: 2, pending: 1, approved: 1, declined: 0 })
  })

  it('and by course, for the “who wants this” figure', () => {
    expect(countRequestsByCourse(requests).get('c1')).toEqual({
      total: 3,
      pending: 1,
      approved: 1,
      declined: 1,
    })
  })

  it('an unrecognised stored status counts as pending rather than vanishing', () => {
    const counts = countRequests([{ sessionId: 's1', status: 'weird' }])
    expect(counts.get('s1')).toEqual({ total: 1, pending: 1, approved: 0, declined: 0 })
  })

  it('finds one person’s request for one sitting', () => {
    expect(myRequest(requests, 's1', 'u2')?.status).toBe('approved')
    expect(myRequest(requests, 's1', 'u9')).toBeNull()
  })
})

// ── Validation ───────────────────────────────────────────────────────────────

describe('a course needs a name, and nothing else is refused', () => {
  it('names the missing name in the reference’s own words', () => {
    expect(courseCrossFieldErrors({ name: '  ' })).toEqual([
      { field: 'name', message: 'Course name is required' },
    ])
  })

  it('a validity of 0 is ACCEPTED — it means never expires here', () => {
    const errors = validateTrainingCourse(COURSE_SCHEMA, {
      name: 'Fire Safety Awareness',
      category: 'Fire Safety',
      validityMonths: 0,
      deliveryMode: 'module',
      mandatory: false,
    })
    expect(errors).toEqual([])
  })

  it('a category outside the fourteen is refused by the schema', () => {
    const errors = validateTrainingCourse(COURSE_SCHEMA, {
      name: 'X',
      category: 'Lockout / Tagout',
    })
    expect(errors.some((e) => e.field === 'category')).toBe(true)
  })
})

describe('a sitting needs a window and somewhere to be', () => {
  it('lists what is wrong, in the reference’s words', () => {
    expect(sessionProblems({ mode: 'online' })).toEqual([
      'Pick the date it starts',
      'Pick the date it ends',
      'Add the meeting link',
    ])
  })

  it('an in-person sitting needs a site instead of a link', () => {
    expect(sessionProblems({ mode: 'offline', validFrom: '2026-01-01', validTo: '2026-01-02' })).toEqual(
      ['Pick the site it runs at'],
    )
  })

  it('catches a window that runs backwards', () => {
    expect(
      sessionProblems({
        mode: 'online',
        meetingLink: 'https://x',
        validFrom: '2026-02-01',
        validTo: '2026-01-01',
      }),
    ).toEqual(['The end date is before the start date'])
  })

  it('the same rules reach the form as field errors', () => {
    const errors = validateTrainingSession(SESSION_SCHEMA, {
      courseId: 'c1',
      mode: 'online',
      validFrom: '2026-02-01',
      validTo: '2026-01-01',
      meetingLink: 'https://x',
    })
    expect(errors).toContainEqual({
      field: 'validTo',
      message: 'The end date is before the start date',
    })
  })
})

describe('a certification record', () => {
  it('needs a course, an employee and a completion date', () => {
    const errors = trainingRecordCrossFieldErrors({})
    expect(errors).toContainEqual({ field: 'courseId', message: 'Pick a course' })
    expect(errors).toContainEqual({
      field: 'employeeUid',
      message: 'Pick at least one employee',
    })
    expect(errors).toContainEqual({
      field: 'completedOn',
      message: 'Pick the completion date',
    })
  })

  it('refuses a completion dated in the future', () => {
    // A mistyped year is the one data error that makes a certification look BETTER
    // than it is: the validity counts forward from a date that has not arrived.
    const errors = trainingRecordCrossFieldErrors(
      { courseId: 'c1', employeeUid: 'u1', completedOn: '2026-06-20' },
      { today: TODAY },
    )
    expect(errors.some((e) => e.field === 'completedOn' && e.message.includes('in the future'))).toBe(
      true,
    )
  })

  it('accepts a completion today', () => {
    expect(
      trainingRecordCrossFieldErrors(
        { courseId: 'c1', employeeUid: 'u1', completedOn: TODAY },
        { today: TODAY },
      ),
    ).toEqual([])
  })
})

describe('an assignment campaign', () => {
  it('tells somebody who picked a group that the group is empty', () => {
    const errors = assignmentCrossFieldErrors(
      { courseId: 'c1', groupMode: 'department', groupValue: 'Safety', dueDate: '2026-07-01' },
      0,
    )
    expect(errors).toEqual([
      { field: 'groupValue', message: 'Pick a group with at least one employee' },
    ])
  })

  it('and somebody who picked people that they picked none', () => {
    const errors = assignmentCrossFieldErrors(
      { courseId: 'c1', groupMode: 'people', dueDate: '2026-07-01' },
      0,
    )
    expect(errors).toEqual([{ field: 'employeeUids', message: 'Pick at least one employee' }])
  })

  it('needs a due date', () => {
    const errors = assignmentCrossFieldErrors({ courseId: 'c1', groupMode: 'people' }, 3)
    expect(errors).toEqual([{ field: 'dueDate', message: 'Pick a due date' }])
  })
})

describe('the report window', () => {
  it('needs a date to report as of', () => {
    expect(reportWindowErrors('asof', '', '')).toEqual([
      { field: 'to', message: 'Pick the report date' },
    ])
  })

  it('refuses a range that runs backwards', () => {
    expect(reportWindowErrors('range', '2026-07-01', '2026-06-01')).toEqual([
      { field: 'from', message: 'From date is after the To date' },
    ])
  })
})

// ── Labels and small helpers ─────────────────────────────────────────────────

describe('groupLabelFor', () => {
  it('renders the campaign the way the register shows it', () => {
    expect(groupLabelFor('department', 'Safety')).toBe('Department: Safety')
    expect(groupLabelFor('site', 'site-a', 'Milton Keynes')).toBe('Site: Milton Keynes')
    expect(groupLabelFor('entity', 'Acme Ltd')).toBe('Entity: Acme Ltd')
    expect(groupLabelFor('region', 'North')).toBe('Region: North')
  })

  it('a hand-picked list is “Individual selection”', () => {
    expect(groupLabelFor('people', '')).toBe('Individual selection')
  })
})

describe('categoryOrFallback', () => {
  it('an empty category becomes Other, so the card art still resolves', () => {
    expect(categoryOrFallback('')).toBe('Other')
    expect(categoryOrFallback(undefined)).toBe('Other')
    expect(categoryOrFallback('Fire Safety')).toBe('Fire Safety')
  })
})

describe('isClassroom gates what can be scheduled', () => {
  it('only a classroom course', () => {
    expect(isClassroom({ deliveryMode: 'classroom' })).toBe(true)
    expect(isClassroom({ deliveryMode: 'module' })).toBe(false)
    expect(isClassroom(null)).toBe(false)
  })
})

// ── The CSV status report ────────────────────────────────────────────────────

describe('buildStatusReport', () => {
  const users = [{ uid: 'u1', name: 'A Person', email: 'a@example.com', department: 'Ops' }]
  const courses = [{ id: 'c1', name: 'Fire Safety', category: 'Fire Safety', mandatory: true }]

  it('has the reference’s eleven columns, in its order', () => {
    expect(REPORT_COLUMNS.map((c) => c.key)).toEqual([
      'employee',
      'email',
      'department',
      'course',
      'category',
      'mandatory',
      'status',
      'completedOn',
      'expiresOn',
      'assignmentDue',
      'completedInRange',
    ])
    expect(REPORT_COLUMNS.map((c) => c.label)).toEqual([
      'Employee',
      'Email',
      'Department',
      'Course',
      'Category',
      'Mandatory',
      'Status',
      'Completed On',
      'Expires On',
      'Assignment Due',
      'Completed In Period',
    ])
  })

  it('has seven display-only status strings, including the em dash', () => {
    expect([...REPORT_STATUSES]).toEqual([
      'Completed',
      'Valid',
      'Expiring soon',
      'Expired',
      'Assignment overdue',
      'Assigned — not completed',
      'Not trained',
    ])
  })

  it('every employee × every course, trained or not', () => {
    const rows = buildStatusReport(users, courses, [], [], { to: TODAY })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).toBe('Not trained')
    expect(rows[0]?.mandatory).toBe('Yes')
  })

  it('a completed non-expiring course reads as Completed, not as No expiry', () => {
    const rows = buildStatusReport(
      users,
      courses,
      [{ employeeUid: 'u1', courseId: 'c1', completedOn: '2026-01-01', expiresOn: null }],
      [],
      { to: TODAY },
    )
    expect(rows[0]?.status).toBe('Completed')
  })

  it('ignores records completed AFTER the as-of date', () => {
    // The report answers "where did we stand on that day", not "where do we stand
    // now with old dates printed on it".
    const rows = buildStatusReport(
      users,
      courses,
      [{ employeeUid: 'u1', courseId: 'c1', completedOn: '2026-07-01', expiresOn: '2027-07-01' }],
      [],
      { to: TODAY },
    )
    expect(rows[0]?.status).toBe('Not trained')
  })

  it('judges expiry against the as-of date, not against today', () => {
    const rows = buildStatusReport(
      users,
      courses,
      [{ employeeUid: 'u1', courseId: 'c1', completedOn: '2025-01-01', expiresOn: '2026-06-20' }],
      [],
      { to: TODAY },
    )
    expect(rows[0]?.status).toBe('Expiring soon')
  })

  it('an untrained employee with an open assignment reads as assigned', () => {
    const rows = buildStatusReport(users, courses, [], [
      { employeeUid: 'u1', courseId: 'c1', dueDate: '2026-08-01', status: 'assigned' },
    ], { to: TODAY })
    expect(rows[0]?.status).toBe('Assigned — not completed')
    expect(rows[0]?.assignmentDue).toBe('2026-08-01')
  })

  it('and as overdue once the due date has passed', () => {
    const rows = buildStatusReport(users, courses, [], [
      { employeeUid: 'u1', courseId: 'c1', dueDate: '2026-01-01', status: 'assigned' },
    ], { to: TODAY })
    expect(rows[0]?.status).toBe('Assignment overdue')
  })

  it('a cancelled or completed assignment is not chased', () => {
    const rows = buildStatusReport(users, courses, [], [
      { employeeUid: 'u1', courseId: 'c1', dueDate: '2026-01-01', status: 'cancelled' },
    ], { to: TODAY })
    expect(rows[0]?.status).toBe('Not trained')
  })

  it('flags completion inside the requested period', () => {
    const rows = buildStatusReport(
      users,
      courses,
      [{ employeeUid: 'u1', courseId: 'c1', completedOn: '2026-03-01', expiresOn: '2027-03-01' }],
      [],
      { from: '2026-01-01', to: TODAY },
    )
    expect(rows[0]?.completedInRange).toBe('Yes')
  })
})

describe('the CSV is neutralised', () => {
  it('a cell that would execute in a spreadsheet is prefixed', () => {
    // A trainee's own name reaches this file and it is opened by the person who
    // manages them.
    expect(csvCell('=HYPERLINK("http://evil","click")')).toBe(
      '"\'=HYPERLINK(""http://evil"",""click"")"',
    )
    expect(csvCell('+1')).toBe('"\'+1"')
    expect(csvCell('-1')).toBe('"\'-1"')
    expect(csvCell('@x')).toBe('"\'@x"')
  })

  it('an ordinary value is merely quoted', () => {
    expect(csvCell('A Person')).toBe('"A Person"')
    expect(csvCell(null)).toBe('""')
  })

  it('the header row comes first and carries the visible labels', () => {
    const csv = toTrainingCsv([])
    expect(csv.split('\r\n')[0]).toContain('"Completed In Period"')
  })
})

// ── Runtime schema options ───────────────────────────────────────────────────

describe('withCatalogueOptions', () => {
  it('turns a free-text reference into a closed choice', () => {
    const rendered = withCatalogueOptions(SESSION_SCHEMA, { courseId: ['c1', 'c2'] })
    const field = rendered.fields.find((f) => f.key === 'courseId')
    expect(field?.type).toBe('select')
    expect(field?.options).toEqual(['c1', 'c2'])
  })

  it('names the keys that take several values at once', () => {
    const rendered = withCatalogueOptions(
      ASSIGNMENT_SCHEMA,
      { employeeUids: ['u1', 'u2'] },
      ['employeeUids'],
    )
    expect(rendered.fields.find((f) => f.key === 'employeeUids')?.type).toBe('multiselect')
  })

  it('leaves the field as text when there is nothing to offer', () => {
    // Day one: an org with an empty catalogue can still record the certifications
    // its staff already hold, instead of meeting a dropdown with no entries.
    const rendered = withCatalogueOptions(SESSION_SCHEMA, { courseId: [] })
    expect(rendered.fields.find((f) => f.key === 'courseId')?.type).toBe('text')
  })

  it('never touches the stored schema', () => {
    withCatalogueOptions(SESSION_SCHEMA, { courseId: ['c1'] })
    expect(SESSION_SCHEMA.fields.find((f) => f.key === 'courseId')?.type).toBe('text')
  })
})
