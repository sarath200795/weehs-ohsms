'use client'

import { useActionState, useState } from 'react'
import type { StageSla, StageTransition } from '@weehs/domain'
import { AlertTriangle, CheckCircle2, ChevronRight, History, Workflow } from 'lucide-react'
import { advanceAuditStageAction } from '@/app/audits/actions'
import { EMPTY_STAGE_STATE } from '@/app/_actions/stage-state'

// ─────────────────────────────────────────────────────────────────────────────
// Move an audit through its workflow, and show where it has been.
//
// ── Why this exists beside components/stage-control.tsx ───────────────────────
//
// It should not. StageControl already renders exactly this, and duplicating a
// shared component is the pattern this rebuild exists to remove.
//
// It cannot be reused as it stands because it imports `advanceStageAction`
// directly and binds a MODULE KEY to it, and that action resolves the collection
// through `MODULE_BY_KEY[moduleKey].collection` — which for the `audit` entry is
// still `auditFindings`, the reference implementation's name for what were really
// executed audits with their findings in an array. This rebuild splits those into
// `audits` plus a `findings` subcollection, so the shared action would look for
// staged records where there are none. modules.ts and stage-control.tsx are both
// owned elsewhere.
//
// The fix is one prop: give StageControl an `action` instead of importing one, and
// this file deletes. Recorded here rather than left as an unexplained near-copy,
// because a near-copy nobody labelled is how two components drift into disagreeing
// about which moves are legal.
//
// What is NOT duplicated is any of the rules. The options come from
// `allowedTransitions` on the server, so the control cannot offer a move the server
// would refuse, and the required-reason box mirrors the domain rule rather than
// re-implementing it — the server refuses a reasonless backward move regardless,
// and this only means the user finds out before submitting.
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditStageControlProps {
  readonly auditId: string
  readonly currentStage: string
  /** Full workflow in order, for the progress trail. */
  readonly workflow: readonly string[]
  /** Stages this caller may move to now, from allowedTransitions. */
  readonly options: readonly string[]
  readonly sla: StageSla
  readonly history: readonly StageTransition[]
  readonly canEdit: boolean
  /** Shown as the reason a move to the terminal stage will be refused. */
  readonly blockerCount: number
}

/**
 * A stage as a word, whatever the org named it.
 *
 * Under the replicated vocabulary the stored value already IS a display label
 * ('Submitted for Verification'), so this is close to a no-op for the shipped
 * stages — and it is kept rather than swapped for AUDIT_STATUS_LABELS because
 * `workflow` comes from the ORG's schema, which an admin may have renamed. A map
 * keyed on the four shipped literals would print a raw key for anything else.
 *
 * AUDIT_STATUS_LABELS is deliberately not used here for a second reason: those are
 * the reference's task-card prompts ("Verify Now"), which read as instructions.
 * A progress trail states where the record IS, not what to do about it.
 */
const humanise = (stage: string) =>
  stage.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

export function AuditStageControl({
  auditId,
  currentStage,
  workflow,
  options,
  sla,
  history,
  canEdit,
  blockerCount,
}: AuditStageControlProps) {
  const [state, action, pending] = useActionState(
    advanceAuditStageAction.bind(null, auditId),
    EMPTY_STAGE_STATE,
  )
  const [target, setTarget] = useState('')

  const currentIndex = workflow.indexOf(currentStage)
  const targetIndex = target === '' ? -1 : workflow.indexOf(target)
  const isBackward = targetIndex >= 0 && targetIndex < currentIndex
  const isTerminalTarget = targetIndex >= 0 && targetIndex === workflow.length - 1

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <Workflow size={16} strokeWidth={1.75} className="text-ink-500" />
          Stage
        </h2>
        <SlaBadge sla={sla} />
      </div>

      {/* Progress trail. Position is carried by the word "current stage", not only
          by styling, so it survives without colour. The stage reached is PRESSED
          into the surface — depth reinforces the word, it does not replace it. */}
      <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1.5 text-xs">
        {workflow.map((stage, i) => {
          const done = i < currentIndex
          const here = stage === currentStage
          return (
            <li key={stage} className="flex items-center gap-1.5">
              <span
                aria-current={here ? 'step' : undefined}
                className={
                  here
                    ? 'clay-pressed rounded-full px-2.5 py-1 font-semibold text-ink-900'
                    : done
                      ? 'px-1 font-medium text-ink-700'
                      : 'px-1 text-ink-500'
                }
              >
                {humanise(stage)}
                {here && <span className="sr-only"> (current stage)</span>}
                {done && <span className="sr-only"> (completed)</span>}
              </span>
              {i < workflow.length - 1 && (
                <ChevronRight aria-hidden size={13} strokeWidth={2} className="text-ink-400" />
              )}
            </li>
          )
        })}
      </ol>

      {currentIndex < 0 && (
        <p
          className="mt-3 flex gap-2 text-xs"
          style={{ color: 'var(--color-severity-high)' }}
        >
          <AlertTriangle size={14} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
          <span>
            This audit is in a stage “{currentStage}” that is not part of the workflow, so it cannot
            be moved. An Admin needs to restore the stage in Organization Settings.
          </span>
        </p>
      )}

      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset mt-3 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{
            borderLeftColor: state.ok
              ? 'var(--color-severity-low)'
              : 'var(--color-severity-critical)',
          }}
        >
          {state.ok ? (
            <CheckCircle2
              size={16}
              strokeWidth={2}
              aria-hidden
              className="mt-px shrink-0"
              style={{ color: 'var(--color-severity-low)' }}
            />
          ) : (
            <AlertTriangle
              size={16}
              strokeWidth={2}
              aria-hidden
              className="mt-px shrink-0"
              style={{ color: 'var(--color-severity-critical)' }}
            />
          )}
          <div>{state.message}</div>
        </div>
      )}

      {canEdit && options.length > 0 && (
        <form action={action} className="mt-4 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-48 flex-1">
              <span className="label">Move to</span>
              <select
                name="to"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="input"
              >
                <option value="">Choose…</option>
                {options.map((stage) => {
                  const back = workflow.indexOf(stage) < currentIndex
                  return (
                    <option key={stage} value={stage}>
                      {humanise(stage)}
                      {back ? ' — send back' : ''}
                    </option>
                  )
                })}
              </select>
            </label>

            <button type="submit" disabled={pending || target === ''} className="btn-primary">
              {pending ? 'Moving…' : 'Move'}
            </button>
          </div>

          {/* Said before the submit rather than after the refusal. The server
              refuses either way; being told first is the difference between a
              closure attempt and a wasted one. */}
          {isTerminalTarget && blockerCount > 0 && (
            <p className="flex gap-2 text-xs" style={{ color: 'var(--color-severity-medium)' }}>
              <AlertTriangle size={14} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
              <span>
                {blockerCount} {blockerCount === 1 ? 'thing' : 'things'} still
                {blockerCount === 1 ? ' stops' : ' stop'} this audit being closed — see “Before this
                can be closed” above. The move will be refused.
              </span>
            </p>
          )}

          {isBackward && (
            <label className="block">
              <span className="label mb-0">
                Why is this going back?
                <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
                  *
                </span>
                <span className="sr-only"> (required)</span>
              </span>
              <span className="mb-1.5 mt-0.5 block text-xs normal-case tracking-normal text-ink-500">
                Recorded in the history. Sending a response back for more work is ordinary — the
                reason is what tells the auditee what is missing.
              </span>
              <input name="reason" required className="input" />
            </label>
          )}
        </form>
      )}

      {canEdit && options.length === 0 && currentIndex >= 0 && (
        <p className="mt-3 text-xs text-ink-500">There is nowhere to move this audit from here.</p>
      )}

      {!canEdit && (
        <p className="mt-3 text-xs text-ink-500">
          You can see this audit’s progress but not change its stage.
        </p>
      )}

      {history.length > 0 && (
        <details className="mt-4">
          <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-ink-700">
            <History size={13} strokeWidth={2} className="text-ink-500" />
            History ({history.length} {history.length === 1 ? 'change' : 'changes'})
          </summary>
          <ol className="clay-inset mt-2 space-y-1.5 p-3 text-xs">
            {[...history].reverse().map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="text-ink-500">
                <span className="font-medium text-ink-800">
                  {humanise(entry.from)} → {humanise(entry.to)}
                </span>
                {' · '}
                {entry.at.slice(0, 10)}
                {' · '}
                <span className="font-mono">{entry.by}</span>
                {entry.reason && <div className="mt-0.5 italic">“{entry.reason}”</div>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}

function SlaBadge({ sla }: { sla: StageSla }) {
  if (sla.state === 'no_sla') {
    return <span className="text-xs text-ink-500">No time limit</span>
  }

  const colour =
    sla.state === 'breached'
      ? 'var(--color-severity-critical)'
      : sla.state === 'due_today'
        ? 'var(--color-severity-medium)'
        : 'var(--color-severity-low)'

  // The word carries the state; the colour reinforces it. Never colour alone.
  const days = Math.abs(sla.daysRemaining ?? 0)
  const label =
    sla.state === 'breached'
      ? `Overdue by ${days} ${days === 1 ? 'day' : 'days'}`
      : sla.state === 'due_today'
        ? 'Due today'
        : `${sla.daysRemaining} ${sla.daysRemaining === 1 ? 'day' : 'days'} left`

  return (
    <span className="text-xs font-medium" style={{ color: colour }}>
      {label}
      {sla.allowedDays !== null && (
        <span className="font-normal text-ink-500"> · {sla.allowedDays}-day target</span>
      )}
    </span>
  )
}
