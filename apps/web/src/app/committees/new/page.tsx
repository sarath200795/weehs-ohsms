import Link from 'next/link'
import { ArrowLeft, Users } from 'lucide-react'
import { CommitteeForm } from '@/components/committee-form'
import { getPrincipal } from '@/server/session'
import { committeeSites, getCommitteeSchema } from '@/server/committees'
import { canCreateCommittee, defaultQuorumFor } from '@weehs/domain'
import { createCommitteeAction } from '../actions'

export const dynamic = 'force-dynamic'

export default async function NewCommitteePage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const [sites, schema] = await Promise.all([
    committeeSites(principal),
    getCommitteeSchema(principal),
  ])

  // Only sites the caller may actually WRITE at. Offering a site whose submission would
  // be refused is worse than not offering it: the form gets filled in, sent, and rejected
  // for a reason that was knowable before it was started. Presentation only —
  // createCommittee still decides.
  const writable = sites.filter((site) =>
    canCreateCommittee(principal, {
      siteId: site.siteId,
      region: site.region,
      entity: site.entity,
    }),
  )

  if (writable.length === 0) {
    return (
      <Denied>
        Your roles do not allow constituting a committee anywhere. Site Admins may set one up at
        their own site; Employees have read-only access to the register.
      </Denied>
    )
  }

  // Pre-filled with the STATUTORY floor rather than with zeroes. A blank quorum field
  // that a user tabs past must not become "nobody has to attend", and the statutory
  // committee is the one people are most likely to be creating — so the safe default is
  // the one that is also usually right. Changing the type re-validates against the floor
  // for that type on submit.
  const floor = defaultQuorumFor('safety_committee')

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
          <Users size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">
            Constitute a committee
          </h1>
          <p className="mt-1 text-sm text-ink-600">
            A statutory safety committee needs equal representation of workers and management, a
            chairperson and a secretary. You appoint the members next — the committee starts as
            “being formed” and takes on its meeting obligation when you make it active.
          </p>
        </div>
      </header>

      <CommitteeForm
        action={createCommitteeAction}
        schema={schema}
        mode="create"
        initialValues={{
          type: 'safety_committee',
          frequency: 'quarterly',
          quorumMinAttendees: floor.minAttendees,
          quorumMinManagement: floor.minPerSide.management,
          quorumMinWorkers: floor.minPerSide.worker,
          quorumRequiresChair: floor.requireChair,
        }}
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
        href="/committees"
        className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} aria-hidden />
        HSE Committees
      </Link>
    </nav>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-violet-50 text-violet-600">
          <Users size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
