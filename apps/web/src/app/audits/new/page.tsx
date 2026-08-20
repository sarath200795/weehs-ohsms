import Link from 'next/link'
import { canCreateAudit } from '@weehs/domain'
import { ArrowLeft, ClipboardPlus } from 'lucide-react'
import { AuditForm } from '@/components/audit-form'
import { getPrincipal } from '@/server/session'
import { auditFormContext } from '@/server/audits'
import { createAuditAction } from '../actions'

export const dynamic = 'force-dynamic'

export default async function NewAuditPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let context: Awaited<ReturnType<typeof auditFormContext>> | null = null
  let loadError: string | null = null
  try {
    context = await auditFormContext(principal)
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load the audit form'
  }

  if (loadError !== null || context === null) {
    return <Denied>{loadError ?? 'Could not load the audit form.'}</Denied>
  }

  // Only sites the caller may actually plan an audit at. Offering the rest invites
  // a submission the server already knows it will refuse. This is presentation
  // only — createAudit still decides.
  const writable = context.sites.filter((site) =>
    canCreateAudit(principal, {
      siteId: site.siteId,
      region: site.region,
      entity: site.entity,
    }),
  )

  if (writable.length === 0) {
    return (
      <Denied>
        Your roles do not allow planning an audit anywhere. Site Admins may plan and run audits at
        their own site; Employees have read-only access to the programme.
      </Denied>
    )
  }
  const allowed = new Set(writable.map((s) => s.siteId))

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/audits"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Internal Audit
        </Link>
      </nav>
      <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
          <ClipboardPlus size={20} strokeWidth={1.75} />
        </span>
        Plan an audit
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        A reference number is allocated on save, numbered by the year the audit is planned for.
        Every clause you put in scope must have a finding recorded against it before the audit can
        be closed — a conforming finding counts, and silence does not.
      </p>

      <AuditForm
        action={createAuditAction}
        schema={context.schema}
        mode="create"
        siteOptions={context.siteOptions.filter((o) => allowed.has(o.value))}
      />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/audits"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Internal Audit
        </Link>
      </nav>
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-700">{children}</p>
      </div>
    </main>
  )
}
