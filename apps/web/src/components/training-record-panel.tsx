'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  orderedFields,
  recordStatus,
  validateTrainingRecordBeforeSealing,
  TRAINING_RECORD_COLLECTION,
  type FieldError,
  type MatrixCellStatus,
  type ModuleSchema,
} from '@weehs/domain'
import { AlertTriangle, BadgeCheck, Check, EyeOff, Inbox, Plus } from 'lucide-react'
import { SchemaForm } from './schema-form'
import { ExpiryDetail } from './training-state-badge'
import { UnlockPrompt } from './unlock-prompt'
import {
  NotUnlocked,
  isUnlocked,
  openManyForRead,
  sealForWrite,
  subscribeToLock,
} from '@/lib/key-store'

// ─────────────────────────────────────────────────────────────────────────────
// Certification records: the only place a named person is written or read.
//
// ── Why this is a client component when the register is server-rendered ───────
//
// The server cannot decrypt. It has no way to obtain a member's key and no code path
// that could, which is the point. So the identity half of this module is assembled in
// the browser: the server sends ciphertext for `employeeName` and `notes`, and this
// opens them.
//
// The COMPLIANCE half is not here, deliberately. Who is expired, who expires within
// thirty days, how many at each state — all of that is computed server-side from the
// plaintext fields and rendered by /training without any of this running. That split
// is the whole design: the numbers work locked, the names need a key.
//
// ── One submission, N records, N envelopes ───────────────────────────────────
//
// "Log training" picks several employees at once. Each gets its OWN certification
// record, with its own expiry date and its own separately-sealed name — so this
// component seals once per selected employee and posts the whole list. The server
// could not fan out from a single payload even if it wanted to: it has no key, so it
// could not produce the sealed name for the second person.
//
// ── Sealing happens HERE, before anything is sent ─────────────────────────────
//
// This is the part that must not be got wrong. A field marked `encrypted:general` in
// the schema whose write path posts plaintext is the worst possible outcome: the form
// shows an "Encrypted" badge, the register reports itself as encrypted, and the
// database holds names in the clear. The server then refuses anything sensitive that
// arrived unsealed — see validateSealedRecord — which is the backstop, not the
// mechanism.
//
// ── There is no blind index any more ─────────────────────────────────────────
//
// The sealed `personId` it indexed is gone: a record is bound to a member by a
// plaintext `employeeUid`, so "every record for one employee" is an ordinary indexed
// equality query and needs no digest. One less thing leaking, and one less ordering
// constraint to get wrong.
// ─────────────────────────────────────────────────────────────────────────────

export interface Employee {
  readonly uid: string
  readonly name: string
  readonly email: string
}

export interface TrainingRecordPanelProps {
  /**
   * The record schema, already upgraded with the live course list by
   * `withCatalogueOptions` on the server. Passed in rather than fetched so the client
   * validates against exactly what the server will.
   */
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly roster: readonly Employee[]
  readonly canCreate: boolean
  /** Today, for the future-completion check and for judging expiry. */
  readonly today: string
  readonly heading: string
  readonly blurb: string
}

interface Opened {
  readonly id: string
  readonly values: Record<string, unknown>
  readonly withheld: readonly string[]
  readonly state: MatrixCellStatus
  readonly expiresOn: string | null
  readonly daysUntilExpiry: number | null
}

/**
 * `employeeName` is derived from the chosen member rather than typed, so it is not
 * rendered as an input — but it IS in the schema, because that is what makes
 * `sealForWrite` seal it. The form therefore renders the schema minus this one field
 * and the submit path adds it back.
 */
const DERIVED_FIELDS = new Set(['employeeName'])

const formSchemaOf = (schema: ModuleSchema): ModuleSchema => ({
  ...schema,
  fields: schema.fields.filter((f) => !DERIVED_FIELDS.has(f.key)),
})

export function TrainingRecordPanel({
  schema,
  siteOptions,
  roster,
  canCreate,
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
      const res = await fetch('/api/training/records', { cache: 'no-store' })
      if (!res.ok) throw new Error('Could not load certification records.')

      const body = (await res.json()) as { records: Array<Record<string, unknown>> }
      const opened = await openManyForRead(body.records, schema, TRAINING_RECORD_COLLECTION)

      setRows(
        opened.map((result, i) => {
          const raw = body.records[i] ?? {}
          const expiresOn = (raw['expiresOn'] ?? null) as string | null
          // Recomputed from the PLAINTEXT expiry, which was never sealed — so this
          // agrees with what the server computed for the register rather than being a
          // second opinion arrived at differently.
          const state = recordStatus(expiresOn, today)
          return {
            id: String(raw['id'] ?? i),
            values: result.doc,
            withheld: result.withheld,
            state,
            expiresOn,
            daysUntilExpiry:
              expiresOn === null
                ? null
                : Math.round(
                    (Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
                      86_400_000,
                  ),
          }
        }),
      )
    } catch (caught) {
      setLoadError(
        caught instanceof Error ? caught.message : 'Could not load certification records.',
      )
    }
  }, [schema, today])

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
          computed from the course, the completion date and the expiry date, none of which are
          encrypted. Only the people&rsquo;s names are.
        </p>
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <Heading heading={heading} blurb={blurb} count={rows?.length ?? null} />

      {loadError && <Alert>{loadError}</Alert>}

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
            <Inbox size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <p className="mt-3 text-sm font-semibold text-ink-900">No certification records</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">
            One per person per course. The expiry date is worked out from the completion date and
            the course&rsquo;s validity period — a course with a validity of 0 issues certificates
            that never expire.
          </p>
        </div>
      )}

      {rows?.map((row, index) => (
        <RecordCard key={row.id} row={row} schema={schema} index={index} />
      ))}

      {canCreate && !adding && (
        <button type="button" onClick={() => setAdding(true)} className="btn-ghost">
          <Plus size={16} strokeWidth={2.25} aria-hidden />
          Log a training
        </button>
      )}

      {canCreate && adding && (
        <RecordForm
          schema={schema}
          siteOptions={siteOptions}
          roster={roster}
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

function Alert({ children }: { readonly children: React.ReactNode }) {
  return (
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
      <div>{children}</div>
    </div>
  )
}

function Heading({
  heading,
  blurb,
  count,
}: {
  readonly heading: string
  readonly blurb: string
  readonly count: number | null
}) {
  return (
    <div>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <BadgeCheck size={16} strokeWidth={1.75} className="text-ink-500" aria-hidden />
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
  readonly row: Opened
  readonly schema: ModuleSchema
  /** Position in the list, for the entrance stagger only. */
  readonly index: number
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
                  // Stated, not blank. "You are not permitted to see this" and "nobody
                  // recorded this" are different facts, and quietly showing the second
                  // when the first is true misinforms whoever is deciding whether this
                  // person may do the work.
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

/**
 * The employee picker.
 *
 * A searchable chip list rather than a multi-select, and capped at MAX_CHIPS matches
 * so it stays responsive with thousands of employees. Selected chips ALWAYS show,
 * however narrow the search — otherwise typing a filter appears to silently drop
 * people who are already chosen, and somebody logs a training for half the room.
 */
const MAX_CHIPS = 60

function EmployeeChips({
  roster,
  picked,
  onToggle,
}: {
  readonly roster: readonly Employee[]
  readonly picked: readonly string[]
  readonly onToggle: (uid: string) => void
}) {
  const [search, setSearch] = useState('')

  const { shown, hidden } = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matches = q
      ? roster.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(q))
      : roster
    const selected = roster.filter((u) => picked.includes(u.uid))
    const rest = matches.filter((u) => !picked.includes(u.uid))
    const capped = rest.slice(0, Math.max(0, MAX_CHIPS - selected.length))
    return { shown: [...selected, ...capped], hidden: Math.max(0, rest.length - capped.length) }
  }, [roster, search, picked])

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-ink-500">
          Employees <span className="text-[var(--color-severity-critical)]">*</span> (
          {picked.length} selected)
        </span>
        {roster.length > 6 && (
          <input
            className="input !w-52 !py-1.5 !text-xs"
            placeholder="Search employees…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search employees"
          />
        )}
      </div>
      <div className="clay-inset flex max-h-40 flex-wrap gap-2 overflow-y-auto p-2.5">
        {shown.map((u) => {
          const selected = picked.includes(u.uid)
          return (
            <button
              key={u.uid}
              type="button"
              aria-pressed={selected}
              onClick={() => onToggle(u.uid)}
              className={`chip transition ${selected ? 'bg-brand-500 text-white' : 'text-ink-600'}`}
            >
              {selected && <Check size={12} strokeWidth={2.5} aria-hidden />}
              {u.name}
            </button>
          )
        })}
        {shown.length === 0 && (
          <span className="px-1 text-xs italic text-ink-500">No employees match.</span>
        )}
        {hidden > 0 && (
          <span className="px-1 py-1 text-xs italic text-ink-500">
            +{hidden} more — refine the search to narrow.
          </span>
        )}
      </div>
    </div>
  )
}

function RecordForm({
  schema,
  siteOptions,
  roster,
  today,
  onCancel,
  onSaved,
}: {
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly roster: readonly Employee[]
  readonly today: string
  readonly onCancel: () => void
  readonly onSaved: () => void
}) {
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [picked, setPicked] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)

  const formSchema = useMemo(() => formSchemaOf(schema), [schema])

  const toggle = (uid: string) =>
    setPicked((p) => (p.includes(uid) ? p.filter((x) => x !== uid) : [...p, uid]))

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setErrors([])
    setMessage(null)

    try {
      const form = new FormData(event.currentTarget)
      const shared = readValues(formSchema, form)

      if (picked.length === 0) {
        setErrors([{ field: 'employeeUid', message: 'Pick at least one employee' }])
        return
      }

      const sealed: Array<Record<string, unknown>> = []
      for (const uid of picked) {
        const employee = roster.find((e) => e.uid === uid)
        const values: Record<string, unknown> = {
          ...shared,
          employeeUid: uid,
          // Derived, never typed — and sealed, because it names a person.
          employeeName: employee?.name ?? '',
        }

        // ── Validate BEFORE sealing ──────────────────────────────────────────
        //
        // This is the only opportunity to check the sealed fields at all: once
        // sealed, the server sees an envelope string and can only confirm that it IS
        // an envelope. A failure never reaches the network.
        const clientErrors = validateTrainingRecordBeforeSealing(schema, values, { today })
        if (clientErrors.length > 0) {
          setErrors(clientErrors)
          return
        }

        sealed.push(await sealForWrite(values, schema, TRAINING_RECORD_COLLECTION))
      }

      const res = await fetch('/api/training/records', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ records: sealed }),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: FieldError[]
          message?: string
        }
        if (body.fieldErrors?.length) setErrors(body.fieldErrors)
        else setMessage(body.message ?? 'The records could not be saved.')
        return
      }

      onSaved()
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked
          ? caught.message
          : 'Something went wrong. Nothing was saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="card p-5" noValidate>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <BadgeCheck size={16} strokeWidth={1.75} className="text-ink-500" aria-hidden />
        Log a training
      </h3>
      <p className="mt-1 text-xs text-ink-500">
        One certification is written for each employee selected, each with its own expiry date. The
        employee&rsquo;s name and the note are encrypted in this browser before they are sent; the
        course, the completion date and the expiry are not — that is what lets compliance be counted
        without anyone decrypting a name.
      </p>
      <p className="mt-1 text-xs text-ink-500">
        The expiry is worked out from the completion date and the course&rsquo;s validity. It cannot
        be typed: a client that chose its own expiry would be choosing its own compliance.
      </p>

      {message && <div className="mt-3">{<Alert>{message}</Alert>}</div>}

      <Orphans schema={formSchema} errors={errors} />

      <div className="mt-4 space-y-4">
        <EmployeeChips roster={roster} picked={picked} onToggle={toggle} />
        <SchemaForm schema={formSchema} serverErrors={errors} siteOptions={siteOptions} />
      </div>

      <div className="mt-5 flex items-center gap-3 border-t border-clay-200 pt-4">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy
            ? 'Encrypting and saving…'
            : picked.length > 1
              ? `Log for ${picked.length} employees`
              : 'Log training'}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost">
          Cancel
        </button>
      </div>
    </form>
  )
}

/**
 * Errors keyed to something the form does not render.
 *
 * `employeeUid` is supplied outside the schema form by the chip picker, and the server
 * can report against `region` or `courseId` in ways SchemaForm has no input for.
 * Dropping those silently means a rejected save with no visible reason anywhere.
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
    <div className="mt-3">
      <Alert>
        <ul className="space-y-1">
          {orphans.map((e) => (
            <li key={`${e.field}:${e.message}`}>{e.message}</li>
          ))}
        </ul>
      </Alert>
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
        // Blank means "not answered", not zero.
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
