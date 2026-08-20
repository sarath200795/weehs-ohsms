import Link from 'next/link'
import { ACTION_SOURCES, type ActionSource, type ActionStatus } from '@weehs/domain'
import { ActionList } from '@/components/action-list'
import { getPrincipal } from '@/server/session'
import { trackerView } from '@/server/actions-tracker'
import {
  AlertTriangle,
  ArrowLeft,
  CalendarOff,
  CircleDashed,
  Clock,
  ListChecks,
  type LucideIcon,
} from 'lucide-react'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Action Tracker · WEEHS' }

/**
 * The Action Tracker.
 *
 * Every module's corrective and preventive work in one list, because a manager needs to
 * know what is outstanding — not what is outstanding per module. The counts across the top
 * are the whole point of the screen: if `overdue` is zero the rest can wait.
 */
export default async function ActionsPage({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; status?: string; mine?: string }>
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
  const source = ACTION_SOURCES.includes(params.source as ActionSource)
    ? (params.source as ActionSource)
    : undefined
  const status =
    params.status === 'open' || params.status === 'in_progress' || params.status === 'done'
      ? (params.status as ActionStatus)
      : undefined
  const mine = params.mine === '1'

  let view: Awaited<ReturnType<typeof trackerView>> | null = null
  let error: string | null = null
  try {
    view = await trackerView(principal, {
      source,
      status,
      ownerUid: mine ? principal.uid : undefined,
    })
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'Could not load the tracker.'
  }

  const today = new Date().toISOString().slice(0, 10)
  const summary = view?.summary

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
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <ListChecks size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Action Tracker</h1>
          <p className="mt-1 text-sm text-ink-600">
            Corrective and preventive actions from every module, in one place.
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

      {summary && (
        <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat
            icon={AlertTriangle}
            label="Overdue"
            value={summary.overdue}
            index={0}
            tone={summary.overdue > 0 ? 'critical' : 'neutral'}
          />
          <Stat icon={Clock} label="Due within 7 days" value={summary.dueSoon} index={1} />
          <Stat icon={CircleDashed} label="Open" value={summary.open} index={2} />
          {/* Surfaced as its own number rather than folded into "open", because an undated
              action never becomes overdue and so never escalates. It is the tracker's blind
              spot, and naming it is what makes it fixable. */}
          <Stat
            icon={CalendarOff}
            label="No due date"
            value={summary.undated}
            index={3}
            tone={summary.undated > 0 ? 'medium' : 'neutral'}
          />
        </dl>
      )}

      <div className="mt-6 flex flex-wrap gap-2 pb-1 text-sm">
        <Filter query={{}} label="All" active={!source && !status && !mine} />
        <Filter query={{ mine: '1' }} label="Assigned to me" active={mine} />
        <Filter query={{ status: 'open' }} label="Open" active={status === 'open'} />
        <Filter query={{ status: 'done' }} label="Completed" active={status === 'done'} />
      </div>

      {view && (
        <ActionList actions={view.actions} today={today} truncated={view.truncated} />
      )}
    </main>
  )
}

/* ── Tile tone ────────────────────────────────────────────────────────────────
   Tone is applied to the icon tile and to the number, never to the label — the
   label is what a colour-blind reader has, so the meaning has to survive the
   colour being dropped. `neutral` is the default rather than an absence, so a
   count of zero looks calm instead of unstyled.
   ─────────────────────────────────────────────────────────────────────────── */
type Tone = 'critical' | 'high' | 'medium' | 'neutral'

const TILE_TONE: Record<Tone, { tile: string; value: string }> = {
  critical: { tile: 'bg-red-50 text-red-600', value: 'text-red-700' },
  high: { tile: 'bg-orange-50 text-orange-600', value: 'text-orange-700' },
  medium: { tile: 'bg-amber-50 text-amber-600', value: 'text-amber-700' },
  neutral: { tile: 'bg-clay-100 text-ink-500', value: 'text-ink-900' },
}

function Stat({
  icon: Icon,
  label,
  value,
  index,
  tone = 'neutral',
}: {
  icon: LucideIcon
  label: string
  value: number
  index: number
  tone?: Tone | undefined
}) {
  const colours = TILE_TONE[tone]
  return (
    <div
      className="clay flex items-center gap-3 p-4"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
    >
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-2xl ${colours.tile}`}>
        <Icon size={19} strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <dt className="text-xs font-medium text-ink-600">{label}</dt>
        <dd className={`mt-0.5 text-2xl font-semibold leading-none ${colours.value}`}>{value}</dd>
      </div>
    </div>
  )
}

/**
 * A filter link.
 *
 * Takes the query as an object rather than a formatted string, because `typedRoutes`
 * validates route literals and `"/actions?status=open"` is not one. Passing a UrlObject
 * keeps the route checked and the query free-form, instead of casting the check away.
 */
function Filter({
  query,
  label,
  active,
}: {
  query: Record<string, string>
  label: string
  active: boolean
}) {
  return (
    <Link
      href={{ pathname: '/actions', query }}
      aria-current={active ? 'true' : undefined}
      className={`${active ? 'btn-primary' : 'btn-ghost'} px-3.5 py-2 text-sm`}
    >
      {label}
    </Link>
  )
}
