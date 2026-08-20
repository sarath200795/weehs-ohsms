'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Cctv, CheckCircle2 } from 'lucide-react'
import type { ModuleSchema } from '@weehs/domain'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import { EMPTY_CAMERA_FORM_STATE, type CameraFormState } from '@/app/cctv/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit a camera.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The fields, their types, their options and their conditional visibility all come
// from the org's `cctv` schema and are rendered by SchemaForm. Hand-writing them
// here is how the reference implementation ended up with ~60,000 lines of per-module
// UI and a shared form kit that one module out of sixteen used.
//
// So this component is only the parts a schema cannot express: the submit
// affordance, the outcome banner, and the server-error wiring. One component for
// both create and edit, because the fields and the validation are identical and two
// copies would drift.
//
// Note that no encryption happens here, unlike the footage-request form. Every
// camera field is `plain`, deliberately — a camera's location and coverage area are
// what a footage request is resolved against, so sealing them would mean answering
// "which camera saw the loading bay" by downloading the register and decrypting it
// in a browser. Because nothing is sealed, an ordinary server action works and the
// form submits without JavaScript.
// ─────────────────────────────────────────────────────────────────────────────

export interface CameraFormProps {
  readonly action: (prev: CameraFormState, form: FormData) => Promise<CameraFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually place a camera at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function CameraForm({
  action,
  schema,
  siteOptions,
  initialValues = {},
  mode,
}: CameraFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_CAMERA_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link href="/cctv" className="underline">
            Back to the register
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {/* Errors keyed to something the schema does not define — `region`, `status`,
          a stale field name — would otherwise vanish. */}
      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        disabled={pending}
      />

      <div className="flex items-center gap-3 border-t border-clay-200 pt-5">
        <button type="submit" disabled={pending} className="btn-primary">
          <Cctv size={15} aria-hidden />
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add to register'}
        </button>
        <Link href="/cctv" className="btn-ghost">
          Cancel
        </Link>
      </div>
    </form>
  )
}

/**
 * Server errors with nowhere to land.
 *
 * SchemaForm shows an error beside its field. An error keyed to something the schema
 * does not define at all — `region`, `status`, a field name that has since been
 * removed — has no input to sit next to, and silently dropping it means a rejected
 * save with no visible reason anywhere on the page.
 */
function Orphans({
  schema,
  state,
}: {
  readonly schema: ModuleSchema
  readonly state: CameraFormState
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

/**
 * The outcome of a save.
 *
 * A recessed panel with a severity edge rather than a full outline: the edge is the
 * only part that carries the ok/error distinction, and a full-colour box around a
 * success message shouts as loudly as a failure.
 */
function Banner({ tone, children }: { tone: 'ok' | 'error'; children: React.ReactNode }) {
  const color = tone === 'ok' ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
  const Icon = tone === 'ok' ? CheckCircle2 : AlertTriangle
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className="clay-inset flex items-start gap-3 p-4 text-sm text-ink-700"
      style={{ borderLeft: `3px solid ${color}` }}
    >
      <Icon size={18} className="mt-0.5 shrink-0" style={{ color }} aria-hidden />
      <div>{children}</div>
    </div>
  )
}
