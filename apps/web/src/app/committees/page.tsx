import Link from 'next/link'
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Plus,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import { getPrincipal } from '@/server/session'
import { listCommittees } from '@/server/committees'
import {
  CadenceBadge,
  CadenceDetail,
  FrequencyLabel,
  StatutoryChip,
} from '@/components/committee-badges'
import {
  MEETING_DUE_LEVELS,
  MEETING_DUE_LEVEL_LABELS,
  MEETING_DUE_SOON_DAYS,
  canCreateCommittee,
  sortCommitteesByUrgency,
  summariseCommitteeRegister,
  type CommitteeSummary,
} from '@weehs/domain'
import type { Site } from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The committee register.
//
// ── The question this page answers ───────────────────────────────────────────
//
// "Is this organization actually consulting its workforce, and are the meetings it
// holds valid?" Those are two different questions and the page keeps them apart, because
// a committee that gathers monthly without a worker representative present looks
// perfectly healthy on any count of meetings and discharges nothing.
//
// So the worst rows sort to the top, the summary at the head says how many are in each
// state, and every row carries BOTH the cadence verdict and how many of its meetings were
// quorate. "6 meetings, 2 quorate" is the row that starts the conversation this module
// exists for.
//
// Not grouped by kind, unlike the equipment register: every committee has the same
// columns, so one table reads better than five. It IS sorted with statutory committees
// ahead of voluntary ones at the same level — see compareCommitteeUrgency.
// ─────────────────────────────────────────────────────────────────────────────

export default async function CommitteesPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the HSE committees at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="btn-ghost">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let rows: readonly CommitteeSummary[] = []
  let sites: readonly Site[] = []
  let loadError: string | null = null

  try {
    const listing = await listCommittees(principal)
    rows = sortCommitteesByUrgency(listing.rows)
    sites = listing.sites
  } catch (error) {
    // Reported, not thrown into a blank error page: "no committees" and "the register is
    // unreachable" call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load committees'
  }

  const siteName = new Map(sites.map((s) => [s.siteId, `${s.code} — ${s.name}`]))
  const stats = summariseCommitteeRegister(rows)
  const canCreate = sites.some((site) =>
    canCreateCommittee(principal, {
      siteId: site.siteId,
      region: site.region,
      entity: site.entity,
    }),
  )

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
            <Users size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">HSE Committees</h1>
            <p className="mt-1 text-sm text-ink-600">
              {rows.length} {rows.length === 1 ? 'committee' : 'committees'} across {sites.length}{' '}
              {sites.length === 1 ? 'site' : 'sites'} you can reach
              {stats.statutory > 0 && ` · ${stats.statutory} statutory`}
            </p>
          </div>
        </div>
        {canCreate && (
          <Link href="/committees/new" className="btn-primary">
            <Plus size={15} aria-hidden />
            Constitute a committee
          </Link>
        )}
      </header>

      {loadError && (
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
          <div>
            <p className="text-sm font-semibold text-ink-900">
              Could not load the committee register
            </p>
            <p className="mt-1 text-sm text-ink-600">{loadError}</p>
            <p className="mt-1 text-xs text-ink-600">
              If the Firestore emulator is not running, start it with <code>npm run emulators</code>
              , then seed with <code>npm run seed</code>.
            </p>
          </div>
        </div>
      )}

      {!loadError && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there are no committees to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && sites.length > 0 && rows.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No committees yet"
            body="Constitute the safety committee for each site. A statutory safety committee needs equal representation of workers and management, a chairperson and a secretary — the register will tell you when it is lawfully constituted."
          />
        </div>
      )}

      {rows.length > 0 && (
        <>
          <section className="mt-6" aria-labelledby="cadence-summary">
            <SectionHeading id="cadence-summary" icon={CalendarClock}>
              Meeting cadence
            </SectionHeading>
            <ul className="mt-3 flex flex-wrap gap-2">
              {MEETING_DUE_LEVELS.map((level) => (
                <li key={level}>
                  <CadenceBadge level={level}>
                    {stats.byLevel[level]} {MEETING_DUE_LEVEL_LABELS[level].toLowerCase()}
                  </CadenceBadge>
                </li>
              ))}
            </ul>
            <p className="mt-2 max-w-3xl text-xs text-ink-600">
              Measured from the last <strong>quorate</strong> meeting — a meeting held without a
              quorum is not a valid meeting and does not restart the clock. “Due soon” means within{' '}
              {MEETING_DUE_SOON_DAYS} days.
              {stats.compositionBreaches > 0 && (
                <>
                  {' '}
                  <strong>
                    {stats.compositionBreaches}{' '}
                    {stats.compositionBreaches === 1 ? 'committee is' : 'committees are'} not
                    correctly constituted
                  </strong>{' '}
                  — see the rows marked below.
                </>
              )}
            </p>
          </section>

          {/* Wide tables scroll inside their own container so the page body never scrolls
              horizontally on a phone. */}
          <div className="card mt-6 overflow-x-auto">
            <table className="w-full min-w-[60rem] text-sm">
              <caption className="sr-only">
                HSE committees, worst cadence first, statutory committees ahead of voluntary ones at
                the same level. Each row states its state in words.
              </caption>
              <thead className="bg-clay-100 text-left text-ink-700">
                <tr>
                  <Th>Committee</Th>
                  <Th>Site</Th>
                  <Th>Required</Th>
                  <Th>Cadence</Th>
                  <Th>Meetings</Th>
                  <Th>Composition</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr
                    key={row.id}
                    className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                    /* Capped at eight steps: a large organization has a committee per
                       site, and a stagger over all of them would still be animating
                       after the reader has started reading. */
                    style={{
                      animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
                    }}
                  >
                    <Td>
                      <span className="flex items-center gap-2">
                        <UsersRound size={16} className="shrink-0 text-ink-500" aria-hidden />
                        <Link
                          href={`/committees/${row.id}`}
                          className="font-semibold text-ink-900 underline decoration-dotted underline-offset-2 transition-colors hover:text-brand-700"
                        >
                          {row.name}
                        </Link>
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-600">
                        {row.typeLabel}
                        {row.statutory && <StatutoryChip />}
                      </span>
                    </Td>
                    <Td>{siteName.get(row.siteId) ?? row.siteId}</Td>
                    <Td>
                      <FrequencyLabel frequency={row.frequency} />
                      <span className="mt-1 block text-xs text-ink-600">{row.status}</span>
                    </Td>
                    <Td>
                      <CadenceDetail cadence={row.cadence} />
                    </Td>
                    <Td>
                      {/* Two numbers, deliberately. Conflating them is how an inquorate
                          gathering gets presented as compliance. */}
                      <span className="tabular-nums">
                        {row.meetingsHeld} held · {row.quorateMeetings} quorate
                      </span>
                      {row.meetingsHeld > row.quorateMeetings && (
                        <span
                          className="mt-1 block text-xs"
                          style={{ color: 'var(--color-severity-high)' }}
                        >
                          {row.meetingsHeld - row.quorateMeetings} did not reach a quorum
                        </span>
                      )}
                    </Td>
                    <Td>
                      <span className="tabular-nums">
                        {row.rosterSize} members ({row.seats.management}M / {row.seats.worker}W)
                      </span>
                      {row.composition.length > 0 && (
                        <span
                          className="mt-1 flex items-center gap-1.5 text-xs"
                          style={{ color: 'var(--color-severity-critical)' }}
                        >
                          <AlertTriangle size={13} className="shrink-0" aria-hidden />
                          {row.statutory ? 'Not lawfully constituted' : 'Composition problem'}
                        </span>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Shell>
  )
}

function SectionHeading({
  id,
  icon: Icon,
  children,
}: {
  readonly id?: string | undefined
  readonly icon: LucideIcon
  readonly children: React.ReactNode
}) {
  return (
    <h2
      id={id}
      className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-600"
    >
      <Icon size={15} className="shrink-0 text-ink-500" />
      {children}
    </h2>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} aria-hidden />
          WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-violet-50 text-violet-600">
        <Users size={22} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 text-xs font-semibold uppercase tracking-wide">{children}</th>
}
function Td({ children }: { children: React.ReactNode }) {
  return <td className="px-3 py-3 align-top">{children}</td>
}
