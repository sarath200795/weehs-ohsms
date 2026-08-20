import Link from 'next/link'
import {
  ASSIGNMENT_STATUS_LABELS,
  INDIVIDUAL_SELECTION_LABEL,
  assignmentUrgency,
  type TrainingAssignment,
} from '@weehs/domain'
import { AlertTriangle, ArrowLeft, ClipboardList, Inbox } from 'lucide-react'
import { TrainingAssignForm } from '@/components/training-assign-form'
import { AssignmentBadge } from '@/components/training-state-badge'
import { getPrincipal } from '@/server/session'
import { listAssignments, trainingSites } from '@/server/training'
import { assignCourseAction } from '../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Training assignments · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The LMS chase: assign a course to a group, then track completion per campaign.
//
// ── What a campaign is ───────────────────────────────────────────────────────
//
// One press of "Assign to N employees" writes one document PER employee — each with
// its own due date and its own status — and stamps them all with a shared `batchId`.
// Grouping them back by that id is what turns forty near-identical rows into the one
// decision they were. Without it a department-wide assignment is unreadable.
//
// ── Two vocabularies, kept apart ─────────────────────────────────────────────
//
// `status` is STORED and is one of assigned | completed | cancelled. The urgency an
// administrator actually works from — open, due soon, overdue — is DERIVED from the
// due date on every read and is never written. Conflating them is how a "completed"
// assignment would start reporting itself as overdue the day after its due date.
//
// Cancelled assignments are filtered out of the register here rather than at the
// query, because "this campaign was cancelled" is a fact somebody may need, just not
// in the list of work outstanding.
// ─────────────────────────────────────────────────────────────────────────────

interface Campaign {
  readonly key: string
  readonly courseName: string
  readonly groupLabel: string
  readonly dueDate: string | null
  readonly total: number
  readonly completed: number
  readonly open: number
  readonly overdue: number
  readonly percent: number
}

export default async function TrainingAdminPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty title="Not signed in" body="Sign in to see training assignments." />
      </Shell>
    )
  }

  let listing: Awaited<ReturnType<typeof listAssignments>> | null = null
  let sites: Awaited<ReturnType<typeof trainingSites>> = []
  let loadError: string | null = null

  try {
    ;[listing, sites] = await Promise.all([listAssignments(principal), trainingSites(principal)])
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load training assignments.'
  }

  if (loadError !== null || listing === null) {
    return (
      <Shell>
        <div
          role="alert"
          className="clay-inset flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <AlertTriangle size={16} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
          <div>{loadError ?? 'Could not load training assignments.'}</div>
        </div>
      </Shell>
    )
  }

  const today = listing.today
  const campaigns = groupIntoCampaigns(listing.assignments, today)
  const totals = campaigns.reduce(
    (acc, c) => ({
      open: acc.open + c.open,
      overdue: acc.overdue + c.overdue,
      completed: acc.completed + c.completed,
    }),
    { open: 0, overdue: 0, completed: 0 },
  )

  return (
    <Shell>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Campaigns" value={String(campaigns.length)} />
        <Tile label="Open assignments" value={String(totals.open)} />
        <Tile label="Overdue" value={String(totals.overdue)} tone="critical" />
        <Tile label="Completed" value={String(totals.completed)} />
      </section>

      {listing.canAssign && (
        <div className="mt-6">
          <TrainingAssignForm
            action={assignCourseAction}
            courses={listing.courses}
            roster={listing.roster}
            sites={sites.map((s) => ({ siteId: s.siteId, name: s.name }))}
            today={today}
          />
        </div>
      )}

      <section className="mt-8">
        <h2 className="text-sm font-semibold text-ink-900">
          Campaigns
          <span className="font-normal text-ink-500"> · {campaigns.length}</span>
        </h2>

        {campaigns.length === 0 ? (
          <div className="mt-3">
            <Empty
              title={listing.canAssign ? 'No assignments yet' : 'Nothing assigned to you'}
              body={
                listing.canAssign
                  ? 'Assign a training above — every batch becomes a trackable campaign here.'
                  : 'Courses assigned to you will appear here, with the date each one is due.'
              }
            />
          </div>
        ) : (
          <ul className="mt-3 space-y-3">
            {campaigns.map((campaign) => (
              <li key={campaign.key} className="card p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink-900">{campaign.courseName}</p>
                    <p className="mt-0.5 text-xs text-ink-500">
                      {campaign.groupLabel || INDIVIDUAL_SELECTION_LABEL}
                      {campaign.dueDate ? ` · due ${campaign.dueDate}` : ' · no due date'} ·{' '}
                      {campaign.total} assigned · {campaign.completed}{' '}
                      {ASSIGNMENT_STATUS_LABELS.completed.toLowerCase()} · {campaign.open} open
                      {campaign.overdue > 0 ? ` (${campaign.overdue} overdue)` : ''}
                    </p>
                  </div>
                  <div className="flex w-40 items-center gap-2">
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-clay-200">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${campaign.percent}%`,
                          background:
                            campaign.percent >= 90
                              ? 'var(--color-severity-low)'
                              : campaign.percent >= 50
                                ? 'var(--color-severity-medium)'
                                : 'var(--color-severity-critical)',
                        }}
                      />
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-ink-700">
                      {campaign.percent}%
                    </span>
                  </div>
                  {campaign.open > 0 && (
                    <AssignmentBadge
                      urgency={campaign.overdue > 0 ? 'overdue' : assignmentUrgency(campaign.dueDate, today)}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="mt-8 text-xs text-ink-500">
        Completing a training closes the matching open assignment automatically — logging a
        certification for a person on a course flips every open assignment they hold for it to{' '}
        {ASSIGNMENT_STATUS_LABELS.completed.toLowerCase()} in the same call. Nobody has to tick it
        off twice, and an employee who has just been trained stops appearing on the chase list.
      </p>
    </Shell>
  )
}

/**
 * One row per batch.
 *
 * Assignments written before `batchId` existed — or by an import — fall back to a
 * synthetic key of course + due date + group, so they still group into something
 * readable rather than each becoming a campaign of one.
 */
function groupIntoCampaigns(
  assignments: readonly TrainingAssignment[],
  today: string,
): Campaign[] {
  const buckets = new Map<string, TrainingAssignment[]>()

  for (const a of assignments) {
    if (a.status === 'cancelled') continue
    const key = a.batchId || `legacy|${a.courseId}|${a.dueDate ?? ''}|${a.groupLabel}`
    const bucket = buckets.get(key)
    if (bucket) bucket.push(a)
    else buckets.set(key, [a])
  }

  return [...buckets.entries()]
    .map(([key, items]) => {
      const open = items.filter((a) => a.status === 'assigned')
      const completed = items.filter((a) => a.status === 'completed')
      const overdue = open.filter((a) => assignmentUrgency(a.dueDate, today) === 'overdue')
      const first = items[0]
      return {
        key,
        courseName: first?.courseName ?? first?.courseId ?? 'Unknown course',
        groupLabel: first?.groupLabel ?? '',
        dueDate: first?.dueDate ?? null,
        total: items.length,
        completed: completed.length,
        open: open.length,
        overdue: overdue.length,
        percent: items.length === 0 ? 0 : Math.round((completed.length / items.length) * 100),
      }
    })
    .sort((a, b) => b.open - a.open || a.courseName.localeCompare(b.courseName))
}

function Tile({
  label,
  value,
  tone,
}: {
  readonly label: string
  readonly value: string
  readonly tone?: 'critical'
}) {
  return (
    <div className="card p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p>
      <p
        className="mt-1 text-2xl font-semibold tabular-nums"
        style={tone === 'critical' ? { color: 'var(--color-severity-critical)' } : undefined}
      >
        {value}
      </p>
    </div>
  )
}

function Shell({ children }: { readonly children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8">
      <Link
        href="/training"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} aria-hidden />
        Training
      </Link>
      <h1 className="mt-3 flex items-center gap-2 text-xl font-semibold text-ink-900">
        <ClipboardList size={20} strokeWidth={1.75} className="text-ink-500" aria-hidden />
        Training assignments
      </h1>
      <p className="mt-1 max-w-2xl text-sm text-ink-600">
        Assign a course to a site, an entity, a region or a hand-picked list, then track completion
        per campaign. Anyone who already has the course open is skipped rather than assigned twice.
      </p>
      <div className="mt-6">{children}</div>
    </main>
  )
}

function Empty({ title, body }: { readonly title: string; readonly body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
        <Inbox size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}
