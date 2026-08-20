import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  ORG_WIDE,
  assessSchemaChange,
  canPublish,
  can,
  defaultSchemaFor,
  validateSchema,
  type ModuleSchema,
  type Principal,
  type SchemaChange,
} from '@weehs/domain'
import type { Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { ForbiddenError } from './session'

// ─────────────────────────────────────────────────────────────────────────────
// Reading and publishing module schemas.
//
// A schema is the interpretation of every record captured under it, so publishing
// one is closer to a migration than an edit. Everything here is built around
// making that consequence visible before it happens.
// ─────────────────────────────────────────────────────────────────────────────

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

export class SchemaRejected extends Error {
  readonly status = 422
  constructor(readonly changes: readonly SchemaChange[], message: string) {
    super(message)
    this.name = 'SchemaRejected'
  }
}

/**
 * The schema in force for a module.
 *
 * Falls back to the shipped default when an org has never customised it, rather
 * than returning null. A module with no schema would render an empty form, which
 * looks like a broken module rather than an unconfigured one — and every org should
 * be usable before anyone opens Organization Settings.
 */
export async function getSchema(
  principal: Principal,
  moduleId: string,
): Promise<ModuleSchema | null> {
  const stored = await repoFor(principal).get<ModuleSchema>('moduleSchemas', moduleId)
  if (stored) return stored
  return defaultSchemaFor(moduleId)
}

/** Schemas for several modules at once, for the settings overview. */
export async function getSchemas(
  principal: Principal,
  moduleIds: readonly string[],
): Promise<Array<{ moduleId: string; schema: ModuleSchema | null; customised: boolean }>> {
  const repo = repoFor(principal)
  return Promise.all(
    moduleIds.map(async (moduleId) => {
      const stored = await repo.get<ModuleSchema>('moduleSchemas', moduleId)
      return {
        moduleId,
        schema: stored ?? defaultSchemaFor(moduleId),
        customised: stored !== null,
      }
    }),
  )
}

/**
 * What would publishing this schema do? Writes nothing.
 *
 * Separate from `publishSchema` on purpose. An org admin should see the effect on
 * existing records — which edits are safe, which change what history means, and
 * which are refused outright — before committing. The same reason the CSV import
 * previews rather than writing straight away.
 */
export async function previewSchema(
  principal: Principal,
  next: ModuleSchema,
): Promise<{ changes: readonly SchemaChange[]; structural: readonly SchemaChange[]; publishable: boolean }> {
  if (!can(principal, 'view:org_settings', ORG_WIDE)) {
    throw new ForbiddenError('view:org_settings')
  }

  // Structural problems are reported as blocked changes so the caller has one list
  // to render rather than two shapes to reconcile.
  const structural: SchemaChange[] = validateSchema(next).map((e) => ({
    severity: 'blocked' as const,
    field: e.field,
    message: e.message,
  }))

  const current = await getSchema(principal, next.moduleId)
  const changes = current ? assessSchemaChange(current, next) : []

  return {
    changes,
    structural,
    publishable: structural.length === 0 && canPublish(changes),
  }
}

/**
 * Publish a schema.
 *
 * Only an Admin: a schema edit changes what every site in the org captures, so it
 * is not a regional decision. `edit:org_settings` is org-wide by construction —
 * ROLE_PERMISSIONS excludes org_settings from every site-level role, and a scoped
 * grant cannot reach an ORG_WIDE target.
 */
export async function publishSchema(
  principal: Principal,
  next: ModuleSchema,
): Promise<{ version: number }> {
  if (!can(principal, 'edit:org_settings', ORG_WIDE)) {
    throw new ForbiddenError('edit:org_settings')
  }

  const { changes, structural, publishable } = await previewSchema(principal, next)
  if (!publishable) {
    const blocking = [...structural, ...changes].filter((c) => c.severity === 'blocked')
    throw new SchemaRejected(
      blocking,
      `This schema cannot be published: ${blocking.length} ${
        blocking.length === 1 ? 'problem' : 'problems'
      } would break records already stored.`,
    )
  }

  const current = await getSchema(principal, next.moduleId)
  // Version monotonically increases from whatever is in force, so a record's
  // pinned version always resolves to the schema it was captured with. Trusting a
  // client-supplied version would let a stale form overwrite a newer schema.
  const version = (current?.version ?? 0) + 1

  const repo = repoFor(principal)
  const clock = createClock()
  const document: ModuleSchema = {
    ...next,
    version,
    updatedAt: new Date(clock.now()).toISOString(),
    updatedBy: principal.uid,
  }

  const existing = await repo.get<ModuleSchema>('moduleSchemas', next.moduleId)
  if (existing) {
    await repo.update<ModuleSchema>('moduleSchemas', next.moduleId, document as never)
  } else {
    await repo.create<ModuleSchema>('moduleSchemas', document, next.moduleId)
  }

  return { version }
}

/**
 * Reset a module to the shipped default.
 *
 * Deletes the org's override rather than writing the default in, so a later change
 * to the shipped schema is picked up. Records keep their pinned version and
 * continue to render as captured.
 */
export async function resetSchema(principal: Principal, moduleId: string): Promise<void> {
  if (!can(principal, 'edit:org_settings', ORG_WIDE)) {
    throw new ForbiddenError('edit:org_settings')
  }
  if (!defaultSchemaFor(moduleId)) {
    throw new SchemaRejected([], `There is no shipped default for "${moduleId}" to reset to.`)
  }
  await repoFor(principal).softDelete('moduleSchemas', moduleId)
}
