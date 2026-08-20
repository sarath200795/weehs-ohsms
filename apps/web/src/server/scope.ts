import 'server-only'

import {
  DEFAULT_SCOPE_VOCABULARY,
  ORG_WIDE,
  can,
  type Principal,
  type ScopeVocabulary,
} from '@weehs/domain'

/**
 * Which regions and entities may this principal place a site in?
 *
 * Used to build the form's dropdowns. Offering a choice that will be refused on
 * submit is worse than not offering it: the user fills in the whole form, submits,
 * and is told no for a reason that was knowable before they started.
 *
 * This is presentation only. The authority decision still happens in createSite /
 * updateSite — narrowing a dropdown is a courtesy, not a control, and a crafted
 * POST bypasses it entirely.
 */
export function placementOptions(
  principal: Principal,
  vocabulary: ScopeVocabulary = DEFAULT_SCOPE_VOCABULARY,
): {
  regions: readonly string[]
  entities: readonly string[]
  canRelocate: boolean
} {
  // An org-wide grant reaches everything, so offer the full vocabulary.
  const orgWide = can(principal, 'create:site', ORG_WIDE)
  if (orgWide) {
    return { regions: vocabulary.regions, entities: vocabulary.entities, canRelocate: true }
  }

  const regionGrants = principal.assignments
    .filter((a) => a.role === 'region_admin' && a.scopeId !== null)
    .map((a) => a.scopeId as string)

  const entityGrants = principal.assignments
    .filter((a) => a.role === 'entity_admin' && a.scopeId !== null)
    .map((a) => a.scopeId as string)

  // A Region Admin may place a site in their region under ANY entity — the region
  // grant crosses the entity axis. The mirror holds for an Entity Admin. So the
  // offered options depend on which grant the caller holds, not on an intersection.
  const regions = regionGrants.length > 0 ? regionGrants : vocabulary.regions
  const entities = entityGrants.length > 0 ? entityGrants : vocabulary.entities

  return {
    regions: regionGrants.length > 0 || entityGrants.length > 0 ? regions : [],
    entities: regionGrants.length > 0 || entityGrants.length > 0 ? entities : [],
    // Only an org-wide grant can move a site across a boundary, because
    // relocation needs authority over both the old and new placement.
    canRelocate: false,
  }
}
