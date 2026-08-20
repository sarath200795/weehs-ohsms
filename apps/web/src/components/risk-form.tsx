'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ModuleSchema } from '@weehs/domain'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import { EMPTY_RISK_FORM_STATE, type RiskFormState } from '@/app/risk/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit a risk assessment.
//
// ── There is no field markup in this file, and that is the point ─────────────
//
// The activity, the hazard, the category, who is at risk, the four matrix ratings,
// the controls and the review date are all declared once in
// packages/domain/src/schema-defaults.ts and rendered by <SchemaForm>. Writing them
// out again here would give the module a private form that drifts from the schema
// the validator and the database use — which is exactly how the reference
// implementation ended up with a shared form kit that one module out of sixteen
// used.
//
// So this component owns only what a schema cannot: the submit affordance, the
// banner, and the explanation of the one cross-field rule.
//
// ── Why the two bands are not previewed live as you type ─────────────────────
//
// It would be genuinely useful, and buying it means lifting SchemaForm's value
// state out of SchemaForm — a second copy of the form's state living in a module
// component, which is the same duplication one layer up. The band is a property of
// the RECORD, so it is rendered on the register from the stored ratings, and the
// residual-≤-inherent rule is stated in the schema's own help text and enforced on
// submit with a message that names both scores.
// ─────────────────────────────────────────────────────────────────────────────

export interface RiskFormProps {
  readonly action: (prev: RiskFormState, form: FormData) => Promise<RiskFormState>
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function RiskForm({
  action,
  schema,
  siteOptions,
  initialValues,
  mode,
}: RiskFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_RISK_FORM_STATE)

  // Server-reported values win on a rejected submit so nothing typed is lost; the
  // stored record is the fallback on first render of an edit.
  const values: FieldValues =
    Object.keys(state.values).length > 0
      ? { ...(initialValues ?? {}), ...state.values }
      : { ...(initialValues ?? {}) }

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link href="/risk" className="underline">
            Back to the register
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      <SchemaForm
        schema={schema}
        initialValues={values}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
      />

      <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-xs text-[var(--color-ink-muted)]">
        Risk is scored as likelihood × severity on a 1–5 scale, giving 1–25:{' '}
        <strong>1–4 Low</strong>, <strong>5–9 Medium</strong>, <strong>10–15 High</strong>,{' '}
        <strong>16–25 Critical</strong>. The residual score cannot be higher than the inherent one,
        because controls reduce risk. Equal scores are accepted — that is how you record a control
        that does not measurably help, and it is a more useful answer than an invented reduction.
      </p>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-[var(--color-ink)] px-4 py-2 text-sm font-medium text-[var(--color-surface)] disabled:opacity-50"
        >
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Create assessment'}
        </button>
        <Link href="/risk" className="text-sm text-[var(--color-ink-muted)] hover:underline">
          Cancel
        </Link>
      </div>
    </form>
  )
}

function Banner({ tone, children }: { tone: 'ok' | 'error'; children: React.ReactNode }) {
  const color = tone === 'ok' ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className="rounded-md border p-3 text-sm"
      style={{ borderColor: color }}
    >
      {children}
    </div>
  )
}
