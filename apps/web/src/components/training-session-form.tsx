'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ModuleSchema } from '@weehs/domain'
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import { EMPTY_TRAINING_FORM_STATE, type TrainingFormState } from '@/app/training/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit a training session.
//
// Same shape as the course form and for the same reason: the fields come from the
// org's `trainingSessions` schema and are rendered by SchemaForm, so nothing here is
// per-field markup.
//
// The one thing worth noting is the course picker. It is NOT hand-built here — the
// server upgraded `courseCode` from a free-text field to a `select` populated from the
// live catalogue before handing this schema over (see `withCatalogueOptions`), so the
// dropdown and its "must be one of these" validation both come from the schema engine.
// A picker written here would be a second list of course codes that could disagree
// with the catalogue.
// ─────────────────────────────────────────────────────────────────────────────

export interface TrainingSessionFormProps {
  readonly action: (prev: TrainingFormState, form: FormData) => Promise<TrainingFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually record a session at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
  /** Shown when the catalogue is empty and the course field is still free text. */
  readonly catalogueEmpty?: boolean
}

export function TrainingSessionForm({
  action,
  schema,
  siteOptions,
  initialValues = {},
  mode,
  catalogueEmpty = false,
}: TrainingSessionFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_TRAINING_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link
            href="/training/sessions"
            className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
          >
            Back to sessions
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {catalogueEmpty && (
        <div className="clay-inset flex gap-2.5 p-3 text-xs text-ink-600">
          <Info size={15} strokeWidth={1.75} aria-hidden className="mt-px shrink-0" />
          <span>
            There are no courses in the catalogue yet, so the course field is free text. A session
            against a course that does not exist has no validity period behind it, which means no
            certificate issued from it will get an expiry date. Add the course first if you can.
          </span>
        </div>
      )}

      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        disabled={pending}
      />

      <div className="flex items-center gap-3 pt-2">
        <button type="submit" disabled={pending} className="btn-primary">
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Record session'}
        </button>
        <Link href="/training/sessions" className="btn-ghost">
          Cancel
        </Link>
      </div>
    </form>
  )
}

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
