import Link from 'next/link'
import { RiskForm } from '@/components/risk-form'
import { getPrincipal } from '@/server/session'
import { riskFormContext } from '@/server/risk'
import { createRiskAction } from '../actions'

export const dynamic = 'force-dynamic'

export default async function NewRiskAssessmentPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const { schema, siteOptions } = await riskFormContext(principal)

  // No site the caller may author at means no create authority anywhere. Say so
  // before rendering a form whose every submission would be refused — and say WHY,
  // because a Site Admin can see the whole register and edit everything else at
  // their site, so a bare refusal reads as a bug.
  if (siteOptions.length === 0) {
    return (
      <Denied>
        Your roles do not allow authoring a risk assessment. Creating and editing them is limited to
        Admins and to the Region or Entity Admin whose scope contains the site. A Site Admin may
        read and export the register — the residual score decides which control regime a site has to
        operate, so it is not set at the site it applies to.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/risk" className="text-[var(--color-ink-muted)] hover:underline">
          ← Risk Assessment
        </Link>
      </nav>
      <h1 className="text-xl font-semibold tracking-tight">New risk assessment</h1>
      <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
        One hazard, for one activity, at one site. The reference is assigned on save.
      </p>

      <RiskForm action={createRiskAction} schema={schema} siteOptions={siteOptions} mode="create" />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/risk" className="text-[var(--color-ink-muted)] hover:underline">
          ← Risk Assessment
        </Link>
      </nav>
      <div className="rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
        <p className="text-sm">{children}</p>
      </div>
    </main>
  )
}
