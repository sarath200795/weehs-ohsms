import Link from 'next/link'
import {
  CERTIFICATION_STATES,
  CERTIFICATION_STATE_LABELS,
  TRAINING_EXPIRY_SOON_DAYS,
  isCertified,
  type CertificationState,
} from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CalendarClock,
  CircleHelp,
  GaugeCircle,
  GraduationCap,
  BadgeCheck,
  Inbox,
  Lock,
  Presentation,
  type LucideIcon,
} from 'lucide-react'
import { ExpiryDetail, TrainingStateBadge } from '@/components/training-state-badge'
import { getPrincipal } from '@/server/session'
import { trainingOverview, type ExpiryRow, type TrainingOverview } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Training & Certification · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The organization's expiry position.
//
// ── Why this page can exist while the names stay sealed ──────────────────────
//
// Every number and every row below is computed by `trainingOverview` on the server
// from the PLAINTEXT half of a certification record — course, outcome, expiry date,
// validity, site, job function. Nothing here is decrypted, and nothing here needs a
// key to be unlocked, which is why the counts still work for a signed-in reader whose
// keys are locked and why a scheduled report could produce the same figures.
//
// The consequence is stated on the page rather than hidden: this screen names
// certifications, not people. `personName` arrives sealed on every row and is
// deliberately not rendered — printing ciphertext in a column headed "Person" would
// look like corrupted data. Names are assembled in the browser on /training/records.
//
// ── Why expiring and expired are separate sections, not one sorted list ──────
//
// They call for different actions. An expired certificate means somebody may be doing
// work today that they are not certified for; an expiring one means a course needs
// booking. A single list sorted by date buries the first inside the second as soon as
// the second is longer, and the second is almost always longer.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The three states that make a certification somebody's work.
 *
 * `unknown` is here beside the two failures rather than folded into the compliant
 * total, for the reason CERTIFICATION_STATE_RANK gives: a record whose expiry nobody
 * recorded is unaccounted for, not safe. Left off this page it would be a gap nobody
 * is ever prompted to close.
 *
 * The icon per section is chosen for the ACTION each one calls for — a warning for
 * work that should stop, a clock for a refresher to book, a question mark for a gap
 * nobody can answer — not for a rotation through the icon set.
 */
const WATCH_SECTIONS: ReadonlyArray<{
  readonly state: CertificationState
  readonly heading: string
  readonly icon: LucideIcon
  readonly blurb: string
}> = [
  {
    state: 'expired',
    heading: 'Expired',
    icon: AlertTriangle,
    blurb:
      'The certificate has lapsed. Anyone relying on it to do the work is doing it uncertified, so ' +
      'this is the list that stops today rather than the one that gets booked.',
  },
  {
    state: 'expiring',
    heading: 'Expiring soon',
    icon: CalendarClock,
    blurb:
      `Lapses within ${TRAINING_EXPIRY_SOON_DAYS} days, counting today. Still valid — the person may ` +
      'lawfully do the work — but the refresher has to be booked now to keep it that way.',
  },
  {
    state: 'unknown',
    heading: 'Expiry not recorded',
    icon: CircleHelp,
    blurb:
      'The course expires but this record carries no expiry date, so nobody can say whether it is ' +
      'still good. Not compliant: unaccounted for.',
  },
]

export default async function TrainingPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the training and certification position at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let overview: TrainingOverview | null = null
  let loadError: string | null = null

  try {
    overview = await trainingOverview(principal)
  } catch (error) {
    // Reported, not thrown into a blank error page: "nothing is recorded" and "the
    // register is unreachable" call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load the training register'
  }

  const sites = overview?.sites ?? []
  const summary = overview?.summary ?? null
  const siteName = new Map(sites.map((s) => [s.siteId, `${s.code} — ${s.name}`]))

  // Counted from the same `summary` the server produced rather than re-derived from
  // the watchlist: the watchlist is capped for the page, so counting it would report
  // a smaller failure than the register holds as soon as an org crosses the cap.
  const certified = summary
    ? CERTIFICATION_STATES.filter((state) => isCertified(state)).reduce(
        (total, state) => total + summary[state],
        0,
      )
    : 0

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <GraduationCap size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-900">
              Training &amp; Certification
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              {overview?.totalRecords ?? 0}{' '}
              {(overview?.totalRecords ?? 0) === 1 ? 'certification' : 'certifications'} across{' '}
              {sites.length} {sites.length === 1 ? 'site' : 'sites'} you can reach ·{' '}
              {overview?.courses.length ?? 0}{' '}
              {(overview?.courses.length ?? 0) === 1 ? 'course' : 'courses'} in the catalogue
            </p>
          </div>
        </div>
        <nav className="flex flex-wrap gap-2 text-sm">
          <Link href="/training/courses" className="btn-ghost">
            <BookOpen size={16} strokeWidth={1.75} />
            Course catalogue
          </Link>
          <Link href="/training/sessions" className="btn-ghost">
            <Presentation size={16} strokeWidth={1.75} />
            Sessions
          </Link>
          {overview?.canRecord && (
            <Link href="/training/records" className="btn-primary">
              <BadgeCheck size={16} strokeWidth={1.75} />
              Certification records
            </Link>
          )}
        </nav>
      </header>

      {loadError && <LoadError title="Could not load the training register" detail={loadError} />}

      {!loadError && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there is no training position to report. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && overview && sites.length > 0 && overview.totalRecords === 0 && (
        <div className="mt-6">
          <Empty
            title="No certifications recorded"
            body="ISO 45001 §7.2 requires competence to be demonstrable, which means a record per person per course. Add the courses to the catalogue first, then record the certifications against them."
          />
        </div>
      )}

      {summary && overview && overview.totalRecords > 0 && (
        <>
          <section className="card mt-6 p-5" aria-labelledby="compliance">
            <h2
              id="compliance"
              className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-900"
            >
              <GaugeCircle size={15} strokeWidth={2} className="text-ink-500" />
              Compliance
            </h2>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-ink-900">
              {certified}
              <span className="text-base font-normal text-ink-600"> of {overview.totalRecords} in date</span>
            </p>
            <ul className="mt-3 flex flex-wrap gap-2">
              {CERTIFICATION_STATES.map((state) => (
                <li key={state}>
                  <TrainingStateBadge state={state}>
                    {summary[state]} {CERTIFICATION_STATE_LABELS[state].toLowerCase()}
                  </TrainingStateBadge>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-500">
              A certificate expiring within {TRAINING_EXPIRY_SOON_DAYS} days is counted as in date,
              because the person may lawfully do the work today — the renewal is chased through the
              expiring count instead. “Expiry not recorded” is not compliant: nobody can say when it
              lapsed. Each record is judged against the current date at its own site.
            </p>
          </section>

          {WATCH_SECTIONS.map((section) => (
            <WatchTable
              key={section.state}
              heading={section.heading}
              icon={section.icon}
              blurb={section.blurb}
              rows={overview.watchlist.filter((row) => row.state === section.state)}
              siteName={siteName}
            />
          ))}

          {overview.watchlist.length === 0 && (
            <div className="mt-8">
              <Empty
                title="Nothing expired or expiring"
                body={`No certification has lapsed, is due within ${TRAINING_EXPIRY_SOON_DAYS} days, or is missing an expiry date.`}
              />
            </div>
          )}

          <p className="mt-8 flex gap-2.5 border-t border-clay-200 pt-4 text-xs text-ink-500">
            <Lock size={14} strokeWidth={1.75} aria-hidden className="mt-px shrink-0" />
            <span>
              These lists name certifications rather than people. Every person&rsquo;s name and ID
              is encrypted before it leaves the browser that recorded it, so this page — which is
              rendered on the server — cannot read them. Open{' '}
              <Link
                href="/training/records"
                className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
              >
                certification records
              </Link>{' '}
              and unlock your keys to see who each row is.
            </span>
          </p>
        </>
      )}
    </Shell>
  )
}

/**
 * One watchlist section.
 *
 * `jobFunction` is the only handle on WHO a row is, and it is plaintext by an explicit
 * decision in the record schema — the whole point being that "which forklift operators
 * are out of date" is answerable without naming anybody. So it earns a column here.
 */
function WatchTable({
  heading,
  icon: Icon,
  blurb,
  rows,
  siteName,
}: {
  readonly heading: string
  readonly icon: LucideIcon
  readonly blurb: string
  readonly rows: readonly ExpiryRow[]
  readonly siteName: Map<string, string>
}) {
  if (rows.length === 0) return null

  return (
    <section className="mt-8">
      <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-900">
        <Icon size={15} strokeWidth={2} className="text-ink-500" />
        {heading} <span className="font-mono normal-case text-ink-500">({rows.length})</span>
      </h2>
      <p className="mt-1 max-w-2xl text-xs text-ink-500">{blurb}</p>
      {/* Wide tables scroll inside their own container so the page body never
          scrolls horizontally on a phone. */}
      <div className="card mt-3 overflow-x-auto p-0">
        <table className="w-full min-w-[48rem] text-sm">
          <caption className="sr-only">
            {heading} certifications, soonest first. Each row states its expiry in words as well as
            in colour.
          </caption>
          <thead className="bg-clay-100 text-left text-xs text-ink-600">
            <tr>
              <Th>Course</Th>
              <Th>Site</Th>
              <Th>Job function</Th>
              <Th>Outcome</Th>
              <Th>Expiry</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr
                key={row.id}
                className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                // Staggered 40ms apart, and capped: the watchlist can be long, and an
                // uncapped stagger would still be animating well after it was usable.
                style={{
                  animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both`,
                }}
              >
                <Td>
                  <span className="flex items-start gap-2">
                    <GraduationCap
                      size={16}
                      strokeWidth={1.75}
                      aria-hidden
                      className="mt-0.5 shrink-0 text-ink-400"
                    />
                    <span>
                      <span className="font-mono text-xs font-semibold text-ink-900">
                        {row.courseCode}
                      </span>
                      {row.courseTitle && (
                        <span className="mt-0.5 block text-xs text-ink-500">{row.courseTitle}</span>
                      )}
                    </span>
                  </span>
                </Td>
                <Td className="text-ink-600">{siteName.get(row.siteId) ?? row.siteId}</Td>
                <Td className="text-ink-800">{row.jobFunction || '—'}</Td>
                <Td className="text-ink-600">{row.outcome || '—'}</Td>
                <Td>
                  {/* Already judged server-side against this row's own site date, so
                      it is shown rather than recomputed — a second opinion arrived at
                      with the server's timezone would disagree for half the day. */}
                  <ExpiryDetail
                    state={row.state}
                    expiresOn={row.expiresOn}
                    daysUntilExpiry={row.daysUntilExpiry}
                  />
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function LoadError({ title, detail }: { readonly title: string; readonly detail: string }) {
  return (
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
        {title}
      </p>
      <p className="mt-1 text-sm text-ink-600">{detail}</p>
    </div>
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
