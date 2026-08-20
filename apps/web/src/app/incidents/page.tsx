import Link from 'next/link'
import {
  CLASSIFICATION_LABELS,
  can,
  notificationStatus,
  type Incident,
  type IncidentClassification,
} from '@weehs/domain'
import { NotificationBadge } from '@/components/notification-badge'
import { getPrincipal } from '@/server/session'
import { incidentFormContext, listIncidents } from '@/server/incidents'

export const dynamic = 'force-dynamic'

export default async function IncidentsPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let incidents: readonly Incident[] = []
  let today = new Date().toISOString().slice(0, 10)
  let loadError: string | null = null
  let canCreate = false

  try {
    const [rows, ctx] = await Promise.all([
      listIncidents(principal),
      incidentFormContext(principal),
    ])
    incidents = rows
    // Offer "Report an incident" only where the caller can actually create one.
    canCreate = ctx.sites.some((s) =>
      can(principal, 'create:incident', {
        siteId: s.siteId,
        region: s.region,
        entity: s.entity,
      }),
    )
    today = new Date().toISOString().slice(0, 10)
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load incidents'
  }

  // Reportable-but-not-notified first: a statutory deadline outranks everything else
  // on this screen.
  const urgent = incidents.filter((i) => i.reportable && i.notifiedAt === null)

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/" className="text-[var(--color-ink-muted)] hover:underline">
          ← WEEHS
        </Link>
      </nav>

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Incidents &amp; Investigation</h1>
          <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
            {incidents.length} {incidents.length === 1 ? 'incident' : 'incidents'} in scope
            {urgent.length > 0 && (
              <span style={{ color: 'var(--color-severity-high)' }}>
                {' '}
                · {urgent.length} awaiting statutory notification
              </span>
            )}
          </p>
        </div>
        {canCreate && (
          <Link
            href="/incidents/new"
            className="rounded-md bg-[var(--color-ink)] px-3 py-1.5 text-sm font-medium text-[var(--color-surface)]"
          >
            Report an incident
          </Link>
        )}
      </header>

      {loadError && (
        <div
          role="alert"
          className="mt-6 rounded-md border p-3 text-sm"
          style={{ borderColor: 'var(--color-severity-critical)' }}
        >
          {loadError}
        </div>
      )}

      {!loadError && incidents.length === 0 && (
        <div className="mt-8 rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
          <p className="text-sm font-medium">No incidents recorded</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-[var(--color-ink-muted)]">
            An empty register is a good thing, but it can also mean people are not
            reporting. Near misses are the cheapest lesson available.
          </p>
        </div>
      )}

      {incidents.length > 0 && (
        <div className="mt-6 overflow-x-auto rounded-lg border border-[var(--color-border)]">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="bg-[var(--color-surface-muted)] text-left text-xs">
              <tr>
                <th className="px-3 py-2 font-medium">Reference</th>
                <th className="px-3 py-2 font-medium">Occurred</th>
                <th className="px-3 py-2 font-medium">Classification</th>
                <th className="px-3 py-2 font-medium">Severity</th>
                <th className="px-3 py-2 font-medium">Stage</th>
                <th className="px-3 py-2 font-medium">Statutory</th>
                <th className="px-3 py-2 font-medium">Site</th>
              </tr>
            </thead>
            <tbody>
              {incidents.map((incident) => (
                <tr key={incident.id} className="border-t border-[var(--color-border)]">
                  <td className="px-3 py-2 align-top">
                    <Link
                      href={`/incidents/${incident.id}/edit`}
                      className="font-mono text-xs underline decoration-dotted"
                    >
                      {incident.refNo}
                    </Link>
                  </td>
                  <td className="px-3 py-2 align-top font-mono text-xs">
                    {String(incident.occurredAt).slice(0, 10)}
                  </td>
                  <td className="px-3 py-2 align-top">
                    {CLASSIFICATION_LABELS[incident.classification as IncidentClassification] ??
                      incident.classification}
                  </td>
                  <td className="px-3 py-2 align-top">{incident.severity}</td>
                  <td className="px-3 py-2 align-top text-[var(--color-ink-muted)]">
                    {String(incident.status).replace(/_/g, ' ')}
                  </td>
                  <td className="px-3 py-2 align-top">
                    <NotificationBadge status={notificationStatus(incident, today)} />
                  </td>
                  <td className="px-3 py-2 align-top text-[var(--color-ink-muted)]">
                    {incident.siteId}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <div className="rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
        <p className="text-sm">{children}</p>
        <Link href="/sign-in" className="mt-2 inline-block text-sm underline">
          Sign in
        </Link>
      </div>
    </main>
  )
}
