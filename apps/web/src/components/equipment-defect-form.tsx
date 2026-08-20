'use client'

import { useActionState, useState } from 'react'
import {
  EMPTY_DEFECT_FORM_STATE,
  type DefectFormState,
} from '@/app/equipment/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Report a defect found on an inspection round.
//
// Two things this form has to get right:
//
//   · The CONSEQUENCE is shown before the submit, not after. Choosing "Empty"
//     takes an extinguisher out of service; choosing "Handle Damage" does not. The
//     person holding the clipboard should know which of the two they are about to
//     do — a status change discovered afterwards reads as the system doing
//     something behind their back.
//
//   · "Other" demands a description, and the field appears the moment it is
//     chosen. The server refuses a bare "Other" (validateDefectReport) because it
//     cannot be triaged; asking for the description up front is the difference
//     between a rule and an obstacle.
// ─────────────────────────────────────────────────────────────────────────────

export interface DefectOption {
  readonly value: string
  readonly label: string
  readonly triggersRefill: boolean
  /** True for the catch-all option, which requires a description. */
  readonly requiresNote: boolean
}

export interface DefectFormProps {
  readonly action: (prev: DefectFormState, form: FormData) => Promise<DefectFormState>
  readonly options: readonly DefectOption[]
  readonly noteMaxLength: number
}

export function EquipmentDefectForm({ action, options, noteMaxLength }: DefectFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_DEFECT_FORM_STATE)
  const [code, setCode] = useState('')

  const chosen = options.find((o) => o.value === code)
  const errorFor = (field: string) => state.fieldErrors.find((e) => e.field === field)?.message

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="rounded-md border p-3 text-sm"
          style={{
            borderColor: state.ok
              ? state.statusChanged
                ? 'var(--color-severity-medium)'
                : 'var(--color-severity-low)'
              : 'var(--color-severity-critical)',
          }}
        >
          {state.message}
        </div>
      )}

      <div>
        <label htmlFor="defect-code" className="block text-sm font-medium">
          Defect found
          <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
            *
          </span>
          <span className="sr-only"> (required)</span>
        </label>
        <select
          id="defect-code"
          name="code"
          value={code}
          disabled={pending}
          onChange={(e) => setCode(e.target.value)}
          aria-invalid={errorFor('code') ? true : undefined}
          aria-describedby={
            [errorFor('code') ? 'defect-code-error' : null, chosen ? 'defect-consequence' : null]
              .filter(Boolean)
              .join(' ') || undefined
          }
          className={`mt-1.5 w-full rounded-md border bg-[var(--color-surface)] px-3 py-2 text-sm ${
            errorFor('code')
              ? 'border-[var(--color-severity-critical)]'
              : 'border-[var(--color-border)]'
          }`}
        >
          <option value="">Choose…</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
              {option.triggersRefill ? ' — sends for refill' : ''}
            </option>
          ))}
        </select>
        {errorFor('code') && (
          <p id="defect-code-error" className="mt-1 text-xs text-[var(--color-severity-critical)]">
            {errorFor('code')}
          </p>
        )}
      </div>

      {chosen && (
        // The word carries the meaning; the border colour only reinforces it.
        <p
          id="defect-consequence"
          className="rounded-md border border-dashed p-2 text-xs"
          style={{
            borderColor: chosen.triggersRefill
              ? 'var(--color-severity-medium)'
              : 'var(--color-border)',
          }}
        >
          {chosen.triggersRefill
            ? 'Reporting this moves the asset to “To be refilled”. It stops counting as working fire cover until it comes back.'
            : 'Reporting this logs the defect and leaves the asset in service — it is repaired in place.'}
        </p>
      )}

      <div>
        <label htmlFor="defect-note" className="block text-sm font-medium">
          Description
          {chosen?.requiresNote && (
            <>
              <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          )}
        </label>
        <p id="defect-note-help" className="mt-1 text-xs text-[var(--color-ink-muted)]">
          {chosen?.requiresNote
            ? '“Other” on its own cannot be triaged — say what you found.'
            : 'Optional. Anything the next person needs to know.'}
        </p>
        <textarea
          id="defect-note"
          name="note"
          rows={3}
          maxLength={noteMaxLength}
          disabled={pending}
          aria-invalid={errorFor('note') ? true : undefined}
          aria-describedby={`defect-note-help${errorFor('note') ? ' defect-note-error' : ''}`}
          className={`mt-1.5 w-full rounded-md border bg-[var(--color-surface)] px-3 py-2 text-sm ${
            errorFor('note')
              ? 'border-[var(--color-severity-critical)]'
              : 'border-[var(--color-border)]'
          }`}
        />
        {errorFor('note') && (
          <p id="defect-note-error" className="mt-1 text-xs text-[var(--color-severity-critical)]">
            {errorFor('note')}
          </p>
        )}
      </div>

      {/* A defect against a retired asset is refused, and the refusal is keyed to
          `status` — which has no input, so it is shown here. */}
      {errorFor('status') && (
        <p role="alert" className="text-xs text-[var(--color-severity-critical)]">
          {errorFor('status')}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="rounded-md border border-[var(--color-ink)] px-3 py-1.5 text-sm font-medium disabled:opacity-50"
      >
        {pending ? 'Logging…' : 'Log defect'}
      </button>
    </form>
  )
}

/**
 * Move an asset along the service pipeline.
 *
 * One small form per destination rather than a select-and-submit: each button says
 * exactly what it does, and a mis-click is a visible action rather than a silent
 * change of a dropdown someone else submits later.
 */
export function EquipmentStatusForm({
  action,
  transitions,
}: {
  readonly action: (prev: DefectFormState, form: FormData) => Promise<DefectFormState>
  readonly transitions: ReadonlyArray<{ readonly value: string; readonly label: string }>
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_DEFECT_FORM_STATE)

  return (
    <div className="space-y-3">
      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="rounded-md border p-3 text-sm"
          style={{
            borderColor: state.ok
              ? 'var(--color-severity-low)'
              : 'var(--color-severity-critical)',
          }}
        >
          {state.message}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {transitions.map((transition) => (
          <form key={transition.value} action={formAction}>
            <input type="hidden" name="status" value={transition.value} />
            <button
              type="submit"
              disabled={pending}
              className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm disabled:opacity-50"
            >
              {transition.label}
            </button>
          </form>
        ))}
      </div>
    </div>
  )
}
