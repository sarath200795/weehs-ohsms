// ─────────────────────────────────────────────────────────────────────────────
// Sites — the system of record for where everything else happens.
//
// Every scope decision in the platform resolves through this collection: a
// Region Admin's reach is "sites whose region is mine", an Entity Admin's is
// "sites whose entity is mine". So a site's region and entity are not
// descriptive metadata, they are authorization inputs, and a wrong value here
// silently widens or narrows somebody's access.
//
// ── Why region and entity are strings, not unions ────────────────────────────
//
// The reference hardcoded them:
//
//     export const REGIONS = ['North', 'South', 'East', 'West']
//     export const ENTITIES = ['COCO','FOCO','FOFO','Marketplace','Fitso','EBO','Pilate']
//
// Those are one company's vocabulary — a franchise/company-owned split and an
// Indian four-region layout. In a multi-tenant platform they have to be per-org
// configuration, because the next tenant has three regions and calls its business
// units something else.
//
// The cost is that TypeScript cannot check them, so they are validated at runtime
// against the org's configured lists instead (see `validateSite`). That validation
// is not optional politeness: an unrecognised region produces a site no Region
// Admin can reach, which presents as "my records have disappeared".
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument } from './base'
import { can, type Principal, type RecordTarget } from './rbac'

export type Region = string
export type Entity = string

/**
 * The org's configured scope vocabulary, held in Organization Settings.
 *
 * Seeded from the reference's values so an existing deployment's data keeps
 * meaning what it meant, but editable per tenant.
 */
export interface ScopeVocabulary {
  readonly regions: readonly Region[]
  readonly entities: readonly Entity[]
  /**
   * Labels no longer offered as choices but still accepted on import.
   *
   * The reference needed this and the reason is worth preserving: equipment
   * arrived from a standalone system labelled 1P/2P/3P, which turned out to be
   * the same axis under different names. The mapping is deliberately approximate
   * — "1P is usually COCO but sometimes FOFO" — so it is only a starting value,
   * overwritten exactly when an asset is linked to its site. Rejecting the file
   * outright would have been worse than importing an approximate value that gets
   * corrected on link.
   */
  readonly legacyEntityAliases: Readonly<Record<string, Entity>>
}

export const DEFAULT_SCOPE_VOCABULARY: ScopeVocabulary = {
  regions: ['North', 'South', 'East', 'West'],
  entities: ['COCO', 'FOCO', 'FOFO', 'Marketplace', 'Fitso', 'EBO', 'Pilate'],
  legacyEntityAliases: { '1P': 'COCO', '2P': 'FOFO', '3P': 'Marketplace' },
}

/** Geographic pin. Null when a site has not been located yet. */
export interface GeoPoint {
  readonly lat: number
  readonly lng: number
}

export const SITE_STATUSES = ['active', 'inactive'] as const
export type SiteStatus = (typeof SITE_STATUSES)[number]

/**
 * A site.
 *
 * `siteId` on a site document is its OWN id. That looks redundant next to `id`,
 * and it is deliberate: every authorization helper — `canReach` in the rules,
 * `assignmentCovers` in the domain — reads `{siteId, region, entity}` off the
 * record. Giving a site the same shape means an Employee scoped to `site_a` can
 * view `site_a`'s own record through the identical code path, with no special
 * case for "the record that IS a site".
 */
export interface Site extends BaseDocument {
  /**
   * Narrowed from BaseDocument's `string | null`.
   *
   * On a site document this is the site's OWN id, so unlike every other record it
   * can never be null. Narrowing it here rather than null-checking at each use
   * puts the invariant in one place — and stops `siteId ?? id` fallbacks
   * spreading through callers that would silently produce an empty scope target.
   */
  readonly siteId: string

  /** Human-facing reference, unique within the org. */
  readonly code: string
  readonly name: string
  readonly region: Region
  readonly entity: Entity
  readonly address: string
  readonly location: GeoPoint | null
  /**
   * IANA timezone. Per-site rather than per-org because "overdue" is evaluated
   * against the site's local date, and a national chain spans zones.
   */
  readonly timeZone: string
  readonly status: SiteStatus
}

/** Fields a caller supplies; the rest are stamped by the repository. */
export type SiteInput = Omit<
  Site,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

// ── Validation ───────────────────────────────────────────────────────────────

export interface FieldError {
  readonly field: string
  readonly message: string
}

/** Normalise a possibly-legacy entity label. Unknown values pass through. */
export function normalizeEntity(raw: string, vocab: ScopeVocabulary): Entity {
  const trimmed = raw.trim()
  return vocab.legacyEntityAliases[trimmed] ?? trimmed
}

/**
 * India spans roughly 68–98°E and 6–37°N, but this validates only the
 * mathematical range. A tighter box would reject a legitimate site the day the
 * platform signs a tenant outside it, and "your site is not in India" is not a
 * judgement a data-validation function should be making.
 */
export function isValidGeoPoint(point: GeoPoint): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lng >= -180 &&
    point.lng <= 180
  )
}

export function validateSite(input: Partial<SiteInput>, vocab: ScopeVocabulary): FieldError[] {
  const errors: FieldError[] = []

  const req = (field: keyof SiteInput, label: string) => {
    const value = input[field]
    if (typeof value !== 'string' || value.trim() === '') {
      errors.push({ field, message: `${label} is required` })
      return false
    }
    return true
  }

  req('code', 'Site code')
  req('name', 'Site name')
  req('address', 'Address')

  // Region and entity get their own treatment rather than a generic required
  // check, because the failure mode is not a blank field — it is a plausible
  // value that is not in the vocabulary, which produces a site nobody scoped to
  // that region can reach.
  if (req('region', 'Region') && !vocab.regions.includes(input.region as Region)) {
    errors.push({
      field: 'region',
      message:
        `Unknown region "${input.region}". Sites are reachable by Region Admins only when ` +
        `their region is one of: ${vocab.regions.join(', ')}.`,
    })
  }

  if (req('entity', 'Entity') && !vocab.entities.includes(input.entity as Entity)) {
    errors.push({
      field: 'entity',
      message:
        `Unknown entity "${input.entity}". Sites are reachable by Entity Admins only when ` +
        `their entity is one of: ${vocab.entities.join(', ')}.`,
    })
  }

  if (input.location != null && !isValidGeoPoint(input.location)) {
    errors.push({ field: 'location', message: 'Latitude and longitude are out of range' })
  }

  if (input.timeZone !== undefined && !isValidTimeZone(input.timeZone)) {
    errors.push({ field: 'timeZone', message: `"${input.timeZone}" is not a known timezone` })
  }

  if (input.status !== undefined && !SITE_STATUSES.includes(input.status)) {
    errors.push({ field: 'status', message: `Status must be one of: ${SITE_STATUSES.join(', ')}` })
  }

  return errors
}

// ── Write authority over the registry ────────────────────────────────────────

/**
 * May this principal create a site at this placement?
 *
 * A scoped admin may only create within their own scope. Otherwise a North Region
 * Admin could seed a South site and then administer it.
 */
export function canCreateSite(principal: Principal, target: RecordTarget): boolean {
  return can(principal, 'create:site', target)
}

/**
 * May this principal edit this site, given where it is and where it would end up?
 *
 * ── Both placements, and why one is not enough ───────────────────────────────
 *
 * Checking only the INCOMING placement lets a North Region Admin write
 * `region: "North"` onto a South site and take it — along with every record
 * scoped to that site — into their own authority. Checking only the EXISTING
 * placement is the mirror failure: they could push one of their own sites out to
 * another region, removing it from anyone else's oversight while keeping it in
 * their own scope until the write lands.
 *
 * So authority is required over the site as it STANDS and as it WOULD BE. A
 * consequence worth stating plainly: moving a site between regions or entities is
 * therefore an Admin-only operation, because no scoped role holds both halves.
 * That is the correct level of authority for re-parenting part of the estate.
 *
 * This mirrors the `allow update` condition in rules/20-org.rules deliberately.
 * The rule is defence in depth; this is the gate. They are written to agree, and
 * the shared reasoning lives here so a change to one prompts a change to the other.
 */
export function canUpdateSite(
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean {
  return can(principal, 'edit:site', existing) && can(principal, 'edit:site', incoming)
}

/** Would this edit move the site to a different region or entity? */
export function isRelocation(existing: RecordTarget, incoming: RecordTarget): boolean {
  return existing.region !== incoming.region || existing.entity !== incoming.entity
}

/**
 * Is this a timezone the runtime recognises?
 *
 * Checked because an unrecognised zone makes `Clock.today` throw, and the place
 * it throws is inside the overdue calculation — so a typo in a site's timezone
 * would take out the Action Tracker for that site rather than showing a bad date.
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone === '') return false
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone })
    return true
  } catch {
    return false
  }
}
