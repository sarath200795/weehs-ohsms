import Link from 'next/link'
import {
  canCreateTrainingSession,
  daysUntil,
  trainingTarget,
  type CalendarDate,
  type ModuleSchema,
  type Site,
  type TrainingCourse,
  type TrainingSession,
} from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  Inbox,
  Layers,
  Lock,
  Plus,
  Presentation,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { getPrincipal } from '@/server/session'
import { listSessions } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Training sessions · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Deliveries of a course, at a site, on a date.
//
// ── Why there is no attendee column ──────────────────────────────────────────
//
// Attendance IS the certification record — one row per person, carrying that
// person's own outcome and expiry — so a roll printed here would have to come from
// the records, and every name in them is encrypted. A server-rendered page cannot
// read them and never will be able to. The roll is assembled in the browser on
// /training/records, which is where the keys are. What this page can honestly show
// is how many people were certified from each session, and it does not even show
// that: counting them means reading the records, and the count is on the record
// page beside the names it belongs to.
//
// ── Why it is grouped by lifecycle stage rather than sorted by date ──────────
//
// A planned session and a delivered one are different work. Planned sessions are a
// booking to keep; delivered ones are evidence to attach records to; cancelled ones
// exist so that a session that was booked and did not happen leaves a trace rather
// than vanishing. Mixed into one date-ordered list, the cancelled rows read as real
// deliveries. Stages come from the org's OWN `trainingSessions` workflow, so a
// tenant that renamed them sees its names, and `Stage not in the workflow` catches
// any row whose stage the workflow no longer contains — a session that appears
// nowhere is worse than one that appears awkwardly.
// ─────────────────────────────────────────────────────────────────────────────

export default async function SessionsPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the training sessions recorded at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let sessions: readonly TrainingSession[] = []
  let sites: readonly Site[] = []
  let courses: readonly TrainingCourse[] = []
  let schema: ModuleSchema | null = null
  let today: Readonly<Record<string, CalendarDate>> = {}
  let loadError: string | null = null

  try {
    const listing = await listSessions(principal)
    sessions = listing.sessions
    sites = listing.sites
    courses = listing.courses
    schema = listing.schema
    today = listing.today
  } catch (error) {
    // Reported rather than thrown into a blank error page: "no sessions recorded"
    // and "the register is unreachable" call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load the session register'
  }

  const siteName = new Map(sites.map((site) => [site.siteId, `${site.code} — ${site.name}`]))
  const courseTitle = new Map(courses.map((course) => [course.code, course.title]))

  const workflow = schema?.granularity.workflow ?? ['planned', 'delivered', 'cancelled']
  const known = new Set(workflow)
  const strays = sessions.filter((session) => !known.has(session.status))

  // Authority is per site, so the create affordance appears when ANY reachable site
  // accepts one — the form's own site picker is what narrows it to the right list.
  const canRecord = sites.some((site) => canCreateTrainingSession(principal, trainingTarget(site)))

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <Presentation size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-900">Training sessions</h1>
            <p className="mt-1 text-sm text-ink-600">
              {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'} across{' '}
              {sites.length} {sites.length === 1 ? 'site' : 'sites'} you can reach
            </p>
          </div>
        </div>
        {canRecord && (
          <Link href="/training/sessions/new" className="btn-primary">
            <Plus size={16} strokeWidth={2.25} />
            Record a session
          </Link>
        )}
      </header>

      {loadError && (
        <div
          role="alert"
          className="card mt-6 border-l-4 p-4"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <p className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <AlertTriangle
              size={16}
              strokeWidth={2}
              style={{ color: 'var(--color-severity-critical)' }}
            />
            Could not load the session register
          </p>
          <p className="mt-1 text-sm text-ink-600">{loadError}</p>
        </div>
      )}

      {!loadError && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there are no sessions to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && sites.length > 0 && sessions.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sessions recorded"
            body="A session is one delivery of one course at one site. Recording it is optional — a certification can be entered on its own — but a session is what ties a group of certifications to a trainer, a venue and a date when somebody asks for the evidence."
          />
        </div>
      )}

      {sessions.length > 0 &&
        workflow.map((stage) => (
          <StageTable
            key={stage}
            stage={stage}
            sessions={sessions.filter((session) => session.status === stage)}
            siteName={siteName}
            courseTitle={courseTitle}
            today={today}
          />
        ))}

      {strays.length > 0 && (
        <section
          className="card mt-8 border-l-4 p-4"
          style={{ borderLeftColor: 'var(--color-severity-high)' }}
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <AlertTriangle
              size={16}
              strokeWidth={2}
              style={{ color: 'var(--color-severity-high)' }}
            />
            Stage not in the workflow
          </h2>
          <p className="mt-1 text-sm text-ink-600">
            These sessions sit in a stage this organization&rsquo;s workflow no longer contains, so
            they cannot be moved on. An Admin needs to restore the stage in Organization Settings.
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {strays.map((session) => (
              <li key={session.id} className="font-mono text-xs text-ink-700">
                {session.courseCode} — {session.status}
              </li>
            ))}
          </ul>
        </section>
      )}

      {sessions.length > 0 && (
        <p className="mt-8 flex gap-2.5 border-t border-clay-200 pt-4 text-xs text-ink-500">
          <Lock size={14} strokeWidth={1.75} aria-hidden className="mt-px shrink-0" />
          <span>
            Who attended is held as one certification record per person, and every name in those
            records is encrypted, so no attendee list can be rendered here. Open{' '}
            <Link
              href="/training/records"
              className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
            >
              certification records
            </Link>{' '}
            and unlock your keys to see them.
          </span>
        </p>
      )}
    </Shell>
  )
}

function StageTable({
  stage,
  sessions,
  siteName,
  courseTitle,
  today,
}: {
  readonly stage: string
  readonly sessions: readonly TrainingSession[]
  readonly siteName: Map<string, string>
  readonly courseTitle: Map<string, string>
  readonly today: Readonly<Record<string, CalendarDate>>
}) {
  if (sessions.length === 0) return null

  return (
    <section className="mt-8">
      <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-900">
        <Layers size={15} strokeWidth={2} className="text-ink-500" />
        {stage.replace(/_/g, ' ')}{' '}
        <span className="font-mono normal-case text-ink-500">({sessions.length})</span>
      </h2>
      {/* Wide tables scroll inside their own container so the page body never
          scrolls horizontally on a phone. */}
      <div className="card mt-3 overflow-x-auto p-0">
        <table className="w-full min-w-[56rem] text-sm">
          <caption className="sr-only">
            Sessions at the {stage} stage, earliest first, with the date each was held at its own
            site.
          </caption>
          <thead className="bg-clay-100 text-left text-xs text-ink-600">
            <tr>
              <Th>Course</Th>
              <Th>Site</Th>
              <Th>Held</Th>
              <Th>Trainer</Th>
              <Th>Venue</Th>
              <Th>Duration</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session, index) => (
              <tr
                key={session.id}
                className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                // Staggered 40ms apart, and capped so a long register is not still
                // animating after it is usable.
                style={{
                  animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both`,
                }}
              >
                <Td>
                  <span className="flex items-start gap-2">
                    <Presentation
                      size={16}
                      strokeWidth={1.75}
                      aria-hidden
                      className="mt-0.5 shrink-0 text-ink-400"
                    />
                    <span>
                      <span className="font-mono text-xs font-semibold text-ink-900">
                        {session.courseCode || '—'}
                      </span>
                      {/* The catalogue wins over the title denormalised onto the
                          session: a course renamed after the session was recorded
                          should read by its current name, and the stored copy exists
                          for exports that have no catalogue to join against. */}
                      <span className="mt-0.5 block text-xs text-ink-500">
                        {courseTitle.get(session.courseCode) ?? session.courseTitle}
                      </span>
                    </span>
                  </span>
                </Td>
                <Td className="text-ink-600">{siteName.get(session.siteId) ?? session.siteId}</Td>
                <Td className="text-ink-800">
                  <HeldOn heldOn={session.heldOn} today={today[session.siteId]} />
                </Td>
                <Td className="text-ink-800">
                  {session.trainerName || '—'}
                  {session.trainerOrg && (
                    <span className="mt-0.5 block text-xs text-ink-500">{session.trainerOrg}</span>
                  )}
                </Td>
                <Td className="text-ink-600">
                  {session.venue || '—'}
                  {session.deliveryMode ? ` · ${session.deliveryMode}` : ''}
                </Td>
                <Td className="tabular-nums text-ink-600">
                  {session.durationHours === null ? '—' : `${session.durationHours} h`}
                </Td>
                <Td>
                  <Link
                    href={`/training/sessions/${encodeURIComponent(session.id)}/edit`}
                    className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
                  >
                    <SquareArrowOutUpRight size={14} strokeWidth={2} />
                    Open
                  </Link>
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/**
 * When a session was — or will be — held, in words as well as as a date.
 *
 * Measured against today at the SESSION'S OWN site, not the server's day. A server in
 * UTC and a site in Asia/Kolkata disagree about the date for five and a half hours out
 * of every twenty-four, which is long enough to describe a session held this morning
 * as happening tomorrow. `daysUntil` does the arithmetic, so this agrees with every
 * other countdown in the platform about what "in 1 day" means.
 */
function HeldOn({
  heldOn,
  today,
}: {
  readonly heldOn: CalendarDate | null
  readonly today: CalendarDate | undefined
}) {
  if (heldOn === null || heldOn === '') {
    // A date nobody recorded, said out loud. An empty cell reads as a rendering fault,
    // and a session with no date cannot have certifications dated from it.
    return <span className="text-ink-500">Date not recorded</span>
  }

  const days = today === undefined ? null : daysUntil(heldOn, today)

  return (
    <span>
      <span className="font-mono text-xs tabular-nums">{heldOn}</span>
      {days !== null && <span className="mt-0.5 block text-xs text-ink-500">{inWords(days)}</span>}
    </span>
  )
}

/** A day count as a phrase. Nothing is computed here — `days` arrives from daysUntil. */
function inWords(days: number): string {
  if (days === 0) return 'Today at this site'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  return days > 0 ? `In ${days} days` : `${-days} days ago`
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/training"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Training &amp; Certification
        </Link>
      </nav>
      {children}
    </main>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
        <Inbox size={20} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 font-semibold uppercase tracking-wide">{children}</th>
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 align-top ${className ?? ''}`}>{children}</td>
}
