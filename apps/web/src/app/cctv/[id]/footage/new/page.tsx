import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Video } from 'lucide-react'
import { FootageRequestForm } from '@/components/cctv-footage-request-form'
import { getPrincipal } from '@/server/session'
import {
  CameraNotFound,
  cctvSites,
  getCamera,
  getFootageRequestSchema,
  todayAtSite,
} from '@/server/cctv'
import {
  FOOTAGE_WINDOW_MAX_DAYS,
  addDays,
  canRequestFootage,
  cameraTarget,
  type Camera,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// Raise a footage request against one camera.
//
// ── Why the camera comes from the route ──────────────────────────────────────
//
// The camera is fixed by the URL and is not a form field. A picker over every
// camera in the estate is not something the schema engine can render — its
// select options are static — and a free-text camera name is how a request ends up
// pointing at a camera that does not exist. It also matches how these arise:
// somebody already knows which camera looks at the place.
//
// A request covering several cameras is several requests. That is not a workaround
// either: each camera has its own retention window and each release is its own
// disclosure, so folding them into one record would mean one approval covering
// footage that expires on four different days.
// ─────────────────────────────────────────────────────────────────────────────

export default async function NewFootageRequestPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const name = decodeURIComponent(id)

  const principal = await getPrincipal()
  if (!principal) return <Denied cameraName={name}>Not signed in.</Denied>

  let camera: Camera
  try {
    camera = await getCamera(principal, name)
  } catch (error) {
    if (error instanceof CameraNotFound) notFound()
    throw error
  }

  if (!canRequestFootage(principal, cameraTarget(camera))) {
    return (
      <Denied cameraName={camera.name}>
        Your roles do not allow raising a footage request here. An Employee can see the register but
        not request a release — a request carries a justification somebody has to stand behind.
      </Denied>
    )
  }

  const [schema, sites] = await Promise.all([
    getFootageRequestSchema(principal),
    cctvSites(principal),
  ])

  const site = sites.find((s) => s.siteId === camera.siteId)
  const today = site ? todayAtSite(site) : new Date().toISOString().slice(0, 10)

  // The oldest day still recorded. Stated on the form rather than discovered by
  // being rejected: the requester is the only person who can narrow the window, and
  // they can only do that if they know where the edge is.
  const earliestAvailable = addDays(today, -camera.retentionDays)

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink cameraName={camera.name} />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <Video size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Request footage</h1>
          <p className="mt-1 text-sm text-ink-600">
            From <span className="font-mono">{camera.name}</span>
            {camera.location ? (
              <>
                , which covers <strong>{camera.location}</strong>
              </>
            ) : (
              ''
            )}
            . Your reason and the recipient are encrypted in
            this browser before they are sent — the server never sees either. A single request
            covers at most {FOOTAGE_WINDOW_MAX_DAYS} days, because a disclosure has to be
            proportionate to the reason for it.
          </p>
        </div>
      </header>

      <FootageRequestForm
        schema={schema}
        cameraName={camera.name}
        today={today}
        retentionDays={camera.retentionDays}
        earliestAvailable={earliestAvailable}
      />
    </main>
  )
}

function BackLink({ cameraName }: { readonly cameraName: string }) {
  return (
    <nav className="mb-6 text-sm">
      <Link
        href={`/cctv/${encodeURIComponent(cameraName)}/edit`}
        className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} aria-hidden />
        {cameraName}
      </Link>
    </nav>
  )
}

function Denied({
  cameraName,
  children,
}: {
  readonly cameraName: string
  readonly children: React.ReactNode
}) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink cameraName={cameraName} />
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <Video size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
