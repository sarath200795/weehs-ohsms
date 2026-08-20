import Link from 'next/link'
import type { AuditFilter, AuditTypeOption } from '@weehs/domain'
import { CalendarClock, Filter } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// Narrowing the trail.
//
// Filters here are links rather than a form, so a narrowed view has a URL that
// can be pasted into an incident record or an email to an auditor and will show
// that person the same thing. A client-side filter would leave every reader
// looking at "the audit log" and no way to say which part of it.
//
// The type list is built from the page plus the types this build knows about —
// see auditTypeOptions — so a type written by a module that arrived after the
// viewer still appears once an entry of it is on screen.
// ─────────────────────────────────────────────────────────────────────────────

export interface SincePreset {
  readonly label: string
  /** `YYYY-MM-DD`, or null for no lower bound. */
  readonly day: string | null
}

export interface AuditTrailFiltersProps {
  readonly filter: AuditFilter
  readonly typeOptions: readonly AuditTypeOption[]
  readonly sincePresets: readonly SincePreset[]
}

export function AuditTrailFilters({ filter, typeOptions, sincePresets }: AuditTrailFiltersProps) {
  const query = (over: { type?: string | null; since?: string | null }): Record<string, string> => {
    const type = over.type === undefined ? filter.type : over.type
    const since = over.since === undefined ? filter.sinceDay : over.since
    const out: Record<string, string> = {}
    if (type !== null) out['type'] = type
    if (since !== null) out['since'] = since
    return out
  }

  return (
    <div className="clay-inset mt-6 space-y-3 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-600">
          <Filter size={13} strokeWidth={2} />
          Event
        </span>
        <FilterLink query={query({ type: null })} label="All events" active={filter.type === null} />
        {typeOptions.map((option) => (
          <FilterLink
            key={option.type}
            query={query({ type: option.type })}
            label={option.count > 0 ? `${option.label} · ${option.count}` : option.label}
            active={filter.type === option.type}
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-600">
          <CalendarClock size={13} strokeWidth={2} />
          From
        </span>
        {sincePresets.map((preset) => (
          <FilterLink
            key={preset.label}
            query={query({ since: preset.day })}
            label={preset.label}
            active={filter.sinceDay === preset.day}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * One filter link.
 *
 * The href is a UrlObject rather than a formatted string because `typedRoutes` is
 * on: `"/audit-log?type=…"` is not a route literal, and casting the check away
 * with `as Route` would silence the one mechanism that catches a link to a page
 * that does not exist.
 */
function FilterLink({
  query,
  label,
  active,
}: {
  query: Record<string, string>
  label: string
  active: boolean
}) {
  return (
    <Link
      href={{ pathname: '/audit-log', query }}
      aria-current={active ? 'true' : undefined}
      className={`${active ? 'btn-primary' : 'btn-ghost'} px-3 py-1.5 text-sm`}
    >
      {label}
    </Link>
  )
}
