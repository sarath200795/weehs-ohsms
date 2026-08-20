'use client'

import { useActionState, useState } from 'react'
import { DOCUMENT_STATUS_LABELS, type StageSla, type StageTransition } from '@weehs/domain'
import {
  AlertTriangle,
  ChevronRight,
  CheckCircle2,
  History,
  Stamp,
} from 'lucide-react'
import { advanceDocumentStageAction } from '@/app/documents/actions'
import { EMPTY_DOCUMENT_ACTION_STATE } from '@/app/documents/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Move a document through its approval lifecycle, and show where it has been.
//
// ── Why this is not the shared <StageControl> ────────────────────────────────
//
// It looks like it should be, and it very nearly is. The shared control is bound
// directly to `advanceStageAction`, which calls the shared server `advanceStage` —
// and that cannot serve this module, because publishing a document has to retire
// its predecessor in the SAME transaction. See the long note on
// `advanceDocumentStage` in apps/web/src/server/documents.ts for why splitting
// that into two writes is not safe.
//
// So this is the same control wired to this module's action. The duplication is
// real and is worth naming: the fix is a per-module stage hook in
// server/workflow.ts that runs inside the transaction for any stage rather than
// only the terminal one, at which point this file deletes itself and the shared
// control takes over. That is a change to shared server code this module does not
// own, so it is reported rather than half-built.
//
// What is NOT duplicated is any rule. The options come from `allowedTransitions`
// on the server, so the control cannot offer a move the server would refuse, and
// the required-reason box mirrors the domain rule rather than reimplementing it —
// the server refuses a reasonless backward move regardless, and this only means
// somebody finds out before submitting.
// ─────────────────────────────────────────────────────────────────────────────

export interface DocumentStageControlProps {
  readonly documentId: string
  readonly currentStage: string
  /** Full workflow in order, for the progress trail. */
  readonly workflow: readonly string[]
  /** Stages this caller may move to now, from allowedTransitions. */
  readonly options: readonly string[]
  readonly sla: StageSla
  readonly history: readonly StageTransition[]
  readonly canEdit: boolean
  /**
   * Whether this version revises an earlier one.
   *
   * Only used to warn that publishing will retire the predecessor. Somebody
   * pressing "Move to published" should know that the currently live version
   * stops being live at that instant — it is the most consequential button in the
   * module and the consequence is invisible from the form.
   */
  readonly supersedesEarlierVersion: boolean
}

const label = (stage: string): string =>
  DOCUMENT_STATUS_LABELS[stage as keyof typeof DOCUMENT_STATUS_LABELS] ??
  stage.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

export function DocumentStageControl({
  documentId,
  currentStage,
  workflow,
  options,
  sla,
  history,
  canEdit,
  supersedesEarlierVersion,
}: DocumentStageControlProps) {
  const [state, action, pending] = useActionState(
    advanceDocumentStageAction.bind(null, documentId),
    EMPTY_DOCUMENT_ACTION_STATE,
  )
  const [target, setTarget] = useState('')

  const currentIndex = workflow.indexOf(currentStage)
  const targetIndex = target === '' ? -1 : workflow.indexOf(target)
  const isBackward = targetIndex >= 0 && targetIndex < currentIndex
  const willRetirePredecessor = target === 'published' && supersedesEarlierVersion

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <Stamp size={16} strokeWidth={1.75} className="text-ink-500" />
          Approval
        </h2>
        <SlaBadge sla={sla} />
      </div>

      {/* Progress trail. Position is conveyed by the word "current stage", not
          only by styling, so it survives without colour. The stage reached is
          PRESSED into the surface — depth reinforces the word, it does not
          replace it. */}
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
                {label(stage)}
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
                      {label(stage)}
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

          {willRetirePredecessor && (
            <p
              role="status"
              className="clay-inset flex gap-2.5 border-l-4 p-3 text-xs text-ink-700"
              style={{ borderLeftColor: 'var(--color-severity-medium)' }}
            >
              <AlertTriangle
                size={15}
                strokeWidth={2}
                aria-hidden
                className="mt-px shrink-0"
                style={{ color: 'var(--color-severity-medium)' }}
              />
              <span>
                Publishing this version <strong>retires the version currently in force</strong> in
                the same step. Its acknowledgements are kept as the record of who read it while it
                applied, and nobody carries an acknowledgement forward — everyone in the audience
                will need to read this version too.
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
                Recorded in the history. Sending an approved document back also withdraws its
                approval, because the approval was of the text as it stood.
              </span>
              <input name="reason" required className="input" />
            </label>
          )}
        </form>
      )}

      {canEdit && options.length === 0 && (
        <p className="mt-3 text-xs text-ink-500">
          There is nowhere to move this document from here.
        </p>
      )}

      {!canEdit && (
        <p className="mt-3 text-xs text-ink-500">
          You can see this document’s progress but not change it.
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
                  {label(entry.from)} → {label(entry.to)}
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
  const remaining = Math.abs(sla.daysRemaining ?? 0)
  const text =
    sla.state === 'breached'
      ? `Stuck here ${remaining} ${remaining === 1 ? 'day' : 'days'} past target`
      : sla.state === 'due_today'
        ? 'Target reached today'
        : `${sla.daysRemaining} ${sla.daysRemaining === 1 ? 'day' : 'days'} left`

  return (
    <span className="text-xs font-medium" style={{ color: colour }}>
      {text}
      {sla.allowedDays !== null && (
        <span className="font-normal text-ink-500"> · {sla.allowedDays}-day target</span>
      )}
    </span>
  )
}
