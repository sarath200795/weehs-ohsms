'use client'

import { useActionState, useState } from 'react'
import { ChevronRight, GitBranch } from 'lucide-react'
import { COMMITTEE_STATUS_LABELS } from '@weehs/domain'
import { setCommitteeStatusAction } from '@/app/committees/actions'
import { EMPTY_STAGE_STATE } from '@/app/_actions/stage-state'

// ─────────────────────────────────────────────────────────────────────────────
// Move a committee through draft → active → dissolved.
//
// ── Why this is not the shared StageControl ──────────────────────────────────
//
// `components/stage-control.tsx` is the generic one and would be the right thing to use.
// It binds `advanceStageAction`, which resolves the collection through
// `MODULE_BY_KEY[moduleKey].collection` — and the registry entry for `committee` still
// names the reference implementation's `consultations` collection. Using it today would
// read and write the wrong place, silently. See the note on `setCommitteeStatus` in
// server/committees.ts; once the registry entry is corrected this file should be deleted
// in favour of `<StageControl moduleKey="committee" …/>`.
//
// What it does NOT re-decide is which moves are legal: the options come from
// `allowedTransitions` on the server, so the control cannot offer a move the server would
// refuse, and a backward move reveals the required reason box because `workflow.ts`
// refuses a reasonless one regardless.
// ─────────────────────────────────────────────────────────────────────────────

export interface CommitteeStageProps {
  readonly committeeId: string
  readonly currentStage: string
  /** Full workflow in order, for the progress trail. */
  readonly workflow: readonly string[]
  /** Stages this caller may move to now, from allowedTransitions. */
  readonly options: readonly string[]
  readonly canEdit: boolean
}

const label = (stage: string) =>
  COMMITTEE_STATUS_LABELS[stage] ??
  stage.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

export function CommitteeStage({
  committeeId,
  currentStage,
  workflow,
  options,
  canEdit,
}: CommitteeStageProps) {
  const [state, action, pending] = useActionState(
    setCommitteeStatusAction.bind(null, committeeId),
    EMPTY_STAGE_STATE,
  )
  const [target, setTarget] = useState('')

  const currentIndex = workflow.indexOf(currentStage)
  const targetIndex = target === '' ? -1 : workflow.indexOf(target)
  const isBackward = targetIndex >= 0 && targetIndex < currentIndex

  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <GitBranch size={16} className="shrink-0 text-ink-500" aria-hidden />
        Lifecycle
      </h2>

      {/* Position is conveyed by the word "current", not only by styling, so it survives
          without colour. */}
      <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
        {workflow.map((stage, i) => {
          const here = stage === currentStage
          return (
            <li key={stage} className="flex items-center gap-1.5">
              <span
                className={here ? 'font-semibold text-ink-900' : 'text-ink-600'}
                style={i < currentIndex ? { textDecoration: 'line-through' } : undefined}
              >
                {label(stage)}
                {here && <span className="sr-only"> (current)</span>}
              </span>
              {i < workflow.length - 1 && (
                <ChevronRight size={13} aria-hidden className="text-ink-400" />
              )}
            </li>
          )
        })}
      </ol>

      {currentStage === 'draft' && (
        <p className="mt-3 text-xs text-ink-600">
          While it is being formed this committee owes no meetings, so it does not appear on the
          overdue list. Making it active is the act that takes on the obligation.
        </p>
      )}
      {currentStage === 'dissolved' && (
        <p className="mt-3 text-xs text-ink-600">
          A dissolved committee cannot meet, so its cadence is no longer measured. Its meetings and
          minutes stay on the record.
        </p>
      )}

      {state.message && (
        <p
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset mt-3 p-3 text-xs text-ink-700"
          style={{
            borderLeft: `3px solid ${
              state.ok ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
            }`,
          }}
        >
          {state.message}
        </p>
      )}

      {canEdit && options.length > 0 && (
        <form action={action} className="mt-4 space-y-3">
          <label className="block">
            <span className="label">Move to</span>
            <select
              name="to"
              value={target}
              disabled={pending}
              onChange={(e) => setTarget(e.target.value)}
              className="input"
            >
              <option value="">Choose…</option>
              {options.map((stage) => (
                <option key={stage} value={stage}>
                  {label(stage)}
                </option>
              ))}
            </select>
          </label>

          {isBackward && (
            <label className="block">
              <span className="label">Why is it going back?</span>
              <textarea name="reason" rows={2} required disabled={pending} className="input" />
              <span className="mt-1 block text-xs text-ink-600">
                Reconstituting a lapsed committee is exactly the thing an inspector asks about, so
                the reason is recorded with the change.
              </span>
            </label>
          )}

          <button type="submit" disabled={pending || target === ''} className="btn-ghost">
            <GitBranch size={15} aria-hidden />
            {pending ? 'Moving…' : 'Change stage'}
          </button>
        </form>
      )}
    </section>
  )
}
