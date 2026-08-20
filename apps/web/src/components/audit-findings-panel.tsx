'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FINDING_MODULE_ID,
  clauseRefOf,
  findingState,
  findingSummary,
  isNonconformity,
  orderedFields,
  responseStatus,
  sortFindingsByGrade,
  summariseFindings,
  validateAgainstSchema,
  validateFinding,
  type FieldError,
  type FindingType,
  type ModuleSchema,
} from '@weehs/domain'
import {
  AlertTriangle,
  ClipboardList,
  EyeOff,
  Inbox,
  Plus,
  ShieldCheck,
} from 'lucide-react'
import { SchemaForm } from './schema-form'
import { UnlockPrompt } from './unlock-prompt'
import {
  FindingStateBadge,
  FindingTypeBadge,
  ResponseDueBadge,
  SeverityBadge,
} from './audit-finding-badge'
import {
  NotUnlocked,
  isUnlocked,
  openManyForRead,
  sealForWrite,
  subscribeToLock,
} from '@/lib/key-store'

// ─────────────────────────────────────────────────────────────────────────────
// The findings beneath one audit: raising them, answering them, verifying them.
//
// ── Why this is a client component when the rest of the module is server-rendered
//
// FINDING_SCHEMA marks `description`, `evidence` and `rootCause` as
// encrypted:general — a nonconformity narrative names the person who did not
// follow the procedure, quotes what they said in the interview, and asserts fault
// before anything is verified. Sealing has to happen where the keys are, which is
// here, and the keys never reach the server.
//
// The consequence worth stating: a field declared encrypted whose form writes
// plaintext is the WORST possible outcome — protection announced and never
// applied, with no error anywhere to reveal it. That is exactly what happened to
// the incident narrative for a while (see the header of incident-wizard.tsx). So:
//
//   Writing: values are validated in full — schema rules AND the cross-field
//   grading rules — and only then sealed and posted as JSON. A server action
//   cannot be used, because its payload is a form the server itself reads.
//
//   Reading: what arrives from the server is ciphertext, so it is opened here
//   before anything is rendered. Until that finishes there is nothing sensible to
//   show, which is why the panel waits rather than printing envelope strings.
//
//   Withheld is SAID, not blanked. "You do not hold the key for this" and "nobody
//   wrote anything" are different facts about a nonconformity, and showing the
//   second when the first is true would misinform whoever decides what to do next.
//
// ── Why validation runs here as well as on the server ────────────────────────
//
// It is the SAME functions — validateAgainstSchema and validateFinding from
// packages/domain — not a re-implementation. Here they run over PLAINTEXT, which
// is the only moment anything can check that a major nonconformity records the
// ground that makes it major. Afterwards the server can confirm the fields are
// sealed and little else. A second hand-written validator would be a second thing
// that can disagree with the database.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The AAD context string, bound into every seal and every open.
 *
 * It has to be IDENTICAL on both paths or every value becomes unopenable: the
 * envelope binds `{ orgId, collection, fieldPath }` as additional authenticated
 * data, so a mismatch is an authentication failure rather than wrong plaintext.
 * The module id is used rather than the literal subcollection name ('findings')
 * because it is the value that cannot drift — it is what getSchema is keyed by.
 */
const AAD_COLLECTION = FINDING_MODULE_ID

/**
 * The fields the auditee fills in when answering, in the reference's own order.
 *
 * The reference's modal is six numbered questions; five of them are here.
 * "6. Objective Evidence (Optional)" is a file upload and is not — see item 2 in
 * the header of schemas/internal-audit.ts.
 */
const RESPONSE_KEYS = ['rootCause', 'correction', 'capa', 'owner', 'targetDate', 'actionRef']

/**
 * The ones the reference's modal refuses to save without.
 *
 * "Please fill all required fields, including CAPA Owner and Date." They are
 * OPTIONAL in the full schema, because a finding is RAISED before it is answered
 * and an auditor has no CAPA to give yet; by the time somebody is on this form the
 * moment has changed. Same field, different moment. `actionRef` is absent from
 * this set deliberately: the Action Tracker row is raised separately and a response
 * must not be blocked on it existing yet.
 */
const REQUIRED_WHEN_ANSWERING = new Set(['rootCause', 'correction', 'capa', 'owner', 'targetDate'])

export interface AuditFindingsPanelProps {
  readonly auditId: string
  readonly auditRefNo: string
  /** The org's `auditFindings` schema. */
  readonly schema: ModuleSchema
  /** The audit's declared clause scope, for the cross-field check. */
  readonly clausesInScope: readonly string[]
  readonly canWrite: boolean
  /** Today at the AUDIT's site, for response deadlines. Not the browser's date. */
  readonly today: string
}

interface Row {
  readonly id: string
  readonly values: Record<string, unknown>
  readonly withheld: readonly string[]
}

export function AuditFindingsPanel({
  auditId,
  auditRefNo,
  schema,
  clausesInScope,
  canWrite,
  today,
}: AuditFindingsPanelProps) {
  const [unlocked, setUnlocked] = useState(false)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [raising, setRaising] = useState(false)

  useEffect(() => {
    setUnlocked(isUnlocked())
    return subscribeToLock(() => setUnlocked(isUnlocked()))
  }, [])

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const res = await fetch(`/api/audits/${auditId}/findings`, { cache: 'no-store' })
      if (!res.ok) throw new Error('Could not load the findings for this audit.')

      const body = (await res.json()) as { findings: Array<Record<string, unknown>> }
      const opened = await openManyForRead(body.findings, schema, AAD_COLLECTION)

      setRows(
        opened.map((result, i) => ({
          id: String(body.findings[i]?.['id'] ?? i),
          // The plain fields come from the server document and the opened doc
          // alike; merging keeps `refNo`, `raisedAt` and the timestamps, which
          // openDoc passes through untouched but which are not part of the schema.
          values: { ...body.findings[i], ...result.doc },
          withheld: result.withheld,
        })),
      )
    } catch (caught) {
      setLoadError(
        caught instanceof NotUnlocked
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : 'Could not load the findings for this audit.',
      )
    }
  }, [auditId, schema])

  useEffect(() => {
    if (unlocked) void load()
  }, [unlocked, load])

  const summaries = useMemo(() => (rows ?? []).map((r) => findingSummary(r.values)), [rows])
  const counts = useMemo(() => summariseFindings(summaries), [summaries])

  // Worst grade first: the question this panel answers is "what is wrong here".
  const ordered = useMemo(
    () =>
      sortFindingsByGrade(
        (rows ?? []).map((row) => ({
          row,
          refNo: String(row.values['refNo'] ?? ''),
          findingType: String(row.values['findingType'] ?? ''),
          summary: findingSummary(row.values),
        })),
      ),
    [rows],
  )

  if (!unlocked) {
    return (
      <section className="space-y-3">
        <Heading auditRefNo={auditRefNo} count={null} />
        <UnlockPrompt purpose="read or raise findings on this audit" />
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <Heading auditRefNo={auditRefNo} count={rows?.length ?? null} />

      {rows !== null && rows.length > 0 && <Counts counts={counts} />}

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

      {/* A shaped placeholder rather than a bare word: decryption takes long enough
          on a large audit for a plain "Decrypting…" to read as a stalled page. */}
      {rows === null && !loadError && (
        <div className="space-y-2" aria-busy>
          <p className="text-sm text-ink-600">Decrypting…</p>
          <div className="skeleton h-20 w-full" />
          <div className="skeleton h-20 w-full" />
        </div>
      )}

      {rows?.length === 0 && (
        <div className="clay-inset p-6 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
            <Inbox size={20} strokeWidth={1.75} />
          </span>
          <p className="mt-3 text-sm font-semibold text-ink-900">Nothing recorded yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">
            Record a finding for every clause in scope, including the ones that conformed. A clean
            audit is not an empty one — an empty record cannot be told apart from an audit that
            never took place.
          </p>
        </div>
      )}

      {ordered.map(({ row, summary }, index) => (
        <FindingCard
          key={row.id}
          auditId={auditId}
          findingId={row.id}
          row={row}
          summary={summary}
          schema={schema}
          clausesInScope={clausesInScope}
          canWrite={canWrite}
          today={today}
          index={index}
          onChanged={() => void load()}
        />
      ))}

      {canWrite && !raising && rows !== null && (
        <button type="button" onClick={() => setRaising(true)} className="btn-ghost">
          <Plus size={16} strokeWidth={2.25} />
          Record a finding
        </button>
      )}

      {canWrite && raising && (
        <RaiseFindingForm
          auditId={auditId}
          schema={schema}
          clausesInScope={clausesInScope}
          onCancel={() => setRaising(false)}
          onSaved={() => {
            setRaising(false)
            void load()
          }}
        />
      )}
    </section>
  )
}

function Heading({
  auditRefNo,
  count,
}: {
  readonly auditRefNo: string
  readonly count: number | null
}) {
  return (
    <div>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <ClipboardList size={16} strokeWidth={1.75} className="text-ink-500" />
        Findings
        {count !== null && <span className="font-normal text-ink-500"> · {count}</span>}
      </h2>
      <p className="mt-0.5 text-xs text-ink-500">
        One per clause examined, numbered within {auditRefNo}. What was found and the objective
        evidence are encrypted in this browser before they are sent.
      </p>
    </div>
  )
}

function Counts({ counts }: { readonly counts: Readonly<Record<FindingType, number>> }) {
  const entries = (Object.entries(counts) as Array<[FindingType, number]>).filter(
    ([, n]) => n > 0,
  )
  if (entries.length === 0) return null

  return (
    <ul className="flex flex-wrap gap-2">
      {entries.map(([type, n]) => (
        <li key={type} className="flex items-center gap-1.5 text-xs">
          <span className="font-semibold tabular-nums text-ink-900">{n}</span>
          <FindingTypeBadge type={type} />
        </li>
      ))}
    </ul>
  )
}

// ── One finding ──────────────────────────────────────────────────────────────

function FindingCard({
  auditId,
  findingId,
  row,
  summary,
  schema,
  clausesInScope,
  canWrite,
  today,
  index,
  onChanged,
}: {
  readonly auditId: string
  readonly findingId: string
  readonly row: Row
  readonly summary: ReturnType<typeof findingSummary>
  readonly schema: ModuleSchema
  readonly clausesInScope: readonly string[]
  readonly canWrite: boolean
  readonly today: string
  /** Position in the ordered list, for the entrance stagger only. */
  readonly index: number
  readonly onChanged: () => void
}) {
  const [responding, setResponding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const values = row.values
  const type = String(values['findingType'] ?? '')
  const state = findingState(summary)
  const due = responseStatus(summary, today)

  async function verify() {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/audits/${auditId}/findings/${findingId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intent: 'verify' }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: FieldError[]
          message?: string
        }
        setMessage(body.fieldErrors?.[0]?.message ?? body.message ?? 'Could not verify this finding.')
        return
      }
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  return (
    <article
      className="card p-5"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both` }}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex items-center gap-1.5 font-mono text-xs font-semibold text-ink-900">
          <ClipboardList size={15} strokeWidth={1.75} aria-hidden className="text-ink-400" />
          {String(values['refNo'] ?? findingId)}
        </span>
        <FindingTypeBadge type={type} />
        <SeverityBadge severity={String(values['severity'] ?? '')} />
        <FindingStateBadge state={state} />
        <ResponseDueBadge status={due} />
      </header>

      <p className="mt-2 text-xs text-ink-500">
        Clause {clauseRefOf(values['clauseRef']) || '—'} ·{' '}
        {String(values['clauseRef'] ?? '').slice(clauseRefOf(values['clauseRef']).length).trim() ||
          'no title recorded'}
      </p>

      <dl className="mt-3 space-y-3">
        <Sealed row={row} label="What was found" field="description" />
        <Sealed row={row} label="Objective evidence" field="evidence" />
        {/* The response half is shown for every type, not only a nonconformity:
            the reference opens its corrective-action modal for every finding and
            will not accept a submission until all of them are answered. */}
        <Sealed row={row} label="1. Root cause" field="rootCause" />
        <Sealed row={row} label="2. Immediate correction" field="correction" />
        <Sealed row={row} label="3. Corrective / preventive action" field="capa" />
        <Plain label="4. CAPA owner" value={values['owner']} />
        <Plain label="5. Target closure date" value={values['targetDate']} mono />
        {isNonconformity(type) && (
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              Corrective action
            </dt>
            <dd className="mt-0.5 text-sm text-ink-800">
              {summary.actionRef ? (
                <span className="font-mono text-xs">{summary.actionRef}</span>
              ) : (
                <span className="text-ink-500">
                  Not raised yet. Owner, due date and progress live on the Action Tracker.
                </span>
              )}
            </dd>
          </div>
        )}
      </dl>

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

      {/* Answerable for every type. Verification stays where it was — the
          reference verifies the whole audit record, and per-finding verification
          is only demanded of a real nonconformity at closure. */}
      {canWrite && (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-clay-200 pt-4">
          {!responding && (
            <button type="button" onClick={() => setResponding(true)} className="btn-ghost">
              {state === 'open' ? 'Record the response' : 'Revise the response'}
            </button>
          )}
          {state === 'responded' && (
            <button
              type="button"
              onClick={() => void verify()}
              disabled={busy}
              className="btn-primary"
            >
              <ShieldCheck size={16} strokeWidth={2} />
              {busy ? 'Verifying…' : 'Verify the correction worked'}
            </button>
          )}
          {state === 'responded' && (
            <span className="text-xs text-ink-500">
              Whoever wrote the response cannot verify it — signing off your own correction is what
              makes a CAPA process unauditable.
            </span>
          )}
        </div>
      )}

      {responding && (
        <ResponseForm
          auditId={auditId}
          findingId={findingId}
          schema={schema}
          clausesInScope={clausesInScope}
          current={values}
          onCancel={() => setResponding(false)}
          onSaved={() => {
            setResponding(false)
            onChanged()
          }}
        />
      )}
    </article>
  )
}

/**
 * One field that was never sealed, so there is no "withheld" case to distinguish.
 *
 * `owner` and `targetDate` are plain by design — a CAPA register groups by one and
 * sorts by the other, and derives "overdue" by comparing the date to today, none of
 * which ciphertext supports. Rendered by a separate component rather than by giving
 * `Sealed` a flag, so that a plain field can never be routed through the
 * withheld-vs-empty branch and read as protected when it is not.
 */
function Plain({
  label,
  value,
  mono = false,
}: {
  readonly label: string
  readonly value: unknown
  readonly mono?: boolean
}) {
  const text = typeof value === 'string' ? value.trim() : ''
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</dt>
      <dd className={`mt-0.5 text-sm ${mono ? 'font-mono text-xs' : ''} text-ink-800`}>
        {text === '' ? <span className="text-ink-500">Not answered yet</span> : text}
      </dd>
    </div>
  )
}

/**
 * One sealed field, or a statement that it could not be read.
 *
 * A blank would say "nobody wrote anything", which for a nonconformity narrative
 * is a materially different claim from "you may not read this". openDoc reports
 * the second in `withheld`, so it is rendered explicitly.
 */
function Sealed({
  row,
  label,
  field,
}: {
  readonly row: Row
  readonly label: string
  readonly field: string
}) {
  const withheld = row.withheld.includes(field)
  const value = row.values[field]
  const empty = value === undefined || value === null || value === ''

  if (!withheld && empty) return null

  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap text-sm text-ink-800">
        {withheld ? (
          /* The wording is unchanged and the icon only reinforces it: a struck-out
             eye says "withheld from you", which is a different fact from an empty
             field and must not be allowed to read as one. */
          <span
            className="inline-flex items-center gap-1.5 italic"
            style={{ color: 'var(--color-severity-high)' }}
          >
            <EyeOff size={14} strokeWidth={2} aria-hidden className="shrink-0" />
            Encrypted — this could not be decrypted with the keys you hold
          </span>
        ) : (
          String(value)
        )}
      </dd>
    </div>
  )
}

// ── Raising a finding ────────────────────────────────────────────────────────

function RaiseFindingForm({
  auditId,
  schema,
  clausesInScope,
  onCancel,
  onSaved,
}: {
  readonly auditId: string
  readonly schema: ModuleSchema
  readonly clausesInScope: readonly string[]
  readonly onCancel: () => void
  readonly onSaved: () => void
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
      const values = readValues(schema, new FormData(event.currentTarget))

      // ── Validated BEFORE sealing ──────────────────────────────────────────
      //
      // This is the only opportunity to check the narrative at all: once sealed,
      // the server sees an envelope and can confirm only that it IS an envelope.
      // The grading rules run here too, because refusing a major nonconformity
      // that records no ground for being major needs the whole record readable.
      const schemaErrors = validateAgainstSchema(schema, values)
      const rejected = new Set(schemaErrors.map((e) => e.field))
      const crossErrors = validateFinding(values, { clausesInScope }).filter(
        (e) => !rejected.has(e.field),
      )
      const all = [...schemaErrors, ...crossErrors]
      if (all.length > 0) {
        setErrors(all)
        return
      }

      const sealed = await sealForWrite(values, schema, AAD_COLLECTION)

      const res = await fetch(`/api/audits/${auditId}/findings`, {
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
        else setMessage(body.message ?? 'The finding could not be saved.')
        return
      }

      onSaved()
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked
          ? caught.message
          : 'Something went wrong. The finding was not saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="card p-5" noValidate>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <ClipboardList size={16} strokeWidth={1.75} className="text-ink-500" />
        New finding
      </h3>
      <p className="mt-1 text-xs text-ink-500">
        What was found, the objective evidence and the cause are encrypted in this browser before
        they are sent. Nothing readable leaves this device.
      </p>

      <Banner message={message} />
      <Orphans schema={schema} fieldErrors={errors} />

      <div className="mt-4">
        <SchemaForm schema={schema} serverErrors={errors} disabled={busy} />
      </div>

      <div className="mt-5 flex items-center gap-3 border-t border-clay-200 pt-4">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? 'Encrypting and saving…' : 'Record the finding'}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost">
          Cancel
        </button>
      </div>
    </form>
  )
}

// ── Answering a finding ──────────────────────────────────────────────────────

/**
 * The auditee's half of a finding.
 *
 * This is the reference's "Submit Corrective Action" modal: six numbered
 * questions, of which five are captured here (the sixth is a file upload).
 *
 * ── Why this is SchemaForm over a subset, not hand-written inputs ────────────
 *
 * Rendering five inputs by hand would be shorter and would lose the "Encrypted"
 * badge, the help text, the required marker and the error wiring — and would be a
 * second place that decides what a response consists of. Deriving a sub-schema
 * keeps one definition.
 *
 * Three adjustments are made to the derived fields, all deliberate:
 *
 *   `visibleWhen` is dropped. `actionRef` is shown only for a nonconformity in the
 *   full schema, and a condition pointing at a field that is not in this subset
 *   evaluates to HIDDEN (see isVisible) — it would never render. The grade is
 *   already fixed by the time anyone is answering.
 *
 *   REQUIRED_WHEN_ANSWERING become required, matching the reference's modal.
 *
 *   The fields are re-sorted into the reference's 1..5 order, because the numbering
 *   lives in the labels and the org can reorder `schema.fields` underneath it.
 */
function ResponseForm({
  auditId,
  findingId,
  schema,
  clausesInScope,
  current,
  onCancel,
  onSaved,
}: {
  readonly auditId: string
  readonly findingId: string
  readonly schema: ModuleSchema
  readonly clausesInScope: readonly string[]
  readonly current: Record<string, unknown>
  readonly onCancel: () => void
  readonly onSaved: () => void
}) {
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const responseSchema: ModuleSchema = useMemo(
    () => ({
      ...schema,
      fields: schema.fields
        .filter((f) => RESPONSE_KEYS.includes(f.key))
        .map((f) => ({
          ...f,
          visibleWhen: undefined,
          required: REQUIRED_WHEN_ANSWERING.has(f.key) ? true : f.required,
        }))
        // The reference's numbered order. `schema.fields` is ordered by the org's
        // own `order`, which an admin can rearrange; the modal's 1..5 numbering is
        // in the LABELS, so a reordered schema would print them out of sequence.
        .sort((a, b) => RESPONSE_KEYS.indexOf(a.key) - RESPONSE_KEYS.indexOf(b.key)),
    }),
    [schema],
  )

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setErrors([])
    setMessage(null)

    try {
      const values = readValues(responseSchema, new FormData(event.currentTarget))

      const schemaErrors = validateAgainstSchema(responseSchema, values)
      if (schemaErrors.length > 0) {
        setErrors(schemaErrors)
        return
      }

      // The cross-field rules run over the MERGED record. A response cannot
      // change the grade, but it can add an `actionRef` — and an action reference
      // on a conforming finding is refused, which is a rule about a field the
      // response does not include.
      const crossErrors = validateFinding({ ...current, ...values }, { clausesInScope })
      if (crossErrors.length > 0) {
        setErrors(crossErrors)
        return
      }

      // Sealed against the FULL schema, not the subset: sealForWrite derives what
      // to seal from the schema's sensitivity, and a subset that had lost a field
      // would send it in the clear. Only the keys present in `values` are touched.
      const sealed = await sealForWrite(values, schema, AAD_COLLECTION)

      const res = await fetch(`/api/audits/${auditId}/findings/${findingId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intent: 'respond', ...sealed }),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: FieldError[]
          message?: string
        }
        if (body.fieldErrors?.length) setErrors(body.fieldErrors)
        else setMessage(body.message ?? 'The response could not be saved.')
        return
      }

      onSaved()
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked
          ? caught.message
          : 'Something went wrong. The response was not saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  // Only plaintext values are seeded. A withheld field would seed as undefined and
  // render empty, and saving would then replace real content with nothing — the
  // same hazard incident-wizard.tsx blocks submission over.
  const initialValues: Record<string, unknown> = {}
  for (const key of RESPONSE_KEYS) {
    const value = current[key]
    if (typeof value === 'string' && value !== '') initialValues[key] = value
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="clay-inset mt-4 p-4" noValidate>
      <h4 className="text-sm font-semibold text-ink-900">Response</h4>
      <p className="mt-1 text-xs text-ink-500">
        Saving a revised response clears any previous verification — a changed response has not
        been checked.
      </p>

      <Banner message={message} />
      <Orphans schema={responseSchema} fieldErrors={errors} />

      <div className="mt-4">
        <SchemaForm
          schema={responseSchema}
          initialValues={initialValues}
          serverErrors={errors}
          disabled={busy}
        />
      </div>

      <div className="mt-5 flex items-center gap-3 border-t border-clay-200 pt-4">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? 'Encrypting and saving…' : 'Save the response'}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost">
          Cancel
        </button>
      </div>
    </form>
  )
}

// ── Shared bits ──────────────────────────────────────────────────────────────

function Banner({ message }: { readonly message: string | null }) {
  if (message === null) return null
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
      <div>{message}</div>
    </div>
  )
}

/**
 * Errors with no input to sit beside.
 *
 * The grading rules key their message to `findingType`, which is a field — but a
 * refusal keyed to `verifiedBy`, or to a field removed since the page loaded, has
 * nowhere to land, and dropping it means a rejected save with no visible reason.
 */
function Orphans({
  schema,
  fieldErrors,
}: {
  readonly schema: ModuleSchema
  readonly fieldErrors: readonly FieldError[]
}) {
  const known = new Set(schema.fields.map((f) => f.key))
  const orphans = fieldErrors.filter((e) => !known.has(e.field))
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
        // An unchecked box submits nothing, which for a boolean means no rather
        // than unanswered. It matters here: the grading grounds are booleans, and
        // "not ticked" has to reach the validator as false so a major
        // nonconformity with no ground can be refused.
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
