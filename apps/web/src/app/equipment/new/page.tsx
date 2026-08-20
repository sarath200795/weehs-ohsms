import Link from 'next/link'
import { EquipmentForm } from '@/components/equipment-form'
import { getPrincipal } from '@/server/session'
import { equipmentSites, getEquipmentSchema } from '@/server/equipment'
import { createEquipmentAction } from '../actions'
import { canCreateEquipment } from '@weehs/domain'

export const dynamic = 'force-dynamic'

export default async function NewEquipmentPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const [sites, schema] = await Promise.all([
    equipmentSites(principal),
    getEquipmentSchema(principal),
  ])

  // Only sites the caller may actually WRITE at. Offering a site whose submission
  // would be refused is worse than not offering it: the form gets filled in, sent,
  // and rejected for a reason that was knowable before it was started. This is
  // presentation only — createEquipment still decides.
  const writable = sites.filter((site) =>
    canCreateEquipment(principal, {
      siteId: site.siteId,
      region: site.region,
      entity: site.entity,
    }),
  )

  if (writable.length === 0) {
    return (
      <Denied>
        Your roles do not allow adding equipment anywhere. Site Admins may add assets at their own
        site; Employees have read-only access to the register.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/equipment" className="text-[var(--color-ink-muted)] hover:underline">
          ← Emergency Equipment
        </Link>
      </nav>
      <h1 className="text-xl font-semibold tracking-tight">Add an asset</h1>
      <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
        The serial number is the asset’s permanent identity and cannot be changed afterwards. The
        next-due date is required: without one the asset never appears on a due or overdue list, so
        nobody is ever told to service it.
      </p>

      <EquipmentForm
        action={createEquipmentAction}
        schema={schema}
        mode="create"
        siteOptions={writable.map((site) => ({
          value: site.siteId,
          label: `${site.code} — ${site.name}`,
        }))}
      />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/equipment" className="text-[var(--color-ink-muted)] hover:underline">
          ← Emergency Equipment
        </Link>
      </nav>
      <div className="rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
        <p className="text-sm">{children}</p>
      </div>
    </main>
  )
}
