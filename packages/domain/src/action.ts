// ─────────────────────────────────────────────────────────────────────────────
// Corrective / preventive actions — the one CAPA shape for every module.
//
// ── The bug this file exists to prevent ──────────────────────────────────────
//
// In the reference implementation, actions lived embedded in each module's own
// documents in different shapes with different status vocabularies, and the
// central tracker reconciled them with per-source adapters. Two of those sources
// had no stable identifier for a row, so the tracker used the ARRAY INDEX as the
// handle. From src/modules/actions/lib/sources.js:
//
//     // Drill CAPA rows carry no stable id — index within the array is the handle.
//     extract: (d) => (d.capa || []).map((c, i) => ({ actionId: i, ... }))
//
// and the write:
//
//     const capa = (snap.data().capa || []).map((c, i) =>
//       i === action.actionId ? { ...c, status: native } : c)
//
// Between the tracker's read and its write, any insertion or deletion shifts
// every later index. Two users acting at once do the same. The write then lands
// on the WRONG action — in a CAPA tracker, an open corrective action silently
// marked closed. That is the worst failure this system can have, because the
// entire purpose of the tracker is that nothing outstanding is missed.
//
// The reference's own crypto layer had already learned this lesson on the same
// data: crypto/policy.js binds AAD to `capa[].owner` rather than `capa[3].owner`
// precisely so that "reordering the array, inserting at the front, or deleting
// an entry leaves the rest readable", noting that binding a concrete index
// "would make a drag-to-reorder into silent data loss". The encryption was made
// reorder-safe; the tracker's identity handling was not.
//
// So `id` here is required and non-optional. There is no code path that can
// create an action without one, and no adapter needs to invent a handle.
// ─────────────────────────────────────────────────────────────────────────────

import type { CalendarDate, Instant } from './base'
import { daysUntil, newId } from './base'

/**
 * One normalized status vocabulary.
 *
 * The reference had at least four in play — `closed`/`Closed`/`done`, and
 * `in_progress`/`In Progress` — each source adapter converting in both
 * directions via `toNorm`/`toNative`. Every such pair is a place where a value
 * outside the mapping falls through to a default and a status is quietly wrong.
 */
export const ACTION_STATUSES = ['open', 'in_progress', 'done'] as const
export type ActionStatus = (typeof ACTION_STATUSES)[number]

export const ACTION_KINDS = ['corrective', 'preventive'] as const
export type ActionKind = (typeof ACTION_KINDS)[number]

/** Modules that can raise an action. Extend here, not in an adapter. */
export const ACTION_SOURCES = [
  'incident',
  'illness',
  'equipment',
  'drill',
  'committee',
  'risk',
  'audit_finding',
  'cctv',
] as const
export type ActionSource = (typeof ACTION_SOURCES)[number]

export interface Action {
  /** Required. See the header — never an array index, never derived. */
  readonly id: string
  readonly kind: ActionKind
  readonly title: string
  readonly description: string
  /** uid where known; a free-text name is kept separately for external owners. */
  readonly ownerUid: string | null
  readonly ownerName: string
  readonly dueDate: CalendarDate | null
  readonly status: ActionStatus
  readonly closedAt: Instant | null
  readonly closedBy: string | null
}

/**
 * Where an action came from, carried on the normalized row.
 *
 * `region`/`entity`/`siteId` are retained even though the Objectives module that
 * originally motivated them is out of scope: rolling actions up by site or
 * region is what makes the tracker useful to a manager, and Analytics needs it.
 */
export interface ActionOrigin {
  readonly source: ActionSource
  readonly docId: string
  readonly reference: string
  readonly siteId: string | null
  readonly region: string | null
  readonly entity: string | null
}

/** An action plus its provenance — what the tracker lists. */
export interface TrackedAction extends Action {
  readonly origin: ActionOrigin
  readonly overdue: boolean
  /**
   * How many times the originating check has failed. A fault on its third
   * occurrence is not the same problem as one found today; without this the
   * tracker shows them identically. Always ≥ 1 so no caller special-cases it.
   */
  readonly repeat: number
  readonly repeatSince: CalendarDate | null
}

export function newAction(
  input: Omit<Action, 'id' | 'status' | 'closedAt' | 'closedBy'> &
    Partial<Pick<Action, 'status'>>,
  now: number,
): Action {
  return {
    id: newId('act', now),
    status: input.status ?? 'open',
    closedAt: null,
    closedBy: null,
    kind: input.kind,
    title: input.title,
    description: input.description,
    ownerUid: input.ownerUid,
    ownerName: input.ownerName,
    dueDate: input.dueDate,
  }
}

/**
 * Overdue is computed, never stored.
 *
 * A stored flag needs a scheduled job to keep it true, and the day it fails to
 * run the tracker reports everything as on time. Comparing dates costs nothing.
 */
export function isOverdue(
  action: Pick<Action, 'status' | 'dueDate'>,
  today: CalendarDate,
): boolean {
  return action.status !== 'done' && action.dueDate !== null && action.dueDate < today
}

/**
 * Apply a status change, returning a new array.
 *
 * Matching is by `id` only. If the id is absent the array is returned unchanged
 * rather than falling back to a positional guess — a no-op that a caller can
 * detect and report is recoverable; a write to the wrong row is not.
 */
export function setActionStatus(
  actions: readonly Action[],
  actionId: string,
  status: ActionStatus,
  by: string,
  now: Instant,
): readonly Action[] {
  return actions.map((a) =>
    a.id === actionId
      ? {
          ...a,
          status,
          closedAt: status === 'done' ? now : null,
          closedBy: status === 'done' ? by : null,
        }
      : a,
  )
}

// ── The tracker view ─────────────────────────────────────────────────────────
//
// Everything below turns a flat list of actions into the thing a manager opens on a
// Monday morning: what is late, how late, and whose problem it is.
//
// ── Why actions live in ONE collection ────────────────────────────────────────
//
// Not embedded in the records that raise them. Two reasons, and the second is the
// one that settles it:
//
//   · "Show me everything overdue across the org" is the tracker's whole purpose, and
//     against embedded arrays that means reading every incident, every drill and every
//     audit to filter in memory. The reference implementation did exactly that and
//     needed a nightly reconciler to stay honest.
//
//   · Embedding is what created the array-index bug described at the top of this file.
//     A row in a collection has a real identifier because it has to; a row in an array
//     only has one if somebody remembers to give it one.
//
// So a module raises an action by writing a row with an `origin`, and the tracker reads
// one collection. There are no per-source adapters, no status translation, and nothing
// to reconcile.

/** Days before the due date at which an action starts being called out. */
export const ACTION_DUE_SOON_DAYS = 7

/** Days overdue at which an action is treated as a serious failure, not a slip. */
export const ACTION_SEVERELY_OVERDUE_DAYS = 30

export const ACTION_BUCKETS = [
  'severely_overdue',
  'overdue',
  'due_soon',
  'scheduled',
  'undated',
  'done',
] as const

export type ActionBucket = (typeof ACTION_BUCKETS)[number]

export const BUCKET_LABELS: Readonly<Record<ActionBucket, string>> = {
  severely_overdue: `Overdue by more than ${ACTION_SEVERELY_OVERDUE_DAYS} days`,
  overdue: 'Overdue',
  due_soon: `Due within ${ACTION_DUE_SOON_DAYS} days`,
  scheduled: 'Scheduled',
  undated: 'No due date',
  done: 'Completed',
}

/**
 * Which bucket an action belongs in today.
 *
 * `undated` is a bucket rather than being folded into `scheduled`, because an action with
 * no due date can never become overdue and so never appears in any escalation. Left mixed
 * in with scheduled work it is invisible indefinitely — the tracker's blind spot rather
 * than a category of work. Naming it is what makes it fixable.
 */
export function actionBucket(
  action: Pick<Action, 'status' | 'dueDate'>,
  today: unknown,
): ActionBucket {
  if (action.status === 'done') return 'done'
  if (action.dueDate === null) return 'undated'

  const remaining = daysUntil(action.dueDate, today)

  // An unparseable date is not treated as on-time. Reporting it as `scheduled` would
  // hide it in the same way `undated` used to; `undated` at least says something is
  // missing.
  if (remaining === null) return 'undated'

  if (remaining < -ACTION_SEVERELY_OVERDUE_DAYS) return 'severely_overdue'
  if (remaining < 0) return 'overdue'
  if (remaining <= ACTION_DUE_SOON_DAYS) return 'due_soon'
  return 'scheduled'
}

/** How many days late, or null when the action is not late. Positive means late. */
export function daysOverdue(
  action: Pick<Action, 'status' | 'dueDate'>,
  today: unknown,
): number | null {
  if (action.status === 'done' || action.dueDate === null) return null
  const remaining = daysUntil(action.dueDate, today)
  if (remaining === null || remaining >= 0) return null
  return -remaining
}

export const ESCALATION_LEVELS = ['none', 'owner', 'manager', 'senior'] as const
export type EscalationLevel = (typeof ESCALATION_LEVELS)[number]

/**
 * Who should be hearing about this action by now.
 *
 * Thresholds are deliberately coarse. A per-day ladder produces a notification every
 * morning, which is how people learn to filter the tracker's mail into a folder they
 * never open — at which point the escalation exists but does nothing.
 *
 * This returns a level rather than sending anything. Whether a notification goes out, and
 * to whom, belongs to the notification layer; deciding it here would put a delivery
 * decision inside a pure function and make it untestable in the only way that matters.
 */
export function escalationLevel(
  action: Pick<Action, 'status' | 'dueDate'>,
  today: unknown,
): EscalationLevel {
  const late = daysOverdue(action, today)
  if (late === null) return 'none'
  if (late > ACTION_SEVERELY_OVERDUE_DAYS) return 'senior'
  if (late > ACTION_DUE_SOON_DAYS) return 'manager'
  return 'owner'
}

const BUCKET_ORDER: Readonly<Record<ActionBucket, number>> = {
  severely_overdue: 0,
  overdue: 1,
  due_soon: 2,
  scheduled: 3,
  undated: 4,
  done: 5,
}

/**
 * Tracker order: worst first, then soonest, then a stable tie-break.
 *
 * The tie-break on `id` matters more than it looks. Without it, two actions sharing a
 * bucket and a due date can swap places between renders, and a list that reorders itself
 * while somebody is reading it is how the wrong row gets clicked.
 */
export function sortActionsForTracker<T extends Pick<Action, 'id' | 'status' | 'dueDate'>>(
  actions: readonly T[],
  today: unknown,
): T[] {
  return [...actions].sort((a, b) => {
    const byBucket = BUCKET_ORDER[actionBucket(a, today)] - BUCKET_ORDER[actionBucket(b, today)]
    if (byBucket !== 0) return byBucket

    // Nulls last within a bucket: an undated action has nothing to sort by, and putting
    // it first would push dated work down the page.
    if (a.dueDate === null && b.dueDate !== null) return 1
    if (b.dueDate === null && a.dueDate !== null) return -1
    if (a.dueDate !== null && b.dueDate !== null && a.dueDate !== b.dueDate) {
      return a.dueDate < b.dueDate ? -1 : 1
    }

    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

export interface ActionSummary {
  readonly total: number
  readonly open: number
  readonly overdue: number
  readonly dueSoon: number
  readonly undated: number
  readonly done: number
  readonly byBucket: Readonly<Record<ActionBucket, number>>
}

/**
 * Headline counts for the tracker.
 *
 * `overdue` folds `severely_overdue` in, because "12 overdue" is the number a manager
 * acts on and a split of 9 and 3 buries it. The split stays available in `byBucket` for
 * anyone who wants it.
 */
export function summariseActions(
  actions: readonly Pick<Action, 'status' | 'dueDate'>[],
  today: unknown,
): ActionSummary {
  const byBucket: Record<ActionBucket, number> = {
    severely_overdue: 0,
    overdue: 0,
    due_soon: 0,
    scheduled: 0,
    undated: 0,
    done: 0,
  }

  for (const action of actions) byBucket[actionBucket(action, today)] += 1

  return {
    total: actions.length,
    open: actions.length - byBucket.done,
    overdue: byBucket.severely_overdue + byBucket.overdue,
    dueSoon: byBucket.due_soon,
    undated: byBucket.undated,
    done: byBucket.done,
    byBucket,
  }
}

export const STATUS_REFUSALS = ['unknown_action', 'already_in_status', 'reopen_needs_reason'] as const
export type StatusRefusal = (typeof STATUS_REFUSALS)[number]

/**
 * Why this status change must not be applied, or null when it is fine.
 *
 * ── Why reopening needs a reason ──────────────────────────────────────────────
 *
 * Marking an action done is the organisation's record that the corrective work happened.
 * Reopening it says that record was wrong. An auditor reading a closed-then-reopened
 * action needs to know which — a control that failed, or a closure made too early — and
 * without a reason the trail shows a status that flickered and explains nothing.
 *
 * This mirrors `workflow.ts`, where a backward stage move also requires a reason. Same
 * principle, same shape, deliberately: two different rules for undoing progress would be
 * two things to learn.
 */
export function refuseStatusChange(
  action: Pick<Action, 'status'> | undefined,
  next: ActionStatus,
  reason: string | null,
): StatusRefusal | null {
  // Matching failed upstream. Returning a refusal rather than letting the caller fall
  // back to a positional guess is the whole point of the header above this file.
  if (!action) return 'unknown_action'

  if (action.status === next) return 'already_in_status'

  if (action.status === 'done' && (reason === null || reason.trim() === '')) {
    return 'reopen_needs_reason'
  }

  return null
}

export const STATUS_REFUSAL_MESSAGES: Readonly<Record<StatusRefusal, string>> = {
  unknown_action:
    'That action could not be found. Nothing was changed — it may have been closed or removed ' +
    'since this page was loaded.',
  already_in_status: 'That action is already in this status, so nothing was changed.',
  reopen_needs_reason:
    'Reopening a completed action needs a reason. The record currently says the corrective work ' +
    'was finished, and an auditor reading it later has to be able to tell whether the control ' +
    'failed or the closure was premature.',
}

/**
 * Group actions by where they came from.
 *
 * Useful because a site with fourteen overdue actions all raised by one audit is a
 * different problem from fourteen spread across every module, and the flat list cannot
 * show the difference.
 */
export function groupActionsBySource<T extends { readonly origin: ActionOrigin }>(
  actions: readonly T[],
): Map<ActionSource, T[]> {
  const out = new Map<ActionSource, T[]>()
  for (const action of actions) {
    out.set(action.origin.source, [...(out.get(action.origin.source) ?? []), action])
  }
  return out
}
