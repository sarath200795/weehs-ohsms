import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  AUDIT_TYPE_LABELS,
  canUpdateAudit,
  auditTarget,
  type AuditType,
} from '@weehs/domain'
import { AlertTriangle, ArrowLeft, ClipboardCheck, ListTree, Lock, ScrollText } from 'lucide-react'
import { AuditForm } from '@/components/audit-form'
import { AuditFindingsPanel } from '@/components/audit-findings-panel'
import { AuditStageControl } from '@/components/audit-stage-control'
import { getPrincipal } from '@/server/session'
import {
  auditClosureBlockersFor,
  auditFormContext,
  auditStageContext,
  getAudit,
  getFindingSchema,
  todayForAudit,
} from '@/server/audits'
import { updateAuditAction } from '../actions'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// One audit: where it has got to, what stops it closing, its findings, its fields.
//
// ── The order on the page is the order somebody acts in ──────────────────────
//
// Closure blockers come FIRST, above the stage control, because they are the
// answer to the question the person opening this page is most likely asking:
// "why can't I close this". Putting them below the control means discovering them
// only after a refused submit.
//
// The findings panel comes before the audit's own fields, because the findings are
// the audit's content and the fields are its metadata. Editing the scope statement
// is rare; answering a major nonconformity is not.
// ─────────────────────────────────────────────────────────────────────────────

export default async function AuditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const audit = await getAudit(principal, id)
  // A record the caller cannot see must 404, not 403 — confirming existence to
  // somebody with no access leaks the shape of another site's audit programme.
  if (!audit) notFound()

  const target = auditTarget(audit)
  const canEdit = canUpdateAudit(principal, target, target)

  const [stage, blockers, findingSchema, today, formContext] = await Promise.all([
    auditStageContext(principal, id),
    auditClosureBlockersFor(principal, id),
    getFindingSchema(principal),
    todayForAudit(principal, audit),
    auditFormContext(principal),
  ])

  // Only the fields the schema knows, so a stored key the schema has since dropped
  // does not reach SchemaForm as an unknown field.
  const initialValues: Record<string, unknown> = {}
  const values = audit as unknown as Record<string, unknown>
  for (const field of formContext.schema.fields) {
    const value = values[field.key]
    if (value !== undefined && value !== null) initialValues[field.key] = value
  }

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/audits"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Internal Audit
        </Link>
      </nav>

      <header className="card p-6">
        <h1 className="flex items-center gap-2.5 font-mono text-lg font-semibold tracking-tight text-ink-900">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
            <ClipboardCheck size={20} strokeWidth={1.75} />
          </span>
          {audit.refNo}
        </h1>
        <p className="mt-2 text-sm text-ink-600">
          {AUDIT_TYPE_LABELS[audit.auditType as AuditType] ?? audit.auditType} · {audit.standard} ·{' '}
          {audit.region} / {audit.entity}
          {/* The reference's three matrix columns, joined for the header line. */}
          {[audit.dept, audit.area, audit.aspect].filter((v) => v).join(' · ') ? ` · ${[audit.dept, audit.area, audit.aspect].filter((v) => v).join(' · ')}` : ''}
        </p>
        <p className="mt-2 text-sm text-ink-800">{audit.scopeStatement}</p>
        <p className="mt-2 text-xs text-ink-500">
          Lead auditor {audit.leadAuditor || '—'} · auditee {audit.auditee || '—'} ·{' '}
          {audit.auditDate
            ? `audited ${audit.auditDate}`
            : `planned ${audit.plannedStartDate ?? '—'}`}
        </p>
      </header>

      <section className="mt-6">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-900">
          <ListTree size={14} strokeWidth={2} className="text-ink-500" />
          Clauses in scope
        </h2>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {(audit.clausesInScope ?? []).map((clause) => (
            <li key={clause} className="chip bg-clay-surface text-ink-700">
              {clause}
            </li>
          ))}
          {(audit.clausesInScope ?? []).length === 0 && (
            <li className="text-xs" style={{ color: 'var(--color-severity-high)' }}>
              None recorded — no finding can be raised until the scope is set.
            </li>
          )}
        </ul>
      </section>

      {blockers.length > 0 && (
        <section
          className="card mt-6 border-l-4 p-4"
          style={{ borderLeftColor: 'var(--color-severity-medium)' }}
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Lock
              size={16}
              strokeWidth={2}
              style={{ color: 'var(--color-severity-medium)' }}
            />
            Before this can be closed
          </h2>
          <ul className="mt-2 space-y-1.5 text-sm text-ink-600">
            {blockers.map((b) => (
              <li key={b.code} className="flex gap-2">
                <AlertTriangle
                  size={14}
                  strokeWidth={2}
                  aria-hidden
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--color-severity-medium)' }}
                />
                <span>{b.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {stage && (
        <div className="mt-6">
          <AuditStageControl
            auditId={id}
            currentStage={stage.currentStage}
            workflow={stage.workflow}
            options={stage.options}
            sla={stage.sla}
            history={stage.history}
            canEdit={stage.canEdit}
            blockerCount={blockers.length}
          />
        </div>
      )}

      <div className="mt-8">
        <AuditFindingsPanel
          auditId={id}
          auditRefNo={audit.refNo}
          schema={findingSchema}
          clausesInScope={audit.clausesInScope ?? []}
          canWrite={canEdit}
          today={today}
        />
      </div>

      <section className="mt-10 border-t border-clay-200 pt-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <ScrollText size={16} strokeWidth={1.75} className="text-ink-500" />
          The audit record
        </h2>
        {canEdit ? (
          <AuditForm
            action={updateAuditAction.bind(null, id)}
            schema={formContext.schema}
            mode="edit"
            siteOptions={formContext.siteOptions}
            initialValues={initialValues}
          />
        ) : (
          <p className="mt-2 text-sm text-ink-600">You can view this audit but not change it.</p>
        )}
      </section>
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-700">{children}</p>
      </div>
    </main>
  )
}
