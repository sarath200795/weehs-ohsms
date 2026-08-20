import Link from 'next/link'
import {
  AUDIT_STATUSES,
  AUDIT_STATUS_REGISTER_LABELS,
  AUDIT_TYPE_LABELS,
  canCreateAudit,
  canUpdateAudit,
  isAuditStatus,
  stageSla,
  auditTarget,
  type Audit,
  type AuditType,
  type ModuleSchema,
  type Principal,
  type Site,
} from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  ClipboardCheck,
  ClipboardList,
  Inbox,
  Plus,
} from 'lucide-react'
import { getPrincipal } from '@/server/session'
import { listAudits } from '@/server/audits'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The audit programme.
//
// ── Why it is grouped by stage rather than sorted by date ────────────────────
//
// The question this page answers is "what is this organisation's audit programme
// doing", and the useful grouping for that is where each audit has got to: what is
// still to be done, what is waiting on an auditee, what is waiting on a verifier.
// A flat date-sorted list mixes an audit planned for next month with one whose
// major nonconformity has been unanswered for three weeks, and the second is the
// one somebody has to act on today.
//
// Stages are read from the SCHEMA's workflow rather than the constant, so an org
// that renamed or added a stage sees its own — and `Unrecognised` catches any
// record whose stage the workflow no longer contains, because a record that
// appears nowhere is worse than one that appears awkwardly.
// ─────────────────────────────────────────────────────────────────────────────

export default async function AuditsPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the internal audits at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let audits: readonly Audit[] = []
  let sites: readonly Site[] = []
  let today: Readonly<Record<string, string>> = {}
  let schema: ModuleSchema | null = null
  let loadError: string | null = null

  try {
    const listing = await listAudits(principal)
    audits = listing.audits
    sites = listing.sites
    today = listing.today
    schema = listing.schema
  } catch (error) {
    // Reported, not thrown into a blank error page: "the programme is empty" and
    // "the programme is unreachable" call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load the audit programme'
  }

  const siteName = new Map(sites.map((s) => [s.siteId, `${s.code} — ${s.name}`]))
  const canCreate = sites.some((site) =>
    canCreateAudit(principal, {
      siteId: site.siteId,
      region: site.region,
      entity: site.entity,
    }),
  )

  const workflow = schema?.granularity.workflow ?? [...AUDIT_STATUSES]
  const known = new Set(workflow)
  const strays = audits.filter((a) => !known.has(String(a.status)))

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
            <ClipboardCheck size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-900">Internal Audit</h1>
            <p className="mt-1 text-sm text-ink-600">
              {audits.length} {audits.length === 1 ? 'audit' : 'audits'} across {sites.length}{' '}
              {sites.length === 1 ? 'site' : 'sites'} you can reach
            </p>
          </div>
        </div>
        {canCreate && (
          <Link href="/audits/new" className="btn-primary">
            <Plus size={16} strokeWidth={2.25} />
            Plan an audit
          </Link>
        )}
      </header>

      {loadError && <LoadError title="Could not load the audit programme" detail={loadError} />}

      {!loadError && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there is no audit programme to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && sites.length > 0 && audits.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No audits planned"
            body="ISO 45001 §9.2 requires internal audits at planned intervals, and the programme itself is auditable. Plan the first one — scope, clauses, auditor and date."
          />
        </div>
      )}

      {audits.length > 0 && schema && (
        <>
          {workflow.map((stage) => (
            <StageTable
              key={stage}
              stage={stage}
              schema={schema}
              principal={principal}
              audits={audits.filter((a) => String(a.status) === stage)}
              siteName={siteName}
              today={today}
            />
          ))}

          {strays.length > 0 && (
            <section
              className="card mt-8 border-l-4 p-4"
              style={{ borderLeftColor: 'var(--color-severity-high)' }}
            >
              <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                <AlertTriangle
                  size={16}
                  strokeWidth={2}
                  style={{ color: 'var(--color-severity-high)' }}
                />
                Stage not in the workflow
              </h2>
              <p className="mt-1 text-sm text-ink-600">
                These audits sit in a stage this organisation&rsquo;s workflow no longer contains, so
                they cannot be moved on. An Admin needs to restore the stage in Organization
                Settings.
              </p>
              <ul className="mt-2 space-y-1 text-sm">
                {strays.map((a) => (
                  <li key={a.id} className="font-mono text-xs text-ink-700">
                    <Link
                      href={`/audits/${a.id}` as '/audits'}
                      className="text-brand-700 underline decoration-dotted underline-offset-2"
                    >
                      {a.refNo}
                    </Link>{' '}
                    — {String(a.status)}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Shell>
  )
}

function StageTable({
  stage,
  schema,
  principal,
  audits,
  siteName,
  today,
}: {
  readonly stage: string
  readonly schema: ModuleSchema
  readonly principal: Principal
  readonly audits: readonly Audit[]
  readonly siteName: Map<string, string>
  readonly today: Readonly<Record<string, string>>
}) {
  if (audits.length === 0) return null

  // The REGISTER wording, not the auditor-card wording. The reference shows a
  // different label per screen for the same stored value: an auditor's task card
  // says "Correction Pending" where its findings register says "Open". A section
  // heading over a list of records is the second case — "Correction Pending (4)"
  // reads as an instruction to whoever is looking rather than a state of the four.
  const label = isAuditStatus(stage)
    ? AUDIT_STATUS_REGISTER_LABELS[stage]
    : stage.replace(/_/g, ' ')

  return (
    <section className="mt-8">
      <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-900">
        <ClipboardList size={15} strokeWidth={2} className="text-ink-500" />
        {label} <span className="font-mono normal-case text-ink-500">({audits.length})</span>
      </h2>
      {/* Wide tables scroll inside their own container so the page body never
          scrolls horizontally on a phone. */}
      <div className="card mt-3 overflow-x-auto p-0">
        <table className="w-full min-w-[52rem] text-sm">
          <caption className="sr-only">
            Audits at the {label} stage. Each row states its time remaining in words.
          </caption>
          <thead className="bg-clay-100 text-left text-xs text-ink-600">
            <tr>
              <Th>Reference</Th>
              <Th>Kind</Th>
              <Th>Standard</Th>
              <Th>Site</Th>
              <Th>Planned</Th>
              <Th>Lead auditor</Th>
              <Th>Time in stage</Th>
            </tr>
          </thead>
          <tbody>
            {audits.map((auditRecord, index) => {
              // Judged against the audit's OWN site's date. One date for the whole
              // table would misjudge the boundary for every site but the server's.
              const date =
                today[auditRecord.siteId] ?? new Date().toISOString().slice(0, 10)
              const sla = stageSla(
                schema,
                {
                  status: String(auditRecord.status),
                  stageEnteredAt: auditRecord.stageEnteredAt ?? auditRecord.createdAt,
                },
                date,
              )
              const editable = canUpdateAudit(
                principal,
                auditTarget(auditRecord),
                auditTarget(auditRecord),
              )

              return (
                <tr
                  key={auditRecord.id}
                  className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                  // Staggered 40ms apart, and capped: an uncapped stagger on a
                  // large programme would still be animating long after the table
                  // was usable.
                  style={{
                    animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both`,
                  }}
                >
                  <Td>
                    <span className="flex items-start gap-2">
                      <ClipboardCheck
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden
                        className="mt-0.5 shrink-0 text-ink-400"
                      />
                      <span>
                        <Link
                          href={`/audits/${auditRecord.id}` as '/audits'}
                          className="font-mono text-xs font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
                        >
                          {auditRecord.refNo}
                        </Link>
                        {/* Per row, because a Region Admin sees audits they can act on
                            beside ones they cannot — an entity grant crossing into
                            another region, for instance. */}
                        {!editable && (
                          <span className="mt-1 block text-xs text-ink-500">View only</span>
                        )}
                      </span>
                    </span>
                  </Td>
                  <Td className="text-ink-800">
                    {AUDIT_TYPE_LABELS[auditRecord.auditType as AuditType] ??
                      auditRecord.auditType}
                  </Td>
                  <Td className="text-ink-600">{auditRecord.standard}</Td>
                  <Td className="text-ink-600">
                    {siteName.get(auditRecord.siteId) ?? auditRecord.siteId}
                    {/* Department and area only; `aspect` is a sentence and would
                        wrap the column. It is on the detail page. */}
                    {[auditRecord.dept, auditRecord.area].filter((v) => v).length > 0
                      ? ` · ${[auditRecord.dept, auditRecord.area].filter((v) => v).join(' · ')}`
                      : ''}
                  </Td>
                  <Td className="font-mono text-xs tabular-nums text-ink-700">
                    {auditRecord.plannedStartDate ?? '—'}
                  </Td>
                  <Td className="text-ink-800">{auditRecord.leadAuditor || '—'}</Td>
                  <Td>
                    <StageTime sla={sla} />
                  </Td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** The word carries the state; the colour only reinforces it. */
function StageTime({ sla }: { readonly sla: ReturnType<typeof stageSla> }) {
  if (sla.state === 'no_sla') {
    return <span className="text-xs text-ink-500">No time limit</span>
  }

  const colour =
    sla.state === 'breached'
      ? 'var(--color-severity-critical)'
      : sla.state === 'due_today'
        ? 'var(--color-severity-medium)'
        : 'var(--color-severity-low)'

  const days = Math.abs(sla.daysRemaining ?? 0)
  const label =
    sla.state === 'breached'
      ? `Overdue by ${days} ${days === 1 ? 'day' : 'days'}`
      : sla.state === 'due_today'
        ? 'Due today'
        : `${days} ${days === 1 ? 'day' : 'days'} left`

  return (
    <span className="text-xs font-medium" style={{ color: colour }}>
      {label}
    </span>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function LoadError({ title, detail }: { readonly title: string; readonly detail: string }) {
  return (
    <div
      role="alert"
      className="card mt-6 border-l-4 p-4"
      style={{ borderLeftColor: 'var(--color-severity-critical)' }}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <AlertTriangle
          size={16}
          strokeWidth={2}
          style={{ color: 'var(--color-severity-critical)' }}
        />
        {title}
      </p>
      <p className="mt-1 text-sm text-ink-600">{detail}</p>
    </div>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
        <Inbox size={20} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 font-semibold uppercase tracking-wide">{children}</th>
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 align-top ${className ?? ''}`}>{children}</td>
}
