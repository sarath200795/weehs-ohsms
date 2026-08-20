'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import { AlertTriangle, CheckCircle2, Scale, Users } from 'lucide-react'
import type { ModuleSchema } from '@weehs/domain'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import {
  EMPTY_COMMITTEE_FORM_STATE,
  type CommitteeFormState,
} from '@/app/committees/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Constitute or amend a committee.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The fields, their types, their options and their help text all come from the org's
// `committee` schema and are rendered by SchemaForm. Hand-writing them here is how the
// reference implementation ended up with ~60,000 lines of per-module UI and a shared
// form kit that one module out of sixteen used.
//
// So this component is only the parts a schema cannot express: the submit affordance,
// the outcome banner, the server-error wiring, and one explanation the quorum fields
// need because the consequence of getting them wrong is not visible in the fields
// themselves.
//
// ── Why this one is a server action and the meeting form is not ──────────────
//
// A committee record has no sealed fields — the roster, the cadence and the quorum
// numbers all have to stay readable by the server, which is what judges quorum. So this
// form can be a plain `<form action={…}>` and submits without JavaScript. The meeting
// form cannot: its minutes are encrypted in the browser first. See
// committee-meeting-form.tsx.
// ─────────────────────────────────────────────────────────────────────────────

export interface CommitteeFormProps {
  readonly action: (prev: CommitteeFormState, form: FormData) => Promise<CommitteeFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually constitute a committee at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function CommitteeForm({
  action,
  schema,
  siteOptions,
  initialValues = {},
  mode,
}: CommitteeFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_COMMITTEE_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          {state.id ? (
            <Link href={`/committees/${state.id}`} className="underline">
              Appoint its members
            </Link>
          ) : (
            <Link href="/committees" className="underline">
              Back to the register
            </Link>
          )}
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {/* Errors keyed to something the schema does not define — `region`, `members`, a
          stale field name — would otherwise vanish. */}
      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={Object.keys(state.values).length > 0 ? state.values : initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        disabled={pending}
      />

      {/* Said here rather than in a field's help text because it is a consequence of the
          three quorum fields TOGETHER, and a schema's help belongs to one field. */}
      <div className="clay-inset flex items-start gap-3 p-4 text-xs text-ink-600">
        <Scale size={16} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
        <p>
          The quorum numbers are not documentation: a meeting that misses them is not a valid
          meeting and does not count towards the required cadence, so this committee will show as
          overdue however often it gathers. A statutory safety committee cannot be set below the
          statutory floor — the form will say so if you try.
        </p>
      </div>

      <div className="flex items-center gap-3 border-t border-clay-200 pt-5">
        <button type="submit" disabled={pending} className="btn-primary">
          <Users size={15} aria-hidden />
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Constitute committee'}
        </button>
        <Link href="/committees" className="btn-ghost">
          Cancel
        </Link>
      </div>
    </form>
  )
}

/**
 * Server errors with nowhere to land.
 *
 * SchemaForm shows an error beside its field. An error keyed to something the schema does
 * not define at all — `region`, `members[2].side`, a field name since removed — has no
 * input to sit next to, and silently dropping it means a rejected save with no visible
 * reason anywhere on the page.
 */
function Orphans({
  schema,
  state,
}: {
  readonly schema: ModuleSchema
  readonly state: CommitteeFormState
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
