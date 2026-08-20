'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import { AlertTriangle, CheckCircle2, Scale, Siren } from 'lucide-react'
import type { ModuleSchema } from '@weehs/domain'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import { EMPTY_DRILL_FORM_STATE, type DrillFormState } from '@/app/drills/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Schedule / record a mock drill.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The scenario and its sub-type, the dates, the commander, the timings, the
// headcounts, the assembly point, the filed outcome, the score and the debrief all
// come from the org's `drills` schema and are rendered by SchemaForm — including the
// conditional visibility that hides the evacuation fields for a lockdown scenario and
// shows the fire-source select for a fire drill and nothing else. Hand-writing them
// here is how the reference implementation ended up with a 672-line recorder page per
// module and a shared form kit that one module out of sixteen used.
//
// So this component owns only the parts a schema cannot express: the submit
// affordance, the outcome banner, the server-error wiring, and the one explanation
// that has to sit beside the form rather than inside a field's help text.
//
// ── Why the pass/fail result is not previewed live as you type ────────────────
//
// It would be genuinely useful, and buying it means lifting SchemaForm's value state
// out of SchemaForm — a second copy of the form's state living in a module component,
// which is the same duplication one layer up. The outcome is a property of the
// RECORD, so it is rendered from the stored values on the programme list and on the
// drill's own page, and the criteria are stated below so nobody is surprised by the
// grade they get.
// ─────────────────────────────────────────────────────────────────────────────

export interface DrillFormProps {
  readonly action: (prev: DrillFormState, form: FormData) => Promise<DrillFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually record a drill at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  /** Members offered for the incident-commander field. */
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function DrillForm({
  action,
  schema,
  siteOptions,
  userOptions,
  initialValues = {},
  mode,
}: DrillFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_DRILL_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link href="/drills" className="underline">
            Back to the programme
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {/* Errors keyed to something the schema does not define — `region`, `status`, a
          stale field name — would otherwise vanish, leaving a rejected save with no
          visible reason anywhere on the page. */}
      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        userOptions={userOptions}
        disabled={pending}
      />

      <div className="clay-inset flex items-start gap-3 p-4 text-xs text-ink-600">
        <Scale size={16} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
        <p>
          The <strong>result</strong> is worked out from what you record, not chosen: it passes
          only if the building cleared inside its target time, everybody was accounted for, and the
          assembly point was confirmed. <strong>Any one failure fails the drill</strong> — a
          building that emptied in ninety seconds with four people unaccounted for has not passed,
          because the sweep did not happen. The <strong>Outcome</strong> you pick is a separate
          thing: it is the grade the site files, kept beside the computed result rather than
          instead of it, and where the two disagree the programme list says so. Leave the date it
          happened blank until it has; a drill with only a planned date counts as scheduled, and
          once that date passes it counts as missed.
        </p>
      </div>

      <div className="flex items-center gap-3 border-t border-clay-200 pt-5">
        <button type="submit" disabled={pending} className="btn-primary">
          <Siren size={15} aria-hidden />
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add to the programme'}
        </button>
        <Link href="/drills" className="btn-ghost">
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
  readonly state: DrillFormState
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
