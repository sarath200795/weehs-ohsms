import { describe, expect, it } from 'vitest'
import {
  ACTION_DUE_SOON_DAYS,
  ACTION_SEVERELY_OVERDUE_DAYS,
  STATUS_REFUSAL_MESSAGES,
  actionBucket,
  daysOverdue,
  escalationLevel,
  groupActionsBySource,
  refuseStatusChange,
  sortActionsForTracker,
  summariseActions,
  type Action,
  type ActionOrigin,
} from './action'

const TODAY = '2026-08-17'

const act = (over: Partial<Action> = {}): Action => ({
  id: 'act_1',
  kind: 'corrective',
  title: 'Replace the guard',
  description: '',
  ownerUid: null,
  ownerName: 'R. Patel',
  dueDate: null,
  status: 'open',
  closedAt: null,
  closedBy: null,
  ...over,
})

const origin = (over: Partial<ActionOrigin> = {}): ActionOrigin => ({
  source: 'incident',
  docId: 'inc_1',
  reference: 'INC-BLR001-2026-004',
  siteId: 'BLR001',
  region: 'North',
  entity: 'COCO',
  ...over,
})

describe('actionBucket', () => {
  it('calls a completed action done regardless of its date', () => {
    expect(actionBucket(act({ status: 'done', dueDate: '2020-01-01' }), TODAY)).toBe('done')
  })

  it('separates severely overdue from merely overdue', () => {
    // A month late is a different conversation from a day late, and a tracker that shows
    // them identically invites the same shrug for both.
    expect(actionBucket(act({ dueDate: '2026-08-16' }), TODAY)).toBe('overdue')
    expect(actionBucket(act({ dueDate: '2026-06-01' }), TODAY)).toBe('severely_overdue')
  })

  it('treats due today as due soon, not overdue', () => {
    // Today is the deadline, not a miss. Marking it overdue would report a failure on the
    // morning of the day the work is actually due.
    expect(actionBucket(act({ dueDate: TODAY }), TODAY)).toBe('due_soon')
  })

  it('draws the overdue boundary at yesterday', () => {
    expect(actionBucket(act({ dueDate: '2026-08-16' }), TODAY)).toBe('overdue')
  })

  it('draws the due-soon boundary exactly at the window', () => {
    const edge = '2026-08-24' // TODAY + 7
    expect(actionBucket(act({ dueDate: edge }), TODAY)).toBe('due_soon')
    expect(actionBucket(act({ dueDate: '2026-08-25' }), TODAY)).toBe('scheduled')
  })

  it('draws the severely-overdue boundary just past the threshold', () => {
    expect(ACTION_SEVERELY_OVERDUE_DAYS).toBe(30)
    expect(actionBucket(act({ dueDate: '2026-07-18' }), TODAY)).toBe('overdue') // 30 days late
    expect(actionBucket(act({ dueDate: '2026-07-17' }), TODAY)).toBe('severely_overdue') // 31
  })

  it('gives an undated action its own bucket rather than hiding it in scheduled', () => {
    // An action with no due date can never become overdue, so it never escalates. Folded
    // into scheduled work it is invisible forever — a blind spot rather than a category.
    expect(actionBucket(act({ dueDate: null }), TODAY)).toBe('undated')
  })

  it('reports an unparseable date as undated, not scheduled', () => {
    // Values reach this from Firestore, forms and CSV. Calling a broken date "scheduled"
    // would report a problem as on-time.
    expect(actionBucket(act({ dueDate: 'next Tuesday' as never }), TODAY)).toBe('undated')
    expect(actionBucket(act({ dueDate: '2026-02-30' as never }), TODAY)).toBe('undated')
  })
})

describe('daysOverdue', () => {
  it('counts days late as a positive number', () => {
    expect(daysOverdue(act({ dueDate: '2026-08-10' }), TODAY)).toBe(7)
  })

  it('is null when the action is not late', () => {
    expect(daysOverdue(act({ dueDate: '2026-09-01' }), TODAY)).toBeNull()
    expect(daysOverdue(act({ dueDate: TODAY }), TODAY)).toBeNull()
  })

  it('is null for a completed or undated action', () => {
    expect(daysOverdue(act({ status: 'done', dueDate: '2020-01-01' }), TODAY)).toBeNull()
    expect(daysOverdue(act({ dueDate: null }), TODAY)).toBeNull()
  })
})

describe('escalationLevel', () => {
  it('escalates nothing that is not yet late', () => {
    expect(escalationLevel(act({ dueDate: '2026-09-01' }), TODAY)).toBe('none')
    expect(escalationLevel(act({ dueDate: null }), TODAY)).toBe('none')
  })

  it('stays with the owner for the first week', () => {
    expect(escalationLevel(act({ dueDate: '2026-08-16' }), TODAY)).toBe('owner')
    expect(escalationLevel(act({ dueDate: '2026-08-10' }), TODAY)).toBe('owner') // exactly 7
  })

  it('reaches a manager past a week', () => {
    expect(escalationLevel(act({ dueDate: '2026-08-09' }), TODAY)).toBe('manager') // 8 days
  })

  it('reaches senior management past a month', () => {
    expect(escalationLevel(act({ dueDate: '2026-07-17' }), TODAY)).toBe('senior') // 31 days
  })

  it('never escalates a completed action, however late it was', () => {
    expect(escalationLevel(act({ status: 'done', dueDate: '2020-01-01' }), TODAY)).toBe('none')
  })
})

describe('sortActionsForTracker', () => {
  it('puts the worst first and the undated last', () => {
    const sorted = sortActionsForTracker(
      [
        act({ id: 'a_scheduled', dueDate: '2026-12-01' }),
        act({ id: 'a_undated', dueDate: null }),
        act({ id: 'a_severe', dueDate: '2026-01-01' }),
        act({ id: 'a_done', status: 'done', dueDate: '2026-01-01' }),
        act({ id: 'a_overdue', dueDate: '2026-08-15' }),
        act({ id: 'a_soon', dueDate: '2026-08-20' }),
      ],
      TODAY,
    )

    expect(sorted.map((a) => a.id)).toEqual([
      'a_severe',
      'a_overdue',
      'a_soon',
      'a_scheduled',
      'a_undated',
      'a_done',
    ])
  })

  it('orders by due date within a bucket', () => {
    const sorted = sortActionsForTracker(
      [
        act({ id: 'later', dueDate: '2026-08-14' }),
        act({ id: 'earlier', dueDate: '2026-08-01' }),
      ],
      TODAY,
    )
    expect(sorted.map((a) => a.id)).toEqual(['earlier', 'later'])
  })

  it('is stable for ties, so the list cannot reorder under the reader', () => {
    // Without a deterministic tie-break, two actions sharing a bucket and a date can swap
    // between renders — which is how somebody clicks the row they were not aiming at.
    const input = [
      act({ id: 'b', dueDate: '2026-08-20' }),
      act({ id: 'a', dueDate: '2026-08-20' }),
      act({ id: 'c', dueDate: '2026-08-20' }),
    ]
    expect(sortActionsForTracker(input, TODAY).map((a) => a.id)).toEqual(['a', 'b', 'c'])
    expect(sortActionsForTracker([...input].reverse(), TODAY).map((a) => a.id)).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('does not mutate the input', () => {
    const input = [act({ id: 'z', dueDate: '2026-12-01' }), act({ id: 'a', dueDate: '2026-01-01' })]
    sortActionsForTracker(input, TODAY)
    expect(input.map((a) => a.id)).toEqual(['z', 'a'])
  })
})

describe('summariseActions', () => {
  it('folds severely overdue into the headline overdue count', () => {
    // "12 overdue" is the number a manager acts on. Splitting it into 9 and 3 buries it,
    // so the split stays available in byBucket instead.
    const summary = summariseActions(
      [
        act({ dueDate: '2026-01-01' }),
        act({ dueDate: '2026-08-15' }),
        act({ dueDate: '2026-08-20' }),
        act({ dueDate: null }),
        act({ status: 'done' }),
      ],
      TODAY,
    )

    expect(summary.overdue).toBe(2)
    expect(summary.byBucket.severely_overdue).toBe(1)
    expect(summary.byBucket.overdue).toBe(1)
    expect(summary.dueSoon).toBe(1)
    expect(summary.undated).toBe(1)
    expect(summary.done).toBe(1)
    expect(summary.open).toBe(4)
    expect(summary.total).toBe(5)
  })

  it('handles an empty tracker without special-casing', () => {
    const summary = summariseActions([], TODAY)
    expect(summary).toMatchObject({ total: 0, open: 0, overdue: 0, done: 0 })
  })
})

describe('refuseStatusChange', () => {
  it('allows ordinary progress', () => {
    expect(refuseStatusChange(act({ status: 'open' }), 'in_progress', null)).toBeNull()
    expect(refuseStatusChange(act({ status: 'in_progress' }), 'done', null)).toBeNull()
  })

  it('refuses an action it cannot find rather than guessing', () => {
    // The entire reason `id` is required. A positional fallback here is how a tracker marks
    // the wrong corrective action closed.
    expect(refuseStatusChange(undefined, 'done', null)).toBe('unknown_action')
  })

  it('refuses a no-op so the caller can tell nothing happened', () => {
    expect(refuseStatusChange(act({ status: 'open' }), 'open', null)).toBe('already_in_status')
  })

  it('refuses reopening without a reason', () => {
    expect(refuseStatusChange(act({ status: 'done' }), 'open', null)).toBe('reopen_needs_reason')
    expect(refuseStatusChange(act({ status: 'done' }), 'open', '   ')).toBe('reopen_needs_reason')
  })

  it('allows reopening with a reason', () => {
    expect(refuseStatusChange(act({ status: 'done' }), 'open', 'Guard came loose again')).toBeNull()
  })

  it('explains every refusal in words a user can act on', () => {
    for (const message of Object.values(STATUS_REFUSAL_MESSAGES)) {
      expect(message.length).toBeGreaterThan(30)
    }
  })
})

describe('groupActionsBySource', () => {
  it('groups by originating module', () => {
    const grouped = groupActionsBySource([
      { origin: origin({ source: 'incident' }) },
      { origin: origin({ source: 'audit_finding' }) },
      { origin: origin({ source: 'incident' }) },
    ])

    expect(grouped.get('incident')).toHaveLength(2)
    expect(grouped.get('audit_finding')).toHaveLength(1)
    expect(grouped.get('drill')).toBeUndefined()
  })

  it('returns an empty map for no actions', () => {
    expect(groupActionsBySource([]).size).toBe(0)
  })
})

describe('the thresholds are named, not scattered', () => {
  it('exposes both windows so the UI and the escalation agree', () => {
    // Two copies of "7" in two files is how a tracker ends up saying "due within 7 days"
    // while escalating at 14.
    expect(ACTION_DUE_SOON_DAYS).toBe(7)
    expect(ACTION_SEVERELY_OVERDUE_DAYS).toBe(30)
  })
})
