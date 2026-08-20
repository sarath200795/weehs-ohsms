'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ModuleSchema } from '@weehs/domain'
import { AlertTriangle, CalendarClock, CheckCircle2 } from 'lucide-react'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import {
  EMPTY_DOCUMENT_FORM_STATE,
  type DocumentFormState,
} from '@/app/documents/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit a controlled document.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The title, the type, the document number, the version, the dates and the whole
// safety-data-sheet group — including the fact that the SDS fields appear only for
// an SDS — all come from the org's `documents` schema and are rendered by
// SchemaForm. Hand-writing them here is how the reference implementation ended up
// with a shared form kit that one module out of sixteen used.
//
// So this component owns only what a schema cannot express: the submit affordance,
// the outcome banner, the server-error wiring, and the one sentence explaining what
// the review date is for.
//
// One component for both create and edit, because the fields and the validation
// are identical and two copies would drift.
// ─────────────────────────────────────────────────────────────────────────────

export interface DocumentFormProps {
  readonly action: (prev: DocumentFormState, form: FormData) => Promise<DocumentFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually file a document at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function DocumentForm({
  action,
  schema,
  siteOptions,
  userOptions,
  initialValues = {},
  mode,
}: DocumentFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_DOCUMENT_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link href="/documents" className="underline">
            Back to the register
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {/* Errors keyed to something the schema does not define — `region`,
          `versionNo`, a stale field name — would otherwise vanish. */}
      <Orphans schema={schema} state={state} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        userOptions={userOptions}
        disabled={pending}
      />

      <p className="clay-inset flex gap-2.5 p-3 text-xs text-ink-600">
        <CalendarClock size={16} strokeWidth={1.75} aria-hidden className="mt-px shrink-0" />
        <span>
          The <strong>review date</strong> is required, and it is the field the register exists
          for: a document without one appears on no review list and no overdue list, so nobody is
          ever told to look at it again. A <strong>permit</strong> or <strong>certificate</strong>{' '}
          also needs an expiry — whichever of the two falls first is the clock the register counts
          against.
        </span>
      </p>

      <div className="flex items-center gap-3 pt-2">
        <button type="submit" disabled={pending} className="btn-primary">
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add to register'}
        </button>
        <Link href="/documents" className="btn-ghost">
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
 * schema does not define at all — `region`, `supersededByDocumentId`, a field name
 * since removed — has no input to sit next to, and silently dropping it means a
 * rejected save with no visible reason anywhere on the page.
 */
function Orphans({
  schema,
  state,
}: {
  readonly schema: ModuleSchema
  readonly state: DocumentFormState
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
