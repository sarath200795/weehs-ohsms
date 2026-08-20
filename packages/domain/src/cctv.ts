// ─────────────────────────────────────────────────────────────────────────────
// CCTV management — the camera register, its health, and footage requests.
//
// ── What is NOT in this file, and why ────────────────────────────────────────
//
// The capture form is not here. Every field, its type, its options and its
// conditional visibility live in schemas/cctv.ts and are rendered by SchemaForm
// and validated by validateAgainstSchema. Writing per-field validators here would
// give the platform two things that can disagree about what a valid camera is.
//
// What IS here is everything a schema cannot express:
//
//   1. THE HEALTH CASCADE — why a camera is dark. Twelve cameras that went out
//      together on one DVR are ONE fault, and reporting them as twelve is how
//      twelve site visits get booked to fix one rack. This is the reference
//      module's central insight and the reason this file is worth reading.
//
//   2. THE DEFECT REGISTER — what a person saw on a monitor, and the day they saw
//      it. Independent of connectivity: a camera can stream perfectly and be
//      pointed at a wall.
//
//   3. DUE STATE — computed from the last check and the camera's interval, never
//      stored. A stored "compliant" flag needs a nightly job to stay true, and the
//      morning it fails to run the whole estate reports as checked.
//
//   4. FOOTAGE RETENTION — whether the footage a request asks for still exists.
//      Also computed, for the same reason, and it is the fact the entire request
//      lifecycle turns on: an approval granted after the window has closed hands
//      over nothing at all.
//
//   5. AUTHORITY — thin wrappers over can(), so a caller asks "may this principal
//      do this here", never "what role is this".
//
// ── There is no camera lifecycle, and that is the point ──────────────────────
//
// An earlier version of this file carried a four-state lifecycle
// (`in_service → fault_reported → under_repair → in_service`, plus
// `decommissioned`) with its own transition table, its own refusal messages and
// its own SLAs. None of it existed in the reference module, which says so in as
// many words: it has no workflow or stage field on any device, and a camera
// becomes healthy again the moment its defect list empties.
//
// It is gone. A camera now has exactly what the reference gave it: a REPORTED
// status of online / offline / unknown, a list of observed defects, and the day
// those defects were reported. Everything else — whether it is actually usable,
// what to go and fix, whether a check is overdue — is derived and never stored.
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
import { CAMERA_STATUSES, CAMERA_TYPES, type CameraStatus } from './schemas/cctv'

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

// The module ids and the status vocabulary are re-exported from the schema file
// rather than declared again here. Two constants for one string is how a
// `getSchema('cctv')` and a `moduleId: 'cctvCameras'` end up in the same codebase
// with the schema lookup silently returning null — and two copies of a status list
// is how a rule tests a value no record ever carries.
export {
  CAMERA_STATUSES,
  CAMERA_STATUS_LABELS,
  CCTV_MODULE_ID,
  CCTV_FOOTAGE_REQUEST_MODULE_ID,
} from './schemas/cctv'
export type { CameraStatus } from './schemas/cctv'

export type CameraType = (typeof CAMERA_TYPES)[number]

export const isCameraType = (value: unknown): value is CameraType =>
  typeof value === 'string' && (CAMERA_TYPES as readonly string[]).includes(value)

export const isCameraStatus = (value: unknown): value is CameraStatus =>
  typeof value === 'string' && (CAMERA_STATUSES as readonly string[]).includes(value)

// ── Reported status ──────────────────────────────────────────────────────────
//
// What the device itself last said, as distinct from whether it is actually
// working. The two are kept apart throughout this file, because folding them
// together is what produces a dashboard that blames forty cameras for one switch.

/**
 * Coerce whatever a person or an integration wrote into one of three values.
 *
 * The synonym table is the reference's, verbatim — its `normalizeStatus` for CSV
 * import and its `norm` in the health pass, unioned, because the reference used
 * two lists for one job and the shorter one was simply the one nobody had needed
 * to extend yet. Monitoring exports and hand-typed spreadsheets both land in this
 * field.
 *
 * Anything unrecognised becomes `unknown` rather than being guessed at in either
 * direction: reading "degraded" as online would hide a fault, and reading it as
 * offline would invent one. A BLANK value is also `unknown` — the reference's own
 * rule, and the honest one: nobody has checked.
 */
export function normaliseCameraStatus(value: unknown): CameraStatus {
  const text = String(value ?? '').trim().toLowerCase()
  if (['online', 'up', 'active', 'working', 'ok', 'yes'].includes(text)) return 'online'
  if (['offline', 'down', 'inactive', 'not working', 'faulty', 'no'].includes(text)) {
    return 'offline'
  }
  return 'unknown'
}

/**
 * Unknown counts as WORKING.
 *
 * The reference's rule, kept for its reason: a camera that has never checked in is
 * not evidence of a fault, and treating silence as failure would make the estate
 * figure lurch every time someone adds a row before the device is commissioned.
 * Unknown is counted separately in the roll-up so it cannot hide behind that.
 */
const isDown = (status: CameraStatus): boolean => status === 'offline'

// ── Recording state ──────────────────────────────────────────────────────────

/**
 * Whether this camera's stream is actually being written to disk.
 *
 * The reference carried this as a DVR-level defect (`recording_failure`, "Not
 * recording"). It is a per-camera fact here because there is no DVR register to
 * hang it on, and because that is the granularity a footage request depends on: a
 * recorder writing 15 of its 16 channels is fine by any DVR-level measure and
 * useless for the one camera that matters.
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

// ── Observed defects ────────────────────────────────────────────────────────

export interface CameraDefectDefinition {
  readonly code: string
  readonly label: string
  /**
   * Derived from connectivity rather than seen by a person.
   *
   * Only `offline` is, and it is never hand-entered and never stored: the
   * reference stripped it on every write so a camera could not be marked offline
   * while it was happily streaming. It stays in the list because it is shown on
   * the chips and in exports — it is a real thing to display, just not a real
   * thing to record.
   */
  readonly derived: boolean
  /**
   * Whether this fault stops the camera being useful as evidence.
   *
   * Not in the reference, which carried a display `tone` instead. Held as data
   * next to the fault rather than as a switch statement in whichever caller
   * happens to handle a check — the same reasoning as `triggersRefill` on an
   * equipment defect. A blocked view and a slightly wrong angle both need fixing;
   * only one of them means the footage is worthless.
   */
  readonly blindsCamera: boolean
}

/**
 * Camera defects. The reference's CAMERA_DEFECTS, verbatim.
 *
 * Four entries, three of them pickable. The labels are the reference's own words,
 * including "Angle not proper" — which reads oddly in British English and is
 * reproduced anyway, because it is what the people using the reference see on
 * their screens and a silent rewording would make two systems disagree about the
 * name of the same fault.
 *
 * An earlier version of this file added an `other` code with a mandatory note.
 * That was an invention: the reference kept this list short on purpose, and an
 * `other` bucket is where a fault vocabulary goes to stop being reportable. It has
 * been removed, and the note field survives on its own for anything that needs
 * describing.
 */
export const CAMERA_DEFECTS: readonly CameraDefectDefinition[] = [
  { code: 'offline', label: 'Offline', derived: true, blindsCamera: true },
  { code: 'blur', label: 'Blur', derived: false, blindsCamera: true },
  { code: 'blocked', label: 'Blocked', derived: false, blindsCamera: true },
  { code: 'angle', label: 'Angle not proper', derived: false, blindsCamera: false },
]

/** The ones a person can raise by hand. The reference's REPORTABLE_CAMERA_DEFECTS. */
export const REPORTABLE_CAMERA_DEFECTS: readonly CameraDefectDefinition[] =
  CAMERA_DEFECTS.filter((d) => !d.derived)

export const cameraDefectDefinition = (code: string): CameraDefectDefinition | null =>
  CAMERA_DEFECTS.find((d) => d.code === code) ?? null

export const isReportableDefect = (code: string): boolean =>
  REPORTABLE_CAMERA_DEFECTS.some((d) => d.code === code)

/** Notes are capped so a pasted email cannot bloat the document. */
export const CHECK_NOTE_MAX = 2000

// ── When a defect was reported ──────────────────────────────────────────────
//
// The reference's defectDate.js, reproduced. Its header states the case better
// than a paraphrase would: `updatedAt` cannot answer this, because it moves every
// time anyone renames a camera or corrects an IP address — so a lens smeared in
// March would read as reported in July, and every month chart built on it would be
// wrong in a way nobody could see.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * A stored report date, or '' for anything that is not a plain YYYY-MM-DD.
 *
 * Everything that is not a date becomes '' rather than throwing: records that
 * predate this field have nothing in it at all, and they must survive a read, not
 * break one.
 */
export const asReportedOn = (value: unknown): string => {
  const text = String(value ?? '').trim()
  return ISO_DATE.test(text) ? text : ''
}

/**
 * The report date to carry after a camera's defect list is edited.
 *
 * Raising the first defect on a clean camera dates it to the day of the
 * observation, because that is nearly always right and nobody would type it
 * otherwise. Clearing the last one blanks it, so a date never outlives the fault
 * it describes.
 *
 * Everything else keeps what is already there — including blank. Adding a second
 * defect to a camera does not re-date the first, and a record that arrived without
 * a date is left without one rather than being given today's: defects are
 * routinely entered days after the walk-round that found them, and an invented
 * date is indistinguishable from a recorded one once it is stored.
 *
 * `today` is a parameter, not a clock read. The reference defaulted it to
 * `new Date()`; here the caller passes the day of the OBSERVATION, which is the
 * reference's own stated intent ("the day the fault was found, not the day it was
 * typed in") and is not the same day when a Friday round is entered on Monday.
 */
export function nextReportedOn(args: {
  readonly before: readonly string[]
  readonly after: readonly string[]
  readonly current: string
  readonly today: CalendarDate
}): string {
  if (args.after.length === 0) return ''
  if (args.before.length === 0) return asReportedOn(args.today)
  return asReportedOn(args.current)
}

// ── The stored records ──────────────────────────────────────────────────────

/**
 * One recorded physical check of a camera.
 *
 * Appended; never edited or removed. The reference had no check log at all — it
 * stored only the camera's current defect list — so this whole structure is an
 * addition, kept because "was the loading bay covered on the 4th" is a question
 * only a history can answer. The reference's live `defects` and `defectReportedOn`
 * are stored alongside it and remain the camera's current state, exactly as they
 * were there.
 */
export interface CameraHealthCheck {
  /**
   * Required, and never an array index. A tracker using a position in an array as
   * its handle writes to the wrong row the moment anything is inserted — see the
   * header of action.ts for the bug that produced.
   */
  readonly id: string
  /** The day the camera was LOOKED AT, which is not the day this was typed in. */
  readonly checkedOn: CalendarDate
  readonly checkedBy: string
  /** When the record was written, as opposed to when the check happened. */
  readonly recordedAt: Instant
  readonly status: CameraStatus
  readonly recording: CameraRecordingState
  /** Reportable codes from CAMERA_DEFECTS. Empty means the camera was found sound. */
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
  /**
   * The site's name, denormalised at write time.
   *
   * The reference denormalised it onto every device so exports and the health
   * roll-up read without a join, and set it from the site picker rather than by
   * hand. Same here, and it is never a capture field.
   */
  readonly siteName: string

  /** Also the document id — the label on the device is its natural key. */
  readonly name: string
  readonly cameraType: CameraType
  /**
   * The reference stores this and offers NO input for it: the add/edit modal's
   * "Make / model" box writes only `model`, and `make` arrives solely through the
   * CSV import. That import is not built here, so on this system the field is
   * stored, readable, and has no capture path at all.
   *
   * It is kept rather than dropped so that a record imported from a reference
   * estate lands intact. Recorded as a gap, not fixed here: splitting the label
   * would be exactly the silent improvement the replication decision ruled out.
   */
  readonly make: string | null
  readonly model: string | null

  /** Free text: "where it points — the thing a guard would say". */
  readonly location: string

  /** The recorder this camera records to. Health cascades down this link. */
  readonly dvrId: string
  readonly channel: string | null
  readonly ipAddress: string | null
  readonly retentionDays: number
  readonly checkIntervalDays: number
  readonly commissionedOn: CalendarDate | null
  readonly notes: string | null

  /** What the camera last said about itself. The module's ONLY status axis. */
  readonly status: CameraStatus
  /**
   * When the status last moved.
   *
   * The reference wrote this from a separate `setStatus` path so a monitoring poll
   * could not clobber hand-maintained inventory fields. There is no poll here yet,
   * so it moves when a check or an edit changes the status — but the field exists
   * because a status with no timestamp cannot be told from a stale one.
   */
  readonly statusAt: Instant | null
  readonly recording: CameraRecordingState

  /**
   * Faults standing against the camera right now. Reportable codes only.
   *
   * Live state, the reference's way: the current list, not a derivation over a
   * history. `offline` is never in here — it is derived from `status` in
   * `cameraHealth`, so nothing can claim a streaming camera is offline.
   */
  readonly defects: readonly string[]
  /** The day those defects were found. '' when there are none. */
  readonly defectReportedOn: string

  /** Append-only. Our addition; see CameraHealthCheck. */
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

/**
 * What to actually go and fix. The reference's CAUSE enum, verbatim.
 *
 * `self` means this camera is the problem. `dvr` and `meraki` mean it is a
 * casualty of something upstream and must not be counted as its own fault — which
 * is the distinction the whole module exists to make. `none` is a working device.
 *
 * An earlier version of this file collapsed `dvr` and `meraki` into one
 * `recorder`, on the grounds that this system has no Meraki register to blame. It
 * has been restored: the two send a technician to two different places — a rack in
 * a cupboard and a switch in a comms room — and the evidence to tell them apart is
 * available without the register (see presumedSiteOutages).
 */
export const OFFLINE_CAUSES = ['self', 'dvr', 'meraki', 'none'] as const
export type OfflineCause = (typeof OFFLINE_CAUSES)[number]

/** The reference's CAUSE_LABEL, verbatim — including the em-dash for `none`. */
export const OFFLINE_CAUSE_LABELS: Readonly<Record<OfflineCause, string>> = {
  self: 'Device fault',
  dvr: 'DVR down',
  meraki: 'Meraki down',
  none: '—',
}

/**
 * How many cameras must be dark together before something upstream is blamed.
 *
 * Two, and the number matters. With ONE dark camera on a DVR there is no way to
 * tell a failed camera from a failed recorder, and guessing "recorder" would send
 * a technician to the rack when the thing that is broken is on the wall. With two
 * or more going out together and none of that recorder's cameras still answering,
 * a single shared cause is overwhelmingly the better explanation than two
 * independent simultaneous failures.
 */
export const OUTAGE_MIN_CAMERAS = 2

export interface RecorderOutage {
  readonly dvrId: string
  readonly cameras: number
}

export interface SiteNetworkOutage {
  readonly siteId: string
  /** How many distinct recorders at the site went dark together. */
  readonly dvrs: number
  readonly cameras: number
}

/** Both inferences, computed once and passed down to the per-camera pass. */
export interface PresumedOutages {
  readonly dvrs: ReadonlySet<string>
  readonly sites: ReadonlySet<string>
}

export const NO_PRESUMED_OUTAGES: PresumedOutages = { dvrs: new Set(), sites: new Set() }

type OutageFacts = Pick<Camera, 'dvrId' | 'siteId' | 'status'>

/**
 * ── The register the reference had, and this system does not ─────────────────
 *
 * The reference kept a second and third register — DVRs and Meraki switches, each
 * with its own reported status — and cascaded health DOWN the chain: a dead switch
 * darkens every DVR at its site, and a dead DVR darkens every camera on it. That
 * is strictly more information than anything below can produce.
 *
 * Those two registers are not built here, and that is a real gap rather than a
 * design improvement. It is recorded as one. What follows infers the same two
 * upstream causes from the cameras alone, which is the only evidence available:
 *
 *   · every camera on one DVR dark, two or more of them  → that DVR is down
 *   · every camera at one SITE dark, across two or more
 *     distinct DVRs                                       → the site network is down
 *
 * The second rule is what recovers the reference's `meraki` cause. Two separate
 * recorders failing at the same moment at the same site is not two coincidences,
 * it is the thing above both of them — which is exactly what a Meraki outage looks
 * like from below.
 *
 * What is genuinely lost: this cannot distinguish "the DVR died" from "all twelve
 * of its cameras really did fail at once", and it cannot notice a recorder that is
 * down while its cameras still report a stale `online`. So a monitoring
 * integration writing camera statuses stays necessary, and this is not a
 * substitute for one.
 */
export function presumedSiteOutages(cameras: readonly OutageFacts[]): SiteNetworkOutage[] {
  const bySite = new Map<string, { total: number; offline: number; dvrs: Set<string> }>()

  for (const camera of cameras) {
    const siteId = camera.siteId.trim()
    if (siteId === '') continue
    const entry = bySite.get(siteId) ?? { total: 0, offline: 0, dvrs: new Set<string>() }
    entry.total += 1
    if (isDown(camera.status)) entry.offline += 1
    const dvrId = camera.dvrId.trim()
    if (dvrId !== '') entry.dvrs.add(dvrId)
    bySite.set(siteId, entry)
  }

  const outages: SiteNetworkOutage[] = []
  for (const [siteId, entry] of bySite) {
    // Two distinct recorders, not two cameras. A site with one DVR that has gone
    // dark IS one DVR outage, and calling it a network outage would send somebody
    // to the wrong room.
    if (entry.total >= OUTAGE_MIN_CAMERAS && entry.offline === entry.total && entry.dvrs.size >= 2) {
      outages.push({ siteId, dvrs: entry.dvrs.size, cameras: entry.total })
    }
  }
  return outages.sort((a, b) => b.cameras - a.cameras || a.siteId.localeCompare(b.siteId))
}

/**
 * Recorders presumed down, excluding those under a site the network has darkened.
 *
 * The exclusion reproduces the reference's precedence exactly: a camera under a
 * Meraki-darkened DVR reads "Meraki down", not "DVR down", because otherwise
 * fixing the DVR becomes the recommended action for a DVR nobody has touched.
 */
export function presumedDvrOutages(cameras: readonly OutageFacts[]): RecorderOutage[] {
  const darkSites = new Set(presumedSiteOutages(cameras).map((o) => o.siteId))
  const byDvr = new Map<string, { total: number; offline: number }>()

  for (const camera of cameras) {
    const dvrId = camera.dvrId.trim()
    if (dvrId === '') continue
    if (darkSites.has(camera.siteId.trim())) continue

    const entry = byDvr.get(dvrId) ?? { total: 0, offline: 0 }
    entry.total += 1
    if (isDown(camera.status)) entry.offline += 1
    byDvr.set(dvrId, entry)
  }

  const outages: RecorderOutage[] = []
  for (const [dvrId, entry] of byDvr) {
    if (entry.total >= OUTAGE_MIN_CAMERAS && entry.offline === entry.total) {
      outages.push({ dvrId, cameras: entry.total })
    }
  }
  // Worst first, then by id for a stable order — without the tie-break the list
  // reorders between renders and reads as the data changing when it has not.
  return outages.sort((a, b) => b.cameras - a.cameras || a.dvrId.localeCompare(b.dvrId))
}

export const presumedOutages = (cameras: readonly OutageFacts[]): PresumedOutages => ({
  dvrs: new Set(presumedDvrOutages(cameras).map((o) => o.dvrId)),
  sites: new Set(presumedSiteOutages(cameras).map((o) => o.siteId)),
})

/** The device a dark camera's fault actually belongs to. */
export interface BlamedOn {
  readonly kind: 'dvr' | 'meraki'
  /** The DVR's id, or the site whose network is presumed down. */
  readonly id: string
}

export interface CameraHealth {
  readonly name: string
  readonly reported: CameraStatus
  /** Whether it is actually usable, once the DVR and the site network are counted. */
  readonly effective: CameraStatus
  readonly cause: OfflineCause
  /** The device to go and look at, when that is not this camera. */
  readonly blamedOn: BlamedOn | null
  /** Faults a person saw. Never includes `offline`. */
  readonly observedDefects: readonly string[]
  /** Everything shown on the chips, INCLUDING the derived `offline`. */
  readonly defects: readonly string[]
  readonly recording: CameraRecordingState
  /** Streaming. */
  readonly working: boolean
  /** Streaming, recording, and nothing observed wrong with the picture. */
  readonly healthy: boolean
  /** Usable as evidence: streaming, recording, and not blinded. */
  readonly evidential: boolean
  /**
   * No DVR recorded against it — a data fault, not a device fault.
   *
   * The reference meant something narrower and stricter by this word: a camera
   * whose `dvrId` was SET but did not resolve to a row in its DVR register. A
   * camera with no dvrId at all was not an orphan there, because its picker made
   * that state hard to reach.
   *
   * With no DVR register here, "points at a DVR that does not exist" is not a
   * question that can be asked, so the flag carries the nearest fact that can be:
   * no recorder recorded at all. Both mean the same thing operationally — this
   * camera is outside the cascade, so a whole rack going dark would read as N
   * separate camera failures.
   */
  readonly orphan: boolean
}

/**
 * The defects standing against a camera right now.
 *
 * `offline` is filtered out on the way in as well as on the way out. It can never
 * be stored, but a record imported from the reference's own schema would carry it,
 * and a streaming camera permanently flagged offline is the exact failure the
 * reference guarded against on every write.
 */
export function openCameraDefects(camera: Pick<Camera, 'defects'>): readonly string[] {
  return camera.defects.filter((code) => code !== '' && code !== 'offline')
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
 * One camera's health, given what is presumed down above it.
 *
 * ── Precedence, and where it differs from the reference ──────────────────────
 *
 * The reference ran nearest-first and blamed the camera itself whenever the camera
 * reported offline, even under a dead DVR, because it had the DVR's own status as
 * independent evidence. Here the outage is INFERRED from the cameras, so that rule
 * would defeat the inference entirely: every camera in a wholly-dark group reports
 * offline, so every one of them would be its own fault and the group would never
 * be recognised as one.
 *
 * So the order is reversed for exactly the case the inference covers — a dark
 * camera whose whole group is dark is attributed upstream; a dark camera with
 * working siblings is its own fault. Between the two upstream causes the
 * reference's own precedence is kept intact: the site network outranks the DVR, so
 * a camera under a network-darkened DVR reads "Meraki down".
 */
export function cameraHealth(
  camera: Pick<Camera, 'name' | 'dvrId' | 'siteId' | 'status' | 'recording' | 'defects'>,
  outages: PresumedOutages = NO_PRESUMED_OUTAGES,
): CameraHealth {
  const reported = camera.status
  const dvrId = camera.dvrId.trim()
  const siteId = camera.siteId.trim()
  const orphan = dvrId === ''
  const down = isDown(reported)

  let cause: OfflineCause = 'none'
  let blamedOn: BlamedOn | null = null
  if (down) {
    if (siteId !== '' && outages.sites.has(siteId)) {
      cause = 'meraki'
      blamedOn = { kind: 'meraki', id: siteId }
    } else if (!orphan && outages.dvrs.has(dvrId)) {
      cause = 'dvr'
      blamedOn = { kind: 'dvr', id: dvrId }
    } else {
      cause = 'self'
    }
  }

  const observedDefects = openCameraDefects(camera)
  const blinded = observedDefects.some((code) => cameraDefectDefinition(code)?.blindsCamera === true)
  const working = !down

  return {
    name: camera.name,
    reported,
    effective: down ? 'offline' : reported,
    cause,
    blamedOn,
    observedDefects,
    // The derived entry, prepended exactly as the reference did it — computed
    // here, never stored, so nothing can claim a streaming camera is offline.
    defects: down ? ['offline', ...observedDefects] : observedDefects,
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

/** Health for a whole list, with the outage inference computed once. */
export function cameraHealthList(
  cameras: readonly Parameters<typeof cameraHealth>[0][],
): CameraHealth[] {
  const outages = presumedOutages(
    cameras.map((c) => ({ dvrId: c.dvrId, siteId: c.siteId, status: c.status })),
  )
  return cameras.map((camera) => cameraHealth(camera, outages))
}

// ── Estate roll-up ──────────────────────────────────────────────────────────

/**
 * Health bands over the percentage of cameras actually streaming.
 *
 * Thresholds AND labels carried over from the reference verbatim, including
 * "Attention" — an earlier version of this file wrote it as "Needs attention",
 * which is better English and is not what the reference says. They are a
 * judgement, not a derivation, and they belong in one place: the reference's own
 * dashboard hardcoded 95 and 80 a second time and so had two definitions of
 * "healthy" that nothing kept in step.
 */
export const CCTV_HEALTH_BANDS = [
  { key: 'good', label: 'Healthy', min: 95 },
  { key: 'fair', label: 'Attention', min: 80 },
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
   * Distinct DVRs presumed down.
   *
   * The number the module exists to produce. Twelve dark cameras across one
   * recorder is one job, and this is the count that says so.
   */
  readonly recorderOutages: number
  /** Sites whose whole network is presumed down. Counted from the causes. */
  readonly siteOutages: number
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
      dvr: healths.filter((c) => !c.working && c.cause === 'dvr').length,
      meraki: healths.filter((c) => !c.working && c.cause === 'meraki').length,
      // Counted for completeness so the four add up to `offline` and a caller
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
    // Derived from the healths rather than taken as a second argument, so a caller
    // that only has the health list still gets the right number — and so the
    // signature analytics.ts calls stays exactly as it was.
    siteOutages: new Set(
      healths
        .filter((c) => c.cause === 'meraki')
        .map((c) => c.blamedOn?.id ?? '')
        .filter((id) => id !== ''),
    ).size,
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
  readonly status: string
  readonly recording: string
  readonly defects: readonly string[]
  readonly note: string
}

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/**
 * The defect codes and the report date, checked on their own.
 *
 * Shared by the check form and by the standalone defects editor, which is the
 * reference's separate "Defects — {device}" modal. Both write the same two fields,
 * so both have to be held to the same rules or the two paths disagree about what
 * a valid defect report is.
 */
function validateDefectFields(
  codes: readonly string[],
  reportedOn: unknown,
  today: CalendarDate,
): FieldError[] {
  const errors: FieldError[] = []

  for (const code of codes) {
    const definition = cameraDefectDefinition(code)
    if (!definition) {
      errors.push({
        field: 'defects',
        message:
          `"${String(code)}" is not a camera defect. Choose from: ` +
          `${REPORTABLE_CAMERA_DEFECTS.map((d) => d.label).join(', ')}.`,
      })
      continue
    }
    // The reference stripped `offline` silently on every write. It is refused here
    // instead: silently discarding a submitted value leaves the caller believing
    // it was stored, and "Offline" is precisely the code somebody would try to
    // tick to explain a dark camera.
    if (definition.derived) {
      errors.push({
        field: 'defects',
        message:
          `"${definition.label}" is worked out from the reported status, not ticked. Set the ` +
          `camera's status instead — otherwise a streaming camera could be flagged offline for ever.`,
      })
    }
  }

  // A duplicated code would be counted twice by anything that lengths the list.
  if (new Set(codes).size !== codes.length) {
    errors.push({ field: 'defects', message: 'The same defect is listed more than once' })
  }

  if (!blank(reportedOn)) {
    const text = String(reportedOn).trim()
    if (!isCalendarDate(text)) {
      errors.push({
        field: 'defectReportedOn',
        message: 'The report date must be a date, as YYYY-MM-DD',
      })
    } else if (text > today) {
      // The reference's own message, kept word for word: a defect in a month
      // nobody has reached yet is a defect no report would find.
      errors.push({ field: 'defectReportedOn', message: 'A defect cannot be reported in the future' })
    }
  }

  return errors
}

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
  camera: Pick<Camera, 'commissionedOn'>,
  input: Partial<HealthCheckInput>,
  today: CalendarDate,
): FieldError[] {
  const errors: FieldError[] = []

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

  if (!blank(input.status) && !isCameraStatus(String(input.status))) {
    errors.push({
      field: 'status',
      message: `Status must be one of: ${CAMERA_STATUSES.join(', ')}`,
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

  const codes = Array.isArray(input.defects) ? input.defects.filter((c) => c !== '') : []
  // The check date IS the report date for anything it raises, so it is what the
  // future rule is measured against — nothing separate to validate here.
  errors.push(...validateDefectFields(codes, null, today))

  const note = typeof input.note === 'string' ? input.note.trim() : ''
  if (note.length > CHECK_NOTE_MAX) {
    errors.push({
      field: 'note',
      message: `Keep the description to ${CHECK_NOTE_MAX} characters or fewer`,
    })
  }

  return errors
}

/**
 * What a check leaves on the camera.
 *
 * A check is a COMPLETE observation, so its defect list replaces the stored one
 * outright — which is how the reference behaved and is why it needed no rule for
 * clearing a fault. There is no status routing here any more: the camera's status
 * is what the checker reported it to be, full stop. The old
 * `statusAfterHealthCheck` invented a `fault_reported` state to move it into, and
 * that state does not exist.
 *
 * Pure: the id, the write instant and the actor are all supplied. Throws on a
 * defect code that does not exist rather than dropping it — a silently discarded
 * "view blocked" leaves a camera pointing at a skip and marked sound.
 */
export function applyHealthCheck(
  camera: Pick<Camera, 'defects' | 'defectReportedOn'>,
  input: HealthCheckInput,
  by: string,
  now: number,
): {
  readonly check: CameraHealthCheck
  readonly status: CameraStatus
  readonly defects: readonly string[]
  readonly defectReportedOn: string
} {
  const defects = input.defects.filter((code) => code !== '')
  for (const code of defects) {
    const definition = cameraDefectDefinition(code)
    if (!definition) throw new Error(`"${code}" is not a camera defect`)
    if (definition.derived) throw new Error(`"${code}" is derived and cannot be recorded`)
  }

  const check: CameraHealthCheck = {
    id: newId('chk', now),
    checkedOn: input.checkedOn,
    checkedBy: by,
    recordedAt: new Date(now).toISOString(),
    status: normaliseCameraStatus(input.status),
    recording: (CAMERA_RECORDING_STATES as readonly string[]).includes(input.recording)
      ? (input.recording as CameraRecordingState)
      : 'unknown',
    defects,
    note: input.note.trim(),
  }

  return {
    check,
    status: check.status,
    defects,
    // Dated to the day of the OBSERVATION, not the day of the write. A Friday
    // round typed up on Monday reports the Friday.
    defectReportedOn: nextReportedOn({
      before: openCameraDefects(camera),
      after: defects,
      current: camera.defectReportedOn,
      today: check.checkedOn,
    }),
  }
}

// ── Raising and clearing defects by hand ────────────────────────────────────
//
// The reference's second modal, reproduced. It exists separately from the check
// because the two are different acts: a check is a round somebody walked, and a
// defect edit is a correction to what is currently standing against a device.

export interface CameraDefectReportInput {
  readonly defects: readonly string[]
  /** '' clears the date. Absent means "work it out", per nextReportedOn. */
  readonly defectReportedOn?: string | undefined
}

export function validateCameraDefectReport(
  input: Partial<CameraDefectReportInput>,
  today: CalendarDate,
): FieldError[] {
  const codes = Array.isArray(input.defects) ? input.defects.filter((c) => c !== '') : []
  return validateDefectFields(codes, input.defectReportedOn ?? null, today)
}

/**
 * The two fields to write after a defect edit.
 *
 * The submitted date wins when there is one, because the reference let a person
 * correct it ("the day the fault was found, not the day it was typed in"). When
 * there is none, nextReportedOn decides — and clearing every defect always clears
 * the date with it, since there is nothing left for it to describe.
 */
export function applyCameraDefectReport(
  camera: Pick<Camera, 'defects' | 'defectReportedOn'>,
  input: CameraDefectReportInput,
  today: CalendarDate,
): Pick<Camera, 'defects' | 'defectReportedOn'> {
  const before = openCameraDefects(camera)
  const after: string[] = []
  for (const code of input.defects) {
    if (code === '' || !isReportableDefect(code) || after.includes(code)) continue
    after.push(code)
  }

  if (after.length === 0) return { defects: [], defectReportedOn: '' }

  const supplied = input.defectReportedOn
  const defectReportedOn =
    supplied === undefined
      ? nextReportedOn({ before, after, current: camera.defectReportedOn, today })
      : asReportedOn(supplied)

  return { defects: after, defectReportedOn }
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

  // `location` is NOT required, and that is the reference's call rather than an
  // oversight here. It is the one field a footage request is resolved against, so
  // leaving it blank makes a camera hard to find when it matters — which is why
  // the reference put its own hint under the input instead of a red asterisk. The
  // requirement is not added, because adding it would be an improvement made
  // silently; it is written down as a gap instead.

  // A camera with no recorder cannot be part of the outage inference, so a whole
  // rack going dark would read as N independent camera faults.
  if (blank(input.dvrId)) {
    errors.push({
      field: 'dvrId',
      message:
        'Say which DVR this camera records to. Health cascades down that link — without it, a ' +
        'recorder failure reads as every one of its cameras failing separately.',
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
      message: `Reported status must be one of: ${CAMERA_STATUSES.join(', ')}`,
    })
  }

  return errors
}

// ── Footage requests ────────────────────────────────────────────────────────
//
// Everything from here down has NO counterpart in the reference module, which had
// no footage request, no approval and no retention concept at all. It is kept in
// full: a camera register with no disclosure log is a system that records who is
// watched and not who was shown the recording.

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
  /** The camera's `location`, copied at creation so a list needs no join. */
  readonly cameraLocation: string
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
// cameras, record checks and raise defects at their own site — walking the round
// is the job. What a Site Admin cannot do is take a camera off the register,
// because `delete:cctv` is excluded from SITE_ADMIN_WRITABLE. An Employee holds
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

/** Raising or clearing a defect is likewise an edit. */
export const canReportCameraDefects = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'edit:cctv', target)

/**
 * Taking a camera off the register. Soft delete only — nothing here is ever
 * hard-deleted.
 *
 * `delete:cctv` is deliberately narrower than edit: a Site Admin holds create and
 * edit but not delete, so removing a camera from the register — and with it the
 * record of what was covered — is a decision for the wider-scoped admins.
 */
export const canRemoveCamera = (principal: Principal, target: RecordTarget): boolean =>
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
