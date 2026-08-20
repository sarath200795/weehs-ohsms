// ─────────────────────────────────────────────────────────────────────────────
// CCTV management — the camera register, its health checks, and footage requests.
//
// ── What is NOT in this file, and why ────────────────────────────────────────
//
// The capture forms are not here. Every field, its type, its options and its
// conditional visibility live in schemas/cctv.ts and are rendered by SchemaForm
// and validated by validateAgainstSchema. Writing per-field validators here would
// give the platform two things that can disagree about what a valid camera is.
//
// What IS here is everything a schema cannot express:
//
//   1. THE HEALTH CASCADE — why a camera is dark. Twelve cameras that went out
//      together on one recorder are ONE fault, and reporting them as twelve is how
//      twelve site visits get booked to fix one rack. This is the reference
//      module's central insight and the reason this file is worth reading.
//
//   2. DUE STATE — computed from the last check and the camera's interval, never
//      stored. A stored "compliant" flag needs a nightly job to stay true, and the
//      morning it fails to run the whole estate reports as checked. Same reasoning
//      as dueState in equipment.ts.
//
//   3. FOOTAGE RETENTION — whether the footage a request asks for still exists.
//      Also computed, for the same reason, and it is the fact the entire request
//      lifecycle turns on: an approval granted after the window has closed hands
//      over nothing at all.
//
//   4. CROSS-FIELD COHERENCE — a footage window that starts before the camera was
//      commissioned, a check dated in the future, a retention period that makes
//      the request unanswerable on the day it is raised.
//
//   5. AUTHORITY — thin wrappers over can(), so a caller asks "may this principal
//      do this here", never "what role is this".
//
// Nothing in this file reads a clock. Dates and instants are passed in, because
// "today" at a national chain depends on the SITE's timezone (see Site.timeZone)
// and a domain function has no business guessing which one.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate, Instant } from './base'
import { dayNumber, daysBetween, isCalendarDate, newId } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import type { FieldError } from './site'
// The due-level vocabulary is imported rather than re-declared.
//
// It is not equipment-specific — it is "a date compared against today, bucketed
// worst-first" — and a second copy here would be a second set of boundary rules
// that could disagree about whether something due today is overdue. That
// disagreement is precisely the class of bug this rebuild exists to remove.
//
// The honest structural answer is that DueLevel and its rank/label tables belong
// in base.ts beside daysBetween, since two modules now need them. They are not
// moved here because equipment.ts is not this module's file to edit; it is
// recorded as a follow-up instead.
import {
  DUE_LEVELS,
  DUE_LEVEL_LABELS,
  DUE_LEVEL_RANK,
  worstDueLevel,
  type DueLevel,
} from './equipment'
import { CAMERA_TYPES } from './schemas/cctv'

/** Collection under `organizations/{orgId}/`. Matches MODULES['cctv']. */
export const CCTV_COLLECTION = 'cctvCameras'

/**
 * Footage requests live in their own top-level collection, not as a subcollection
 * of the camera.
 *
 * A subcollection would make "every request awaiting a decision across the
 * estate" a fan-out over every camera — hundreds of queries to answer the one
 * question the module is asked daily, since the data-access port deliberately
 * offers no collection-group query (see packages/ports/src/query.ts: the
 * vocabulary is the intersection of what mainstream datastores support).
 *
 * The cost is that the camera's placement and retention have to be denormalised
 * onto the request. For placement that is the same trade every record in this
 * system makes, so an authorization decision needs no database read. For
 * retention it is not merely a copy: it is the retention that was in force when
 * the footage was recorded, which is the only correct value. Shortening a
 * camera's retention next year must not retroactively decide that last March's
 * footage was already gone.
 */
export const CCTV_FOOTAGE_REQUEST_COLLECTION = 'cctvFootageRequests'

// The module ids are re-exported from the schema file rather than declared again
// here. Two constants for one string is how a `getSchema('cctv')` and a
// `moduleId: 'cctvCameras'` end up in the same codebase, and the schema lookup then
// silently returns null.
export { CCTV_MODULE_ID, CCTV_FOOTAGE_REQUEST_MODULE_ID } from './schemas/cctv'

export type CameraType = (typeof CAMERA_TYPES)[number]

export const isCameraType = (value: unknown): value is CameraType =>
  typeof value === 'string' && (CAMERA_TYPES as readonly string[]).includes(value)

// ── Reported status ──────────────────────────────────────────────────────────
//
// What the device itself last said, as distinct from whether it is actually
// working. The two are kept apart throughout this file, because folding them
// together is what produces a dashboard that blames forty cameras for one switch.

export const CAMERA_REPORTED_STATUSES = ['online', 'offline', 'unknown'] as const
export type CameraReportedStatus = (typeof CAMERA_REPORTED_STATUSES)[number]

export const CAMERA_REPORTED_STATUS_LABELS: Readonly<Record<CameraReportedStatus, string>> = {
  online: 'Online',
  offline: 'Offline',
  // "Not reported" rather than "Unknown": nothing has checked, which is a
  // different statement from "we checked and could not tell".
  unknown: 'Not reported',
}

/**
 * Coerce whatever a person or an integration wrote into one of three values.
 *
 * The synonym list is taken from the reference, where monitoring exports and
 * hand-typed spreadsheets both landed in this field. Anything unrecognised
 * becomes `unknown` rather than being guessed at in either direction: reading
 * "degraded" as online would hide a fault, and reading it as offline would invent
 * one.
 */
export function normaliseReportedStatus(value: unknown): CameraReportedStatus {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 'online' || text === 'up' || text === 'active' || text === 'working') return 'online'
  if (text === 'offline' || text === 'down' || text === 'inactive' || text === 'faulty') {
    return 'offline'
  }
  return 'unknown'
}

/**
 * Unknown counts as WORKING.
 *
 * A camera that has never been checked in is not evidence of a fault, and
 * treating silence as failure would make the estate figure lurch every time
 * someone adds a row before the device is commissioned. Unknown is counted
 * separately in the roll-up so it cannot hide behind that decision.
 */
const isDown = (status: CameraReportedStatus): boolean => status === 'offline'

// ── Recording state ──────────────────────────────────────────────────────────

/**
 * Whether this camera's stream is actually being written to disk.
 *
 * The reference carried this as a DVR-level defect (`recording_failure`, "Not
 * recording"). It is a per-camera fact here, because that is the granularity a
 * footage request depends on: a recorder that is writing 15 of its 16 channels is
 * fine by any DVR-level measure and useless for the one camera that matters.
 *
 * A camera that is ONLINE and NOT RECORDING is the worst case in this module and
 * is invisible in any online/offline count — which is exactly why it gets its own
 * value and its own number in the summary.
 */
export const CAMERA_RECORDING_STATES = ['recording', 'not_recording', 'unknown'] as const
export type CameraRecordingState = (typeof CAMERA_RECORDING_STATES)[number]

export const CAMERA_RECORDING_LABELS: Readonly<Record<CameraRecordingState, string>> = {
  recording: 'Recording',
  not_recording: 'Not recording',
  unknown: 'Not confirmed',
}

// ── Camera lifecycle ────────────────────────────────────────────────────────

/**
 * Camera service statuses. A CYCLE, not a pipeline — see the note in
 * schemas/cctv.ts for why that matters and why the shared stage control is not
 * used.
 *
 * `decommissioned` means out of service for good. It is NOT a delete: nothing in
 * this system is hard-deleted, and a decommissioned camera's check history is
 * exactly what someone asks for when they want to know whether an area was
 * covered on a given date.
 */
export const CAMERA_STATUSES = [
  'in_service',
  'fault_reported',
  'under_repair',
  'decommissioned',
] as const
export type CameraStatus = (typeof CAMERA_STATUSES)[number]

export const CAMERA_STATUS_LABELS: Readonly<Record<CameraStatus, string>> = {
  in_service: 'In service',
  fault_reported: 'Fault reported',
  under_repair: 'Under repair',
  decommissioned: 'Decommissioned',
}

/**
 * The statuses in which a camera is still expected to be watching something.
 *
 * `fault_reported` is deliberately included. A camera with a smeared lens is
 * still recording and still counts as coverage of a sort; a camera away for repair
 * is not there at all. Treating them the same would either overstate coverage or
 * understate it, and the difference is what someone answers "was the loading bay
 * covered on the 4th" with.
 */
export const isCameraDeployed = (status: CameraStatus): boolean =>
  status === 'in_service' || status === 'fault_reported'

/**
 * Which status changes may be made by hand.
 *
 * An explicit table rather than a sequence, because this lifecycle is a cycle.
 * The moves BACK to `in_service` are here as well as being reachable by a clean
 * health check — a camera can be returned to service administratively when the
 * next scheduled check is weeks away.
 *
 * `decommissioned → in_service` is allowed: a unit sent for refurbishment and
 * remounted is an ordinary thing, and forcing a new record for it would split one
 * camera's check history across two documents.
 */
export const CAMERA_STATUS_TRANSITIONS: Readonly<Record<CameraStatus, readonly CameraStatus[]>> = {
  in_service: ['fault_reported', 'under_repair', 'decommissioned'],
  fault_reported: ['under_repair', 'in_service', 'decommissioned'],
  under_repair: ['in_service', 'fault_reported', 'decommissioned'],
  decommissioned: ['in_service'],
}

export type CameraStatusRefusal = 'unknown_from' | 'unknown_to' | 'same_status' | 'not_allowed'

export const CAMERA_STATUS_REFUSAL_MESSAGES: Readonly<Record<CameraStatusRefusal, string>> = {
  unknown_from:
    'This camera is in a status this version does not recognise, so no move from it can be ' +
    'checked. An Admin needs to set it explicitly.',
  unknown_to: 'That is not a status a camera can be in.',
  same_status: 'The camera is already in that status.',
  not_allowed:
    'That move is not available from the camera’s current status. A camera comes back into ' +
    'service either administratively or by passing a health check.',
}

/**
 * Why this status change is refused, or null if it is allowed.
 *
 * A reason rather than a boolean, for the same purpose as refuseTransition in
 * workflow.ts: "that is not a legal move" and "it is already there" need
 * different responses from whoever hit them.
 */
export function refuseCameraStatusChange(from: string, to: string): CameraStatusRefusal | null {
  if (!isCameraStatus(from)) return 'unknown_from'
  if (!isCameraStatus(to)) return 'unknown_to'
  if (from === to) return 'same_status'
  return CAMERA_STATUS_TRANSITIONS[from].includes(to) ? null : 'not_allowed'
}

export const isCameraStatus = (value: unknown): value is CameraStatus =>
  typeof value === 'string' && (CAMERA_STATUSES as readonly string[]).includes(value)

// ── Observed defects ────────────────────────────────────────────────────────

export interface CameraDefectDefinition {
  readonly code: string
  readonly label: string
  /**
   * Whether this fault stops the camera being useful as evidence.
   *
   * Held as data next to the fault rather than as a switch statement in whichever
   * caller happens to handle a check — the same reasoning as `triggersRefill` on
   * an equipment defect. A blocked view and a slightly wrong angle both need
   * fixing; only one of them means the footage is worthless.
   */
  readonly blindsCamera: boolean
}

/** The code for "something else", which requires a note. */
export const OTHER_CAMERA_DEFECT_CODE = 'other'

/**
 * Camera defects.
 *
 * The first three are the reference's entire list, and its list was short on
 * purpose: these are the things a person sees on a monitor, and they are
 * independent of connectivity — a camera can stream perfectly and be pointed at a
 * wall.
 *
 * `offline` is deliberately NOT in this list even though the reference had it as a
 * DERIVED entry. It is computed from the reported status in `cameraHealth`, never
 * stored and never hand-entered, so that nothing can claim a streaming camera is
 * offline. The reference had to strip it on every write to hold that line; a check
 * log that cannot express it does not need stripping.
 *
 * `other` is added. The reference had no escape hatch on cameras, which means any
 * fault outside its three either went unrecorded or was filed as the nearest
 * wrong answer. It requires a note, for the same reason an equipment 'Other' does.
 */
export const CAMERA_DEFECTS: readonly CameraDefectDefinition[] = [
  { code: 'blur', label: 'Blurred or dirty lens', blindsCamera: true },
  { code: 'blocked', label: 'View blocked or obstructed', blindsCamera: true },
  { code: 'angle', label: 'Pointing the wrong way', blindsCamera: false },
  { code: OTHER_CAMERA_DEFECT_CODE, label: 'Other', blindsCamera: false },
]

export const cameraDefectDefinition = (code: string): CameraDefectDefinition | null =>
  CAMERA_DEFECTS.find((d) => d.code === code) ?? null

/** Notes are capped so a pasted email cannot bloat the document. */
export const CHECK_NOTE_MAX = 2000

// ── The stored records ──────────────────────────────────────────────────────

/** One recorded physical check of a camera. Appended; never edited or removed. */
export interface CameraHealthCheck {
  /**
   * Required, and never an array index. A tracker using a position in an array as
   * its handle writes to the wrong row the moment anything is inserted — see the
   * header of action.ts for the bug that produced.
   */
  readonly id: string
  /**
   * The day the camera was LOOKED AT, which is not the day this was typed in.
   *
   * The reference needed a separate `defectReportedOn` field for exactly this,
   * because it stored only a current defect array and `updatedAt` moved every time
   * anyone corrected an IP address — so a lens smeared in March read as reported in
   * July. Here the date belongs to the observation itself, so it cannot drift and
   * cannot outlive the fault it describes.
   */
  readonly checkedOn: CalendarDate
  readonly checkedBy: string
  /** When the record was written, as opposed to when the check happened. */
  readonly recordedAt: Instant
  readonly reportedStatus: CameraReportedStatus
  readonly recording: CameraRecordingState
  /** Codes from CAMERA_DEFECTS. Empty means the camera was found sound. */
  readonly defects: readonly string[]
  readonly note: string
}

/**
 * A camera on the register.
 *
 * `siteId`, `region` and `entity` are all carried on the record. The
 * denormalisation is not redundancy — it is what lets `can()` and the Firestore
 * rules decide authority from the document alone, with no lookup of the site
 * register on every read. See RecordTarget in rbac.ts.
 */
export interface Camera extends BaseDocument {
  /** Narrowed from BaseDocument: a camera always looks at somewhere. */
  readonly siteId: string
  readonly region: string
  readonly entity: string

  /** Also the document id — the label on the device is its natural key. */
  readonly name: string
  readonly cameraType: CameraType
  readonly make: string | null
  readonly model: string | null

  readonly locationDetail: string
  /** What the camera can see. The field a footage request is matched against. */
  readonly coverageArea: string

  readonly recorderId: string
  readonly channel: string | null
  readonly ipAddress: string | null
  readonly retentionDays: number
  readonly checkIntervalDays: number
  readonly commissionedOn: CalendarDate | null
  readonly notes: string | null

  readonly status: CameraStatus
  /** What the camera last said about itself. Moved only by a health check. */
  readonly reportedStatus: CameraReportedStatus
  readonly recording: CameraRecordingState
  /** Append-only. The most recent entry is the camera's current observed state. */
  readonly checks: readonly CameraHealthCheck[]
}

/** Fields a caller supplies; the rest are stamped by the repository. */
export type CameraInput = Omit<
  Camera,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** A camera's scope target, in the one shape every authority check takes. */
export const cameraTarget = (
  camera: Pick<Camera, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: camera.siteId,
  region: camera.region,
  entity: camera.entity,
})

// ── Calendar helpers ────────────────────────────────────────────────────────

/**
 * `date` plus `days`, as a calendar date, or null if either is unreadable.
 *
 * Computed in UTC day numbers rather than by adding milliseconds to a local Date,
 * so a daylight-saving transition inside the span cannot land the result on the
 * wrong day. A retention window is a count of calendar days, not of hours.
 */
export function addDays(date: unknown, days: number): CalendarDate | null {
  const day = dayNumber(date)
  if (day === null || !Number.isFinite(days) || !Number.isInteger(days)) return null
  return new Date((day + days) * 86_400_000).toISOString().slice(0, 10)
}

// ── Health: why a camera is dark ────────────────────────────────────────────

export const OFFLINE_CAUSES = ['self', 'recorder', 'none'] as const
export type OfflineCause = (typeof OFFLINE_CAUSES)[number]

export const OFFLINE_CAUSE_LABELS: Readonly<Record<OfflineCause, string>> = {
  self: 'Camera fault',
  recorder: 'Recorder down',
  none: '—',
}

/**
 * How many cameras must be dark together before the recorder is blamed instead.
 *
 * Two, and the number matters. With ONE dark camera on a recorder there is no way
 * to tell a failed camera from a failed recorder, and guessing "recorder" would
 * send a technician to the rack when the thing that is broken is on the wall. With
 * two or more going out together and none of that recorder's cameras still
 * answering, a single shared cause is overwhelmingly the better explanation than
 * two independent simultaneous failures.
 */
export const RECORDER_OUTAGE_MIN_CAMERAS = 2

export interface RecorderOutage {
  readonly recorderId: string
  readonly cameras: number
}

/**
 * Recorders that are presumed down, inferred from their cameras alone.
 *
 * ── The alternative that was rejected ────────────────────────────────────────
 *
 * The reference kept a second and third register — DVRs and Meraki switches, each
 * with its own reported status — and cascaded health down the chain. That is
 * strictly more information, and it was not built here for two reasons.
 *
 * The first is scope: two more registers means two more schemas, two more page
 * sets and two more rules blocks, for a module whose brief is a camera register,
 * health checks and footage requests.
 *
 * The second is the one that actually decided it. A cascade is only as truthful as
 * the register it cascades from, and the reference says so itself: a site with no
 * Meraki record "can never be shown as dark, and a network outage there reads as
 * every camera on site failing individually". A hand-maintained upstream register
 * that falls out of date makes the cascade silently WRONG, which is worse than
 * inferring — an inference is visibly a presumption and says so in the label.
 *
 * What is genuinely lost: this cannot distinguish "the recorder died" from "all
 * twelve of its cameras really did fail at once". For triage that distinction is
 * academic, because either way the first thing to go and look at is the recorder.
 * What it cannot do at all is notice a recorder that is down while its cameras
 * still report a stale `online` — so a monitoring integration writing camera
 * statuses stays necessary, and this is not a substitute for one.
 */
export function presumedRecorderOutages(
  cameras: readonly Pick<Camera, 'recorderId' | 'reportedStatus' | 'status'>[],
): RecorderOutage[] {
  const byRecorder = new Map<string, { total: number; offline: number }>()

  for (const camera of cameras) {
    const recorderId = camera.recorderId.trim()
    if (recorderId === '') continue
    // A decommissioned camera is not evidence about anything. Leaving them in
    // would let a recorder whose cameras were all removed read as a live outage
    // for ever.
    if (camera.status === 'decommissioned') continue

    const entry = byRecorder.get(recorderId) ?? { total: 0, offline: 0 }
    entry.total += 1
    if (isDown(camera.reportedStatus)) entry.offline += 1
    byRecorder.set(recorderId, entry)
  }

  const outages: RecorderOutage[] = []
  for (const [recorderId, entry] of byRecorder) {
    if (entry.total >= RECORDER_OUTAGE_MIN_CAMERAS && entry.offline === entry.total) {
      outages.push({ recorderId, cameras: entry.total })
    }
  }
  // Worst first, then by id for a stable order — without the tie-break the list
  // reorders between renders and reads as the data changing when it has not.
  return outages.sort((a, b) => b.cameras - a.cameras || a.recorderId.localeCompare(b.recorderId))
}

export const presumedOutageRecorderIds = (
  cameras: readonly Pick<Camera, 'recorderId' | 'reportedStatus' | 'status'>[],
): Set<string> => new Set(presumedRecorderOutages(cameras).map((o) => o.recorderId))

export interface CameraHealth {
  readonly name: string
  readonly reported: CameraReportedStatus
  /** Whether it is actually usable, once the recorder is accounted for. */
  readonly effective: CameraReportedStatus
  readonly cause: OfflineCause
  /** The recorder to go and look at, when that is what is to blame. */
  readonly blamedRecorderId: string | null
  /** Faults a person saw, from the most recent check. Never includes `offline`. */
  readonly observedDefects: readonly string[]
  readonly recording: CameraRecordingState
  /** Streaming. */
  readonly working: boolean
  /** Streaming, recording, and nothing observed wrong with the picture. */
  readonly healthy: boolean
  /** Usable as evidence: streaming, recording, and not blinded. */
  readonly evidential: boolean
  /** No recorder recorded against it — a data fault, not a device fault. */
  readonly orphan: boolean
}

/**
 * The defects standing against a camera right now.
 *
 * The most recent check supersedes every earlier one: each check is a complete
 * observation of the camera, so the latest one IS the current state. This is what
 * removes the reference's `nextReportedOn` rules entirely — there is no stored
 * defect array to re-date, so a date can neither outlive its fault nor be
 * silently rewritten when a second fault is added.
 */
export function openCameraDefects(camera: Pick<Camera, 'checks'>): readonly string[] {
  const latest = latestCheck(camera)
  if (!latest) return []
  // `offline` can never be stored, but filtering is kept as a floor: a record
  // imported from the reference's schema would carry it, and a streaming camera
  // permanently flagged offline is the exact failure the reference guarded against.
  return latest.defects.filter((code) => code !== '' && code !== 'offline')
}

/**
 * Checks newest first. The log is append-only, so this never mutates.
 *
 * Ordered by the day of the CHECK, with the write instant as the tie-break. Two
 * checks on the same day happen — a fault found in the morning and the repair
 * verified in the afternoon — and without the second key their order would depend
 * on insertion, which is not a fact anyone can see.
 */
export const checksNewestFirst = (
  camera: Pick<Camera, 'checks'>,
): readonly CameraHealthCheck[] =>
  [...camera.checks].sort(
    (a, b) => b.checkedOn.localeCompare(a.checkedOn) || b.recordedAt.localeCompare(a.recordedAt),
  )

export const latestCheck = (camera: Pick<Camera, 'checks'>): CameraHealthCheck | null =>
  checksNewestFirst(camera)[0] ?? null

/**
 * When a defect currently standing against a camera was FIRST seen.
 *
 * Walks back through consecutive checks while the code is still present, so a
 * fault carried across four checks is dated to the first of them and a fault that
 * was fixed and came back is dated to its return. That reproduces the two rules
 * the reference expressed procedurally — adding a second defect does not re-date
 * the first, and clearing the last one drops the date — from the data rather than
 * from a function that has to be called at the right moment.
 *
 * Returns null when the code is not currently open, which is a different answer
 * from "open since we don't know when" and must not be collapsed into it.
 */
export function defectOpenSince(camera: Pick<Camera, 'checks'>, code: string): CalendarDate | null {
  const history = checksNewestFirst(camera)
  let since: CalendarDate | null = null

  for (const check of history) {
    if (!check.defects.includes(code)) break
    since = check.checkedOn
  }

  return since
}

/**
 * One camera's health, given which recorders are presumed down.
 *
 * ── Precedence, and where it differs from the reference ──────────────────────
 *
 * The reference blamed the camera itself whenever the camera reported offline,
 * even under a dead DVR, because it had the DVR's own status as independent
 * evidence. Here the outage is INFERRED from the cameras, so that rule would
 * defeat the inference entirely: every camera in a wholly-dark group reports
 * offline, so every one of them would be its own fault and the group would never
 * be recognised as one.
 *
 * So the order is reversed for exactly the case the inference covers: a dark
 * camera whose recorder's entire set is dark is attributed to the recorder; a dark
 * camera with working siblings is its own fault. That is the same conclusion the
 * reference reached, from the only evidence available here.
 */
export function cameraHealth(
  camera: Pick<
    Camera,
    'name' | 'recorderId' | 'reportedStatus' | 'recording' | 'status' | 'checks'
  >,
  outagedRecorders: ReadonlySet<string> = new Set(),
): CameraHealth {
  const reported = camera.reportedStatus
  const recorderId = camera.recorderId.trim()
  const orphan = recorderId === ''
  const down = isDown(reported)
  const blamedRecorder = down && !orphan && outagedRecorders.has(recorderId)

  const observedDefects = openCameraDefects(camera)
  const blinded = observedDefects.some((code) => cameraDefectDefinition(code)?.blindsCamera === true)
  const working = !down

  return {
    name: camera.name,
    reported,
    effective: down ? 'offline' : reported,
    cause: down ? (blamedRecorder ? 'recorder' : 'self') : 'none',
    blamedRecorderId: blamedRecorder ? recorderId : null,
    observedDefects,
    recording: camera.recording,
    working,
    // A blurred camera is online but not healthy. Both facts matter and neither
    // should be folded into the other — an uptime figure that counted a smeared
    // lens as fine is the number that gets quoted in a review meeting.
    healthy: working && camera.recording !== 'not_recording' && observedDefects.length === 0,
    // Stricter, and it is the question a footage request actually asks. An
    // unconfirmed recording state is NOT evidential: "we think it was recording"
    // is not something to promise an investigator.
    evidential: working && camera.recording === 'recording' && !blinded,
    orphan,
  }
}

/** Health for a whole list, with the recorder inference computed once. */
export function cameraHealthList(
  cameras: readonly Parameters<typeof cameraHealth>[0][],
): CameraHealth[] {
  const outaged = presumedOutageRecorderIds(
    cameras.map((c) => ({
      recorderId: c.recorderId,
      reportedStatus: c.reportedStatus,
      status: c.status,
    })),
  )
  return cameras.map((camera) => cameraHealth(camera, outaged))
}

// ── Estate roll-up ──────────────────────────────────────────────────────────

/**
 * Health bands over the percentage of cameras actually streaming.
 *
 * Thresholds carried over from the reference verbatim. They are a judgement, not a
 * derivation, and they belong in one place — the reference's own dashboard
 * hardcoded 95 and 80 a second time and so had two definitions of "healthy" that
 * nothing kept in step.
 */
export const CCTV_HEALTH_BANDS = [
  { key: 'good', label: 'Healthy', min: 95 },
  { key: 'fair', label: 'Needs attention', min: 80 },
  { key: 'poor', label: 'Degraded', min: 50 },
  { key: 'critical', label: 'Critical', min: 0 },
] as const

export type CctvHealthBandKey = (typeof CCTV_HEALTH_BANDS)[number]['key']

export interface CctvHealthBand {
  readonly key: CctvHealthBandKey
  readonly label: string
  readonly min: number
}

/**
 * The band for an uptime percentage.
 *
 * A non-finite or out-of-range input lands in `critical` rather than throwing. An
 * uptime that cannot be computed is not a reassuring result, and the one direction
 * this must not fail in is towards a green number.
 */
export function cctvHealthBand(uptime: number): CctvHealthBand {
  if (!Number.isFinite(uptime)) return CCTV_HEALTH_BANDS[3]
  return CCTV_HEALTH_BANDS.find((band) => uptime >= band.min) ?? CCTV_HEALTH_BANDS[3]
}

/**
 * One decimal place, and an EMPTY estate is 100%.
 *
 * Both from the reference. Zero cameras genuinely has no cameras down, and
 * reporting 0% would put an unconfigured site at the top of every worst-first list
 * ahead of sites with real outages.
 */
const percent = (part: number, whole: number): number =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 100

export interface CameraEstateSummary {
  readonly total: number
  readonly online: number
  readonly offline: number
  readonly unknown: number
  readonly byCause: Readonly<Record<OfflineCause, number>>
  /** Streaming, but with something observed wrong with the picture. */
  readonly impaired: number
  /** Streaming and confirmed NOT being written to disk. The worst case. */
  readonly notRecording: number
  readonly healthy: number
  readonly evidential: number
  readonly orphans: number
  readonly uptime: number
  readonly band: CctvHealthBand
  /**
   * Distinct recorders presumed down.
   *
   * The number the module exists to produce. Twelve dark cameras across one
   * recorder is one job, and this is the count that says so.
   */
  readonly recorderOutages: number
}

export function cameraEstateSummary(
  healths: readonly CameraHealth[],
  outages: readonly RecorderOutage[] = [],
): CameraEstateSummary {
  const total = healths.length
  const online = healths.filter((c) => c.working).length
  const uptime = percent(online, total)

  return {
    total,
    online,
    offline: total - online,
    unknown: healths.filter((c) => c.reported === 'unknown').length,
    byCause: {
      self: healths.filter((c) => !c.working && c.cause === 'self').length,
      recorder: healths.filter((c) => !c.working && c.cause === 'recorder').length,
      // Counted for completeness so the three add up to `offline` and a caller
      // rendering the breakdown cannot silently lose a row.
      none: healths.filter((c) => !c.working && c.cause === 'none').length,
    },
    impaired: healths.filter((c) => c.working && c.observedDefects.length > 0).length,
    notRecording: healths.filter((c) => c.working && c.recording === 'not_recording').length,
    healthy: healths.filter((c) => c.healthy).length,
    evidential: healths.filter((c) => c.evidential).length,
    orphans: healths.filter((c) => c.orphan).length,
    uptime,
    band: cctvHealthBand(uptime),
    recorderOutages: outages.length,
  }
}

// ── Health checks: when the next one is due ─────────────────────────────────

/**
 * The warning window for a check, in days.
 *
 * Seven, not equipment's thirty, and the difference is the point. A refill window
 * is thirty days because it has to cover raising a purchase order and booking a
 * contractor. A camera check is a walk-round task, and a thirty-day warning on a
 * thirty-day cadence would leave every camera permanently amber the day after it
 * was checked — a list where everything is a warning is a list nobody reads.
 *
 * It is also clamped against the camera's own interval below, because a camera
 * checked weekly cannot have a seven-day notice period either.
 */
export const CHECK_DUE_SOON_DAYS = 7

export interface CheckDueState {
  readonly level: DueLevel
  /** The day the next check falls due, or null when nothing is scheduled. */
  readonly dueOn: CalendarDate | null
  /** Days until it is due. Negative when overdue, null when unknown. */
  readonly daysUntil: number | null
  readonly lastCheckedOn: CalendarDate | null
}

/**
 * The warning window actually applied to a camera.
 *
 * `interval - 1` so a camera checked today is never immediately "due soon": with
 * an interval of 3 and a window of 3, the check due in three days would be inside
 * the window the moment it was completed, and the camera would never leave amber.
 */
export function checkWarningWindow(intervalDays: number): number {
  if (!Number.isFinite(intervalDays) || intervalDays <= 0) return 0
  return Math.max(0, Math.min(CHECK_DUE_SOON_DAYS, Math.floor(intervalDays) - 1))
}

/**
 * When the next health check is due, and how late it is.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   never checked, or an unusable interval → 'unknown'  (dueOn null)
 *   dueOn <  today                         → 'overdue'  (daysUntil negative)
 *   dueOn == today                         → 'due_soon' (daysUntil 0)
 *   0 < daysUntil <= warning window        → 'due_soon'
 *   daysUntil >  warning window            → 'ok'
 *
 * A camera due TODAY is `due_soon`, not overdue: the day something is due is still
 * a day in which to do it. The day after is overdue, with no gap — every date
 * falls in exactly one bucket.
 *
 * A camera that has NEVER been checked is 'unknown', not 'overdue'. That is
 * deliberate and is the opposite of the tempting choice. 'overdue' asserts that a
 * deadline passed, and for a camera commissioned this morning that is false; the
 * honest statement is that nobody has established anything about it. `unknown`
 * ranks between due_soon and ok in DUE_LEVEL_RANK precisely so it cannot hide at
 * the bottom of a worst-first list.
 */
export function checkDueState(
  camera: Pick<Camera, 'checkIntervalDays' | 'checks'>,
  today: CalendarDate,
): CheckDueState {
  // A malformed `today` is a programming error, and the wrong answer to it is a
  // reassuring one. Reporting an entire estate as checked because a clock handed
  // us rubbish is the failure this function exists to prevent.
  if (!isCalendarDate(today)) {
    throw new TypeError(`checkDueState needs today as YYYY-MM-DD, got "${String(today)}"`)
  }

  const last = latestCheck(camera)
  const lastCheckedOn = last && isCalendarDate(last.checkedOn) ? last.checkedOn : null
  const interval = camera.checkIntervalDays

  if (lastCheckedOn === null || !Number.isFinite(interval) || interval <= 0) {
    return { level: 'unknown', dueOn: null, daysUntil: null, lastCheckedOn }
  }

  const dueOn = addDays(lastCheckedOn, Math.floor(interval))
  if (dueOn === null) return { level: 'unknown', dueOn: null, daysUntil: null, lastCheckedOn }

  const daysUntil = daysBetween(today, dueOn)
  if (daysUntil === null) return { level: 'unknown', dueOn, daysUntil: null, lastCheckedOn }

  if (daysUntil < 0) return { level: 'overdue', dueOn, daysUntil, lastCheckedOn }
  if (daysUntil <= checkWarningWindow(interval)) {
    return { level: 'due_soon', dueOn, daysUntil, lastCheckedOn }
  }
  return { level: 'ok', dueOn, daysUntil, lastCheckedOn }
}

/** How many cameras sit at each check-due level. For the list header. */
export function checkDueSummary(
  cameras: readonly Pick<Camera, 'checkIntervalDays' | 'checks'>[],
  today: CalendarDate,
): Readonly<Record<DueLevel, number>> {
  const counts: Record<DueLevel, number> = { overdue: 0, due_soon: 0, unknown: 0, ok: 0 }
  for (const camera of cameras) counts[checkDueState(camera, today).level] += 1
  return counts
}

/**
 * Worst check state first, then by name.
 *
 * The tie-break is not cosmetic: without a total order, cameras at the same level
 * swap places between renders, which reads as the register changing when it has
 * not.
 */
export function sortCamerasByCheckUrgency<
  T extends Pick<Camera, 'checkIntervalDays' | 'checks' | 'name'>,
>(cameras: readonly T[], today: CalendarDate): T[] {
  return [...cameras].sort((a, b) => {
    const rank =
      DUE_LEVEL_RANK[checkDueState(a, today).level] - DUE_LEVEL_RANK[checkDueState(b, today).level]
    return rank !== 0 ? rank : a.name.localeCompare(b.name)
  })
}

/** Re-exported so a caller renders one vocabulary of due states, not two. */
export { DUE_LEVELS as CHECK_DUE_LEVELS, DUE_LEVEL_LABELS as CHECK_DUE_LABELS, worstDueLevel }
export type { DueLevel as CheckDueLevel }

// ── Recording a health check ────────────────────────────────────────────────

/** What a checker submits. */
export interface HealthCheckInput {
  readonly checkedOn: string
  readonly reportedStatus: string
  readonly recording: string
  readonly defects: readonly string[]
  readonly note: string
}

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/**
 * Is this check usable?
 *
 * `today` is required rather than defaulted, because the rule that a check cannot
 * be dated in the future is only meaningful against the date at the SITE. A UTC
 * server and an Asia/Kolkata site disagree about the day for five and a half hours
 * out of every twenty-four, which is long enough to refuse a check somebody is
 * standing in front of the camera making.
 */
export function validateHealthCheck(
  camera: Pick<Camera, 'status' | 'commissionedOn'>,
  input: Partial<HealthCheckInput>,
  today: CalendarDate,
): FieldError[] {
  const errors: FieldError[] = []

  // A check against a decommissioned camera is almost always a check logged
  // against the wrong name. Accepting it would quietly resurrect a camera that is
  // off the wall.
  if (camera.status === 'decommissioned') {
    errors.push({
      field: 'status',
      message:
        'This camera is decommissioned, so a check cannot be recorded against it. Put it back ' +
        'in service first, or check you have the right camera.',
    })
  }

  if (blank(input.checkedOn)) {
    errors.push({ field: 'checkedOn', message: 'Say which day you checked the camera' })
  } else if (!isCalendarDate(input.checkedOn)) {
    errors.push({ field: 'checkedOn', message: 'The check date must be a date, as YYYY-MM-DD' })
  } else {
    const checkedOn = input.checkedOn
    // The reference refused a future defect date and was right to: a check dated
    // tomorrow would suppress the overdue warning for a check nobody has done.
    if (checkedOn > today) {
      errors.push({
        field: 'checkedOn',
        message:
          `A check cannot be dated in the future (${checkedOn} is after ${today}). ` +
          `Recording one would hide this camera from the overdue list for a check nobody has made.`,
      })
    }
    const commissioned = camera.commissionedOn
    if (isCalendarDate(commissioned) && checkedOn < commissioned) {
      errors.push({
        field: 'checkedOn',
        message: `The check date (${checkedOn}) is before the camera was commissioned (${commissioned}).`,
      })
    }
  }

  if (
    !blank(input.reportedStatus) &&
    !(CAMERA_REPORTED_STATUSES as readonly string[]).includes(String(input.reportedStatus))
  ) {
    errors.push({
      field: 'reportedStatus',
      message: `Status must be one of: ${CAMERA_REPORTED_STATUSES.join(', ')}`,
    })
  }

  if (
    !blank(input.recording) &&
    !(CAMERA_RECORDING_STATES as readonly string[]).includes(String(input.recording))
  ) {
    errors.push({
      field: 'recording',
      message: `Recording state must be one of: ${CAMERA_RECORDING_STATES.join(', ')}`,
    })
  }

  const codes = Array.isArray(input.defects) ? input.defects : []
  for (const code of codes) {
    if (!cameraDefectDefinition(code)) {
      errors.push({
        field: 'defects',
        message:
          `"${String(code)}" is not a camera defect. Choose from: ` +
          `${CAMERA_DEFECTS.map((d) => d.label).join(', ')}.`,
      })
    }
  }

  // A duplicated code would be counted twice by anything that lengths the list.
  if (new Set(codes).size !== codes.length) {
    errors.push({ field: 'defects', message: 'The same defect is listed more than once' })
  }

  const note = typeof input.note === 'string' ? input.note.trim() : ''
  // A bare "Other" tells whoever picks this up nothing at all. It cannot be
  // triaged, costed or actioned without walking back to the camera — which is the
  // trip the check was supposed to save.
  if (codes.includes(OTHER_CAMERA_DEFECT_CODE) && note === '') {
    errors.push({
      field: 'note',
      message:
        'Describe what you saw. "Other" on its own cannot be actioned — whoever picks this up ' +
        'has no way to know what is wrong with the camera.',
    })
  }
  if (note.length > CHECK_NOTE_MAX) {
    errors.push({
      field: 'note',
      message: `Keep the description to ${CHECK_NOTE_MAX} characters or fewer`,
    })
  }

  return errors
}

/**
 * Where a check leaves the camera's status.
 *
 * ── The routing rule ────────────────────────────────────────────────────────
 *
 *   found dark, or any observed defect → 'fault_reported'
 *   found sound                        → 'in_service'
 *   already 'under_repair' and faulty  → unchanged
 *   'decommissioned'                   → unchanged
 *
 * The interesting half is that a CLEAN check returns a camera to service, from
 * `fault_reported` and from `under_repair` alike. A repair is proved by somebody
 * looking at the camera, not by somebody clicking a button, so the observation is
 * the evidence and there is no separate "mark repaired" step to forget.
 *
 * A camera already away for repair that is checked and still faulty stays
 * `under_repair` rather than dropping back to `fault_reported` — the same
 * reasoning as an extinguisher already at the contractor: it must not reappear on
 * the list of things to send away.
 *
 * `unknown` reported status does not raise a fault. Silence is not evidence, and a
 * camera that has never answered would otherwise be filed as broken on the
 * strength of nothing.
 */
export function statusAfterHealthCheck(
  current: CameraStatus,
  check: Pick<CameraHealthCheck, 'reportedStatus' | 'recording' | 'defects'>,
): CameraStatus {
  if (current === 'decommissioned') return current

  const faulty =
    isDown(check.reportedStatus) ||
    check.recording === 'not_recording' ||
    check.defects.filter((code) => code !== '').length > 0

  if (!faulty) return 'in_service'
  return current === 'under_repair' ? 'under_repair' : 'fault_reported'
}

/**
 * Build the check entry and the status it implies.
 *
 * Pure: the id, the write instant and the actor are all supplied. Throws on a
 * defect code that does not exist rather than dropping it — a silently discarded
 * "view blocked" leaves a camera pointing at a skip and marked in service.
 */
export function applyHealthCheck(
  camera: Pick<Camera, 'status'>,
  input: HealthCheckInput,
  by: string,
  now: number,
): { readonly check: CameraHealthCheck; readonly status: CameraStatus } {
  const defects = input.defects.filter((code) => code !== '')
  for (const code of defects) {
    if (!cameraDefectDefinition(code)) {
      throw new Error(`"${code}" is not a camera defect`)
    }
  }

  const check: CameraHealthCheck = {
    id: newId('chk', now),
    checkedOn: input.checkedOn,
    checkedBy: by,
    recordedAt: new Date(now).toISOString(),
    reportedStatus: normaliseReportedStatus(input.reportedStatus),
    recording: (CAMERA_RECORDING_STATES as readonly string[]).includes(input.recording)
      ? (input.recording as CameraRecordingState)
      : 'unknown',
    defects,
    note: input.note.trim(),
  }

  return { check, status: statusAfterHealthCheck(camera.status, check) }
}

// ── Camera cross-field validation ───────────────────────────────────────────

/**
 * A camera name becomes the document id, so it has to be a legal one.
 *
 * Firestore rejects ids containing `/`, the ids `.` and `..`, and anything of the
 * form `__name__`. Catching that here turns a cryptic write failure into a message
 * beside the field somebody typed it into.
 */
export function isUsableCameraName(name: string): boolean {
  const trimmed = name.trim()
  return (
    trimmed !== '' &&
    trimmed.length <= 200 &&
    !trimmed.includes('/') &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !/^__.*__$/.test(trimmed)
  )
}

const INTEGER_FIELDS: ReadonlyArray<{
  readonly key: 'retentionDays' | 'checkIntervalDays'
  readonly label: string
  readonly min: number
  readonly max: number
}> = [
  { key: 'retentionDays', label: 'Footage kept for (days)', min: 1, max: 3650 },
  { key: 'checkIntervalDays', label: 'Check every (days)', min: 1, max: 365 },
]

/**
 * Coherence checks that sit ON TOP of validateAgainstSchema.
 *
 * This deliberately does not repeat what the schema already states —
 * requiredness, select options, lengths, numeric bounds. Run both: the schema
 * validator for the fields, this for the relationships between them and for the
 * things a field definition cannot say.
 */
export function validateCamera(input: Partial<CameraInput>): FieldError[] {
  const errors: FieldError[] = []

  if (blank(input.name)) {
    errors.push({ field: 'name', message: 'Camera name is required' })
  } else if (!isUsableCameraName(String(input.name))) {
    errors.push({
      field: 'name',
      message:
        'The camera name identifies the device and is used as its record id, so it cannot ' +
        'contain "/" or be longer than 200 characters.',
    })
  }

  if (blank(input.cameraType)) {
    errors.push({ field: 'cameraType', message: 'Camera type is required' })
  } else if (!isCameraType(input.cameraType)) {
    errors.push({
      field: 'cameraType',
      message: `Camera type must be one of: ${CAMERA_TYPES.join(', ')}`,
    })
  }

  // region and entity are copied from the site register rather than typed, so a
  // blank one means the link to the site was never made — and a camera with no
  // placement is a camera no scoped role can reach.
  for (const [field, label] of [
    ['siteId', 'Site'],
    ['region', 'Region'],
    ['entity', 'Entity'],
  ] as const) {
    if (blank(input[field])) {
      errors.push({
        field,
        message:
          `${label} is required. It is taken from the site register — a camera without it would ` +
          `be invisible to everyone scoped to that ${field === 'siteId' ? 'site' : field}.`,
      })
    }
  }

  // Both location fields are required, and the reason is worth stating: the whole
  // footage-request half of this module resolves "which camera saw it" against
  // `coverageArea`, so a camera without one is a camera that can never be found
  // when it matters, even though it is on the register.
  if (blank(input.locationDetail)) {
    errors.push({ field: 'locationDetail', message: 'Say where the camera is mounted' })
  }
  if (blank(input.coverageArea)) {
    errors.push({
      field: 'coverageArea',
      message:
        'Say what the camera covers. A footage request is matched against this, so a camera ' +
        'without it cannot be found when someone needs what it saw.',
    })
  }

  // A camera with no recorder cannot be part of the outage inference, so a whole
  // rack going dark would read as N independent camera faults.
  if (blank(input.recorderId)) {
    errors.push({
      field: 'recorderId',
      message:
        'Say which recorder this camera records to. Health is worked out down that chain — ' +
        'without it, a recorder failure reads as every one of its cameras failing separately.',
    })
  }

  for (const { key, label, min, max } of INTEGER_FIELDS) {
    const value = input[key]
    if (value === undefined || value === null) {
      errors.push({ field: key, message: `${label} is required` })
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push({ field: key, message: `${label} must be a number` })
      continue
    }
    // Rejected rather than rounded. A retention of 30.5 days is not a period
    // anyone configured, and rounding it silently would mean the stored value and
    // the typed value disagree about when footage disappears.
    if (!Number.isInteger(value)) {
      errors.push({ field: key, message: `${label} must be a whole number of days` })
      continue
    }
    if (value < min || value > max) {
      errors.push({ field: key, message: `${label} must be between ${min} and ${max}` })
    }
  }

  if (!blank(input.commissionedOn) && !isCalendarDate(input.commissionedOn)) {
    errors.push({ field: 'commissionedOn', message: 'Commissioned must be a date, as YYYY-MM-DD' })
  }

  if (input.status !== undefined && !isCameraStatus(input.status)) {
    errors.push({
      field: 'status',
      message: `Status must be one of: ${CAMERA_STATUSES.join(', ')}`,
    })
  }

  if (
    input.reportedStatus !== undefined &&
    !(CAMERA_REPORTED_STATUSES as readonly string[]).includes(input.reportedStatus)
  ) {
    errors.push({
      field: 'reportedStatus',
      message: `Reported status must be one of: ${CAMERA_REPORTED_STATUSES.join(', ')}`,
    })
  }

  return errors
}

// ── Footage requests ────────────────────────────────────────────────────────

export const FOOTAGE_REQUEST_STATUSES = [
  'requested',
  'approved',
  'refused',
  'fulfilled',
  'withdrawn',
] as const
export type FootageRequestStatus = (typeof FOOTAGE_REQUEST_STATUSES)[number]

export const FOOTAGE_REQUEST_STATUS_LABELS: Readonly<Record<FootageRequestStatus, string>> = {
  requested: 'Awaiting decision',
  approved: 'Approved',
  refused: 'Refused',
  fulfilled: 'Released',
  withdrawn: 'Withdrawn',
}

/**
 * Legal moves. A branching pipeline, not a line — see the note in schemas/cctv.ts
 * for why the shared stage machine cannot express it.
 *
 * Every terminal state is genuinely terminal. A refused request is not reopened;
 * a new one is raised, so that the refusal and the second attempt are both on the
 * record. Editing a decision out of existence is how a disclosure log stops being
 * evidence of anything.
 */
export const FOOTAGE_REQUEST_TRANSITIONS: Readonly<
  Record<FootageRequestStatus, readonly FootageRequestStatus[]>
> = {
  requested: ['approved', 'refused', 'withdrawn'],
  approved: ['fulfilled', 'withdrawn'],
  refused: [],
  fulfilled: [],
  withdrawn: [],
}

export const isFootageRequestStatus = (value: unknown): value is FootageRequestStatus =>
  typeof value === 'string' && (FOOTAGE_REQUEST_STATUSES as readonly string[]).includes(value)

/** One recorded decision on a request. Append-only. */
export interface FootageRequestDecision {
  readonly id: string
  readonly from: FootageRequestStatus
  readonly to: FootageRequestStatus
  readonly at: Instant
  readonly by: string
  /** Required for a refusal or a withdrawal; optional otherwise. */
  readonly reason: string | null
}

/**
 * A request for footage from one camera.
 *
 * ── Why `retentionDays` is copied here ──────────────────────────────────────
 *
 * It is the retention that was in force when the footage was recorded, which is
 * the only value that answers "does this footage still exist". Reading the
 * camera's current setting instead would mean that shortening a camera's retention
 * next year retroactively decides last March's footage was already gone — and a
 * refusal justified by a number that has since changed cannot be explained to
 * anybody.
 */
export interface FootageRequest extends BaseDocument {
  readonly siteId: string
  readonly region: string
  readonly entity: string

  /** The camera this is about. Its document id, so it is a stable handle. */
  readonly cameraName: string
  /** Copied at creation so a list needs no join to say where to look. */
  readonly coverageArea: string
  /** Retention in force when the footage was recorded. See above. */
  readonly retentionDays: number

  readonly purpose: string
  /** Sealed under the general key. Ciphertext at rest and in this type. */
  readonly justification: string
  /** Sealed under the general key. */
  readonly releaseTo: string
  readonly linkedRecordRef: string | null

  readonly footageFrom: CalendarDate
  readonly footageTo: CalendarDate
  readonly timeWindowNote: string | null

  readonly status: FootageRequestStatus
  readonly requestedBy: string
  readonly decidedBy: string | null
  readonly decidedAt: Instant | null
  readonly decisions: readonly FootageRequestDecision[]
}

export type FootageRequestInput = Omit<
  FootageRequest,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

export const footageRequestTarget = (
  request: Pick<FootageRequest, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: request.siteId,
  region: request.region,
  entity: request.entity,
})

// ── Retention: does the footage still exist? ─────────────────────────────────

/**
 * How close to the edge counts as "hurry".
 *
 * Three days. Short, because the window is measured against a decision that a
 * person has to make and act on, and a warning that fires a fortnight out is
 * indistinguishable from background noise by the time it matters.
 */
export const FOOTAGE_EXPIRING_SOON_DAYS = 3

export const FOOTAGE_AVAILABILITY = ['expired', 'expiring_soon', 'unknown', 'available'] as const
export type FootageAvailability = (typeof FOOTAGE_AVAILABILITY)[number]

/**
 * Ordered worst-first, and `unknown` sits between expiring_soon and available for
 * the same reason it does in DUE_LEVEL_RANK: a request whose retention cannot be
 * established is not a request anyone can promise footage for, so it must not sort
 * below one that is comfortably in date.
 */
export const FOOTAGE_AVAILABILITY_RANK: Readonly<Record<FootageAvailability, number>> = {
  expired: 0,
  expiring_soon: 1,
  unknown: 2,
  available: 3,
}

export const FOOTAGE_AVAILABILITY_LABELS: Readonly<Record<FootageAvailability, string>> = {
  expired: 'Footage gone',
  expiring_soon: 'Overwritten soon',
  available: 'Still available',
  unknown: 'Retention unknown',
}

export interface FootageWindowState {
  readonly availability: FootageAvailability
  /** The last day the OLDEST footage asked for still exists. */
  readonly expiresOn: CalendarDate | null
  /** Days until that day. Negative when already gone, null when unknown. */
  readonly daysRemaining: number | null
}

/**
 * Whether the footage a request asks for still exists.
 *
 * ── Measured from the START of the window, not the end ───────────────────────
 *
 * This is the decision that matters and it is easy to get backwards. Footage
 * recorded on day D is overwritten D + retentionDays later, so the OLDEST day
 * asked for is the first to disappear. Measuring from `footageTo` would report a
 * request for the 1st to the 20th as available on the strength of the 20th still
 * being there, and someone would approve a release of nineteen days of footage
 * that no longer exists.
 *
 * A partially-expired window is therefore reported as EXPIRED, not as available.
 * That is deliberate: telling a requester "some of it is still there, we are not
 * sure how much" is worse than telling them to narrow the window and ask again,
 * which is a thing they can actually do.
 *
 * ── The boundaries ──────────────────────────────────────────────────────────
 *
 *   unreadable dates, or retention not a positive integer → 'unknown'
 *   expiresOn <  today                                    → 'expired'
 *   0 <= daysRemaining <= FOOTAGE_EXPIRING_SOON_DAYS       → 'expiring_soon'
 *   daysRemaining >  FOOTAGE_EXPIRING_SOON_DAYS            → 'available'
 *
 * Footage expiring TODAY is `expiring_soon`, not expired: it is still there for
 * the rest of the day, and calling it gone at 00:01 refuses a request that could
 * have been served.
 */
export function footageWindowState(
  request: Pick<FootageRequest, 'footageFrom' | 'retentionDays'>,
  today: CalendarDate,
): FootageWindowState {
  if (!isCalendarDate(today)) {
    throw new TypeError(`footageWindowState needs today as YYYY-MM-DD, got "${String(today)}"`)
  }

  const retention = request.retentionDays
  if (
    !isCalendarDate(request.footageFrom) ||
    typeof retention !== 'number' ||
    !Number.isInteger(retention) ||
    retention <= 0
  ) {
    return { availability: 'unknown', expiresOn: null, daysRemaining: null }
  }

  const expiresOn = addDays(request.footageFrom, retention)
  if (expiresOn === null) return { availability: 'unknown', expiresOn: null, daysRemaining: null }

  const daysRemaining = daysBetween(today, expiresOn)
  if (daysRemaining === null) {
    return { availability: 'unknown', expiresOn, daysRemaining: null }
  }

  if (daysRemaining < 0) return { availability: 'expired', expiresOn, daysRemaining }
  if (daysRemaining <= FOOTAGE_EXPIRING_SOON_DAYS) {
    return { availability: 'expiring_soon', expiresOn, daysRemaining }
  }
  return { availability: 'available', expiresOn, daysRemaining }
}

/** Worst availability first, then oldest request first. */
export function sortFootageRequestsByUrgency<
  T extends Pick<FootageRequest, 'footageFrom' | 'retentionDays' | 'createdAt'>,
>(requests: readonly T[], today: CalendarDate): T[] {
  return [...requests].sort((a, b) => {
    const rank =
      FOOTAGE_AVAILABILITY_RANK[footageWindowState(a, today).availability] -
      FOOTAGE_AVAILABILITY_RANK[footageWindowState(b, today).availability]
    return rank !== 0 ? rank : a.createdAt.localeCompare(b.createdAt)
  })
}

// ── Raising a request ───────────────────────────────────────────────────────

/**
 * The longest window a single request may cover.
 *
 * Thirty-one days, and this is a data-protection limit rather than a technical
 * one. A disclosure of CCTV footage has to be proportionate to why it is being
 * asked for, and "the whole of last quarter, in case" is not a request anyone can
 * assess or minimise. A month is already generous for an incident whose date is
 * known; a genuinely wider search is several requests, each of which somebody has
 * to justify.
 */
export const FOOTAGE_WINDOW_MAX_DAYS = 31

/**
 * Is this request coherent?
 *
 * Deliberately does NOT validate `justification` or `releaseTo` beyond presence.
 * Both are sealed in the browser before they are sent, so by the time this runs
 * server-side they are opaque envelope strings — a length or content check here
 * would be measuring ciphertext. Their real validation happens client-side against
 * the schema, before sealing, which is where the person typing gets a message they
 * can act on. See schema-partial.ts for why that split is not security theatre.
 */
export function validateFootageRequest(
  input: Partial<FootageRequestInput>,
  camera: Pick<Camera, 'commissionedOn' | 'retentionDays'> | null,
  today: CalendarDate,
): FieldError[] {
  const errors: FieldError[] = []

  if (blank(input.cameraName)) {
    errors.push({ field: 'cameraName', message: 'A footage request has to name a camera' })
  }
  if (blank(input.purpose)) {
    errors.push({ field: 'purpose', message: 'Say why the footage is needed' })
  }
  if (blank(input.justification)) {
    errors.push({
      field: 'justification',
      message:
        'Say what you are looking for. An approver cannot weigh a request that does not say, ' +
        'and a release that was never justified cannot be defended afterwards.',
    })
  }
  if (blank(input.releaseTo)) {
    errors.push({ field: 'releaseTo', message: 'Say who the footage will be released to' })
  }

  const from = input.footageFrom
  const to = input.footageTo

  if (blank(from)) {
    errors.push({ field: 'footageFrom', message: 'Say the first day of footage you need' })
  } else if (!isCalendarDate(from)) {
    errors.push({ field: 'footageFrom', message: 'Footage from must be a date, as YYYY-MM-DD' })
  }
  if (blank(to)) {
    errors.push({ field: 'footageTo', message: 'Say the last day of footage you need' })
  } else if (!isCalendarDate(to)) {
    errors.push({ field: 'footageTo', message: 'Footage to must be a date, as YYYY-MM-DD' })
  }

  if (!isCalendarDate(from) || !isCalendarDate(to)) return errors

  if (to < from) {
    errors.push({
      field: 'footageTo',
      message: `The window ends (${to}) before it starts (${from}).`,
    })
  }

  // Footage for a day that has not happened yet does not exist. Accepting it
  // would produce a request nobody can ever fulfil and an availability figure
  // computed from a fiction.
  if (from > today) {
    errors.push({
      field: 'footageFrom',
      message: `Footage cannot be requested for ${from} — that day has not happened yet.`,
    })
  }
  if (to > today) {
    errors.push({
      field: 'footageTo',
      message:
        `Footage cannot be requested up to ${to} — that day has not happened yet. ` +
        `Use today (${today}) if you need everything so far.`,
    })
  }

  const span = daysBetween(from, to)
  if (span !== null && span + 1 > FOOTAGE_WINDOW_MAX_DAYS) {
    errors.push({
      field: 'footageTo',
      message:
        `A single request covers at most ${FOOTAGE_WINDOW_MAX_DAYS} days; this one covers ` +
        `${span + 1}. A disclosure has to be proportionate to the reason for it — narrow the ` +
        `window, or raise separate requests that each say why.`,
    })
  }

  if (camera) {
    const commissioned = camera.commissionedOn
    if (isCalendarDate(commissioned) && from < commissioned) {
      errors.push({
        field: 'footageFrom',
        message:
          `The window starts on ${from}, before this camera was commissioned (${commissioned}). ` +
          `There is nothing recorded from before it was installed.`,
      })
    }

    // Refused at the point of RAISING, not just at approval. A request whose
    // footage is already gone the day it is typed wastes the requester's time and
    // an approver's, and the requester is the only person who can still do
    // something about it — narrow the window, or accept it is gone.
    const state = footageWindowState(
      { footageFrom: from, retentionDays: camera.retentionDays },
      today,
    )
    if (state.availability === 'expired') {
      errors.push({
        field: 'footageFrom',
        message:
          `This camera keeps footage for ${camera.retentionDays} days, so footage from ${from} ` +
          `was overwritten on ${state.expiresOn ?? 'an earlier date'}. There is nothing left to ` +
          `release for that day.`,
      })
    }
  }

  return errors
}

// ── Deciding a request ──────────────────────────────────────────────────────

export type FootageDecisionRefusal =
  | 'unknown_from'
  | 'unknown_to'
  | 'same_status'
  | 'not_allowed'
  | 'reason_required'
  | 'self_approval'
  | 'footage_expired'

export const FOOTAGE_DECISION_MESSAGES: Readonly<Record<FootageDecisionRefusal, string>> = {
  unknown_from:
    'This request is in a status this version does not recognise, so no decision on it can be ' +
    'checked. An Admin needs to look at it directly.',
  unknown_to: 'That is not a status a footage request can be in.',
  same_status: 'The request is already in that status.',
  not_allowed:
    'That decision is not available from the request’s current status. A refused, released or ' +
    'withdrawn request is final — raise a new one rather than reopening it, so that both the ' +
    'refusal and the second attempt stay on the record.',
  reason_required:
    'Say why. A refusal or a withdrawal with no reason is unreadable to whoever picks it up, and ' +
    'unanswerable if the requester asks why they were turned down.',
  self_approval:
    'You raised this request, so you cannot approve it. Someone else with authority over this ' +
    'site has to weigh it — a release nobody but the requester agreed to is not a controlled ' +
    'disclosure.',
  footage_expired:
    'The footage this request asks for has already been overwritten, so approving it would ' +
    'authorise a release of nothing. Refuse it and ask the requester to narrow the window if ' +
    'anything is still in range.',
}

/**
 * Why this decision is refused, or null if it may proceed.
 *
 * ── The two rules that are not about the state machine ───────────────────────
 *
 * SELF-APPROVAL IS REFUSED. Releasing footage of identifiable people is a
 * disclosure decision, and a decision one person both asks for and grants is not a
 * control. This is enforced here rather than through permissions because the
 * permission vocabulary in rbac.ts has no `approve` action and this module does not
 * own that file — so separation of duties carries the control instead. Noted as a
 * follow-up.
 *
 * APPROVING EXPIRED FOOTAGE IS REFUSED. An approval whose footage is already gone
 * authorises the release of nothing, and it is worse than useless: it closes the
 * request in the "granted" column of a disclosure log while the requester still has
 * nothing. Refusal has to be the honest outcome, and it leaves a reason on the
 * record.
 *
 * Withdrawal is deliberately exempt from the expiry rule. A requester tidying up a
 * request that can no longer be served must not be blocked from doing so.
 */
export function refuseFootageDecision(
  request: Pick<FootageRequest, 'status' | 'requestedBy' | 'footageFrom' | 'retentionDays'>,
  to: string,
  by: string,
  reason: string | null,
  today: CalendarDate,
): FootageDecisionRefusal | null {
  if (!isFootageRequestStatus(request.status)) return 'unknown_from'
  if (!isFootageRequestStatus(to)) return 'unknown_to'
  if (request.status === to) return 'same_status'
  if (!FOOTAGE_REQUEST_TRANSITIONS[request.status].includes(to)) return 'not_allowed'

  if ((to === 'refused' || to === 'withdrawn') && (reason === null || reason.trim() === '')) {
    return 'reason_required'
  }

  if (to === 'approved') {
    if (by === request.requestedBy) return 'self_approval'
    if (footageWindowState(request, today).availability === 'expired') return 'footage_expired'
  }

  // Fulfilment is checked too. A request approved on Monday whose footage went on
  // Tuesday must not be marked released on Wednesday — that would put a hand-over
  // that did not happen on the record.
  if (to === 'fulfilled' && footageWindowState(request, today).availability === 'expired') {
    return 'footage_expired'
  }

  return null
}

/**
 * Apply a decision, returning only the fields to write.
 *
 * Only the changed fields rather than a whole record, so a caller cannot
 * accidentally overwrite something else in the same update. Throws on a refused
 * decision: reaching here with an illegal one is a programming error, because
 * refuseFootageDecision is the check.
 */
export function applyFootageDecision(
  request: Pick<
    FootageRequest,
    'status' | 'requestedBy' | 'footageFrom' | 'retentionDays' | 'decisions'
  >,
  to: FootageRequestStatus,
  by: string,
  now: number,
  reason: string | null,
  today: CalendarDate,
): Pick<FootageRequest, 'status' | 'decidedBy' | 'decidedAt' | 'decisions'> {
  const refusal = refuseFootageDecision(request, to, by, reason, today)
  if (refusal) {
    throw new Error(`Illegal footage decision ${request.status} → ${to}: ${refusal}`)
  }

  const at = new Date(now).toISOString()
  const entry: FootageRequestDecision = {
    id: newId('fd', now),
    from: request.status,
    to,
    at,
    by,
    reason: reason !== null && reason.trim() !== '' ? reason.trim() : null,
  }

  return {
    status: to,
    decidedBy: by,
    decidedAt: at,
    decisions: [...request.decisions, entry],
  }
}

/** Decisions newest first. Append-only, so this never mutates. */
export const decisionsNewestFirst = (
  request: Pick<FootageRequest, 'decisions'>,
): readonly FootageRequestDecision[] =>
  [...request.decisions].sort((a, b) => b.at.localeCompare(a.at))

/** A request still waiting on someone. Used for the list header and the badge. */
export const isFootageRequestOpen = (status: FootageRequestStatus): boolean =>
  status === 'requested' || status === 'approved'

// ── Authority ───────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads
// as intent, and so there is no temptation to reach for a role name. There is
// deliberately no hasRole() in rbac.ts and this module adds no substitute.
//
// Worth stating for this module specifically: a Site Admin CAN create and edit
// cameras and record checks at their own site — walking the round is the job. What
// a Site Admin cannot do is take a camera off the register, because
// `delete:cctv` is excluded from SITE_ADMIN_WRITABLE. An Employee holds
// `view:cctv` and nothing else, which means an Employee can see the register and
// cannot raise a footage request.

export const canViewCctv = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:cctv', target)

export const canCreateCamera = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:cctv', target)

/**
 * May this principal edit this camera, given where it is and where it would end up?
 *
 * Both placements are required, for the same reason as canUpdateSite and
 * canUpdateEquipment: checking only the incoming placement would let a North
 * Region Admin move another region's camera into their own scope, and checking
 * only the existing one would let them push a camera out of anyone else's
 * oversight. Moving a camera between sites in different regions or entities needs
 * authority over both.
 */
export const canUpdateCamera = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean => can(principal, 'edit:cctv', existing) && can(principal, 'edit:cctv', incoming)

/** Recording a check is an edit to the camera, not a separate capability. */
export const canRecordHealthCheck = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:cctv', target)

/**
 * Decommissioning a camera. Soft delete only — nothing here is ever hard-deleted.
 *
 * `delete:cctv` is deliberately narrower than edit: a Site Admin holds create and
 * edit but not delete, so removing a camera from the register — and with it the
 * record of what was covered — is a decision for the wider-scoped admins.
 */
export const canDecommissionCamera = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:cctv', target)

/** Raising a footage request is authoring a record about this site's cameras. */
export const canRequestFootage = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:cctv', target)

/**
 * Deciding a footage request.
 *
 * The permission is `edit:cctv`, which a Site Admin holds. The control that stops
 * a Site Admin releasing footage on their own say-so is the separation-of-duties
 * rule in refuseFootageDecision, not this check — see the note there for why the
 * permission table could not carry it.
 */
export const canDecideFootageRequest = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:cctv', target)
