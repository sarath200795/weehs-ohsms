import {
  CAMERA_RECORDING_LABELS,
  CAMERA_STATUS_LABELS,
  CHECK_DUE_LABELS,
  FOOTAGE_AVAILABILITY_LABELS,
  FOOTAGE_REQUEST_STATUS_LABELS,
  OFFLINE_CAUSE_LABELS,
  cameraDefectDefinition,
  type CameraHealth,
  type CameraRecordingState,
  type CameraStatus,
  type CheckDueLevel,
  type CheckDueState,
  type FootageAvailability,
  type FootageRequestStatus,
  type FootageWindowState,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// CCTV badges.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the WORD as well as the colour. Red and amber are
// indistinguishable to a red-green colourblind reader, and this module's lists are
// the ones that say whether an area is covered and whether evidence still exists —
// so each state has to survive being printed in black and white, screen-read, or
// looked at by someone who cannot tell the two apart. The filled/hollow dot gives a
// third channel at no cost.
//
// ── Why the labels come from the domain ──────────────────────────────────────
//
// Every label table here is imported, never written out. The reference's dashboard
// re-declared its own health thresholds beside the ones in its constants file, and
// so had two definitions of "healthy" that nothing kept in step.
// ─────────────────────────────────────────────────────────────────────────────

interface Tone {
  readonly color: string
  readonly filled: boolean
}

/**
 * The design system's `chip`, tinted by severity.
 *
 * The tone colours stay as raw severity variables rather than becoming Tailwind
 * palette classes: they were validated as a SET for protanopia and deuteranopia with
 * measured ΔE (see globals.css), and re-picking them from the brand ramp would
 * silently undo that. The chip's ground is mixed from the same value, so one number
 * still drives the whole badge and the pair can never drift apart.
 */
function Badge({ tone, children }: { readonly tone: Tone; readonly children: React.ReactNode }) {
  return (
    <span
      className="chip whitespace-nowrap"
      style={{
        color: tone.color,
        background: `color-mix(in srgb, ${tone.color} 12%, var(--color-clay-surface))`,
      }}
    >
      <span
        aria-hidden
        className="h-1.5 w-1.5 shrink-0 rounded-full border"
        style={{
          borderColor: 'currentColor',
          background: tone.filled ? 'currentColor' : 'transparent',
        }}
      />
      {children}
    </span>
  )
}

// ── Check due state ─────────────────────────────────────────────────────────

const DUE_TONE: Readonly<Record<CheckDueLevel, Tone>> = {
  overdue: { color: 'var(--color-severity-critical)', filled: true },
  due_soon: { color: 'var(--color-severity-medium)', filled: true },
  ok: { color: 'var(--color-severity-low)', filled: false },
  // Deliberately not grey-and-ignorable: a camera nobody has ever checked is not
  // compliant, it is unaccounted for.
  unknown: { color: 'var(--color-severity-high)', filled: false },
}

export function CheckDueBadge({
  level,
  children,
}: {
  readonly level: CheckDueLevel
  readonly children?: React.ReactNode
}) {
  return <Badge tone={DUE_TONE[level]}>{children ?? CHECK_DUE_LABELS[level]}</Badge>
}

/**
 * When the next check is due, and how late it is.
 *
 * The number of days is spelled out rather than left to the reader to subtract.
 * "Overdue" and "overdue by 118 days" call for different conversations, and the
 * second one is the one that gets somebody up a ladder.
 */
export function CheckDueClock({ state }: { readonly state: CheckDueState }) {
  const days = state.daysUntil

  const detail =
    days === null
      ? 'never checked'
      : days < 0
        ? `overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`
        : days === 0
          ? 'due today'
          : `in ${days} ${days === 1 ? 'day' : 'days'}`

  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <CheckDueBadge level={state.level}>
        {CHECK_DUE_LABELS[state.level]}
        {' · '}
        {detail}
      </CheckDueBadge>
      {state.lastCheckedOn && (
        <span className="font-mono text-[11px] tabular-nums text-ink-600">
          last {state.lastCheckedOn}
        </span>
      )}
    </div>
  )
}

// ── Camera health ───────────────────────────────────────────────────────────

/**
 * What a camera is actually doing, and what to go and fix.
 *
 * ── Why a dark camera gets three different chips ─────────────────────────────
 *
 * This is the reference's StatusChip, reproduced. "Offline" on its own invites
 * the wrong conclusion: somebody reads a list of forty offline cameras and books
 * forty callouts. So a camera dark because of something upstream says WHICH device
 * to go and look at, and is toned differently from a real fault — critical for a
 * device that is actually broken, medium for collateral damage.
 *
 * "Online but not recording" is invisible in any status count, which is why it
 * gets its own badge rather than being folded into the first.
 */
export function CameraHealthBadges({ health }: { readonly health: CameraHealth }) {
  const blamed = health.blamedOn
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {health.working ? (
        <Badge tone={{ color: 'var(--color-severity-low)', filled: false }}>
          {health.reported === 'unknown' ? 'Not reported' : 'Online'}
        </Badge>
      ) : blamed ? (
        <Badge tone={{ color: 'var(--color-severity-medium)', filled: true }}>
          Dark · {OFFLINE_CAUSE_LABELS[health.cause]} ({blamed.id})
        </Badge>
      ) : (
        <Badge tone={{ color: 'var(--color-severity-critical)', filled: true }}>
          Offline · {OFFLINE_CAUSE_LABELS.self}
        </Badge>
      )}

      {health.recording !== 'recording' && (
        <RecordingBadge recording={health.recording} />
      )}

      {health.observedDefects.map((code) => (
        <Badge key={code} tone={{ color: 'var(--color-severity-medium)', filled: true }}>
          {/* Named rather than counted. The reference showed a chip per defect and
              it is the better call: "2 faults seen" tells a reader to open the
              record, and "Blur" tells them who to send. */}
          {cameraDefectDefinition(code)?.label ?? code}
        </Badge>
      ))}

      {health.orphan && (
        // A data fault, not a device fault — and it is worth surfacing because a
        // camera with no DVR can never be part of the outage inference, so a
        // whole rack going dark would read as N separate camera failures.
        <Badge tone={{ color: 'var(--color-severity-high)', filled: false }}>No DVR</Badge>
      )}
    </div>
  )
}

const RECORDING_TONE: Readonly<Record<CameraRecordingState, Tone>> = {
  recording: { color: 'var(--color-severity-low)', filled: false },
  // The worst case in the module: streaming, so it looks fine, and writing nothing.
  not_recording: { color: 'var(--color-severity-critical)', filled: true },
  unknown: { color: 'var(--color-severity-high)', filled: false },
}

export function RecordingBadge({ recording }: { readonly recording: CameraRecordingState }) {
  return <Badge tone={RECORDING_TONE[recording]}>{CAMERA_RECORDING_LABELS[recording]}</Badge>
}

/**
 * The camera's REPORTED status, on its own.
 *
 * Three tones for three values — there is no lifecycle here any more. The badge
 * this replaced rendered a four-state repair cycle (in service / fault reported /
 * under repair / decommissioned) that the reference module never had.
 *
 * `unknown` is drawn as a warning rather than as grey-and-ignorable: a camera
 * nobody has heard from is not compliant, it is unaccounted for. It still counts
 * as WORKING in the uptime figure (the reference's rule, so a newly added row does
 * not tank the estate number), and the two facts are kept visibly apart.
 */
const STATUS_TONE: Readonly<Record<CameraStatus, Tone>> = {
  online: { color: 'var(--color-severity-low)', filled: false },
  offline: { color: 'var(--color-severity-critical)', filled: true },
  unknown: { color: 'var(--color-severity-high)', filled: false },
}

export function CameraStatusBadge({ status }: { readonly status: CameraStatus }) {
  return (
    <Badge tone={STATUS_TONE[status] ?? STATUS_TONE.unknown}>
      {CAMERA_STATUS_LABELS[status] ?? status}
    </Badge>
  )
}

// ── Footage requests ────────────────────────────────────────────────────────

const AVAILABILITY_TONE: Readonly<Record<FootageAvailability, Tone>> = {
  expired: { color: 'var(--color-severity-critical)', filled: true },
  expiring_soon: { color: 'var(--color-severity-medium)', filled: true },
  available: { color: 'var(--color-severity-low)', filled: false },
  // Not grey: a request whose retention cannot be established is not one anybody
  // can promise footage for.
  unknown: { color: 'var(--color-severity-high)', filled: false },
}

/**
 * Whether the footage still exists, and for how much longer.
 *
 * The days remaining are spelled out because they are the whole decision: an
 * approver looking at "overwritten soon · 1 day left" acts today, and one looking at
 * "overwritten soon" waits until Monday.
 */
export function FootageWindowBadge({ state }: { readonly state: FootageWindowState }) {
  const days = state.daysRemaining

  const detail =
    days === null
      ? 'retention not known'
      : days < 0
        ? `gone ${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ago`
        : days === 0
          ? 'gone after today'
          : `${days} ${days === 1 ? 'day' : 'days'} left`

  return (
    <Badge tone={AVAILABILITY_TONE[state.availability]}>
      {FOOTAGE_AVAILABILITY_LABELS[state.availability]}
      {' · '}
      {detail}
    </Badge>
  )
}

const REQUEST_STATUS_TONE: Readonly<Record<FootageRequestStatus, Tone>> = {
  requested: { color: 'var(--color-severity-medium)', filled: true },
  approved: { color: 'var(--color-severity-high)', filled: false },
  refused: { color: 'var(--color-ink-muted)', filled: false },
  fulfilled: { color: 'var(--color-severity-low)', filled: false },
  withdrawn: { color: 'var(--color-ink-muted)', filled: false },
}

export function FootageStatusBadge({ status }: { readonly status: FootageRequestStatus }) {
  return (
    <Badge tone={REQUEST_STATUS_TONE[status] ?? REQUEST_STATUS_TONE.withdrawn}>
      {FOOTAGE_REQUEST_STATUS_LABELS[status] ?? status}
    </Badge>
  )
}
