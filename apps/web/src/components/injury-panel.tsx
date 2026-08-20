'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  orderedFields,
  validateAgainstSchema,
  type FieldError,
  type ModuleSchema,
} from '@weehs/domain'
import { SchemaForm } from './schema-form'
import { UnlockPrompt } from './unlock-prompt'
import {
  NotUnlocked,
  canReadMedical,
  isUnlocked,
  openManyForRead,
  sealForWrite,
  subscribeToLock,
} from '@/lib/key-store'

// ─────────────────────────────────────────────────────────────────────────────
// Injury records for one incident: the only place clinical data is entered or read.
//
// ── Why this is a client component when everything else is server-rendered ────
//
// The server cannot decrypt. It has no medical key and no code path that could obtain
// one, which is the point. So the clinical half of this module is the one part of the app
// that must be assembled in the browser: the server sends ciphertext, this opens it.
//
// The consequence worth knowing: these fields will never appear in a server-rendered PDF
// or an email. An injury report exported as a document has to be generated here, after
// decryption.
//
// ── Withheld is shown, not hidden ─────────────────────────────────────────────
//
// When the reader has no medical key, the fields are absent from the opened record. This
// says so explicitly rather than rendering blanks. For a clinical record the difference is
// material: "you are not permitted to see this" and "nobody recorded this" are different
// statements, and quietly showing the second when the first is true would misinform
// whoever is deciding what to do next.
// ─────────────────────────────────────────────────────────────────────────────

/** Sealed identifiers that also carry a searchable digest. See blind-index.ts. */
const BLIND_INDEXED = ['personId']

export interface InjuryPanelProps {
  readonly incidentId: string
  readonly schema: ModuleSchema
  readonly canCreate: boolean
  /** Whether this incident's classification requires at least one injury record. */
  readonly injuryRequired: boolean
}

type Opened = { readonly id: string; readonly values: Record<string, unknown>; readonly withheld: readonly string[] }

export function InjuryPanel({ incidentId, schema, canCreate, injuryRequired }: InjuryPanelProps) {
  const [unlocked, setUnlocked] = useState(false)
  const [rows, setRows] = useState<Opened[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    setUnlocked(isUnlocked())
    return subscribeToLock(() => setUnlocked(isUnlocked()))
  }, [])

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const res = await fetch(`/api/incidents/${incidentId}/injuries`, { cache: 'no-store' })
      if (!res.ok) throw new Error('Could not load injury records.')

      const body = (await res.json()) as { injuries: Array<Record<string, unknown>> }
      const opened = await openManyForRead(body.injuries, schema, 'injuries')

      setRows(
        opened.map((result, i) => ({
          id: String(body.injuries[i]?.['id'] ?? i),
          values: result.doc,
          withheld: result.withheld,
        })),
      )
    } catch (caught) {
      setLoadError(
        caught instanceof NotUnlocked
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : 'Could not load injury records.',
      )
    }
  }, [incidentId, schema])

  useEffect(() => {
    if (unlocked) void load()
  }, [unlocked, load])

  if (!unlocked) {
    return (
      <section className="space-y-3">
        <Heading injuryRequired={injuryRequired} count={null} />
        <UnlockPrompt purpose="read or add injury records" />
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <Heading injuryRequired={injuryRequired} count={rows?.length ?? null} />

      {!canReadMedical() && (
        <p className="text-xs text-[var(--color-ink-muted)]">
          You can add injury records but not read their clinical detail back. Names, treatment and
          medication are encrypted under a key held by medical and organization admins.
        </p>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-md border p-3 text-sm"
          style={{ borderColor: 'var(--color-severity-critical)' }}
        >
          {loadError}
        </div>
      )}

      {rows?.length === 0 && (
        <div className="rounded-lg border border-dashed border-[var(--color-border)] p-6 text-center">
          <p className="text-sm">No injury records</p>
          {injuryRequired && (
            <p className="mx-auto mt-1 max-w-md text-sm" style={{ color: 'var(--color-severity-high)' }}>
              This incident&rsquo;s classification means somebody was hurt, so it needs at least one.
              Lost-time and severity rates are counted per injured person.
            </p>
          )}
        </div>
      )}

      {rows?.map((row) => (
        <InjuryCard key={row.id} row={row} schema={schema} />
      ))}

      {canCreate && !adding && (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm"
        >
          Add an injury record
        </button>
      )}

      {canCreate && adding && (
        <InjuryForm
          incidentId={incidentId}
          schema={schema}
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false)
            void load()
          }}
        />
      )}
    </section>
  )
}

function Heading({
  injuryRequired,
  count,
}: {
  injuryRequired: boolean
  count: number | null
}) {
  return (
    <div>
      <h2 className="text-sm font-medium">
        Injury records
        {count !== null && <span className="text-[var(--color-ink-muted)]"> · {count}</span>}
      </h2>
      <p className="mt-0.5 text-xs text-[var(--color-ink-muted)]">
        One per injured person. {injuryRequired ? 'Required for this classification.' : 'Optional.'}
      </p>
    </div>
  )
}

function InjuryCard({ row, schema }: { row: Opened; schema: ModuleSchema }) {
  const fields = orderedFields(schema)

  return (
    <div className="rounded-lg border border-[var(--color-border)] p-4">
      <dl className="grid gap-3 sm:grid-cols-2">
        {fields.map((field) => {
          const withheld = row.withheld.includes(field.key)
          const value = row.values[field.key]
          if (!withheld && (value === undefined || value === null || value === '')) return null

          return (
            <div key={field.key}>
              <dt className="text-xs text-[var(--color-ink-muted)]">{field.label}</dt>
              <dd className="mt-0.5 text-sm">
                {withheld ? (
                  // Stated, not blank. "Not permitted" and "not recorded" are different
                  // facts about a clinical record.
                  <span className="italic" style={{ color: 'var(--color-severity-high)' }}>
                    Encrypted — you do not hold the key for this
                  </span>
                ) : Array.isArray(value) ? (
                  value.join(', ')
                ) : (
                  String(value)
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}

function InjuryForm({
  incidentId,
  schema,
  onCancel,
  onSaved,
}: {
  incidentId: string
  schema: ModuleSchema
  onCancel: () => void
  onSaved: () => void
}) {
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setErrors([])
    setMessage(null)

    try {
      const form = new FormData(event.currentTarget)
      const values = readValues(schema, form)

      // ── Validate BEFORE sealing ────────────────────────────────────────────
      //
      // This is the only opportunity to check a clinical value at all: once sealed, the
      // server sees an envelope string and can only confirm that it is sealed. So the
      // full schema runs here, and a failure never reaches the network.
      const clientErrors = validateAgainstSchema(schema, values)
      if (clientErrors.length > 0) {
        setErrors(clientErrors)
        return
      }

      const sealed = await sealForWrite(values, schema, 'injuries', [], BLIND_INDEXED)

      const res = await fetch(`/api/incidents/${incidentId}/injuries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sealed),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string
          fieldErrors?: FieldError[]
          message?: string
        }
        if (body.fieldErrors?.length) setErrors(body.fieldErrors)
        else setMessage(body.message ?? 'The record could not be saved.')
        return
      }

      onSaved()
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked
          ? caught.message
          : 'Something went wrong. The record was not saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="rounded-lg border border-[var(--color-border)] p-4" noValidate>
      <h3 className="text-sm font-medium">New injury record</h3>
      <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
        Clinical fields are encrypted in this browser before they are sent. Nothing readable leaves
        this device.
      </p>

      {message && (
        <div
          role="alert"
          className="mt-3 rounded-md border p-3 text-sm"
          style={{ borderColor: 'var(--color-severity-critical)' }}
        >
          {message}
        </div>
      )}

      <div className="mt-4">
        <SchemaForm schema={schema} serverErrors={errors} />
      </div>

      <div className="mt-5 flex items-center gap-3 border-t border-[var(--color-border)] pt-4">
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-[var(--color-ink)] px-4 py-2 text-sm font-medium text-[var(--color-surface)] disabled:opacity-50"
        >
          {busy ? 'Encrypting and saving…' : 'Save injury record'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="text-sm text-[var(--color-ink-muted)] hover:underline"
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

/** Read form values using the schema as the guide to what exists and its type. */
function readValues(schema: ModuleSchema, form: FormData): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const field of orderedFields(schema)) {
    switch (field.type) {
      case 'boolean':
        values[field.key] = form.get(field.key) !== null
        break
      case 'multiselect': {
        const all = form.getAll(field.key).filter((v): v is string => typeof v === 'string')
        if (all.length > 0) values[field.key] = all
        break
      }
      case 'number': {
        const raw = form.get(field.key)
        if (typeof raw === 'string' && raw.trim() !== '') values[field.key] = Number(raw)
        break
      }
      default: {
        const raw = form.get(field.key)
        if (typeof raw === 'string' && raw.trim() !== '') values[field.key] = raw.trim()
      }
    }
  }

  return values
}
