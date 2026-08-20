// ─────────────────────────────────────────────────────────────────────────────
// Moving a record through its workflow.
//
// Stages come from the module's own `granularity.workflow`, so this one
// implementation serves every module and an org that runs three stages behaves
// correctly next to one that runs six. Nothing here hardcodes a stage name.
//
// ── Why `status` is not a schema field ───────────────────────────────────────
//
// It would be renderable by SchemaForm and therefore settable by anyone filling
// the form in — which would let a reporter close their own incident in the same
// action that created it. A stage change is a distinct, attributable event with
// its own authority and its own audit entry, so it goes through here instead.
//
// ── The rule that carries the compliance weight ──────────────────────────────
//
// FORWARD MOVES ARE ONE STAGE AT A TIME. An incident cannot go from `reporting`
// to `closed` without passing through investigation, because "we closed it" and
// "we investigated it and then closed it" are different claims and only one of
// them is defensible to a regulator. Skipping is refused, not warned about.
//
// BACKWARD MOVES ARE ALLOWED AND NEED A REASON. Sending an investigation back for
// more work is ordinary and healthy; the reason is what makes the trail readable
// later. Backward moves may skip, because returning a record to the start is a
// legitimate thing to want and forcing it back one stage at a time would generate
// meaningless intermediate history.
// ─────────────────────────────────────────────────────────────────────────────

import type { CalendarDate, Instant } from './base'
import { calendarDateOf, daysBetween } from './base'
import type { ModuleSchema } from './schema'

/** One recorded stage change. Append-only; never edited. */
export interface StageTransition {
  readonly from: string
  readonly to: string
  readonly at: Instant
  readonly by: string
  /** Required for a backward move, optional forward. */
  readonly reason: string | null
}

export interface Staged {
  readonly status: string
  readonly stageEnteredAt: Instant
  readonly stageHistory: readonly StageTransition[]
}

export type TransitionRefusal =
  | 'unknown_from'
  | 'unknown_to'
  | 'same_stage'
  | 'skips_forward'
  | 'reason_required'

/** Index of a stage in its module's sequence, or -1. */
export const stageIndex = (schema: ModuleSchema, stage: string): number =>
  schema.granularity.workflow.indexOf(stage)

export const firstStage = (schema: ModuleSchema): string =>
  schema.granularity.workflow[0] ?? ''

export const isTerminal = (schema: ModuleSchema, stage: string): boolean => {
  const workflow = schema.granularity.workflow
  return workflow.length > 0 && workflow[workflow.length - 1] === stage
}

/** The single stage a record may advance to, or null at the end. */
export function nextStage(schema: ModuleSchema, from: string): string | null {
  const i = stageIndex(schema, from)
  if (i < 0) return null
  return schema.granularity.workflow[i + 1] ?? null
}

/**
 * Every stage this record could legally move to right now.
 *
 * One forward, any backward. Used to build the UI's options so it cannot offer a
 * move the server would refuse.
 */
export function allowedTransitions(schema: ModuleSchema, from: string): string[] {
  const i = stageIndex(schema, from)
  if (i < 0) return []

  const backward = schema.granularity.workflow.slice(0, i)
  const forward = nextStage(schema, from)
  return forward ? [...backward, forward] : [...backward]
}

/**
 * Why this transition is refused, or null if permitted.
 *
 * A reason rather than a boolean: "you cannot skip stages" and "say why you are
 * sending this back" need different responses from the person who hit them.
 */
export function refuseTransition(
  schema: ModuleSchema,
  from: string,
  to: string,
  reason: string | null,
): TransitionRefusal | null {
  const fromIndex = stageIndex(schema, from)
  const toIndex = stageIndex(schema, to)

  // A record sitting in a stage the schema no longer contains — which
  // assessSchemaChange blocks, but a record could predate that guard. Reported
  // distinctly so it is diagnosable rather than looking like a skip.
  if (fromIndex < 0) return 'unknown_from'
  if (toIndex < 0) return 'unknown_to'
  if (fromIndex === toIndex) return 'same_stage'

  if (toIndex > fromIndex + 1) return 'skips_forward'

  if (toIndex < fromIndex && (reason === null || reason.trim() === '')) {
    return 'reason_required'
  }

  return null
}

export const canTransition = (
  schema: ModuleSchema,
  from: string,
  to: string,
  reason: string | null,
): boolean => refuseTransition(schema, from, to, reason) === null

/** Human explanation per refusal, for the message a user actually sees. */
export const TRANSITION_REFUSAL_MESSAGES: Readonly<Record<TransitionRefusal, string>> = {
  unknown_from:
    'This record is in a stage that is no longer part of the workflow. An Admin needs to restore ' +
    'the stage or move the record on directly.',
  unknown_to: 'That is not a stage in this module’s workflow.',
  same_stage: 'The record is already at that stage.',
  skips_forward:
    'A record moves forward one stage at a time. Skipping ahead would record that steps happened ' +
    'when they did not, which is not defensible if the record is ever audited.',
  reason_required:
    'Say why you are sending this back. The reason is what makes the history readable to whoever ' +
    'picks it up next.',
}

/**
 * Apply a transition, returning the fields to write.
 *
 * Returns only the changed fields rather than a whole record, so a caller cannot
 * accidentally overwrite something else in the same update. Throws on a refused
 * transition: reaching here with an illegal move is a programming error, since
 * refuseTransition is the check.
 */
export function applyTransition(
  record: Staged,
  schema: ModuleSchema,
  to: string,
  by: string,
  now: Instant,
  reason: string | null = null,
): Pick<Staged, 'status' | 'stageEnteredAt' | 'stageHistory'> {
  const refusal = refuseTransition(schema, record.status, to, reason)
  if (refusal) {
    throw new Error(`Illegal transition ${record.status} → ${to}: ${refusal}`)
  }

  const entry: StageTransition = {
    from: record.status,
    to,
    at: now,
    by,
    reason: reason && reason.trim() !== '' ? reason.trim() : null,
  }

  return {
    status: to,
    // Reset on every move: the SLA for a stage runs from when the record entered
    // THAT stage, not from when it was created.
    stageEnteredAt: now,
    stageHistory: [...record.stageHistory, entry],
  }
}

/** The stage a new record starts in, with its history opened. */
export function initialStage(
  schema: ModuleSchema,
  now: Instant,
): Pick<Staged, 'status' | 'stageEnteredAt' | 'stageHistory'> {
  return { status: firstStage(schema), stageEnteredAt: now, stageHistory: [] }
}

// ── Stage SLAs ───────────────────────────────────────────────────────────────

export type StageSlaState = 'no_sla' | 'within' | 'due_today' | 'breached'

export interface StageSla {
  readonly state: StageSlaState
  readonly allowedDays: number | null
  /** Days remaining; negative when breached. Null when there is no SLA. */
  readonly daysRemaining: number | null
}

/**
 * Is this record still inside its stage's SLA?
 *
 * Computed, never stored. A stored flag needs a scheduled job to keep it true, and
 * the day that job fails to run every record reports as on time — which is the
 * one direction a compliance metric must not fail in.
 *
 * `today` is passed in, and callers should source it from the SITE's timezone: a
 * UTC server disagrees with an Asia/Kolkata site about the date for five and a half
 * hours a day, which is enough to breach or un-breach an SLA by one day.
 */
export function stageSla(
  schema: ModuleSchema,
  record: Pick<Staged, 'status' | 'stageEnteredAt'>,
  today: CalendarDate,
): StageSla {
  const allowedDays = schema.granularity.slaDays[record.status]
  if (allowedDays === undefined || !Number.isFinite(allowedDays)) {
    return { state: 'no_sla', allowedDays: null, daysRemaining: null }
  }

  const entered = calendarDateOf(record.stageEnteredAt)
  const elapsed = daysBetween(entered, today)
  if (elapsed === null) {
    return { state: 'no_sla', allowedDays, daysRemaining: null }
  }

  const daysRemaining = allowedDays - elapsed
  const state: StageSlaState =
    daysRemaining < 0 ? 'breached' : daysRemaining === 0 ? 'due_today' : 'within'

  return { state, allowedDays, daysRemaining }
}



