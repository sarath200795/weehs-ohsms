import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  ArrowLeft,
  Cctv,
  ClipboardCheck,
  ClipboardList,
  Eye,
  HardDrive,
  Lock,
  Pencil,
  TriangleAlert,
  Video,
  type LucideIcon,
} from 'lucide-react'
import { CameraForm } from '@/components/cctv-form'
import {
  CameraDefectsForm,
  HealthCheckForm,
  type DefectOption,
} from '@/components/cctv-health-check-form'
import {
  CameraHealthBadges,
  CameraStatusBadge,
  CheckDueClock,
  RecordingBadge,
} from '@/components/cctv-badges'
import { getPrincipal } from '@/server/session'
import { CameraNotFound, cctvSites, getCamera, getCctvSchema, todayAtSite } from '@/server/cctv'
import {
  recordHealthCheckAction,
  setCameraDefectsAction,
  updateCameraAction,
} from '../../actions'
import {
  CHECK_NOTE_MAX,
  REPORTABLE_CAMERA_DEFECTS,
  cameraDefectDefinition,
  cameraHealth,
  cameraTarget,
  canCreateCamera,
  canRecordHealthCheck,
  canReportCameraDefects,
  canRequestFootage,
  canUpdateCamera,
  checkDueState,
  checksNewestFirst,
  type Camera,
} from '@weehs/domain'

export const dynamic = 'force-dynamic'

// ─────────────────────────────────────────────────────────────────────────────
// One camera: what it covers, whether it is watching, and its check history.
//
// The check log is shown in full and cannot be edited from here. A history that can
// be rewritten is not evidence that an area was covered — and "was the loading bay
// covered on the 4th" is the question this register exists to answer.
//
// ── The health badge on this page is deliberately less certain ────────────────
//
// The outage inference needs the whole estate to work: it asks whether EVERY camera
// on a DVR — or at a site — is dark. From one camera's page neither can be
// established, so this page reports the camera's own state and points at the
// register for the cascade rather than guessing. A camera shown here as "Offline ·
// Device fault" may well be one of a dozen under a dead switch; the register is
// where that is visible.
//
// ── Two ways to change what is standing against a camera ─────────────────────
//
// "Record a check" is a round somebody walked, on a day. "Faults standing now" is a
// correction between rounds. The reference split them the same way, into an
// add/edit modal and a separate Defects modal, and the split matters: merging them
// would mean the only way to clear a fault a contractor fixed was to claim you had
// been out to look at the camera.
// ─────────────────────────────────────────────────────────────────────────────

export default async function CameraDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const name = decodeURIComponent(id)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let camera: Camera
  try {
    // getCamera answers NotFound rather than Forbidden for a camera the caller may
    // not read. Confirming that CAM-014 exists to someone with no access leaks the
    // shape of another site's estate — which for a camera register is a map of where
    // the blind spots are.
    camera = await getCamera(principal, name)
  } catch (error) {
    if (error instanceof CameraNotFound) notFound()
    throw error
  }

  const [sites, schema] = await Promise.all([cctvSites(principal), getCctvSchema(principal)])

  const target = cameraTarget(camera)
  const editable = canUpdateCamera(principal, target, target)
  const canCheck = canRecordHealthCheck(principal, target)
  const canRaiseDefects = canReportCameraDefects(principal, target)
  const canRequest = canRequestFootage(principal, target)

  const site = sites.find((s) => s.siteId === camera.siteId)
  const today = site ? todayAtSite(site) : new Date().toISOString().slice(0, 10)

  // No outage set is passed: see the note in the header for why this page cannot
  // establish one. The camera's own status and observed faults are still exact.
  const health = cameraHealth(camera)
  const due = checkDueState(camera, today)

  // Only sites this caller could place the camera at. Narrower than "sites I can
  // see", and it always includes the camera's current site so an edit that does not
  // move it is always possible.
  const placeable = sites.filter(
    (s) =>
      s.siteId === camera.siteId ||
      canCreateCamera(principal, { siteId: s.siteId, region: s.region, entity: s.entity }),
  )

  // REPORTABLE, not every defect: `offline` is derived from the reported status,
  // and offering it as a tick box would let someone mark a streaming camera
  // offline and have the two disagree for ever. The reference's own rule.
  const defectOptions: DefectOption[] = REPORTABLE_CAMERA_DEFECTS.map((definition) => ({
    value: definition.code,
    label: definition.label,
    blindsCamera: definition.blindsCamera,
  }))

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <BackLink />

      <header>
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
            <Cctv size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">
              <span className="font-mono">{camera.name}</span> — {camera.cameraType}
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              {site ? `${site.code} — ${site.name}` : camera.siteId} · {camera.region} ·{' '}
              {camera.entity}
            </p>
          </div>
        </div>
        <p className="mt-3 text-sm text-ink-800">
          {camera.location ? (
            <>
              Covers <strong>{camera.location}</strong>.
            </>
          ) : (
            /* Blank is allowed — the reference's Location field is optional — but a
               camera nobody can place is a camera that cannot be found when a
               footage request needs what it saw, so the gap is said out loud. */
            <span className="text-ink-600">
              No location recorded, so this camera will not be found by anyone looking for what
              covers a particular place.
            </span>
          )}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <CameraStatusBadge status={camera.status} />
          <CameraHealthBadges health={health} />
          {health.recording === 'recording' && <RecordingBadge recording="recording" />}
        </div>
        {camera.defects.length > 0 && (
          <p className="mt-2 text-xs text-ink-600">
            {/* Said out loud rather than left blank, exactly as the reference's
                inventory row did: an undated defect is counted everywhere and can
                be placed in no month, so every report built on it is silently
                incomplete. */}
            {camera.defectReportedOn
              ? `Reported ${camera.defectReportedOn}`
              : 'Date not recorded'}
          </p>
        )}
        <div className="mt-3">
          <CheckDueClock state={due} />
        </div>
        <p className="clay-inset mt-4 flex items-start gap-2.5 p-3.5 text-xs text-ink-600">
          <HardDrive size={15} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
          <span>
            Records to <span className="font-mono">{camera.dvrId || 'nothing recorded'}</span>
            {camera.channel ? ` on ${camera.channel}` : ''}; footage kept for {camera.retentionDays}{' '}
            days; checked every {camera.checkIntervalDays} days. Judged against {today}, the current
            date in this site’s timezone{site ? ` (${site.timeZone})` : ''}.
          </span>
        </p>
      </header>

      {canRequest && (
        <section className="card mt-8 p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Video size={16} className="shrink-0 text-sky-600" aria-hidden />
            Need what this camera saw?
          </h2>
          <p className="mt-1 text-sm text-ink-600">
            Footage is kept for {camera.retentionDays} days and then overwritten. A request has to
            say why, and it is approved by somebody other than whoever raises it.
          </p>
          <Link
            href={`/cctv/${encodeURIComponent(camera.name)}/footage/new`}
            className="btn-ghost mt-4"
          >
            <Lock size={15} aria-hidden />
            Request footage
          </Link>
        </section>
      )}

      {!editable && (
        /* Kept where it was — above the read-only content — because "you may look but
           not touch" explains the absence of every control below it. */
        <div className="clay-inset mt-6 flex items-start gap-3 p-4">
          <Eye size={18} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
          <p className="text-sm text-ink-700">
            You can view <strong>{camera.name}</strong> but not change it. Editing cameras is open to
            Admins, Region and Entity Admins within their scope, and the Site Admin at this site.
          </p>
        </div>
      )}

      {editable && (
        <section className="mt-8">
          <SectionHeading icon={Pencil}>Details</SectionHeading>
          <CameraForm
            action={updateCameraAction.bind(null, camera.name)}
            schema={schema}
            mode="edit"
            initialValues={initialValuesFor(camera, schema.fields.map((f) => f.key))}
            siteOptions={placeable.map((s) => ({
              value: s.siteId,
              label: `${s.code} — ${s.name}`,
            }))}
          />
        </section>
      )}

      {canCheck && (
        <section className="mt-10">
          <SectionHeading icon={ClipboardCheck}>Record a check</SectionHeading>
          <p className="mb-3 mt-1 text-sm text-ink-600">
            A check is a complete statement about the camera: what you record here replaces
            whatever was standing against it, so a check with nothing ticked clears the faults and
            the date they were reported.
          </p>
          <HealthCheckForm
            action={recordHealthCheckAction.bind(null, camera.name)}
            options={defectOptions}
            today={today}
            earliest={camera.commissionedOn ?? undefined}
            noteMaxLength={CHECK_NOTE_MAX}
          />
        </section>
      )}

      {canRaiseDefects && (
        <section className="mt-10">
          <SectionHeading icon={TriangleAlert}>Faults standing now</SectionHeading>
          <p className="mb-3 mt-1 text-sm text-ink-600">
            {/* Kept separate from the check for the reference's reason: a fault a
                contractor cleared between rounds has to be clearable without
                somebody claiming they walked out to the camera. */}
            For a correction between rounds — a fault someone fixed, or a date entered wrongly.
            Recording a check is the better route when you have actually looked at the camera.
          </p>
          <CameraDefectsForm
            action={setCameraDefectsAction.bind(null, camera.name)}
            options={defectOptions}
            current={camera.defects}
            currentReportedOn={camera.defectReportedOn}
            today={today}
          />
        </section>
      )}

      <section className="mt-10">
        <SectionHeading icon={ClipboardList}>
          Check log <span className="font-mono normal-case">({camera.checks.length})</span>
        </SectionHeading>
        {camera.checks.length === 0 ? (
          <p className="clay-inset mt-3 p-6 text-center text-sm text-ink-600">
            Nobody has checked this camera. Until somebody does, nothing is known about whether it
            is watching anything.
          </p>
        ) : (
          <ol className="mt-3 space-y-3">
            {checksNewestFirst(camera).map((entry, index) => (
              <li
                key={entry.id}
                className="card p-4 text-sm"
                /* Capped at eight steps: a camera checked weekly for two years has a
                   hundred entries, and a stagger that ran all of them would still be
                   animating long after the reader started scrolling. */
                style={{
                  animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
                }}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="flex items-center gap-2 font-semibold tabular-nums text-ink-900">
                    <ClipboardCheck size={15} className="shrink-0 text-ink-500" aria-hidden />
                    {entry.checkedOn}
                  </span>
                  <span className="font-mono text-xs text-ink-600">
                    {/* Two facts, shown as two. The gap between the day of the check
                        and the day it was typed up is ordinary — a Friday round is
                        often entered on the Monday — and collapsing them would make
                        every month chart built on it wrong. */}
                    recorded {entry.recordedAt.slice(0, 10)}
                  </span>
                </div>
                <p className="mt-1.5 text-ink-600">
                  {entry.status === 'offline'
                    ? 'Found dark'
                    : entry.status === 'online'
                      ? 'Found streaming'
                      : 'Streaming not established'}
                  {' · '}
                  {entry.recording === 'recording'
                    ? 'recording'
                    : entry.recording === 'not_recording'
                      ? 'NOT recording'
                      : 'recording not confirmed'}
                </p>
                {entry.defects.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5">
                    {entry.defects.map((code) => (
                      <li key={code} className="text-xs text-ink-700">
                        {cameraDefectDefinition(code)?.label ?? code}
                      </li>
                    ))}
                  </ul>
                )}
                {entry.note && <p className="mt-1.5 text-ink-800">{entry.note}</p>}
                <p className="mt-1.5 text-xs text-ink-600">
                  Checked by <span className="font-mono">{entry.checkedBy}</span>
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  )
}

/**
 * A note on what is NOT here any more.
 *
 * This file used to hold `statusOptions`, `TRANSITION_NOTES` and an `openSinceLabel`
 * helper: a picker over a four-state repair cycle, prose explaining what each state
 * meant, and a "open since" annotation walked back through the check log. None of
 * that existed in the reference module. A camera reports online, offline or nothing
 * at all; a fault's report date is stored on the camera as `defectReportedOn`, so
 * there is nothing to walk back through.
 */

/**
 * Stored values, keyed the way SchemaForm expects.
 *
 * Nulls are omitted rather than passed as null: SchemaForm treats a missing value as
 * "not answered", and passing null would render as the string "null" in a text
 * input. Only keys the schema actually defines are included, so a field an org has
 * since removed does not arrive as an unknown key on the next save.
 */
function initialValuesFor(camera: Camera, keys: readonly string[]): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const key of keys) {
    const value = camera[key as keyof Camera]
    if (value === null || value === undefined || value === '') continue
    values[key] = value
  }
  return values
}

function BackLink() {
  return (
    <nav className="mb-6 text-sm">
      <Link
        href="/cctv"
        className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} aria-hidden />
        CCTV Management
      </Link>
    </nav>
  )
}

function SectionHeading({
  icon: Icon,
  children,
}: {
  readonly icon: LucideIcon
  readonly children: React.ReactNode
}) {
  return (
    <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-600">
      <Icon size={15} className="shrink-0 text-ink-500" />
      {children}
    </h2>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackLink />
      <div className="clay-inset p-8 text-center">
        <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <Cctv size={22} strokeWidth={1.75} />
        </span>
        <p className="mt-3 text-sm text-ink-600">{children}</p>
      </div>
    </main>
  )
}
