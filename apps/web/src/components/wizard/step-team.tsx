'use client'

import type { FieldError, ModuleSchema } from '@weehs/domain'
import { FieldLabel } from '../field-icon'
import { PersonEditor } from '../person-editor'
import { StepFields } from './step-shell'

// ─────────────────────────────────────────────────────────────────────────────
// Step 2 — the investigation team.
//
// Kept as its own step rather than folded into the investigation itself, following the
// reference and the workflow the schema already declares: `investigation_team` is a stage
// an incident sits in. Naming who is looking into something, before any finding exists,
// is what stops an investigation from being nobody's job.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepTeamProps {
  readonly schema: ModuleSchema
  readonly values: Readonly<Record<string, unknown>>
  readonly initialValues: Readonly<Record<string, unknown>>
  readonly errors: readonly FieldError[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  readonly formRef: (element: HTMLFormElement | null) => void
  readonly team: string
  readonly onTeam: (next: string) => void
}

export function StepTeam({
  schema,
  values,
  initialValues,
  errors,
  siteOptions,
  userOptions,
  disabled,
  formRef,
  team,
  onTeam,
}: StepTeamProps) {
  const teamField = schema.fields.find((f) => f.key === 'investigationTeam')

  return (
    <StepFields
      step="team"
      schema={schema}
      values={values}
      initialValues={initialValues}
      errors={errors}
      siteOptions={siteOptions}
      userOptions={userOptions}
      disabled={disabled}
      formRef={formRef}
    >
      {teamField && (
        <div>
          <FieldLabel field={teamField} htmlFor="f_investigationTeam" />
          {teamField.help && <p className="mb-2 text-xs text-ink-600">{teamField.help}</p>}
          <div id="f_investigationTeam">
            <PersonEditor
              value={team}
              onChange={onTeam}
              userOptions={userOptions}
              rolePlaceholder="Role on the team (lead, technical, union rep…)"
              disabled={disabled}
              emptyHint="No team named yet."
            />
          </div>
        </div>
      )}
    </StepFields>
  )
}
