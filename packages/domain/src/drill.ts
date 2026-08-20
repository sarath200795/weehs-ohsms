// ─────────────────────────────────────────────────────────────────────────────
// Mock drills — planned emergency rehearsals, and the real activations that
// count as evidence in their place.
//
// ── What is NOT in this file ──────────────────────────────────────────────────
//
// The capture form. Every field, its type, its options and its conditional
// visibility live in `DRILL_SCHEMA` (./schemas/drill.ts) and are rendered by
// SchemaForm and validated by validateAgainstSchema. A second per-field validator
// here would give the platform two things that can disagree about what a valid
// drill record is.
//
// What IS here is everything a schema cannot express:
//
//   1. CADENCE. Whether a site is overdue a drill is a question about the GAP
//      between records, not about any one of them. It is computed from stored
//      dates and never stored — see the note on stored flags below.
//
//   2. OUTCOME, DERIVED. Whether the drill met its measured criteria, worked out
//      from the record rather than read off it — see the header of `drillOutcome`.
//      It sits BESIDE the authored grade the record now stores (`outcome`, the
//      reference's Pass | Pass with actions | Fail), which is a separate axis: one
//      is what the numbers say, the other is what the site filed. The note on
//      DRILL_RECORDED_OUTCOMES says why both exist and where they can disagree.
//
//   3. CROSS-FIELD COHERENCE. An evacuation time on a lockdown drill, a conducted
//      drill with no headcount, a record with neither a planned nor an actual date.
//
//   4. AUTHORITY. Thin wrappers over can(), so a caller asks "may this principal
//      do this here" and never "what role is this".
//
// ── Why nothing here is a stored flag ────────────────────────────────────────
//
// Same reasoning as equipment's dueState and risk's reviewState. A stored
// `drillOverdue` boolean needs a nightly job to stay true, and the morning that job
// fails to run every site reports as compliant. That failure is silent and it
// points the wrong way — the dashboard says the estate is fine. Comparing dates
// costs nothing and cannot go stale.
//
// ── Why `today` is always a parameter ────────────────────────────────────────
//
// "Overdue" is a comparison of two calendar dates, and which day it is depends on
// the SITE's timezone (see Site.timeZone). A UTC server disagrees with a site in
// Asia/Kolkata about the date for five and a half hours out of every twenty-four,
// which is enough to make a drill due today read as overdue since 18:30 yesterday.
// A domain function has no business guessing which zone applies, so callers source
// it from `Clock.today(site.timeZone)`. Nothing in this file reads a clock.
// ─────────────────────────────────────────────────────────────────────────────

import type { BaseDocument, CalendarDate, Instant } from './base'
import { daysBetween, daysUntil, isCalendarDate } from './base'
import { can, type Principal, type RecordTarget } from './rbac'
import { riskRef } from './risk'
import type { NumberingConfig } from './schema'
import type { FieldError } from './site'
import type { StageTransition } from './workflow'

/** Module id, so getSchema/validateAgainstSchema callers never spell it twice. */
export const DRILL_MODULE_ID = 'drills'

/**
 * Collection under `organizations/{orgId}/`.
 *
 * `mockDrills`, not `drills` — it matches MODULES['drills'].collection, which in
 * turn matches the reference's Firestore path so an existing tenant's data is
 * readable without a rename. The module KEY is `drills`; only the collection
 * carries the older name.
 */
export const DRILL_COLLECTION = 'mockDrills'

// ── Drill types ──────────────────────────────────────────────────────────────
//
// Taken verbatim from the reference's SCENARIOS list
// (src/modules/fire/lib/mockDrillTemplates.js), including the parts that look
// arbitrary and are not: `Armed Aggressor` and `Civil Threat` are separate
// scenarios because the response to them differs, and `Electrical Outage` is a
// drill because losing power in a cold store is an emergency.
//
// The strings are the stored values as well as the labels. That is deliberate: the
// reference matched scenarios by TITLE rather than by id everywhere
// (getActiveChecklist, the report's section headings, the analytics grouping), so
// introducing a separate code here would mean a migration for no benefit.

export const DRILL_TYPES = [
  'Fire Emergency',
  'Chemical Spill',
  'Electrical Outage',
  'Severe Weather',
  'Armed Aggressor',
  'Earthquake',
  'Medical Emergency',
  'Civil Threat',
  'Workplace Violence',
] as const
export type DrillType = (typeof DRILL_TYPES)[number]

export const isDrillType = (value: unknown): value is DrillType =>
  typeof value === 'string' && (DRILL_TYPES as readonly string[]).includes(value)

/**
 * Was this a rehearsal, or the real thing?
 *
 * Kept from the reference, and it earns its place: a real activation is evidence
 * the plan works under load, which a rehearsal is not. See `drillCadence` for the
 * consequence — a real emergency resets the clock.
 */
export const DRILL_EVENT_TYPES = ['Mock Drill', 'Real Emergency'] as const
export type DrillEventType = (typeof DRILL_EVENT_TYPES)[number]

/**
 * The response teams a drill can put on notice.
 *
 * The reference's EMERGENCY_TEAMS, stored as the labels themselves rather than as
 * indexes into this array. The reference keyed `teamsAlerted` by array POSITION,
 * which means inserting a team silently rewrites what every historical record says
 * was alerted — the same index-as-identity bug the header of action.ts documents.
 */
export const EMERGENCY_TEAMS = [
  'Transportation Team',
  'Spill Response Team',
  'Fire Fighting Team',
  'Evacuation Team',
  'Medical Emergency Team',
  'Security',
  'Public Relation',
] as const

/**
 * ── Which drills end with people mustered somewhere, and which must not ──────
 *
 * This is a safety judgement, not a data-modelling one, so it is stated as data
 * next to the reasoning rather than left to a condition somewhere in a form.
 *
 * A drill is on this list when the correct response ends with everyone at a
 * designated place being counted. For those, the clock from alarm to last person
 * accounted for is THE metric, and an assembly point is a thing that can be
 * verified.
 *
 * `Severe Weather` is on the list even though its response is shelter-in-place
 * rather than evacuation: people still move to a designated place and are still
 * counted there, and the time it takes is the same measurement. Calling the field
 * "evacuation time" and then excluding shelter drills would leave the one number
 * that matters uncaptured for a storm drill.
 *
 * `Armed Aggressor`, `Civil Threat` and `Workplace Violence` are deliberately NOT
 * on it. The correct response to an armed intruder is lockdown; moving people to a
 * car park is the wrong action, and a system that timed it would be rewarding the
 * wrong action and publishing a league table of it. `Medical Emergency` and
 * `Electrical Outage` are off it because neither involves moving the building —
 * for those the response time (`responseSeconds`) is the measurement.
 */
export const DRILL_TYPES_WITH_MUSTER: readonly DrillType[] = [
  'Fire Emergency',
  'Chemical Spill',
  'Severe Weather',
  'Earthquake',
]

/**
 * Does this drill type end at an assembly point?
 *
 * Takes `string`, not `DrillType`. An org admin may add options to the `drillType`
 * select (assessSchemaChange permits adding, only removal is warned about), so a
 * stored value outside DRILL_TYPES is reachable. Answering `false` for an
 * unrecognised type is the safe direction: it means the evacuation fields are
 * treated as not applicable rather than demanded and then judged.
 */
export const involvesMuster = (drillType: string): boolean =>
  isDrillType(drillType) && DRILL_TYPES_WITH_MUSTER.includes(drillType)

// ── Scenario sub-types ───────────────────────────────────────────────────────
//
// Two of the nine scenarios have a second question the reference asked before it
// would show a checklist at all: which kind of fire, and which kind of medical
// emergency. They are the ONLY two places in the whole reference module where the
// stored value differs from the displayed label (everything else — the scenarios,
// the record types, the teams, the outcome — stores its own label verbatim), so the
// ids are reproduced exactly as the reference wrote them, hyphens and all, and the
// labels are carried separately.
//
// ── Why they matter beyond being a dropdown ──────────────────────────────────
//
// In the reference these selected WHICH six-step protocol checklist the recorder
// showed, and changing one cleared every tick. That apparatus is not reproduced —
// see the note at the foot of this section — but the answer itself is worth keeping
// on its own: "a fire drill" and "a flammable-liquid fire drill" are different
// rehearsals, and an estate that has only ever drilled bin fires has not shown it
// can handle the tank farm.

export const DRILL_FIRE_SOURCES = [
  'electrical-panel',
  'flammable-liquid',
  'solid-material',
  'vehicle-equipment',
  'other',
] as const
export type DrillFireSource = (typeof DRILL_FIRE_SOURCES)[number]

export const DRILL_FIRE_SOURCE_LABELS: Readonly<Record<DrillFireSource, string>> = {
  'electrical-panel': 'Electrical Panel / Wiring',
  'flammable-liquid': 'Flammable Liquid / Fuel',
  'solid-material': 'Solid Material / Combustible Storage',
  'vehicle-equipment': 'Vehicle / Equipment Fire',
  other: 'Other / Unknown Source',
}

export const DRILL_MEDICAL_INCIDENT_TYPES = ['cardiac-arrest', 'fracture', 'heart-attack'] as const
export type DrillMedicalIncidentType = (typeof DRILL_MEDICAL_INCIDENT_TYPES)[number]

export const DRILL_MEDICAL_INCIDENT_LABELS: Readonly<
  Record<DrillMedicalIncidentType, string>
> = {
  'cardiac-arrest': 'Cardiac Arrest',
  fracture: 'Fracture / Suspected Fracture',
  'heart-attack': 'Heart Attack',
}

/** The one scenario that asks for a fire source. */
export const DRILL_TYPE_WITH_FIRE_SOURCE: DrillType = 'Fire Emergency'
/** The one scenario that asks for a medical incident type. */
export const DRILL_TYPE_WITH_MEDICAL_INCIDENT: DrillType = 'Medical Emergency'

export const isDrillFireSource = (value: unknown): value is DrillFireSource =>
  typeof value === 'string' && (DRILL_FIRE_SOURCES as readonly string[]).includes(value)

export const isDrillMedicalIncidentType = (value: unknown): value is DrillMedicalIncidentType =>
  typeof value === 'string' && (DRILL_MEDICAL_INCIDENT_TYPES as readonly string[]).includes(value)

// ── Cadence: how often each type has to happen ───────────────────────────────

/**
 * ── Why the intervals are in DAYS when every standard states them in months ──
 *
 * Because base.ts owns all calendar arithmetic in this codebase and it counts in
 * whole days. Adding an `addMonths` helper for this would either duplicate date
 * logic here — which is exactly what was consolidated out of three modules into
 * base.ts — or require changing a file this module does not own.
 *
 * The cost is precise and small: a leap day shifts an annual cadence by one day.
 * Set against a 30-day warning window and a requirement stated as "at least
 * annually", a one-day drift is immaterial. Set against duplicating calendar
 * arithmetic, it is cheap.
 */
export const DRILL_DEFAULT_INTERVAL_DAYS = 365

export const DRILL_INTERVAL_DAYS: Readonly<Record<DrillType, number>> = {
  // Twice a year. Fire is the one drill most jurisdictions name explicitly and
  // set at six months; 183 days is half of 365 (see the note above on units).
  'Fire Emergency': 183,
  'Chemical Spill': DRILL_DEFAULT_INTERVAL_DAYS,
  'Electrical Outage': DRILL_DEFAULT_INTERVAL_DAYS,
  'Severe Weather': DRILL_DEFAULT_INTERVAL_DAYS,
  'Armed Aggressor': DRILL_DEFAULT_INTERVAL_DAYS,
  Earthquake: DRILL_DEFAULT_INTERVAL_DAYS,
  'Medical Emergency': DRILL_DEFAULT_INTERVAL_DAYS,
  'Civil Threat': DRILL_DEFAULT_INTERVAL_DAYS,
  'Workplace Violence': DRILL_DEFAULT_INTERVAL_DAYS,
}

/**
 * The required gap between drills of one type, in days.
 *
 * An unrecognised type gets the 12-month default rather than "no requirement".
 * The alternative — treating an unknown type as unregulated — would mean an org
 * that adds a drill type of its own gets a type that can never be overdue, which
 * is silently the opposite of what adding it was for.
 */
export const intervalDaysFor = (drillType: string): number =>
  isDrillType(drillType) ? DRILL_INTERVAL_DAYS[drillType] : DRILL_DEFAULT_INTERVAL_DAYS

/**
 * The warning window before a cadence runs out, in days.
 *
 * 30 days is enough notice to book a drill into a shift pattern, which is what the
 * window is for. Same value and same reasoning as equipment's DUE_SOON_DAYS.
 */
export const DRILL_DUE_SOON_DAYS = 30

// ── Evacuation targets ───────────────────────────────────────────────────────

/**
 * Target time from alarm to last person accounted for, in seconds.
 *
 * Null for types that do not muster — there is nothing to time.
 *
 * Three minutes for a fire evacuation is the figure building drills are run
 * against. The spill, storm and earthquake targets are longer because the correct
 * response starts with something other than walking out: isolating a release,
 * moving to an internal refuge, or drop-cover-hold until shaking stops.
 */
export const DRILL_TARGET_SECONDS: Readonly<Record<DrillType, number | null>> = {
  'Fire Emergency': 180,
  'Chemical Spill': 300,
  'Electrical Outage': null,
  'Severe Weather': 300,
  'Armed Aggressor': null,
  Earthquake: 300,
  'Medical Emergency': null,
  'Civil Threat': null,
  'Workplace Violence': null,
}

/** The shipped target for a type, or null when the type does not muster. */
export const targetSecondsForType = (drillType: string): number | null =>
  isDrillType(drillType) ? DRILL_TARGET_SECONDS[drillType] : null

// ── The stored record ────────────────────────────────────────────────────────

/**
 * The workflow stages, in order.
 *
 * A drill IS a pipeline, unlike equipment: it is planned, it happens, it is
 * debriefed, it is closed. Nothing goes back round, so this module uses the shared
 * stage control and its one-forward-at-a-time rule — a drill cannot jump from
 * `planned` to `closed`, because "we ran a drill and debriefed it" and "we said we
 * did" are different claims.
 *
 * ── There is deliberately no `cancelled` stage ────────────────────────────────
 *
 * It is the obvious thing to want and it would break the module. A cancelled stage
 * is a button that clears a missed drill off the overdue list without the drill
 * having happened — the site's compliance improves because someone declared the
 * drill abandoned. A planned drill that did not happen therefore stays `planned`
 * and stays overdue, which is the honest answer and the one an auditor is asking
 * for. Closing a drill that never ran is possible, but it goes through the debrief
 * stage and leaves the missing conducted date visible in the record.
 */
export const DRILL_STAGES = ['planned', 'conducted', 'debriefed', 'closed'] as const
export type DrillStage = (typeof DRILL_STAGES)[number]

export const DRILL_STAGE_LABELS: Readonly<Record<DrillStage, string>> = {
  planned: 'Planned',
  conducted: 'Conducted',
  debriefed: 'Debriefed',
  closed: 'Closed',
}

export const isDrillStage = (value: unknown): value is DrillStage =>
  typeof value === 'string' && (DRILL_STAGES as readonly string[]).includes(value)

/**
 * One drill or real activation.
 *
 * `siteId`, `region` and `entity` are all carried on the record. The
 * denormalisation is not redundancy — it is what lets `can()` and the Firestore
 * rules decide authority from the document alone, with no lookup of the site
 * register on every read. See RecordTarget in rbac.ts.
 *
 * ── Every free-text field on this record is PLAIN, and that is a decision ─────
 *
 * The reference sealed `debrief`, `commander`, `commanders[]` and `loggedBy` under
 * the general key (src/shared/crypto/policy.js), on the grounds that a debrief
 * "names the incident commander, the people alerted, and what the debrief said
 * about them". That is a fair reading of the reference's OWN fields, because it
 * captured commander names as free text.
 *
 * This rebuild removes the reason instead of encrypting the symptom:
 *
 *   · `incidentCommander` is a `user`-typed schema field, so it stores a uid the
 *     platform already holds rather than a typed name. There is no free-text name
 *     field on a drill record at all.
 *   · `observations` and `lessonsLearned` are about the SYSTEM's performance —
 *     which stairwell was blocked, which alarm zone was inaudible — and their help
 *     text says so. A debrief exists to be circulated to everyone who took part; a
 *     debrief only three roles can decrypt is not a debrief.
 *
 * Everything numeric stays plain because Analytics charts it: headcounts, both
 * timings, the dates. A sealed value is opaque to the datastore, so a sealed
 * evacuation time could never appear on a trend line — which is the whole reason
 * the metric is captured.
 *
 * The trade-off is stated plainly: if an org needs a sealed debrief, marking the
 * field `encrypted:general` is not sufficient on its own. The write path would have
 * to seal client-side the way apps/web/src/components/incident-form.tsx does, and a
 * field declared encrypted whose form posts plaintext is worse than a plain field —
 * it is a promise of protection with nothing enforcing it.
 */
export interface MockDrill extends BaseDocument {
  /** Narrowed from BaseDocument: a drill always happens somewhere. */
  readonly siteId: string
  readonly region: string
  readonly entity: string

  /** Human-facing reference, and the document id. See `drillRef`. */
  readonly ref: string

  readonly drillType: string
  readonly eventType: string

  /**
   * The scenario sub-types, from DRILL_FIRE_SOURCES and
   * DRILL_MEDICAL_INCIDENT_TYPES.
   *
   * Empty string, not null, for a scenario that does not ask — matching every other
   * text field on this record, so a rule and a query never have to handle both
   * shapes of absence for one field.
   *
   * `medicalIncidentType` is PLAIN, and it is the one sensitivity call on this
   * change worth stating. On a Mock Drill it names the scenario being rehearsed and
   * is about nobody. On a Real Emergency record it names a real person's medical
   * event at a known site on a known date, which is closer to clinical data. It is
   * left readable because the reference left it readable — its crypto policy seals
   * the debrief, the commander names and the action log, and deliberately not this —
   * and because sealing it here would be a promise with nothing behind it: this
   * module's write path posts plaintext (see the note on free-text fields above), so
   * a field marked `encrypted:general` would be labelled as protected and stored in
   * the clear. If clinical sensitivity is wanted, the write path has to seal first.
   */
  readonly fireSource: string
  readonly medicalIncidentType: string

  /**
   * The grade the site filed, from DRILL_RECORDED_OUTCOMES, and the protocol score.
   *
   * Empty string / null for a drill nobody has graded yet — which is every drill in
   * the `planned` stage, a state the reference had no concept of.
   */
  readonly outcome: string
  readonly score: number | null

  /**
   * When it was scheduled for, and when it actually happened.
   *
   * Both nullable and both meaningful when absent. A record with a planned date
   * and no conducted date is a drill that has not happened yet — or, once the
   * planned date has passed, one that was missed. A record with a conducted date
   * and no planned date is a real activation nobody scheduled. A record with
   * neither is refused by validateDrill.
   */
  readonly plannedDate: CalendarDate | null
  readonly conductedDate: CalendarDate | null

  /** Member uid of whoever ran it. Not a name — see the note on the interface. */
  readonly incidentCommander: string
  readonly teamsAlerted: readonly string[]

  /**
   * Alarm to last person accounted for, in SECONDS.
   *
   * Seconds rather than the reference's whole minutes, and the resolution is the
   * point: the target people work to is three minutes, so a minute-resolution
   * field cannot tell 2m10s from 2m50s — it cannot distinguish a comfortable pass
   * from a near miss on either side of the one threshold that matters.
   *
   * Null means not measured. It is NOT zero, and the distinction is load-bearing:
   * the reference's printed report tested `evacTimeMin ?` and so rendered a genuine
   * 0 as "—" while its detail modal used `!= null` and rendered it correctly, so
   * the two views of the same record disagreed.
   */
  readonly evacuationSeconds: number | null
  /**
   * A site-specific target, overriding DRILL_TARGET_SECONDS for the type.
   *
   * Null means "use the standard target". The override exists because a
   * twenty-storey tower cannot clear in three minutes and judging it against three
   * minutes produces a permanent fail that everyone learns to ignore — which
   * destroys the value of the pass/fail signal for every site.
   */
  readonly targetEvacuationSeconds: number | null
  /** Alarm to the response team being on scene, in seconds. Applies to every type. */
  readonly responseSeconds: number | null

  /** How many people were on site, and how many were accounted for. */
  readonly headcountExpected: number | null
  readonly headcountAccounted: number | null

  readonly assemblyPoint: string
  readonly assemblyPointVerified: boolean

  readonly observations: string
  readonly lessonsLearned: string

  /** A stage from the module schema's `granularity.workflow`. */
  readonly status: string
  readonly stageEnteredAt: Instant
  readonly stageHistory: readonly StageTransition[]
}

/** Fields a caller supplies; the rest are stamped by the repository. */
export type MockDrillInput = Omit<
  MockDrill,
  'id' | 'orgId' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'deletedAt'
>

/** A drill's scope target, in the one shape every authority check takes. */
export const drillTarget = (
  drill: Pick<MockDrill, 'siteId' | 'region' | 'entity'>,
): RecordTarget => ({
  siteId: drill.siteId,
  region: drill.region,
  entity: drill.entity,
})

/**
 * A drill's human-facing reference, and its document id.
 *
 * This IS `riskRef`, aliased. That function is already generic over
 * NumberingConfig and contains nothing about hazards — the prefix, the site scope
 * and the yearly reset all come from the module schema, and the year is taken from
 * the SITE's local date so a record created at 23:30 on 31 December belongs to the
 * year the site is in.
 *
 * Writing a second time-prefixed reference generator here is the duplication this
 * rebuild exists to remove, and two generators that disagreed about the year
 * boundary would produce two numbering schemes inside one org. Aliasing is the
 * smaller wrong than copying; the right fix is to move that function into a shared
 * `numbering.ts` under a name that does not say "risk", which is a change to a file
 * this module does not own.
 *
 * Note what is NOT reproduced: the reference's original `MD-SITE-<5 random digits>`
 * scheme, which it had already abandoned for a padded sequence, and whose random
 * suffix could collide inside one site.
 */
export const drillRef: (
  numbering: NumberingConfig,
  siteId: string,
  today: CalendarDate,
  now: number,
  random?: () => number,
) => string = riskRef

// ── Was it conducted? ────────────────────────────────────────────────────────

/**
 * Has this drill actually happened?
 *
 * Read from `conductedDate`, deliberately, and not from `status`. The workflow
 * stage says where the paperwork has got to; the date says whether people walked
 * out of the building. Those come apart in practice — a record can sit at
 * `conducted` because someone advanced the stage before filling the form in — and
 * every metric in this file has to follow the measurement, not the paperwork.
 */
export const wasConducted = (
  drill: Pick<MockDrill, 'conductedDate'>,
): boolean => isCalendarDate(drill.conductedDate)

// ── Per-record schedule state ────────────────────────────────────────────────

/**
 * Where one drill record stands against its own planned date.
 *
 * Distinct from cadence (below), which is about a SITE. This is about a single
 * scheduled drill: has it happened, is it coming up, was it missed.
 */
export const DRILL_SCHEDULE_STATES = [
  'overdue',
  'due_soon',
  'scheduled',
  'unscheduled',
  'conducted',
] as const
export type DrillScheduleState = (typeof DRILL_SCHEDULE_STATES)[number]

/**
 * Worst first.
 *
 * `unscheduled` sits ABOVE `scheduled` for the same reason equipment ranks
 * `unknown` above `ok`: a drill with no date at all is not compliant — nobody has
 * committed to running it — so it must not sort below a drill with a date in the
 * future. It ranks below the two known failures because those are failures against
 * a known date, and a known failure outranks a gap in the record.
 *
 * `conducted` is last because it is the only state that is finished. A drill that
 * happened needs no chasing, whatever its outcome — the outcome sorts separately,
 * ahead of all of this, in compareDrillUrgency.
 */
export const DRILL_SCHEDULE_RANK: Readonly<Record<DrillScheduleState, number>> = {
  overdue: 0,
  due_soon: 1,
  unscheduled: 2,
  scheduled: 3,
  conducted: 4,
}

/**
 * The word beside the badge.
 *
 * Every state has one, because colour must never be the only carrier of meaning:
 * red and amber are indistinguishable to a red-green colourblind reader, and this
 * list is the one that says whether a site has rehearsed its evacuation.
 */
export const DRILL_SCHEDULE_LABELS: Readonly<Record<DrillScheduleState, string>> = {
  overdue: 'Missed',
  due_soon: 'Due soon',
  scheduled: 'Scheduled',
  unscheduled: 'No date set',
  conducted: 'Conducted',
}

export interface DrillSchedule {
  readonly state: DrillScheduleState
  /** Days from today until the planned date. Negative when past, null when unset. */
  readonly daysUntilPlanned: number | null
}

/**
 * One record's schedule state.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   has a real conducted date        → 'conducted'   (regardless of the planned date)
 *   no usable planned date           → 'unscheduled' (daysUntilPlanned null)
 *   planned <  today                 → 'overdue'
 *   planned == today                 → 'due_soon'    (daysUntilPlanned 0)
 *   0 < days <= DRILL_DUE_SOON_DAYS  → 'due_soon'
 *   days >  DRILL_DUE_SOON_DAYS      → 'scheduled'
 *
 * Planned for TODAY is `due_soon`, not `overdue` — there is still a working day in
 * which to run it, and calling it missed at 00:01 marks a site down for a drill
 * that is about to happen. The day AFTER is overdue, with no gap between the two:
 * every date falls in exactly one bucket. Same boundary and same reasoning as
 * equipment's dueLevelFor, deliberately, so the two modules cannot disagree about
 * what "due today" means.
 *
 * A conducted drill is 'conducted' even if it happened late. How late is a separate
 * question, answered by comparing the two dates; folding it in here would mean a
 * drill that was run cannot be told apart from one that was not.
 */
export function drillScheduleState(
  drill: Pick<MockDrill, 'plannedDate' | 'conductedDate'>,
  today: CalendarDate,
): DrillSchedule {
  // A malformed `today` is a programming error, and the wrong response to it is a
  // reassuring answer. Reporting every site as scheduled because a clock handed us
  // rubbish is the failure this module exists to prevent, so it throws — the same
  // decision as dueLevelFor in equipment.ts.
  if (!isCalendarDate(today)) {
    throw new TypeError(`drillScheduleState needs today as YYYY-MM-DD, got "${String(today)}"`)
  }

  if (wasConducted(drill)) {
    return { state: 'conducted', daysUntilPlanned: daysUntil(drill.plannedDate, today) }
  }

  const days = daysUntil(drill.plannedDate, today)
  if (days === null) return { state: 'unscheduled', daysUntilPlanned: null }
  if (days < 0) return { state: 'overdue', daysUntilPlanned: days }
  if (days <= DRILL_DUE_SOON_DAYS) return { state: 'due_soon', daysUntilPlanned: days }
  return { state: 'scheduled', daysUntilPlanned: days }
}

/** The worst of a set of schedule states, or 'unscheduled' when there are none. */
export function worstScheduleState(
  states: readonly DrillScheduleState[],
): DrillScheduleState {
  if (states.length === 0) return 'unscheduled'
  return states.reduce((worst, state) =>
    DRILL_SCHEDULE_RANK[state] < DRILL_SCHEDULE_RANK[worst] ? state : worst,
  )
}

// ── Cadence: the compliance finding ──────────────────────────────────────────

/**
 * Whether a site has drilled recently enough.
 *
 * `never_drilled` is FIRST, i.e. the worst state — a deliberate divergence from
 * equipment, where the no-data state (`unknown`) ranks BELOW the known failures.
 *
 * The difference is what the absence means. An extinguisher with no service date
 * is a gap in the record: the cylinder may well be fine, we just do not know. A
 * site with no drill on record is not a gap — it is a determinate fact that the
 * site has never demonstrated it can get people out, and there is no reading of
 * the data under which that is better than being three days late for the second
 * drill. So it sorts above overdue.
 */
export const DRILL_CADENCE_STATES = [
  'never_drilled',
  'overdue',
  'due_soon',
  'compliant',
] as const
export type DrillCadenceState = (typeof DRILL_CADENCE_STATES)[number]

export const DRILL_CADENCE_RANK: Readonly<Record<DrillCadenceState, number>> = {
  never_drilled: 0,
  overdue: 1,
  due_soon: 2,
  compliant: 3,
}

export const DRILL_CADENCE_LABELS: Readonly<Record<DrillCadenceState, string>> = {
  never_drilled: 'Never drilled',
  overdue: 'Overdue',
  due_soon: 'Due soon',
  compliant: 'In date',
}

export interface DrillCadence {
  readonly state: DrillCadenceState
  /** The most recent conducted date at or before `today`, or null. */
  readonly lastConductedDate: CalendarDate | null
  /** Whole days since that date. Null when there is none. */
  readonly daysSinceLast: number | null
  readonly intervalDays: number
  /**
   * Days of headroom left. Negative when overdue, null when never drilled.
   *
   * Reported as a number of days rather than as a next-due DATE on purpose.
   * Producing a date would mean adding days to a date, and base.ts — the one place
   * calendar arithmetic lives in this codebase — counts in days and does not add
   * them. Writing that helper here is the duplication that was already removed from
   * three modules. "37 days overdue" is also the more actionable phrasing: it is
   * the number that gets a drill booked, where a date in the past still has to be
   * subtracted by the reader.
   */
  readonly daysOfHeadroom: number | null
}

/**
 * How a site stands against one drill type's required cadence.
 *
 * ── The boundaries, stated exactly ───────────────────────────────────────────
 *
 *   no usable past conducted date     → 'never_drilled'
 *   headroom <  0                     → 'overdue'
 *   headroom == 0                     → 'due_soon'   (the day it runs out)
 *   0 < headroom <= DUE_SOON_DAYS     → 'due_soon'
 *   headroom >  DUE_SOON_DAYS         → 'compliant'
 *
 * where headroom = intervalDays − days since the last drill. Exactly at the
 * interval is inside the window, not outside it: an exclusive bound there means a
 * site whose year runs out today reads as in date, and the monthly review never
 * sees it until it is already a finding.
 *
 * ── Dates in the future are ignored, not used ────────────────────────────────
 *
 * A record whose conducted date is after `today` is either a typo or a drill
 * somebody pre-filled. Either way it has not happened, so it cannot demonstrate
 * anything. Counting it would let a site clear a real overdue finding by entering
 * next month's drill today, which is the one way this function could be gamed. If
 * every conducted date is in the future the answer is 'never_drilled'.
 *
 * ── Real emergencies count ───────────────────────────────────────────────────
 *
 * This function is given dates, not records, and the caller decides which records
 * to feed it. `siteDrillCadence` feeds it both drills and real activations,
 * because the requirement exists to establish that people can be got out and
 * accounted for, and a real evacuation demonstrates exactly that — more
 * convincingly than a rehearsal. Telling a site that has just evacuated for a
 * genuine fire that it still owes a drill this month is the kind of rule that
 * teaches people the system is not worth reading.
 */
export function drillCadence(
  conductedDates: readonly unknown[],
  today: CalendarDate,
  intervalDays: number,
): DrillCadence {
  if (!isCalendarDate(today)) {
    throw new TypeError(`drillCadence needs today as YYYY-MM-DD, got "${String(today)}"`)
  }
  // A non-positive or unreadable interval is a programming error — these come from
  // code constants, not from data. Substituting a plausible value would misreport
  // compliance for a whole estate with nothing to show it had happened.
  if (!Number.isFinite(intervalDays) || intervalDays <= 0) {
    throw new TypeError(`drillCadence needs a positive interval, got ${String(intervalDays)}`)
  }

  let lastConductedDate: CalendarDate | null = null
  let daysSinceLast: number | null = null

  for (const raw of conductedDates) {
    const since = daysBetween(raw, today)
    // Null: unreadable. Negative: in the future, so it has not happened. Both are
    // skipped rather than treated as a drill.
    if (since === null || since < 0) continue
    if (daysSinceLast === null || since < daysSinceLast) {
      daysSinceLast = since
      lastConductedDate = isCalendarDate(raw) ? raw : null
    }
  }

  if (daysSinceLast === null) {
    return {
      state: 'never_drilled',
      lastConductedDate: null,
      daysSinceLast: null,
      intervalDays,
      daysOfHeadroom: null,
    }
  }

  const daysOfHeadroom = intervalDays - daysSinceLast
  const state: DrillCadenceState =
    daysOfHeadroom < 0 ? 'overdue' : daysOfHeadroom <= DRILL_DUE_SOON_DAYS ? 'due_soon' : 'compliant'

  return { state, lastConductedDate, daysSinceLast, intervalDays, daysOfHeadroom }
}

/** The worst of a set of cadence states, or 'never_drilled' when there are none. */
export function worstCadenceState(
  states: readonly DrillCadenceState[],
): DrillCadenceState {
  if (states.length === 0) return 'never_drilled'
  return states.reduce((worst, state) =>
    DRILL_CADENCE_RANK[state] < DRILL_CADENCE_RANK[worst] ? state : worst,
  )
}

export interface DrillTypeCadence {
  readonly drillType: DrillType
  readonly cadence: DrillCadence
}

export interface SiteDrillCadence {
  readonly siteId: string
  readonly byType: readonly DrillTypeCadence[]
  /** Worst across every required type. This is the site's compliance headline. */
  readonly worst: DrillCadenceState
}

/**
 * A site's cadence against every required drill type.
 *
 * ── Why it reports on types the site has no records for ──────────────────────
 *
 * Because that is the finding. A site with two years of diligent fire drills and
 * no spill drill at all is not compliant, and a report built only from the records
 * that exist would show it as perfect — the missing type has nothing to render a
 * row from. So the rows come from `requiredTypes`, not from the data, and a type
 * with no records reports `never_drilled`.
 *
 * `requiredTypes` defaults to every type that ends at an assembly point. Timing a
 * lockdown drill is meaningless (see DRILL_TYPES_WITH_MUSTER), but requiring one on
 * a cadence is not — an org that wants Armed Aggressor on the programme passes it
 * in. Defaulting to all nine would put five rows on every site's report that most
 * orgs never intend to run, and a compliance report nobody can get to green is a
 * compliance report people stop opening.
 */
export function siteDrillCadence(
  siteId: string,
  drills: readonly Pick<MockDrill, 'siteId' | 'drillType' | 'conductedDate'>[],
  today: CalendarDate,
  requiredTypes: readonly DrillType[] = DRILL_TYPES_WITH_MUSTER,
): SiteDrillCadence {
  const byType = requiredTypes.map((drillType) => ({
    drillType,
    cadence: drillCadence(
      drills
        .filter((d) => d.siteId === siteId && d.drillType === drillType)
        .map((d) => d.conductedDate),
      today,
      intervalDaysFor(drillType),
    ),
  }))

  return { siteId, byType, worst: worstCadenceState(byType.map((r) => r.cadence.state)) }
}

// ── The grade the site files ─────────────────────────────────────────────────
//
// The reference's DRILL_OUTCOMES, stored verbatim — spaces, capitals and all. It is
// a required select on the recorder defaulting to 'Pass', and the stored value IS
// the label: `<option key={o}>{o}</option>`, no key/label pair anywhere.
//
// ── Why the literals are not normalised ──────────────────────────────────────
//
// 'Submitted for Verification' shapes — display text used as a stored enum — are
// fragile in exactly three places: a Firestore rule that re-spells them, a composite
// index that names the field, and a rollup keyed on the string. All three are
// reproduced here rather than worked around, because the decision to replicate the
// reference's stored vocabulary was taken deliberately and a normalised
// `pass_with_actions` on our side would mean an org's existing records read as an
// unknown grade. The cost is paid once, in rules/51-drills.rules, which re-spells
// these three strings and must be edited in the same commit as this array — a rule
// testing a value no record carries denies rather than errors, and a silent deny on
// a drill write presents as "the save button does nothing".
//
// ── Two answers to "did it pass", on purpose ─────────────────────────────────
//
// This is the authored grade. `drillOutcome` below is the DERIVED one, and they can
// disagree: the reference happily saved a 20%-scored drill filed as 'Pass', which is
// the criticism `drillOutcome` was written to answer. Both are kept, and neither is
// allowed to overwrite the other — validateDrill does NOT refuse a record whose
// filed grade contradicts its measurements.
//
// I think leaving that contradiction unchecked is a mistake, and I am replicating it
// rather than fixing it because the decision to replicate was explicit. If it is ever
// revisited, the fix is a WARNING on the form ("you have filed this as a pass and the
// measurements say otherwise"), not a refusal: the site may have a good reason, and
// a hard block would only teach people to enter a number that agrees.
export const DRILL_RECORDED_OUTCOMES = ['Pass', 'Pass with actions', 'Fail'] as const
export type DrillRecordedOutcome = (typeof DRILL_RECORDED_OUTCOMES)[number]

export const isDrillRecordedOutcome = (value: unknown): value is DrillRecordedOutcome =>
  typeof value === 'string' && (DRILL_RECORDED_OUTCOMES as readonly string[]).includes(value)

/**
 * The tally key for a record with no filed grade.
 *
 * The reference's analytics used the literal 'Unrecorded' for an empty outcome, and
 * it is reproduced because a bucket that silently vanishes is worse than one that
 * says nothing was entered: a programme where half the drills were never graded
 * should not read as a programme that was all passes.
 *
 * It cannot collide with a real value — the three are code, not configuration.
 */
export const DRILL_OUTCOME_UNRECORDED = 'Unrecorded'

// ── The protocol score ───────────────────────────────────────────────────────
//
// The reference's `score`: ticked checklist steps over total, rounded, 0–100. It is
// left unencrypted there for the same reason it is plain here — it is what the KPI
// roll-ups group by, and a sealed value is opaque to the datastore.
//
// ── It is CAPTURED here and was DERIVED there, and that is a real loss ───────
//
// The reference computed it from `checklistStatus`, a map keyed by array index into
// a `checklist` snapshot stored on the record. Neither is expressible in this
// platform's schema engine: FIELD_TYPES has no array-of-objects and no index-keyed
// map, and schema.ts is not this module's file to change. So the number is captured
// and the evidence behind it is not.
//
// That is worth naming plainly rather than burying: a typed-in score is an opinion,
// which is the exact criticism `drillOutcome` levels at the reference's typed-in
// outcome. It is here because the score is a published KPI on the reference's
// dashboards and dropping it loses a trend that cannot be re-derived from anything
// else we keep. The honest fix is a `checklist` field type in the schema engine,
// after which this becomes derived again.
export const DRILL_SCORE_MIN = 0
export const DRILL_SCORE_MAX = 100
/** The reference's badge thresholds: 100 green, 70 amber, below that red. */
export const DRILL_SCORE_GOOD = 100
export const DRILL_SCORE_FAIR = 70

// ── Outcome: did the drill pass? ─────────────────────────────────────────────

export const DRILL_OUTCOMES = ['pass', 'fail', 'not_assessed'] as const
export type DrillOutcome = (typeof DRILL_OUTCOMES)[number]

export const DRILL_OUTCOME_LABELS: Readonly<Record<DrillOutcome, string>> = {
  pass: 'Passed',
  fail: 'Failed',
  not_assessed: 'Not assessed',
}

export const DRILL_CRITERIA = [
  'evacuation_time',
  'headcount_reconciled',
  'assembly_point_verified',
] as const
export type DrillCriterion = (typeof DRILL_CRITERIA)[number]

export const DRILL_CRITERION_LABELS: Readonly<Record<DrillCriterion, string>> = {
  evacuation_time: 'Cleared within the target time',
  headcount_reconciled: 'Everyone accounted for',
  assembly_point_verified: 'Assembly point verified',
}

export interface CriterionResult {
  readonly key: DrillCriterion
  readonly label: string
  readonly outcome: DrillOutcome
  /** One line saying what the numbers were. For the badge's tooltip and the report. */
  readonly detail: string
}

export interface DrillOutcomeReport {
  readonly outcome: DrillOutcome
  readonly criteria: readonly CriterionResult[]
  readonly failed: readonly DrillCriterion[]
}

/** The target this drill is judged against: the record's override, or the type's. */
export function targetSecondsFor(
  drill: Pick<MockDrill, 'drillType' | 'targetEvacuationSeconds'>,
): number | null {
  const override = drill.targetEvacuationSeconds
  // A zero or negative override is not a stricter target, it is a value nothing
  // could ever meet — so it is treated as absent rather than as a permanent fail.
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override
  return targetSecondsForType(drill.drillType)
}

/** Accounted-for minus expected. Null when either count is missing. */
export function headcountVariance(
  drill: Pick<MockDrill, 'headcountExpected' | 'headcountAccounted'>,
): number | null {
  const expected = drill.headcountExpected
  const accounted = drill.headcountAccounted
  if (typeof expected !== 'number' || !Number.isFinite(expected)) return null
  if (typeof accounted !== 'number' || !Number.isFinite(accounted)) return null
  return accounted - expected
}

/**
 * Did this drill meet its criteria?
 *
 * ── Computed, never typed in ─────────────────────────────────────────────────
 *
 * This is the largest departure from the reference and the most important. There,
 * `outcome` was a dropdown defaulting to 'Pass' and `score` was a separate
 * checklist-completion percentage, with nothing connecting them: a drill scored 20%
 * and filed as Pass saved silently, and so did a 100% drill filed as Fail. The
 * grade was an opinion typed next to the evidence rather than a reading of it.
 *
 * So there is no stored outcome field. The outcome is derived from the three things
 * a drill actually measures, and it cannot be nicer than the measurements.
 *
 * ── Why any failure fails the whole drill ────────────────────────────────────
 *
 * Not two out of three, not a weighted score. A drill where the building emptied in
 * ninety seconds but four people were never accounted for is a failed drill — the
 * fast time makes it worse, not better, because it means the sweep did not happen.
 * Averaging the criteria would let the one that matters most be outvoted.
 *
 * ── Why 'Pass with actions' was dropped ──────────────────────────────────────
 *
 * The reference offered it as a third grade. It is a statement about FOLLOW-UP, not
 * about the drill's result, and having it as a grade is part of how a poor drill got
 * filed as a pass. Follow-up belongs in the Action Tracker, which the module
 * registry already points drills at (`actionSource: 'drill'`).
 *
 * A drill that has not been conducted is 'not_assessed' throughout. Reporting a
 * pass for a drill that has not happened is the one direction this must not fail in.
 */
export function drillOutcome(
  drill: Pick<
    MockDrill,
    | 'drillType'
    | 'conductedDate'
    | 'evacuationSeconds'
    | 'targetEvacuationSeconds'
    | 'headcountExpected'
    | 'headcountAccounted'
    | 'assemblyPointVerified'
  >,
): DrillOutcomeReport {
  const musters = involvesMuster(drill.drillType)
  const conducted = wasConducted(drill)

  const criteria: CriterionResult[] = [
    evacuationCriterion(drill, conducted, musters),
    headcountCriterion(drill, conducted),
    assemblyPointCriterion(drill, conducted, musters),
  ]

  const failed = criteria.filter((c) => c.outcome === 'fail').map((c) => c.key)
  const assessed = criteria.filter((c) => c.outcome !== 'not_assessed')

  const outcome: DrillOutcome =
    failed.length > 0 ? 'fail' : assessed.length > 0 ? 'pass' : 'not_assessed'

  return { outcome, criteria, failed }
}

function evacuationCriterion(
  drill: Pick<MockDrill, 'drillType' | 'evacuationSeconds' | 'targetEvacuationSeconds'>,
  conducted: boolean,
  musters: boolean,
): CriterionResult {
  const key = 'evacuation_time' as const
  const label = DRILL_CRITERION_LABELS[key]
  const na = (detail: string): CriterionResult => ({ key, label, outcome: 'not_assessed', detail })

  if (!musters) {
    return na(`A ${drill.drillType} drill does not end at an assembly point, so nothing is timed.`)
  }
  if (!conducted) return na('Not conducted yet.')

  const target = targetSecondsFor(drill)
  if (target === null) return na('No target time is set for this drill type.')

  const actual = drill.evacuationSeconds
  if (typeof actual !== 'number' || !Number.isFinite(actual)) {
    // Not a fail. An unmeasured drill has not been shown to be slow, and marking it
    // failed would make "we forgot the stopwatch" indistinguishable from "we could
    // not get people out" — which are different problems with different fixes.
    return na('No evacuation time was recorded, so it cannot be judged.')
  }

  const within = actual <= target
  return {
    key,
    label,
    outcome: within ? 'pass' : 'fail',
    detail: `${formatDuration(actual)} against a target of ${formatDuration(target)}${
      within ? '' : ` — ${formatDuration(actual - target)} over`
    }.`,
  }
}

function headcountCriterion(
  drill: Pick<MockDrill, 'headcountExpected' | 'headcountAccounted' | 'drillType'>,
  conducted: boolean,
): CriterionResult {
  const key = 'headcount_reconciled' as const
  const label = DRILL_CRITERION_LABELS[key]
  const na = (detail: string): CriterionResult => ({ key, label, outcome: 'not_assessed', detail })

  if (!conducted) return na('Not conducted yet.')

  const variance = headcountVariance(drill)
  if (variance === null) return na('Expected and accounted-for counts are not both recorded.')

  const expected = drill.headcountExpected ?? 0
  const accounted = drill.headcountAccounted ?? 0

  if (variance === 0) {
    return { key, label, outcome: 'pass', detail: `All ${expected} accounted for.` }
  }
  if (variance < 0) {
    return {
      key,
      label,
      outcome: 'fail',
      detail: `${Math.abs(variance)} of ${expected} not accounted for.`,
    }
  }
  // MORE people than expected is a fail too, and this is the case people argue
  // about. It means the register the sweep was checked against was wrong —
  // contractors or visitors who were on site and not on it. "Everyone is
  // accounted for" cannot be true when the count of who should be there was
  // wrong, and the finding is about the register, so the message says so.
  return {
    key,
    label,
    outcome: 'fail',
    detail:
      `${accounted} accounted for against ${expected} expected. ${variance} more people were at ` +
      `the assembly point than the register knew about, so the register the sweep was checked ` +
      `against was wrong.`,
  }
}

function assemblyPointCriterion(
  drill: Pick<MockDrill, 'assemblyPointVerified' | 'drillType'>,
  conducted: boolean,
  musters: boolean,
): CriterionResult {
  const key = 'assembly_point_verified' as const
  const label = DRILL_CRITERION_LABELS[key]

  if (!musters) {
    return {
      key,
      label,
      outcome: 'not_assessed',
      detail: `A ${drill.drillType} drill does not use an assembly point.`,
    }
  }
  if (!conducted) {
    return { key, label, outcome: 'not_assessed', detail: 'Not conducted yet.' }
  }

  return drill.assemblyPointVerified
    ? { key, label, outcome: 'pass', detail: 'Reached, safe and usable.' }
    : {
        key,
        label,
        outcome: 'fail',
        detail:
          'The assembly point was not confirmed as reached, safe and usable — so where people ' +
          'ended up is not established.',
      }
}

/**
 * Seconds as `m:ss`, or `Xs` under a minute.
 *
 * Returns '—' for anything unusable, INCLUDING null — but not for 0, which is a
 * real if implausible measurement. The reference's report used a truthiness test
 * here and so printed a genuine zero as an em dash while its own detail modal
 * printed it correctly; the two views of one record disagreed.
 */
export function formatDuration(seconds: unknown): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—'
  const whole = Math.round(seconds)
  const sign = whole < 0 ? '-' : ''
  const abs = Math.abs(whole)
  if (abs < 60) return `${sign}${abs}s`
  const minutes = Math.floor(abs / 60)
  const rest = abs % 60
  return `${sign}${minutes}m ${String(rest).padStart(2, '0')}s`
}

// ── The list view model ──────────────────────────────────────────────────────

/**
 * What a programme row needs, derived once.
 *
 * Built in the domain rather than in the page so the derivation is unit-tested
 * without a renderer, and so a second surface — an export, an API response — cannot
 * compute it differently.
 */
export interface DrillSummary {
  readonly id: string
  readonly ref: string
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly drillType: string
  readonly eventType: string
  readonly status: string
  readonly plannedDate: CalendarDate | null
  readonly conductedDate: CalendarDate | null
  readonly schedule: DrillSchedule
  readonly outcome: DrillOutcomeReport
  /**
   * The two the site authored, carried alongside the derived report.
   *
   * `recordedOutcome` rather than `outcome` because `outcome` on this shape is
   * already the derived report, and a summary with two fields called outcome — one a
   * string and one an object — is a call site waiting to read the wrong one.
   */
  readonly recordedOutcome: string
  readonly score: number | null
  readonly evacuationSeconds: number | null
  readonly targetSeconds: number | null
  readonly headcountVariance: number | null
  /**
   * Days between the planned date and the day it happened. Null unless both are
   * known. Positive means it slipped.
   */
  readonly slippedDays: number | null
}

export function summariseDrill(drill: MockDrill, today: CalendarDate): DrillSummary {
  return {
    id: drill.id,
    ref: drill.ref,
    siteId: drill.siteId,
    region: drill.region,
    entity: drill.entity,
    drillType: drill.drillType,
    eventType: drill.eventType,
    status: drill.status,
    plannedDate: drill.plannedDate,
    conductedDate: drill.conductedDate,
    schedule: drillScheduleState(drill, today),
    outcome: drillOutcome(drill),
    // ── Narrowed rather than trusted, and only these two ────────────────────
    //
    // Every other field on this shape has existed since the module shipped, so a
    // stored record is guaranteed to carry it. These two were added afterwards, and
    // the analytics path reaches this function through a cast (`as unknown as
    // MockDrill`) over rows read straight out of the datastore. A drill written
    // before the field existed therefore arrives with `outcome` undefined, and the
    // programme rollup would call `.trim()` on it and take the whole dashboard down.
    // Reading them as "not filed" is both true and survivable.
    recordedOutcome: typeof drill.outcome === 'string' ? drill.outcome : '',
    score: typeof drill.score === 'number' && Number.isFinite(drill.score) ? drill.score : null,
    evacuationSeconds: drill.evacuationSeconds,
    targetSeconds: targetSecondsFor(drill),
    headcountVariance: headcountVariance(drill),
    slippedDays: daysBetween(drill.plannedDate, drill.conductedDate),
  }
}

/**
 * Worst first: failures, then missed drills, then everything else.
 *
 * A failed drill outranks a missed one deliberately. A missed drill is work not
 * done; a failed drill is work done that revealed the plan does not work, and that
 * is the row somebody has to read today.
 *
 * `ref` breaks the remaining ties so the order is total. Without it the list
 * reorders between renders for rows at the same level, which reads as the data
 * changing when it has not.
 */
export function compareDrillUrgency(a: DrillSummary, b: DrillSummary): number {
  const failed = (s: DrillSummary) => (s.outcome.outcome === 'fail' ? 0 : 1)
  return (
    failed(a) - failed(b) ||
    DRILL_SCHEDULE_RANK[a.schedule.state] - DRILL_SCHEDULE_RANK[b.schedule.state] ||
    a.ref.localeCompare(b.ref)
  )
}

export function sortDrillsByUrgency(rows: readonly DrillSummary[]): DrillSummary[] {
  return [...rows].sort(compareDrillUrgency)
}

export interface DrillProgrammeStats {
  readonly total: number
  readonly conducted: number
  readonly realEmergencies: number
  readonly bySchedule: Readonly<Record<DrillScheduleState, number>>
  readonly byOutcome: Readonly<Record<DrillOutcome, number>>
  /**
   * The grades the sites FILED, tallied on the literal stored strings.
   *
   * Deliberately a `Record<string, number>` rather than a Record keyed by
   * DrillRecordedOutcome: an org may widen the `outcome` select in Organization
   * Settings, and a rollup that dropped a value it did not recognise would silently
   * under-count the programme. Records with no grade land under
   * DRILL_OUTCOME_UNRECORDED, which is what the reference did.
   *
   * Separate from `byOutcome` above, which tallies the DERIVED result. A programme
   * where these two disagree is telling you something, which is why both are here.
   */
  readonly byRecordedOutcome: Readonly<Record<string, number>>
  /**
   * Mean protocol score across CONDUCTED drills that recorded one, 0–100.
   *
   * Null when none did, and gated on the drill having happened for the same reason
   * as the evacuation mean below: a score typed against a drill nobody ran is not a
   * measurement of anything.
   */
  readonly meanScore: number | null
  /**
   * Mean evacuation time across CONDUCTED drills that recorded one, in seconds.
   *
   * Null when none did — a mean of no measurements is not zero, and reporting "0s"
   * for a programme nobody has timed would read as instant evacuation.
   *
   * Gated on the drill actually having happened, not merely on the field being
   * filled in. A time entered against a drill that was never conducted is not a
   * measurement of anything, and letting it into the mean would let a site improve
   * its published average by pre-filling optimistic numbers.
   */
  readonly meanEvacuationSeconds: number | null
}

export function summariseDrillProgramme(
  rows: readonly DrillSummary[],
): DrillProgrammeStats {
  const bySchedule: Record<DrillScheduleState, number> = {
    overdue: 0,
    due_soon: 0,
    scheduled: 0,
    unscheduled: 0,
    conducted: 0,
  }
  const byOutcome: Record<DrillOutcome, number> = { pass: 0, fail: 0, not_assessed: 0 }
  // Seeded with the three shipped grades so a programme that has never filed a
  // 'Fail' reports zero rather than omitting the key — a missing bucket reads as
  // "not measured" on a chart, which is the opposite of what it means here.
  const byRecordedOutcome: Record<string, number> = {}
  for (const grade of DRILL_RECORDED_OUTCOMES) byRecordedOutcome[grade] = 0

  let timed = 0
  let totalSeconds = 0
  let scored = 0
  let totalScore = 0

  for (const row of rows) {
    bySchedule[row.schedule.state] += 1
    byOutcome[row.outcome.outcome] += 1

    const grade = row.recordedOutcome.trim() === '' ? DRILL_OUTCOME_UNRECORDED : row.recordedOutcome
    byRecordedOutcome[grade] = (byRecordedOutcome[grade] ?? 0) + 1

    if (
      row.schedule.state === 'conducted' &&
      typeof row.evacuationSeconds === 'number' &&
      Number.isFinite(row.evacuationSeconds)
    ) {
      timed += 1
      totalSeconds += row.evacuationSeconds
    }
    if (
      row.schedule.state === 'conducted' &&
      typeof row.score === 'number' &&
      Number.isFinite(row.score)
    ) {
      scored += 1
      totalScore += row.score
    }
  }

  return {
    total: rows.length,
    conducted: bySchedule.conducted,
    realEmergencies: rows.filter((r) => r.eventType === 'Real Emergency').length,
    bySchedule,
    byOutcome,
    byRecordedOutcome,
    meanScore: scored === 0 ? null : Math.round(totalScore / scored),
    meanEvacuationSeconds: timed === 0 ? null : Math.round(totalSeconds / timed),
  }
}

// ── Cross-field validation ───────────────────────────────────────────────────

const blank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

const isWholeCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

/**
 * Fields that only make sense for a drill that ends at an assembly point.
 *
 * The schema already HIDES each of these for a lockdown or medical drill, and
 * validateAgainstSchema drops values for hidden fields silently — correct for a
 * form where somebody changed their answer. But a record assembled by an API
 * client or a CSV import never went through that form, and an Armed Aggressor drill
 * stored with an evacuation time is a record whose type and content disagree. Which
 * one an export believes is then a coin toss. Same reasoning and same shape as
 * equipment's KIND_ONLY_FIELDS.
 */
const MUSTER_ONLY_FIELDS: ReadonlyArray<{
  readonly key: keyof MockDrillInput
  readonly label: string
}> = [
  { key: 'evacuationSeconds', label: 'Evacuation time' },
  { key: 'targetEvacuationSeconds', label: 'Target evacuation time' },
  { key: 'assemblyPoint', label: 'Assembly point' },
]

const DATE_FIELDS: ReadonlyArray<{ readonly key: keyof MockDrillInput; readonly label: string }> = [
  { key: 'plannedDate', label: 'Planned date' },
  { key: 'conductedDate', label: 'Date conducted' },
]

const COUNT_FIELDS: ReadonlyArray<{ readonly key: keyof MockDrillInput; readonly label: string }> = [
  { key: 'headcountExpected', label: 'People expected on site' },
  { key: 'headcountAccounted', label: 'People accounted for' },
  { key: 'evacuationSeconds', label: 'Evacuation time' },
  { key: 'targetEvacuationSeconds', label: 'Target evacuation time' },
  { key: 'responseSeconds', label: 'Response team on scene' },
  // The schema pins the 0–100 range; this is here for the same reason as the
  // headcounts — a number input produces 87.5 happily, and a fractional percentage
  // of a six-step checklist is a typo, not a measurement.
  { key: 'score', label: 'Protocol score' },
]

/**
 * Scenario sub-types, and the one scenario each belongs to.
 *
 * Same shape and same reasoning as MUSTER_ONLY_FIELDS: the schema HIDES each of
 * these for the other eight scenarios, so a form can never produce one — but an API
 * client or an import can, and a Chemical Spill drill carrying a fire source is a
 * record whose scenario and content disagree.
 */
const SUBTYPE_FIELDS: ReadonlyArray<{
  readonly key: 'fireSource' | 'medicalIncidentType'
  readonly label: string
  readonly scenario: DrillType
  readonly options: readonly string[]
}> = [
  {
    key: 'fireSource',
    label: 'Source of fire',
    scenario: DRILL_TYPE_WITH_FIRE_SOURCE,
    options: DRILL_FIRE_SOURCES,
  },
  {
    key: 'medicalIncidentType',
    label: 'Medical incident type',
    scenario: DRILL_TYPE_WITH_MEDICAL_INCIDENT,
    options: DRILL_MEDICAL_INCIDENT_TYPES,
  },
]

/**
 * Coherence checks that sit ON TOP of validateAgainstSchema.
 *
 * This deliberately does not repeat what the schema already states — per-field
 * requiredness, select options, numeric ranges, lengths. Run both: the schema
 * validator for the fields, this for the relationships between them.
 *
 * `today` is optional because two of these checks need it and the rest do not. When
 * it is supplied a conducted date in the future is refused; when it is not, that
 * one check is skipped rather than guessed at. Passing it is strongly preferred —
 * see the note on the future-date case in `drillCadence` for what a future
 * conducted date does to a compliance report.
 */
export function validateDrill(
  input: Partial<MockDrillInput>,
  today?: CalendarDate | undefined,
): FieldError[] {
  const errors: FieldError[] = []

  // ── Identity and placement ─────────────────────────────────────────────────
  if (blank(input.drillType)) {
    errors.push({ field: 'drillType', message: 'Drill type is required' })
  } else if (!isDrillType(input.drillType)) {
    // A warning rather than a refusal would be wrong: intervalDaysFor and
    // involvesMuster both fall back for an unknown type, so an unrecognised value
    // yields a record that is never overdue and never judged.
    errors.push({
      field: 'drillType',
      message: `Drill type must be one of: ${DRILL_TYPES.join(', ')}`,
    })
  }

  if (!blank(input.eventType) && !(DRILL_EVENT_TYPES as readonly string[]).includes(
    String(input.eventType),
  )) {
    errors.push({
      field: 'eventType',
      message: `Record type must be one of: ${DRILL_EVENT_TYPES.join(', ')}`,
    })
  }

  // region and entity are copied from the site register rather than typed, so a
  // blank one means the link to the site was never made — and a drill with no
  // placement is a drill no scoped role can reach, which presents as the programme
  // being empty.
  for (const [field, label] of [
    ['siteId', 'Site'],
    ['region', 'Region'],
    ['entity', 'Entity'],
  ] as const) {
    if (blank(input[field])) {
      errors.push({
        field,
        message:
          `${label} is required. It is taken from the site register — a drill without it would ` +
          `be invisible to everyone scoped to that ${field === 'siteId' ? 'site' : field}.`,
      })
    }
  }

  if (input.status !== undefined && !isDrillStage(input.status)) {
    errors.push({
      field: 'status',
      message: `Stage must be one of: ${DRILL_STAGES.join(', ')}`,
    })
  }

  // ── The filed grade ────────────────────────────────────────────────────────
  //
  // The three literals, checked case-sensitively. 'pass' is not 'Pass' here and
  // must not be quietly accepted: rules/51-drills.rules re-spells these strings and
  // would refuse the write afterwards, so accepting a near-miss at this layer would
  // turn a clear message into an unexplained failure one layer down.
  if (!blank(input.outcome) && !isDrillRecordedOutcome(input.outcome)) {
    errors.push({
      field: 'outcome',
      message: `Outcome must be one of: ${DRILL_RECORDED_OUTCOMES.join(', ')}`,
    })
  }

  // ── Dates are real dates ───────────────────────────────────────────────────
  for (const { key, label } of DATE_FIELDS) {
    const value = input[key]
    if (!blank(value) && !isCalendarDate(value)) {
      errors.push({ field: key, message: `${label} must be a date, as YYYY-MM-DD` })
    }
  }

  // ── Every drill needs at least one date ────────────────────────────────────
  //
  // Without one it has no schedule state but 'unscheduled' for ever: it never
  // appears on an overdue list and it never satisfies a cadence, so it is a record
  // that costs storage and answers nothing. Same reasoning as equipment refusing an
  // asset with no next-due date.
  if (blank(input.plannedDate) && blank(input.conductedDate)) {
    errors.push({
      field: 'plannedDate',
      message:
        'Give the date this drill is planned for, or the date it happened. With neither, the ' +
        'record never appears on a due list and never counts towards the site’s drill cadence.',
    })
  }

  // ── Counts are whole and not negative ──────────────────────────────────────
  //
  // The schema's min/max covers the range. Integrality is what it cannot say, and
  // it matters: 12.5 people is a typo, and a numeric form input produces it
  // happily. Same split as risk's isMatrixRating.
  for (const { key, label } of COUNT_FIELDS) {
    const value = input[key]
    if (blank(value)) continue
    if (!isWholeCount(value)) {
      errors.push({ field: key, message: `${label} must be a whole number, zero or more` })
    }
  }

  const conducted = isCalendarDate(input.conductedDate)

  // ── A conducted date cannot be in the future ───────────────────────────────
  if (conducted && today !== undefined && isCalendarDate(today)) {
    const since = daysBetween(input.conductedDate, today)
    if (since !== null && since < 0) {
      errors.push({
        field: 'conductedDate',
        message:
          `A drill cannot have been conducted on ${String(input.conductedDate)}, which is after ` +
          `${today}. Use the planned date for a drill that has not happened yet — a future ` +
          `conducted date would make the site read as compliant for a drill nobody has run.`,
      })
    }
  }

  if (!isDrillType(input.drillType)) return errors
  const musters = involvesMuster(input.drillType)

  // ── Type coherence, both directions ────────────────────────────────────────
  if (!musters) {
    for (const { key, label } of MUSTER_ONLY_FIELDS) {
      if (blank(input[key])) continue
      errors.push({
        field: key,
        message:
          `${label} does not apply to a ${input.drillType} drill. The correct response does not ` +
          `end with people gathered at an assembly point, so there is nothing to time or verify.`,
      })
    }
    if (input.assemblyPointVerified === true) {
      errors.push({
        field: 'assemblyPointVerified',
        message: `A ${input.drillType} drill does not use an assembly point, so none can be verified.`,
      })
    }
  }

  // ── Sub-types belong to exactly one scenario each ──────────────────────────
  for (const { key, label, scenario, options } of SUBTYPE_FIELDS) {
    const value = input[key]
    if (blank(value)) continue
    if (input.drillType !== scenario) {
      errors.push({
        field: key,
        message: `${label} applies to a ${scenario} drill only, not to a ${input.drillType} one.`,
      })
      continue
    }
    if (!options.includes(String(value))) {
      errors.push({ field: key, message: `${label} must be one of: ${options.join(', ')}` })
    }
  }

  // ── What a CONDUCTED drill must carry ──────────────────────────────────────
  //
  // These are required by the lifecycle rather than by the field, which is why they
  // are here and not `required: true` in the schema: a planned drill legitimately
  // has none of them, and a schema cannot express "required once this date is set".
  if (conducted) {
    for (const { key, label } of [
      { key: 'headcountExpected' as const, label: 'People expected on site' },
      { key: 'headcountAccounted' as const, label: 'People accounted for' },
    ]) {
      if (blank(input[key])) {
        errors.push({
          field: key,
          message:
            `${label} is required once a drill has been conducted. Without both counts nothing ` +
            `can be reconciled, so the drill cannot show that anyone was accounted for.`,
        })
      }
    }

    if (musters && blank(input.evacuationSeconds)) {
      errors.push({
        field: 'evacuationSeconds',
        message:
          'Record how long it took, in seconds, from the alarm to the last person being ' +
          'accounted for. It is the measurement the drill exists to produce.',
      })
    }

    // ── The one place the reference's requiredness could not be copied ───────
    //
    // The reference's `outcome` select is required outright, because its recorder
    // is opened AFTER the drill has been run and every record is created complete
    // in one submission. It has no planned stage at all.
    //
    // We do have one, and a grade required at plan time would be a drill graded
    // before it happened — with 'Pass' the pre-filled default, which is the failure
    // direction that matters. So requiredness moves from the field to the
    // lifecycle, the same move the headcounts above already make, and it bites at
    // exactly the moment the reference's own form would first have been shown.
    if (blank(input.outcome)) {
      errors.push({
        field: 'outcome',
        message:
          'File the outcome once the drill has been conducted: ' +
          `${DRILL_RECORDED_OUTCOMES.join(', ')}. It is the grade the site stands behind, and it ` +
          'is recorded beside the pass or fail worked out from the measurements rather than ' +
          'instead of it.',
      })
    }
  } else {
    // ── And refused before then, in both fields ─────────────────────────────
    //
    // The mirror of the rule above, and the half that actually protects something.
    // The reference could not produce this record — it had no planned stage — so
    // there is no behaviour here to replicate and the module's own rule applies:
    // reporting a result for a drill nobody has run is the one direction this must
    // not fail in. A record sitting at `planned` carrying 'Pass' and 100% is exactly
    // that, and it would count towards the filed-grade rollup and the mean score.
    for (const { key, label } of [
      { key: 'outcome' as const, label: 'An outcome' },
      { key: 'score' as const, label: 'A protocol score' },
    ]) {
      if (blank(input[key])) continue
      errors.push({
        field: key,
        message:
          `${label} cannot be recorded before the drill has happened. Add the date it was ` +
          `conducted first — a grade against a drill nobody has run counts towards the site’s ` +
          `record while proving nothing.`,
      })
    }
  }

  return errors
}

// ── Authority ────────────────────────────────────────────────────────────────
//
// Every one of these is a thin wrapper over can(). They exist so a caller reads as
// intent, and so there is no temptation to reach for a role name. There is
// deliberately no hasRole() in rbac.ts and this module adds no substitute.
//
// Worth stating for this module specifically: a Site Admin CAN plan and record
// drills at their own site, unlike the risk register. Running the drill programme
// at a site is the job — they schedule it, they hold the stopwatch, they write the
// debrief. What they may not do is take a drill record off the register: `delete`
// is absent from SITE_ADMIN_WRITABLE's reach in ROLE_PERMISSIONS, so removing the
// evidence of a failed drill is a decision for the wider-scoped admins. An Employee
// holds view:drill and nothing else, which is right — they take part in the drill
// and are entitled to read what it found.

export const canViewDrill = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'view:drill', target)

export const canExportDrill = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'export:drill', target)

export const canCreateDrill = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'create:drill', target)

/**
 * May this principal edit this drill, given where it sits and where it would end up?
 *
 * Both placements are required, for the same reason as canUpdateSite and
 * canUpdateEquipment: checking only the incoming placement would let a North Region
 * Admin move another region's drill into their own scope, and checking only the
 * existing one would let them push a failed drill out of anyone else's oversight.
 *
 * In practice the security rules also freeze `siteId` on a drill — a drill happened
 * where it happened, so unlike an extinguisher it does not get carried to another
 * building — which makes a move impossible rather than merely refused. This is the
 * gate; that is the defence in depth.
 */
export const canUpdateDrill = (
  principal: Principal,
  existing: RecordTarget,
  incoming: RecordTarget,
): boolean => can(principal, 'edit:drill', existing) && can(principal, 'edit:drill', incoming)

/**
 * Withdrawing a drill record. Soft delete only — nothing here is ever hard-deleted.
 *
 * `delete:drill` is deliberately narrower than edit. A drill that failed and was
 * then destroyed leaves a hole in the audit trail exactly where an investigator
 * would look, and the person under most pressure to make a failed drill disappear
 * is the person whose site failed it.
 */
export const canDeleteDrill = (principal: Principal, target: RecordTarget): boolean =>
  can(principal, 'delete:drill', target)
