import Link from 'next/link'
import {
  canCreateTrainingSession,
  trainingTarget,
  withCatalogueOptions,
  type ModuleSchema,
  type Site,
  type TrainingCourse,
} from '@weehs/domain'
import { ArrowLeft, CalendarPlus } from 'lucide-react'
import { TrainingSessionForm } from '@/components/training-session-form'
import { getPrincipal } from '@/server/session'
import { classroomCourseOptions, listCourses, sessionSchema, trainingSites } from '@/server/training'
import { createSessionAction } from '../../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Record a session · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Record one delivery of one course.
//
// ── Why the course picker is built by upgrading the schema, not by hand ──────
//
// `withCatalogueOptions` turns the shipped free-text `courseId` field into a
// `select` over the live catalogue for the duration of this request, so the dropdown
// and its "must be one of these" validation both come from the schema engine and both
// come from the same list. A picker written in this page would be a second list of
// course codes, and the two would disagree the first time somebody retired a course.
//
// It is applied HERE rather than inside `sessionSchema`, because the same server
// function is used by the action that validates the submission, and the action reads
// values by field key — it does not need the options, and giving them to it would mean
// the catalogue is read twice per save.
//
// When the catalogue is empty the field stays text on purpose. An org on day one can
// still record the session it ran this morning; the form says what that costs, which
// is that no certificate issued from it will get an expiry date until the course
// exists.
//
// ── Why the site list is the CREATE list and not the readable one ────────────
//
// A safety officer can commonly read training across a region and write it at one
// site. Offering the readable list would present sites whose save `createSession`
// refuses, and the refusal would arrive after the form was filled in.
// ─────────────────────────────────────────────────────────────────────────────

export default async function NewSessionPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let schema: ModuleSchema | null = null
  let sites: readonly Site[] = []
  let courses: readonly TrainingCourse[] = []
  let loadError: string | null = null

  try {
    const [rawSchema, readable, catalogue] = await Promise.all([
      sessionSchema(principal),
      trainingSites(principal),
      listCourses(principal),
    ])
    schema = rawSchema
    sites = readable
    courses = catalogue.courses
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load the session form'
  }

  if (loadError !== null || schema === null) {
    return <Denied>{loadError ?? 'Could not load the session form.'}</Denied>
  }

  const writable = sites.filter((site) =>
    canCreateTrainingSession(principal, trainingTarget(site)),
  )

  if (writable.length === 0) {
    return (
      <Denied>
        You can read training at{' '}
        {sites.length === 0 ? 'no site' : sites.length === 1 ? 'one site' : `${sites.length} sites`},
        but you cannot record a session at any of them. Recording one needs{' '}
        <span className="font-mono">create:training</span> at the site it was held — ask an
        administrator for a role there.
      </Denied>
    )
  }

  const catalogue = classroomCourseOptions(courses)

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/training/sessions"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Training sessions
        </Link>
      </nav>

      <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <CalendarPlus size={20} strokeWidth={1.75} />
        </span>
        Record a session
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        A session is one delivery of one course, at one site, on one date. It carries the trainer,
        the venue and the duration — the evidence an auditor asks for behind a certificate. Who
        attended is not entered here: attendance is one certification record per person, each with
        that person&rsquo;s own outcome and expiry, added on the certification records page once the
        session exists.
      </p>

      <TrainingSessionForm
        action={createSessionAction}
        // Options attached to the schema the form validates against, so the client and
        // the server are working from one list of course codes rather than two.
        schema={withCatalogueOptions(schema, { courseId: catalogue })}
        siteOptions={writable.map((site) => ({
          value: site.siteId,
          label: `${site.code} — ${site.name}`,
        }))}
        mode="create"
        catalogueEmpty={catalogue.length === 0}
      />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/training/sessions"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Training sessions
        </Link>
      </nav>
      <div className="clay-inset p-8 text-center">
        <p className="mx-auto max-w-md text-sm text-ink-700">{children}</p>
      </div>
    </main>
  )
}
