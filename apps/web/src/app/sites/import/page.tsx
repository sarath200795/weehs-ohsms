import Link from 'next/link'
import { SiteImport } from '@/components/site-import'
import { getPrincipal } from '@/server/session'
import { placementOptions } from '@/server/scope'
import { ArrowLeft, Info, Upload } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function ImportSitesPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return <Denied>Not signed in.</Denied>
  }

  const { regions } = placementOptions(principal)
  if (regions.length === 0) {
    return (
      <Denied>
        Your roles do not allow creating sites, so there is nothing to import into. Importing is
        limited to Admins and to Region or Entity Admins within their own scope.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <BackNav />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <Upload size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Import sites</h1>
          <p className="mt-1 text-sm text-ink-600">
            Upload a CSV to check it. Every row is validated and you will see exactly what would be
            written before anything is — including the reason for each row that cannot be.
          </p>
        </div>
      </header>

      {regions.length > 0 && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-ink-600">
          <Info size={13} strokeWidth={2} className="mt-0.5 shrink-0" />
          <span>
            Rows outside your scope will be refused at write time. You can import into:{' '}
            {regions.join(', ')}.
          </span>
        </p>
      )}

      <SiteImport />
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
    <main className="mx-auto max-w-3xl px-6 py-10">
      <BackNav />
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-800">{children}</p>
      </div>
    </main>
  )
}
