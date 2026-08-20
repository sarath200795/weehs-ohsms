'use client'

import { useCallback, useEffect, useState } from 'react'
import { orderedFields, type FieldError, type ModuleSchema } from '@weehs/domain'
import { AlertTriangle, EyeOff, BadgeCheck, Inbox, Plus } from 'lucide-react'
import { SchemaForm } from './schema-form'
import { ExpiryDetail } from './training-state-badge'
import { UnlockPrompt } from './unlock-prompt'
import { NotUnlocked, isUnlocked, openManyForRead, sealForWrite, subscribeToLock } from '@/lib/key-store'
import {
  TRAINING_RECORD_COLLECTION,
  certificationState,
  validateTrainingRecordBeforeSealing,
  validityPeriodOf,
  type CertificationState,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Certification records: the only place a named person is written or read.
//
// ── Why this is a client component when the register is server-rendered ───────
//
// The server cannot decrypt. It has no way to obtain a member's key and no code path
// that could, which is the point. So the identity half of this module is assembled in
// the browser: the server sends ciphertext for `personName`, `personId`,
// `certificateNo` and `notes`, and this opens them.
//
// The COMPLIANCE half is not here, deliberately. Who is expired, who expires within
// thirty days, how many at each state — all of that is computed server-side from the
// plaintext fields and rendered by /training without any of this running. That split
// is the whole design: the numbers work locked, the names need a key.
//
// The consequence worth knowing: a person's name will never appear in a
// server-rendered PDF or an emailed report. A certificate printed with a name on it
// has to be generated here, after decryption.
//
// ── Sealing happens HERE, before anything is sent ─────────────────────────────
//
// This is the part that must not be got wrong. A field marked `encrypted:general` in
// the schema whose write path posts plaintext is the worst possible outcome: the form
// shows an "Encrypted" badge, the register reports itself as encrypted, and the
// database holds names in the clear. So the order is fixed and it is enforced inside
// `sealForWrite`: blind indexes first over the plaintext, then seal. The server then
// refuses anything sensitive that arrived unsealed — see validateSealedRecord — which
// is the backstop, not the mechanism.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sealed identifiers that also carry a searchable digest. See
 * packages/crypto/src/blind-index.ts.
 *
 * `personId` only. The competency matrix has to find every record for one employee and
 * the retention sweep has to find a leaver's, and a digest gives exact-match lookup
 * without readability. `certificateNo` is sealed and NOT indexed: nothing looks a
 * record up by it, and an index nobody queries is leakage for free.
 */
const BLIND_INDEXED = ['personId']

export interface TrainingRecordPanelProps {
  /**
   * The record schema, already upgraded with the live course list by
   * `withCatalogueOptions` on the server. Passed in rather than fetched so the client
   * validates against exactly what the server will.
   */
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly canCreate: boolean
  /** Restrict to one session's roll, and pre-fill it on a new record. */
  readonly sessionId?: string | undefined
  /** Pre-fill the site and course when adding to a known session. */
  readonly defaults?: Readonly<Record<string, unknown>> | undefined
  /** Today at the relevant site, for the future-completion check. */
  readonly today: string
  readonly heading: string
  readonly blurb: string
}

interface Opened {
  readonly id: string
  readonly values: Record<string, unknown>
  readonly withheld: readonly string[]
  readonly state: CertificationState
  readonly expiresOn: string | null
  readonly daysUntilExpiry: number | null
}

export function TrainingRecordPanel({
  schema,
  siteOptions,
  canCreate,
  sessionId,
  defaults,
  today,
  heading,
  blurb,
}: TrainingRecordPanelProps) {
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
      const query = sessionId === undefined ? '' : `?sessionId=${encodeURIComponent(sessionId)}`
      const res = await fetch(`/api/training/records${query}`, { cache: 'no-store' })
      if (!res.ok) throw new Error('Could not load certification records.')

      const body = (await res.json()) as { records: Array<Record<string, unknown>> }
      const opened = await openManyForRead(body.records, schema, TRAINING_RECORD_COLLECTION)

      setRows(
        opened.map((result, i) => {
          const raw = body.records[i] ?? {}
          // The state is recomputed from the PLAINTEXT fields, which were never
          // sealed — so this agrees with what the server computed for the register
          // rather than being a second opinion arrived at differently.
          const status = certificationState(
            {
              outcome: String(raw['outcome'] ?? ''),
              expiresOn: (raw['expiresOn'] ?? null) as string | null,
              validityMonths: validityPeriodOf(raw['validityMonths']),
            },
            today,
          )
          return {
            id: String(raw['id'] ?? i),
            values: result.doc,
            withheld: result.withheld,
            state: status.state,
            expiresOn: status.expiresOn,
            daysUntilExpiry: status.daysUntilExpiry,
          }
        }),
      )
    } catch (caught) {
      setLoadError(
        caught instanceof Error ? caught.message : 'Could not load certification records.',
      )
    }
  }, [schema, sessionId, today])

  useEffect(() => {
    if (unlocked) void load()
  }, [unlocked, load])

  if (!unlocked) {
    return (
      <section className="space-y-3">
        <Heading heading={heading} blurb={blurb} count={null} />
        <UnlockPrompt purpose="read or add certification records" />
        <p className="text-xs text-ink-500">
          The expiry counts and the watchlist on the training overview do not need this — they are
          computed from the course, the outcome and the expiry date, none of which are encrypted.
          Only the people&rsquo;s names are.
        </p>
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <Heading heading={heading} blurb={blurb} count={rows?.length ?? null} />

      {loadError && (
        <div
          role="alert"
          className="clay-inset flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={16}
            strokeWidth={2}
            aria-hidden
            className="mt-px shrink-0"
            style={{ color: 'var(--color-severity-critical)' }}
          />
          <div>{loadError}</div>
        </div>
      )}

      {/* A shaped placeholder while the browser opens the envelopes. `rows === null`
          is "not decrypted yet", which is neither an empty register nor an error —
          the three are deliberately distinct states here. */}
      {rows === null && !loadError && (
        <div className="space-y-2" aria-busy>
          <p className="text-sm text-ink-600">Decrypting…</p>
          <div className="skeleton h-24 w-full" />
          <div className="skeleton h-24 w-full" />
        </div>
      )}

      {rows?.length === 0 && (
        <div className="clay-inset p-6 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
            <Inbox size={20} strokeWidth={1.75} />
          </span>
          <p className="mt-3 text-sm font-semibold text-ink-900">No certification records</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">
            One per person per course. The expiry date is worked out from the completion date and
            the course&rsquo;s validity period.
          </p>
        </div>
      )}

      {rows?.map((row, index) => (
        <RecordCard key={row.id} row={row} schema={schema} index={index} />
      ))}

      {canCreate && !adding && (
        <button type="button" onClick={() => setAdding(true)} className="btn-ghost">
          <Plus size={16} strokeWidth={2.25} />
          Add a certification record
        </button>
      )}

      {canCreate && adding && (
        <RecordForm
          schema={schema}
          siteOptions={siteOptions}
          sessionId={sessionId}
          defaults={defaults}
          today={today}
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
  heading,
  blurb,
  count,
}: {
  heading: string
  blurb: string
  count: number | null
}) {
  return (
    <div>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <BadgeCheck size={16} strokeWidth={1.75} className="text-ink-500" />
        {heading}
        {count !== null && <span className="font-normal text-ink-500"> · {count}</span>}
      </h2>
      <p className="mt-0.5 text-xs text-ink-500">{blurb}</p>
    </div>
  )
}

function RecordCard({
  row,
  schema,
  index,
}: {
  row: Opened
  schema: ModuleSchema
  /** Position in the list, for the entrance stagger only. */
  index: number
}) {
  const fields = orderedFields(schema)

  return (
    <div
      className="card p-5"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both` }}
    >
      <div className="mb-3">
        <ExpiryDetail
          state={row.state}
          expiresOn={row.expiresOn}
          daysUntilExpiry={row.daysUntilExpiry}
        />
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        {fields.map((field) => {
          const withheld = row.withheld.includes(field.key)
          const value = row.values[field.key]
          if (!withheld && (value === undefined || value === null || value === '')) return null

          return (
            <div key={field.key}>
              <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">
                {field.label}
              </dt>
              <dd className="mt-0.5 text-sm text-ink-800">
                {withheld ? (
                  // Stated, not blank. "You are not permitted to see this" and
                  // "nobody recorded this" are different facts, and quietly showing
                  // the second when the first is true misinforms whoever is deciding
                  // whether this person may do the work. The wording is unchanged and
                  // the struck-out eye only reinforces it.
                  <span
                    className="inline-flex items-center gap-1.5 italic"
                    style={{ color: 'var(--color-severity-high)' }}
                  >
                    <EyeOff size={14} strokeWidth={2} aria-hidden className="shrink-0" />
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

function RecordForm({
  schema,
  siteOptions,
  sessionId,
  defaults,
  today,
  onCancel,
  onSaved,
}: {
  schema: ModuleSchema
  siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  sessionId: string | undefined
  defaults: Readonly<Record<string, unknown>> | undefined
  today: string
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
      // Carried outside the schema because it is a parent reference the server owns
      // the meaning of, not something a person types.
      if (sessionId !== undefined) values['sessionId'] = sessionId

      // ── Validate BEFORE sealing ────────────────────────────────────────────
      //
      // This is the only opportunity to check the sealed fields at all: once sealed,
      // the server sees an envelope string and can only confirm that it IS an
      // envelope. So the full schema plus the cross-field date rules run here, and a
      // failure never reaches the network.
      const clientErrors = validateTrainingRecordBeforeSealing(schema, values, { today })
      if (clientErrors.length > 0) {
        setErrors(clientErrors)
        return
      }

      const sealed = await sealForWrite(
        values,
        schema,
        TRAINING_RECORD_COLLECTION,
        [],
        BLIND_INDEXED,
      )

      const res = await fetch('/api/training/records', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sealed),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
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
    <form onSubmit={(event) => void submit(event)} className="card p-5" noValidate>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <BadgeCheck size={16} strokeWidth={1.75} className="text-ink-500" />
        New certification record
      </h3>
      <p className="mt-1 text-xs text-ink-500">
        The person&rsquo;s name, ID, certificate number and notes are encrypted in this browser
        before they are sent. The course, the outcome and the expiry date are not — that is what
        lets compliance be counted without anyone decrypting a name.
      </p>
      <p className="mt-1 text-xs text-ink-500">
        Leave the expiry blank to have it worked out from the completion date and the
        course&rsquo;s validity period. Fill it in only for a certificate obtained elsewhere that
        carries its own date.
      </p>

      {message && (
        <div
          role="alert"
          className="clay-inset mt-3 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={16}
            strokeWidth={2}
            aria-hidden
            className="mt-px shrink-0"
            style={{ color: 'var(--color-severity-critical)' }}
          />
          <div>{message}</div>
        </div>
      )}

      <Orphans schema={schema} errors={errors} />

      <div className="mt-4">
        <SchemaForm
          schema={schema}
          initialValues={defaults ? { ...defaults } : {}}
          serverErrors={errors}
          siteOptions={siteOptions}
        />
      </div>

      <div className="mt-5 flex items-center gap-3 border-t border-clay-200 pt-4">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? 'Encrypting and saving…' : 'Save certification'}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost">
          Cancel
        </button>
      </div>
    </form>
  )
}

/**
 * Errors keyed to something the schema does not define.
 *
 * `sessionId` is set outside the form, and the server can report against `region` or
 * `courseCode` in ways SchemaForm has no input for. Dropping those silently means a
 * rejected save with no visible reason anywhere on the page.
 */
function Orphans({
  schema,
  errors,
}: {
  readonly schema: ModuleSchema
  readonly errors: readonly FieldError[]
}) {
  const known = new Set(schema.fields.map((f) => f.key))
  const orphans = errors.filter((e) => !known.has(e.field))
  if (orphans.length === 0) return null

  return (
    <div
      role="alert"
      className="clay-inset mt-3 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
      style={{ borderLeftColor: 'var(--color-severity-critical)' }}
    >
      <AlertTriangle
        size={16}
        strokeWidth={2}
        aria-hidden
        className="mt-px shrink-0"
        style={{ color: 'var(--color-severity-critical)' }}
      />
      <ul className="space-y-1">
        {orphans.map((e) => (
          <li key={`${e.field}:${e.message}`}>{e.message}</li>
        ))}
      </ul>
    </div>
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
        // Blank means "not answered", not zero. A score of 0 is a real measurement
        // and a blank one is not, so coercing '' to 0 would record a fail as a mark.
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
