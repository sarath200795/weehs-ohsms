import Link from 'next/link'
import {
  DELIVERY_MODE_LABELS,
  isClassroom,
  type DeliveryMode,
  type TrainingCourse,
} from '@weehs/domain'
import { AlertTriangle, ArrowLeft, BookOpen, Inbox, Plus, SquarePen } from 'lucide-react'
import { getPrincipal } from '@/server/session'
import { listCourses } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Course catalogue · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The course catalogue.
//
// ── Why there is no lifecycle grouping any more ──────────────────────────────
//
// A course is LIVE the moment it is saved. The previous version of this page grouped
// courses into draft / active / retired columns from the schema's workflow — but no
// write path ever advanced a course out of 'draft', so every course sat in the first
// column and the other two were permanently empty. The reference has no course status
// at all, and removing it removes the bug with it. Deleting a course is a soft delete;
// the certifications issued under it keep their history.
//
// ── Why the validity period is the most prominent figure ─────────────────────
//
// It is the definition of compliance. Every certificate issued from a course takes its
// expiry from this number, so a course with 0 issues certificates that never lapse and
// one with 12 issues certificates that lapse annually — the same catalogue entry, two
// entirely different compliance regimes. Reading it off this page is how somebody
// notices that the confined-space course was set up as non-expiring by mistake.
//
// ── Why delivery mode is on the card ─────────────────────────────────────────
//
// It decides what else the course can have. Only a classroom course can be scheduled
// as a sitting or requested by a learner; a module course is self-paced and always
// open. Somebody wondering why their course does not appear on the Sessions page is
// looking for this line.
// ─────────────────────────────────────────────────────────────────────────────

export default async function CoursesPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty title="Not signed in" body="Sign in to see the course catalogue." />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let courses: readonly TrainingCourse[] = []
  let canAuthor = false
  let loadError: string | null = null

  try {
    const catalogue = await listCourses(principal)
    courses = catalogue.courses
    canAuthor = catalogue.canAuthor
  } catch (error) {
    loadError =
      error instanceof Error ? error.message : 'The catalogue could not be loaded just now.'
  }

  return (
    <Shell action={canAuthor ? <AddButton /> : null}>
      {loadError && (
        <div
          role="alert"
          className="clay-inset mb-6 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={16}
            strokeWidth={2}
            aria-hidden
            className="mt-px shrink-0"
            style={{ color: 'var(--color-severity-critical)' }}
          />
          <div>{loadError}</div>
        </div>
      )}

      {!loadError && courses.length === 0 && (
        <Empty
          title="No courses yet"
          body="Define the catalogue — Fire Safety, First Aid, Work at Height — then log trainings against it."
        />
      )}

      {courses.length > 0 && (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {courses.map((course) => (
            <li key={course.id}>
              <CourseCard course={course} canAuthor={canAuthor} />
            </li>
          ))}
        </ul>
      )}
    </Shell>
  )
}

function CourseCard({
  course,
  canAuthor,
}: {
  readonly course: TrainingCourse
  readonly canAuthor: boolean
}) {
  const mode = (course.deliveryMode ?? 'module') as DeliveryMode
  const materials = course.content?.length ?? 0

  return (
    <div className="card flex h-full flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink-900">{course.name}</p>
          <p className="mt-0.5 text-xs text-ink-500">{course.category}</p>
        </div>
        {course.mandatory && (
          <span
            className="chip shrink-0 whitespace-nowrap"
            style={{
              color: 'var(--color-severity-critical)',
              background: 'color-mix(in srgb, var(--color-severity-critical) 14%, transparent)',
            }}
          >
            Mandatory
          </span>
        )}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">Validity</dt>
          {/* 0 months means the certification never expires — the reference's
              meaning, replicated. Spelled out in words here rather than shown as a
              bare "0", which reads as an error. */}
          <dd className="mt-0.5 text-ink-800">
            {course.validityMonths > 0 ? `${course.validityMonths} months` : 'Never expires'}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">Delivery</dt>
          <dd className="mt-0.5 text-ink-800">{DELIVERY_MODE_LABELS[mode]}</dd>
        </div>
      </dl>

      {course.description && (
        <p className="mt-3 line-clamp-2 text-sm text-ink-600">{course.description}</p>
      )}

      <p className="mt-3 text-xs text-ink-500">
        {materials} learning {materials === 1 ? 'material' : 'materials'}
        {isClassroom(course) && ' · can be scheduled as a sitting'}
      </p>

      {canAuthor && (
        <div className="mt-auto pt-4">
          <Link
            href={`/training/courses/${encodeURIComponent(course.id)}/edit`}
            className="btn-ghost text-sm"
          >
            <SquarePen size={15} strokeWidth={2} aria-hidden />
            Edit
          </Link>
        </div>
      )}
    </div>
  )
}

function AddButton() {
  return (
    <Link href="/training/courses/new" className="btn-primary text-sm">
      <Plus size={16} strokeWidth={2.25} aria-hidden />
      Add a course
    </Link>
  )
}

function Shell({
  children,
  action,
}: {
  readonly children: React.ReactNode
  readonly action?: React.ReactNode
}) {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8">
      <Link
        href="/training"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} aria-hidden />
        Training
      </Link>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-ink-900">
            <BookOpen size={20} strokeWidth={1.75} className="text-ink-500" aria-hidden />
            Course catalogue
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-600">
            The trainings and certifications this organization runs, with the validity period each
            one issues its certificates under.
          </p>
        </div>
        {action}
      </div>

      <div className="mt-6">{children}</div>
    </main>
  )
}

function Empty({ title, body }: { readonly title: string; readonly body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
        <Inbox size={20} strokeWidth={1.75} aria-hidden />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}
