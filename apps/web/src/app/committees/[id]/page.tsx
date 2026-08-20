import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, CalendarClock, Pencil, Scale, Users } from 'lucide-react'
import { allowedTransitions } from '@weehs/domain'
import { getPrincipal } from '@/server/session'
import { CommitteeNotFound, committeeDetail, type CommitteeDetail } from '@/server/committees'
import { CadenceDetail, CompositionFindings, StatutoryChip } from '@/components/committee-badges'
import { CommitteeRoster } from '@/components/committee-roster'
import { CommitteeMeetings } from '@/components/committee-meetings'
import { CommitteeStage } from '@/components/committee-stage'
import {
  MEETING_FREQUENCY_LABELS,
  canManageMembers,
  canUpdateCommittee,
  committeeTarget,
  quorumRuleOf,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// One committee: its cadence, its roster, and its meetings.
//
// The three panels are in that order for a reason. The cadence verdict is the answer to
// the question the register asked; the roster is what quorum is judged against, so it has
// to be right before any meeting can be valid; the meetings come last because until there
// are members, recording one is recording an invalid meeting.
// ─────────────────────────────────────────────────────────────────────────────

export default async function CommitteePage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  // A record the caller cannot view is a 404, not a 403. Confirming that a committee
  // exists at a site somebody has no access to leaks the shape of the estate.
  let detail: CommitteeDetail
  try {
    detail = await committeeDetail(principal, id)
  } catch (error) {
    if (error instanceof CommitteeNotFound) notFound()
    throw error
  }

  const { committee, meetings, summary, committeeSchema, meetingSchema, today } = detail
  const target = committeeTarget(committee)
  const canEdit = canUpdateCommittee(principal, target, target)
  const canRoster = canManageMembers(principal, target)
  const rule = quorumRuleOf(committee)

  return (
    <main className="mx-auto max-w-4xl px-6 py-10">
      <BackLink />

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
            <Users size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">{committee.name}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-600">
              <span>
                {summary.typeLabel} · {committee.region} / {committee.entity}
              </span>
              {summary.statutory && <StatutoryChip />}
            </p>
          </div>
        </div>
        {canEdit && (
          <Link href={`/committees/${committee.id}/edit`} className="btn-ghost">
            <Pencil size={15} aria-hidden />
            Edit details
          </Link>
        )}
      </header>

      {committee.scope && (
        <p className="mt-4 whitespace-pre-wrap text-sm text-ink-600">{committee.scope}</p>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <section className="card p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <CalendarClock size={16} className="shrink-0 text-ink-500" aria-hidden />
            Cadence
          </h2>
          <p className="mt-1 text-xs text-ink-600">
            Required {(MEETING_FREQUENCY_LABELS[committee.frequency] ?? committee.frequency).toLowerCase()}
            {committee.constitutedOn && (
              <>
                {' · constituted '}
                <span className="font-mono tabular-nums">{committee.constitutedOn}</span>
              </>
            )}
          </p>
          <div className="mt-3">
            <CadenceDetail cadence={summary.cadence} />
          </div>
          <p className="mt-3 text-xs text-ink-600">
            {summary.meetingsHeld} held · {summary.quorateMeetings} quorate
            {summary.meetingsHeld > summary.quorateMeetings && (
              <span style={{ color: 'var(--color-severity-high)' }}>
                {' '}
                — {summary.meetingsHeld - summary.quorateMeetings} did not count
              </span>
            )}
          </p>
        </section>

        <section className="card p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Scale size={16} className="shrink-0 text-ink-500" aria-hidden />
            Quorum
          </h2>
          <p className="mt-1 text-xs text-ink-600">
            {/* Spelled out rather than left in the four numbers, because this is the rule
                that decides whether a meeting counted at all. */}
            {rule.minAttendees} serving members must attend, including at least{' '}
            {rule.minPerSide.management} from management and {rule.minPerSide.worker} from the
            workforce
            {rule.requireChair ? ', and the chairperson' : ''}.
          </p>
          <div className="mt-3">
            <CompositionFindings problems={summary.composition} statutory={summary.statutory} />
          </div>
        </section>
      </div>

      <div className="mt-6 space-y-6">
        <CommitteeStage
          committeeId={committee.id}
          currentStage={committee.status}
          workflow={committeeSchema.granularity.workflow}
          options={allowedTransitions(committeeSchema, committee.status)}
          canEdit={canEdit}
        />

        <CommitteeRoster
          committeeId={committee.id}
          members={committee.members}
          today={today}
          statutory={summary.statutory}
          canEdit={canRoster}
        />

        {/* The whole committee record is not handed to the client — only the fields quorum
            is judged from, all of which are plaintext anyway. */}
        <CommitteeMeetings
          committeeId={committee.id}
          schema={meetingSchema}
          meetings={meetings}
          committee={{
            members: committee.members,
            quorumMinAttendees: committee.quorumMinAttendees,
            quorumMinManagement: committee.quorumMinManagement,
            quorumMinWorkers: committee.quorumMinWorkers,
            quorumRequiresChair: committee.quorumRequiresChair,
          }}
          today={today}
          canEdit={canEdit}
        />
      </div>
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
