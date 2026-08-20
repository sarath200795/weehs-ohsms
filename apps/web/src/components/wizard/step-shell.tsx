'use client'

import type { FieldError, ModuleSchema } from '@weehs/domain'
import type { LucideIcon } from 'lucide-react'
import { SchemaForm } from '../schema-form'
import { BESPOKE_FIELDS, stepOfField, stepSchema, type StepKey } from './steps'

// ─────────────────────────────────────────────────────────────────────────────
// The frame every step sits in, and the schema-driven half of its body.
//
// ── Why each step is its own <form> ──────────────────────────────────────────
//
// Not because a step submits — nothing here does. It is so the wizard can read one step's
// answers with `new FormData(element)` without disturbing the others, and so the steps
// that host components carrying their OWN forms (injury records, the stage control) can
// place them as siblings. Nesting a form inside a form is invalid HTML and the browser
// silently discards the inner one, which for the injury panel would mean a clinical
// record that appears to save and does not.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepPanelProps {
  readonly icon: LucideIcon
  readonly title: string
  readonly hint: string
  readonly children: React.ReactNode
}

export function StepPanel({ icon: Icon, title, hint, children }: StepPanelProps) {
  return (
    <section className="card p-6">
      <header className="mb-5 flex items-start gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-brand-600/10 text-brand-700">
          <Icon size={18} />
        </div>
        <div>
          <h2 className="font-bold text-ink-900">{title}</h2>
          <p className="mt-0.5 text-xs text-ink-500">{hint}</p>
        </div>
      </header>
      {children}
    </section>
  )
}

export interface StepFieldsProps {
  readonly step: StepKey
  readonly schema: ModuleSchema
  /** The live record, across every step. Conditions are resolved against it. */
  readonly values: Readonly<Record<string, unknown>>
  readonly initialValues: Readonly<Record<string, unknown>>
  readonly errors: readonly FieldError[]
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  readonly formRef: (element: HTMLFormElement | null) => void
  /** Rendered above the schema fields, inside the same form. */
  readonly children?: React.ReactNode | undefined
}

export function StepFields({
  step,
  schema,
  values,
  initialValues,
  errors,
  siteOptions,
  userOptions,
  disabled,
  formRef,
  children,
}: StepFieldsProps) {
  const forStep = stepSchema(schema, step, values)

  // Seeded with this step's values only. Handing every step the whole record would have
  // each of them emit hidden inputs for the others' fields — harmless, but six copies of
  // the narrative in the DOM is not a thing to leave lying around.
  //
  // Seeded by step OWNERSHIP rather than by current visibility: a value that is hidden
  // right now must still be there when the answer that hides it changes back.
  const seed: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = initialValues[field.key]
    if (value !== undefined && !BESPOKE_FIELDS.has(field.key) && stepOfField(field) === step) {
      seed[field.key] = value
    }
  }

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => event.preventDefault()}
      className="space-y-5"
    >
      {children}
      {forStep.fields.length > 0 && (
        <SchemaForm
          schema={forStep}
          initialValues={seed}
          serverErrors={errors}
          siteOptions={siteOptions}
          userOptions={userOptions}
          disabled={disabled}
        />
      )}
    </form>
  )
}

/** An inline error for a field the wizard renders itself, matching SchemaForm's. */
export function BespokeError({ message }: { message: string | undefined }) {
  if (!message) return null
  return <p className="mt-1 text-xs text-[var(--color-severity-critical)]">{message}</p>
}
