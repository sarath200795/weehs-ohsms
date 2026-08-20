import Link from 'next/link'
import {
  SESSION_STATES,
  canCreateTrainingSession,
  countRequests,
  isClassroom,
  sessionState,
  sessionWhere,
  sortSessions,
  trainingTarget,
  type CalendarDate,
  type Site,
  type TrainingCourse,
  type TrainingSession,
} from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  Inbox,
  MapPin,
  Plus,
  Presentation,
  SquareArrowOutUpRight,
  Users,
  Video,
} from 'lucide-react'
import { SessionStateBadge } from '@/components/training-state-badge'
import { getPrincipal } from '@/server/session'
import { listRequests, listSessions } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Classroom sittings · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Classroom sittings: when and where a course actually runs.
//
// A course says what is taught; a sitting says when and where. Only CLASSROOM
// courses appear here — module-based training is always open, so it has nothing to
// schedule and nobody to admit.
//
// ── Why it is grouped by derived state, not by stored stage ───────────────────
//
// A sitting has no stored status. Where it sits — upcoming, open now, finished — is
// worked out from its validFrom/validTo window on every read, so it cannot go stale
// and there is no nightly job whose failure would leave last month's sitting still
// advertised as running. The previous version grouped by a planned/delivered/cancelled
// workflow that no write path ever advanced.
//
// Finished sittings sort LAST rather than being hidden: the people who attended hold
// a completion against them, and an employee looking at a course needs to see that it
// has run before — an empty list reads as "this training does not exist" when it
// simply is not scheduled right now.
//
// ── Why there is no attendee column ──────────────────────────────────────────
//
// Attendance IS the certification record — one row per person, carrying that person's
// own expiry — and every name in them is encrypted. A server-rendered page cannot read
// them and never will be able to. What this page CAN honestly show is who has asked
// for a place, because a request carries a uid and no name.
// ─────────────────────────────────────────────────────────────────────────────

export default async function SessionsPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty title="Not signed in" body="Sign in to see the classroom sittings." />
      </Shell>
    )
  }

  let sessions: readonly TrainingSession[] = []
  let sites: readonly Site[] = []
  let courses: readonly TrainingCourse[] = []
  let today: Readonly<Record<string, CalendarDate>> = {}
  let requestCounts = new Map<string, { total: number; pending: number; approved: number }>()
  let loadError: string | null = null

  try {
    const [listing, requests] = await Promise.all([
      listSessions(principal),
      listRequests(principal),
    ])
    sessions = listing.sessions
    sites = listing.sites
    courses = listing.courses
    today = listing.today
    requestCounts = countRequests(requests) as typeof requestCounts
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load the sittings.'
  }

  const canSchedule = sites.some((site) => canCreateTrainingSession(principal, trainingTarget(site)))
  const classroomCourses = courses.filter(isClassroom)
  const fallbackDate = today[''] ?? '1970-01-01'
  const dateFor = (session: TrainingSession): CalendarDate =>
    session.mode === 'offline' ? (today[session.siteId] ?? fallbackDate) : fallbackDate

  const ordered = sortSessions(sessions, fallbackDate)

  return (
    <Shell action={canSchedule && classroomCourses.length > 0 ? <AddButton /> : null}>
      {loadError && (
        <div
          role="alert"
          className="clay-inset mb-6 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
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

      {!loadError && classroomCourses.length === 0 && (
        <Empty
          title="No classroom courses yet"
          body="Only a course set to “Classroom session” can be scheduled. Change a course's delivery in the catalogue, then come back to add its dates."
        />
      )}

      {!loadError && classroomCourses.length > 0 && ordered.length === 0 && (
        <Empty
          title="Nothing scheduled"
          body="Add a sitting with its dates and either a meeting link or the site it runs at. Employees can then request a place."
        />
      )}

      {SESSION_STATES.map((state) => {
        const group = ordered.filter((s) => sessionState(s, dateFor(s)) === state)
        if (group.length === 0) return null
        return (
          <section key={state} className="mt-8 first:mt-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <SessionStateBadge state={state} />
              <span className="font-normal text-ink-500">{group.length}</span>
            </h2>
            <ul className="mt-3 grid gap-4 lg:grid-cols-2">
              {group.map((session) => (
                <li key={session.id}>
                  <SessionCard
                    session={session}
                    sites={sites}
                    counts={requestCounts.get(session.id)}
                    canSchedule={canSchedule}
                  />
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </Shell>
  )
}

function SessionCard({
  session,
  sites,
  counts,
  canSchedule,
}: {
  readonly session: TrainingSession
  readonly sites: readonly Site[]
  readonly counts: { total: number; pending: number; approved: number } | undefined
  readonly canSchedule: boolean
}) {
  const online = session.mode === 'online'
  const Where = online ? Video : MapPin

  return (
    <div className="card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink-900">
            {session.courseName || session.courseId}
          </p>
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-500">
            <Where size={13} strokeWidth={2} aria-hidden />
            {sessionWhere(session, sites)}
            {session.trainerName ? ` · ${session.trainerName}` : ''}
          </p>
        </div>
      </div>

      <p className="mt-3 text-xs text-ink-500">
        {session.validFrom ?? '—'} → {session.validTo ?? '—'}
        {/* 0 means no cap, and it is shown as words rather than as "0 seats", which
            reads as a full sitting. Nothing enforces the cap against approved
            requests — that is the reference's behaviour, replicated. */}
        {session.seats > 0 ? ` · ${session.seats} seats` : ' · no seat limit'}
      </p>

      {online && session.meetingLink && (
        <p className="mt-2 text-xs text-ink-500">
          A join link is set. Learners see it only once their place is confirmed.
        </p>
      )}

      {session.notes && <p className="mt-2 text-xs text-ink-600">{session.notes}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-clay-200 pt-3 text-xs">
        <span className="inline-flex items-center gap-1.5 text-ink-600">
          <Users size={13} strokeWidth={2} aria-hidden />
          {counts?.total ?? 0} request{(counts?.total ?? 0) === 1 ? '' : 's'}
          {counts && counts.pending > 0 ? ` · ${counts.pending} pending` : ''}
          {counts && counts.approved > 0 ? ` · ${counts.approved} confirmed` : ''}
        </span>
        {canSchedule && (
          <Link
            href={`/training/sessions/${encodeURIComponent(session.id)}/edit`}
            className="ml-auto inline-flex items-center gap-1.5 font-semibold text-brand-700 hover:underline"
          >
            Edit
            <SquareArrowOutUpRight size={12} strokeWidth={2} aria-hidden />
          </Link>
        )}
      </div>
    </div>
  )
}

function AddButton() {
  return (
    <Link href="/training/sessions/new" className="btn-primary text-sm">
      <Plus size={16} strokeWidth={2.25} aria-hidden />
      Schedule a sitting
    </Link>
  )
}

function Shell({
  children,
  action,
}: {
  readonly children: React.ReactNode
  readonly action?: React.ReactNode
}) {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8">
      <Link
        href="/training"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} aria-hidden />
        Training
      </Link>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-ink-900">
            <Presentation size={20} strokeWidth={1.75} className="text-ink-500" aria-hidden />
            Classroom sittings
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-600">
            Scheduled sittings of classroom courses, and how many people have asked for a place. An
            online sitting has no site and is visible to the whole organization; an in-person one is
            scoped to the site it runs at.
          </p>
        </div>
        {action}
      </div>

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
