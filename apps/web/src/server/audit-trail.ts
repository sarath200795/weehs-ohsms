import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  AUDIT_LOG_COLLECTION,
  ORG_WIDE,
  auditCoverage,
  auditTypeOptions,
  can,
  filterAuditEvents,
  isAuditFilterActive,
  normaliseAuditEntry,
  sortAuditEvents,
  visibleAuditEvents,
  type AuditCoverage,
  type AuditEvent,
  type AuditFilter,
  type AuditTypeOption,
  type Principal,
} from '@weehs/domain'
import { desc, eq, gte, type Filter, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { listMembers } from './members'
import { ForbiddenError } from './session'

// ─────────────────────────────────────────────────────────────────────────────
// Reading the audit trail.
//
// ── This file has no writer, and that is the feature ─────────────────────────
//
// `/auditLog` is append-only: rules/20-org.rules denies create, update and
// delete to every client, and the only writer in the system is
// createAuditLog().append in packages/adapters-firebase. Nothing here adds a
// second path, not even for an Admin. An amendable trail is not evidence of
// anything, and the "just let an Admin fix a typo" affordance is precisely how
// that property is lost — once, quietly, in a hurry.
//
// ── Why the read fans out instead of filtering in memory ──────────────────────
//
// The read rule permits an Admin the whole trail, and permits a Region or Entity
// Admin the entries carrying their region or their entity. Those are two
// equality filters on two different fields, which Firestore cannot OR in one
// query, so a scoped read runs one query per scope and merges. Reading the
// collection and filtering afterwards would put another region's entries in this
// process and in its logs, one forgotten filter away from the response.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How many entries one page carries.
 *
 * Smaller than the tracker's 500 on purpose: an audit page renders every payload
 * field of every entry, and a caller reading it is scanning rather than
 * searching. What matters far more than the number is that reaching it is
 * REPORTED — see `auditCoverage` in packages/domain/src/audit-trail.ts.
 */
export const AUDIT_PAGE_LIMIT = 200

/**
 * How many scope queries one read will issue.
 *
 * A person normally administers one or two regions. Somebody holding more than
 * ten grants would otherwise turn a single page view into an unbounded fan-out,
 * so the fan-out stops — and says it stopped, through `partialScope`, rather
 * than returning a page that quietly omits the scopes it ran out of room for.
 */
const MAX_SCOPE_QUERIES = 10

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

export interface AuditTrailView {
  readonly events: readonly AuditEvent[]
  readonly coverage: AuditCoverage
  /** uid → the best name available. Absent uids are rendered as the uid itself. */
  readonly actorNames: Readonly<Record<string, string>>
  readonly typeOptions: readonly AuditTypeOption[]
  readonly pageLimit: number
}

/** The scopes this principal may read, expressed as the fields the rule tests. */
interface ScopeQuery {
  readonly field: 'region' | 'entity'
  readonly value: string
}

/**
 * Which slices of the trail this principal may read.
 *
 * Asked as a permission question per candidate scope rather than by inspecting
 * roles — there is no `hasRole()` and this is why. `can` with a target that names
 * only ONE axis answers precisely: `{ region: 'North', entity: '', siteId: '' }`
 * is covered by a region grant on North and by nothing else, because an entity or
 * site grant would have to match the empty string to cover it.
 */
function auditReadScopes(principal: Principal): readonly ScopeQuery[] {
  const scopes: ScopeQuery[] = []
  const seen = new Set<string>()

  for (const assignment of principal.assignments) {
    const value = assignment.scopeId
    if (value === null || value === '') continue

    for (const field of ['region', 'entity'] as const) {
      const target = {
        siteId: '',
        region: field === 'region' ? value : '',
        entity: field === 'entity' ? value : '',
      }
      const key = `${field}:${value}`
      if (seen.has(key)) continue
      if (!can(principal, 'view:audit_log', target)) continue
      seen.add(key)
      scopes.push({ field, value })
    }
  }

  return scopes
}

/**
 * One page of the trail, scoped and honest about what it left out.
 *
 * Authorised with `can(principal, 'view:audit_log', …)` at org scope first, then
 * per held scope. A Site Admin and an Employee hold the permission at no scope at
 * all — ADMIN_ONLY in rbac.ts excludes `audit_log` from both — so they are
 * refused here and by the Firestore rule, which is the arrangement worth having:
 * either check alone would do, and neither is relied on alone.
 */
export async function readAuditTrail(
  principal: Principal,
  filter: AuditFilter,
): Promise<AuditTrailView> {
  const orgWide = can(principal, 'view:audit_log', ORG_WIDE)
  const allScopes = orgWide ? [] : auditReadScopes(principal)

  if (!orgWide && allScopes.length === 0) throw new ForbiddenError('view:audit_log')

  const scopes = allScopes.slice(0, MAX_SCOPE_QUERIES)
  const repo = repoFor(principal)

  // Filters common to every branch of the fan-out. `at` is both the range field
  // and the sort field, which is the only arrangement Firestore accepts — see
  // validateInequalityOrdering in the query translator.
  const common: Filter[] = []
  if (filter.type !== null) common.push(eq('type', filter.type))
  if (filter.since !== null) common.push(gte('at', filter.since))

  const branches: ReadonlyArray<readonly Filter[]> = orgWide
    ? [common]
    : scopes.map((scope) => [eq(scope.field, scope.value), ...common])

  const pages = await Promise.all(
    branches.map((where) =>
      repo.query<Record<string, unknown>>(AUDIT_LOG_COLLECTION, {
        limit: AUDIT_PAGE_LIMIT,
        where,
        orderBy: [desc('at')],
        // ── Not a mistake, and not a widening ────────────────────────────────
        //
        // The repository excludes soft-deleted rows by default, which it does by
        // adding `deletedAt == null`. Audit entries do not carry a `deletedAt`
        // field at all — the writer sets exactly eight fields and that is not one
        // of them — and Firestore's equality on null matches a field that is
        // present and null, never one that is absent. Left at the default this
        // query would return ZERO rows, for every caller, forever, and read as
        // "nothing has ever happened here".
        //
        // Nothing is being un-hidden by this flag: soft deletion cannot reach
        // this collection, because deletion cannot reach this collection.
        includeDeleted: true,
      }),
    ),
  )

  // Deduplicated by id: an entry carrying both a region and an entity the caller
  // administers comes back from two branches, and showing it twice would make the
  // trail look like the action happened twice.
  const byId = new Map<string, AuditEvent>()
  for (const page of pages) {
    for (const row of page.rows) {
      const event = normaliseAuditEntry(row)
      if (event.id !== '') byId.set(event.id, event)
    }
  }

  // Both passes are deliberate belt and braces over the query: the filter pass
  // guards the merged page, which no single query saw, and the visibility pass
  // re-decides scope from each entry's own placement rather than trusting that
  // the branch that fetched it was built correctly.
  const matched = filterAuditEvents([...byId.values()], filter)
  const permitted = visibleAuditEvents(principal, matched)
  const sorted = sortAuditEvents(permitted)
  const events = sorted.slice(0, AUDIT_PAGE_LIMIT)

  return {
    events,
    coverage: auditCoverage({
      returned: events.length,
      pageLimit: AUDIT_PAGE_LIMIT,
      // A merge that overflowed the page is as much a truncation as a query that
      // hit its limit, and the entries it dropped are the OLDEST — the ones a
      // reader scrolling for context is most likely to be looking for.
      hasMore: pages.some((p) => p.hasMore) || sorted.length > AUDIT_PAGE_LIMIT,
      filtered: isAuditFilterActive(filter),
      scoped: !orgWide,
      partialScope: allScopes.length > scopes.length,
    }),
    actorNames: await resolveActorNames(principal, events),
    typeOptions: auditTypeOptions(events),
    pageLimit: AUDIT_PAGE_LIMIT,
  }
}

/**
 * uid → display name, for the actors on this page.
 *
 * "Who did this" is the first question asked of an audit trail and a raw uid does
 * not answer it. The directory read is best-effort: a name that cannot be
 * resolved — a member since removed, or one outside the reader's slice of the
 * directory — leaves the uid on screen, which is still a true answer. A failure
 * here must never take the trail down with it; the uid is the record, the name is
 * a convenience.
 */
async function resolveActorNames(
  principal: Principal,
  events: readonly AuditEvent[],
): Promise<Readonly<Record<string, string>>> {
  const uids = new Set(events.map((e) => e.actorUid).filter((uid) => uid !== ''))
  if (uids.size === 0) return {}

  try {
    const members = await listMembers(principal)
    const names: Record<string, string> = {}
    for (const member of members) {
      if (!uids.has(member.uid)) continue
      const name = member.displayName.trim() || member.email.trim()
      if (name !== '') names[member.uid] = name
    }
    return names
  } catch {
    return {}
  }
}
