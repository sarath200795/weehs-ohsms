import Link from 'next/link'
import { dayNumber, type CalendarDate, type Site, type TrainingSession } from '@weehs/domain'
import { AlertTriangle, ArrowLeft, BadgeCheck, Inbox, KeyRound, ListFilter } from 'lucide-react'
import { TrainingRecordPanel } from '@/components/training-record-panel'
import { getPrincipal } from '@/server/session'
import {
  TrainingNotFound,
  getSession,
  recordContext,
  todayAtSite,
  trainingSites,
  type RecordContext,
} from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Certification records · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The only page in this module where a person is named.
//
// ── Why this page renders almost nothing itself ──────────────────────────────
//
// Every record's `personName`, `personId`, `certificateNo` and `notes` are sealed
// before they leave the browser that wrote them, and the server holds no key that
// could open them — that is the design, not a limitation to work around. So the rows
// cannot be rendered here. This page's whole job is to hand `TrainingRecordPanel` the
// schema, the writable sites and the right date, and let the browser fetch the
// ciphertext and open it with the reader's own keys.
//
// What that buys is on the other pages: /training counts expired, expiring and in-date
// certifications over the WHOLE register, server-side, with nothing unlocked, because
// course, outcome and expiry date are deliberately not sealed. The numbers work
// locked; only the names need a key.
//
// ── Why ?session= is a filter and not a separate route ───────────────────────
//
// A session's roll is the same list with one predicate applied, read by the same
// person with the same keys. A /training/sessions/[id]/records route would be a second
// copy of this page whose only difference is a where-clause — and the filtering
// already happens inside `listRecords`, which the panel calls through its API route.
//
// ── Why the date is fetched here rather than in the panel ────────────────────
//
// Certification is judged against today at the SITE, not today on the server. A
// browser could read its own clock, but a browser in Dubai looking at a Chennai site
// would then disagree with the register about which certificates have lapsed. So the
// date comes from the site registry, through `todayAtSite`, exactly as it does for
// the server-rendered overview.
// ─────────────────────────────────────────────────────────────────────────────

export default async function TrainingRecordsPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string }>
}) {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in, then unlock your keys, to read the certification records at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  const params = await searchParams
  const sessionId = params.session === undefined || params.session === '' ? undefined : params.session

  let context: RecordContext | null = null
  let sites: readonly Site[] = []
  let loadError: string | null = null

  try {
    const [ctx, readable] = await Promise.all([recordContext(principal), trainingSites(principal)])
    context = ctx
    sites = readable
  } catch (error) {
    // Reported rather than thrown into a blank error page: "no records" and "the
    // register is unreachable" call for entirely different actions — and neither of
    // them is "your keys are locked", which the panel reports separately.
    loadError = error instanceof Error ? error.message : 'Could not load the certification register'
  }

  // A session filter that names a session the caller cannot read is dropped rather
  // than refused. `getSession` already collapses "does not exist" into "you may not
  // see it", so honouring the filter would show an empty roll and imply the session
  // exists; dropping it shows the whole register, which is what they asked to see
  // before the query string was appended.
  let session: TrainingSession | null = null
  if (sessionId !== undefined && loadError === null) {
    try {
      session = await getSession(principal, sessionId)
    } catch (error) {
      if (!(error instanceof TrainingNotFound)) throw error
    }
  }

  const scoped = session !== null

  return (
    <Shell>
      <header>
        <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <BadgeCheck size={20} strokeWidth={1.75} />
          </span>
          {scoped ? 'Session roll' : 'Certification records'}
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-600">
          {scoped && session !== null ? (
            <>
              Everybody certified from <span className="font-mono">{session.courseCode}</span>
              {session.heldOn ? ` held on ${session.heldOn}` : ''}. Attendance is one record per
              person, each carrying that person&rsquo;s own outcome and expiry — there is no separate
              attendee list, because a second list of names could disagree with the certificates.
            </>
          ) : (
            <>
              One record per person per course, soonest to expire first. This is the only page that
              names anybody: the four identifying fields are encrypted in the browser before they are
              sent, so reading them needs your keys unlocked.
            </>
          )}
        </p>
      </header>

      {scoped && (
        <p className="mt-4 text-sm">
          <Link href="/training/records" className="btn-ghost">
            <ListFilter size={16} strokeWidth={1.75} />
            Show every certification instead
          </Link>
        </p>
      )}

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
            Could not load the certification register
          </p>
          <p className="mt-1 text-sm text-ink-600">{loadError}</p>
        </div>
      )}

      {!loadError && context !== null && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there are no certifications to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && context !== null && sites.length > 0 && (
        <>
          <div className="mt-8">
            <TrainingRecordPanel
              schema={context.schema}
              siteOptions={context.siteOptions}
              canCreate={context.siteOptions.length > 0}
              sessionId={sessionId}
              defaults={defaultsFor(session)}
              today={registerDate(sites, session)}
              heading={scoped ? 'Certifications from this session' : 'Certifications'}
              blurb={
                context.siteOptions.length > 0
                  ? 'Names, employee ids, certificate numbers and notes are sealed in this browser before they are sent. Course, outcome and expiry are not, which is what lets the compliance counts be computed without a key.'
                  : 'You can read these records but not add to them. Recording a certification needs create:training at the site the person works at.'
              }
            />
          </div>

          <section className="clay-inset mt-10 p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <KeyRound size={16} strokeWidth={1.75} className="text-ink-500" />
              What is encrypted, and what is not
            </h2>
            <p className="mt-2 max-w-2xl text-xs text-ink-600">
              Sealed before leaving this browser:{' '}
              <span className="font-mono">{context.mustSeal.join(', ') || 'nothing'}</span>.
              {context.blindIndexed.length > 0 && (
                <>
                  {' '}
                  Of those,{' '}
                  <span className="font-mono">{context.blindIndexed.join(', ')}</span> also carries a
                  one-way digest, so every record for one employee can be found without the register
                  ever being able to read who they are.
                </>
              )}{' '}
              Everything compliance is computed from — the course, the outcome, the completion date
              and the expiry date — is stored in the clear on purpose. Had the expiry date been
              sealed too, the{' '}
              <Link
                href="/training"
                className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
              >
                expiry position
              </Link>{' '}
              could only have been produced by shipping every record to a browser and decrypting it,
              which is impossible for a locked session and unavailable to a scheduled report.
            </p>
          </section>
        </>
      )}
    </Shell>
  )
}

/**
 * Pre-fill for a record added to a known session.
 *
 * Only the fields the session actually settles. The person, the outcome and the
 * completion date are per attendee and are the reason a record exists at all, so
 * defaulting them would be inventing evidence.
 */
function defaultsFor(
  session: TrainingSession | null,
): Readonly<Record<string, unknown>> | undefined {
  if (session === null) return undefined
  return {
    sessionId: session.id,
    siteId: session.siteId,
    courseCode: session.courseCode,
    ...(session.heldOn === null ? {} : { completedOn: session.heldOn }),
  }
}

/**
 * The date this page judges certificates against.
 *
 * Scoped to a session, it is today at THAT session's site — exact, and the only
 * honest answer when the roll belongs to one place.
 *
 * Unscoped, the register spans sites in different timezones and the panel takes one
 * date, so the LATEST of them is used. That choice is deliberate in both directions:
 * it is the permissive end for the "completed in the future" check, so nobody at a
 * site that is already tomorrow is stopped from entering a completion that genuinely
 * happened today; and it is the conservative end for expiry, so a certificate is never
 * shown as valid here after it has lapsed anywhere. The authoritative per-site
 * judgement is on /training, which judges every row against its own site's date, and
 * `createRecord` re-derives the dates server-side regardless of what this page said.
 *
 * Compared through `dayNumber` rather than by string ordering, so the comparison
 * uses the same parse as every other date in the platform and an unparseable
 * registry entry sorts out of the way instead of winning by being alphabetically
 * large.
 */
function registerDate(sites: readonly Site[], session: TrainingSession | null): CalendarDate {
  if (session !== null) {
    const home = sites.find((site) => site.siteId === session.siteId)
    if (home) return todayAtSite(home)
  }

  let latest: CalendarDate = ''
  let latestDay = Number.NEGATIVE_INFINITY

  for (const site of sites) {
    const date = todayAtSite(site)
    const day = dayNumber(date)
    if (day !== null && day > latestDay) {
      latest = date
      latestDay = day
    }
  }

  // Falls back to the first site's date rather than to an empty string: an empty date
  // would make certificationState report every record as being of unknown state, which
  // reads as a data fault rather than as the registry misconfiguration it would be.
  return latest === '' ? (sites[0] ? todayAtSite(sites[0]) : '') : latest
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
