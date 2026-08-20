'use client'

import { Clock } from 'lucide-react'
import type { FieldError, ModuleSchema } from '@weehs/domain'
import { FieldLabel } from '../field-icon'
import { PersonEditor } from '../person-editor'
import { BespokeError, StepFields } from './step-shell'

// ─────────────────────────────────────────────────────────────────────────────
// Step 1 — the initial report.
//
// Everything a person can say in the minutes after something happened. The schema drives
// most of it; two things are rendered here because the shared renderer cannot express
// them: the date-and-time pair, and the list of people involved.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepInitialProps {
  readonly schema: ModuleSchema
  readonly values: Readonly<Record<string, unknown>>
  readonly initialValues: Readonly<Record<string, unknown>>
  readonly errors: readonly FieldError[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  readonly formRef: (element: HTMLFormElement | null) => void

  readonly occurredDate: string
  readonly occurredTime: string
  readonly onOccurredDate: (next: string) => void
  readonly onOccurredTime: (next: string) => void

  readonly affectedPersonnel: string
  readonly onAffectedPersonnel: (next: string) => void
}

export function StepInitial({
  schema,
  values,
  initialValues,
  errors,
  siteOptions,
  userOptions,
  disabled,
  formRef,
  occurredDate,
  occurredTime,
  onOccurredDate,
  onOccurredTime,
  affectedPersonnel,
  onAffectedPersonnel,
}: StepInitialProps) {
  const occurredField = schema.fields.find((f) => f.key === 'occurredAt')
  const personnelField = schema.fields.find((f) => f.key === 'affectedPersonnel')
  const errorFor = (key: string) => errors.find((e) => e.field === key)?.message

  return (
    <StepFields
      step="initial"
      schema={schema}
      values={values}
      initialValues={initialValues}
      errors={errors}
      siteOptions={siteOptions}
      userOptions={userOptions}
      disabled={disabled}
      formRef={formRef}
    >
      {occurredField && (
        <fieldset className="space-y-4">
          <legend className="mb-1 text-xs font-bold uppercase tracking-widest text-ink-500">
            When
          </legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel field={occurredField} htmlFor="f_occurredDate" />
              <input
                id="f_occurredDate"
                type="date"
                className={`input ${errorFor('occurredAt') ? 'border-[var(--color-severity-critical)] ring-2 ring-red-200' : ''}`}
                value={occurredDate}
                disabled={disabled}
                onChange={(e) => onOccurredDate(e.target.value)}
                aria-invalid={errorFor('occurredAt') ? true : undefined}
              />
            </div>
            <div>
              {/* Its own control, not a schema field. The stored value is one instant;
                  this is the half of it the old form could not record at all. */}
              <label
                htmlFor="f_occurredTime"
                className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500"
              >
                <Clock size={14} strokeWidth={2} className="shrink-0 text-ink-400" />
                <span>Time of incident</span>
              </label>
              <input
                id="f_occurredTime"
                type="time"
                className="input"
                value={occurredTime}
                disabled={disabled}
                onChange={(e) => onOccurredTime(e.target.value)}
              />
            </div>
          </div>
          {occurredField.help && <p className="text-xs text-ink-600">{occurredField.help}</p>}
          <BespokeError message={errorFor('occurredAt')} />
        </fieldset>
      )}

      {personnelField && (
        <fieldset>
          <legend className="mb-1 text-xs font-bold uppercase tracking-widest text-ink-500">
            People
          </legend>
          <FieldLabel field={personnelField} htmlFor="f_affectedPersonnel">
            <span
              className="chip ml-1 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700"
              title="Encrypted before it leaves this device."
            >
              Encrypted
            </span>
          </FieldLabel>
          {personnelField.help && (
            <p className="mb-2 text-xs text-ink-600">{personnelField.help}</p>
          )}
          <div id="f_affectedPersonnel">
            <PersonEditor
              value={affectedPersonnel}
              onChange={onAffectedPersonnel}
              userOptions={userOptions}
              rolePlaceholder="Part they played (injured, witness, operator…)"
              disabled={disabled}
              emptyHint="Nobody recorded yet. Add everyone involved, hurt or not."
            />
          </div>
          <BespokeError message={errorFor('affectedPersonnel')} />
        </fieldset>
      )}
    </StepFields>
  )
}
