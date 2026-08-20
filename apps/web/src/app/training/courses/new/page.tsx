import Link from 'next/link'
import { canCreateTrainingCourse, type ModuleSchema } from '@weehs/domain'
import { ArrowLeft, BookPlus } from 'lucide-react'
import { TrainingCourseForm } from '@/components/training-course-form'
import { getPrincipal } from '@/server/session'
import { courseSchema } from '@/server/training'
import { createCourseAction } from '../../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Add a course · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Add a course to the catalogue.
//
// The authority check here is presentation only — `createCourse` decides, and it
// refuses with the paragraph that explains the boundary. Checking it up front means a
// Region or Site Admin gets that explanation instead of a form they can fill in and
// then have rejected.
// ─────────────────────────────────────────────────────────────────────────────

export default async function NewCoursePage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  if (!canCreateTrainingCourse(principal)) {
    return (
      <Denied>
        The course catalogue is authored organization-wide, so adding to it is an Admin&rsquo;s
        decision. A course&rsquo;s validity period defines compliance at every site at once —
        lengthening it turns lapsed certificates into valid ones everywhere. You can still record
        sessions and certifications against every course already in the catalogue.
      </Denied>
    )
  }

  let schema: ModuleSchema | null = null
  let loadError: string | null = null
  try {
    schema = await courseSchema(principal)
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load the course form'
  }

  if (loadError !== null || schema === null) {
    return <Denied>{loadError ?? 'Could not load the course form.'}</Denied>
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/training/courses"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Course catalogue
        </Link>
      </nav>
      <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <BookPlus size={20} strokeWidth={1.75} />
        </span>
        Add a course
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        The course code becomes the catalogue entry&rsquo;s permanent id and cannot be changed
        afterwards, so pick one somebody will still recognise in five years. The validity period is
        the field that matters most: every certificate issued from this course takes its expiry from
        it, and leaving it blank means the certification never lapses.
      </p>

      <TrainingCourseForm action={createCourseAction} schema={schema} mode="create" />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/training/courses"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Course catalogue
        </Link>
      </nav>
      <div className="clay-inset p-8 text-center">
        <p className="mx-auto max-w-md text-sm text-ink-700">{children}</p>
      </div>
    </main>
  )
}
