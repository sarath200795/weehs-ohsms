'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  BUCKET_LABELS,
  actionBucket,
  daysOverdue,
  escalationLevel,
  type ActionBucket,
  type ActionStatus,
  type TrackedAction,
} from '@weehs/domain'
import {
  AlertTriangle,
  Calendar,
  CalendarOff,
  Cctv,
  Check,
  CircleCheckBig,
  ClipboardCheck,
  Clock,
  Flame,
  HeartPulse,
  ListChecks,
  Play,
  Repeat,
  RotateCcw,
  Siren,
  Target,
  TriangleAlert,
  Users,
  type LucideIcon,
} from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// The tracker list.
//
// ── Grouped by urgency, not by module ─────────────────────────────────────────
//
// The obvious layout is a section per source — incidents here, audits there — and it is
// the wrong one. Somebody opening this screen is asking "what is late", and a
// module-grouped list makes them scan six sections to find out. Urgency groups answer the
// question in the first line, and the source is shown on each row for anyone who needs it.
//
// ── Why reopening asks for a reason inline ────────────────────────────────────
//
// Marking an action done is the organisation's record that corrective work happened.
// Reopening says that record was wrong, and an auditor needs to know which — a control
// that failed, or a closure made too early. The domain refuses a reasonless reopen, so
// asking here is what turns that refusal into something a user can complete rather than
// an error they hit.
// ─────────────────────────────────────────────────────────────────────────────

const BUCKET_ORDER: readonly ActionBucket[] = [
  'severely_overdue',
  'overdue',
  'due_soon',
  'scheduled',
  'undated',
  'done',
]

/* ── Bucket identity ──────────────────────────────────────────────────────────
   Icon and tone per urgency group. The tone lives on a `chip` beside the heading
   rather than on the heading text: a coloured heading over kraft reads as a link,
   and the chip also carries the count, so the group's weight is legible without
   relying on the colour at all.

   `undated` is deliberately toned rather than neutral — an action with no due date
   never becomes overdue, so it is the one group that would otherwise look calm
   while being the tracker's blind spot.
   ─────────────────────────────────────────────────────────────────────────── */
const BUCKET_STYLE: Record<ActionBucket, { icon: LucideIcon; chip: string; tile: string }> = {
  severely_overdue: {
    icon: TriangleAlert,
    chip: 'bg-red-50 text-red-700',
    tile: 'bg-red-50 text-red-600',
  },
  overdue: {
    icon: AlertTriangle,
    chip: 'bg-orange-50 text-orange-700',
    tile: 'bg-orange-50 text-orange-600',
  },
  due_soon: {
    icon: Clock,
    chip: 'bg-amber-50 text-amber-700',
    tile: 'bg-amber-50 text-amber-600',
  },
  scheduled: {
    icon: Calendar,
    chip: 'bg-clay-100 text-ink-600',
    tile: 'bg-clay-100 text-ink-500',
  },
  undated: {
    icon: CalendarOff,
    chip: 'bg-amber-50 text-amber-700',
    tile: 'bg-amber-50 text-amber-600',
  },
  done: {
    icon: CircleCheckBig,
    chip: 'bg-emerald-50 text-emerald-700',
    tile: 'bg-emerald-50 text-emerald-600',
  },
}

const SOURCE_LABELS: Record<string, string> = {
  incident: 'Incident',
  illness: 'Illness',
  equipment: 'Equipment',
  drill: 'Drill',
  committee: 'Committee',
  risk: 'Risk assessment',
  audit_finding: 'Audit finding',
  cctv: 'CCTV',
}

/** Leading icon per origin, so a row says where it came from before it is read. */
const SOURCE_ICON: Record<string, LucideIcon> = {
  incident: AlertTriangle,
  illness: HeartPulse,
  equipment: Flame,
  drill: Siren,
  committee: Users,
  risk: Target,
  audit_finding: ClipboardCheck,
  cctv: Cctv,
}

export interface ActionListProps {
  readonly actions: readonly TrackedAction[]
  readonly today: string
  /** True when the query hit its page limit, so the list is not the whole story. */
  readonly truncated: boolean
}

export function ActionList({ actions, today, truncated }: ActionListProps) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reopening, setReopening] = useState<string | null>(null)
  const [reason, setReason] = useState('')

  async function change(id: string, status: ActionStatus, withReason: string | null) {
    setBusy(id)
    setError(null)
    try {
      const res = await fetch(`/api/actions/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status, reason: withReason }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string }
        throw new Error(body.message ?? 'The action could not be updated.')
      }
      setReopening(null)
      setReason('')
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The action could not be updated.')
    } finally {
      setBusy(null)
    }
  }

  const grouped = new Map<ActionBucket, TrackedAction[]>()
  for (const action of actions) {
    const bucket = actionBucket(action, today)
    grouped.set(bucket, [...(grouped.get(bucket) ?? []), action])
  }

  if (actions.length === 0) {
    return (
      <div className="clay-inset mt-6 p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
          <ListChecks size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm font-semibold text-ink-900">No corrective actions</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">
          Actions raised from incidents, audits, drills and inspections appear here.
        </p>
      </div>
    )
  }

  /* The stagger runs across the whole screen rather than restarting per group, so
     the page settles once instead of six times. Incremented as rows are rendered. */
  let row = 0

  return (
    <div className="mt-6 space-y-8">
      {error && (
        <div
          role="alert"
          className="clay-inset flex items-start gap-2.5 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          {error}
        </div>
      )}

      {truncated && (
        <div
          role="note"
          className="clay-inset flex items-start gap-2.5 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          {/* Said out loud. A silently truncated tracker reads as "this is everything",
              which is the one thing a list of outstanding work must never imply. */}
          <span>
            This list hit its size limit, so it is not showing every action. Filter by site or
            source to narrow it.
          </span>
        </div>
      )}

      {BUCKET_ORDER.map((bucket) => {
        const rows = grouped.get(bucket)
        if (!rows || rows.length === 0) return null

        const style = BUCKET_STYLE[bucket]
        const BucketIcon = style.icon

        return (
          <section key={bucket}>
            <h2 className="flex items-center gap-2">
              <span
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-xl ${style.tile}`}
                aria-hidden
              >
                <BucketIcon size={15} strokeWidth={2} />
              </span>
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
                {BUCKET_LABELS[bucket]}
              </span>
              <span className={`chip ${style.chip}`}>{rows.length}</span>
            </h2>

            <ul className="mt-3 space-y-2.5">
              {rows.map((action) => {
                const late = daysOverdue(action, today)
                const level = escalationLevel(action, today)
                const SourceIcon = SOURCE_ICON[action.origin.source] ?? ClipboardCheck
                const delay = row++ * 40

                return (
                  <li
                    key={action.id}
                    className="card p-4 transition-transform duration-200 hover:-translate-y-0.5 hover:shadow-clay-lg"
                    style={{
                      animation: `fadeInUp 300ms var(--ease-emil) ${delay}ms both`,
                      transitionTimingFunction: 'var(--ease-emil)',
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 gap-3">
                        <span
                          className={`grid h-10 w-10 shrink-0 place-items-center rounded-2xl ${style.tile}`}
                          aria-hidden
                        >
                          <SourceIcon size={19} strokeWidth={1.75} />
                        </span>

                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-ink-900">{action.title}</p>

                          <p className="mt-0.5 text-xs text-ink-600">
                            {SOURCE_LABELS[action.origin.source] ?? action.origin.source}
                            {action.origin.reference && ` · ${action.origin.reference}`}
                            {action.origin.siteId && ` · ${action.origin.siteId}`}
                            {' · '}
                            {action.kind === 'corrective' ? 'Corrective' : 'Preventive'}
                          </p>

                          <p className="mt-1 text-xs text-ink-700">
                            {action.ownerName || 'Unassigned'}
                            {action.dueDate ? ` · due ${action.dueDate}` : ' · no due date'}
                            {late !== null && (
                              <span className="font-semibold text-orange-700">
                                {' '}
                                · {late} day{late === 1 ? '' : 's'} late
                              </span>
                            )}
                          </p>

                          {/* Only shown once it means something. A tracker that labels every
                              row with an escalation level teaches people to ignore the label. */}
                          {level === 'manager' && (
                            <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-orange-700">
                              <AlertTriangle size={13} strokeWidth={2} className="shrink-0" />
                              Overdue beyond a week — should be with a manager.
                            </p>
                          )}
                          {level === 'senior' && (
                            <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-red-700">
                              <TriangleAlert size={13} strokeWidth={2} className="shrink-0" />
                              Overdue beyond a month — should be with senior management.
                            </p>
                          )}

                          {action.repeat > 1 && (
                            <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-orange-700">
                              {/* A fault on its third occurrence is a different problem from one
                                  found today, and the flat list would show them identically. */}
                              <Repeat size={13} strokeWidth={2} className="shrink-0" />
                              Raised {action.repeat} times
                              {action.repeatSince && ` since ${action.repeatSince}`}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {action.status === 'open' && (
                          <button
                            type="button"
                            onClick={() => void change(action.id, 'in_progress', null)}
                            disabled={busy === action.id}
                            className="btn-ghost px-3 py-2 text-sm"
                          >
                            <Play size={14} strokeWidth={2} />
                            Start
                          </button>
                        )}
                        {action.status !== 'done' && (
                          <button
                            type="button"
                            onClick={() => void change(action.id, 'done', null)}
                            disabled={busy === action.id}
                            className="btn-primary px-3 py-2 text-sm"
                          >
                            <Check size={14} strokeWidth={2.25} />
                            {busy === action.id ? 'Saving…' : 'Mark done'}
                          </button>
                        )}
                        {action.status === 'done' && reopening !== action.id && (
                          <button
                            type="button"
                            onClick={() => setReopening(action.id)}
                            className="btn-ghost px-3 py-2 text-sm"
                          >
                            <RotateCcw size={14} strokeWidth={2} />
                            Reopen
                          </button>
                        )}
                      </div>
                    </div>

                    {reopening === action.id && (
                      <div className="clay-inset mt-3 p-4">
                        <label className="label mb-0" htmlFor={`reason-${action.id}`}>
                          Why is this being reopened?
                        </label>
                        <p className="mt-1 text-xs text-ink-600">
                          The record currently says this work was finished. Anyone reading it later
                          needs to know whether the control failed or the closure was premature.
                        </p>
                        <textarea
                          id={`reason-${action.id}`}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          rows={2}
                          className="input mt-2"
                        />
                        <div className="mt-3 flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => void change(action.id, 'open', reason)}
                            disabled={busy === action.id || reason.trim() === ''}
                            className="btn-primary px-3 py-2 text-sm"
                          >
                            <RotateCcw size={14} strokeWidth={2} />
                            Reopen action
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReopening(null)
                              setReason('')
                            }}
                            className="text-sm text-ink-600 transition-colors hover:text-ink-900"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
