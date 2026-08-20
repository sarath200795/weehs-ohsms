import Link from 'next/link'
import { ROLLUP_STALE_AFTER_DAYS, type Rate } from '@weehs/domain'
import { getPrincipal } from '@/server/session'
import { dashboard } from '@/server/analytics'
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Clock,
  HeartPulse,
  Info,
  ListChecks,
  Lock,
  ShieldCheck,
  Siren,
  type LucideIcon,
} from 'lucide-react'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Analytics · WEEHS' }

/**
 * The safety dashboard.
 *
 * ── Why this page reads a rollup and never the records ────────────────────────
 *
 * Every figure here comes from a stored rollup. Computing them at page load would mean
 * fanning in over every incident, injury, action and training record in the org on each
 * view — which is slow, expensive, and gets slower exactly as an organisation grows.
 *
 * The cost of that choice is that a figure can be out of date, and the mitigation is
 * that the page says so. `rollupFreshness` is rendered, not swallowed: a dashboard that
 * silently shows last week's numbers is worse than one that admits it, because somebody
 * will act on them.
 *
 * ── A missing rollup is not zero ──────────────────────────────────────────────
 *
 * Nothing recomputed yet renders as an explanation, never as a grid of zeroes. Zero
 * incidents and no data are indistinguishable on a tile, and one of them is a claim
 * about safety performance that nobody made.
 */
export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ site?: string }>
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
  let view: Awaited<ReturnType<typeof dashboard>> | null = null
  let error: string | null = null
  try {
    view = await dashboard(principal, params.site ?? null)
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'Could not load analytics.'
  }

  const rollup = view?.rollup ?? null

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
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
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-700">
          <BarChart3 size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Analytics</h1>
          <p className="mt-1 text-sm text-ink-600">
            {view?.scope === 'site' ? `Site ${view.siteId}` : 'Organization-wide'} · computed
            periodically, not live.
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

      {view && view.sites.length > 1 && (
        <div className="mt-6 flex flex-wrap gap-2 text-sm">
          <Scope label="All sites" query={{}} active={view.scope === 'org'} />
          {view.sites.map((s) => (
            <Scope
              key={s.siteId}
              label={s.code}
              query={{ site: s.siteId }}
              active={view.siteId === s.siteId}
            />
          ))}
        </div>
      )}

      {view && !rollup && (
        <div className="clay-inset mt-6 p-8 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
            <BarChart3 size={22} strokeWidth={1.75} />
          </span>
          <p className="mt-3 text-sm font-semibold text-ink-900">No figures computed yet</p>
          <p className="mx-auto mt-1 max-w-lg text-sm text-ink-600">
            {/* Deliberately not a grid of zeroes. "Nothing happened" and "nothing has been
                calculated" look identical on a tile, and only one of them is a claim about
                this organization&rsquo;s safety performance. */}
            Analytics are precomputed rather than calculated on each view. Once a
            recomputation has run for this scope, the figures appear here.
          </p>
        </div>
      )}

      {view && rollup && (
        <>
          <Freshness freshness={view.freshness} />

          <Section icon={HeartPulse} tone="bg-red-50 text-red-600" title="Harm rates">
            <RateTile label="LTIFR" rate={rollup.harm.ltifr} index={0} />
            <RateTile label="TRIR" rate={rollup.harm.trir} index={1} />
            <RateTile label="Severity rate" rate={rollup.harm.severityRate} index={2} />
            <Tile
              label="Injury records"
              value={rollup.harm.injuryRecords}
              hint="Counted per injured person, not per incident."
              index={3}
            />
          </Section>

          <Section icon={Siren} tone="bg-amber-50 text-amber-600" title="Incidents">
            <Tile label="Reported" value={rollup.incidents.total} index={0} />
            <Tile label="Open" value={rollup.incidents.open} index={1} />
            <Tile
              label="Notification overdue"
              value={rollup.incidents.notificationOverdue}
              tone={rollup.incidents.notificationOverdue > 0 ? 'critical' : undefined}
              index={2}
            />
            {/* Share rather than ratio when nothing was harmed: an undefined ratio is
                not infinity, and "∞ near misses per injury" is how a good result becomes
                a joke on a wall display. */}
            <Tile
              label={rollup.incidents.nearMissRatio === null ? 'Near-miss share' : 'Near miss : harm'}
              value={
                rollup.incidents.nearMissRatio === null
                  ? formatPercent(rollup.incidents.nearMissShare)
                  : `${rollup.incidents.nearMissRatio.toFixed(1)} : 1`
              }
              index={3}
            />
          </Section>

          <Section icon={ListChecks} tone="bg-emerald-50 text-emerald-600" title="Outstanding work">
            <Tile
              label="Actions overdue"
              value={rollup.actions.overdue}
              tone={rollup.actions.overdue > 0 ? 'critical' : undefined}
              index={0}
            />
            <Tile label="Actions open" value={rollup.actions.open} index={1} />
            <Tile
              label="Actions with no due date"
              value={rollup.actions.undated}
              tone={rollup.actions.undated > 0 ? 'medium' : undefined}
              hint="These never become overdue, so they never escalate."
              index={2}
            />
            <Tile
              label="Findings past response date"
              value={rollup.findings.responseOverdue}
              tone={rollup.findings.responseOverdue > 0 ? 'high' : undefined}
              index={3}
            />
          </Section>

          <Section icon={ShieldCheck} tone="bg-violet-50 text-violet-600" title="Compliance">
            <Tile
              label="Training compliance"
              value={formatPercent(rollup.training.compliancePercent)}
              index={0}
            />
            <Tile
              label="Documents overdue for review"
              value={rollup.documents.findings}
              tone={rollup.documents.findings > 0 ? 'high' : undefined}
              index={1}
            />
            <Tile
              label="Equipment overdue"
              value={rollup.equipment.byWorstLevel.overdue ?? 0}
              tone={(rollup.equipment.byWorstLevel.overdue ?? 0) > 0 ? 'high' : undefined}
              index={2}
            />
            <Tile
              label="Cameras online"
              value={`${rollup.cctv.online} / ${rollup.cctv.total}`}
              index={3}
            />
          </Section>

          <p className="mt-8 flex items-start gap-2 text-xs text-ink-600">
            {/* The boundary, stated on the screen rather than only in the code. */}
            <Lock size={13} strokeWidth={2} className="mt-0.5 shrink-0" />
            <span>
              Narratives, clinical detail and identities are encrypted and cannot be counted here.
              Every figure above is derived from the plain fields only.
            </span>
          </p>
        </>
      )}
    </main>
  )
}

/** A titled band of tiles. The icon makes the four bands scannable without reading. */
function Section({
  icon: Icon,
  tone,
  title,
  children,
}: {
  icon: LucideIcon
  tone: string
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="mt-8">
      <h2 className="flex items-center gap-2">
        <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-xl ${tone}`} aria-hidden>
          <Icon size={15} strokeWidth={2} />
        </span>
        <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">{title}</span>
      </h2>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">{children}</dl>
    </section>
  )
}

function Freshness({ freshness }: { freshness: Awaited<ReturnType<typeof dashboard>>['freshness'] }) {
  if (freshness.state === 'fresh') {
    return (
      <p className="mt-5 flex items-center gap-1.5 text-xs text-ink-600">
        <Clock size={13} strokeWidth={2} className="shrink-0" />
        Computed {freshness.computedAt?.slice(0, 16).replace('T', ' ')} UTC.
      </p>
    )
  }

  const message =
    freshness.state === 'stale'
      ? `These figures are ${freshness.ageDays} days old. Recomputation runs about every ${ROLLUP_STALE_AFTER_DAYS} day — if this keeps growing, the scheduler has stopped.`
      : freshness.state === 'wrong_version'
        ? 'These figures were computed by an older version of the calculations and may not mean what the labels say. Recompute before relying on them.'
        : 'These figures do not say when they were computed, so they cannot be treated as current.'

  return (
    <div
      role="note"
      className="clay-inset mt-5 flex items-start gap-2.5 bg-amber-50 p-4 text-sm text-amber-900"
    >
      <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
      <span>{message}</span>
    </div>
  )
}

/* ── Tile tone ────────────────────────────────────────────────────────────────
   The number carries the tone, the label never does — a reader who cannot separate
   the hues still gets the whole meaning from the words. `neutral` is a real entry
   rather than an absence so a calm figure is styled, not merely unstyled.
   ─────────────────────────────────────────────────────────────────────────── */
type Tone = 'critical' | 'high' | 'medium' | 'neutral'

const TILE_TONE: Record<Tone, string> = {
  critical: 'text-red-700',
  high: 'text-orange-700',
  medium: 'text-amber-700',
  neutral: 'text-ink-900',
}

/**
 * A rate tile.
 *
 * Prints the basis alongside the number. LTIFR over 200,000 hours and over 1,000,000
 * hours differ by a factor of five, so a bare "3.1" is a figure nobody can check.
 */
function RateTile({ label, rate, index }: { label: string; rate: Rate; index: number }) {
  const entrance = { animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }

  if (rate.value === null) {
    return (
      <div className="clay flex flex-col p-4" style={entrance}>
        <dt className="text-xs font-medium text-ink-600">{label}</dt>
        {/* The reason, not a dash. "No hours recorded" and "hours recorded as zero" are
            different problems with different fixes, and both would print as "—". */}
        <dd className="mt-1.5 text-sm text-ink-600">
          {rate.unavailable === 'no_hours' ? 'Hours worked not recorded' : 'Hours worked unusable'}
        </dd>
      </div>
    )
  }

  return (
    <div className="clay flex flex-col p-4" style={entrance}>
      <dt className="text-xs font-medium text-ink-600">{label}</dt>
      <dd className="mt-1 text-3xl font-semibold leading-none text-ink-900">
        {rate.value.toFixed(2)}
      </dd>
      <dd className="mt-1.5 text-xs text-ink-500">per {rate.basis.toLocaleString()} hours</dd>
    </div>
  )
}

function Tile({
  label,
  value,
  tone = 'neutral',
  hint,
  index,
}: {
  label: string
  value: number | string
  tone?: Tone | undefined
  hint?: string | undefined
  index: number
}) {
  return (
    <div
      className="clay flex flex-col p-4"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
    >
      <dt className="text-xs font-medium text-ink-600">{label}</dt>
      <dd className={`mt-1 text-3xl font-semibold leading-none ${TILE_TONE[tone]}`}>{value}</dd>
      {hint && (
        <dd className="mt-2 flex items-start gap-1.5 text-xs text-ink-500">
          <Info size={12} strokeWidth={2} className="mt-0.5 shrink-0" />
          <span>{hint}</span>
        </dd>
      )}
    </div>
  )
}

/** Null means undefined, not zero — a percentage over an empty set has no value. */
function formatPercent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(0)}%`
}

function Scope({
  label,
  query,
  active,
}: {
  label: string
  query: Record<string, string>
  active: boolean
}) {
  return (
    <Link
      href={{ pathname: '/analytics', query }}
      aria-current={active ? 'true' : undefined}
      className={`${active ? 'btn-primary' : 'btn-ghost'} px-3.5 py-2 text-sm`}
    >
      {label}
    </Link>
  )
}
