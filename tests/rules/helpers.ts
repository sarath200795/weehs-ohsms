import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'

const root = join(import.meta.dirname, '..', '..')

export const ORG = 'org_acme'
export const OTHER_ORG = 'org_globex'

/** Site table used across the rules tests. Mirrors packages/domain rbac.test.ts. */
export const SITE_A = { siteId: 'site_a', region: 'North', entity: 'COCO' }
export const SITE_B = { siteId: 'site_b', region: 'South', entity: 'FOFO' }
/** Same entity as A, different region — proves the two axes are independent. */
export const SITE_C = { siteId: 'site_c', region: 'South', entity: 'COCO' }

export async function makeTestEnv(): Promise<RulesTestEnvironment> {
  return initializeTestEnvironment({
    projectId: 'demo-weehs-rules',
    firestore: {
      rules: readFileSync(join(root, 'firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  })
}

/**
 * Custom claims exactly as the API layer mints them.
 *
 * `grants` is a list of `role:scopeId` strings — compact enough for the 1000-byte
 * claim budget because every grant in this role model is one role at one scope
 * value. `med` is derived from KEY_CLASS_ROLES in packages/domain.
 */
export function claims(
  orgId: string,
  grants: readonly string[],
  med = false,
): Record<string, unknown> {
  return { orgId, grants, med }
}

export const asAdmin = (orgId = ORG) => claims(orgId, ['admin:*'], true)
export const asRegionAdmin = (region: string, orgId = ORG) =>
  claims(orgId, [`region_admin:${region}`], true)
export const asEntityAdmin = (entity: string, orgId = ORG) =>
  claims(orgId, [`entity_admin:${entity}`], true)
export const asSiteAdmin = (siteId: string, orgId = ORG) =>
  claims(orgId, [`site_admin:${siteId}`], false)
export const asEmployee = (siteId: string, orgId = ORG) =>
  claims(orgId, [`employee:${siteId}`], false)

const NOW = '2026-08-17T09:00:00.000Z'

/** A valid record body. Tests override single fields to probe one rule at a time. */
export function incidentDoc(
  site: { siteId: string; region: string; entity: string },
  uid: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    orgId: ORG,
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    schemaVersion: 1,
    createdAt: NOW,
    createdBy: uid,
    updatedAt: NOW,
    updatedBy: uid,
    deletedAt: null,
    classification: 'near_miss',
    severity: 'low',
    status: 'reporting',
    occurredAt: NOW,
    ...overrides,
  }
}
