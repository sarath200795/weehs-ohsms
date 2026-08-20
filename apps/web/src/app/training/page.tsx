import Link from 'next/link'
import {
  EXPIRING_WINDOW_DAYS,
  RECORD_STATUSES,
  STATUS_META,
  type RecordStatus,
} from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  BookOpen,
  CalendarClock,
  ClipboardList,
  GraduationCap,
  Inbox,
  Presentation,
  type LucideIcon,
} from 'lucide-react'
import { ExpiryDetail } from '@/components/training-state-badge'
import { getPrincipal } from '@/server/session'
import { trainingOverview, type ExpiryRow, type TrainingOverview } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Training & Certifications · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The organization's expiry position.
//
// ── Why this page can exist while the names stay sealed ──────────────────────
//
// Every number and every row below is computed by `trainingOverview` on the server
// from the PLAINTEXT half of a certification record — course, completion date, expiry
// date, validity, site. Nothing here is decrypted, and nothing here needs a key to be
// unlocked, which is why the counts still work for a signed-in reader whose keys are
// locked and why a scheduled report could produce the same figures.
//
// The consequence is stated on the page rather than hidden: this screen names
// certifications, not people. `employeeName` arrives sealed on every row and is
// deliberately not rendered — printing ciphertext in a column headed "Person" would
// look like corrupted data. Names are assembled in the browser on /training/records.
//
// ── Why expired and expiring are separate sections, not one sorted list ──────
//
// They call for different actions. An expired certificate means somebody may be doing
// work today that they are not certified for; an expiring one means a course needs
// booking. A single list sorted by date buries the first inside the second as soon as
// the second is longer, and the second is almost always longer.
//
// ── The gap this page cannot show, stated plainly ────────────────────────────
//
// There is no "expiry not recorded" section any more. The replicated vocabulary has
// four states and a record with no expiry date reads as 'none' — the same value as a
// course that genuinely never lapses — so a record whose expiry nobody stored is
// indistinguishable here from one that cannot lapse. That is a real loss of signal
// against the previous implementation and it is named rather than papered over.
// ─────────────────────────────────────────────────────────────────────────────

const WATCH_SECTIONS: ReadonlyArray<{
  readonly state: RecordStatus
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
      `Lapses within ${EXPIRING_WINDOW_DAYS} days, counting today. Still valid — the person may ` +
      'lawfully do the work — but the refresher has to be booked now to keep it that way.',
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
    loadError =
      error instanceof Error ? error.message : 'The training position could not be loaded just now.'
  }

  if (loadError !== null || overview === null) {
    return (
      <Shell>
        <div
          role="alert"
          className="clay-inset flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={16}
            strokeWidth={2}
            aria-hidden
            className="mt-px shrink-0"
            style={{ color: 'var(--color-severity-critical)' }}
          />
          <div>{loadError ?? 'The training position could not be loaded just now.'}</div>
        </div>
      </Shell>
    )
  }

  const summary = overview.summary
  // Certified counts valid + expiring + non-expiring: a certificate expiring in three
  // weeks is valid today and the person may lawfully do the work. Counting them
  // non-compliant would mean the figure never reaches 100% in any organization large
  // enough to always have somebody inside the window.
  const certified = summary.valid + summary.expiring + summary.none
  const percent = summary.total === 0 ? null : Math.round((certified / summary.total) * 100)

  return (
    <Shell>
      <nav className="mb-6 flex flex-wrap gap-2 text-sm">
        <Tab href="/training/courses" icon={BookOpen}>
          Courses
        </Tab>
        <Tab href="/training/sessions" icon={Presentation}>
          Sittings
        </Tab>
        <Tab href="/training/records" icon={GraduationCap}>
          Certifications
        </Tab>
        <Tab href="/training/admin" icon={ClipboardList}>
          Assignments
        </Tab>
      </nav>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Certifications on file" value={String(summary.total)} />
        <Tile
          label="In date"
          value={percent === null ? '—' : `${percent}%`}
          hint={`${certified} of ${summary.total}`}
        />
        <Tile label="Expired" value={String(summary.expired)} tone="critical" />
        <Tile
          label={`Expiring ≤${EXPIRING_WINDOW_DAYS}d`}
          value={String(summary.expiring)}
          tone="medium"
        />
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-semibold text-ink-900">By status</h2>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-600">
          {RECORD_STATUSES.map((state) => (
            <li key={state}>
              {summary[state]} {STATUS_META[state].label.toLowerCase()}
            </li>
          ))}
        </ul>
      </section>

      {WATCH_SECTIONS.map((section) => {
        const rows = overview.watchlist.filter((row) => row.state === section.state)
        return (
          <section key={section.state} className="mt-8">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <section.icon size={16} strokeWidth={1.75} className="text-ink-500" aria-hidden />
              {section.heading}
              <span className="font-normal text-ink-500"> · {rows.length}</span>
            </h2>
            <p className="mt-1 max-w-3xl text-xs text-ink-500">{section.blurb}</p>

            {rows.length === 0 ? (
              <p className="clay-inset mt-3 p-4 text-sm text-ink-600">Nothing in this state.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {rows.map((row) => (
                  <li key={row.id}>
                    <WatchRow row={row} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}

      <p className="mt-10 flex items-start gap-2 text-xs text-ink-500">
        <BadgeCheck size={14} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
        <span>
          This page names certifications, not people. Every figure above is computed from the
          course, the completion date and the expiry date, none of which are encrypted — the
          employee&rsquo;s name is, and it is only ever assembled in a browser holding a key. Open{' '}
          <Link href="/training/records" className="font-semibold text-brand-700 hover:underline">
            Certifications
          </Link>{' '}
          to see who.
        </span>
      </p>
    </Shell>
  )
}

function WatchRow({ row }: { readonly row: ExpiryRow }) {
  return (
    <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-ink-900">
          {row.courseName || row.courseId}
        </p>
        <p className="mt-0.5 text-xs text-ink-500">
          {[row.category, row.site, row.trainerName].filter(Boolean).join(' · ') || 'No site scope'}
        </p>
      </div>
      <ExpiryDetail
        state={row.state}
        expiresOn={row.expiresOn}
        daysUntilExpiry={row.daysUntilExpiry}
      />
    </div>
  )
}

function Tile({
  label,
  value,
  hint,
  tone,
}: {
  readonly label: string
  readonly value: string
  readonly hint?: string
  readonly tone?: 'critical' | 'medium'
}) {
  const color =
    tone === 'critical'
      ? 'var(--color-severity-critical)'
      : tone === 'medium'
        ? 'var(--color-severity-medium)'
        : undefined

  return (
    <div className="card p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums" style={color ? { color } : undefined}>
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
    </div>
  )
}

function Tab({
  href,
  icon: Icon,
  children,
}: {
  // Typed from Link itself rather than as `string`: this project builds with typed
  // routes, so a literal path is checked against the real route table and a typo in a
  // nav link is a compile error instead of a 404 somebody finds later.
  readonly href: React.ComponentProps<typeof Link>['href']
  readonly icon: LucideIcon
  readonly children: React.ReactNode
}) {
  return (
    <Link href={href} className="btn-ghost text-sm">
      <Icon size={15} strokeWidth={2} aria-hidden />
      {children}
    </Link>
  )
}

function Shell({ children }: { readonly children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} aria-hidden />
        Home
      </Link>
      <h1 className="mt-3 flex items-center gap-2 text-xl font-semibold text-ink-900">
        <GraduationCap size={20} strokeWidth={1.75} className="text-ink-500" aria-hidden />
        Training &amp; Certifications
      </h1>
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
