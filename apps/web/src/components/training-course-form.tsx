'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ModuleSchema } from '@weehs/domain'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import { EMPTY_TRAINING_FORM_STATE, type TrainingFormState } from '@/app/training/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit a course in the catalogue.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The fields, their types, their options and their help text all come from the org's
// `trainingCourses` schema and are rendered by SchemaForm. Hand-writing them here is
// how the reference implementation ended up with ~60,000 lines of per-module UI and a
// shared form kit that one module out of sixteen used.
//
// So this component is only the parts a schema cannot express: the submit affordance,
// the outcome banner, the server-error wiring, and one sentence of context about what
// editing a validity period does — which is the single most consequential field in
// this module and the one whose effect people guess wrong about.
//
// One component for both create and edit, because the fields and the validation are
// identical and two copies would drift.
// ─────────────────────────────────────────────────────────────────────────────

export interface TrainingCourseFormProps {
  readonly action: (prev: TrainingFormState, form: FormData) => Promise<TrainingFormState>
  readonly schema: ModuleSchema
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function TrainingCourseForm({
  action,
  schema,
  initialValues = {},
  mode,
}: TrainingCourseFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_TRAINING_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link
            href="/training/courses"
            className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
          >
            Back to the catalogue
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        disabled={pending}
      />

      <div className="flex items-center gap-3 pt-2">
        <button type="submit" disabled={pending} className="btn-primary">
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add to catalogue'}
        </button>
        <Link href="/training/courses" className="btn-ghost">
          Cancel
        </Link>
      </div>
    </form>
  )
}

/**
 * Server errors with nowhere to land.
 *
 * SchemaForm shows an error beside its own field. An error keyed to something the
 * schema does not define at all — `status`, or a field name that has since been
 * removed — has no input to sit next to, and silently dropping it means a rejected
 * save with no visible reason anywhere on the page.
 */
function Orphans({
  schema,
  state,
}: {
  readonly schema: ModuleSchema
  readonly state: TrainingFormState
}) {
  const known = new Set(schema.fields.map((f) => f.key))
  const orphans = state.fieldErrors.filter((e) => !known.has(e.field))
  if (orphans.length === 0) return null

  return (
    <Banner tone="error">
      <ul className="space-y-1">
        {orphans.map((e) => (
          <li key={`${e.field}:${e.message}`}>{e.message}</li>
        ))}
      </ul>
    </Banner>
  )
}

function Banner({ tone, children }: { tone: 'ok' | 'error'; children: React.ReactNode }) {
  const color = tone === 'ok' ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
  const Icon = tone === 'ok' ? CheckCircle2 : AlertTriangle
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      /* The severity colour is carried on one edge rather than all four: a full
         coloured outline on a kraft surface fights the clay shadow, and the icon
         plus the wording already say which outcome this is. */
      className="clay-inset flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
      style={{ borderLeftColor: color }}
    >
      <Icon size={16} strokeWidth={2} aria-hidden className="mt-px shrink-0" style={{ color }} />
      <div>{children}</div>
    </div>
  )
}
