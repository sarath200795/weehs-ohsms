'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ModuleSchema } from '@weehs/domain'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import {
  EMPTY_EQUIPMENT_FORM_STATE,
  type EquipmentFormState,
} from '@/app/equipment/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit an emergency equipment asset.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The fields, their types, their options and their conditional visibility all come
// from the org's `equipment` schema and are rendered by SchemaForm. Hand-writing
// them here is how the reference implementation ended up with ~60,000 lines of
// per-module UI and a shared form kit that one module out of sixteen used.
//
// So this component is only the parts a schema cannot express: the submit
// affordance, the outcome banner, and the server-error wiring. One component for
// both create and edit, because the fields and the validation are identical and two
// copies would drift.
// ─────────────────────────────────────────────────────────────────────────────

export interface EquipmentFormProps {
  readonly action: (prev: EquipmentFormState, form: FormData) => Promise<EquipmentFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually place an asset at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function EquipmentForm({
  action,
  schema,
  siteOptions,
  initialValues = {},
  mode,
}: EquipmentFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_EQUIPMENT_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link href="/equipment" className="underline">
            Back to the register
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {/* Errors keyed to something the schema does not define — `region`,
          `status`, a stale field name — would otherwise vanish. */}
      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        disabled={pending}
      />

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-[var(--color-ink)] px-4 py-2 text-sm font-medium text-[var(--color-surface)] disabled:opacity-50"
        >
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add to register'}
        </button>
        <Link href="/equipment" className="text-sm text-[var(--color-ink-muted)] hover:underline">
          Cancel
        </Link>
      </div>
    </form>
  )
}

/**
 * Server errors with nowhere to land.
 *
 * SchemaForm shows an error beside its field. An error keyed to something the
 * schema does not define at all — `region`, `status`, a field name that has since
 * been removed — has no input to sit next to, and silently dropping it means a
 * rejected save with no visible reason anywhere on the page.
 */
function Orphans({
  schema,
  state,
}: {
  readonly schema: ModuleSchema
  readonly state: EquipmentFormState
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
