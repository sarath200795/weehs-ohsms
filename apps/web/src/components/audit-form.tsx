'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ModuleSchema } from '@weehs/domain'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { SchemaForm, type FieldValues } from '@/components/schema-form'
import { EMPTY_AUDIT_FORM_STATE, type AuditFormState } from '@/app/audits/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Plan or edit an internal audit.
//
// ── There is no per-field markup in this file, and that is the point ──────────
//
// The fields, their types, their options and their conditional visibility all come
// from the org's `audit` schema and are rendered by SchemaForm. Hand-writing them
// here is how the reference implementation ended up with a 1,227-line
// InternalAudit.jsx containing six hand-built forms, and a shared form kit that one
// module out of sixteen used.
//
// So this component is only the parts a schema cannot express: the submit
// affordance, the outcome banner, and the server-error wiring. One component for
// both planning and editing, because the fields and the validation are identical
// and two copies would drift.
//
// ── Why this form does not encrypt anything ──────────────────────────────────
//
// Every field on an audit is plain. An audit is a planned activity, not an
// allegation: the standard, the scope, the dates and the auditor are the published
// programme, and the register has to be sortable by date and filterable by
// standard, which ciphertext is not. The sensitive material is in the FINDINGS,
// and audit-findings-panel.tsx seals it before it leaves the browser.
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditFormProps {
  readonly action: (prev: AuditFormState, form: FormData) => Promise<AuditFormState>
  readonly schema: ModuleSchema
  /** Sites this caller may actually plan an audit at. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly initialValues?: FieldValues
  readonly mode: 'create' | 'edit'
}

export function AuditForm({
  action,
  schema,
  siteOptions,
  initialValues = {},
  mode,
}: AuditFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_AUDIT_FORM_STATE)

  return (
    <form action={formAction} className="mt-6 space-y-6" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}
          {state.auditId ? (
            <>
              {' · '}
              <Link
                href={`/audits/${state.auditId}` as '/audits'}
                className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
              >
                Open the audit
              </Link>
            </>
          ) : null}
          {' · '}
          <Link
            href="/audits"
            className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
          >
            Back to the programme
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      {/* Errors keyed to something the schema does not define — `region`,
          `status`, a stale field name — would otherwise vanish. */}
      <Orphans schema={schema} fieldErrors={state.fieldErrors} />

      <SchemaForm
        schema={schema}
        initialValues={initialValues}
        serverErrors={state.fieldErrors}
        siteOptions={siteOptions}
        disabled={pending}
      />

      <div className="flex items-center gap-3 border-t border-clay-200 pt-5">
        <button type="submit" disabled={pending} className="btn-primary">
          {pending ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Add to the audit programme'}
        </button>
        <Link href="/audits" className="btn-ghost">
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
  fieldErrors,
}: {
  readonly schema: ModuleSchema
  readonly fieldErrors: AuditFormState['fieldErrors']
}) {
  const known = new Set(schema.fields.map((f) => f.key))
  const orphans = fieldErrors.filter((e) => !known.has(e.field))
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
