import Link from 'next/link'
import { notFound } from 'next/navigation'
import { RiskBandPair } from '@/components/risk-band-badge'
import { RiskForm } from '@/components/risk-form'
import { getPrincipal } from '@/server/session'
import { getRiskAssessment, riskFormContext, RiskAssessmentNotFound } from '@/server/risk'
import { riskStageContext } from '@/server/risk-stage'
import { StageControl } from '@/components/stage-control'
import {
  asRiskTarget,
  canUpdateRiskAssessment,
  riskScore,
  type RiskAssessment,
} from '@weehs/domain'
import { updateRiskAction } from '../../actions'

export const dynamic = 'force-dynamic'

export default async function EditRiskAssessmentPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  // A record the caller cannot view is a 404, not a 403. Confirming that a hazard
  // exists at a site somebody has no access to leaks the shape of the estate.
  let record: RiskAssessment
  try {
    record = await getRiskAssessment(principal, id)
  } catch (error) {
    if (error instanceof RiskAssessmentNotFound) notFound()
    throw error
  }

  const target = asRiskTarget(record)
  if (!canUpdateRiskAssessment(principal, target, target)) {
    return (
      <Denied>
        You can view <strong>{record.ref}</strong> but not edit it. Editing a risk assessment is
        limited to Admins and to the Region or Entity Admin whose scope contains this site. A Site
        Admin may read and export it: the residual score decides which control regime the site has to
        operate, so it is not set at the site it applies to.
      </Denied>
    )
  }

  const { schema, siteOptions } = await riskFormContext(principal)
  const stage = await riskStageContext(principal, id)

  // The record's own site must stay selectable even if the caller's create scope no
  // longer offers it — otherwise a legitimate edit would blank the site field.
  const options =
    siteOptions.some((o) => o.value === record.siteId)
      ? siteOptions
      : [{ value: record.siteId, label: record.siteId }, ...siteOptions]

  // Only the schema's own fields are handed to the form. Feeding it the base
  // document (orgId, createdAt, ref…) would make the shared validator report them
  // as fields that are not in the form.
  const initialValues: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = (record as unknown as Record<string, unknown>)[field.key]
    if (value !== undefined && value !== null) initialValues[field.key] = value
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link href="/risk" className="text-[var(--color-ink-muted)] hover:underline">
          ← Risk Assessment
        </Link>
      </nav>
      <h1 className="text-xl font-semibold tracking-tight">{record.ref}</h1>
      <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
        {record.activity} · {record.region} / {record.entity}
      </p>
      {stage && (
        <div className="mt-5">
          <StageControl
            moduleKey="risk"
            recordId={id}
            currentStage={stage.currentStage}
            workflow={stage.workflow}
            options={stage.options}
            sla={stage.sla}
            history={stage.history}
            canEdit={stage.canEdit}
          />
        </div>
      )}

      <p className="mt-3">
        {/* The bands as STORED, so the person editing can see what the record says
            today before they change it. */}
        <RiskBandPair
          inherent={riskScore(record.inherentLikelihood, record.inherentSeverity)}
          residual={riskScore(record.residualLikelihood, record.residualSeverity)}
          reduction={null}
        />
      </p>

      <RiskForm
        action={updateRiskAction.bind(null, record.id)}
        schema={schema}
        siteOptions={options}
        initialValues={initialValues}
        mode="edit"
      />

      <p className="mt-6 text-xs text-[var(--color-ink-muted)]">
        The site cannot be changed. A hazard assessment describes an activity at a place, so moving
        one elsewhere is a new assessment rather than an amendment — and it would move the record
        between scopes.
      </p>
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
