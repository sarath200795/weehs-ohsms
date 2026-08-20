import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import {
  CLASSIFICATION_LABELS,
  allowedTransitions,
  can,
  notificationStatus,
  type IncidentClassification,
  type Principal,
  type TrackedAction,
} from '@weehs/domain'
import { IncidentWizard } from '@/components/incident-wizard'
import { NotificationBadge } from '@/components/notification-badge'
import { StageControl } from '@/components/stage-control'
import { getPrincipal } from '@/server/session'
import { getIncident, incidentClosureBlockers, incidentFormContext } from '@/server/incidents'
import { injuryContext } from '@/server/injuries'
import { listMembers } from '@/server/members'
import { trackerView } from '@/server/actions-tracker'
import { slaFor } from '@/server/workflow'
import { raiseIncidentActions } from '../../capa-actions'

export const dynamic = 'force-dynamic'

export default async function EditIncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const incident = await getIncident(principal, id)
  // A record the caller cannot see must 404, not 403 — confirming existence to
  // someone with no access leaks the shape of the estate.
  if (!incident) notFound()

  const { schema, siteOptions, sites } = await incidentFormContext(principal)
  const site = sites.find((s) => s.siteId === incident.siteId)
  const timeZone = site?.timeZone ?? 'Asia/Kolkata'
  const today = new Date().toISOString().slice(0, 10)

  const target = {
    siteId: incident.siteId,
    region: incident.region,
    entity: incident.entity,
  }
  const canEdit = can(principal, 'edit:incident', target)

  const values = incident as unknown as Record<string, unknown>
  const sealedValues: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = values[field.key]
    if (value !== undefined && value !== null) sealedValues[field.key] = value
  }

  const staged = {
    status: incident.status,
    stageEnteredAt: incident.stageEnteredAt ?? incident.createdAt,
    stageHistory: incident.stageHistory ?? [],
  }

  const [blockers, injuries, members, raised] = await Promise.all([
    incidentClosureBlockers(principal, id),
    injuryContext(principal, id).catch(() => null),
    listMembers(principal).catch(() => []),
    incidentActions(principal, id),
  ])

  const userOptions = members
    .filter((m) => m.status === 'active')
    .map((m) => ({ value: m.uid, label: m.displayName || m.email }))

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/incidents"
          className="inline-flex items-center gap-1.5 text-ink-500 hover:underline"
        >
          <ArrowLeft size={14} /> Incidents
        </Link>
      </nav>

      <header>
        <h1 className="font-mono text-lg font-semibold tracking-tight text-ink-900">
          {incident.refNo}
        </h1>
        <p className="mt-1 text-sm text-ink-600">
          {CLASSIFICATION_LABELS[incident.classification as IncidentClassification] ??
            incident.classification}{' '}
          · {incident.severity} · {incident.region} / {incident.entity}
        </p>
        <p className="mt-2">
          <NotificationBadge status={notificationStatus(incident, today)} />
        </p>
      </header>

      {canEdit ? (
        <IncidentWizard
          schema={schema}
          siteOptions={siteOptions}
          userOptions={userOptions}
          today={today}
          incidentId={id}
          sealedValues={sealedValues}
          notifiedAt={incident.notifiedAt}
          {...(injuries ? { injurySchema: injuries.schema } : {})}
          raisedActions={raised}
          blockers={blockers}
          stageControl={
            <StageControl
              moduleKey="incidents"
              recordId={id}
              currentStage={staged.status}
              workflow={schema.granularity.workflow}
              options={allowedTransitions(schema, staged.status)}
              sla={slaFor(schema, staged, timeZone)}
              history={staged.stageHistory}
              canEdit={canEdit}
            />
          }
          canEdit
          submitLabel="Save changes"
          onRaiseActions={raiseIncidentActions}
        />
      ) : (
        <p className="mt-6 text-sm text-ink-500">You can view this incident but not change it.</p>
      )}
    </main>
  )
}

/**
 * The corrective actions raised from this incident.
 *
 * Filtered from the tracker's own scoped view rather than by a per-document query,
 * because the tracker exposes no such query and adding one belongs in the tracker rather
 * than here. It is already bounded and site-scoped, so the cost is a filter over a page
 * that had to be read anyway; if incidents ever carry enough actions for that to matter,
 * the right fix is a `sourceDocId` filter in `trackerView`, not a second reader here.
 */
async function incidentActions(
  principal: Principal,
  incidentId: string,
): Promise<readonly TrackedAction[]> {
  try {
    const view = await trackerView(principal, { source: 'incident' })
    return view.actions.filter((action) => action.origin.docId === incidentId)
  } catch {
    // A reporter without tracker access still has to be able to edit their incident.
    return []
  }
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <div className="rounded-2xl border border-dashed border-[var(--color-border)] p-8 text-center">
        <p className="text-sm">{children}</p>
      </div>
    </main>
  )
}
