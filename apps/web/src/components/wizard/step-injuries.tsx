'use client'

import { Info } from 'lucide-react'
import { requiresInjuryRecord, type FieldError, type ModuleSchema } from '@weehs/domain'
import { InjuryPanel } from '../injury-panel'
import { StepFields } from './step-shell'

// ─────────────────────────────────────────────────────────────────────────────
// Step 5 — the injury reports.
//
// The clinical half of the module, and the one part of it the server cannot read. The
// records live in a subcollection sealed under the medical key, so this step hosts the
// existing InjuryPanel rather than reimplementing capture: a second injury form would be
// a second place the medical sealing could be got wrong, and getting it wrong looks
// exactly like getting it right until somebody reads the database.
//
// InjuryPanel carries its own <form> elements, so it sits as a SIBLING of this step's
// schema form. Nesting them would have the browser discard the inner one, and a clinical
// record that appears to save and does not is the worst failure in this module.
//
// ── Why it needs the incident to exist first ─────────────────────────────────
//
// An injury record is written to `incidents/{id}/injuries`, so there is nothing to write
// to until the incident has an id. Rather than pretend otherwise with a form that would
// discard what was typed, the step says so — and the incident can be filed from any step.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepInjuriesProps {
  readonly schema: ModuleSchema
  readonly values: Readonly<Record<string, unknown>>
  readonly initialValues: Readonly<Record<string, unknown>>
  readonly errors: readonly FieldError[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  readonly formRef: (element: HTMLFormElement | null) => void
  readonly incidentId: string | undefined
  readonly injurySchema: ModuleSchema | undefined
  readonly canEdit: boolean
}

export function StepInjuries({
  schema,
  values,
  initialValues,
  errors,
  siteOptions,
  userOptions,
  disabled,
  formRef,
  incidentId,
  injurySchema,
  canEdit,
}: StepInjuriesProps) {
  const classification = String(values['classification'] ?? '')
  const required = requiresInjuryRecord(classification)

  return (
    <div className="space-y-6">
      <StepFields
        step="injuries"
        schema={schema}
        values={values}
        initialValues={initialValues}
        errors={errors}
        siteOptions={siteOptions}
        userOptions={userOptions}
        disabled={disabled}
        formRef={formRef}
      />

      {incidentId && injurySchema ? (
        <InjuryPanel
          incidentId={incidentId}
          schema={injurySchema}
          canCreate={canEdit}
          injuryRequired={required}
        />
      ) : (
        <p className="clay-inset flex items-start gap-2 px-4 py-3 text-sm text-ink-600">
          <Info size={15} className="mt-0.5 shrink-0 text-ink-400" />
          <span>
            Injury records are added once this incident has been filed and has a reference number to
            hang off.{' '}
            {required &&
              'This classification means somebody was hurt, so at least one will be needed before it can be closed.'}
          </span>
        </p>
      )}
    </div>
  )
}
