import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  isTerminal,
  MODULE_BY_KEY,
  TRANSITION_REFUSAL_MESSAGES,
  applyTransition,
  can,
  refuseTransition,
  stageSla,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Staged,
  type StageSla,
} from '@weehs/domain'
import type { Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'

// ─────────────────────────────────────────────────────────────────────────────
// Advancing a record through its workflow.
//
// One implementation for every module, driven by the module registry and the
// schema's own `granularity.workflow`. A per-module version would drift: nine
// copies of "may this move happen" is nine chances for one of them to permit
// closing a record that was never investigated.
// ─────────────────────────────────────────────────────────────────────────────

export class TransitionRefused extends Error {
  readonly status = 422
  constructor(readonly refusal: string, message: string) {
    super(message)
    this.name = 'TransitionRefused'
  }
}

export class RecordNotFound extends Error {
  readonly status = 404
  constructor(collection: string, id: string) {
    super(`No ${collection} record ${id}`)
    this.name = 'RecordNotFound'
  }
}

type StagedRecord = Staged & RecordTarget & { readonly deletedAt: string | null }

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

/**
 * A module's extra conditions on reaching its terminal stage.
 *
 * Passed in rather than looked up here, so this file stays ignorant of what any
 * particular module considers "finished". Incidents supply one that refuses closure
 * while a corrective action is open or an injury record is missing; a module with no
 * such conditions supplies nothing.
 */
export type TerminalGuard = (
  principal: Principal,
  id: string,
) => Promise<readonly { readonly code: string; readonly message: string }[]>

/**
 * Move a record to another stage.
 *
 * ── Closure is an edit, not a separate authority ─────────────────────────────
 *
 * An earlier version required a distinct `close:<resource>` permission for moving
 * to the terminal stage, on the reasoning that closing a record is the
 * organisation's formal position and a regulator reads it that way.
 *
 * That was removed, because the role specification grants a Site Admin
 * "Create, Edit, Export" over their site's records and says nothing about closure
 * being different. Requiring a wider role for it would mean a Site Admin who can
 * raise and investigate an incident needs a Region Admin for every closure — an
 * operational burden nobody asked for, imposed by an implementation detail.
 *
 * So authority is `edit:<resource>` at the record's placement. Whether closure
 * should need a second pair of eyes is a real policy question, and the honest place
 * to answer it is the role model, not here. `granularity.approvals` in the schema
 * is where a per-module approval requirement would live if one is wanted.
 */

export async function advanceStage(
  principal: Principal,
  moduleKey: string,
  id: string,
  to: string,
  reason: string | null,
  terminalGuard?: TerminalGuard,
): Promise<{ status: string }> {
  const module = MODULE_BY_KEY[moduleKey]
  if (!module?.collection) {
    throw new RecordNotFound(moduleKey, id)
  }

  const repo = repoFor(principal)
  const record = await repo.get<StagedRecord>(module.collection, id)
  if (!record || record.deletedAt !== null) {
    throw new RecordNotFound(module.collection, id)
  }

  const target: RecordTarget = {
    siteId: record.siteId,
    region: record.region,
    entity: record.entity,
  }

  if (!can(principal, `edit:${module.resource}`, target)) {
    throw new ForbiddenError(`edit:${module.resource}`)
  }

  const schema = await getSchema(principal, module.key)
  if (!schema) throw new RecordNotFound(module.collection, id)

  const refusal = refuseTransition(schema, record.status, to, reason)
  if (refusal) {
    throw new TransitionRefused(refusal, TRANSITION_REFUSAL_MESSAGES[refusal])
  }

  // Checked only when the destination is terminal, and only after the transition
  // itself is legal — reporting "you cannot close this yet" for a move that was
  // never going to be allowed would send the user to fix the wrong thing.
  if (terminalGuard && isTerminal(schema, to)) {
    const blockers = await terminalGuard(principal, id)
    if (blockers.length > 0) {
      throw new TransitionRefused(
        'blocked_by_module',
        blockers.map((b) => b.message).join(' '),
      )
    }
  }

  const clock = createClock()
  const now = new Date(clock.now()).toISOString()
  const patch = applyTransition(record, schema, to, principal.uid, now, reason)

  await repo.update<StagedRecord>(module.collection, id, patch as Partial<StagedRecord>)
  return { status: patch.status }
}

/**
 * The SLA state for a record's current stage.
 *
 * `today` is resolved from the SITE's timezone rather than the server's — a UTC
 * server disagrees with an Asia/Kolkata site about the date for five and a half
 * hours a day, which is enough to breach or un-breach an SLA by a day.
 */
export function slaFor(
  schema: ModuleSchema,
  record: Pick<Staged, 'status' | 'stageEnteredAt'>,
  timeZone: string,
): StageSla {
  const clock = createClock()
  let today: string
  try {
    today = clock.today(timeZone)
  } catch {
    // An unrecognised site timezone must not take the page down; UTC is a
    // defensible fallback and the site record is where the typo gets fixed.
    today = clock.today('UTC')
  }
  return stageSla(schema, record, today)
}
