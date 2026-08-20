'use client'

import { useActionState, useEffect, useState } from 'react'
import { AlertTriangle, FileVideo, Gavel, Link2, Lock, ShieldQuestion, User } from 'lucide-react'
import type { ModuleSchema } from '@weehs/domain'
import { FootageStatusBadge, FootageWindowBadge } from './cctv-badges'
import { UnlockPrompt } from './unlock-prompt'
import { isUnlocked, openManyForRead, subscribeToLock } from '@/lib/key-store'
import {
  CCTV_FOOTAGE_REQUEST_COLLECTION,
  FOOTAGE_REQUEST_STATUS_LABELS,
  decisionsNewestFirst,
  footageWindowState,
  isFootageRequestStatus,
  type FootageRequest,
} from '@weehs/domain'
import {
  EMPTY_FOOTAGE_DECISION_FORM_STATE,
  type FootageDecisionFormState,
} from '@/app/cctv/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// The footage-request queue, and the decisions taken on it.
//
// ── Why this is a client component ───────────────────────────────────────────
//
// Every request arrives from the server with `justification` and `releaseTo` as
// envelope strings. They are opened HERE, because that is where the keys are — the
// server has never been able to read them and never will.
//
// Two consequences are surfaced rather than hidden:
//
//   Until the keys are unlocked there is nothing sensible to show, so the queue asks
//   for the passphrase rather than rendering rows whose justification is blank —
//   which would read as "no reason given", a materially different statement about a
//   disclosure request.
//
//   A field that could not be decrypted is named as withheld, not shown empty. An
//   approver weighing a request must know the difference between "they gave no
//   reason" and "you may not read the reason they gave".
// ─────────────────────────────────────────────────────────────────────────────

export interface FootageDecisionOption {
  readonly value: string
  readonly label: string
  /** Whether the domain requires a reason for this move. */
  readonly needsReason: boolean
  /** Shown before the click, so the consequence is not a surprise. */
  readonly note?: string | undefined
}

export interface FootageQueueRow {
  readonly request: FootageRequest
  /** Today at the request's own site. Retention is a calendar comparison. */
  readonly today: string
  /** Only the moves this caller may make on this request, from the domain's table. */
  readonly options: readonly FootageDecisionOption[]
  /** Bound to this request's id. Null when the caller may decide nothing. */
  readonly action:
    | ((prev: FootageDecisionFormState, form: FormData) => Promise<FootageDecisionFormState>)
    | null
  /** Whether the signed-in caller raised it — they may not also approve it. */
  readonly isOwnRequest: boolean
}

export function FootageQueue({
  schema,
  rows,
}: {
  readonly schema: ModuleSchema
  readonly rows: readonly FootageQueueRow[]
}) {
  const [unlocked, setUnlocked] = useState(false)
  const [opened, setOpened] = useState<ReadonlyArray<Record<string, unknown>> | null>(null)
  const [withheld, setWithheld] = useState<ReadonlyArray<readonly string[]>>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setUnlocked(isUnlocked())
    return subscribeToLock(() => setUnlocked(isUnlocked()))
  }, [])

  useEffect(() => {
    if (!unlocked) return
    let cancelled = false

    void openManyForRead(
      rows.map((row) => row.request as unknown as Record<string, unknown>),
      schema,
      CCTV_FOOTAGE_REQUEST_COLLECTION,
    )
      .then((results) => {
        if (cancelled) return
        setOpened(results.map((r) => r.doc))
        setWithheld(results.map((r) => r.withheld))
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })

    return () => {
      cancelled = true
    }
  }, [unlocked, rows, schema])

  if (rows.length === 0) {
    return (
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <FileVideo size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm font-semibold text-ink-900">No footage requests</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">
          Requests are raised from a camera’s page, because the camera decides which retention
          window applies.
        </p>
      </div>
    )
  }

  if (!unlocked) {
    return <UnlockPrompt purpose="read footage requests" />
  }

  if (failed) {
    return (
      <div
        role="alert"
        className="clay-inset flex items-start gap-3 p-4"
        style={{ borderLeft: '3px solid var(--color-severity-critical)' }}
      >
        <AlertTriangle
          size={18}
          className="mt-0.5 shrink-0 text-[var(--color-severity-critical)]"
          aria-hidden
        />
        <p className="text-sm text-ink-600">
          The justifications on these requests could not be decrypted, so they are not shown.
          Nothing is missing from the record — your keys cannot open them.
        </p>
      </div>
    )
  }

  if (opened === null) {
    return (
      /* Content-shaped placeholders rather than a bare word: the decrypt is fast but
         not instant, and a line of text that is replaced by four cards is a bigger
         jump than four cards that fill in. */
      <ol className="space-y-4" aria-busy>
        <li className="sr-only">Decrypting…</li>
        {rows.map((row) => (
          <li key={row.request.id} className="skeleton h-32 rounded-3xl" aria-hidden />
        ))}
      </ol>
    )
  }

  return (
    <ol className="space-y-4">
      {rows.map((row, index) => (
        <li
          key={row.request.id}
          /* Capped at eight steps — the disclosure log grows without bound, and a
             stagger that runs the full length of it stops being a cue. */
          style={{
            animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
          }}
        >
          <RequestCard
            row={row}
            plaintext={opened[index] ?? {}}
            withheld={withheld[index] ?? []}
          />
        </li>
      ))}
    </ol>
  )
}

function RequestCard({
  row,
  plaintext,
  withheld,
}: {
  readonly row: FootageQueueRow
  readonly plaintext: Record<string, unknown>
  readonly withheld: readonly string[]
}) {
  const { request } = row
  const window = footageWindowState(request, row.today)
  const status = isFootageRequestStatus(request.status) ? request.status : 'requested'

  const sealedText = (key: 'justification' | 'releaseTo') => {
    if (withheld.includes(key)) return null
    const value = plaintext[key]
    return typeof value === 'string' ? value : null
  }

  const justification = sealedText('justification')
  const releaseTo = sealedText('releaseTo')

  return (
    <article className="card p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
            <FileVideo size={18} strokeWidth={1.75} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-ink-900">
              <span className="font-mono">{request.cameraName}</span> · {request.purpose}
            </h3>
            <p className="mt-0.5 text-xs text-ink-600">
              {/* The camera's `location`, copied onto the request at creation. Named
                  `cameraLocation` here because on a request it is a fact about
                  another record, not about this one. */}
              {request.cameraLocation || 'location not recorded'} · footage{' '}
              <span className="font-mono tabular-nums">{request.footageFrom}</span> to{' '}
              <span className="font-mono tabular-nums">{request.footageTo}</span>
              {request.timeWindowNote ? ` · ${request.timeWindowNote}` : ''}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <FootageStatusBadge status={status} />
          <FootageWindowBadge state={window} />
        </div>
      </header>

      <dl className="clay-inset mt-4 space-y-3 p-4 text-sm">
        <div>
          <dt className="label flex items-center gap-1.5">
            <ShieldQuestion size={13} aria-hidden />
            Why it is needed
          </dt>
          <dd>
            {justification ?? (
              // Named as withheld, never rendered blank. "They gave no reason" and
              // "you may not read the reason" are different facts and an approver
              // must not confuse them.
              <span className="inline-flex items-start gap-1.5 text-[var(--color-severity-high)]">
                <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
                Encrypted — your keys cannot open this. Ask someone who holds the key.
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="label flex items-center gap-1.5">
            <User size={13} aria-hidden />
            To be released to
          </dt>
          <dd>
            {releaseTo ?? (
              <span className="inline-flex items-start gap-1.5 text-[var(--color-severity-high)]">
                <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
                Encrypted — not readable.
              </span>
            )}
          </dd>
        </div>
        {request.linkedRecordRef && (
          <div>
            <dt className="label flex items-center gap-1.5">
              <Link2 size={13} aria-hidden />
              Related record
            </dt>
            <dd className="font-mono text-xs">{request.linkedRecordRef}</dd>
          </div>
        )}
      </dl>

      <p className="mt-3 text-xs text-ink-600">
        Raised by <span className="font-mono">{request.requestedBy}</span>
        {row.isOwnRequest && ' — you. Someone else has to approve it.'}
      </p>

      {request.decisions.length > 0 && (
        <ol className="mt-3 space-y-1.5 border-t border-clay-200 pt-3">
          {decisionsNewestFirst(request).map((decision) => (
            <li key={decision.id} className="flex gap-2 text-xs text-ink-600">
              <Gavel size={13} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
              <span>
                <span className="font-semibold text-ink-900">
                  {FOOTAGE_REQUEST_STATUS_LABELS[decision.to] ?? decision.to}
                </span>{' '}
                by <span className="font-mono">{decision.by}</span> on{' '}
                <span className="font-mono tabular-nums">{decision.at.slice(0, 10)}</span>
                {decision.reason ? ` — ${decision.reason}` : ''}
              </span>
            </li>
          ))}
        </ol>
      )}

      {row.action && row.options.length > 0 && (
        <div className="mt-4 border-t border-clay-200 pt-4">
          <DecisionForm action={row.action} options={row.options} />
        </div>
      )}
    </article>
  )
}

/**
 * Take a decision on one request.
 *
 * Only the moves the domain permits are offered, so the form cannot present a
 * decision the server would refuse — and the reason box becomes required exactly
 * when the domain requires it, rather than always or never.
 */
function DecisionForm({
  action,
  options,
}: {
  readonly action: (
    prev: FootageDecisionFormState,
    form: FormData,
  ) => Promise<FootageDecisionFormState>
  readonly options: readonly FootageDecisionOption[]
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FOOTAGE_DECISION_FORM_STATE)
  const [choice, setChoice] = useState(options[0]?.value ?? '')

  const selected = options.find((o) => o.value === choice)

  return (
    <form action={formAction} className="space-y-3" noValidate>
      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset p-3 text-sm text-ink-700"
          style={{
            borderLeft: `3px solid ${
              state.ok ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
            }`,
          }}
        >
          {state.message}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor={`decision-${options[0]?.value ?? 'x'}`} className="label">
            Decision
          </label>
          <select
            id={`decision-${options[0]?.value ?? 'x'}`}
            name="to"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            disabled={pending}
            className="input"
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={pending} className="btn-primary">
          <Gavel size={15} aria-hidden />
          {pending ? 'Recording…' : 'Record decision'}
        </button>
      </div>

      <div>
        <label htmlFor={`reason-${options[0]?.value ?? 'x'}`} className="label">
          Reason
          {selected?.needsReason && (
            <>
              <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          )}
        </label>
        <p className="-mt-1 mb-1.5 text-xs text-ink-600">
          {/* Said plainly because the reason is NOT encrypted, unlike the
              justification above it. Anyone who can read this request can read the
              decision on it. */}
          Stored in plain text and readable by anyone who can read this request. Keep it about the
          decision, not about people.
        </p>
        <textarea
          id={`reason-${options[0]?.value ?? 'x'}`}
          name="reason"
          rows={2}
          required={selected?.needsReason === true}
          disabled={pending}
          className="input"
        />
      </div>

      {selected?.note && <p className="text-xs text-ink-600">{selected.note}</p>}
    </form>
  )
}
