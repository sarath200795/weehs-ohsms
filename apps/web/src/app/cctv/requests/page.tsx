import Link from 'next/link'
import { AlertTriangle, ArrowLeft, FileVideo } from 'lucide-react'
import {
  FOOTAGE_REQUEST_STATUS_LABELS,
  FOOTAGE_REQUEST_TRANSITIONS,
  isFootageRequestStatus,
  refuseFootageDecision,
} from '@weehs/domain'
import { FootageQueue, type FootageQueueRow } from '@/components/cctv-footage-queue'
import { getPrincipal } from '@/server/session'
import { listFootageRequests } from '@/server/cctv'
import { decideFootageRequestAction } from '../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Footage requests · WEEHS' }

/**
 * The footage request queue.
 *
 * ── Why the available moves are computed per row, per viewer ───────────────────
 *
 * Rendering every legal transition and letting the server refuse the illegal ones
 * would technically be safe — `decideFootageRequest` is the gate — and it would be a
 * bad queue. Two refusals are certain in advance and both are about this specific
 * viewer looking at this specific request:
 *
 *   · you may not approve a request you raised yourself
 *   · you may not approve or release footage that has already been overwritten
 *
 * Offering an Approve button that is guaranteed to fail teaches people that the queue
 * lies to them. So each row is asked, through the same domain function the server
 * uses, which moves would actually succeed — and only those are shown.
 */
export default async function FootageRequestsPage() {
  const principal = await getPrincipal()
  if (!principal) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-10">
        <p className="clay-inset p-8 text-center text-sm text-ink-600">Not signed in.</p>
      </main>
    )
  }

  let listing: Awaited<ReturnType<typeof listFootageRequests>> | null = null
  let error: string | null = null
  try {
    listing = await listFootageRequests(principal)
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'Could not load footage requests.'
  }

  const rows: FootageQueueRow[] = (listing?.requests ?? []).map((request) => {
    const today = listing?.today[request.siteId] ?? new Date().toISOString().slice(0, 10)
    const from = isFootageRequestStatus(request.status) ? request.status : null

    const options = (from ? FOOTAGE_REQUEST_TRANSITIONS[from] : [])
      .filter((to) => refuseFootageDecision(request, to, principal.uid, 'probe', today) === null)
      .map((to) => ({
        value: to,
        label: FOOTAGE_REQUEST_STATUS_LABELS[to],
        // Refusals and withdrawals must say why: both end a request permanently, and a
        // disclosure log that records a refusal without a reason cannot be explained to
        // the person refused.
        needsReason: to === 'refused' || to === 'withdrawn',
        note:
          to === 'fulfilled'
            ? 'Records that the footage was actually handed over.'
            : to === 'refused'
              ? 'Final. A refused request is not reopened — a new one is raised instead.'
              : undefined,
      }))

    return {
      request,
      today,
      options,
      action: options.length > 0 ? decideFootageRequestAction.bind(null, request.id) : null,
      isOwnRequest: request.requestedBy === principal.uid,
    }
  })

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/cctv"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} aria-hidden />
          CCTV
        </Link>
      </nav>

      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <FileVideo size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Footage requests</h1>
          <p className="mt-1 text-sm text-ink-600">
            Every request to release recorded footage, and what was decided. This is the disclosure
            log — a refused request stays on it.
          </p>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="clay-inset mt-6 flex items-start gap-3 p-4"
          style={{ borderLeft: '3px solid var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={18}
            className="mt-0.5 shrink-0 text-[var(--color-severity-critical)]"
            aria-hidden
          />
          <p className="text-sm text-ink-600">{error}</p>
        </div>
      )}

      {listing && rows.length === 0 && (
        <div className="clay-inset mt-6 p-8 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-sky-50 text-sky-600">
            <FileVideo size={22} strokeWidth={1.75} />
          </span>
          <p className="mt-3 text-sm font-semibold text-ink-900">No footage requests</p>
          <p className="mt-1 text-sm text-ink-600">
            Requests are raised from a camera&rsquo;s page, by whoever needs the recording.
          </p>
        </div>
      )}

      {listing && rows.length > 0 && <FootageQueue schema={listing.schema} rows={rows} />}
    </main>
  )
}
