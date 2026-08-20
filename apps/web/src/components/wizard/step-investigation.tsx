'use client'

import { BellRing, Info } from 'lucide-react'
import { warrantsInvestigation, type FieldError, type ModuleSchema } from '@weehs/domain'
import { StepFields } from './step-shell'

// ─────────────────────────────────────────────────────────────────────────────
// Step 3 — the investigation.
//
// ── Why this step is offered for a near miss too ─────────────────────────────
//
// `warrantsInvestigation` says a near miss does not require one, and that restraint is
// deliberate — forcing paperwork onto near misses suppresses reporting, which costs more
// than the investigations gain. It says nothing about permission. Plenty of mature
// organisations investigate near misses precisely because nobody was hurt this time, so
// the step is always reachable and merely says when it is not expected.
//
// The schema still hides the method and probable-cause fields for a near miss, which is
// the org's configured answer; a near miss that is being investigated anyway is
// reclassified, or the org changes the condition in its own schema.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepInvestigationProps {
  readonly schema: ModuleSchema
  readonly values: Readonly<Record<string, unknown>>
  readonly initialValues: Readonly<Record<string, unknown>>
  readonly errors: readonly FieldError[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  readonly formRef: (element: HTMLFormElement | null) => void
  /** Present once the incident exists, so the statutory clock can be stopped. */
  readonly onRecordNotification?: (() => void) | undefined
  readonly notifiedAt: string | null
  readonly notifying: boolean
}

export function StepInvestigation({
  schema,
  values,
  initialValues,
  errors,
  siteOptions,
  userOptions,
  disabled,
  formRef,
  onRecordNotification,
  notifiedAt,
  notifying,
}: StepInvestigationProps) {
  const classification = String(values['classification'] ?? '')
  const expected = classification === '' || warrantsInvestigation(classification)
  const reportable = values['reportable'] === true

  return (
    <div className="space-y-5">
      {!expected && (
        <p className="clay-inset flex items-start gap-2 px-4 py-3 text-sm text-ink-600">
          <Info size={15} className="mt-0.5 shrink-0 text-ink-400" />
          <span>
            A near miss is not required to be investigated, and this platform does not force it —
            being made to file paperwork is why near misses go unreported. Fill this in anyway if
            you want to; nobody was hurt, which makes it the cheapest lesson available.
          </span>
        </p>
      )}

      <StepFields
        step="investigation"
        schema={schema}
        values={values}
        initialValues={initialValues}
        errors={errors}
        siteOptions={siteOptions}
        userOptions={userOptions}
        disabled={disabled}
        formRef={formRef}
      />

      {/* A notification is an act, not a field — it stops a statutory clock — so it is
          recorded by its own request rather than as a side effect of saving the form.
          It is also a closure blocker, which is why it is offered here and not buried. */}
      {reportable && onRecordNotification && (
        <div className="clay-inset flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p className="flex items-center gap-2 text-sm text-ink-600">
            <BellRing size={15} className="shrink-0 text-ink-400" />
            {notifiedAt === null
              ? 'The authority has not been recorded as notified. This incident cannot be closed until it is.'
              : `Authority notified on ${notifiedAt.slice(0, 10)}.`}
          </p>
          {notifiedAt === null && (
            <button
              type="button"
              className="btn-ghost px-3 py-1.5 text-xs"
              disabled={disabled || notifying}
              onClick={onRecordNotification}
            >
              {notifying ? 'Recording…' : 'Record notification'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
