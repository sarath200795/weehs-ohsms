// ─────────────────────────────────────────────────────────────────────────────
// Emergency equipment — extinguishers, AEDs and fire alarm devices.
//
// ── What is NOT in this file, and why ────────────────────────────────────────
//
// The capture form is not here. Every field, its type, its options and its
// conditional visibility live in the `equipment` entry of DEFAULT_SCHEMAS
// (schema-defaults.ts) and are rendered by SchemaForm and validated by
// validateAgainstSchema. Writing a second per-field validator here would give the
// platform two things that can disagree about what a valid asset is — the exact
// duplication the schema engine exists to prevent.
//
// What IS here is everything a schema cannot express:
//
//   1. DUE STATE — computed from stored dates, never stored. A stored
//      "compliant" flag needs a nightly job to stay true, and the morning that
//      job fails to run the whole estate reports as in date. Comparing dates
//      costs nothing and cannot go stale. Same reasoning as isOverdue in
//      action.ts.
//
//   2. DEFECT ROUTING — which faults put an extinguisher into the refill
//      pipeline and which are fixed in place. This is a workflow consequence of a
//      data value, so no field definition can carry it.
//
//   3. CROSS-FIELD COHERENCE — an AED carrying a capacity, a next-service date
//      before the install date, an extinguisher with no refill date at all.
//      validateAgainstSchema checks each field against its own definition; these
//      are relationships BETWEEN fields.
//
//   4. AUTHORITY — thin wrappers over can(), so the question a caller asks is
//      "may this principal do this here", never "what role is this".
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate, Instant } from './base'
import { daysBetween } from './base'
import { newId } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import type { FieldError } from './site'

/** Collection under `organizations/{orgId}/`. Matches MODULES['equipment']. */
export const EQUIPMENT_COLLECTION = 'equipment'

/** Module id, so getSchema/validateAgainstSchema callers never spell it twice. */
export const EQUIPMENT_MODULE_ID = 'equipment'

// ── The three kinds of asset ─────────────────────────────────────────────────
//
// One collection, discriminated by `kind`, rather than three collections. They
// share a location, a service history, a defect log and — most importantly — one
// authorization surface: an inspection round walks past all three, and a Site
// Admin's reach over them is identical. Three collections would mean three rules
// blocks and three list queries to answer "what is out of date at this site".

export const EQUIPMENT_KINDS = ['Fire Extinguisher', 'AED', 'Fire Alarm Device'] as const
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number]

export const isEquipmentKind = (value: unknown): value is EquipmentKind =>
  typeof value === 'string' && (EQUIPMENT_KINDS as readonly string[]).includes(value)

/**
 * Asset lifecycle.
 *
 * Taken from the extinguisher refill pipeline, which is the only kind with a
 * multi-step service loop: a fault is found (`to_be_refilled`), the cylinder goes
 * away (`in_process_refilling`), it comes back (`active`). AEDs and fire alarm
 * devices use `active` and `closed` only — their faults are repaired in place, so
 * they never enter the refill states.
 *
 * `closed` means the asset is out of service for good. It is NOT a delete:
 * nothing in this system is hard-deleted, and a retired extinguisher's defect
 * history is exactly what an auditor asks for.
 */
export const EQUIPMENT_STATUSES = [
  'active',
  'to_be_refilled',
  'in_process_refilling',
  'closed',
] as const
export type EquipmentStatus = (typeof EQUIPMENT_STATUSES)[number]

export const EQUIPMENT_STATUS_LABELS: Readonly<Record<EquipmentStatus, string>> = {
  active: 'In service',
  to_be_refilled: 'To be refilled',
  in_process_refilling: 'Refilling',
  closed: 'Out of service',
}

/** The statuses from which an asset is still expected to work in an emergency. */
export const isServiceable = (status: EquipmentStatus): boolean => status === 'active'

// ── The stored record ────────────────────────────────────────────────────────

/** One reported fault, appended to the asset. */
export interface EquipmentDefect {
  /**
   * Required and never an array index. See the header of action.ts for the bug
   * that produced: a tracker using the position in an array as the handle writes
   * to the wrong row the moment anything is inserted or removed.
   */
  readonly id: string
  /** A code from DEFECTS_BY_KIND for this asset's kind. */
  readonly code: string
  /** Mandatory when the code is `other` — see validateDefectReport. */
  readonly note: string
  readonly reportedAt: Instant
  readonly reportedBy: string
  /** Whether this report is what moved the asset into the refill pipeline. */
  readonly triggeredRefill: boolean
}

/**
 * An emergency equipment asset.
 *
 * `siteId`, `region` and `entity` are all carried on the record. The
 * denormalisation is not redundancy — it is what lets `can()` and the Firestore
 * rules decide authority from the document alone, with no lookup of the site
 * register on every read. See RecordTarget in rbac.ts.
 */
export interface EquipmentAsset extends BaseDocument {
  /** Narrowed from BaseDocument: an asset always stands somewhere. */
  readonly siteId: string
  readonly region: string
  readonly entity: string

  readonly kind: EquipmentKind
  /** Also the document id — the asset's stamped serial is its natural key. */
  readonly serialNo: string
  readonly locationDetail: string

  /** Extinguishers only. Null on every other kind. */
  readonly extinguisherType: string | null
  readonly capacity: string | null
  /** Fire alarm devices only. */
  readonly fasDeviceType: string | null

  readonly dateOfDeployment: CalendarDate | null
  /** Extinguishers: the two statutory service clocks. */
  readonly dateOfNextRefill: CalendarDate | null
  readonly dateOfNextHPT: CalendarDate | null
  /** AED and fire alarm devices: one service clock. */
  readonly dateOfNextService: CalendarDate | null

  readonly status: EquipmentStatus
  readonly defects: readonly EquipmentDefect[]
}

/** Fields a caller supplies; the rest are stamped by the repository. */
export type EquipmentInput = Omit<
  EquipmentAsset,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** An asset's scope target, in the one shape every authority check takes. */
export const equipmentTarget = (
  asset: Pick<EquipmentAsset, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: asset.siteId,
  region: asset.region,
  entity: asset.entity,
})

// ── Calendar arithmetic ──────────────────────────────────────────────────────

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Is this a real `YYYY-MM-DD` date?
 *
 * Shape alone is not enough: `2026-02-30` matches the pattern and is not a date.
 * Round-tripping through UTC catches it, and catching it matters because a
 * nonsense date would otherwise land in the store and make a due calculation
 * produce a number nobody can explain.
 */
// Not exported: base.ts owns the public isCalendarDate. This narrows the type,
// which base's boolean predicate does not, so it stays as a local guard.
function isCalendarDateGuard(value: unknown): value is CalendarDate {
  if (typeof value !== 'string' || !DATE_SHAPE.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  const stamp = Date.UTC(year, month - 1, day)
  const back = new Date(stamp)
  return (
    back.getUTCFullYear() === year &&
    back.getUTCMonth() === month - 1 &&
    back.getUTCDate() === day
  )
}

/**
 * Whole days from `from` to `to`. Negative when `to` is in the past.
 *
 * Computed in UTC day numbers rather than by subtracting Date objects, so a
 * daylight-saving transition between the two dates cannot produce 29.958 days and
 * round the wrong way. A compliance date is a calendar date, not an instant.
 */


// ── Due state ────────────────────────────────────────────────────────────────

/**
 * The warning window, in days.
 *
 * 30 days is enough notice to raise a purchase order and book a contractor, which
 * is what the window is for.
 */
export const DUE_SOON_DAYS = 30

/**
 * Ordered worst-first. `unknown` sits between due_soon and ok deliberately: an
 * extinguisher with no refill date recorded is NOT compliant — nobody knows when
 * it was last serviced — so it must not sort below an asset with a date in the
 * future. It ranks below `overdue` and `due_soon` because those are known
 * failures against a known date, and a known failure outranks a gap in the
 * record.
 */
export const DUE_LEVELS = ['overdue', 'due_soon', 'unknown', 'ok'] as const
export type DueLevel = (typeof DUE_LEVELS)[number]

export const DUE_LEVEL_RANK: Readonly<Record<DueLevel, number>> = {
  overdue: 0,
  due_soon: 1,
  unknown: 2,
  ok: 3,
}

/**
 * The word shown beside the badge.
 *
 * Every due state has one, because colour must never be the only carrier of
 * meaning: red and amber are indistinguishable to a red-green colourblind reader,
 * and this is the list that says whether the fire cover at a site is legal.
 */
export const DUE_LEVEL_LABELS: Readonly<Record<DueLevel, string>> = {
  overdue: 'Overdue',
  due_soon: 'Due soon',
  ok: 'In date',
  unknown: 'No date set',
}

/** Which service clocks apply to a kind. Keys are `EquipmentAsset` field names. */
export const DUE_DATE_FIELDS: Readonly<
  Record<EquipmentKind, ReadonlyArray<{ readonly key: DueDateKey; readonly label: string }>>
> = {
  'Fire Extinguisher': [
    { key: 'dateOfNextRefill', label: 'Refill' },
    { key: 'dateOfNextHPT', label: 'Pressure test' },
  ],
  AED: [{ key: 'dateOfNextService', label: 'Service' }],
  'Fire Alarm Device': [{ key: 'dateOfNextService', label: 'Service' }],
}

export type DueDateKey = 'dateOfNextRefill' | 'dateOfNextHPT' | 'dateOfNextService'

export interface DueEntry {
  readonly key: DueDateKey
  readonly label: string
  readonly date: CalendarDate | null
  readonly level: DueLevel
  /** Days from today until the date. Negative when overdue, null when unset. */
  readonly daysUntil: number | null
}

export interface DueState {
  /** Worst level across every clock that applies to this asset. */
  readonly worst: DueLevel
  readonly entries: readonly DueEntry[]
}

/**
 * One date's due level.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   no date, or an unparseable one   → 'unknown'  (daysUntil null)
 *   date <  today                    → 'overdue'  (daysUntil negative)
 *   date == today                     → 'due_soon' (daysUntil 0)
 *   0 < daysUntil <= DUE_SOON_DAYS    → 'due_soon'
 *   daysUntil >  DUE_SOON_DAYS        → 'ok'
 *
 * Due TODAY is `due_soon`, not `overdue`: the day something is due there is still
 * a working day in which to do it, and calling it overdue at 00:01 sends someone
 * to a contractor a day early. The day AFTER is overdue, with no gap between the
 * two — every date falls in exactly one bucket.
 *
 * Exactly DUE_SOON_DAYS away is inside the window (inclusive). The off-by-one in
 * the other direction is the dangerous one: an exclusive bound at 30 days means a
 * cylinder due in exactly a month reads as "in date", and a monthly inspection
 * round never sees it until it is overdue.
 */
export function dueLevelFor(
  date: CalendarDate | null | undefined,
  today: CalendarDate,
): { readonly level: DueLevel; readonly daysUntil: number | null } {
  // A malformed `today` is a programming error, and the wrong response to it is a
  // reassuring answer. Reporting 'ok' for an entire estate because a clock handed
  // us rubbish is the failure this module exists to prevent, so it throws.
  if (!isCalendarDateGuard(today)) {
    throw new TypeError(`dueLevelFor needs today as YYYY-MM-DD, got "${String(today)}"`)
  }
  if (date === null || date === undefined || date === '' || !isCalendarDateGuard(date)) {
    return { level: 'unknown', daysUntil: null }
  }

  const daysUntil = daysBetween(today, date)
  // Null cannot happen here — isCalendarDateGuard already rejected an unreadable
  // date — but claiming compliance on the strength of that assumption is the one
  // direction this must not fail in.
  if (daysUntil === null) return { level: 'unknown', daysUntil: null }
  if (daysUntil < 0) return { level: 'overdue', daysUntil }
  if (daysUntil <= DUE_SOON_DAYS) return { level: 'due_soon', daysUntil }
  return { level: 'ok', daysUntil }
}

/** The worst of a set of levels, or 'unknown' when there are none. */
export function worstDueLevel(levels: readonly DueLevel[]): DueLevel {
  if (levels.length === 0) return 'unknown'
  return levels.reduce((worst, level) =>
    DUE_LEVEL_RANK[level] < DUE_LEVEL_RANK[worst] ? level : worst,
  )
}

/**
 * Every service clock that applies to this asset, plus the worst of them.
 *
 * PURE: dates in, categories out. No clock, no I/O, no stored flag. `today` is
 * supplied by the caller because "today" at a national chain depends on the
 * SITE's timezone — see Site.timeZone — and a domain function has no business
 * guessing which one.
 *
 * An unrecognised kind yields no entries and an overall 'unknown' rather than
 * 'ok'. A record whose kind nothing recognises is a record whose compliance
 * cannot be established, and the honest answer to that is "unknown".
 */
export function dueState(
  asset: Pick<
    EquipmentAsset,
    'kind' | 'dateOfNextRefill' | 'dateOfNextHPT' | 'dateOfNextService'
  >,
  today: CalendarDate,
): DueState {
  const clocks = isEquipmentKind(asset.kind) ? DUE_DATE_FIELDS[asset.kind] : []

  const entries: DueEntry[] = clocks.map(({ key, label }) => {
    const date = asset[key] ?? null
    const { level, daysUntil } = dueLevelFor(date, today)
    return { key, label, date: isCalendarDateGuard(date) ? date : null, level, daysUntil }
  })

  return { worst: worstDueLevel(entries.map((e) => e.level)), entries }
}

/** How many assets sit at each level. For the list header. */
export function dueSummary<T extends Parameters<typeof dueState>[0]>(
  assets: readonly T[],
  today: CalendarDate,
): Readonly<Record<DueLevel, number>> {
  const counts: Record<DueLevel, number> = { overdue: 0, due_soon: 0, unknown: 0, ok: 0 }
  for (const asset of assets) counts[dueState(asset, today).worst] += 1
  return counts
}

/**
 * Worst first, then by serial.
 *
 * The tie-break is not cosmetic: without a total order the list reorders between
 * renders for assets at the same level, which reads as the data changing when it
 * has not.
 */
export function sortEquipmentByUrgency<T extends Parameters<typeof dueState>[0] & { serialNo: string }>(
  assets: readonly T[],
  today: CalendarDate,
): T[] {
  return [...assets].sort((a, b) => {
    const rank =
      DUE_LEVEL_RANK[dueState(a, today).worst] - DUE_LEVEL_RANK[dueState(b, today).worst]
    return rank !== 0 ? rank : a.serialNo.localeCompare(b.serialNo)
  })
}

// ── Defects ──────────────────────────────────────────────────────────────────

export interface DefectDefinition {
  readonly code: string
  readonly label: string
  /**
   * Whether reporting this fault sends the asset for a refill.
   *
   * This flag is the whole of the routing decision, held as data next to the
   * fault it belongs to. The alternative — a switch statement in whatever code
   * happens to handle the report — is how one caller learns that 'Empty' needs a
   * refill and another does not.
   */
  readonly triggersRefill: boolean
}

/** The code every kind uses for "something else", which requires a note. */
export const OTHER_DEFECT_CODE = 'other'

/**
 * Extinguisher faults, split by consequence.
 *
 * The first four are put right where the unit hangs — a missing pin or a damaged
 * hose is replaced on the spot and the extinguisher stays in service. The last
 * two mean the cylinder itself is wrong, and a cylinder that is empty or
 * over-pressurised will not work when someone needs it. Those go for refill.
 */
export const EXTINGUISHER_DEFECTS: readonly DefectDefinition[] = [
  { code: 'pin', label: 'PIN', triggersRefill: false },
  { code: 'stand', label: 'Stand', triggersRefill: false },
  { code: 'hose_pipe', label: 'Hose Pipe Damage', triggersRefill: false },
  { code: 'handle', label: 'Handle Damage', triggersRefill: false },
  { code: 'empty', label: 'Empty', triggersRefill: true },
  { code: 'over_pressurized', label: 'Over Pressurized', triggersRefill: true },
]

/**
 * AED faults.
 *
 * None trigger a refill — refilling is a cylinder operation and an AED has no
 * cylinder. A discharged battery or expired pads are repaired in place, which is
 * why the status does not move.
 */
export const AED_DEFECTS: readonly DefectDefinition[] = [
  { code: 'battery_discharged', label: 'Battery Discharged', triggersRefill: false },
  { code: 'battery_expired', label: 'Battery Expired', triggersRefill: false },
  { code: 'pads_expired', label: 'Pads Expired', triggersRefill: false },
  { code: 'pads_damaged', label: 'Pads Damaged', triggersRefill: false },
  { code: 'box_key', label: 'Key availability for AED box', triggersRefill: false },
  { code: OTHER_DEFECT_CODE, label: 'Other', triggersRefill: false },
]

/** Fire alarm system faults. */
export const FAS_DEFECTS: readonly DefectDefinition[] = [
  { code: 'battery_discharged', label: 'Battery Discharged', triggersRefill: false },
  { code: 'ups_power', label: 'UPS / Power Issue', triggersRefill: false },
  { code: 'system_unhealthy', label: 'System Unhealthy', triggersRefill: false },
  { code: 'smoke_detector', label: 'Smoke Detector Not Working', triggersRefill: false },
  { code: 'heat_detector', label: 'Heat Detector Not Working', triggersRefill: false },
  { code: 'mcp_faulty', label: 'Manual Call Point (MCP) Faulty', triggersRefill: false },
  { code: 'hooter', label: 'Hooter Not Working', triggersRefill: false },
  { code: 'isolated_zone', label: 'Isolated Zone', triggersRefill: false },
  { code: OTHER_DEFECT_CODE, label: 'Other', triggersRefill: false },
]

export const DEFECTS_BY_KIND: Readonly<Record<EquipmentKind, readonly DefectDefinition[]>> = {
  'Fire Extinguisher': EXTINGUISHER_DEFECTS,
  AED: AED_DEFECTS,
  'Fire Alarm Device': FAS_DEFECTS,
}

/** The catalogue for a kind. Empty for an unrecognised kind. */
export const defectsFor = (kind: string): readonly DefectDefinition[] =>
  isEquipmentKind(kind) ? DEFECTS_BY_KIND[kind] : []

/** One fault definition, or null when the code does not belong to this kind. */
export function defectDefinition(kind: string, code: string): DefectDefinition | null {
  return defectsFor(kind).find((d) => d.code === code) ?? null
}

/** What a reporter submits. */
export interface DefectReportInput {
  readonly code: string
  /** Free text. Required when the code is `other`; optional otherwise. */
  readonly note: string
}

/** Notes are capped so a paste of an entire email cannot bloat the document. */
export const DEFECT_NOTE_MAX = 2000

/**
 * Is this report usable?
 *
 * ── Why 'Other' must carry a note ────────────────────────────────────────────
 *
 * A bare "Other" tells the approver nothing at all. It cannot be triaged, it
 * cannot be costed, and it cannot be actioned — someone has to walk back to the
 * asset to find out what was meant, which is precisely the trip the report was
 * supposed to save. So the note is required exactly when the code carries no
 * information of its own.
 */
export function validateDefectReport(
  kind: string,
  report: Partial<DefectReportInput>,
  status: EquipmentStatus = 'active',
): FieldError[] {
  const errors: FieldError[] = []

  if (!isEquipmentKind(kind)) {
    errors.push({
      field: 'kind',
      message: `"${String(kind)}" is not a kind of emergency equipment, so it has no defect list.`,
    })
    return errors
  }

  const code = typeof report.code === 'string' ? report.code.trim() : ''
  if (code === '') {
    errors.push({ field: 'code', message: 'Choose the defect you found' })
  } else if (!defectDefinition(kind, code)) {
    errors.push({
      field: 'code',
      message:
        `"${code}" is not a defect recorded for a ${kind}. Choose one of: ` +
        `${defectsFor(kind).map((d) => d.label).join(', ')}.`,
    })
  }

  const note = typeof report.note === 'string' ? report.note.trim() : ''
  if (code === OTHER_DEFECT_CODE && note === '') {
    errors.push({
      field: 'note',
      message:
        'Describe the defect. "Other" on its own cannot be triaged or actioned — whoever ' +
        'picks this up has no way to know what you saw.',
    })
  }
  if (note.length > DEFECT_NOTE_MAX) {
    errors.push({
      field: 'note',
      message: `Keep the description to ${DEFECT_NOTE_MAX} characters or fewer`,
    })
  }

  // A defect on a retired asset is almost always a defect logged against the
  // wrong serial. Accepting it would quietly resurrect an asset that is out of
  // service, so it is refused with the reason.
  if (status === 'closed') {
    errors.push({
      field: 'status',
      message:
        'This asset is out of service, so a defect cannot be reported against it. ' +
        'Put it back in service first, or check you have the right serial number.',
    })
  }

  return errors
}

/**
 * Where a defect report leaves the asset's status.
 *
 * ── The routing rule ────────────────────────────────────────────────────────
 *
 *   refill-triggering fault (Empty, Over Pressurized) → 'to_be_refilled'
 *   physical fault (PIN, Stand, Hose Pipe, Handle)    → unchanged
 *   any AED or fire alarm fault                        → unchanged
 *
 * The one exception: an asset already at 'in_process_refilling' stays there. Its
 * cylinder is away being refilled, and pushing it back to 'to_be_refilled' would
 * put it back on the list of things to send away — a second refill order for a
 * cylinder that is already at the contractor.
 *
 * A physical fault deliberately does not change status, and that is not the same
 * as ignoring it: the defect is still appended to the log and still shows on the
 * asset. It means an extinguisher with a bent stand is still an extinguisher that
 * will discharge, and taking it out of service would leave the wall bare.
 */
export function statusAfterDefect(
  current: EquipmentStatus,
  defect: DefectDefinition,
): EquipmentStatus {
  if (!defect.triggersRefill) return current
  if (current === 'in_process_refilling') return current
  return 'to_be_refilled'
}

/**
 * Build the defect entry and the status it implies.
 *
 * Pure: the id, the timestamp and the actor are all supplied. Throws on a code
 * the kind does not have rather than defaulting it to a physical fault — a
 * silently mis-routed 'Empty' leaves a spent extinguisher hanging on the wall
 * marked as in service.
 */
export function applyDefectReport(
  asset: Pick<EquipmentAsset, 'kind' | 'status'>,
  report: DefectReportInput,
  by: string,
  now: number,
): { readonly defect: EquipmentDefect; readonly status: EquipmentStatus } {
  const definition = defectDefinition(asset.kind, report.code)
  if (!definition) {
    throw new Error(`"${report.code}" is not a defect recorded for a ${asset.kind}`)
  }

  const status = statusAfterDefect(asset.status, definition)
  return {
    status,
    defect: {
      id: newId('def', now),
      code: definition.code,
      note: report.note.trim(),
      reportedAt: new Date(now).toISOString(),
      reportedBy: by,
      triggeredRefill: definition.triggersRefill && status !== asset.status,
    },
  }
}

/** Most recently reported first. The log is append-only, so this never mutates. */
export const defectsNewestFirst = (
  asset: Pick<EquipmentAsset, 'defects'>,
): readonly EquipmentDefect[] =>
  [...asset.defects].sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))

// ── Cross-field validation ───────────────────────────────────────────────────

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/**
 * Fields that only make sense for one kind.
 *
 * The schema already HIDES each of these for the wrong kind, and
 * validateAgainstSchema drops values for hidden fields silently — correct for a
 * form where someone changed their answer. But a record assembled by an API
 * client never went through that form, and an AED stored with `capacity: "6 Kg"`
 * is a record whose kind and content disagree. Which one an export believes is
 * then a coin toss.
 */
const KIND_ONLY_FIELDS: ReadonlyArray<{
  readonly key: keyof EquipmentInput
  readonly label: string
  readonly kinds: readonly EquipmentKind[]
}> = [
  { key: 'extinguisherType', label: 'Extinguisher type', kinds: ['Fire Extinguisher'] },
  { key: 'capacity', label: 'Capacity', kinds: ['Fire Extinguisher'] },
  { key: 'dateOfNextRefill', label: 'Next refill due', kinds: ['Fire Extinguisher'] },
  { key: 'dateOfNextHPT', label: 'Next pressure test due', kinds: ['Fire Extinguisher'] },
  { key: 'fasDeviceType', label: 'Device type', kinds: ['Fire Alarm Device'] },
  { key: 'dateOfNextService', label: 'Next service due', kinds: ['AED', 'Fire Alarm Device'] },
]

const DATE_FIELDS: ReadonlyArray<{ readonly key: keyof EquipmentInput; readonly label: string }> = [
  { key: 'dateOfDeployment', label: 'Installed' },
  { key: 'dateOfNextRefill', label: 'Next refill due' },
  { key: 'dateOfNextHPT', label: 'Next pressure test due' },
  { key: 'dateOfNextService', label: 'Next service due' },
]

/**
 * A serial number becomes the document id, so it has to be a legal one.
 *
 * Firestore rejects ids containing `/`, the ids `.` and `..`, and anything of the
 * form `__name__`. Catching that here turns a cryptic write failure into a
 * message beside the field the user typed it into.
 */
export function isUsableSerialNo(serialNo: string): boolean {
  const trimmed = serialNo.trim()
  return (
    trimmed !== '' &&
    trimmed.length <= 200 &&
    !trimmed.includes('/') &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !/^__.*__$/.test(trimmed)
  )
}

/**
 * Coherence checks that sit ON TOP of validateAgainstSchema.
 *
 * This function deliberately does not repeat what the schema already states —
 * per-field requiredness, select options, lengths, types. Run both: the schema
 * validator for the fields, this for the relationships between them.
 */
export function validateEquipment(input: Partial<EquipmentInput>): FieldError[] {
  const errors: FieldError[] = []

  // ── Identity and placement ─────────────────────────────────────────────────
  if (blank(input.kind)) {
    errors.push({ field: 'kind', message: 'Asset type is required' })
  } else if (!isEquipmentKind(input.kind)) {
    errors.push({
      field: 'kind',
      message: `Asset type must be one of: ${EQUIPMENT_KINDS.join(', ')}`,
    })
  }

  if (blank(input.serialNo)) {
    errors.push({ field: 'serialNo', message: 'Serial number is required' })
  } else if (!isUsableSerialNo(input.serialNo as string)) {
    errors.push({
      field: 'serialNo',
      message:
        'The serial number identifies the asset and is used as its record id, so it cannot ' +
        'contain "/" or be longer than 200 characters.',
    })
  }

  // region and entity are copied from the site register rather than typed, so a
  // blank one means the link to the site was never made — and an asset with no
  // placement is an asset no scoped role can reach.
  for (const [field, label] of [
    ['siteId', 'Site'],
    ['region', 'Region'],
    ['entity', 'Entity'],
  ] as const) {
    if (blank(input[field])) {
      errors.push({
        field,
        message:
          `${label} is required. It is taken from the site register — an asset without it ` +
          `would be invisible to everyone scoped to that ${field === 'siteId' ? 'site' : field}.`,
      })
    }
  }

  if (input.status !== undefined && !EQUIPMENT_STATUSES.includes(input.status)) {
    errors.push({
      field: 'status',
      message: `Status must be one of: ${EQUIPMENT_STATUSES.join(', ')}`,
    })
  }

  // ── Dates are real dates ───────────────────────────────────────────────────
  for (const { key, label } of DATE_FIELDS) {
    const value = input[key]
    if (!blank(value) && !isCalendarDateGuard(value)) {
      errors.push({ field: key, message: `${label} must be a date, as YYYY-MM-DD` })
    }
  }

  if (!isEquipmentKind(input.kind)) return errors

  const kind = input.kind

  // ── Kind coherence, both directions ────────────────────────────────────────
  for (const { key, label, kinds } of KIND_ONLY_FIELDS) {
    if (kinds.includes(kind)) continue
    if (blank(input[key])) continue
    errors.push({
      field: key,
      message: `${label} does not apply to a ${kind}. It is recorded for ${kinds.join(' and ')} only.`,
    })
  }

  // ── The clock every kind must have ─────────────────────────────────────────
  //
  // An emergency asset with no next-due date has a due state of 'unknown' for
  // ever: it never appears on an overdue list, never appears on a due-soon list,
  // and so is never serviced. That is the exact failure this module exists to
  // catch, so the date is required at the point of capture rather than left to be
  // noticed later.
  if (kind === 'Fire Extinguisher' && blank(input.dateOfNextRefill)) {
    errors.push({
      field: 'dateOfNextRefill',
      message:
        'Next refill due is required for an extinguisher. Without it the unit never appears ' +
        'on a due or overdue list, so nobody is told to service it.',
    })
  }
  if ((kind === 'AED' || kind === 'Fire Alarm Device') && blank(input.dateOfNextService)) {
    errors.push({
      field: 'dateOfNextService',
      message:
        `Next service due is required for ${kind === 'AED' ? 'an AED' : 'a fire alarm device'}. ` +
        'Without it the asset never appears on a due or overdue list.',
    })
  }

  // ── A service date cannot precede the install ──────────────────────────────
  const installed = input.dateOfDeployment
  if (isCalendarDateGuard(installed)) {
    for (const { key, label } of DATE_FIELDS) {
      if (key === 'dateOfDeployment') continue
      const value = input[key]
      if (isCalendarDateGuard(value) && value < installed) {
        errors.push({
          field: key,
          message: `${label} (${value}) is before the asset was installed (${installed}).`,
        })
      }
    }
  }

  return errors
}

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads
// as intent — and so there is no temptation to reach for a role name. There is
// deliberately no hasRole() in rbac.ts, and this module adds no substitute.
//
// Worth stating for this module specifically: a Site Admin CAN create and edit
// equipment at their own site, unlike the site register and the risk register.
// Running the fire cover at a site is the job; the register that DEFINES the site
// is not. An Employee holds view:equipment and nothing else.

export const canViewEquipment = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:equipment', target)

export const canCreateEquipment = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:equipment', target)

/**
 * May this principal edit this asset, given where it stands and where it would end up?
 *
 * Both placements are required, for the same reason as canUpdateSite: checking
 * only the incoming placement would let a North Region Admin move another
 * region's asset into their own scope, and checking only the existing one would
 * let them push an asset out of anyone else's oversight. Moving an asset between
 * sites in different regions or entities therefore needs authority over both.
 */
export const canUpdateEquipment = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean =>
  can(principal, 'edit:equipment', existing) && can(principal, 'edit:equipment', incoming)

/** Reporting a defect is an edit to the asset, not a separate capability. */
export const canReportEquipmentDefect = (
  principal: Principal,
  target: RecordTarget,
): boolean => can(principal, 'edit:equipment', target)

/**
 * Retiring an asset. Soft delete only — nothing here is ever hard-deleted.
 *
 * `delete:equipment` is deliberately narrower than edit: a Site Admin holds
 * create and edit but not delete, so removing an asset from the register is a
 * decision for the wider-scoped admins.
 */
export const canDeleteEquipment = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:equipment', target)
