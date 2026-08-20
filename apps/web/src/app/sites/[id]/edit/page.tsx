import Link from 'next/link'
import { notFound } from 'next/navigation'
import { DEFAULT_SCOPE_VOCABULARY, canUpdateSite, type Site } from '@weehs/domain'
import { SiteForm } from '@/components/site-form'
import { getPrincipal } from '@/server/session'
import { placementOptions } from '@/server/scope'
import { listAccessibleSites } from '@/server/sites'
import { updateSiteAction } from '../../actions'
import { ArrowLeft, MapPin } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function EditSitePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  // Read through the scoped list rather than fetching by id directly: a site the
  // caller cannot see must 404, not 403. Confirming existence to someone with no
  // access to it leaks the shape of the estate.
  const sites = await listAccessibleSites(principal)
  const site = sites.find((s) => s.id === id || s.code === id)
  if (!site) notFound()

  const target = { siteId: site.siteId, region: site.region, entity: site.entity }
  if (!canUpdateSite(principal, target, target)) {
    return (
      <Denied>
        You can view <strong>{site.code}</strong> but not edit it. Editing the site register is
        limited to Admins and to the Region or Entity Admin whose scope contains this site.
      </Denied>
    )
  }

  const { regions, entities, canRelocate } = placementOptions(principal)

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackNav />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <MapPin size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">
            {site.code} — {site.name}
          </h1>
          <p className="mt-1 text-sm text-ink-600">
            {site.region} · {site.entity}
          </p>
        </div>
      </header>

      <SiteForm
        action={updateSiteAction.bind(null, site.id)}
        vocabulary={DEFAULT_SCOPE_VOCABULARY}
        existing={site as Site}
        /* A scoped admin cannot relocate, so the only placement they may keep is
           the one the site already has. Offering the full list would invite a
           submission that is refused. */
        allowedRegions={canRelocate ? regions : [site.region]}
        allowedEntities={canRelocate ? entities : [site.entity]}
        canRelocate={canRelocate}
      />
    </main>
  )
}

function BackNav() {
  return (
    <nav className="mb-6">
      <Link
        href="/sites"
        className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} />
        Site Repository
      </Link>
    </nav>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackNav />
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-800">{children}</p>
      </div>
    </main>
  )
}
