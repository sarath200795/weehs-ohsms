import {
  auditEventLabel,
  describeAuditPayload,
  formatAuditInstant,
  groupAuditByDay,
  type AuditEvent,
  type AuditValue,
} from '@weehs/domain'
import { AlertTriangle, CalendarDays, Lock, ScrollText, UserRound } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// The trail itself.
//
// ── Read-only, with no affordance suggesting otherwise ───────────────────────
//
// No edit control, no delete control, no row menu, no "correct this entry". Not
// because they were left for later — because /auditLog denies create, update and
// delete to every client (rules/20-org.rules) and the only writer is the
// server-side appender. A control that offered any of them would be a lie about
// what the system can do, and a button that fails is how somebody concludes the
// permission model is broken rather than that the record is immutable.
//
// The same rule governs the styling: rows are `clay` panels with no hover lift and
// no pressed state, because a card that responds to a cursor reads as clickable,
// and there is nothing here to click.
//
// ── Grouped by day ────────────────────────────────────────────────────────────
//
// A trail is almost always opened with "what happened around the time of X", so
// the day is the axis worth putting in the page's structure. Entries whose time
// could not be read get their own group at the end rather than being dated by
// guesswork or dropped.
//
// ── Payloads are collapsed, not hidden ────────────────────────────────────────
//
// A <details> rather than a modal or a link to a detail route: the detail is
// already on the page, so it is one click away, it prints, and it survives being
// saved as a file — all of which matter for something whose purpose is to be
// produced as evidence.
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditTrailListProps {
  readonly events: readonly AuditEvent[]
  readonly actorNames: Readonly<Record<string, string>>
}

export function AuditTrailList({ events, actorNames }: AuditTrailListProps) {
  if (events.length === 0) {
    return (
      <div className="clay-inset mt-6 p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
          <ScrollText size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm font-semibold text-ink-900">No entries match</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">
          {/* Worded so an empty page cannot be read as "nothing has ever happened".
              With a filter applied, the far likelier explanation is the filter. */}
          Nothing in the part of the trail you can see matches these filters. Widen the event
          type or the date to look further back.
        </p>
      </div>
    )
  }

  /* One stagger across the whole trail rather than one per day, so the page
     settles once. Incremented as entries are rendered. */
  let row = 0

  return (
    <div className="mt-6 space-y-8">
      {groupAuditByDay(events).map((group) => (
        <section key={group.day}>
          <h2 className="flex items-center gap-2">
            <span
              className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-clay-100 text-ink-500"
              aria-hidden
            >
              <CalendarDays size={15} strokeWidth={2} />
            </span>
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
              {group.label}
            </span>
            <span className="chip bg-clay-100 text-ink-600">{group.events.length}</span>
          </h2>

          <ol className="mt-3 space-y-2.5">
            {group.events.map((event) => (
              <li
                key={event.id}
                className="card p-4"
                style={{ animation: `fadeInUp 300ms var(--ease-emil) ${row++ * 40}ms both` }}
              >
                <AuditTrailEntry event={event} actorNames={actorNames} />
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

function AuditTrailEntry({
  event,
  actorNames,
}: {
  event: AuditEvent
  actorNames: Readonly<Record<string, string>>
}) {
  const payload = describeAuditPayload(event.payload)
  const actor = actorNames[event.actorUid]
  const placement = [event.region, event.entity, event.siteId].filter(
    (part): part is string => typeof part === 'string' && part !== '',
  )

  return (
    <div className="flex gap-3">
      <span
        className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-clay-100 text-ink-500"
        aria-hidden
      >
        <ScrollText size={19} strokeWidth={1.75} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-semibold text-ink-900">{auditEventLabel(event.type)}</p>
          <p className="text-xs text-ink-500">{formatAuditInstant(event.at)}</p>
        </div>

        <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-700">
          <UserRound size={12} strokeWidth={2} className="shrink-0 text-ink-400" />
          {/* The uid is shown beside the name rather than replaced by it. The name
              comes from the directory as it stands today; the uid is what the entry
              actually recorded, and only one of the two is part of the record. */}
          {actor ? (
            <>
              {actor} <span className="text-ink-500">({event.actorUid})</span>
            </>
          ) : (
            <span className="text-ink-500">
              {event.actorUid === '' ? 'No actor recorded' : event.actorUid}
            </span>
          )}
        </p>

        <p className="mt-1 text-xs text-ink-500">
          {placement.length > 0 ? placement.join(' · ') : 'Organisation-wide'}
          {' · '}
          <code>{event.type === '' ? 'no type recorded' : event.type}</code>
          {' · '}
          <code>{event.id}</code>
        </p>

        {payload.fields.length === 0 && payload.omitted === 0 ? (
          <p className="mt-2 text-xs text-ink-500">No detail recorded.</p>
        ) : (
          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-ink-600 transition-colors hover:text-ink-900">
              Detail · {payload.fields.length} field{payload.fields.length === 1 ? '' : 's'}
            </summary>

            <dl className="clay-inset mt-2 grid grid-cols-1 gap-x-4 gap-y-1 p-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
              {payload.fields.map((field) => (
                <div key={field.path} className="contents">
                  <dt className="text-xs text-ink-500" title={field.path}>
                    {field.label}
                  </dt>
                  <dd className="break-words text-xs text-ink-800">
                    <PayloadValue value={field.value} />
                  </dd>
                </div>
              ))}
            </dl>

            {payload.omitted > 0 && (
              <p className="mt-2 flex items-start gap-1.5 text-xs font-medium text-amber-700">
                <AlertTriangle size={12} strokeWidth={2} className="mt-0.5 shrink-0" />
                {/* Same rule as the page banner, one level down: a payload that was
                    trimmed and does not say so will be quoted as the whole payload. */}
                <span>
                  {payload.omitted} further field{payload.omitted === 1 ? '' : 's'} in this entry
                  {payload.omitted === 1 ? ' is' : ' are'} too deeply nested or too numerous to
                  show here.
                </span>
              </p>
            )}
          </details>
        )}
      </div>
    </div>
  )
}

/**
 * One payload value.
 *
 * A sealed value renders as withheld rather than as its envelope. The envelope is
 * several kilobytes of base64 that tells the reader nothing, buries the fields
 * that would have told them something, and can only be opened in a browser
 * holding the right private key — which this page is not. Saying "sealed" is both
 * shorter and the more accurate statement: the entry records that the field was
 * captured, and this screen is not where it is read.
 */
function PayloadValue({ value }: { value: AuditValue }) {
  if (value.kind === 'withheld') {
    return (
      <span className="inline-flex items-center gap-1.5 text-ink-500">
        <Lock size={11} strokeWidth={2} className="shrink-0" />
        Withheld — sealed value, readable only by a key holder
      </span>
    )
  }

  if (value.kind === 'empty') {
    return <span className="text-ink-500">—</span>
  }

  return (
    <span>
      {value.text}
      {value.truncated && <span className="text-ink-500"> … (shortened for display)</span>}
    </span>
  )
}
