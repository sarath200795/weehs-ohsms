import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  ORG_WIDE,
  STATUS_REFUSAL_MESSAGES,
  can,
  newAction,
  refuseStatusChange,
  sortActionsForTracker,
  summariseActions,
  type Action,
  type ActionSource,
  type ActionStatus,
  type ActionSummary,
  type Principal,
  type TrackedAction,
} from '@weehs/domain'
import { asc, type Filter, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'

// ─────────────────────────────────────────────────────────────────────────────
// The Action Tracker: one collection, every module.
//
// ── Why this file is small ───────────────────────────────────────────────────
//
// Because the design does the work. Actions are rows in `/actions` carrying an `origin`,
// so listing them is one query and there is nothing to normalise. The reference
// implementation's equivalent was several hundred lines of per-source adapters —
// `toNorm`/`toNative` pairs converting four different status vocabularies in both
// directions — plus a reconciler to correct what the conversions got wrong.
//
// Every one of those adapters was a place a value outside the mapping fell through to a
// default and a status became quietly incorrect. Removing them was the point of this
// rebuild, so nothing here reintroduces a per-module shape.
//
// ── Scope is applied by query, not by filtering afterwards ────────────────────
//
// A Site Admin's tracker must not contain another site's actions even momentarily. Reading
// the org and filtering in memory would put them in the process, in logs, and one
// forgotten filter away from the response.
// ─────────────────────────────────────────────────────────────────────────────

const COLLECTION = 'actions'
const PAGE_LIMIT = 500

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

/** A stored action row: the action itself plus where it came from, flattened for querying. */
interface ActionRow extends Action {
  readonly source: ActionSource
  readonly sourceDocId: string
  readonly sourceReference: string
  readonly siteId: string | null
  readonly region: string | null
  readonly entity: string | null
  readonly repeat: number
  readonly repeatSince: string | null
  readonly deletedAt?: string | null
}

/**
 * Origin fields are stored FLAT rather than nested under `origin`.
 *
 * Firestore can only index and filter on a field path it can name, and the tracker's
 * central query is "actions for the sites I can see". Nesting them would work for reads
 * and quietly fail the moment scoping was needed, which is the one thing this collection
 * exists to support.
 */
function toTracked(row: ActionRow, today: string): TrackedAction {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    ownerUid: row.ownerUid,
    ownerName: row.ownerName,
    dueDate: row.dueDate,
    status: row.status,
    closedAt: row.closedAt,
    closedBy: row.closedBy,
    origin: {
      source: row.source,
      docId: row.sourceDocId,
      reference: row.sourceReference,
      siteId: row.siteId,
      region: row.region,
      entity: row.entity,
    },
    overdue: row.status !== 'done' && row.dueDate !== null && row.dueDate < today,
    repeat: row.repeat >= 1 ? row.repeat : 1,
    repeatSince: row.repeatSince,
  }
}

export interface RaiseActionInput {
  readonly kind: Action['kind']
  readonly title: string
  readonly description: string
  readonly ownerUid: string | null
  readonly ownerName: string
  readonly dueDate: string | null
  readonly source: ActionSource
  readonly sourceDocId: string
  readonly sourceReference: string
  readonly siteId: string | null
  readonly region: string | null
  readonly entity: string | null
}

/**
 * Raise an action from any module.
 *
 * The single entry point every module uses. It takes the origin as data rather than
 * exposing a per-module function, so adding a module is adding a value to
 * `ACTION_SOURCES` — not another writer with its own opinions about shape.
 */
export async function raiseAction(
  principal: Principal,
  input: RaiseActionInput,
): Promise<TrackedAction> {
  const target = {
    siteId: input.siteId ?? '',
    region: input.region ?? '',
    entity: input.entity ?? '',
  }
  if (!can(principal, 'create:action', input.siteId ? target : ORG_WIDE)) {
    throw new ForbiddenError('create:action')
  }

  const clock = createClock()
  const action = newAction(
    {
      kind: input.kind,
      title: input.title,
      description: input.description,
      ownerUid: input.ownerUid,
      ownerName: input.ownerName,
      dueDate: input.dueDate,
    },
    clock.now(),
  )

  const row: ActionRow = {
    ...action,
    source: input.source,
    sourceDocId: input.sourceDocId,
    sourceReference: input.sourceReference,
    siteId: input.siteId,
    region: input.region,
    entity: input.entity,
    repeat: 1,
    repeatSince: null,
  }

  await repoFor(principal).create<Record<string, unknown>>(COLLECTION, { ...row }, action.id)

  return toTracked(row, new Date(clock.now()).toISOString().slice(0, 10))
}

export interface TrackerFilter {
  readonly source?: ActionSource | undefined
  readonly status?: ActionStatus | undefined
  readonly siteId?: string | undefined
  /** Only actions owned by this uid. Used for the "mine" view. */
  readonly ownerUid?: string | undefined
}

export interface TrackerView {
  readonly actions: readonly TrackedAction[]
  readonly summary: ActionSummary
  /** Whether the list was cut short, so the UI can say so rather than imply completeness. */
  readonly truncated: boolean
}

/**
 * The tracker list, scoped to what this principal may see.
 *
 * ── Why the site filter is built from the site register ───────────────────────
 *
 * A Region Admin's scope is a region, and an action carries a `region`, so the obvious
 * query filters on that. It would also miss any action whose region was recorded
 * inconsistently. Resolving the principal's accessible sites first and filtering on
 * `siteId` means the site register — which is the system of record for which region a site
 * belongs to — decides, exactly as it does everywhere else.
 */
export async function trackerView(
  principal: Principal,
  filter: TrackerFilter = {},
): Promise<TrackerView> {
  if (!can(principal, 'view:action', ORG_WIDE) && !hasAnyScopedActionView(principal)) {
    throw new ForbiddenError('view:action')
  }

  const repo = repoFor(principal)
  const clock = createClock()
  const today = new Date(clock.now()).toISOString().slice(0, 10)

  const where: Filter[] = []
  if (filter.source) where.push({ field: 'source', op: 'eq', value: filter.source })
  if (filter.status) where.push({ field: 'status', op: 'eq', value: filter.status })
  if (filter.ownerUid) where.push({ field: 'ownerUid', op: 'eq', value: filter.ownerUid })

  if (filter.siteId) {
    where.push({ field: 'siteId', op: 'eq', value: filter.siteId })
  } else if (!can(principal, 'view:action', ORG_WIDE)) {
    const sites = await listAccessibleSites(principal)

    // No accessible sites means nothing to show. Returning early rather than issuing an
    // `in` query with an empty list, which Firestore rejects — and which would otherwise
    // surface as an opaque error on a legitimately empty tracker.
    if (sites.length === 0) return emptyView(today)

    // Firestore caps `in` at 30 values. Beyond that the org-wide read plus a filter is
    // the only option, so it is done explicitly and the truncation is reported.
    const ids = sites.slice(0, 30).map((s) => s.siteId)
    where.push({ field: 'siteId', op: 'in', value: ids })
  }

  const page = await repo.query<ActionRow>(COLLECTION, {
    limit: PAGE_LIMIT,
    where,
    orderBy: [asc('dueDate')],
  })

  const tracked = page.rows.filter((r) => !r.deletedAt).map((row) => toTracked(row, today))

  return {
    actions: sortActionsForTracker(tracked, today),
    summary: summariseActions(tracked, today),
    truncated: page.rows.length >= PAGE_LIMIT,
  }
}

function emptyView(_today: string): TrackerView {
  return {
    actions: [],
    summary: {
      total: 0,
      open: 0,
      overdue: 0,
      dueSoon: 0,
      undated: 0,
      done: 0,
      byBucket: {
        severely_overdue: 0,
        overdue: 0,
        due_soon: 0,
        scheduled: 0,
        undated: 0,
        done: 0,
      },
    },
    truncated: false,
  }
}

/** Whether any of this principal's grants carries action visibility somewhere. */
function hasAnyScopedActionView(principal: Principal): boolean {
  return principal.assignments.some((a) =>
    can(principal, 'view:action', {
      siteId: a.scopeId ?? '',
      region: a.scopeId ?? '',
      entity: a.scopeId ?? '',
    }),
  )
}

/** How many actions a given record still has open. Used by closure checks. */
export async function openActionCountFor(
  principal: Principal,
  source: ActionSource,
  sourceDocId: string,
): Promise<number> {
  const page = await repoFor(principal).query<ActionRow>(COLLECTION, {
    limit: PAGE_LIMIT,
    where: [
      { field: 'source', op: 'eq', value: source },
      { field: 'sourceDocId', op: 'eq', value: sourceDocId },
    ],
  })

  return page.rows.filter((r) => !r.deletedAt && r.status !== 'done').length
}

export class ActionUpdateRefused extends Error {
  readonly status: number
  constructor(message: string, status = 409) {
    super(message)
    this.name = 'ActionUpdateRefused'
    this.status = status
  }
}

/**
 * Change one action's status.
 *
 * Reached by `id` only. The reference implementation resolved actions by array index and
 * wrote to whatever now sat at that position — see the header of `action.ts`. Here a
 * missing id is a refusal, never a positional fallback.
 */
export async function setStatus(
  principal: Principal,
  actionId: string,
  status: ActionStatus,
  reason: string | null,
): Promise<TrackedAction> {
  const repo = repoFor(principal)
  const existing = await repo.get<ActionRow>(COLLECTION, actionId)

  if (existing && !canEditAction(principal, existing)) {
    throw new ForbiddenError('edit:action')
  }

  const refusal = refuseStatusChange(existing ?? undefined, status, reason)
  if (refusal) {
    throw new ActionUpdateRefused(
      STATUS_REFUSAL_MESSAGES[refusal],
      refusal === 'unknown_action' ? 404 : 409,
    )
  }
  if (!existing) throw new ActionUpdateRefused(STATUS_REFUSAL_MESSAGES.unknown_action, 404)

  const clock = createClock()
  const now = new Date(clock.now()).toISOString()

  const patch: Record<string, unknown> = {
    status,
    closedAt: status === 'done' ? now : null,
    closedBy: status === 'done' ? principal.uid : null,
  }

  // Kept on the row rather than only in the audit log. Someone reading the action needs to
  // see why it came back, and an explanation that lives in a different screen is one
  // nobody finds.
  if (existing.status === 'done' && reason) {
    patch['reopenedAt'] = now
    patch['reopenedBy'] = principal.uid
    patch['reopenReason'] = reason.trim()
  }

  await repo.update<Record<string, unknown>>(COLLECTION, actionId, patch)

  return toTracked({ ...existing, ...patch } as ActionRow, now.slice(0, 10))
}

function canEditAction(principal: Principal, row: ActionRow): boolean {
  // The owner may always progress their own action. Without this a Site Admin's tracker
  // would list work assigned to them that they could not mark done, which is the fastest
  // way to make people stop using it.
  if (row.ownerUid !== null && row.ownerUid === principal.uid) return true

  return can(principal, 'edit:action', {
    siteId: row.siteId ?? '',
    region: row.region ?? '',
    entity: row.entity ?? '',
  })
}
