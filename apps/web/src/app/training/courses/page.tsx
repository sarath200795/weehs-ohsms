import Link from 'next/link'
import {
  courseTerms,
  type ModuleSchema,
  type TrainingCourse,
} from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  BookMarked,
  Inbox,
  Info,
  Layers,
  Plus,
  SquarePen,
} from 'lucide-react'
import { getPrincipal } from '@/server/session'
import { listCourses } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Course catalogue · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The course catalogue.
//
// ── Why the validity period is the most prominent column ─────────────────────
//
// It is the definition of compliance. Every certificate issued from a course takes its
// expiry from this number, so a course with a blank validity issues certificates that
// never lapse and a course with 12 months issues certificates that lapse annually —
// the same catalogue entry, two entirely different compliance regimes. Reading it off
// this table is how somebody notices that the confined-space course was set up as
// non-expiring by mistake.
//
// ── Why it is grouped by lifecycle stage ─────────────────────────────────────
//
// Retired courses have to stay visible: the certifications issued under them are still
// valid and still resolve their title from here. But they require nothing of anybody —
// `isRequiredFor` treats a retired course as required of nobody — so mixing them into
// the active list would overstate what the organization has to train for. Stages come
// from the SCHEMA's workflow rather than the constant, so an org that renamed one sees
// its own, and `Unrecognised` catches any entry whose stage the workflow no longer
// contains, because a course that appears nowhere is worse than one that appears
// awkwardly.
// ─────────────────────────────────────────────────────────────────────────────

export default async function CoursesPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the course catalogue."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let courses: readonly TrainingCourse[] = []
  let schema: ModuleSchema | null = null
  let canAuthor = false
  let loadError: string | null = null

  try {
    const catalogue = await listCourses(principal)
    courses = catalogue.courses
    schema = catalogue.schema
    canAuthor = catalogue.canAuthor
  } catch (error) {
    // `listCourses` refuses outright rather than returning an empty catalogue, so this
    // covers both "unreachable" and "you may not see it" — and the message it throws
    // says which.
    loadError = error instanceof Error ? error.message : 'Could not load the course catalogue'
  }

  const workflow = schema?.granularity.workflow ?? ['draft', 'active', 'retired']
  const known = new Set(workflow)
  const strays = courses.filter((course) => !known.has(course.status))
  const mandatory = courses.filter((course) => course.mandatory && course.status !== 'retired')

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <BookOpen size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-900">Course catalogue</h1>
            <p className="mt-1 text-sm text-ink-600">
              {courses.length} {courses.length === 1 ? 'course' : 'courses'} · {mandatory.length}{' '}
              mandatory
            </p>
          </div>
        </div>
        {canAuthor && (
          <Link href="/training/courses/new" className="btn-primary">
            <Plus size={16} strokeWidth={2.25} />
            Add a course
          </Link>
        )}
      </header>

      {loadError && (
        <div
          role="alert"
          className="card mt-6 border-l-4 p-4"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <p className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <AlertTriangle
              size={16}
              strokeWidth={2}
              style={{ color: 'var(--color-severity-critical)' }}
            />
            Could not load the course catalogue
          </p>
          <p className="mt-1 text-sm text-ink-600">{loadError}</p>
        </div>
      )}

      {!loadError && courses.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No courses defined"
            body="The catalogue is what gives a certificate its expiry date, so nothing can be certified until there is at least one course in it. Start with the mandatory ones — induction, fire safety, first aid."
          />
        </div>
      )}

      {!loadError && !canAuthor && courses.length > 0 && (
        <p className="clay-inset mt-6 flex gap-2.5 p-4 text-sm text-ink-600">
          <Info size={16} strokeWidth={1.75} aria-hidden className="mt-px shrink-0" />
          <span>
            The catalogue is authored organization-wide, so it is read-only for you. A
            course&rsquo;s validity period is the definition of compliance at every site at once —
            lengthening it turns lapsed certificates into valid ones everywhere — so it is set by
            an Admin. You can still record sessions and certifications against every course listed
            here.
          </span>
        </p>
      )}

      {courses.length > 0 &&
        workflow.map((stage) => (
          <StageTable
            key={stage}
            stage={stage}
            courses={courses.filter((course) => course.status === stage)}
            canAuthor={canAuthor}
          />
        ))}

      {strays.length > 0 && (
        <section
          className="card mt-8 border-l-4 p-4"
          style={{ borderLeftColor: 'var(--color-severity-high)' }}
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <AlertTriangle
              size={16}
              strokeWidth={2}
              style={{ color: 'var(--color-severity-high)' }}
            />
            Stage not in the workflow
          </h2>
          <p className="mt-1 text-sm text-ink-600">
            These courses sit in a stage this organization&rsquo;s workflow no longer contains, so
            they cannot be moved on. An Admin needs to restore the stage in Organization Settings.
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {strays.map((course) => (
              <li key={course.id} className="font-mono text-xs text-ink-700">
                {course.code} — {course.status}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Shell>
  )
}

function StageTable({
  stage,
  courses,
  canAuthor,
}: {
  readonly stage: string
  readonly courses: readonly TrainingCourse[]
  readonly canAuthor: boolean
}) {
  if (courses.length === 0) return null

  return (
    <section className="mt-8">
      <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-900">
        <Layers size={15} strokeWidth={2} className="text-ink-500" />
        {stage.replace(/_/g, ' ')}{' '}
        <span className="font-mono normal-case text-ink-500">({courses.length})</span>
      </h2>
      {stage === 'retired' && (
        <p className="mt-1 max-w-2xl text-xs text-ink-500">
          Retired courses require nothing of anybody, but the certifications issued under them keep
          their history and still take their title from here.
        </p>
      )}
      {/* Wide tables scroll inside their own container so the page body never
          scrolls horizontally on a phone. */}
      <div className="card mt-3 overflow-x-auto p-0">
        <table className="w-full min-w-[56rem] text-sm">
          <caption className="sr-only">
            Courses at the {stage} stage, with the validity period each one issues certificates
            under.
          </caption>
          <thead className="bg-clay-100 text-left text-xs text-ink-600">
            <tr>
              <Th>Code</Th>
              <Th>Title</Th>
              <Th>Type</Th>
              <Th>Certificate valid for</Th>
              <Th>Refresher</Th>
              <Th>Required of</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {courses.map((course, index) => {
              // Read through the domain's own normaliser rather than off the document,
              // so a stored 0 or a stray string is treated exactly as the expiry
              // calculation will treat it — see validityPeriodOf.
              const terms = courseTerms(course)

              return (
                <tr
                  key={course.id}
                  className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                  // Staggered 40ms apart, and capped so a long catalogue is not still
                  // animating after it is usable.
                  style={{
                    animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both`,
                  }}
                >
                  <Td>
                    <span className="flex items-start gap-2">
                      <BookMarked
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden
                        className="mt-0.5 shrink-0 text-ink-400"
                      />
                      <span>
                        <span className="font-mono text-xs font-semibold text-ink-900">
                          {course.code}
                        </span>
                        {course.mandatory && (
                          <span
                            className="mt-1 block text-xs font-semibold"
                            style={{ color: 'var(--color-severity-medium)' }}
                          >
                            Mandatory
                          </span>
                        )}
                      </span>
                    </span>
                  </Td>
                  <Td className="text-ink-900">
                    {course.title}
                    {course.awardingBody && (
                      <span className="mt-0.5 block text-xs text-ink-500">
                        {course.awardingBody}
                      </span>
                    )}
                  </Td>
                  <Td className="text-ink-600">
                    {course.courseType || '—'}
                    {course.topic ? ` · ${course.topic}` : ''}
                  </Td>
                  <Td className="text-ink-800">
                    <Months months={terms.validityMonths} blank="Does not expire" />
                  </Td>
                  <Td className="text-ink-600">
                    <Months months={terms.refresherMonths} blank="At expiry only" />
                  </Td>
                  <Td className="text-ink-600">
                    <Audience course={course} />
                  </Td>
                  <Td>
                    {canAuthor ? (
                      <Link
                        href={`/training/courses/${encodeURIComponent(course.code)}/edit`}
                        className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
                      >
                        <SquarePen size={14} strokeWidth={2} />
                        Edit
                      </Link>
                    ) : (
                      <span className="text-sm text-ink-500">View only</span>
                    )}
                  </Td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/**
 * A validity period in words.
 *
 * Blank is spelled out rather than shown as an empty cell, because a blank validity is
 * a decision ("this does not expire") and an empty cell reads as an omission. The two
 * mean opposite things for compliance.
 */
function Months({ months, blank }: { readonly months: number | null; readonly blank: string }) {
  if (months === null) {
    return <span className="text-ink-500">{blank}</span>
  }
  return (
    <span className="tabular-nums">
      {months} {months === 1 ? 'month' : 'months'}
    </span>
  )
}

/** Who the course is required of, or a note that it is required of nobody. */
function Audience({ course }: { readonly course: TrainingCourse }) {
  const audience = [...course.requiredForGroups, ...course.requiredForJobs]
  if (audience.length === 0) {
    return <span>Nobody in particular</span>
  }
  return <span>{audience.join(', ')}</span>
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/training"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Training &amp; Certification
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
        <Inbox size={20} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 font-semibold uppercase tracking-wide">{children}</th>
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 align-top ${className ?? ''}`}>{children}</td>
}
