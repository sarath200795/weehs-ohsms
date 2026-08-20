'use client'

import { ShieldAlert } from 'lucide-react'
import type { ClosureBlocker, FieldError, ModuleSchema } from '@weehs/domain'
import { StepFields } from './step-shell'

// ─────────────────────────────────────────────────────────────────────────────
// Step 6 — horizontal deployment, and closing the incident.
//
// The last step asks the question that decides whether anybody else benefits: does the
// same hazard exist elsewhere. An investigation that fixes one loading dock and never
// asks about the other eleven has produced a document, not a safer organisation.
//
// ── Why the closure blockers are shown HERE ──────────────────────────────────
//
// This is the step where somebody reaches for "closed". Closure is the organisation's
// written statement that the matter is finished, and it is read that way by an auditor —
// so the conditions under which that statement would not be true belong beside the
// control that makes it, not on a page they have already scrolled past. They are listed
// in full rather than one at a time, so nobody fixes one thing and is then told about
// the next.
//
// The stage control itself carries its own form and is placed as a sibling of this step's
// form by the wizard, for the same reason as the injury panel.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepHorizontalProps {
  readonly schema: ModuleSchema
  readonly values: Readonly<Record<string, unknown>>
  readonly initialValues: Readonly<Record<string, unknown>>
  readonly errors: readonly FieldError[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  readonly formRef: (element: HTMLFormElement | null) => void
  readonly blockers: readonly ClosureBlocker[]
  /** The stage control, supplied by the page — it exists only for a saved incident. */
  readonly stageControl?: React.ReactNode | undefined
}

export function StepHorizontal({
  schema,
  values,
  initialValues,
  errors,
  siteOptions,
  userOptions,
  disabled,
  formRef,
  blockers,
  stageControl,
}: StepHorizontalProps) {
  return (
    <div className="space-y-6">
      <StepFields
        step="horizontal"
        schema={schema}
        values={values}
        initialValues={initialValues}
        errors={errors}
        siteOptions={siteOptions}
        userOptions={userOptions}
        disabled={disabled}
        formRef={formRef}
      />

      {blockers.length > 0 && (
        <section
          className="rounded-2xl border p-4"
          style={{ borderColor: 'var(--color-severity-medium)' }}
        >
          <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
            <ShieldAlert size={15} style={{ color: 'var(--color-severity-medium)' }} />
            Before this can be closed
          </h3>
          <ul className="mt-2 space-y-1.5 text-sm text-ink-600">
            {blockers.map((blocker) => (
              <li key={blocker.code}>{blocker.message}</li>
            ))}
          </ul>
        </section>
      )}

      {stageControl}
    </div>
  )
}
