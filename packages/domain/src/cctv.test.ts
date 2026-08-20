import { describe, expect, it } from 'vitest'
import {
  CAMERA_DEFECTS,
  CAMERA_RECORDING_STATES,
  CAMERA_REPORTED_STATUSES,
  CAMERA_STATUSES,
  CHECK_DUE_SOON_DAYS,
  CHECK_NOTE_MAX,
  FOOTAGE_AVAILABILITY_RANK,
  FOOTAGE_EXPIRING_SOON_DAYS,
  FOOTAGE_REQUEST_STATUSES,
  FOOTAGE_WINDOW_MAX_DAYS,
  OTHER_CAMERA_DEFECT_CODE,
  RECORDER_OUTAGE_MIN_CAMERAS,
  addDays,
  applyFootageDecision,
  applyHealthCheck,
  cameraDefectDefinition,
  cameraEstateSummary,
  cameraHealth,
  cameraHealthList,
  cameraTarget,
  canCreateCamera,
  canDecideFootageRequest,
  canDecommissionCamera,
  canRecordHealthCheck,
  canRequestFootage,
  canUpdateCamera,
  canViewCctv,
  cctvHealthBand,
  checkDueState,
  checkDueSummary,
  checkWarningWindow,
  checksNewestFirst,
  decisionsNewestFirst,
  defectOpenSince,
  footageRequestTarget,
  footageWindowState,
  isCameraDeployed,
  isCameraStatus,
  isCameraType,
  isFootageRequestOpen,
  isUsableCameraName,
  latestCheck,
  normaliseReportedStatus,
  openCameraDefects,
  presumedOutageRecorderIds,
  presumedRecorderOutages,
  refuseCameraStatusChange,
  refuseFootageDecision,
  sortCamerasByCheckUrgency,
  sortFootageRequestsByUrgency,
  statusAfterHealthCheck,
  validateCamera,
  validateFootageRequest,
  validateHealthCheck,
  type Camera,
  type CameraHealthCheck,
  type CameraInput,
  type FootageRequest,
  type FootageRequestInput,
} from './cctv'
import {
  CCTV_FOOTAGE_REQUEST_SCHEMA,
  CCTV_SCHEMA,
  CCTV_SCHEMAS,
} from './schemas/cctv'
import { validateAgainstSchema, validateSchema } from './schema'
import type { Principal, RecordTarget } from './rbac'

// ─────────────────────────────────────────────────────────────────────────────
// Three groups of test in this file carry the weight, and it is worth saying which.
//
//   The CASCADE tests. A recorder outage misreported as N camera faults is the
//   failure this module exists to prevent, and the boundary is one camera either
//   side of RECORDER_OUTAGE_MIN_CAMERAS.
//
//   The RETENTION tests. footageWindowState measured from the wrong end of the
//   window silently approves the release of footage that no longer exists — the
//   error is invisible in every code path except the one where somebody asks for
//   the file.
//
//   The DECISION tests. Self-approval and approving expired footage are the two
//   ways a disclosure control fails while still looking like it worked.
// ─────────────────────────────────────────────────────────────────────────────

const TODAY = '2026-08-17'

/** `TODAY` shifted by n days, computed rather than hand-written. */
const shift = (days: number): string =>
  new Date(Date.UTC(2026, 7, 17) + days * 86_400_000).toISOString().slice(0, 10)

const NOW = Date.UTC(2026, 7, 17, 9, 30)

const check = (over: Partial<CameraHealthCheck> = {}): CameraHealthCheck => ({
  id: 'chk_1',
  checkedOn: TODAY,
  checkedBy: 'uid_checker',
  recordedAt: new Date(NOW).toISOString(),
  reportedStatus: 'online',
  recording: 'recording',
  defects: [],
  note: '',
  ...over,
})

const cameraInput = (over: Partial<CameraInput> = {}): Partial<CameraInput> => ({
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  name: 'CAM-001',
  cameraType: 'Fixed Dome',
  make: 'Hikvision',
  model: 'DS-2CD',
  locationDetail: 'Warehouse, north wall, 4m',
  coverageArea: 'Loading bay and goods-in door',
  recorderId: 'NVR-01',
  channel: 'CH-04',
  ipAddress: '10.0.4.21',
  retentionDays: 30,
  checkIntervalDays: 30,
  commissionedOn: '2025-06-01',
  notes: null,
  status: 'in_service',
  reportedStatus: 'online',
  recording: 'recording',
  checks: [],
  schemaVersion: 1,
  ...over,
})

/** Cast a fixture to the stored shape. The fixtures are deliberately partial. */
const asCamera = (input: Partial<CameraInput>): Camera => input as unknown as Camera

const camera = (over: Partial<CameraInput> = {}): Camera => asCamera(cameraInput(over))

/**
 * A camera fixture with keys REMOVED rather than set to undefined.
 *
 * `exactOptionalPropertyTypes` refuses `{ retentionDays: undefined }` against a
 * Partial, and rightly: an explicit undefined and an absent key are different
 * things on the wire. "The form never sent this field" is the case worth testing,
 * so the key goes.
 */
const cameraWithout = (...keys: ReadonlyArray<keyof CameraInput>): Partial<CameraInput> => {
  const values: Record<string, unknown> = { ...cameraInput() }
  for (const key of keys) delete values[key]
  return values as Partial<CameraInput>
}

const requestInput = (over: Partial<FootageRequestInput> = {}): Partial<FootageRequestInput> => ({
  siteId: 'site_a',
  region: 'North',
  entity: 'COCO',
  cameraName: 'CAM-001',
  coverageArea: 'Loading bay and goods-in door',
  retentionDays: 30,
  purpose: 'Incident investigation',
  justification: 'enc:v1:abc',
  releaseTo: 'enc:v1:def',
  linkedRecordRef: 'INC-BLR001-2026-004',
  footageFrom: shift(-5),
  footageTo: shift(-5),
  timeWindowNote: 'around 14:00 to 15:30',
  status: 'requested',
  requestedBy: 'uid_requester',
  decidedBy: null,
  decidedAt: null,
  decisions: [],
  schemaVersion: 1,
  ...over,
})

/**
 * `over` is typed against the STORED shape, not the input shape, because several
 * tests need to set `createdAt` — the sort tie-break reads it, and a fixture that
 * silently stamped the same instant on every request would make that assertion pass
 * for the wrong reason.
 */
const request = (over: Partial<FootageRequest> = {}): FootageRequest =>
  ({
    ...requestInput(),
    createdAt: new Date(NOW).toISOString(),
    ...over,
  }) as unknown as FootageRequest

const fields = (errors: readonly { field: string }[]) => errors.map((e) => e.field)

// ── Reported status ─────────────────────────────────────────────────────────

describe('normaliseReportedStatus', () => {
  it('accepts the canonical values', () => {
    expect(normaliseReportedStatus('online')).toBe('online')
    expect(normaliseReportedStatus('offline')).toBe('offline')
    expect(normaliseReportedStatus('unknown')).toBe('unknown')
  })

  it('accepts the synonyms real exports and spreadsheets contain', () => {
    for (const up of ['UP', ' Up ', 'active', 'WORKING']) {
      expect(normaliseReportedStatus(up)).toBe('online')
    }
    for (const down of ['Down', 'DOWN ', 'inactive', 'faulty']) {
      expect(normaliseReportedStatus(down)).toBe('offline')
    }
  })

  it('treats anything unrecognised as unknown rather than guessing', () => {
    // Reading "degraded" as online would hide a fault; reading it as offline would
    // invent one. Neither is a defensible guess.
    expect(normaliseReportedStatus('degraded')).toBe('unknown')
    expect(normaliseReportedStatus('')).toBe('unknown')
    expect(normaliseReportedStatus(null)).toBe('unknown')
    expect(normaliseReportedStatus(undefined)).toBe('unknown')
    expect(normaliseReportedStatus(1)).toBe('unknown')
    expect(normaliseReportedStatus({})).toBe('unknown')
  })
})

// ── Calendar arithmetic ─────────────────────────────────────────────────────

describe('addDays', () => {
  it('adds and subtracts whole days', () => {
    expect(addDays('2026-08-17', 1)).toBe('2026-08-18')
    expect(addDays('2026-08-17', -1)).toBe('2026-08-16')
    expect(addDays('2026-08-17', 0)).toBe('2026-08-17')
  })

  it('crosses month and year boundaries', () => {
    expect(addDays('2026-08-31', 1)).toBe('2026-09-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31')
  })

  it('handles a leap day correctly', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
  })

  it('rejects a date that matches the shape but does not exist', () => {
    // A retention window computed from 2026-02-30 would expire on a day nobody
    // could explain.
    expect(addDays('2026-02-30', 1)).toBeNull()
    expect(addDays('2026-13-01', 1)).toBeNull()
  })

  it('rejects non-dates and non-integer offsets', () => {
    expect(addDays('', 1)).toBeNull()
    expect(addDays(null, 1)).toBeNull()
    expect(addDays(20260817, 1)).toBeNull()
    expect(addDays('2026-08-17T00:00:00.000Z', 1)).toBeNull()
    expect(addDays('2026-08-17', 1.5)).toBeNull()
    expect(addDays('2026-08-17', Number.NaN)).toBeNull()
    expect(addDays('2026-08-17', Number.POSITIVE_INFINITY)).toBeNull()
  })
})

// ── Type guards ─────────────────────────────────────────────────────────────

describe('type guards', () => {
  it('recognise the declared camera types and statuses', () => {
    expect(isCameraType('PTZ')).toBe(true)
    expect(isCameraType('ptz')).toBe(false)
    expect(isCameraType('Webcam')).toBe(false)
    expect(isCameraType(null)).toBe(false)

    expect(isCameraStatus('in_service')).toBe(true)
    expect(isCameraStatus('active')).toBe(false)
    expect(isCameraStatus(undefined)).toBe(false)
  })

  it('count fault_reported as still deployed but under_repair as not', () => {
    // The difference is what "was the loading bay covered on the 4th" turns on: a
    // smeared camera was there, a camera at the contractor was not.
    expect(isCameraDeployed('in_service')).toBe(true)
    expect(isCameraDeployed('fault_reported')).toBe(true)
    expect(isCameraDeployed('under_repair')).toBe(false)
    expect(isCameraDeployed('decommissioned')).toBe(false)
  })

  it('treat requested and approved footage requests as open', () => {
    expect(isFootageRequestOpen('requested')).toBe(true)
    expect(isFootageRequestOpen('approved')).toBe(true)
    expect(isFootageRequestOpen('refused')).toBe(false)
    expect(isFootageRequestOpen('fulfilled')).toBe(false)
    expect(isFootageRequestOpen('withdrawn')).toBe(false)
  })
})

// ── Camera status transitions ───────────────────────────────────────────────

describe('refuseCameraStatusChange', () => {
  it('permits the repair loop in both directions', () => {
    // The whole point: a camera comes back to where it started.
    expect(refuseCameraStatusChange('in_service', 'fault_reported')).toBeNull()
    expect(refuseCameraStatusChange('fault_reported', 'under_repair')).toBeNull()
    expect(refuseCameraStatusChange('under_repair', 'in_service')).toBeNull()
  })

  it('permits recommissioning a decommissioned camera', () => {
    // A refurbished unit remounted is ordinary, and a new record for it would split
    // one camera's check history across two documents.
    expect(refuseCameraStatusChange('decommissioned', 'in_service')).toBeNull()
  })

  it('refuses moves the table does not contain', () => {
    expect(refuseCameraStatusChange('decommissioned', 'under_repair')).toBe('not_allowed')
    expect(refuseCameraStatusChange('decommissioned', 'fault_reported')).toBe('not_allowed')
  })

  it('distinguishes the three kinds of refusal', () => {
    expect(refuseCameraStatusChange('in_service', 'in_service')).toBe('same_status')
    expect(refuseCameraStatusChange('retired', 'in_service')).toBe('unknown_from')
    expect(refuseCameraStatusChange('in_service', 'mothballed')).toBe('unknown_to')
  })

  it('reports an unknown source before an unknown destination', () => {
    // Both are wrong, but a record sitting in an unrecognised status is the more
    // urgent fact and the one an admin has to fix first.
    expect(refuseCameraStatusChange('retired', 'mothballed')).toBe('unknown_from')
  })

  it('leaves every declared status reachable from somewhere', () => {
    for (const target of CAMERA_STATUSES) {
      const reachable = CAMERA_STATUSES.some(
        (from) => from !== target && refuseCameraStatusChange(from, target) === null,
      )
      expect(reachable, `${target} is unreachable`).toBe(true)
    }
  })
})

// ── Defect catalogue ────────────────────────────────────────────────────────

describe('the camera defect catalogue', () => {
  it('has no offline entry, derived or otherwise', () => {
    // `offline` is computed from the reported status. A stored one is how a
    // streaming camera stays flagged offline for ever.
    expect(CAMERA_DEFECTS.map((d) => d.code)).not.toContain('offline')
  })

  it('carries an "other" escape hatch, which the reference lacked', () => {
    expect(cameraDefectDefinition(OTHER_CAMERA_DEFECT_CODE)).not.toBeNull()
  })

  it('marks only the faults that make footage worthless as blinding', () => {
    expect(cameraDefectDefinition('blur')?.blindsCamera).toBe(true)
    expect(cameraDefectDefinition('blocked')?.blindsCamera).toBe(true)
    expect(cameraDefectDefinition('angle')?.blindsCamera).toBe(false)
  })

  it('returns null for a code it does not have', () => {
    expect(cameraDefectDefinition('smashed')).toBeNull()
    expect(cameraDefectDefinition('')).toBeNull()
  })

  it('has unique codes', () => {
    const codes = CAMERA_DEFECTS.map((d) => d.code)
    expect(new Set(codes).size).toBe(codes.length)
  })
})

// ── The check log ───────────────────────────────────────────────────────────

describe('checksNewestFirst', () => {
  it('orders by the day of the check, newest first', () => {
    const subject = camera({
      checks: [
        check({ id: 'a', checkedOn: shift(-30) }),
        check({ id: 'b', checkedOn: shift(-1) }),
        check({ id: 'c', checkedOn: shift(-10) }),
      ],
    })
    expect(checksNewestFirst(subject).map((c) => c.id)).toEqual(['b', 'c', 'a'])
  })

  it('breaks a same-day tie on the write instant', () => {
    // Two checks on one day happen — a fault found in the morning, the repair
    // verified in the afternoon. Without the tie-break their order depends on
    // insertion, which is not a fact anyone can see.
    const subject = camera({
      checks: [
        check({ id: 'morning', checkedOn: TODAY, recordedAt: '2026-08-17T09:00:00.000Z' }),
        check({ id: 'afternoon', checkedOn: TODAY, recordedAt: '2026-08-17T16:00:00.000Z' }),
      ],
    })
    expect(checksNewestFirst(subject).map((c) => c.id)).toEqual(['afternoon', 'morning'])
  })

  it('does not mutate the stored log', () => {
    const checks = [check({ id: 'a', checkedOn: shift(-1) }), check({ id: 'b', checkedOn: shift(-9) })]
    const subject = camera({ checks })
    checksNewestFirst(subject)
    expect(checks.map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('latestCheck is null when nothing has been checked', () => {
    expect(latestCheck(camera({ checks: [] }))).toBeNull()
  })
})

describe('openCameraDefects', () => {
  it('takes the most recent check as the current state', () => {
    // Each check is a complete observation, so the latest supersedes the rest.
    const subject = camera({
      checks: [
        check({ id: 'old', checkedOn: shift(-20), defects: ['blur', 'blocked'] }),
        check({ id: 'new', checkedOn: shift(-2), defects: ['angle'] }),
      ],
    })
    expect(openCameraDefects(subject)).toEqual(['angle'])
  })

  it('is empty for a camera that has never been checked', () => {
    expect(openCameraDefects(camera({ checks: [] }))).toEqual([])
  })

  it('is empty once a clean check supersedes a faulty one', () => {
    const subject = camera({
      checks: [
        check({ id: 'old', checkedOn: shift(-20), defects: ['blur'] }),
        check({ id: 'new', checkedOn: shift(-1), defects: [] }),
      ],
    })
    expect(openCameraDefects(subject)).toEqual([])
  })

  it('strips a stored offline, which a record imported from the old schema carries', () => {
    const subject = camera({
      checks: [check({ defects: ['offline', 'blur'] as unknown as string[] })],
    })
    expect(openCameraDefects(subject)).toEqual(['blur'])
  })
})

describe('defectOpenSince', () => {
  it('dates a fault to the first check that saw it, not the latest', () => {
    // Adding a second defect must not re-date the first. The reference needed a
    // procedural rule for this; here it falls out of the log.
    const subject = camera({
      checks: [
        check({ id: '1', checkedOn: shift(-30), defects: ['blur'] }),
        check({ id: '2', checkedOn: shift(-20), defects: ['blur'] }),
        check({ id: '3', checkedOn: shift(-10), defects: ['blur', 'angle'] }),
      ],
    })
    expect(defectOpenSince(subject, 'blur')).toBe(shift(-30))
    expect(defectOpenSince(subject, 'angle')).toBe(shift(-10))
  })

  it('dates a fault that was fixed and came back to its return', () => {
    const subject = camera({
      checks: [
        check({ id: '1', checkedOn: shift(-40), defects: ['blur'] }),
        check({ id: '2', checkedOn: shift(-30), defects: [] }),
        check({ id: '3', checkedOn: shift(-5), defects: ['blur'] }),
      ],
    })
    expect(defectOpenSince(subject, 'blur')).toBe(shift(-5))
  })

  it('returns null for a fault that is not currently open', () => {
    // Distinct from "open, date unknown", and collapsing the two would report a
    // cleared fault as an undated live one.
    const subject = camera({
      checks: [
        check({ id: '1', checkedOn: shift(-20), defects: ['blur'] }),
        check({ id: '2', checkedOn: shift(-1), defects: [] }),
      ],
    })
    expect(defectOpenSince(subject, 'blur')).toBeNull()
  })

  it('returns null when there are no checks at all', () => {
    expect(defectOpenSince(camera({ checks: [] }), 'blur')).toBeNull()
  })
})

// ── The cascade: why a camera is dark ───────────────────────────────────────

describe('presumedRecorderOutages', () => {
  const dark = (name: string, recorderId: string) =>
    camera({ name, recorderId, reportedStatus: 'offline' })
  const lit = (name: string, recorderId: string) =>
    camera({ name, recorderId, reportedStatus: 'online' })

  it('blames the recorder when every one of its cameras is dark', () => {
    const outages = presumedRecorderOutages([
      dark('a', 'NVR-01'),
      dark('b', 'NVR-01'),
      dark('c', 'NVR-01'),
    ])
    expect(outages).toEqual([{ recorderId: 'NVR-01', cameras: 3 }])
  })

  it('does not blame the recorder while one of its cameras still answers', () => {
    // The surviving camera is direct evidence that the recorder is up.
    expect(presumedRecorderOutages([dark('a', 'NVR-01'), lit('b', 'NVR-01')])).toEqual([])
  })

  it('refuses to blame a recorder on the strength of one camera', () => {
    // The boundary. One dark camera cannot distinguish a failed camera from a
    // failed recorder, and guessing "recorder" sends a technician to the rack when
    // the broken thing is on the wall.
    expect(RECORDER_OUTAGE_MIN_CAMERAS).toBe(2)
    expect(presumedRecorderOutages([dark('a', 'NVR-01')])).toEqual([])
    expect(presumedRecorderOutages([dark('a', 'NVR-01'), dark('b', 'NVR-01')])).toHaveLength(1)
  })

  it('treats unknown as answering, so an uncommissioned camera cannot fake an outage', () => {
    expect(
      presumedRecorderOutages([
        dark('a', 'NVR-01'),
        camera({ name: 'b', recorderId: 'NVR-01', reportedStatus: 'unknown' }),
      ]),
    ).toEqual([])
  })

  it('ignores decommissioned cameras entirely', () => {
    // A recorder whose cameras were all removed would otherwise read as a live
    // outage for ever.
    const outages = presumedRecorderOutages([
      camera({ name: 'a', recorderId: 'NVR-09', reportedStatus: 'offline', status: 'decommissioned' }),
      camera({ name: 'b', recorderId: 'NVR-09', reportedStatus: 'offline', status: 'decommissioned' }),
    ])
    expect(outages).toEqual([])
  })

  it('ignores cameras with no recorder recorded', () => {
    expect(presumedRecorderOutages([dark('a', ''), dark('b', '  ')])).toEqual([])
  })

  it('keeps recorders independent of one another', () => {
    const outages = presumedRecorderOutages([
      dark('a', 'NVR-01'),
      dark('b', 'NVR-01'),
      lit('c', 'NVR-02'),
      dark('d', 'NVR-02'),
    ])
    expect(outages.map((o) => o.recorderId)).toEqual(['NVR-01'])
  })

  it('sorts biggest outage first, then by recorder id', () => {
    const outages = presumedRecorderOutages([
      dark('a', 'NVR-02'),
      dark('b', 'NVR-02'),
      dark('c', 'NVR-01'),
      dark('d', 'NVR-01'),
      dark('e', 'NVR-01'),
      dark('f', 'NVR-03'),
      dark('g', 'NVR-03'),
    ])
    expect(outages).toEqual([
      { recorderId: 'NVR-01', cameras: 3 },
      { recorderId: 'NVR-02', cameras: 2 },
      { recorderId: 'NVR-03', cameras: 2 },
    ])
  })

  it('survives an empty estate', () => {
    expect(presumedRecorderOutages([])).toEqual([])
    expect(presumedOutageRecorderIds([]).size).toBe(0)
  })
})

describe('cameraHealth', () => {
  it('reports a streaming, recording, sound camera as healthy and evidential', () => {
    const health = cameraHealth(camera({ checks: [check()] }))
    expect(health.effective).toBe('online')
    expect(health.cause).toBe('none')
    expect(health.working).toBe(true)
    expect(health.healthy).toBe(true)
    expect(health.evidential).toBe(true)
    expect(health.orphan).toBe(false)
  })

  it('blames the camera when its siblings are fine', () => {
    const health = cameraHealth(camera({ reportedStatus: 'offline' }), new Set())
    expect(health.effective).toBe('offline')
    expect(health.cause).toBe('self')
    expect(health.blamedRecorderId).toBeNull()
  })

  it('blames the recorder when the whole recorder is presumed down', () => {
    // The inversion of the reference's precedence, and the reason for it: the
    // outage is inferred FROM the camera statuses, so blaming each camera for its
    // own offline report would defeat the inference entirely.
    const health = cameraHealth(
      camera({ reportedStatus: 'offline', recorderId: 'NVR-01' }),
      new Set(['NVR-01']),
    )
    expect(health.cause).toBe('recorder')
    expect(health.blamedRecorderId).toBe('NVR-01')
  })

  it('does not blame an unrelated recorder that happens to be down', () => {
    const health = cameraHealth(
      camera({ reportedStatus: 'offline', recorderId: 'NVR-02' }),
      new Set(['NVR-01']),
    )
    expect(health.cause).toBe('self')
  })

  it('treats an unreported camera as working, and says so separately', () => {
    const health = cameraHealth(camera({ reportedStatus: 'unknown' }))
    expect(health.reported).toBe('unknown')
    expect(health.effective).toBe('unknown')
    expect(health.working).toBe(true)
    expect(health.cause).toBe('none')
  })

  it('separates working from healthy for a streaming but blurred camera', () => {
    // Both facts matter, and folding them together is how a smeared lens counts as
    // fine in the uptime figure quoted in a review meeting.
    const health = cameraHealth(camera({ checks: [check({ defects: ['blur'] })] }))
    expect(health.working).toBe(true)
    expect(health.healthy).toBe(false)
    expect(health.evidential).toBe(false)
    expect(health.observedDefects).toEqual(['blur'])
  })

  it('keeps a wrongly-angled camera evidential, because it still records something', () => {
    const health = cameraHealth(camera({ checks: [check({ defects: ['angle'] })] }))
    expect(health.healthy).toBe(false)
    expect(health.evidential).toBe(true)
  })

  it('refuses to call an online but non-recording camera healthy or evidential', () => {
    // The worst case in the module, and invisible in any online/offline count.
    const health = cameraHealth(camera({ recording: 'not_recording', checks: [check()] }))
    expect(health.working).toBe(true)
    expect(health.healthy).toBe(false)
    expect(health.evidential).toBe(false)
  })

  it('refuses to call an unconfirmed recording state evidential', () => {
    // "We think it was recording" is not something to promise an investigator.
    const health = cameraHealth(camera({ recording: 'unknown', checks: [check()] }))
    expect(health.healthy).toBe(true)
    expect(health.evidential).toBe(false)
  })

  it('flags a camera with no recorder as an orphan rather than blaming anything', () => {
    const health = cameraHealth(camera({ recorderId: '', reportedStatus: 'offline' }), new Set(['']))
    expect(health.orphan).toBe(true)
    expect(health.cause).toBe('self')
    expect(health.blamedRecorderId).toBeNull()
  })
})

describe('cameraHealthList', () => {
  it('computes the outage inference once and applies it to every camera', () => {
    const healths = cameraHealthList([
      camera({ name: 'a', recorderId: 'NVR-01', reportedStatus: 'offline' }),
      camera({ name: 'b', recorderId: 'NVR-01', reportedStatus: 'offline' }),
      camera({ name: 'c', recorderId: 'NVR-02', reportedStatus: 'offline' }),
      camera({ name: 'd', recorderId: 'NVR-02', reportedStatus: 'online' }),
    ])
    expect(healths.map((h) => h.cause)).toEqual(['recorder', 'recorder', 'self', 'none'])
  })

  it('survives an empty estate', () => {
    expect(cameraHealthList([])).toEqual([])
  })
})

// ── Roll-up ─────────────────────────────────────────────────────────────────

describe('cctvHealthBand', () => {
  it('bands at the declared thresholds, inclusive', () => {
    expect(cctvHealthBand(100).key).toBe('good')
    expect(cctvHealthBand(95).key).toBe('good')
    expect(cctvHealthBand(94.9).key).toBe('fair')
    expect(cctvHealthBand(80).key).toBe('fair')
    expect(cctvHealthBand(79.9).key).toBe('poor')
    expect(cctvHealthBand(50).key).toBe('poor')
    expect(cctvHealthBand(49.9).key).toBe('critical')
    expect(cctvHealthBand(0).key).toBe('critical')
  })

  it('bands an uncomputable figure as critical, never as healthy', () => {
    // The one direction this must not fail in is towards a green number.
    expect(cctvHealthBand(Number.NaN).key).toBe('critical')
    expect(cctvHealthBand(-1).key).toBe('critical')
  })
})

describe('cameraEstateSummary', () => {
  it('reports an empty estate as 100% rather than 0%', () => {
    // Zero cameras genuinely has none down, and 0% would put an unconfigured site
    // above sites with real outages in every worst-first list.
    const summary = cameraEstateSummary([])
    expect(summary.total).toBe(0)
    expect(summary.uptime).toBe(100)
    expect(summary.band.key).toBe('good')
    expect(summary.recorderOutages).toBe(0)
  })

  it('computes uptime to one decimal place', () => {
    const healths = cameraHealthList([
      camera({ name: 'a', recorderId: 'R1' }),
      camera({ name: 'b', recorderId: 'R2' }),
      camera({ name: 'c', recorderId: 'R3', reportedStatus: 'offline' }),
    ])
    expect(cameraEstateSummary(healths).uptime).toBeCloseTo(66.7, 1)
  })

  it('reports one recorder outage rather than twelve camera faults', () => {
    // The number this module exists to produce.
    const cameras = Array.from({ length: 12 }, (_, i) =>
      camera({ name: `CAM-${i}`, recorderId: 'NVR-01', reportedStatus: 'offline' }),
    )
    const summary = cameraEstateSummary(
      cameraHealthList(cameras),
      presumedRecorderOutages(cameras),
    )
    expect(summary.offline).toBe(12)
    expect(summary.byCause.recorder).toBe(12)
    expect(summary.byCause.self).toBe(0)
    expect(summary.recorderOutages).toBe(1)
  })

  it('splits the offline count exactly across the three causes', () => {
    const cameras = [
      camera({ name: 'a', recorderId: 'NVR-01', reportedStatus: 'offline' }),
      camera({ name: 'b', recorderId: 'NVR-01', reportedStatus: 'offline' }),
      camera({ name: 'c', recorderId: 'NVR-02', reportedStatus: 'offline' }),
      camera({ name: 'd', recorderId: 'NVR-02', reportedStatus: 'online' }),
      camera({ name: 'e', recorderId: 'NVR-03', reportedStatus: 'unknown' }),
    ]
    const summary = cameraEstateSummary(cameraHealthList(cameras), presumedRecorderOutages(cameras))
    const { self, recorder, none } = summary.byCause
    expect(self + recorder + none).toBe(summary.offline)
    expect(summary.unknown).toBe(1)
  })

  it('counts impaired and non-recording cameras that no uptime figure would show', () => {
    const summary = cameraEstateSummary(
      cameraHealthList([
        camera({ name: 'a', recorderId: 'R1', checks: [check({ defects: ['blur'] })] }),
        camera({ name: 'b', recorderId: 'R2', recording: 'not_recording', checks: [check()] }),
        camera({ name: 'c', recorderId: 'R3', checks: [check()] }),
      ]),
    )
    expect(summary.uptime).toBe(100)
    expect(summary.impaired).toBe(1)
    expect(summary.notRecording).toBe(1)
    expect(summary.healthy).toBe(1)
    expect(summary.evidential).toBe(1)
  })

  it('counts orphans', () => {
    const summary = cameraEstateSummary(
      cameraHealthList([camera({ name: 'a', recorderId: '' }), camera({ name: 'b', recorderId: 'R1' })]),
    )
    expect(summary.orphans).toBe(1)
  })
})

// ── Health check due state ──────────────────────────────────────────────────

describe('checkWarningWindow', () => {
  it('caps at the module constant for a long interval', () => {
    expect(checkWarningWindow(90)).toBe(CHECK_DUE_SOON_DAYS)
    expect(checkWarningWindow(30)).toBe(CHECK_DUE_SOON_DAYS)
  })

  it('shrinks below the interval so a just-checked camera is never already due soon', () => {
    // With an interval of 3 and a window of 3, a camera checked today would be
    // amber the same afternoon and would never leave amber.
    expect(checkWarningWindow(3)).toBe(2)
    expect(checkWarningWindow(1)).toBe(0)
  })

  it('is zero for an unusable interval rather than throwing', () => {
    expect(checkWarningWindow(0)).toBe(0)
    expect(checkWarningWindow(-5)).toBe(0)
    expect(checkWarningWindow(Number.NaN)).toBe(0)
  })
})

describe('checkDueState', () => {
  const checkedDaysAgo = (days: number, intervalDays = 30) =>
    camera({ checkIntervalDays: intervalDays, checks: [check({ checkedOn: shift(-days) })] })

  it('is ok when the next check is comfortably away', () => {
    const state = checkDueState(checkedDaysAgo(1), TODAY)
    expect(state.level).toBe('ok')
    expect(state.dueOn).toBe(shift(29))
    expect(state.daysUntil).toBe(29)
    expect(state.lastCheckedOn).toBe(shift(-1))
  })

  it('is due_soon exactly at the edge of the window, inclusive', () => {
    // The off-by-one in the other direction is the dangerous one: an exclusive
    // bound means a camera due in exactly a week reads as fine and the weekly round
    // never picks it up.
    expect(checkDueState(checkedDaysAgo(23), TODAY).daysUntil).toBe(CHECK_DUE_SOON_DAYS)
    expect(checkDueState(checkedDaysAgo(23), TODAY).level).toBe('due_soon')
    expect(checkDueState(checkedDaysAgo(22), TODAY).level).toBe('ok')
  })

  it('is due_soon on the day it falls due, not overdue', () => {
    // The day something is due is still a day in which to do it.
    const state = checkDueState(checkedDaysAgo(30), TODAY)
    expect(state.daysUntil).toBe(0)
    expect(state.level).toBe('due_soon')
  })

  it('is overdue the day after, with no gap between the buckets', () => {
    const state = checkDueState(checkedDaysAgo(31), TODAY)
    expect(state.daysUntil).toBe(-1)
    expect(state.level).toBe('overdue')
  })

  it('is unknown, not overdue, for a camera that has never been checked', () => {
    // 'overdue' asserts a deadline passed, which for a camera commissioned this
    // morning is false. Nobody has established anything about it.
    const state = checkDueState(camera({ checks: [] }), TODAY)
    expect(state.level).toBe('unknown')
    expect(state.dueOn).toBeNull()
    expect(state.daysUntil).toBeNull()
    expect(state.lastCheckedOn).toBeNull()
  })

  it('is unknown when the interval is unusable', () => {
    expect(checkDueState(checkedDaysAgo(400, 0), TODAY).level).toBe('unknown')
    expect(checkDueState(checkedDaysAgo(400, -1), TODAY).level).toBe('unknown')
    expect(checkDueState(checkedDaysAgo(400, Number.NaN), TODAY).level).toBe('unknown')
  })

  it('is unknown when the stored check date is not a date', () => {
    const subject = camera({
      checks: [check({ checkedOn: '2026-02-30' })],
    })
    expect(checkDueState(subject, TODAY).level).toBe('unknown')
  })

  it('measures from the most recent check, not the first', () => {
    const subject = camera({
      checkIntervalDays: 30,
      checks: [
        check({ id: 'old', checkedOn: shift(-200) }),
        check({ id: 'new', checkedOn: shift(-1) }),
      ],
    })
    expect(checkDueState(subject, TODAY).level).toBe('ok')
  })

  it('throws on a malformed today rather than reporting the estate as checked', () => {
    // A reassuring answer to a broken clock is the failure this function exists to
    // prevent.
    expect(() => checkDueState(checkedDaysAgo(1), 'not-a-date')).toThrow(TypeError)
    expect(() => checkDueState(checkedDaysAgo(1), '2026-02-30')).toThrow(TypeError)
  })

  it('honours a short interval with its shrunken window', () => {
    const weekly = camera({ checkIntervalDays: 7, checks: [check({ checkedOn: TODAY })] })
    expect(checkDueState(weekly, TODAY).level).toBe('ok')
    const nearly = camera({ checkIntervalDays: 7, checks: [check({ checkedOn: shift(-2) })] })
    expect(checkDueState(nearly, TODAY).level).toBe('due_soon')
  })
})

describe('checkDueSummary and sortCamerasByCheckUrgency', () => {
  const overdue = camera({ name: 'zebra', checks: [check({ checkedOn: shift(-99) })] })
  const dueSoon = camera({ name: 'yak', checks: [check({ checkedOn: shift(-28) })] })
  const unchecked = camera({ name: 'xray', checks: [] })
  const fine = camera({ name: 'walrus', checks: [check({ checkedOn: shift(-1) })] })

  it('counts every camera into exactly one bucket', () => {
    const summary = checkDueSummary([overdue, dueSoon, unchecked, fine], TODAY)
    expect(summary).toEqual({ overdue: 1, due_soon: 1, unknown: 1, ok: 1 })
  })

  it('sorts worst first, with unknown above ok', () => {
    // A camera nobody has checked must not sit below one checked yesterday.
    const sorted = sortCamerasByCheckUrgency([fine, unchecked, dueSoon, overdue], TODAY)
    expect(sorted.map((c) => c.name)).toEqual(['zebra', 'yak', 'xray', 'walrus'])
  })

  it('breaks ties by name so the order does not shift between renders', () => {
    const a = camera({ name: 'alpha', checks: [] })
    const b = camera({ name: 'beta', checks: [] })
    expect(sortCamerasByCheckUrgency([b, a], TODAY).map((c) => c.name)).toEqual(['alpha', 'beta'])
  })

  it('does not mutate its input', () => {
    const list = [fine, overdue]
    sortCamerasByCheckUrgency(list, TODAY)
    expect(list.map((c) => c.name)).toEqual(['walrus', 'zebra'])
  })
})

// ── Recording a check ───────────────────────────────────────────────────────

describe('validateHealthCheck', () => {
  const subject = camera()

  it('accepts a plain clean check', () => {
    expect(
      validateHealthCheck(subject, {
        checkedOn: TODAY,
        reportedStatus: 'online',
        recording: 'recording',
        defects: [],
        note: '',
      }, TODAY),
    ).toEqual([])
  })

  it('requires a check date', () => {
    expect(fields(validateHealthCheck(subject, { defects: [] }, TODAY))).toContain('checkedOn')
  })

  it('rejects a date that is not a date', () => {
    expect(
      fields(validateHealthCheck(subject, { checkedOn: '17/08/2026', defects: [] }, TODAY)),
    ).toContain('checkedOn')
    expect(
      fields(validateHealthCheck(subject, { checkedOn: '2026-02-30', defects: [] }, TODAY)),
    ).toContain('checkedOn')
  })

  it('refuses a check dated in the future', () => {
    // A check dated tomorrow suppresses the overdue warning for a check nobody has
    // made.
    const errors = validateHealthCheck(subject, { checkedOn: shift(1), defects: [] }, TODAY)
    expect(fields(errors)).toContain('checkedOn')
    expect(errors[0]?.message).toContain('future')
  })

  it('accepts a backdated check, because rounds are typed up days later', () => {
    expect(
      validateHealthCheck(subject, {
        checkedOn: shift(-4),
        reportedStatus: 'online',
        recording: 'recording',
        defects: [],
        note: '',
      }, TODAY),
    ).toEqual([])
  })

  it('refuses a check dated before the camera was commissioned', () => {
    const errors = validateHealthCheck(
      camera({ commissionedOn: '2026-01-01' }),
      { checkedOn: '2025-12-31', defects: [] },
      TODAY,
    )
    expect(fields(errors)).toContain('checkedOn')
  })

  it('refuses a check against a decommissioned camera', () => {
    // Almost always a check logged against the wrong name, and accepting it would
    // quietly resurrect a camera that is off the wall.
    const errors = validateHealthCheck(
      camera({ status: 'decommissioned' }),
      { checkedOn: TODAY, defects: [] },
      TODAY,
    )
    expect(fields(errors)).toContain('status')
  })

  it('rejects an unknown reported status or recording state', () => {
    expect(
      fields(
        validateHealthCheck(subject, { checkedOn: TODAY, reportedStatus: 'flaky', defects: [] }, TODAY),
      ),
    ).toContain('reportedStatus')
    expect(
      fields(
        validateHealthCheck(subject, { checkedOn: TODAY, recording: 'maybe', defects: [] }, TODAY),
      ),
    ).toContain('recording')
  })

  it('rejects a defect code that is not in the catalogue', () => {
    const errors = validateHealthCheck(
      subject,
      { checkedOn: TODAY, defects: ['smashed'] },
      TODAY,
    )
    expect(fields(errors)).toContain('defects')
  })

  it('rejects a stored offline as a hand-entered defect', () => {
    // It is derived from connectivity. A hand-entered one is how a streaming camera
    // stays flagged offline.
    expect(
      fields(validateHealthCheck(subject, { checkedOn: TODAY, defects: ['offline'] }, TODAY)),
    ).toContain('defects')
  })

  it('rejects a duplicated defect code', () => {
    expect(
      fields(validateHealthCheck(subject, { checkedOn: TODAY, defects: ['blur', 'blur'] }, TODAY)),
    ).toContain('defects')
  })

  it('requires a note when the defect is "other"', () => {
    // A bare "Other" cannot be triaged, costed or actioned without walking back to
    // the camera — which is the trip the check was supposed to save.
    const errors = validateHealthCheck(
      subject,
      { checkedOn: TODAY, defects: [OTHER_CAMERA_DEFECT_CODE], note: '   ' },
      TODAY,
    )
    expect(fields(errors)).toContain('note')
  })

  it('accepts "other" once it carries a note', () => {
    expect(
      validateHealthCheck(
        subject,
        {
          checkedOn: TODAY,
          reportedStatus: 'online',
          recording: 'recording',
          defects: [OTHER_CAMERA_DEFECT_CODE],
          note: 'Housing cracked, water ingress visible',
        },
        TODAY,
      ),
    ).toEqual([])
  })

  it('caps the note length', () => {
    const errors = validateHealthCheck(
      subject,
      { checkedOn: TODAY, defects: [], note: 'x'.repeat(CHECK_NOTE_MAX + 1) },
      TODAY,
    )
    expect(fields(errors)).toContain('note')
  })

  it('reports every problem at once rather than one at a time', () => {
    const errors = validateHealthCheck(
      camera({ status: 'decommissioned' }),
      { checkedOn: shift(3), reportedStatus: 'flaky', defects: ['nope'] },
      TODAY,
    )
    expect(new Set(fields(errors))).toEqual(
      new Set(['status', 'checkedOn', 'reportedStatus', 'defects']),
    )
  })
})

describe('statusAfterHealthCheck', () => {
  it('raises a fault when the camera is found dark', () => {
    expect(
      statusAfterHealthCheck('in_service', {
        reportedStatus: 'offline',
        recording: 'unknown',
        defects: [],
      }),
    ).toBe('fault_reported')
  })

  it('raises a fault when the camera is streaming but not recording', () => {
    expect(
      statusAfterHealthCheck('in_service', {
        reportedStatus: 'online',
        recording: 'not_recording',
        defects: [],
      }),
    ).toBe('fault_reported')
  })

  it('raises a fault for any observed defect, including a non-blinding one', () => {
    expect(
      statusAfterHealthCheck('in_service', {
        reportedStatus: 'online',
        recording: 'recording',
        defects: ['angle'],
      }),
    ).toBe('fault_reported')
  })

  it('does not raise a fault on silence', () => {
    // A camera that has never answered would otherwise be filed as broken on the
    // strength of nothing.
    expect(
      statusAfterHealthCheck('in_service', {
        reportedStatus: 'unknown',
        recording: 'unknown',
        defects: [],
      }),
    ).toBe('in_service')
  })

  it('returns a faulty camera to service on a clean check', () => {
    // A repair is proved by somebody looking at the camera, not by somebody
    // clicking a button, so there is no separate "mark repaired" step to forget.
    const clean = { reportedStatus: 'online', recording: 'recording', defects: [] } as const
    expect(statusAfterHealthCheck('fault_reported', clean)).toBe('in_service')
    expect(statusAfterHealthCheck('under_repair', clean)).toBe('in_service')
  })

  it('leaves a camera already away for repair where it is when it is still faulty', () => {
    // Same reasoning as an extinguisher already at the contractor: it must not
    // reappear on the list of things to send away.
    expect(
      statusAfterHealthCheck('under_repair', {
        reportedStatus: 'offline',
        recording: 'unknown',
        defects: [],
      }),
    ).toBe('under_repair')
  })

  it('never moves a decommissioned camera', () => {
    expect(
      statusAfterHealthCheck('decommissioned', {
        reportedStatus: 'online',
        recording: 'recording',
        defects: [],
      }),
    ).toBe('decommissioned')
  })
})

describe('applyHealthCheck', () => {
  const input = {
    checkedOn: shift(-1),
    reportedStatus: 'UP',
    recording: 'recording',
    defects: ['blur'],
    note: '  Lens filmed over  ',
  }

  it('builds an attributable entry from supplied time and actor, with no clock read', () => {
    const { check: entry } = applyHealthCheck(camera(), input, 'uid_bob', NOW)
    expect(entry.checkedOn).toBe(shift(-1))
    expect(entry.checkedBy).toBe('uid_bob')
    expect(entry.recordedAt).toBe(new Date(NOW).toISOString())
    expect(entry.id.startsWith('chk_')).toBe(true)
  })

  it('keeps the check day and the write instant as separate facts', () => {
    // The gap between them is the point: a fault found on a Friday round is often
    // typed in the following Monday.
    const { check: entry } = applyHealthCheck(camera(), input, 'uid_bob', NOW)
    expect(entry.checkedOn).not.toBe(entry.recordedAt.slice(0, 10))
  })

  it('normalises a synonym status and trims the note', () => {
    const { check: entry } = applyHealthCheck(camera(), input, 'uid_bob', NOW)
    expect(entry.reportedStatus).toBe('online')
    expect(entry.note).toBe('Lens filmed over')
  })

  it('falls back to unknown for an unrecognised recording state', () => {
    const { check: entry } = applyHealthCheck(
      camera(),
      { ...input, recording: 'probably' },
      'uid_bob',
      NOW,
    )
    expect(entry.recording).toBe('unknown')
  })

  it('drops empty defect codes, which a form submits for an unticked box', () => {
    const { check: entry } = applyHealthCheck(
      camera(),
      { ...input, defects: ['', 'blur', ''] },
      'uid_bob',
      NOW,
    )
    expect(entry.defects).toEqual(['blur'])
  })

  it('returns the status the check implies', () => {
    const { status } = applyHealthCheck(camera(), input, 'uid_bob', NOW)
    expect(status).toBe('fault_reported')
  })

  it('throws on an unknown defect code rather than silently dropping it', () => {
    // A discarded "view blocked" leaves a camera pointing at a skip and marked in
    // service.
    expect(() =>
      applyHealthCheck(camera(), { ...input, defects: ['smashed'] }, 'uid_bob', NOW),
    ).toThrow(/smashed/)
  })

  it('produces distinct ids for two checks recorded in the same millisecond', () => {
    const a = applyHealthCheck(camera(), input, 'uid_bob', NOW).check.id
    const b = applyHealthCheck(camera(), input, 'uid_bob', NOW).check.id
    expect(a).not.toBe(b)
  })
})

// ── Camera coherence ────────────────────────────────────────────────────────

describe('isUsableCameraName', () => {
  it('accepts an ordinary asset tag', () => {
    expect(isUsableCameraName('CAM-001')).toBe(true)
    expect(isUsableCameraName('  CAM-001  ')).toBe(true)
  })

  it('rejects names Firestore cannot use as a document id', () => {
    expect(isUsableCameraName('')).toBe(false)
    expect(isUsableCameraName('   ')).toBe(false)
    expect(isUsableCameraName('site/CAM-1')).toBe(false)
    expect(isUsableCameraName('.')).toBe(false)
    expect(isUsableCameraName('..')).toBe(false)
    expect(isUsableCameraName('__name__')).toBe(false)
    expect(isUsableCameraName('x'.repeat(201))).toBe(false)
  })
})

describe('validateCamera', () => {
  it('accepts a complete camera', () => {
    expect(validateCamera(cameraInput())).toEqual([])
  })

  it('requires the identity fields', () => {
    expect(fields(validateCamera(cameraInput({ name: '' })))).toContain('name')
    expect(fields(validateCamera(cameraInput({ name: 'a/b' })))).toContain('name')
    expect(fields(validateCamera(cameraWithout('cameraType')))).toContain('cameraType')
    expect(
      fields(validateCamera(cameraInput({ cameraType: 'Webcam' as never }))),
    ).toContain('cameraType')
  })

  it('requires the placement, because a camera without it is invisible to scoped roles', () => {
    expect(fields(validateCamera(cameraInput({ siteId: '' })))).toContain('siteId')
    expect(fields(validateCamera(cameraInput({ region: '' })))).toContain('region')
    expect(fields(validateCamera(cameraInput({ entity: '' })))).toContain('entity')
  })

  it('requires both location fields, for different reasons', () => {
    expect(fields(validateCamera(cameraInput({ locationDetail: '' })))).toContain('locationDetail')
    const coverage = validateCamera(cameraInput({ coverageArea: '  ' }))
    expect(fields(coverage)).toContain('coverageArea')
    expect(coverage[0]?.message).toContain('footage request')
  })

  it('requires a recorder, because the cascade is worked out down that chain', () => {
    const errors = validateCamera(cameraInput({ recorderId: '' }))
    expect(fields(errors)).toContain('recorderId')
    expect(errors[0]?.message).toContain('separately')
  })

  it('requires retention and a check interval', () => {
    expect(fields(validateCamera(cameraWithout('retentionDays')))).toContain('retentionDays')
    expect(fields(validateCamera(cameraWithout('checkIntervalDays')))).toContain(
      'checkIntervalDays',
    )
  })

  it('rejects a fractional retention rather than rounding it', () => {
    // Rounding would mean the stored value and the typed value disagree about when
    // footage disappears.
    expect(fields(validateCamera(cameraInput({ retentionDays: 30.5 })))).toContain('retentionDays')
  })

  it('rejects retention and interval outside their bounds', () => {
    expect(fields(validateCamera(cameraInput({ retentionDays: 0 })))).toContain('retentionDays')
    expect(fields(validateCamera(cameraInput({ retentionDays: 3651 })))).toContain('retentionDays')
    expect(fields(validateCamera(cameraInput({ checkIntervalDays: 0 })))).toContain(
      'checkIntervalDays',
    )
    expect(fields(validateCamera(cameraInput({ checkIntervalDays: 366 })))).toContain(
      'checkIntervalDays',
    )
  })

  it('rejects a non-numeric retention arriving from a form or an API client', () => {
    expect(
      fields(validateCamera(cameraInput({ retentionDays: '30' as never }))),
    ).toContain('retentionDays')
    expect(
      fields(validateCamera(cameraInput({ retentionDays: Number.NaN }))),
    ).toContain('retentionDays')
  })

  it('accepts a missing commission date but rejects an unreal one', () => {
    expect(validateCamera(cameraInput({ commissionedOn: null }))).toEqual([])
    expect(fields(validateCamera(cameraInput({ commissionedOn: '2026-02-30' })))).toContain(
      'commissionedOn',
    )
  })

  it('rejects a status or reported status outside the declared sets', () => {
    expect(fields(validateCamera(cameraInput({ status: 'active' as never })))).toContain('status')
    expect(
      fields(validateCamera(cameraInput({ reportedStatus: 'flaky' as never }))),
    ).toContain('reportedStatus')
  })
})

// ── Retention ───────────────────────────────────────────────────────────────

describe('footageWindowState', () => {
  it('reports footage well inside the window as available', () => {
    const state = footageWindowState({ footageFrom: shift(-5), retentionDays: 30 }, TODAY)
    expect(state.availability).toBe('available')
    expect(state.expiresOn).toBe(shift(25))
    expect(state.daysRemaining).toBe(25)
  })

  it('measures from the START of the window, not the end', () => {
    // The error that matters. Measured from footageTo, a request for the 1st to the
    // 20th would read as available on the strength of the 20th still being there,
    // and someone would approve the release of nineteen days that no longer exist.
    const state = footageWindowState({ footageFrom: shift(-40), retentionDays: 30 }, TODAY)
    expect(state.availability).toBe('expired')
    expect(state.daysRemaining).toBe(-10)
  })

  it('is expiring_soon at the edge of the warning window, inclusive', () => {
    const edge = footageWindowState(
      { footageFrom: shift(-30 + FOOTAGE_EXPIRING_SOON_DAYS), retentionDays: 30 },
      TODAY,
    )
    expect(edge.daysRemaining).toBe(FOOTAGE_EXPIRING_SOON_DAYS)
    expect(edge.availability).toBe('expiring_soon')

    const outside = footageWindowState(
      { footageFrom: shift(-30 + FOOTAGE_EXPIRING_SOON_DAYS + 1), retentionDays: 30 },
      TODAY,
    )
    expect(outside.availability).toBe('available')
  })

  it('is expiring_soon on the day it goes, not expired', () => {
    // It is still there for the rest of the day; calling it gone at 00:01 refuses a
    // request that could have been served.
    const state = footageWindowState({ footageFrom: shift(-30), retentionDays: 30 }, TODAY)
    expect(state.daysRemaining).toBe(0)
    expect(state.availability).toBe('expiring_soon')
  })

  it('is expired the day after, with no gap between the buckets', () => {
    const state = footageWindowState({ footageFrom: shift(-31), retentionDays: 30 }, TODAY)
    expect(state.daysRemaining).toBe(-1)
    expect(state.availability).toBe('expired')
  })

  it('is unknown when the retention period is unusable', () => {
    for (const retentionDays of [0, -1, 30.5, Number.NaN]) {
      expect(
        footageWindowState({ footageFrom: shift(-5), retentionDays }, TODAY).availability,
      ).toBe('unknown')
    }
  })

  it('is unknown when the window start is not a date', () => {
    expect(footageWindowState({ footageFrom: '', retentionDays: 30 }, TODAY).availability).toBe(
      'unknown',
    )
    expect(
      footageWindowState({ footageFrom: '2026-02-30', retentionDays: 30 }, TODAY).availability,
    ).toBe('unknown')
  })

  it('ranks unknown above available so it cannot hide at the bottom of a list', () => {
    expect(FOOTAGE_AVAILABILITY_RANK.expired).toBeLessThan(FOOTAGE_AVAILABILITY_RANK.expiring_soon)
    expect(FOOTAGE_AVAILABILITY_RANK.expiring_soon).toBeLessThan(FOOTAGE_AVAILABILITY_RANK.unknown)
    expect(FOOTAGE_AVAILABILITY_RANK.unknown).toBeLessThan(FOOTAGE_AVAILABILITY_RANK.available)
  })

  it('throws on a malformed today rather than reporting footage as available', () => {
    expect(() =>
      footageWindowState({ footageFrom: shift(-5), retentionDays: 30 }, 'yesterday'),
    ).toThrow(TypeError)
  })
})

describe('sortFootageRequestsByUrgency', () => {
  it('sorts worst availability first, then oldest request first', () => {
    const gone = request({ footageFrom: shift(-40), createdAt: '2026-08-01T00:00:00.000Z' })
    const soon = request({ footageFrom: shift(-29), createdAt: '2026-08-02T00:00:00.000Z' })
    const fineOld = request({ footageFrom: shift(-2), createdAt: '2026-08-03T00:00:00.000Z' })
    const fineNew = request({ footageFrom: shift(-2), createdAt: '2026-08-05T00:00:00.000Z' })

    const sorted = sortFootageRequestsByUrgency([fineNew, fineOld, soon, gone], TODAY)
    expect(sorted.map((r) => r.createdAt)).toEqual([
      '2026-08-01T00:00:00.000Z',
      '2026-08-02T00:00:00.000Z',
      '2026-08-03T00:00:00.000Z',
      '2026-08-05T00:00:00.000Z',
    ])
  })

  it('does not mutate its input', () => {
    const list = [request({ footageFrom: shift(-2) }), request({ footageFrom: shift(-40) })]
    sortFootageRequestsByUrgency(list, TODAY)
    expect(list[0]?.footageFrom).toBe(shift(-2))
  })
})

// ── Raising a request ───────────────────────────────────────────────────────

describe('validateFootageRequest', () => {
  const subject = camera({ commissionedOn: '2025-06-01', retentionDays: 30 })

  it('accepts a proportionate request for footage still in range', () => {
    expect(validateFootageRequest(requestInput(), subject, TODAY)).toEqual([])
  })

  it('requires the fields an approver cannot decide without', () => {
    const errors = validateFootageRequest(
      requestInput({
        cameraName: '',
        purpose: '',
        justification: '',
        releaseTo: '',
      }),
      subject,
      TODAY,
    )
    expect(new Set(fields(errors))).toEqual(
      new Set(['cameraName', 'purpose', 'justification', 'releaseTo']),
    )
  })

  it('accepts a sealed justification without trying to read it', () => {
    // By the time this runs server-side the value is an envelope string. A length
    // or content check here would be measuring ciphertext.
    expect(
      validateFootageRequest(
        requestInput({ justification: 'enc:v1:Zm9vYmFy', releaseTo: 'enc:v1:YmFy' }),
        subject,
        TODAY,
      ),
    ).toEqual([])
  })

  it('requires both ends of the window and rejects unreal dates', () => {
    expect(fields(validateFootageRequest(requestInput({ footageFrom: '' }), subject, TODAY))).toContain(
      'footageFrom',
    )
    expect(fields(validateFootageRequest(requestInput({ footageTo: '' }), subject, TODAY))).toContain(
      'footageTo',
    )
    expect(
      fields(validateFootageRequest(requestInput({ footageFrom: '2026-02-30' }), subject, TODAY)),
    ).toContain('footageFrom')
  })

  it('rejects a window that ends before it starts', () => {
    const errors = validateFootageRequest(
      requestInput({ footageFrom: shift(-2), footageTo: shift(-5) }),
      subject,
      TODAY,
    )
    expect(fields(errors)).toContain('footageTo')
  })

  it('rejects footage for a day that has not happened', () => {
    const from = validateFootageRequest(
      requestInput({ footageFrom: shift(1), footageTo: shift(2) }),
      subject,
      TODAY,
    )
    expect(fields(from)).toContain('footageFrom')

    const to = validateFootageRequest(
      requestInput({ footageFrom: shift(-1), footageTo: shift(1) }),
      subject,
      TODAY,
    )
    expect(fields(to)).toContain('footageTo')
  })

  it('accepts a window that ends today', () => {
    expect(
      validateFootageRequest(
        requestInput({ footageFrom: shift(-2), footageTo: TODAY }),
        subject,
        TODAY,
      ),
    ).toEqual([])
  })

  it('caps the window at the proportionality limit, counting both end days', () => {
    const atLimit = validateFootageRequest(
      requestInput({
        footageFrom: shift(-(FOOTAGE_WINDOW_MAX_DAYS - 1)),
        footageTo: TODAY,
        retentionDays: 90,
      }),
      camera({ commissionedOn: '2025-06-01', retentionDays: 90 }),
      TODAY,
    )
    expect(atLimit).toEqual([])

    const overLimit = validateFootageRequest(
      requestInput({
        footageFrom: shift(-FOOTAGE_WINDOW_MAX_DAYS),
        footageTo: TODAY,
        retentionDays: 90,
      }),
      camera({ commissionedOn: '2025-06-01', retentionDays: 90 }),
      TODAY,
    )
    expect(fields(overLimit)).toContain('footageTo')
    expect(overLimit[0]?.message).toContain('proportionate')
  })

  it('refuses a window that starts before the camera existed', () => {
    const errors = validateFootageRequest(
      requestInput({ footageFrom: '2025-05-01', footageTo: '2025-05-02' }),
      subject,
      TODAY,
    )
    expect(fields(errors)).toContain('footageFrom')
    expect(errors.some((e) => e.message.includes('commissioned'))).toBe(true)
  })

  it('refuses a request whose footage has already gone, at the point of raising it', () => {
    // The requester is the only person who can still do something about it. Letting
    // it through wastes their time and an approver's.
    const errors = validateFootageRequest(
      requestInput({ footageFrom: shift(-45), footageTo: shift(-45) }),
      subject,
      TODAY,
    )
    expect(fields(errors)).toContain('footageFrom')
    expect(errors.some((e) => e.message.includes('overwritten'))).toBe(true)
  })

  it('checks the dates even when the camera is not available to check against', () => {
    // A missing camera must not turn off the date rules as well.
    const errors = validateFootageRequest(
      requestInput({ footageFrom: shift(1), footageTo: shift(2) }),
      null,
      TODAY,
    )
    expect(fields(errors)).toContain('footageFrom')
  })

  it('stops at the date errors rather than reporting a window it cannot read', () => {
    const errors = validateFootageRequest(
      requestInput({ footageFrom: 'nonsense', footageTo: 'nonsense' }),
      subject,
      TODAY,
    )
    expect(new Set(fields(errors))).toEqual(new Set(['footageFrom', 'footageTo']))
  })
})

// ── Deciding a request ──────────────────────────────────────────────────────

describe('refuseFootageDecision', () => {
  const pending = request({ status: 'requested', requestedBy: 'uid_alice' })

  it('permits an approval by someone other than the requester', () => {
    expect(refuseFootageDecision(pending, 'approved', 'uid_bob', null, TODAY)).toBeNull()
  })

  it('refuses self-approval', () => {
    // A decision one person both asks for and grants is not a control.
    expect(refuseFootageDecision(pending, 'approved', 'uid_alice', null, TODAY)).toBe(
      'self_approval',
    )
  })

  it('permits the requester to refuse or withdraw their own request', () => {
    // Separation of duties applies to granting a disclosure, not to declining one.
    expect(refuseFootageDecision(pending, 'withdrawn', 'uid_alice', 'no longer needed', TODAY)).toBeNull()
  })

  it('refuses approving footage that has already been overwritten', () => {
    // An approval whose footage is gone closes the request in the "granted" column
    // of a disclosure log while the requester still has nothing.
    const stale = request({ status: 'requested', requestedBy: 'uid_alice', footageFrom: shift(-45) })
    expect(refuseFootageDecision(stale, 'approved', 'uid_bob', null, TODAY)).toBe('footage_expired')
  })

  it('refuses fulfilling a request whose footage went after it was approved', () => {
    // Approved on Monday, footage gone on Tuesday, marked released on Wednesday
    // would put a hand-over that did not happen on the record.
    const stale = request({ status: 'approved', requestedBy: 'uid_alice', footageFrom: shift(-45) })
    expect(refuseFootageDecision(stale, 'fulfilled', 'uid_bob', null, TODAY)).toBe('footage_expired')
  })

  it('still allows withdrawing a request whose footage has gone', () => {
    // A requester tidying up something that can no longer be served must not be
    // blocked from doing so.
    const stale = request({ status: 'requested', requestedBy: 'uid_alice', footageFrom: shift(-45) })
    expect(
      refuseFootageDecision(stale, 'withdrawn', 'uid_alice', 'footage gone', TODAY),
    ).toBeNull()
  })

  it('requires a reason for a refusal and a withdrawal, but not an approval', () => {
    expect(refuseFootageDecision(pending, 'refused', 'uid_bob', null, TODAY)).toBe('reason_required')
    expect(refuseFootageDecision(pending, 'refused', 'uid_bob', '   ', TODAY)).toBe('reason_required')
    expect(refuseFootageDecision(pending, 'refused', 'uid_bob', 'Not proportionate', TODAY)).toBeNull()
    expect(refuseFootageDecision(pending, 'withdrawn', 'uid_bob', null, TODAY)).toBe('reason_required')
  })

  it('treats every terminal status as final', () => {
    for (const terminal of ['refused', 'fulfilled', 'withdrawn'] as const) {
      const closed = request({ status: terminal, requestedBy: 'uid_alice' })
      expect(refuseFootageDecision(closed, 'approved', 'uid_bob', null, TODAY)).toBe('not_allowed')
    }
  })

  it('refuses skipping the decision and going straight to released', () => {
    expect(refuseFootageDecision(pending, 'fulfilled', 'uid_bob', null, TODAY)).toBe('not_allowed')
  })

  it('distinguishes an unknown status from an illegal move', () => {
    expect(refuseFootageDecision(pending, 'released', 'uid_bob', null, TODAY)).toBe('unknown_to')
    expect(
      refuseFootageDecision(
        request({ status: 'pending' as never, requestedBy: 'uid_alice' }),
        'approved',
        'uid_bob',
        null,
        TODAY,
      ),
    ).toBe('unknown_from')
  })

  it('reports a no-op move as same_status', () => {
    expect(refuseFootageDecision(pending, 'requested', 'uid_bob', null, TODAY)).toBe('same_status')
  })

  it('leaves every status other than the entry state reachable', () => {
    for (const target of FOOTAGE_REQUEST_STATUSES) {
      if (target === 'requested') continue
      const reachable = FOOTAGE_REQUEST_STATUSES.some(
        (from) =>
          from !== target &&
          refuseFootageDecision(
            request({ status: from, requestedBy: 'uid_alice' }),
            target,
            'uid_bob',
            'because',
            TODAY,
          ) === null,
      )
      expect(reachable, `${target} is unreachable`).toBe(true)
    }
  })
})

describe('applyFootageDecision', () => {
  const pending = request({ status: 'requested', requestedBy: 'uid_alice' })

  it('records the decision, the decider and the instant', () => {
    const patch = applyFootageDecision(pending, 'approved', 'uid_bob', NOW, null, TODAY)
    expect(patch.status).toBe('approved')
    expect(patch.decidedBy).toBe('uid_bob')
    expect(patch.decidedAt).toBe(new Date(NOW).toISOString())
    expect(patch.decisions).toHaveLength(1)
    expect(patch.decisions[0]).toMatchObject({ from: 'requested', to: 'approved', by: 'uid_bob' })
  })

  it('appends rather than replacing, so the trail survives', () => {
    const approved = applyFootageDecision(pending, 'approved', 'uid_bob', NOW, null, TODAY)
    const next = applyFootageDecision(
      { ...pending, status: 'approved', decisions: approved.decisions },
      'fulfilled',
      'uid_bob',
      NOW + 1000,
      null,
      TODAY,
    )
    expect(next.decisions.map((d) => d.to)).toEqual(['approved', 'fulfilled'])
  })

  it('normalises a blank reason to null so "none given" is one value, not two', () => {
    const patch = applyFootageDecision(pending, 'approved', 'uid_bob', NOW, '   ', TODAY)
    expect(patch.decisions[0]?.reason).toBeNull()
  })

  it('trims a supplied reason', () => {
    const patch = applyFootageDecision(pending, 'refused', 'uid_bob', NOW, '  Not proportionate  ', TODAY)
    expect(patch.decisions[0]?.reason).toBe('Not proportionate')
  })

  it('throws on a decision refuseFootageDecision would reject', () => {
    // Reaching here with an illegal move is a programming error; the guard is the
    // check.
    expect(() => applyFootageDecision(pending, 'approved', 'uid_alice', NOW, null, TODAY)).toThrow(
      /self_approval/,
    )
    expect(() => applyFootageDecision(pending, 'fulfilled', 'uid_bob', NOW, null, TODAY)).toThrow(
      /not_allowed/,
    )
  })

  it('does not mutate the request it was given', () => {
    applyFootageDecision(pending, 'approved', 'uid_bob', NOW, null, TODAY)
    expect(pending.status).toBe('requested')
    expect(pending.decisions).toHaveLength(0)
  })
})

describe('decisionsNewestFirst', () => {
  it('orders newest first without mutating', () => {
    const decisions = [
      { id: 'a', from: 'requested', to: 'approved', at: '2026-08-01T00:00:00.000Z', by: 'x', reason: null },
      { id: 'b', from: 'approved', to: 'fulfilled', at: '2026-08-05T00:00:00.000Z', by: 'x', reason: null },
    ] as const
    const subject = request({ decisions: [...decisions] })
    expect(decisionsNewestFirst(subject).map((d) => d.id)).toEqual(['b', 'a'])
    expect(subject.decisions.map((d) => d.id)).toEqual(['a', 'b'])
  })

  it('is empty for a request nobody has decided', () => {
    expect(decisionsNewestFirst(request())).toEqual([])
  })
})

// ── Authority ───────────────────────────────────────────────────────────────

const NORTH: RecordTarget = { siteId: 'site_a', region: 'North', entity: 'COCO' }
const SOUTH: RecordTarget = { siteId: 'site_b', region: 'South', entity: 'FOFO' }

const principal = (
  assignments: Principal['assignments'],
  uid = 'uid_test',
): Principal => ({ uid, orgId: 'org_acme', assignments })

describe('authority', () => {
  const admin = principal([{ role: 'admin', scopeId: null }])
  const siteAdmin = principal([{ role: 'site_admin', scopeId: 'site_a' }])
  const regionAdmin = principal([{ role: 'region_admin', scopeId: 'North' }])
  const employee = principal([{ role: 'employee', scopeId: 'site_a' }])

  it('lets an admin do everything anywhere', () => {
    expect(canViewCctv(admin, SOUTH)).toBe(true)
    expect(canCreateCamera(admin, SOUTH)).toBe(true)
    expect(canUpdateCamera(admin, NORTH, SOUTH)).toBe(true)
    expect(canDecommissionCamera(admin, SOUTH)).toBe(true)
  })

  it('lets a site admin run the cameras at their own site but not remove them', () => {
    // Walking the round is the job; taking a camera off the register — and with it
    // the record of what was covered — is a wider decision.
    expect(canViewCctv(siteAdmin, NORTH)).toBe(true)
    expect(canCreateCamera(siteAdmin, NORTH)).toBe(true)
    expect(canRecordHealthCheck(siteAdmin, NORTH)).toBe(true)
    expect(canDecommissionCamera(siteAdmin, NORTH)).toBe(false)
  })

  it('confines a site admin to their own site', () => {
    expect(canViewCctv(siteAdmin, SOUTH)).toBe(false)
    expect(canCreateCamera(siteAdmin, SOUTH)).toBe(false)
  })

  it('gives an employee read access and nothing else', () => {
    expect(canViewCctv(employee, NORTH)).toBe(true)
    expect(canCreateCamera(employee, NORTH)).toBe(false)
    expect(canRecordHealthCheck(employee, NORTH)).toBe(false)
    // An Employee cannot raise a footage request. Deliberate: a request is a
    // record about identifiable people and carries a justification somebody has to
    // stand behind.
    expect(canRequestFootage(employee, NORTH)).toBe(false)
    expect(canDecideFootageRequest(employee, NORTH)).toBe(false)
  })

  it('requires authority over BOTH placements to move a camera', () => {
    // Checking only the incoming placement would let a North Region Admin write
    // their own region onto a South camera and take it into their own authority;
    // checking only the existing one is the mirror failure.
    expect(canUpdateCamera(regionAdmin, NORTH, NORTH)).toBe(true)
    expect(canUpdateCamera(regionAdmin, NORTH, SOUTH)).toBe(false)
    expect(canUpdateCamera(regionAdmin, SOUTH, NORTH)).toBe(false)
  })

  it('builds the same target shape from a camera and from a request', () => {
    expect(cameraTarget(camera())).toEqual(NORTH)
    expect(footageRequestTarget(request())).toEqual(NORTH)
  })
})

// ── The shipped schemas ─────────────────────────────────────────────────────

describe('the shipped CCTV schemas', () => {
  it('are internally coherent', () => {
    // A duplicate key or an SLA on a stage that does not exist produces a form that
    // cannot be filled in rather than an error message.
    expect(validateSchema(CCTV_SCHEMA)).toEqual([])
    expect(validateSchema(CCTV_FOOTAGE_REQUEST_SCHEMA)).toEqual([])
  })

  it('are both registered in CCTV_SCHEMAS under their own module id', () => {
    // A camera register with no footage-request schema is a module whose second
    // half throws at runtime.
    expect(Object.keys(CCTV_SCHEMAS).sort()).toEqual(['cctv', 'cctvFootageRequests'])
    for (const [moduleId, schema] of Object.entries(CCTV_SCHEMAS)) {
      expect(schema.moduleId).toBe(moduleId)
    }
  })

  it('declare the same camera statuses the domain enforces', () => {
    // The reason this test exists: an earlier version of the equipment schema
    // declared a workflow that shared not one value with the statuses the module
    // actually used, so every real asset sat in an unknown stage.
    expect(CCTV_SCHEMA.granularity.workflow).toEqual([...CAMERA_STATUSES])
  })

  it('declare the same footage statuses the transition table contains', () => {
    expect([...CCTV_FOOTAGE_REQUEST_SCHEMA.granularity.workflow].sort()).toEqual(
      [...FOOTAGE_REQUEST_STATUSES].sort(),
    )
  })

  it('keep every camera field queryable', () => {
    // A camera's location and coverage area are what a footage request is resolved
    // against, so sealing any of them would mean answering "which camera saw the
    // loading bay" by downloading the register and decrypting it in a browser.
    expect(CCTV_SCHEMA.fields.filter((f) => f.sensitivity !== 'plain')).toEqual([])
  })

  it('seal exactly the two footage-request fields that describe people', () => {
    const sealed = CCTV_FOOTAGE_REQUEST_SCHEMA.fields
      .filter((f) => f.sensitivity !== 'plain')
      .map((f) => f.key)
    expect(sealed.sort()).toEqual(['justification', 'releaseTo'])
    // `purpose` stays plain because a disclosure register is reported by it.
    expect(
      CCTV_FOOTAGE_REQUEST_SCHEMA.fields.find((f) => f.key === 'purpose')?.sensitivity,
    ).toBe('plain')
  })

  it('accepts a camera the domain also accepts', () => {
    // The two validators must agree about the same record: the schema for the
    // fields, validateCamera for the relationships between them.
    const values: Record<string, unknown> = {
      name: 'CAM-001',
      cameraType: 'Fixed Dome',
      make: 'Hikvision',
      model: 'DS-2CD',
      siteId: 'site_a',
      locationDetail: 'Warehouse, north wall',
      coverageArea: 'Loading bay',
      recorderId: 'NVR-01',
      channel: 'CH-04',
      ipAddress: '10.0.4.21',
      retentionDays: 30,
      checkIntervalDays: 30,
      commissionedOn: '2025-06-01',
      notes: 'Replaced 2026-01',
    }
    expect(validateAgainstSchema(CCTV_SCHEMA, values)).toEqual([])
    expect(validateCamera(cameraInput())).toEqual([])
  })

  it('rejects a camera type the domain would also reject', () => {
    const errors = validateAgainstSchema(CCTV_SCHEMA, {
      name: 'CAM-001',
      cameraType: 'Webcam',
      siteId: 'site_a',
      locationDetail: 'x',
      coverageArea: 'y',
      recorderId: 'NVR-01',
      retentionDays: 30,
      checkIntervalDays: 30,
    })
    expect(fields(errors)).toContain('cameraType')
  })

  it('does not offer status, reportedStatus, recording or checks as form fields', () => {
    // They are workflow and observation, not data entry. Rendering them would let
    // whoever fills the form in declare the camera healthy in the same action that
    // created it — the same reasoning as `status` in workflow.ts.
    const keys = new Set(CCTV_SCHEMA.fields.map((f) => f.key))
    for (const owned of ['status', 'reportedStatus', 'recording', 'checks']) {
      expect(keys.has(owned), `${owned} must not be a form field`).toBe(false)
    }
  })

  it('does not offer status or requestedBy on a footage request either', () => {
    const keys = new Set(CCTV_FOOTAGE_REQUEST_SCHEMA.fields.map((f) => f.key))
    for (const owned of ['status', 'requestedBy', 'decidedBy', 'decisions', 'retentionDays']) {
      expect(keys.has(owned), `${owned} must not be a form field`).toBe(false)
    }
  })

  it('declares every reported status and recording state it enforces', () => {
    // Guards against the enums drifting apart from the labels a page renders.
    expect(CAMERA_REPORTED_STATUSES).toHaveLength(3)
    expect(CAMERA_RECORDING_STATES).toHaveLength(3)
  })
})
