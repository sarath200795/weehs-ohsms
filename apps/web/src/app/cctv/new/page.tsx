import Link from 'next/link'
import { ArrowLeft, Cctv } from 'lucide-react'
import { CameraForm } from '@/components/cctv-form'
import { getPrincipal } from '@/server/session'
import { cctvSites, getCctvSchema } from '@/server/cctv'
import { canCreateCamera } from '@weehs/domain'
import { createCameraAction } from '../actions'

export const dynamic = 'force-dynamic'

export default async function NewCameraPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const [sites, schema] = await Promise.all([cctvSites(principal), getCctvSchema(principal)])

  // Only sites the caller may actually WRITE at. Offering a site whose submission
  // would be refused is worse than not offering it: the form gets filled in, sent,
  // and rejected for a reason that was knowable before it was started. This is
  // presentation only — createCamera still decides.
  const writable = sites.filter((site) =>
    canCreateCamera(principal, {
      siteId: site.siteId,
      region: site.region,
      entity: site.entity,
    }),
  )

  if (writable.length === 0) {
    return (
      <Denied>
        Your roles do not allow adding cameras anywhere. Site Admins may add cameras at their own
        site; Employees have read-only access to the register.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <Cctv size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Add a camera</h1>
          <p className="mt-1 text-sm text-ink-600">
            The name is the camera’s permanent identity and cannot be changed afterwards. Two
            fields do more work than they look: <strong>Location</strong> is what a footage request
            is matched against — optional, but a camera without it will not be found when somebody
            needs what it saw — and <strong>Records to DVR</strong> is how a whole rack going down
            is reported as one fault instead of forty.
          </p>
        </div>
      </header>

      <CameraForm
        action={createCameraAction}
        schema={schema}
        mode="create"
        siteOptions={writable.map((site) => ({
          value: site.siteId,
          label: `${site.code} — ${site.name}`,
        }))}
      />
    </main>
  )
}

function BackLink() {
  return (
    <nav className="mb-6 text-sm">
      <Link
        href="/cctv"
        className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} aria-hidden />
        CCTV Management
      </Link>
    </nav>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <Cctv size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
