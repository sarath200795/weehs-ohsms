import Link from 'next/link'
import {
  MODULE_GROUPS,
  MODULE_GROUP_DESCRIPTIONS,
  MODULE_GROUP_LABELS,
  ROLE_LABELS,
  can,
  modulesInGroup,
  type ModuleDefinition,
  type ModuleGroup,
  type Principal,
} from '@weehs/domain'
import { getPrincipal } from '@/server/session'
import { listAccessibleSites } from '@/server/sites'
import { getMember } from '@/server/members'
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Cctv,
  ClipboardCheck,
  FileText,
  Flame,
  GraduationCap,
  HeartPulse,
  ListChecks,
  MapPin,
  ScrollText,
  Settings,
  Siren,
  Target,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react'

export const dynamic = 'force-dynamic'

/**
 * The home page: every module, grouped.
 *
 * Driven entirely by the module registry in packages/domain, so adding a module is
 * one entry in one file rather than an entry plus a nav item plus a permission
 * check that can disagree with it.
 *
 * Two things it deliberately does NOT do:
 *
 *   · Show a module the caller cannot use. A tile that leads to a refusal is worse
 *     than no tile: it looks like the app is broken rather than like the role is
 *     working.
 *   · Link to a module that does not exist. Unbuilt modules render as visibly
 *     unavailable, because a grid of tiles that 404 makes the whole app feel
 *     untrustworthy — and hides which parts genuinely work.
 */
export default async function Home() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <h1 className="text-2xl font-semibold tracking-tight">WEEHS</h1>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          Occupational Health &amp; Safety Management System
        </p>
        <div className="mt-8 rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
          <p className="text-sm font-medium">Not signed in</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-[var(--color-ink-muted)]">
            Sign in to see the modules your roles give you access to.
          </p>
          <Link
            href="/sign-in"
            className="mt-4 inline-block rounded-md bg-[var(--color-ink)] px-4 py-2 text-sm font-medium text-[var(--color-surface)]"
          >
            Sign in
          </Link>
        </div>
      </Shell>
    )
  }

  // Site count is the one live figure worth showing here: it tells the user
  // immediately whether their scope is what they expect.
  let siteCount: number | null = null
  let me: Awaited<ReturnType<typeof getMember>> = null
  try {
    const [sites, member] = await Promise.all([
      listAccessibleSites(principal),
      getMember(principal, principal.uid).catch(() => null),
    ])
    siteCount = sites.length
    me = member
  } catch {
    // A dashboard that fails to render because a count could not be fetched is
    // worse than a dashboard with no count.
    siteCount = null
  }

  return (
    <Shell>
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">WEEHS</h1>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          Occupational Health &amp; Safety Management System
        </p>
      </header>

      <section className="clay-inset mt-6 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="text-sm">
              Signed in as{' '}
              <span className="font-semibold">
                {me?.displayName || me?.email || principal.uid}
              </span>
              {me?.displayName && me.email && (
                <span className="text-ink-600"> · {me.email}</span>
              )}
            </p>
            <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
              {principal.assignments
                .map(
                  (a) => `${ROLE_LABELS[a.role]}${a.scopeId ? ` · ${a.scopeId}` : ' · organization'}`,
                )
                .join('  |  ')}
            </p>
          </div>
          {siteCount !== null && (
            <p className="text-xs text-[var(--color-ink-muted)]">
              {siteCount} {siteCount === 1 ? 'site' : 'sites'} in scope
            </p>
          )}
        </div>
      </section>

      {MODULE_GROUPS.map((group) => (
        <ModuleSection key={group} group={group} principal={principal} />
      ))}
    </Shell>
  )
}

function ModuleSection({ group, principal }: { group: ModuleGroup; principal: Principal }) {
  // Hidden entirely when the caller can reach nothing in it, rather than shown as
  // an empty heading — an "Administration" header with no contents reads as a
  // loading failure.
  const visible = modulesInGroup(group).filter((m) => isVisibleTo(principal, m))
  if (visible.length === 0) return null

  return (
    <section className="mt-10">
      <h2 className="text-sm font-medium uppercase tracking-wide">
        {MODULE_GROUP_LABELS[group]}
      </h2>
      <p className="mt-1 max-w-2xl text-sm text-[var(--color-ink-muted)]">
        {MODULE_GROUP_DESCRIPTIONS[group]}
      </p>

      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((module, index) => (
          <li key={module.key}>
            <ModuleTile module={module} index={index} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Can this principal reach this module at all?
 *
 * `view:<resource>` at ANY scope — the tile leads to a list that scopes itself, so
 * the question here is whether they hold the permission at all, not whether a
 * particular record is reachable.
 */
function isVisibleTo(principal: Principal, module: ModuleDefinition): boolean {
  const permission = `view:${module.resource}` as const
  if (can(principal, permission, 'org')) return true
  // A scoped grant does not reach an org-wide target, so probe with the scope the
  // caller actually holds.
  return principal.assignments.some((a) =>
    can(principal, permission, {
      siteId: a.scopeId ?? '',
      region: a.scopeId ?? '',
      entity: a.scopeId ?? '',
    }),
  )
}

/* ── Module identity: icon and tone ───────────────────────────────────────────
   Kept in the web app rather than in `packages/domain/src/modules.ts`, because an
   icon component and a Tailwind class are presentation and the registry is domain.
   The domain package is forbidden from depending on anything — dependency-cruiser
   enforces it — and a lucide import there would be the first crack in that.

   Keyed off `module.key`, so a new module gets a deliberate icon rather than
   silently inheriting a neutral one. The fallback exists for safety, not as the
   normal path.
   ─────────────────────────────────────────────────────────────────────────── */
const MODULE_ICON: Record<string, LucideIcon> = {
  incidents: AlertTriangle,
  injuries: HeartPulse,
  equipment: Flame,
  cctv: Cctv,
  drills: Siren,
  committee: Users,
  risk: Target,
  audit: ClipboardCheck,
  actions: ListChecks,
  documents: FileText,
  training: GraduationCap,
  analytics: BarChart3,
  sites: MapPin,
  users: UserCog,
  orgSettings: Settings,
  auditLog: ScrollText,
}

/** Tone follows what the module is FOR, not a rotation through the palette. */
const MODULE_TONE: Record<string, string> = {
  incidents: 'bg-red-50 text-red-600',
  injuries: 'bg-red-50 text-red-600',
  equipment: 'bg-amber-50 text-amber-600',
  cctv: 'bg-sky-50 text-sky-600',
  drills: 'bg-amber-50 text-amber-600',
  committee: 'bg-violet-50 text-violet-600',
  risk: 'bg-brand-50 text-brand-700',
  audit: 'bg-violet-50 text-violet-600',
  actions: 'bg-emerald-50 text-emerald-600',
  documents: 'bg-sky-50 text-sky-600',
  training: 'bg-emerald-50 text-emerald-600',
  analytics: 'bg-brand-50 text-brand-700',
  sites: 'bg-emerald-50 text-emerald-600',
  users: 'bg-violet-50 text-violet-600',
  orgSettings: 'bg-clay-100 text-ink-600',
  auditLog: 'bg-clay-100 text-ink-600',
}

function ModuleTile({ module, index }: { module: ModuleDefinition; index: number }) {
  const Icon = MODULE_ICON[module.key] ?? FileText
  const tone = MODULE_TONE[module.key] ?? 'bg-clay-100 text-ink-600'

  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className={`grid h-11 w-11 place-items-center rounded-2xl ${tone}`}>
          <Icon size={22} strokeWidth={1.75} />
        </span>
        {module.keyClass === 'medical' && (
          <span
            className="chip bg-red-50 text-red-700"
            title="Contains clinical data, encrypted under a separate key"
          >
            Medical
          </span>
        )}
      </div>

      <div>
        <span className="text-sm font-semibold text-ink-900">{module.label}</span>
        <p className="mt-1 text-xs leading-relaxed text-ink-600">{module.description}</p>
      </div>

      {!module.built && (
        <span className="mt-auto text-[11px] font-semibold uppercase tracking-wide text-ink-400">
          Not built yet
        </span>
      )}
    </>
  )

  if (!module.built) {
    return (
      <div
        aria-disabled
        className="clay-inset flex h-full flex-col gap-3 p-5 opacity-70"
        style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
      >
        {body}
      </div>
    )
  }

  return (
    <Link
      href={module.href as '/sites'}
      /* The lift is 2px and 200ms. A card that jumps announces itself; this one
         acknowledges the cursor and gets out of the way. The press is a scale
         down rather than a colour change, which is what makes it feel like clay
         rather than paint. */
      className="card group flex h-full flex-col gap-3 p-5 transition-transform duration-200 hover:-translate-y-0.5 hover:shadow-clay-lg active:scale-[0.99]"
      style={{
        animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both`,
        transitionTimingFunction: 'var(--ease-emil)',
      }}
    >
      {body}
      {/* Revealed on hover only. A permanent "Open →" on sixteen tiles is sixteen
          pieces of the same instruction competing with the labels. */}
      <span className="mt-auto flex items-center gap-1 text-sm font-semibold text-brand-700 opacity-0 transition group-hover:opacity-100">
        Open <ArrowRight size={15} />
      </span>
    </Link>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto max-w-5xl px-6 py-10">{children}</main>
}
