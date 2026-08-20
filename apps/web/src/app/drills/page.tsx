import Link from 'next/link'
import {
  AlertTriangle,
  ArrowLeft,
  CalendarCheck,
  ClipboardList,
  Flame,
  MapPin,
  Plus,
  Siren,
  Users,
  type LucideIcon,
} from 'lucide-react'
import {
  CadenceBadge,
  EvacuationTime,
  FiledOutcomeBadge,
  OutcomeBadge,
  ScheduleBadge,
  ScoreBadge,
} from '@/components/drill-badges'
import { getPrincipal } from '@/server/session'
import { listDrills, type DrillProgramme } from '@/server/drills'
import { DRILL_CADENCE_RANK, DRILL_DUE_SOON_DAYS, formatDuration } from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The drill programme.
//
// ── Compliance first, records second ─────────────────────────────────────────
//
// The question this page answers is "which of my sites has not rehearsed its
// evacuation recently enough". That is a question about the GAPS between records, not
// about the records, so the cadence table comes first and the drill list comes after
// it.
//
// A list of drills alone cannot answer it. A site with two years of diligent fire
// drills and no spill drill at all has nothing on the list to show the absence — the
// missing drill is invisible precisely because it does not exist. So the cadence
// section iterates the SITES and the required scenarios, and a site with no records
// gets a full set of "never drilled" rows.
//
// Within the record list, failures sort above missed drills: a missed drill is work
// not done, a failed drill is work done that showed the plan does not work, and that
// is the row somebody has to read today.
// ─────────────────────────────────────────────────────────────────────────────

export default async function DrillsPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the drill programme at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="btn-ghost">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let programme: DrillProgramme | null = null
  let loadError: string | null = null
  try {
    programme = await listDrills(principal)
  } catch (error) {
    // Reported, not thrown into a blank error page: "no drills have been run" and
    // "the programme is unreachable" call for entirely different actions, and a safety
    // officer needs to know which one they are looking at.
    loadError = error instanceof Error ? error.message : 'Could not load the drill programme'
  }

  const rows = programme?.rows ?? []
  const stats = programme?.stats
  const cadence = programme?.cadence ?? []

  // Worst site first. A compliance table sorted by site code is a filing cabinet.
  const cadenceRows = [...cadence].sort(
    (a, b) => DRILL_CADENCE_RANK[a.worst] - DRILL_CADENCE_RANK[b.worst],
  )
  const siteLabel = new Map(
    (programme?.sites ?? []).map((s) => [s.siteId, `${s.code} — ${s.name}`]),
  )
  const findings = cadence.filter((c) => c.worst === 'never_drilled' || c.worst === 'overdue').length

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-600">
            <Siren size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Mock Drills</h1>
            <p className="mt-1 text-sm text-ink-600">
              {stats
                ? `${stats.total} ${stats.total === 1 ? 'record' : 'records'} across ${cadence.length} ${
                    cadence.length === 1 ? 'site' : 'sites'
                  } you can reach`
                : 'Evacuation drills, muster times and debriefs'}
              {findings > 0 && ` · ${findings} ${findings === 1 ? 'site' : 'sites'} with a finding`}
            </p>
          </div>
        </div>
        {/* Hidden when the caller may not author anywhere. Presentation only —
            createDrill still decides. */}
        {programme?.canCreate && (
          <Link href="/drills/new" className="btn-primary">
            <Plus size={15} aria-hidden />
            Schedule a drill
          </Link>
        )}
      </header>

      {loadError && (
        <div
          role="alert"
          className="clay-inset mt-6 flex items-start gap-3 p-4"
          style={{ borderLeft: '3px solid var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={18}
            className="mt-0.5 shrink-0 text-[var(--color-severity-critical)]"
            aria-hidden
          />
          <div>
            <p className="text-sm font-semibold text-ink-900">Could not load the drill programme</p>
            <p className="mt-1 text-sm text-ink-600">{loadError}</p>
            <p className="mt-1 text-xs text-ink-600">
              If the Firestore emulator is not running, start it with <code>npm run emulators</code>
              , then seed with <code>npm run seed</code>.
            </p>
          </div>
        </div>
      )}

      {!loadError && cadence.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there is no drill programme to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {cadence.length > 0 && (
        <section className="mt-8" aria-labelledby="cadence">
          <SectionHeading id="cadence" icon={CalendarCheck}>
            Compliance by site
          </SectionHeading>
          <p className="mt-1 text-xs text-ink-600">
            Worked out from each site’s own local date, so it cannot go stale. “Never drilled” is
            not the same as “no data” — it means the site has never demonstrated it can get people
            out, which is why it sorts above overdue. Warning starts {DRILL_DUE_SOON_DAYS} days
            before the interval runs out.
          </p>
          <div className="card mt-3 overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm">
              <caption className="sr-only">
                Drill cadence per site and scenario, worst first. Each row states its state in
                words.
              </caption>
              <thead className="bg-clay-100 text-left text-ink-700">
                <tr>
                  <Th>Site</Th>
                  <Th>Scenario</Th>
                  <Th>Cadence</Th>
                </tr>
              </thead>
              <tbody>
                {cadenceRows.flatMap((site, siteIndex) =>
                  site.byType.map((row, i) => (
                    <tr
                      key={`${site.siteId}:${row.drillType}`}
                      className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                      /* Staggered per SITE rather than per row, so the grouping the
                         table draws with a single site name is the same grouping the
                         entrance reads as. Capped at eight steps. */
                      style={{
                        animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(siteIndex, 8) * 40}ms both`,
                      }}
                    >
                      <Td>
                        {i === 0 ? (
                          <>
                            <span className="flex items-center gap-2 font-semibold text-ink-900">
                              <MapPin size={15} className="shrink-0 text-ink-500" aria-hidden />
                              {siteLabel.get(site.siteId) ?? site.siteId}
                            </span>
                            <span className="mt-0.5 block text-xs text-ink-600">
                              worst: {site.worst.replace(/_/g, ' ')}
                            </span>
                          </>
                        ) : (
                          // The site name is written once per group. The row is still
                          // reachable by screen reader through the scenario and cadence
                          // cells, and repeating the name on every row makes the
                          // grouping impossible to see.
                          <span className="sr-only">{siteLabel.get(site.siteId) ?? site.siteId}</span>
                        )}
                      </Td>
                      <Td>
                        <span className="flex items-center gap-2">
                          <Flame size={15} className="shrink-0 text-ink-500" aria-hidden />
                          {row.drillType}
                        </span>
                      </Td>
                      <Td>
                        <CadenceBadge cadence={row.cadence} />
                      </Td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
          {cadenceRows.length > 0 && cadenceRows.every((s) => s.byType.length === 0) && (
            <p className="clay-inset mt-3 p-4 text-sm text-ink-600">
              This organization’s drill schema offers no scenario that ends at an assembly point, so
              no cadence applies. Add one in Organization Settings to hold sites to a drill
              interval.
            </p>
          )}
        </section>
      )}

      {stats && stats.total > 0 && (
        <>
          <section className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile label="Passed" value={stats.byOutcome.pass} hint="from the measurements" />
            <Tile label="Failed" value={stats.byOutcome.fail} hint="from the measurements" />
            {/* The filed grades, beside the derived ones rather than instead of them.
                A programme where the two columns disagree is the finding: it means
                drills are being graded on something other than what was measured. */}
            <Tile
              label="Filed as Fail"
              value={stats.byRecordedOutcome['Fail'] ?? 0}
              hint={`${stats.byRecordedOutcome['Pass with actions'] ?? 0} filed with actions`}
            />
            <Tile label="Missed" value={stats.bySchedule.overdue} />
            <Tile
              label="Mean time to clear"
              value={formatDuration(stats.meanEvacuationSeconds)}
              hint={
                stats.meanEvacuationSeconds === null
                  ? 'nothing timed yet'
                  : 'conducted drills only'
              }
            />
            <Tile
              label="Mean protocol score"
              value={stats.meanScore === null ? '—' : `${stats.meanScore}%`}
              hint={stats.meanScore === null ? 'nothing scored yet' : 'conducted drills only'}
            />
          </section>

          <section className="mt-8">
            <SectionHeading icon={ClipboardList}>Records</SectionHeading>
            <p className="mt-1 text-xs text-ink-600">
              Failed drills first, then missed ones. <strong>Result</strong> is worked out from the
              measurements and is not typed in; <strong>Filed as</strong> is the grade the site
              entered. They are kept as separate columns because they can disagree, and a drill
              filed as a pass whose measurements failed is the row worth opening.
            </p>
            <div className="card mt-3 overflow-x-auto">
              <table className="w-full min-w-[74rem] text-sm">
                <thead className="bg-clay-100 text-left text-ink-700">
                  <tr>
                    <Th>Reference</Th>
                    <Th>Scenario</Th>
                    <Th>Site</Th>
                    <Th>Dates</Th>
                    <Th>Time to clear</Th>
                    <Th>Accounted for</Th>
                    <Th>Result</Th>
                    <Th>Filed as</Th>
                    <Th>
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ summary, siteCode, siteName, editable }, index) => (
                    <tr
                      key={summary.id}
                      className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                      /* Capped at eight steps — the programme accumulates a record per
                         drill per site per year, and a stagger over all of them would
                         still be running when the reader has scrolled past. */
                      style={{
                        animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
                      }}
                    >
                      <Td>
                        <span className="flex items-center gap-2">
                          {/* A real emergency is not a drill, and the leading glyph says
                              so before the caption underneath does. */}
                          {summary.eventType === 'Real Emergency' ? (
                            <Flame
                              size={15}
                              className="shrink-0 text-[var(--color-severity-high)]"
                              aria-hidden
                            />
                          ) : (
                            <Siren size={15} className="shrink-0 text-ink-500" aria-hidden />
                          )}
                          <span className="font-mono text-xs">{summary.ref}</span>
                        </span>
                        {summary.eventType === 'Real Emergency' && (
                          <span
                            className="mt-1 block text-[11px] font-semibold uppercase tracking-wide"
                            style={{ color: 'var(--color-severity-high)' }}
                          >
                            Real emergency
                          </span>
                        )}
                      </Td>
                      <Td>{summary.drillType}</Td>
                      <Td>
                        <span className="font-mono text-xs">{siteCode}</span>
                        <span className="mt-0.5 block text-xs text-ink-600">{siteName}</span>
                      </Td>
                      <Td>
                        <ScheduleBadge schedule={summary.schedule} />
                        <span className="mt-1 block font-mono text-[11px] tabular-nums text-ink-600">
                          {summary.conductedDate ?? summary.plannedDate ?? '—'}
                          {/* The slip is worth stating: a drill run four months after
                              it was planned satisfies the cadence and still says
                              something about how the programme is run. */}
                          {summary.slippedDays !== null && summary.slippedDays !== 0 && (
                            <> · {summary.slippedDays > 0 ? '+' : ''}{summary.slippedDays}d</>
                          )}
                        </span>
                      </Td>
                      <Td>
                        <EvacuationTime
                          seconds={summary.evacuationSeconds}
                          target={summary.targetSeconds}
                        />
                      </Td>
                      <Td>
                        <HeadcountCell variance={summary.headcountVariance} />
                      </Td>
                      <Td>
                        <OutcomeBadge outcome={summary.outcome} />
                      </Td>
                      <Td>
                        <FiledOutcomeBadge
                          outcome={summary.recordedOutcome}
                          /* Only one direction is worth flagging. A drill filed as a
                             failure whose measurements passed is a site being harder
                             on itself than the numbers require, which needs no
                             warning; a pass over failed measurements is the case the
                             derived outcome exists to surface. */
                          disagrees={
                            summary.outcome.outcome === 'fail' &&
                            summary.recordedOutcome.startsWith('Pass')
                          }
                        />
                        <span className="mt-1 block">
                          <ScoreBadge score={summary.score} />
                        </span>
                      </Td>
                      <Td>
                        {/* Per row, because a Region Admin sees drills they can edit
                            beside ones they cannot — an entity grant crossing into
                            another region, for instance. */}
                        <Link
                          href={`/drills/${encodeURIComponent(summary.id)}/edit`}
                          className="btn-ghost px-3 py-1.5 text-xs"
                        >
                          {editable ? 'Open' : 'View'}
                        </Link>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {!loadError && cadence.length > 0 && rows.length === 0 && (
        <div className="mt-8">
          <Empty
            title="No drill records yet"
            body="Schedule a drill and it appears here with a planned date. Fill in the time to clear, the headcounts and the outcome once it has happened — the result column is worked out from the measurements, and the filed grade is the one you enter."
          />
        </div>
      )}
    </Shell>
  )
}

/**
 * The headcount reconciliation, in the words that say what it means.
 *
 * A bare variance of "-4" is a number nobody reads correctly at a glance. "4 not
 * accounted for" is the finding, and an excess is stated separately because it is a
 * different finding — the register was wrong, not the sweep.
 */
function HeadcountCell({ variance }: { readonly variance: number | null }) {
  if (variance === null) {
    return <span className="text-xs text-ink-600">not counted</span>
  }
  if (variance === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--color-severity-low)' }}>
        <Users size={13} aria-hidden />
        all
      </span>
    )
  }
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs"
      style={{ color: 'var(--color-severity-critical)' }}
    >
      <Users size={13} aria-hidden />
      {variance < 0 ? `${Math.abs(variance)} missing` : `${variance} unregistered`}
    </span>
  )
}

function SectionHeading({
  id,
  icon: Icon,
  children,
}: {
  readonly id?: string | undefined
  readonly icon: LucideIcon
  readonly children: React.ReactNode
}) {
  return (
    <h2
      id={id}
      className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-600"
    >
      <Icon size={15} className="shrink-0 text-ink-500" />
      {children}
    </h2>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} aria-hidden />
          WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-amber-50 text-amber-600">
        <Siren size={22} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Tile({
  label,
  value,
  hint,
}: {
  label: string
  value: number | string
  hint?: string | undefined
}) {
  return (
    <div className="clay-inset p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p>
      <p className="mt-1 font-mono text-lg text-ink-900">{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-ink-600">{hint}</p>}
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 text-xs font-semibold uppercase tracking-wide">{children}</th>
}
function Td({ children }: { children: React.ReactNode }) {
  return <td className="px-3 py-3 align-top">{children}</td>
}
