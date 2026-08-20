import Link from 'next/link'
import { ReviewPill, RiskBandPair } from '@/components/risk-band-badge'
import { getPrincipal } from '@/server/session'
import { listRiskAssessments, type RiskRegister } from '@/server/risk'
import { RISK_BANDS } from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The hazard register.
//
// Two things this list does that a generic table would not:
//
//   · It shows INHERENT and RESIDUAL side by side. Neither means much alone —
//     Critical→Medium is a controlled hazard, Medium→Medium is an uncontrolled one,
//     and a register showing only the residual band makes them look identical.
//   · It is ordered worst-first, not by reference. Sorted by reference it is a
//     filing cabinet; sorted by residual risk it is a work list.
//
// Every band is shown as a WORD as well as a colour — see risk-band-badge.tsx for
// why that is load-bearing here rather than decorative.
// ─────────────────────────────────────────────────────────────────────────────

export default async function RiskPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the risk assessments your roles give you access to."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let register: RiskRegister | null = null
  let loadError: string | null = null
  try {
    register = await listRiskAssessments(principal)
  } catch (error) {
    // Reported, not thrown into a blank error page: "the register is empty" and
    // "the register is unreachable" call for entirely different actions, and a
    // safety officer needs to know which one they are looking at.
    loadError = error instanceof Error ? error.message : 'Could not load the risk register'
  }

  const stats = register?.stats
  const rows = register?.rows ?? []

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Risk Assessment</h1>
          <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
            {stats
              ? `${stats.total} ${stats.total === 1 ? 'assessment' : 'assessments'} you can reach`
              : 'Hazard identification and risk assessment'}
            {stats && stats.reviewsOverdue > 0 && ` · ${stats.reviewsOverdue} review overdue`}
          </p>
        </div>
        {/* Hidden when the caller may not author anywhere — which for a Site Admin
            is always. Presentation only: createRiskAssessment still decides. */}
        {register?.canCreate && (
          <Link
            href="/risk/new"
            className="rounded-md bg-[var(--color-ink)] px-3 py-1.5 text-sm font-medium text-[var(--color-surface)]"
          >
            New assessment
          </Link>
        )}
      </header>

      {register && !register.canCreate && rows.length > 0 && (
        <p className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-xs text-[var(--color-ink-muted)]">
          You have read and export access to this register. Authoring a risk assessment is limited
          to Admins and to the Region or Entity Admin whose scope contains the site — the residual
          score decides which control regime a site must operate, so it is not set at the site.
        </p>
      )}

      {loadError && (
        <div className="mt-6 rounded-lg border border-[var(--color-severity-critical)] bg-[var(--color-surface-muted)] p-3">
          <p className="text-sm font-medium">Could not load the risk register</p>
          <p className="mt-1 text-sm text-[var(--color-ink-muted)]">{loadError}</p>
          <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
            If the Firestore emulator is not running, start it with <code>npm run emulators</code>,
            then seed with <code>npm run seed</code>.
          </p>
        </div>
      )}

      {!loadError && rows.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No risk assessments yet"
            body="A risk assessment records one hazard for one activity, with the likelihood and severity before and after controls."
          />
        </div>
      )}

      {stats && rows.length > 0 && (
        <>
          <section className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {RISK_BANDS.map((band) => (
              <Tile key={band} label={`${band} residual`} value={stats.byResidualBand[band]} />
            ))}
          </section>

          <section className="mt-3 grid gap-3 sm:grid-cols-3">
            <Tile label="Reviews overdue" value={stats.reviewsOverdue} />
            <Tile label="Reviews due soon" value={stats.reviewsDueSoon} />
            <Tile label="No review set" value={stats.reviewsNotScheduled} />
          </section>

          <section className="mt-8">
            <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--color-ink-muted)]">
              Register
            </h2>
            <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
              Highest residual risk first. Review status is worked out from each site’s local date,
              so it cannot go stale.
            </p>
            {/* Wide tables scroll inside their own container so the page body never
                scrolls horizontally on a phone. */}
            <div className="mt-3 overflow-x-auto rounded-lg border border-[var(--color-border)]">
              <table className="w-full min-w-[60rem] text-sm">
                <thead className="bg-[var(--color-surface-muted)] text-left">
                  <tr>
                    <Th>Reference</Th>
                    <Th>Activity &amp; hazard</Th>
                    <Th>Site</Th>
                    <Th>Category</Th>
                    <Th>Inherent → residual</Th>
                    <Th>Review</Th>
                    <Th>
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ summary, siteCode, siteName, editable }) => (
                    <tr key={summary.id} className="border-t border-[var(--color-border)]">
                      <Td>
                        <span className="font-mono text-xs">{summary.ref}</span>
                      </Td>
                      <Td>
                        <span className="font-medium">{summary.activity}</span>
                        <span className="mt-0.5 block max-w-[28rem] text-xs text-[var(--color-ink-muted)]">
                          {summary.hazard}
                        </span>
                      </Td>
                      <Td>
                        <span className="font-mono text-xs">{siteCode}</span>
                        <span className="mt-0.5 block text-xs text-[var(--color-ink-muted)]">
                          {siteName}
                        </span>
                      </Td>
                      <Td>{summary.hazardCategory}</Td>
                      <Td>
                        <RiskBandPair
                          inherent={summary.inherent}
                          residual={summary.residual}
                          reduction={summary.reduction}
                        />
                      </Td>
                      <Td>
                        <ReviewPill
                          state={summary.review}
                          dueDate={summary.reviewDueDate}
                          inDays={summary.reviewInDays}
                        />
                      </Td>
                      <Td>
                        {editable ? (
                          <Link
                            href={`/risk/${summary.id}/edit`}
                            className="text-sm underline decoration-dotted"
                          >
                            Edit
                          </Link>
                        ) : (
                          <span className="text-sm text-[var(--color-ink-muted)]">View only</span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link href="/" className="text-[var(--color-ink-muted)] hover:underline">
          ← WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-lg border border-dashed border-[var(--color-border)] p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-[var(--color-ink-muted)]">{body}</p>
    </div>
  )
}

function Tile({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)] p-3">
      <p className="text-xs uppercase tracking-wide text-[var(--color-ink-muted)]">{label}</p>
      <p className="mt-1 font-mono text-lg">{value}</p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2 font-medium">{children}</th>
}
function Td({ children }: { children: React.ReactNode }) {
  return <td className="px-3 py-2 align-top">{children}</td>
}
