import Link from 'next/link'
import { ArrowLeft, ClipboardList } from 'lucide-react'
import { can } from '@weehs/domain'
import { IncidentWizard } from '@/components/incident-wizard'
import { getPrincipal } from '@/server/session'
import { incidentFormContext } from '@/server/incidents'
import { listMembers } from '@/server/members'
import { raiseIncidentActions } from '../capa-actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Report an incident · WEEHS' }

export default async function NewIncidentPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const { schema, siteOptions, sites } = await incidentFormContext(principal)

  // Only sites the caller may report against. Offering the rest would invite a
  // submission the server already knows it will refuse.
  const allowed = sites.filter((s) =>
    can(principal, 'create:incident', {
      siteId: s.siteId,
      region: s.region,
      entity: s.entity,
    }),
  )
  if (allowed.length === 0) {
    return <Denied>Your roles do not allow reporting an incident at any site you can see.</Denied>
  }
  const allowedIds = new Set(allowed.map((s) => s.siteId))

  // The directory is a convenience, not a requirement — a reporter who cannot read it
  // types names instead. So a failure here must not stop an incident being filed.
  const members = await listMembers(principal).catch(() => [])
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

      <header className="flex items-start gap-3">
        <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-600/10 text-brand-700">
          <ClipboardList size={20} />
        </div>
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink-900">Report an incident</h1>
          <p className="mt-1 text-sm text-ink-600">
            Six steps, and you do not have to reach the end. Report it now with what you know — a
            reference number is allocated on save and the rest can be completed as the investigation
            proceeds. Waiting until every detail is confirmed is how incidents go unrecorded.
          </p>
        </div>
      </header>

      <IncidentWizard
        schema={schema}
        siteOptions={siteOptions.filter((o) => allowedIds.has(o.value))}
        userOptions={userOptions}
        today={new Date().toISOString().slice(0, 10)}
        canEdit
        submitLabel="File this incident"
        onRaiseActions={raiseIncidentActions}
      />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/incidents" className="text-ink-500 hover:underline">
          ← Incidents
        </Link>
      </nav>
      <div className="rounded-2xl border border-dashed border-[var(--color-border)] p-8 text-center">
        <p className="text-sm">{children}</p>
      </div>
    </main>
  )
}
