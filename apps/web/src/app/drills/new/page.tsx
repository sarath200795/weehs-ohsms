import Link from 'next/link'
import { ArrowLeft, Siren } from 'lucide-react'
import { DrillForm } from '@/components/drill-form'
import { getPrincipal } from '@/server/session'
import { drillFormContext } from '@/server/drills'
import { createDrillAction } from '../actions'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// Schedule a drill, or record one that has already happened.
//
// One form for both, because they are one record: a drill that is planned and later
// conducted is the same document with a date added. Two forms would make the
// planned-versus-actual comparison a matching problem, and every missed drill would
// look like an orphaned plan rather than like a finding.
// ─────────────────────────────────────────────────────────────────────────────

export default async function NewDrillPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const { schema, siteOptions, userOptions } = await drillFormContext(principal)

  // No site the caller may author at means no create authority anywhere. Say so
  // before rendering a form whose every submission would be refused.
  if (siteOptions.length === 0) {
    return (
      <Denied>
        Your roles do not allow recording a drill anywhere. Site Admins may plan and record drills at
        their own site; Employees have read-only access to the programme.
      </Denied>
    )
  }

  // The incident-commander field is a required `user` field, and SchemaForm renders a
  // `user` field as a select over options the schema cannot know. With none, the form
  // is unsubmittable and the error would point at a field with nothing in it — so the
  // cause is named here instead.
  if (userOptions.length === 0) {
    return (
      <Denied>
        No active members could be listed, so there is nobody to name as the person who ran the
        drill. That field is required. Check that the organization has active members and that your
        role allows you to see them.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-600">
          <Siren size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Add a drill</h1>
          <p className="mt-1 text-sm text-ink-600">
            One scenario, at one site. The reference is assigned on save. Give a planned date to
            schedule it, or the date it happened to record one already run — a real emergency needs
            only the latter. The outcome and the protocol score are asked for only once there is a
            date it happened: a drill graded before it was run counts towards the site’s record
            having proved nothing.
          </p>
        </div>
      </header>

      <DrillForm
        action={createDrillAction}
        schema={schema}
        siteOptions={siteOptions}
        userOptions={userOptions}
        mode="create"
      />
    </main>
  )
}

function BackLink() {
  return (
    <nav className="mb-6 text-sm">
      <Link
        href="/drills"
        className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} aria-hidden />
        Mock Drills
      </Link>
    </nav>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-amber-50 text-amber-600">
          <Siren size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
