import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Info, Users } from 'lucide-react'
import { getPrincipal } from '@/server/session'
import {
  CommitteeNotFound,
  committeeSites,
  getCommittee,
  getCommitteeSchema,
} from '@/server/committees'
import { CommitteeForm } from '@/components/committee-form'
import {
  canUpdateCommittee,
  committeeTarget,
  committeeTypeLabel,
  type Committee,
} from '@weehs/domain'
import { updateCommitteeAction } from '../../actions'

export const dynamic = 'force-dynamic'

export default async function EditCommitteePage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let committee: Committee
  try {
    committee = await getCommittee(principal, id)
  } catch (error) {
    if (error instanceof CommitteeNotFound) notFound()
    throw error
  }

  const target = committeeTarget(committee)
  if (!canUpdateCommittee(principal, target, target)) {
    return (
      <Denied>
        You can view <strong>{committee.name}</strong> but not edit it. Editing needs
        `edit:committee` at this site.
      </Denied>
    )
  }

  const [schema, sites] = await Promise.all([
    getCommitteeSchema(principal),
    committeeSites(principal),
  ])

  const siteOptions = sites.map((site) => ({
    value: site.siteId,
    label: `${site.code} — ${site.name}`,
  }))

  // The record's own site must stay selectable even if the caller's scope no longer offers
  // it — otherwise a legitimate edit would blank the site field and the submission would
  // be rejected for a field the user never touched.
  const options = siteOptions.some((o) => o.value === committee.siteId)
    ? siteOptions
    : [{ value: committee.siteId, label: committee.siteId }, ...siteOptions]

  // Only the schema's own fields are handed to the form. Feeding it the base document
  // (orgId, createdAt, members, stageHistory…) would make the shared validator report them
  // as fields that are not in the form.
  const initialValues: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = (committee as unknown as Record<string, unknown>)[field.key]
    if (value !== undefined && value !== null) initialValues[field.key] = value
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href={`/committees/${committee.id}`}
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} aria-hidden />
          {committee.name}
        </Link>
      </nav>
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
          <Users size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">{committee.name}</h1>
          <p className="mt-1 text-sm text-ink-600">
            {committeeTypeLabel(committee.type)} · {committee.region} / {committee.entity}
          </p>
        </div>
      </header>
      <p className="clay-inset mt-4 flex items-start gap-2.5 p-4 text-sm text-ink-600">
        <Info size={16} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
        {/* Worth saying here rather than leaving it to be discovered: tightening a quorum
            does not retroactively invalidate meetings already recorded, because each one
            carries the rule that was in force when it was held. */}
        <span>
          Members are appointed on the committee’s own page, and the lifecycle stage is changed
          there too. Changing the quorum here applies to meetings recorded from now on — meetings
          already on the record keep the rule they were held under.
        </span>
      </p>

      <CommitteeForm
        action={updateCommitteeAction.bind(null, committee.id)}
        schema={schema}
        mode="edit"
        initialValues={initialValues}
        siteOptions={options}
      />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/committees"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} aria-hidden />
          HSE Committees
        </Link>
      </nav>
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-violet-50 text-violet-600">
          <Users size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
