import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  DEFAULT_SCOPE_VOCABULARY,
  ORG_WIDE,
  accessibleSites,
  can,
  canCreateSite,
  canUpdateSite,
  isRelocation,
  validateSite,
  type FieldError,
  type Principal,
  type ScopeVocabulary,
  type Site,
  type SiteInput,
} from '@weehs/domain'
import { asc, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { ForbiddenError } from './session'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side site reads and writes.
//
// `import 'server-only'` makes an accidental client import a build error rather
// than a runtime one. Without it, importing this from a component that later gains
// 'use client' would bundle the Admin SDK — and its credentials path — into the
// browser bundle.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_LIMIT = 500

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

/**
 * Sites the caller may see.
 *
 * ── Why this filters in application code rather than in the query ────────────
 *
 * Region and entity are independent axes, so "sites I can reach" is a UNION of
 * predicates — region == mine OR entity == mine OR siteId == mine — and Firestore
 * has no OR across different fields in one query. The alternatives were one query
 * per axis merged client-side, or reading the site register and filtering it.
 *
 * The register is chosen because it is small and bounded: a site list is hundreds
 * of rows, not millions, and it is the one collection every screen needs anyway.
 * Filtering it in memory with `accessibleSites` also means the SAME function
 * decides visibility here and in the domain tests, rather than a query that
 * approximates it.
 *
 * This does not hold for record collections — incidents will run into the hundreds
 * of thousands — which is why those queries take an explicit accessible-site list
 * and fan out over it.
 */
export async function listAccessibleSites(principal: Principal): Promise<Site[]> {
  if (!can(principal, 'view:site', ORG_WIDE) && principal.assignments.length === 0) {
    throw new ForbiddenError('view:site')
  }

  const repo = repoFor(principal)
  const page = await repo.query<Site>('sites', {
    limit: PAGE_LIMIT,
    orderBy: [asc('code')],
  })

  // A site record carries its own id in siteId, so it is its own scope target.
  const visible = accessibleSites(
    principal,
    page.rows.map(asTarget),
  )
  const visibleIds = new Set(visible.map((v) => v.siteId))

  return page.rows.filter((s) => visibleIds.has(s.siteId))
}

/** Count of registered sites the caller can reach, and how many are mapped. */
export interface SiteStats {
  readonly total: number
  readonly located: number
  readonly byRegion: ReadonlyArray<{ readonly region: string; readonly count: number }>
  readonly byEntity: ReadonlyArray<{ readonly entity: string; readonly count: number }>
}

// ── Writes ───────────────────────────────────────────────────────────────────

export class ValidationFailed extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid site: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'ValidationFailed'
  }
}

export class SiteNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No site ${id}`)
    this.name = 'SiteNotFound'
  }
}

export class DuplicateSiteCode extends Error {
  readonly status = 409
  constructor(code: string) {
    super(`A site with code "${code}" already exists`)
    this.name = 'DuplicateSiteCode'
  }
}

const asTarget = (s: Pick<Site, 'siteId' | 'region' | 'entity'>) => ({
  siteId: s.siteId,
  region: s.region,
  entity: s.entity,
})

/**
 * Create a site.
 *
 * The site code is used as the document id. That makes the code the natural key —
 * a Region Admin cannot create two sites with the same code, and a duplicate
 * create fails rather than silently producing a second record with the same
 * human-facing reference. `create` (not `set`) is what makes it fail.
 */
export async function createSite(
  principal: Principal,
  input: Partial<SiteInput>,
  vocab: ScopeVocabulary = DEFAULT_SCOPE_VOCABULARY,
): Promise<{ id: string }> {
  const errors = validateSite(input, vocab)
  if (errors.length > 0) throw new ValidationFailed(errors)

  const draft = input as SiteInput
  const target = { siteId: draft.code, region: draft.region, entity: draft.entity }

  if (!canCreateSite(principal, target)) throw new ForbiddenError('create:site')

  const repo = repoFor(principal)
  const existing = await repo.get<Site>('sites', draft.code)
  if (existing) throw new DuplicateSiteCode(draft.code)

  await repo.create<SiteInput>('sites', { ...draft, siteId: draft.code }, draft.code)
  return { id: draft.code }
}

/**
 * Update a site.
 *
 * Authority is checked against BOTH the current placement and the proposed one —
 * see canUpdateSite. A Region Admin for North may edit North sites and nothing
 * else, and may not move a site across the boundary in either direction.
 */
export async function updateSite(
  principal: Principal,
  id: string,
  patch: Partial<SiteInput>,
  vocab: ScopeVocabulary = DEFAULT_SCOPE_VOCABULARY,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<Site>('sites', id)
  if (!current || current.deletedAt !== null) throw new SiteNotFound(id)

  // Validate the MERGED record, not the patch. Validating the patch alone would
  // let a partial edit pass while leaving the stored record invalid — e.g. a patch
  // that only changes `region` never gets its address checked, and a patch that
  // clears a field looks fine in isolation.
  const merged = { ...current, ...patch }
  const errors = validateSite(merged, vocab)
  if (errors.length > 0) throw new ValidationFailed(errors)

  const existingTarget = asTarget(current)
  const incomingTarget = asTarget(merged)

  if (!canUpdateSite(principal, existingTarget, incomingTarget)) {
    // The message distinguishes the two refusals, because they need different
    // actions: "you don't hold this site" versus "moving a site needs an Admin".
    throw new ForbiddenError(
      isRelocation(existingTarget, incomingTarget)
        ? `edit:site (moving a site between regions or entities requires authority over both ` +
            `${existingTarget.region}/${existingTarget.entity} and ` +
            `${incomingTarget.region}/${incomingTarget.entity})`
        : 'edit:site',
    )
  }

  // siteId is the site's own identity and must not drift from the document id.
  const { siteId: _ignored, ...safe } = patch
  await repo.update<Site>('sites', id, safe as Partial<Site>)
}

/** Retire a site. Records reference it forever, so this is a status change. */
export async function retireSite(principal: Principal, id: string): Promise<void> {
  await updateSite(principal, id, { status: 'inactive' })
}

export function summarise(sites: readonly Site[]): SiteStats {
  const tally = (key: 'region' | 'entity') => {
    const counts = new Map<string, number>()
    for (const site of sites) counts.set(site[key], (counts.get(site[key]) ?? 0) + 1)
    // Sorted by count then name so the order is stable across renders — an
    // unstable ordering in a dashboard reads as data changing when it has not.
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }

  return {
    total: sites.length,
    located: sites.filter((s) => s.location !== null).length,
    byRegion: tally('region').map(({ name, count }) => ({ region: name, count })),
    byEntity: tally('entity').map(({ name, count }) => ({ entity: name, count })),
  }
}
