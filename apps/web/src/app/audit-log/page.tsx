import Link from 'next/link'
import { normaliseAuditFilter } from '@weehs/domain'
import { AuditTrailFilters, type SincePreset } from '@/components/audit-trail-filters'
import { AuditTrailList } from '@/components/audit-trail-list'
import { AuditTrailNotice } from '@/components/audit-trail-notice'
import { readAuditTrail } from '@/server/audit-trail'
import { getPrincipal } from '@/server/session'
import { AlertTriangle, ArrowLeft, ScrollText } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// The Audit Trail.
//
// Read-only, and read-only all the way down: the port offers `append` and
// nothing else, rules/20-org.rules denies create, update and delete on
// /auditLog to every client, and this route adds no server action, no API call
// and no control that implies otherwise. That is the whole value of the screen —
// a trail that an Admin could tidy up is not evidence, it is a document.
//
// The route is `/audit-log` because that is what packages/domain/src/modules.ts
// declares for the `auditLog` module. The registry is what the home page links
// to, so a page invented at a different path would be a page nobody could reach.
// ─────────────────────────────────────────────────────────────────────────────

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Audit Trail · WEEHS' }

const DAY_MS = 86_400_000

/** `YYYY-MM-DD`, `days` before `now`. */
const dayBefore = (now: number, days: number): string =>
  new Date(now - days * DAY_MS).toISOString().slice(0, 10)

export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; since?: string }>
}) {
  const principal = await getPrincipal()
  if (!principal) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-10">
        <p className="text-sm text-ink-900">Not signed in.</p>
      </main>
    )
  }

  const params = await searchParams
  // The filter is normalised in the domain, so a junk query string becomes "no
  // filter" rather than a query that matches nothing — an empty audit page reads
  // as "nothing happened", which is the wrong answer to a typo.
  const filter = normaliseAuditFilter(params)

  // Read here rather than in the domain: `now` is an input to every pure function
  // in packages/domain/src/audit-trail.ts precisely so that none of them reads a
  // clock.
  const now = Date.now()
  const sincePresets: readonly SincePreset[] = [
    { label: 'All time', day: null },
    { label: 'Last 7 days', day: dayBefore(now, 7) },
    { label: 'Last 30 days', day: dayBefore(now, 30) },
    { label: 'Last 12 months', day: dayBefore(now, 365) },
  ]

  let view: Awaited<ReturnType<typeof readAuditTrail>> | null = null
  let error: string | null = null
  try {
    view = await readAuditTrail(principal, filter)
  } catch (caught) {
    error =
      caught instanceof Error && caught.name === 'ForbiddenError'
        ? 'The audit trail is readable by Admins, and by Region and Entity Admins for their ' +
          'own scope. Your roles do not include it.'
        : caught instanceof Error
          ? caught.message
          : 'Could not read the audit trail.'
  }

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <nav className="mb-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          WEEHS
        </Link>
      </nav>

      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-clay-100 text-ink-600">
          <ScrollText size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Audit Trail</h1>
          <p className="mt-1 text-sm text-ink-600">
            Who did what, when, and to which record. Entries are appended by the server and can
            never be edited or deleted — by anyone, including an Admin.
          </p>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="clay-inset mt-6 flex items-start gap-2.5 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          {error}
        </div>
      )}

      {view && (
        <>
          <AuditTrailFilters
            filter={filter}
            typeOptions={view.typeOptions}
            sincePresets={sincePresets}
          />
          {/* Above the list, deliberately. What is missing has to be read before
              the entries are, not discovered after scrolling past the last one. */}
          <AuditTrailNotice coverage={view.coverage} />
          <AuditTrailList events={view.events} actorNames={view.actorNames} />
        </>
      )}
    </main>
  )
}
