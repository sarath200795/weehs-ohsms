import Link from 'next/link'
import { DEFAULT_SCOPE_VOCABULARY } from '@weehs/domain'
import { SiteForm } from '@/components/site-form'
import { getPrincipal } from '@/server/session'
import { placementOptions } from '@/server/scope'
import { createSiteAction } from '../actions'
import { ArrowLeft, MapPin } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function NewSitePage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const { regions, entities, canRelocate } = placementOptions(principal)

  // Nothing to offer means no create authority anywhere. Say so before rendering a
  // form whose every submission would be refused.
  if (regions.length === 0 || entities.length === 0) {
    return (
      <Denied>
        Your roles do not allow creating sites. Creating a site is limited to Admins and to Region
        or Entity Admins within their own scope.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackNav />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <MapPin size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">New site</h1>
          <p className="mt-1 text-sm text-ink-600">
            A site’s region and entity decide who can see its records, so they cannot be changed
            afterwards without an Admin.
          </p>
        </div>
      </header>

      <SiteForm
        action={createSiteAction}
        vocabulary={DEFAULT_SCOPE_VOCABULARY}
        allowedRegions={regions}
        allowedEntities={entities}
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
