import Link from 'next/link'
import { canUpdateSite, type Principal, type Site } from '@weehs/domain'
import { SiteMap } from '@/components/site-map'
import { getPrincipal } from '@/server/session'
import { placementOptions } from '@/server/scope'
import { listAccessibleSites, summarise } from '@/server/sites'
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Globe,
  MapPin,
  Pencil,
  Plus,
  Table2,
  Upload,
} from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function SitesPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the sites your roles give you access to."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="btn-primary px-4 py-2 text-sm">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let sites: Site[] = []
  let loadError: string | null = null
  try {
    sites = await listAccessibleSites(principal)
  } catch (error) {
    // A failed read is reported, not thrown into a blank error page: the operator
    // needs to know whether the register is empty or unreachable, because those
    // call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load sites'
  }

  const stats = summarise(sites)
  const apiKey = process.env['NEXT_PUBLIC_GOOGLE_MAPS_API_KEY']

  // Whether to offer the create/import actions at all. Hiding a control the caller
  // cannot use is kinder than letting them fill in a form that will be refused —
  // and it is presentation only: createSite still decides.
  const { regions } = placementOptions(principal)
  const canCreate = regions.length > 0

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <MapPin size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Site Repository</h1>
            <p className="mt-1 text-sm text-ink-600">
              {stats.total} {stats.total === 1 ? 'site' : 'sites'} you can reach
              {stats.total > 0 && ` · ${stats.located} mapped`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {canCreate && (
            <>
              <Link href="/sites/import" className="btn-ghost px-3.5 py-2 text-sm">
                <Upload size={15} strokeWidth={2} />
                Import CSV
              </Link>
              <Link href="/sites/new" className="btn-primary px-3.5 py-2 text-sm">
                <Plus size={15} strokeWidth={2.25} />
                New site
              </Link>
            </>
          )}
        </div>
      </header>

      <p className="mt-3 text-xs text-ink-600">
        Signed in as <span className="font-mono">{principal.uid}</span> ·{' '}
        {principal.assignments.map((a) => `${a.role}${a.scopeId ? `:${a.scopeId}` : ''}`).join(', ')}
      </p>

      {loadError && (
        <div
          role="alert"
          className="clay-inset mt-6 flex items-start gap-2.5 bg-red-50 p-4 text-red-800"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold">Could not load the site register</p>
            <p className="mt-1 text-sm">{loadError}</p>
            <p className="mt-1 text-xs">
              If the Firestore emulator is not running, start it with{' '}
              <code>npm run emulators</code>, then seed with <code>npm run seed</code>.
            </p>
          </div>
        </div>
      )}

      {!loadError && stats.total === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites yet"
            body="Seed the demo estate with `npm run seed`, or import a site list once the import screen lands."
          />
        </div>
      )}

      {stats.total > 0 && (
        <>
          <div className="mt-6">
            <SiteMap sites={sites} apiKey={apiKey} />
          </div>

          <section className="mt-8 grid gap-4 sm:grid-cols-2">
            <Breakdown
              icon={Globe}
              tone="bg-sky-50 text-sky-600"
              label="By region"
              rows={stats.byRegion.map((r) => [r.region, r.count])}
              index={0}
            />
            <Breakdown
              icon={Building2}
              tone="bg-violet-50 text-violet-600"
              label="By entity"
              rows={stats.byEntity.map((e) => [e.entity, e.count])}
              index={1}
            />
          </section>

          <section className="mt-8">
            <h2 className="flex items-center gap-2">
              <span
                className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-clay-100 text-ink-500"
                aria-hidden
              >
                <Table2 size={15} strokeWidth={2} />
              </span>
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
                Register
              </span>
            </h2>
            {/* Wide tables scroll inside their own container so the page body never
                scrolls horizontally on a phone. */}
            <div className="card mt-3 overflow-x-auto">
              <table className="w-full min-w-[46rem] text-sm">
                <thead className="text-left">
                  <tr className="border-b border-clay-200">
                    <Th>Code</Th>
                    <Th>Name</Th>
                    <Th>Region</Th>
                    <Th>Entity</Th>
                    <Th>Address</Th>
                    <Th>Located</Th>
                    <Th>Status</Th>
                    <Th>
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {sites.map((site, index) => (
                    <tr
                      key={site.id}
                      className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                      style={{
                        animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both`,
                      }}
                    >
                      <Td>
                        <span className="font-mono text-xs text-ink-900">{site.code}</span>
                      </Td>
                      <Td>
                        <span className="font-medium text-ink-900">{site.name}</span>
                      </Td>
                      <Td>{site.region}</Td>
                      <Td>{site.entity}</Td>
                      <Td>
                        <span className="text-ink-600">{site.address}</span>
                      </Td>
                      <Td>
                        {site.location ? (
                          <span className="font-mono text-xs text-ink-700">
                            {site.location.lat.toFixed(4)}, {site.location.lng.toFixed(4)}
                          </span>
                        ) : (
                          <span className="text-ink-500">—</span>
                        )}
                      </Td>
                      <Td>
                        <StatusPill status={site.status} />
                      </Td>
                      <Td>
                        {/* Per-row, because a Region Admin sees sites they can edit
                            beside ones they cannot — an entity grant crossing into
                            another region, for instance. One blanket check would be
                            wrong for exactly the users the scope model exists for. */}
                        {editableBy(principal, site) ? (
                          <Link
                            href={`/sites/${site.id}/edit`}
                            className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 transition-colors hover:text-brand-800"
                          >
                            <Pencil size={13} strokeWidth={2} />
                            Edit
                          </Link>
                        ) : (
                          <span className="text-sm text-ink-500">View only</span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </Shell>
  )
}

/**
 * May this caller edit this site?
 *
 * Same placement for both arguments: this asks about editing in place, not
 * relocating. Relocation authority is a separate question the form asks.
 */
function editableBy(principal: Principal, site: Site): boolean {
  const target = { siteId: site.siteId, region: site.region, entity: site.entity }
  return canUpdateSite(principal, target, target)
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} strokeWidth={2} />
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
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
        <MapPin size={22} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Breakdown({
  icon: Icon,
  tone,
  label,
  rows,
  index,
}: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>
  tone: string
  label: string
  rows: ReadonlyArray<[string, number]>
  index: number
}) {
  return (
    <div
      className="card p-5"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
    >
      <h3 className="flex items-center gap-2">
        <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-xl ${tone}`} aria-hidden>
          <Icon size={15} strokeWidth={2} />
        </span>
        <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">{label}</span>
      </h3>
      <ul className="mt-3 space-y-1.5">
        {rows.map(([name, count]) => (
          <li key={name} className="flex items-center justify-between text-sm">
            <span className="text-ink-800">{name}</span>
            <span className="font-mono text-xs text-ink-500">{count}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function StatusPill({ status }: { status: string }) {
  const active = status === 'active'
  return (
    <span className={`chip ${active ? 'bg-emerald-50 text-emerald-700' : 'bg-clay-100 text-ink-600'}`}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {/* The dot is decorative; the word carries the meaning, so the state is not
          conveyed by colour alone. */}
      {active ? 'Active' : 'Inactive'}
    </span>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-ink-600">
      {children}
    </th>
  )
}
function Td({ children }: { children: React.ReactNode }) {
  return <td className="px-4 py-2.5 align-top text-ink-800">{children}</td>
}
