import Link from 'next/link'
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Cctv,
  HardDrive,
  Plus,
  Router,
  ServerCrash,
  VideoOff,
  type LucideIcon,
} from 'lucide-react'
import { CameraHealthBadges, CheckDueBadge, CheckDueClock } from '@/components/cctv-badges'
import { getPrincipal } from '@/server/session'
import { listCameras } from '@/server/cctv'
import {
  CHECK_DUE_LABELS,
  CHECK_DUE_LEVELS,
  CHECK_DUE_SOON_DAYS,
  cameraEstateSummary,
  cameraHealthList,
  cameraTarget,
  canCreateCamera,
  canUpdateCamera,
  checkDueState,
  presumedDvrOutages,
  presumedSiteOutages,
  type Camera,
  type CameraHealth,
  type CheckDueLevel,
} from '@weehs/domain'
import type { Principal, Site } from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// The camera register.
//
// ── What this page is for ────────────────────────────────────────────────────
//
// Two questions, in this order: what is not watching anything, and what has not
// been checked. So the summary at the head answers the first and the table sorts by
// the second, worst first — an operator should not have to scroll four hundred
// working cameras to find the six that are dark.
//
// ── The banner that justifies the module ─────────────────────────────────────
//
// Recorder outages are called out ABOVE the camera list, not left to be inferred
// from twelve red rows. Twelve dark cameras on one recorder is one job. The
// reference module's header states the failure this prevents: "a naive count of
// cameras not responding reports one failed switch as forty failed cameras. That
// number then drives a technician visit per camera, and the actual fault stays
// unfixed."
// ─────────────────────────────────────────────────────────────────────────────

export default async function CctvPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the cameras at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="btn-ghost">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  let cameras: readonly Camera[] = []
  let sites: readonly Site[] = []
  let today: Readonly<Record<string, string>> = {}
  let loadError: string | null = null

  try {
    const listing = await listCameras(principal)
    cameras = listing.cameras
    sites = listing.sites
    today = listing.today
  } catch (error) {
    // Reported, not thrown into a blank error page: "the register is empty" and
    // "the register is unreachable" call for entirely different actions.
    loadError = error instanceof Error ? error.message : 'Could not load the camera register'
  }

  const siteName = new Map(sites.map((s) => [s.siteId, `${s.code} — ${s.name}`]))
  /** UTC only if a site has somehow gone missing from the register. */
  const dateAt = (siteId: string) => today[siteId] ?? new Date().toISOString().slice(0, 10)

  // Health is computed over the WHOLE accessible estate before anything is grouped,
  // because the recorder inference spans cameras: narrowing first would let a
  // recorder whose cameras fell either side of a grouping read as several
  // independent faults. Same ordering rule the reference states for its cascade.
  const healths = cameraHealthList(cameras)
  const outages = presumedDvrOutages(cameras)
  const siteOutages = presumedSiteOutages(cameras)
  const summary = cameraEstateSummary(healths, outages)
  const healthByName = new Map(healths.map((h) => [h.name, h]))
  const siteLabel = (siteId: string) => siteName.get(siteId) ?? siteId

  const dueCounts = summariseDue(cameras, dateAt)
  const canCreate = sites.some((site) => canCreateCamera(principal, targetOf(site)))

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
            <Cctv size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">CCTV Management</h1>
            <p className="mt-1 text-sm text-ink-600">
              {cameras.length} {cameras.length === 1 ? 'camera' : 'cameras'} across {sites.length}{' '}
              {sites.length === 1 ? 'site' : 'sites'} you can reach
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/cctv/requests" className="btn-ghost">
            <VideoOff size={15} aria-hidden />
            Footage requests
          </Link>
          {canCreate && (
            <Link href="/cctv/new" className="btn-primary">
              <Plus size={15} aria-hidden />
              Add camera
            </Link>
          )}
        </div>
      </header>

      {loadError && <LoadError message={loadError} />}

      {!loadError && sites.length === 0 && (
        <div className="mt-6">
          <Empty
            title="No sites in reach"
            body="Your roles do not cover any site, so there are no cameras to show. Ask an administrator for a role at the site you look after."
          />
        </div>
      )}

      {!loadError && sites.length > 0 && cameras.length === 0 && (
        <div className="mt-6">
          <Empty
            title="Nothing on the register yet"
            body="Add the cameras at your sites. Each one needs to say what it covers, which recorder it records to, and how long its footage is kept — a camera without those cannot be found when someone needs what it saw."
          />
        </div>
      )}

      {cameras.length > 0 && (
        <>
          {(siteOutages.length > 0 || outages.length > 0) && (
            /* The one panel on the page that is raised rather than recessed: it is the
               finding the module exists to surface, and it has to out-rank the summary
               tiles sitting under it.

               Site networks are listed FIRST and DVRs second, because that is the
               order somebody should look in: a switch outage takes every recorder
               under it with it, and fixing a DVR below one is work on a device that
               is not broken. Same precedence the cause vocabulary carries. */
            <section
              className="card mt-6 p-5"
              style={{ borderLeft: '3px solid var(--color-severity-critical)' }}
              aria-labelledby="outages"
            >
              <h2
                id="outages"
                className="flex items-center gap-2 text-sm font-semibold text-ink-900"
              >
                <ServerCrash
                  size={16}
                  className="shrink-0 text-[var(--color-severity-critical)]"
                  aria-hidden
                />
                {siteOutages.length + outages.length} upstream{' '}
                {siteOutages.length + outages.length === 1 ? 'fault' : 'faults'} presumed
              </h2>
              <p className="mt-1 text-sm text-ink-600">
                Cameras that went dark together share a cause. Check the device below before
                booking a visit per camera — and start at the top of this list, because a site
                network takes every recorder under it down with it.
              </p>
              <ul className="mt-3 space-y-1.5 text-sm">
                {siteOutages.map((outage, index) => (
                  <li
                    key={`site:${outage.siteId}`}
                    className="flex flex-wrap items-center gap-2"
                    style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
                  >
                    <Router size={15} className="shrink-0 text-ink-500" aria-hidden />
                    <span>{siteLabel(outage.siteId)}</span>
                    <span className="text-ink-600">
                      — the site network, {outage.dvrs} recorders and {outage.cameras} cameras dark
                      together
                    </span>
                  </li>
                ))}
                {outages.map((outage, index) => (
                  <li
                    key={`dvr:${outage.dvrId}`}
                    className="flex flex-wrap items-center gap-2"
                    style={{
                      animation: `fadeInUp 300ms var(--ease-emil) ${
                        (siteOutages.length + index) * 40
                      }ms both`,
                    }}
                  >
                    <HardDrive size={15} className="shrink-0 text-ink-500" aria-hidden />
                    <span className="font-mono text-xs">{outage.dvrId}</span>
                    <span className="text-ink-600">
                      — {outage.cameras} {outage.cameras === 1 ? 'camera' : 'cameras'} dark
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="mt-6" aria-labelledby="estate">
            <SectionHeading id="estate" icon={Activity}>
              Estate
            </SectionHeading>
            <ul className="mt-3 flex flex-wrap gap-2">
              <Stat label="streaming" value={`${summary.online} of ${summary.total}`} />
              <Stat label="uptime" value={`${summary.uptime}% · ${summary.band.label}`} />
              {/* Each of the next three is invisible in an uptime figure, which is
                  exactly why they are on the same line as it. */}
              <Stat label="not recording" value={summary.notRecording} />
              <Stat label="picture faults" value={summary.impaired} />
              <Stat label="usable as evidence" value={summary.evidential} />
              {summary.orphans > 0 && <Stat label="no recorder set" value={summary.orphans} />}
            </ul>
          </section>

          <section className="mt-6" aria-labelledby="checks">
            <SectionHeading id="checks" icon={CalendarClock}>
              Health checks
            </SectionHeading>
            <ul className="mt-3 flex flex-wrap gap-2">
              {CHECK_DUE_LEVELS.map((level) => (
                <li key={level}>
                  <CheckDueBadge level={level}>
                    {dueCounts[level]} {CHECK_DUE_LABELS[level].toLowerCase()}
                  </CheckDueBadge>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-600">
              “Due soon” means within {CHECK_DUE_SOON_DAYS} days of the camera’s own interval,
              counting today. “Never checked” is not the same as compliant — nobody has established
              anything about that camera.
            </p>
          </section>

          <CameraTable
            principal={principal}
            cameras={cameras}
            healthByName={healthByName}
            siteName={siteName}
            dateAt={dateAt}
          />
        </>
      )}
    </Shell>
  )
}

const targetOf = (site: Site) => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

/**
 * Check-due counts, each camera judged against its OWN site's date.
 *
 * Not one date for the whole listing: an estate spans timezones, and using the
 * server's date would misjudge the overdue boundary for every site except its own.
 */
function summariseDue(
  cameras: readonly Camera[],
  dateAt: (siteId: string) => string,
): Readonly<Record<CheckDueLevel, number>> {
  const counts: Record<CheckDueLevel, number> = { overdue: 0, due_soon: 0, unknown: 0, ok: 0 }
  for (const camera of cameras) {
    counts[checkDueState(camera, dateAt(camera.siteId)).level] += 1
  }
  return counts
}

function CameraTable({
  principal,
  cameras,
  healthByName,
  siteName,
  dateAt,
}: {
  readonly principal: Principal
  readonly cameras: readonly Camera[]
  readonly healthByName: Map<string, CameraHealth>
  readonly siteName: Map<string, string>
  readonly dateAt: (siteId: string) => string
}) {
  // Dark cameras first, then by how overdue the check is, then by name.
  //
  // Sorted here with the domain's own ranks rather than with
  // sortCamerasByCheckUrgency, because that helper takes ONE date and this table can
  // hold cameras in several timezones — each row has to be judged against its own
  // site's date. The name tie-break is what stops the order shifting between
  // renders.
  const rows = cameras
    .map((camera) => ({ camera, today: dateAt(camera.siteId) }))
    .sort((a, b) => {
      const aDark = healthByName.get(a.camera.name)?.working === false ? 0 : 1
      const bDark = healthByName.get(b.camera.name)?.working === false ? 0 : 1
      if (aDark !== bDark) return aDark - bDark
      const aDue = checkDueState(a.camera, a.today)
      const bDue = checkDueState(b.camera, b.today)
      const rank = DUE_ORDER.indexOf(aDue.level) - DUE_ORDER.indexOf(bDue.level)
      return rank !== 0 ? rank : a.camera.name.localeCompare(b.camera.name)
    })

  return (
    <section className="mt-8">
      <SectionHeading icon={Cctv}>
        Cameras <span className="font-mono normal-case">({cameras.length})</span>
      </SectionHeading>
      {/* Wide tables scroll inside their own container so the page body never
          scrolls horizontally on a phone. */}
      <div className="card mt-3 overflow-x-auto">
        <table className="w-full min-w-[60rem] text-sm">
          <caption className="sr-only">
            Cameras, dark ones first and then by overdue check. Each row states its state in words.
          </caption>
          <thead className="bg-clay-100 text-left text-ink-700">
            <tr>
              <Th>Camera</Th>
              <Th>Site</Th>
              <Th>Location</Th>
              <Th>DVR</Th>
              <Th>Health</Th>
              <Th>Next check</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ camera, today }, index) => {
              const health = healthByName.get(camera.name)
              const due = checkDueState(camera, today)
              const dark = health?.working === false
              const editable = canUpdateCamera(
                principal,
                cameraTarget(camera),
                cameraTarget(camera),
              )
              return (
                <tr
                  key={camera.id}
                  className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                  /* Capped at eight steps. A register can hold four hundred cameras,
                     and 40ms each would take sixteen seconds to finish appearing —
                     the stagger is a cue that the list arrived, not a queue. */
                  style={{
                    animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
                  }}
                >
                  <Td>
                    <span className="flex items-center gap-2">
                      {/* The leading glyph doubles as the dark/working channel, beside
                          the badge below rather than instead of it. */}
                      {dark ? (
                        <VideoOff
                          size={16}
                          className="shrink-0 text-[var(--color-severity-critical)]"
                          aria-hidden
                        />
                      ) : (
                        <Cctv size={16} className="shrink-0 text-ink-500" aria-hidden />
                      )}
                      <span className="font-mono text-xs">{camera.name}</span>
                    </span>
                    <span className="mt-1 block text-xs text-ink-600">{camera.cameraType}</span>
                    {/* No status chip here. The Health column already carries the
                        reported status and what it is blamed on, which is the
                        reference's single StatusChip; a second badge repeating the
                        raw value would disagree with it on exactly the rows that
                        matter — a camera reporting `offline` under a dead switch. */}
                  </Td>
                  <Td>{siteName.get(camera.siteId) ?? camera.siteId}</Td>
                  <Td>{camera.location || '—'}</Td>
                  <Td>
                    <span className="font-mono text-xs">{camera.dvrId || '—'}</span>
                    <span className="mt-1 block text-xs text-ink-600">
                      keeps {camera.retentionDays} days
                    </span>
                  </Td>
                  <Td>{health ? <CameraHealthBadges health={health} /> : '—'}</Td>
                  <Td>
                    <CheckDueClock state={due} />
                  </Td>
                  <Td>
                    {/* Per row, because a Region Admin sees cameras they can edit
                        beside ones they cannot — an entity grant crossing into
                        another region, for instance. One blanket check would be wrong
                        for exactly the users the scope model exists for. */}
                    <Link
                      href={`/cctv/${encodeURIComponent(camera.name)}/edit`}
                      className="btn-ghost px-3 py-1.5 text-xs"
                    >
                      {editable ? 'Open' : 'View'}
                    </Link>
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

/** Worst first. Mirrors DUE_LEVEL_RANK, which is not re-exported by key order. */
const DUE_ORDER: readonly CheckDueLevel[] = ['overdue', 'due_soon', 'unknown', 'ok']

function Stat({ label, value }: { readonly label: string; readonly value: string | number }) {
  return (
    <li className="clay-inset px-3.5 py-2 text-xs">
      <span className="font-semibold tabular-nums text-ink-900">{value}</span>{' '}
      <span className="text-ink-600">{label}</span>
    </li>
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

/**
 * The register could not be read.
 *
 * Kept visually distinct from an empty register — recessed, with a severity edge —
 * because "there are no cameras" and "nobody can tell you whether there are cameras"
 * are different facts about the estate.
 */
function LoadError({ message }: { readonly message: string }) {
  return (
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
        <p className="text-sm font-semibold text-ink-900">Could not load the camera register</p>
        <p className="mt-1 text-sm text-ink-600">{message}</p>
        <p className="mt-1 text-xs text-ink-600">
          If the Firestore emulator is not running, start it with <code>npm run emulators</code>,
          then seed with <code>npm run seed</code>.
        </p>
      </div>
    </div>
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
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-sky-50 text-sky-600">
        <Cctv size={22} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-3 py-2.5 text-xs font-semibold uppercase tracking-wide">{children}</th>
}
function Td({ children }: { children: React.ReactNode }) {
  return <td className="px-3 py-3 align-top">{children}</td>
}
