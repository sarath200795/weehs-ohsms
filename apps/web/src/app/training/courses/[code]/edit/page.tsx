import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  canUpdateTrainingCourse,
  courseTerms,
  type ModuleSchema,
  type TrainingCourse,
} from '@weehs/domain'
import { AlertTriangle, ArrowLeft, BookMarked } from 'lucide-react'
import { TrainingCourseForm } from '@/components/training-course-form'
import { getPrincipal } from '@/server/session'
import { TrainingNotFound, courseSchema, getCourse } from '@/server/training'
import { updateCourseAction } from '../../../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Edit course · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Edit one catalogue entry.
//
// ── Why the current terms are stated above the form ──────────────────────────
//
// The validity period is the most consequential field in this module and the one
// people guess wrong about: lengthening it does NOT bring lapsed certificates back,
// and shortening it does not retire valid ones. Records snapshot the terms they were
// issued under. Printing what the entry currently issues, before the inputs, is what
// lets somebody see they are about to change a rule rather than fix a record — and
// the save banner says the same thing again afterwards.
//
// ── Why the code is not editable and is not hidden either ────────────────────
//
// The code IS the document id, so changing it would orphan every certification that
// resolves its title through it. `updateCourse` drops a submitted code for that
// reason. It stays visible in the heading because it is how anyone identifies the
// entry they are editing.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EditCoursePage({
  params,
}: {
  params: Promise<{ code: string }>
}) {
  const { code: rawCode } = await params
  const code = decodeURIComponent(rawCode)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  // Checked before the read, unlike the document module: the catalogue is readable by
  // anyone holding view:training anywhere, so reaching this URL without edit authority
  // is an ordinary thing for a Site Admin to do and deserves the paragraph rather than
  // a form that would be refused on submit.
  if (!canUpdateTrainingCourse(principal)) {
    return (
      <Denied>
        The course catalogue is authored organization-wide, so changing it is an Admin&rsquo;s
        decision. A course&rsquo;s validity period defines compliance at every site at once —
        lengthening it turns lapsed certificates into valid ones everywhere — which is why it is
        not a per-site call. You can still record sessions and certifications against this course.
      </Denied>
    )
  }

  let course: TrainingCourse
  try {
    course = await getCourse(principal, code)
  } catch (error) {
    if (error instanceof TrainingNotFound) notFound()
    throw error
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

  // Read through the domain's own normaliser rather than off the document, so the
  // figures quoted here are the ones `expiryFrom` will actually use.
  const terms = courseTerms(course)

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
          <BookMarked size={20} strokeWidth={1.75} />
        </span>
        Edit {course.title || course.code}
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        <span className="font-mono">{course.code}</span> · {course.status.replace(/_/g, ' ')}
        {course.mandatory ? ' · mandatory' : ''}
      </p>

      <p
        className="clay-inset mt-4 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
        style={{ borderLeftColor: 'var(--color-severity-medium)' }}
      >
        <AlertTriangle
          size={16}
          strokeWidth={2}
          aria-hidden
          className="mt-px shrink-0"
          style={{ color: 'var(--color-severity-medium)' }}
        />
        <span>
          As it stands, a certificate issued from this course{' '}
          {terms.validityMonths === null ? (
            <strong>never expires</strong>
          ) : (
            <>
              is valid for{' '}
              <strong>
                {terms.validityMonths} {terms.validityMonths === 1 ? 'month' : 'months'}
              </strong>
            </>
          )}
          . Changing that changes what is issued from now on. Certifications already recorded keep
          the expiry date they were issued with, so this cannot repair — or break — a record that
          already exists.
        </span>
      </p>

      <TrainingCourseForm
        action={updateCourseAction.bind(null, code)}
        schema={schema}
        initialValues={initialValuesFor(course, schema)}
        mode="edit"
      />

      <p className="mt-6 text-xs text-ink-500">
        The course code is the catalogue&rsquo;s permanent key — every certification resolves its
        title through it — so a submitted change to it is ignored rather than applied. Retiring a
        course, which leaves its certifications intact but stops it being required of anybody, is
        done by moving it to the retired stage.
      </p>
    </main>
  )
}

/**
 * Stored values, keyed the way SchemaForm expects.
 *
 * Only keys the schema still defines, so a field the org has since removed does not
 * come back as an unknown key on the next save. Nulls and blanks are dropped —
 * SchemaForm reads a missing value as "not answered", where a null renders as the
 * literal string "null" in a text input.
 *
 * An empty ARRAY survives on purpose: `requiredForJobs: []` on a course required of
 * nobody is an answer, and dropping it would leave the multiselect unable to tell it
 * from a course nobody has scoped yet.
 */
function initialValuesFor(course: TrainingCourse, schema: ModuleSchema): Record<string, unknown> {
  const stored = course as unknown as Record<string, unknown>
  const values: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = stored[field.key]
    if (value === null || value === undefined || value === '') continue
    values[field.key] = value
  }
  return values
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
