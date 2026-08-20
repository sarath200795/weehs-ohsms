import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  canUpdateTrainingSession,
  trainingTarget,
  withCatalogueOptions,
  type ModuleSchema,
  type TrainingSession,
} from '@weehs/domain'
import { ArrowLeft, CalendarCog } from 'lucide-react'
import { TrainingSessionForm } from '@/components/training-session-form'
import { getPrincipal } from '@/server/session'
import {
  TrainingNotFound,
  courseOptions,
  getSession,
  listCourses,
  sessionSchema,
  trainingSites,
} from '@/server/training'
import { updateSessionAction } from '../../../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Edit session · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Edit one session.
//
// ── Why the site dropdown needs no "put the current one back" special case ───
//
// The documents module has to re-add a document's own site to its edit form, because
// its create list and its edit list are different questions. Here they are the same
// question: `canUpdateTrainingSession` demands edit authority at BOTH the existing and
// the incoming placement, so anybody who may edit this session at all necessarily
// holds edit at the site it currently sits at — and that site is therefore already in
// the filtered list. Adding it back would be dead code that looks like a safety net.
//
// ── Why moving a session between sites is allowed at all ─────────────────────
//
// Because it is usually a correction: the session was filed against the wrong site on
// the day. The two-sided check is what stops it being a way to push a record out of
// somebody else's oversight, or pull one into your own.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EditSessionPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id: rawId } = await params
  const id = decodeURIComponent(rawId)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let session: TrainingSession
  try {
    // NotFound, not Forbidden, for a session the caller may not read — `getSession`
    // already collapses the two, because confirming another site's session exists is
    // itself a disclosure. Whether they may WRITE it is the separate check below.
    session = await getSession(principal, id)
  } catch (error) {
    if (error instanceof TrainingNotFound) notFound()
    throw error
  }

  let schema: ModuleSchema | null = null
  let sites: Awaited<ReturnType<typeof trainingSites>> = []
  let catalogue: readonly string[] = []
  let loadError: string | null = null

  try {
    const [rawSchema, readable, courses] = await Promise.all([
      sessionSchema(principal),
      trainingSites(principal),
      listCourses(principal),
    ])
    schema = rawSchema
    sites = readable
    catalogue = courseOptions(courses.courses)
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load the session form'
  }

  if (loadError !== null || schema === null) {
    return <Denied>{loadError ?? 'Could not load the session form.'}</Denied>
  }

  const target = trainingTarget(session)
  const writable = sites.filter((site) =>
    canUpdateTrainingSession(principal, trainingTarget(site), trainingTarget(site)),
  )

  if (!canUpdateTrainingSession(principal, target, target)) {
    return (
      <Denied>
        You can read this session but not change it. Editing one needs{' '}
        <span className="font-mono">edit:training</span> at the site it was held — and, if you move
        it, at the site it would move to.
      </Denied>
    )
  }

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
          <CalendarCog size={20} strokeWidth={1.75} />
        </span>
        Edit {session.courseTitle || session.courseCode || 'session'}
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        <span className="font-mono">{session.courseCode || '—'}</span>
        {session.heldOn ? ` · held ${session.heldOn}` : ' · date not recorded'} ·{' '}
        {session.status.replace(/_/g, ' ')}
      </p>

      <p className="clay-inset mt-4 p-4 text-sm text-ink-600">
        Changing the course or the date here does not touch the certifications recorded from this
        session. Each one snapshotted its own outcome and expiry when it was issued, which is what
        keeps a certificate meaning what it meant on the day.{' '}
        <Link
          href={{ pathname: '/training/records', query: { session: session.id } }}
          className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
        >
          Open this session&rsquo;s certification records
        </Link>{' '}
        to see them — you will need your keys unlocked, because every name in them is encrypted.
      </p>

      <TrainingSessionForm
        action={updateSessionAction.bind(null, id)}
        schema={withCatalogueOptions(schema, { courseCode: catalogue })}
        siteOptions={writable.map((site) => ({
          value: site.siteId,
          label: `${site.code} — ${site.name}`,
        }))}
        initialValues={initialValuesFor(session, schema)}
        mode="edit"
        catalogueEmpty={catalogue.length === 0}
      />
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
 */
function initialValuesFor(
  session: TrainingSession,
  schema: ModuleSchema,
): Record<string, unknown> {
  const stored = session as unknown as Record<string, unknown>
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
