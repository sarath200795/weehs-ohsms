'use client'

import { useActionState, useState } from 'react'
import type { StageSla, StageTransition } from '@weehs/domain'
import { advanceStageAction } from '@/app/_actions/stage'
import { EMPTY_STAGE_STATE } from '@/app/_actions/stage-state'

// ─────────────────────────────────────────────────────────────────────────────
// Move a record through its workflow, and show where it has been.
//
// The options come from `allowedTransitions` on the server, so the control cannot
// offer a move the server would refuse — no "skip to closed" that fails on submit.
//
// A backward move reveals a required reason box. That mirrors the domain rule
// rather than duplicating it: the server refuses a reasonless backward move
// regardless, and this only means the user finds out before submitting.
// ─────────────────────────────────────────────────────────────────────────────

export interface StageControlProps {
  readonly moduleKey: string
  readonly recordId: string
  readonly currentStage: string
  /** Full workflow in order, for the progress trail. */
  readonly workflow: readonly string[]
  /** Stages this caller may move to now, from allowedTransitions. */
  readonly options: readonly string[]
  readonly sla: StageSla
  readonly history: readonly StageTransition[]
  readonly canEdit: boolean
}

const humanise = (stage: string) =>
  stage.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

export function StageControl({
  moduleKey,
  recordId,
  currentStage,
  workflow,
  options,
  sla,
  history,
  canEdit,
}: StageControlProps) {
  const [state, action, pending] = useActionState(
    advanceStageAction.bind(null, moduleKey, recordId),
    EMPTY_STAGE_STATE,
  )
  const [target, setTarget] = useState('')

  const currentIndex = workflow.indexOf(currentStage)
  const targetIndex = target === '' ? -1 : workflow.indexOf(target)
  const isBackward = targetIndex >= 0 && targetIndex < currentIndex

  return (
    <section className="rounded-lg border border-[var(--color-border)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium">Stage</h2>
        <SlaBadge sla={sla} />
      </div>

      {/* Progress trail. Position is conveyed by the word "current", not only by
          styling, so it survives without colour. */}
      <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
        {workflow.map((stage, i) => {
          const done = i < currentIndex
          const here = stage === currentStage
          return (
            <li key={stage} className="flex items-center gap-1.5">
              <span
                aria-current={here ? 'step' : undefined}
                className={here ? 'font-medium' : 'text-[var(--color-ink-muted)]'}
                style={here ? { color: 'var(--color-ink)' } : undefined}
              >
                {humanise(stage)}
                {here && <span className="sr-only"> (current stage)</span>}
                {done && <span className="sr-only"> (completed)</span>}
              </span>
              {i < workflow.length - 1 && (
                <span aria-hidden className="text-[var(--color-ink-muted)]">
                  →
                </span>
              )}
            </li>
          )
        })}
      </ol>

      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="mt-3 rounded-md border p-3 text-sm"
          style={{
            borderColor: state.ok
              ? 'var(--color-severity-low)'
              : 'var(--color-severity-critical)',
          }}
        >
          {state.message}
        </div>
      )}

      {canEdit && options.length > 0 && (
        <form action={action} className="mt-4 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-48 flex-1">
              <span className="block text-xs font-medium">Move to</span>
              <select
                name="to"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm"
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

            <button
              type="submit"
              disabled={pending || target === ''}
              className="rounded-md bg-[var(--color-ink)] px-4 py-2 text-sm font-medium text-[var(--color-surface)] disabled:opacity-50"
            >
              {pending ? 'Moving…' : 'Move'}
            </button>
          </div>

          {isBackward && (
            <label className="block">
              <span className="block text-xs font-medium">
                Why is this going back?
                <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
                  *
                </span>
                <span className="sr-only"> (required)</span>
              </span>
              <span className="mt-0.5 block text-xs text-[var(--color-ink-muted)]">
                Recorded in the history. Whoever picks this up next reads this to know what is
                needed.
              </span>
              <input
                name="reason"
                required
                className="mt-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm"
              />
            </label>
          )}
        </form>
      )}

      {canEdit && options.length === 0 && (
        <p className="mt-3 text-xs text-[var(--color-ink-muted)]">
          There is nowhere to move this record from here.
        </p>
      )}

      {!canEdit && (
        <p className="mt-3 text-xs text-[var(--color-ink-muted)]">
          You can see this record’s progress but not change its stage.
        </p>
      )}

      {history.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-xs font-medium">
            History ({history.length} {history.length === 1 ? 'change' : 'changes'})
          </summary>
          <ol className="mt-2 space-y-1.5 text-xs">
            {[...history].reverse().map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="text-[var(--color-ink-muted)]">
                <span className="text-[var(--color-ink)]">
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
    return <span className="text-xs text-[var(--color-ink-muted)]">No time limit</span>
  }

  const colour =
    sla.state === 'breached'
      ? 'var(--color-severity-critical)'
      : sla.state === 'due_today'
        ? 'var(--color-severity-medium)'
        : 'var(--color-severity-low)'

  // The word carries the state; the colour reinforces it. Never colour alone.
  const label =
    sla.state === 'breached'
      ? `Overdue by ${Math.abs(sla.daysRemaining ?? 0)} ${Math.abs(sla.daysRemaining ?? 0) === 1 ? 'day' : 'days'}`
      : sla.state === 'due_today'
        ? 'Due today'
        : `${sla.daysRemaining} ${sla.daysRemaining === 1 ? 'day' : 'days'} left`

  return (
    <span className="text-xs" style={{ color: colour }}>
      {label}
      {sla.allowedDays !== null && (
        <span className="text-[var(--color-ink-muted)]"> · {sla.allowedDays}-day target</span>
      )}
    </span>
  )
}
