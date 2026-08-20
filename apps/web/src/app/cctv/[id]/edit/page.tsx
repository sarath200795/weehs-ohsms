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
  Video,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { CameraForm } from '@/components/cctv-form'
import {
  CameraStatusForm,
  HealthCheckForm,
  type DefectOption,
  type StatusTransition,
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
  setCameraStatusAction,
  updateCameraAction,
} from '../../actions'
import {
  CAMERA_DEFECTS,
  CAMERA_STATUS_LABELS,
  CAMERA_STATUS_TRANSITIONS,
  CHECK_NOTE_MAX,
  cameraDefectDefinition,
  cameraHealth,
  cameraTarget,
  canCreateCamera,
  canDecommissionCamera,
  canRecordHealthCheck,
  canRequestFootage,
  canUpdateCamera,
  checkDueState,
  checksNewestFirst,
  defectOpenSince,
  type Camera,
  type CameraStatus,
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
// The recorder-outage inference needs the whole estate to work: it asks whether
// EVERY camera on a recorder is dark. From one camera's page that cannot be
// established, so this page reports the camera's own state and points at the
// register for the cascade rather than guessing.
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
  const canDecommission = canDecommissionCamera(principal, target)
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

  const defectOptions: DefectOption[] = CAMERA_DEFECTS.map((definition) => ({
    value: definition.code,
    label: definition.label,
    blindsCamera: definition.blindsCamera,
  }))

  const transitions = statusOptions(camera.status, canDecommission)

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
          Covers <strong>{camera.coverageArea}</strong>; mounted {camera.locationDetail}.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <CameraStatusBadge status={camera.status} />
          <CameraHealthBadges health={health} />
          {health.recording === 'recording' && <RecordingBadge recording="recording" />}
        </div>
        <div className="mt-3">
          <CheckDueClock state={due} />
        </div>
        <p className="clay-inset mt-4 flex items-start gap-2.5 p-3.5 text-xs text-ink-600">
          <HardDrive size={15} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
          <span>
            Records to <span className="font-mono">{camera.recorderId || 'nothing recorded'}</span>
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
            What happens next depends on what you found: anything wrong raises a fault, and a clean
            check puts the camera back into service. The observation is what proves a repair, so
            there is no separate button for it.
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

      {editable && transitions.length > 0 && (
        <section className="mt-10">
          <SectionHeading icon={Wrench}>Repair cycle</SectionHeading>
          <p className="mb-3 mt-1 text-sm text-ink-600">
            Currently “{CAMERA_STATUS_LABELS[camera.status] ?? camera.status}”. A camera comes back
            to where it started — this is for the steps a check cannot record, like sending a unit
            away.
          </p>
          <CameraStatusForm
            action={setCameraStatusAction.bind(null, camera.name)}
            transitions={transitions}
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
                  {entry.reportedStatus === 'offline'
                    ? 'Found dark'
                    : entry.reportedStatus === 'online'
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
                        {/* Only shown for a fault still standing, because that is the
                            only case where "open since" is a true statement. */}
                        {openSinceLabel(camera, code, entry.id)}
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
 * "Open since" — but only on the newest check, and only for a fault still standing.
 *
 * Repeating it on every historical entry would state something false: a fault that
 * was cleared and came back is not open since the first time it appeared.
 */
function openSinceLabel(camera: Camera, code: string, checkId: string): string {
  const newest = checksNewestFirst(camera)[0]
  if (!newest || newest.id !== checkId) return ''
  const since = defectOpenSince(camera, code)
  return since && since !== newest.checkedOn ? ` — open since ${since}` : ''
}

/**
 * The status moves this caller may make.
 *
 * Built from the domain's own transition table, so the form cannot offer a change
 * the server would refuse. Decommissioning is filtered out for a caller without
 * `delete:cctv`: taking a camera off the register removes coverage of an area, which
 * is a wider decision than servicing one.
 */
function statusOptions(current: CameraStatus, canDecommission: boolean): StatusTransition[] {
  return CAMERA_STATUS_TRANSITIONS[current]
    .filter((next) => next !== 'decommissioned' || canDecommission)
    .map((next) => ({
      value: next,
      label: `Mark ${(CAMERA_STATUS_LABELS[next] ?? next).toLowerCase()}`,
      note: TRANSITION_NOTES[next],
    }))
}

const TRANSITION_NOTES: Readonly<Record<CameraStatus, string>> = {
  in_service: 'Counts as coverage again from now on.',
  fault_reported: 'Still on the wall and still recording, but flagged as faulty.',
  under_repair:
    'Not on the wall. This camera stops counting as coverage of the area it watches.',
  decommissioned:
    'Off the register for good. The check history stays, because it is what says whether an area was covered on a given date.',
}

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
