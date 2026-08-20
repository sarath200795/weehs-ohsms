import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  DRILL_COLLECTION,
  DRILL_MODULE_ID,
  DRILL_TYPES_WITH_MUSTER,
  MODULE_BY_KEY,
  allowedTransitions,
  can,
  canCreateDrill,
  canDeleteDrill,
  canUpdateDrill,
  canViewDrill,
  compareDrillUrgency,
  drillRef,
  drillTarget,
  involvesMuster,
  permissionsFor,
  siteDrillCadence,
  summariseDrill,
  summariseDrillProgramme,
  validateAgainstSchema,
  validateDrill,
  visibleFields,
  type CalendarDate,
  type DrillProgrammeStats,
  type DrillSummary,
  type DrillType,
  type FieldError,
  type MockDrill,
  type MockDrillInput,
  type ModuleSchema,
  type Principal,
  type RecordTarget,
  type Site,
  type SiteDrillCadence,
  type StageSla,
  type StageTransition,
} from '@weehs/domain'
import { asc, isIn, type Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { listMembers } from './members'
import { getSchema } from './schemas'
import { ForbiddenError } from './session'
import { listAccessibleSites } from './sites'
import { slaFor } from './workflow'

// ─────────────────────────────────────────────────────────────────────────────
// Server-side reads and writes for the mock drill programme.
//
// ── This file is the gate; the rules are defence in depth ────────────────────
//
// Every authority decision is made here, with can() and the domain's authority
// helpers. rules/51-drills.rules repeats the coarse version of the same decisions
// so a direct client write cannot bypass this layer — but a rule cannot express
// "validate the merged record" or "resolve region from the site register", so the
// rules are deliberately not the whole policy.
//
// ── Two validators, no duplication ───────────────────────────────────────────
//
// validateAgainstSchema checks each field against the org's `drills` schema —
// requiredness, options, numeric ranges, conditional visibility. validateDrill
// checks the relationships BETWEEN fields: an evacuation time on a lockdown drill, a
// conducted drill with no headcounts, a conducted date in the future. Both are the
// same functions the form and the domain tests use. Nothing here reimplements either.
//
// ── The lifecycle is NOT implemented here ────────────────────────────────────
//
// Stage changes go through the shared machinery in ./workflow.ts, driven by the
// module registry and the schema's own `granularity.workflow`. This module adds no
// transition code of its own — `drillStageContext` below only assembles what the
// shared StageControl needs to render. Nine per-module copies of "may this move
// happen" is nine chances for one of them to permit closing a drill nobody ran.
//
// `import 'server-only'` makes an accidental client import a build error rather than
// a runtime one: without it, importing this from a component that later gains
// 'use client' would pull the Admin SDK and its credentials path into the browser
// bundle.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One page of drill records.
 *
 * Bounded, like every query in this system. A drill programme is a handful of
 * records per site per year, so this covers years of history for a large estate —
 * but an unbounded read against a multi-tenant collection is a cost incident
 * waiting for the first large customer.
 */
const PAGE_LIMIT = 1000

/** The collection name comes from the module registry so it is declared once. */
const COLLECTION = MODULE_BY_KEY['drills']?.collection ?? DRILL_COLLECTION

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

// ── Failures the caller is expected to handle ────────────────────────────────

export class DrillInvalid extends Error {
  readonly status = 422
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super(`Invalid drill record: ${fieldErrors.map((e) => e.field).join(', ')}`)
    this.name = 'DrillInvalid'
  }
}

export class DrillNotFound extends Error {
  readonly status = 404
  constructor(id: string) {
    super(`No drill record ${id}`)
    this.name = 'DrillNotFound'
  }
}

export class DuplicateDrillRef extends Error {
  readonly status = 409
  constructor(ref: string) {
    super(`A drill record with reference "${ref}" already exists`)
    this.name = 'DuplicateDrillRef'
  }
}

export class DrillSchemaMissing extends Error {
  readonly status = 500
  constructor() {
    super(
      'The drills module has no schema, so no form can be rendered or validated. The `drills` ' +
        'entry needs registering in DEFAULT_SCHEMAS (packages/domain/src/schema-defaults.ts).',
    )
    this.name = 'DrillSchemaMissing'
  }
}

const asTarget = (site: Pick<Site, 'siteId' | 'region' | 'entity'>): RecordTarget => ({
  siteId: site.siteId,
  region: site.region,
  entity: site.entity,
})

// ── Schema ───────────────────────────────────────────────────────────────────

/**
 * The org's drills schema.
 *
 * Loaded through getSchema so an org that has customised its fields gets its own
 * version and one that never opened Organization Settings gets the shipped default.
 * The pages render it with SchemaForm; the writes below validate against it. There
 * is no second definition of the form anywhere in this module.
 */
export async function getDrillSchema(principal: Principal): Promise<ModuleSchema> {
  const schema = await getSchema(principal, DRILL_MODULE_ID)
  if (!schema) throw new DrillSchemaMissing()
  return schema
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * Today's date at each site, keyed by siteId.
 *
 * Not one date for the whole listing. "Overdue" is a comparison of two calendar
 * dates, and a server in UTC disagrees with a site in Asia/Kolkata about which day
 * it is for five and a half hours out of every twenty-four — so a drill due today
 * would read as missed from 18:30 the previous evening. The Clock port takes a
 * timezone for exactly this reason and offers no zero-argument variant.
 */
export function todayAtSite(site: Pick<Site, 'timeZone'>): CalendarDate {
  const clock = createClock()
  try {
    return clock.today(site.timeZone)
  } catch {
    // An unrecognised timezone falls back to UTC rather than throwing. A typo in one
    // site's registry entry should cost that site an accurate date boundary, not take
    // the whole programme down — which is what an uncaught Intl error inside a
    // cadence calculation would do.
    return clock.today('UTC')
  }
}

export interface DrillRow {
  readonly summary: DrillSummary
  readonly siteCode: string
  readonly siteName: string
  /**
   * Per row, because a Region Admin's list can contain drills they may not write —
   * one reached by an entity grant that crosses into another region. One blanket
   * check would be wrong for exactly the users the scope model exists for.
   */
  readonly editable: boolean
}

export interface DrillProgramme {
  readonly rows: readonly DrillRow[]
  readonly stats: DrillProgrammeStats
  /** Cadence per site, which is the compliance headline rather than the record list. */
  readonly cadence: readonly SiteDrillCadence[]
  readonly sites: readonly Site[]
  readonly schema: ModuleSchema
  /** Whether to offer the "Schedule a drill" control at all. */
  readonly canCreate: boolean
}

/** Sites this caller may see drills at. */
export async function drillSites(principal: Principal): Promise<Site[]> {
  const sites = await listAccessibleSites(principal)
  return sites.filter((site) => canViewDrill(principal, asTarget(site)))
}

/**
 * The whole programme: the records, and the cadence they add up to.
 *
 * ── Why the cadence is computed over the SITES, not over the records ─────────
 *
 * Because the finding is usually an absence. A site with no spill drill on record
 * has nothing to build a row from, so a report derived from the records would show
 * it as perfect — the worst possible failure for a compliance view. So
 * `siteDrillCadence` is called once per accessible site, and it generates a row per
 * required drill type whether or not any records exist for it.
 *
 * ── Why every accessible site is fanned out over ─────────────────────────────
 *
 * Region and entity are independent axes, so "drills I can reach" is a UNION of
 * predicates and Firestore has no OR across different fields. The site register is
 * small and bounded, so it is read and filtered in memory by the same
 * `accessibleSites`/`can` functions the domain tests use, and the resulting ids go to
 * the record query as an `in`. The adapter chunks that list past Firestore's 30-value
 * cap — a Region Admin over a large region easily holds more than 30 sites, and
 * silently truncating there would hide an overdue site from the person responsible.
 *
 * The per-row check afterwards is not redundant. It is what makes a widened query, a
 * stale denormalised region or a future index change fail closed.
 */
export async function listDrills(principal: Principal): Promise<DrillProgramme> {
  // A caller who holds `view:drill` nowhere is refused outright rather than shown an
  // empty programme — "no drills recorded" and "you may not see the drills" call for
  // completely different actions.
  if (!permissionsFor(principal.assignments).has('view:drill')) {
    throw new ForbiddenError('view:drill')
  }

  const [sites, schema] = await Promise.all([drillSites(principal), getDrillSchema(principal)])
  const canCreate = sites.some((site) => canCreateDrill(principal, asTarget(site)))

  if (sites.length === 0) {
    return {
      rows: [],
      stats: summariseDrillProgramme([]),
      cadence: [],
      sites,
      schema,
      canCreate,
    }
  }

  const byId = new Map(sites.map((s) => [s.siteId, s]))
  const page = await repoFor(principal).query<MockDrill>(COLLECTION, {
    where: [isIn('siteId', [...byId.keys()])],
    orderBy: [asc('ref')],
    limit: PAGE_LIMIT,
  })

  const readable = page.rows.filter((drill) => canViewDrill(principal, drillTarget(drill)))

  const rows: DrillRow[] = []
  for (const drill of readable) {
    const site = byId.get(drill.siteId)
    // A record whose site the caller cannot reach is dropped rather than rendered
    // with a blank site. The query already filtered by site id, so this is
    // belt-and-braces against a stale denormalised placement.
    if (!site) continue

    const today = todayAtSite(site)
    const target = drillTarget(drill)
    rows.push({
      summary: summariseDrill(drill, today),
      siteCode: site.code,
      siteName: site.name,
      editable: canUpdateDrill(principal, target, target),
    })
  }

  rows.sort((a, b) => compareDrillUrgency(a.summary, b.summary))

  const cadence = sites.map((site) =>
    siteDrillCadence(site.siteId, readable, todayAtSite(site), requiredTypesFor(schema)),
  )

  return {
    rows,
    stats: summariseDrillProgramme(rows.map((r) => r.summary)),
    cadence,
    sites,
    schema,
    canCreate,
  }
}

/**
 * Which drill types this org is held to a cadence on.
 *
 * Derived from the schema's `classifications`, intersected with the types that end
 * at an assembly point. Reading it from the schema means an org that removed a
 * scenario from its options is not reported as overdue for a drill it has decided
 * not to run — and one that kept them all gets the full set. The intersection is
 * what keeps a lockdown scenario off the cadence report: requiring one on a clock is
 * defensible, but the module has nothing to measure for it, so a row would show
 * `never_drilled` for ever with no way to satisfy it.
 */
function requiredTypesFor(schema: ModuleSchema): readonly DrillType[] {
  const offered = new Set(schema.granularity.classifications)
  return DRILL_TYPES_WITH_MUSTER.filter((type) => offered.has(type))
}

/**
 * One drill record.
 *
 * A caller with no authority over it gets NotFound rather than Forbidden.
 * Confirming that drill MD-site_b-2026-0004 exists to someone who may not read it
 * leaks the shape of another site's programme, and the distinction is useless to
 * them anyway.
 */
export async function getDrill(principal: Principal, id: string): Promise<MockDrill> {
  const drill = await repoFor(principal).get<MockDrill>(COLLECTION, id)
  if (!drill || drill.deletedAt !== null) throw new DrillNotFound(id)
  if (!canViewDrill(principal, drillTarget(drill))) throw new DrillNotFound(id)
  return drill
}

// ── What the form needs ──────────────────────────────────────────────────────

export interface DrillFormContext {
  readonly schema: ModuleSchema
  /** Sites offered in the schema's `site`-typed field. */
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  /**
   * Members offered in the `user`-typed incident-commander field.
   *
   * The schema cannot know these, so SchemaForm takes them as a prop. Without them
   * a required `user` field renders an empty select and the form becomes
   * unsubmittable — which is why the pages check for an empty list before rendering.
   */
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
}

/**
 * The schema and the choices for a create form.
 *
 * Only sites the caller may actually author at are offered. Presentation only —
 * `createDrill` still decides, and a crafted POST bypasses the dropdown entirely —
 * but offering a site whose every submission would be refused wastes the whole form
 * before saying no.
 */
export async function drillFormContext(
  principal: Principal,
  /** Always include this site, even if it is outside the caller's create scope. */
  keepSiteId?: string | undefined,
): Promise<DrillFormContext> {
  const [schema, sites, members] = await Promise.all([
    getDrillSchema(principal),
    listAccessibleSites(principal),
    // A failure to list members must not take the form down: the commander field
    // then has no options, which the page reports as a specific problem rather than
    // as a blank error page.
    listMembers(principal).catch(() => []),
  ])

  const writable = sites.filter(
    (s) => s.siteId === keepSiteId || canCreateDrill(principal, asTarget(s)),
  )

  return {
    schema,
    siteOptions: writable.map((s) => ({ value: s.siteId, label: `${s.code} — ${s.name}` })),
    userOptions: members
      .filter((m) => m.status === 'active')
      .map((m) => ({ value: m.uid, label: m.displayName || m.email || m.uid })),
  }
}

// ── Turning submitted values into a record ───────────────────────────────────

type Values = Readonly<Record<string, unknown>>

/**
 * The keys the server owns. A submitted value for any of these is ignored.
 *
 * `ref`, `region` and `entity` are identity and placement: they are derived from the
 * site register, so accepting them from a form would at best be a no-op and at worst
 * an attempt to relabel a record into another scope. `status` and the two stage
 * fields move only through the shared stage machinery, which is what keeps the
 * history append-only and the SLA clock honest.
 */
const SERVER_OWNED = [
  'ref',
  'region',
  'entity',
  'status',
  'stageEnteredAt',
  'stageHistory',
  'schemaVersion',
] as const

const withoutServerOwned = (values: Values): Record<string, unknown> => {
  const out = { ...values }
  for (const key of SERVER_OWNED) delete out[key]
  return out
}

/** A submitted scalar as text, with blank meaning "not answered". */
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** A submitted scalar as a number, with blank meaning "not answered". */
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/**
 * Assemble the stored record from submitted values plus the site's placement.
 *
 * Fields that were not supplied become null rather than being left out: the document
 * then always has every field, which is what lets a query filter on one and a rule
 * read one without a "does it exist" dance. `undefined` would also be rejected by
 * the Firestore SDK.
 *
 * ── Two kinds of "not applicable", handled differently ───────────────────────
 *
 * A value EXPLICITLY SUPPLIED for a field the scenario does not have is kept, so
 * validateDrill can refuse the record. Dropping it would store a record whose
 * scenario and content disagreed while telling the caller their value was saved.
 *
 * A value already STORED on a field the scenario no longer has is dropped. Changing
 * a fire drill's scenario to Armed Aggressor must not fail with "Evacuation time does
 * not apply" over a number the user never touched and can no longer see — the stored
 * time is now stale, not an assertion. Applicability comes from the schema's own
 * visibility rules, so there is one definition of it rather than two. Same shape and
 * same reasoning as buildInput in ./equipment.ts.
 */
function buildInput(
  schema: ModuleSchema,
  values: Values,
  site: Pick<Site, 'siteId' | 'region' | 'entity'>,
  ref: string,
  stage: Pick<MockDrill, 'status' | 'stageEnteredAt' | 'stageHistory'>,
  existing?: MockDrill,
): MockDrillInput {
  const merged: Record<string, unknown> = { ...(existing ?? {}), ...values }
  const applicable = new Set(visibleFields(schema, merged).map((f) => f.key))

  const raw = (key: string): unknown => {
    if (key in values) return values[key]
    if (!applicable.has(key)) return null
    return existing?.[key as keyof MockDrill] ?? null
  }

  const drillType = text(raw('drillType')) ?? ''

  return {
    siteId: site.siteId,
    region: site.region,
    entity: site.entity,
    ref,
    // Stamped from the schema in force, because the values have just been validated
    // against it. Leaving an older version on a record whose contents were checked
    // against a newer schema is the version that lies about history.
    schemaVersion: schema.version,

    drillType,
    eventType: text(raw('eventType')) ?? 'Mock Drill',

    // The scenario sub-types. Both are conditionally visible, so `raw` already drops
    // a stored fire source when the scenario is changed away from Fire Emergency —
    // the same "stale, not an assertion" rule the header states. An explicitly
    // submitted one survives so validateDrill can refuse it.
    fireSource: text(raw('fireSource')) ?? '',
    medicalIncidentType: text(raw('medicalIncidentType')) ?? '',

    // The grade the site filed, and the protocol score. Empty / null until the drill
    // has happened; validateDrill starts requiring the grade the moment a conducted
    // date appears. Written on EVERY record, never omitted — rules/51-drills.rules
    // reads them, and a rule reading a field a record does not carry denies.
    outcome: text(raw('outcome')) ?? '',
    score: count(raw('score')),

    plannedDate: text(raw('plannedDate')),
    conductedDate: text(raw('conductedDate')),

    incidentCommander: text(raw('incidentCommander')) ?? '',
    teamsAlerted: Array.isArray(raw('teamsAlerted'))
      ? (raw('teamsAlerted') as unknown[]).filter((v): v is string => typeof v === 'string')
      : (existing?.teamsAlerted ?? []),

    evacuationSeconds: count(raw('evacuationSeconds')),
    targetEvacuationSeconds: count(raw('targetEvacuationSeconds')),
    responseSeconds: count(raw('responseSeconds')),
    headcountExpected: count(raw('headcountExpected')),
    headcountAccounted: count(raw('headcountAccounted')),

    assemblyPoint: text(raw('assemblyPoint')) ?? '',
    // A boolean is never "not answered": an unchecked box is false. But a stored
    // true on a scenario that no longer musters must not survive, or the record
    // would claim an assembly point was verified for a lockdown drill.
    assemblyPointVerified: involvesMuster(drillType) && raw('assemblyPointVerified') === true,

    observations: text(raw('observations')) ?? '',
    lessonsLearned: text(raw('lessonsLearned')) ?? '',

    status: stage.status,
    stageEnteredAt: stage.stageEnteredAt,
    stageHistory: stage.stageHistory,
  }
}

/**
 * Run both validators over one submission.
 *
 * The schema validator is given only the keys the schema knows and only those
 * currently visible, because a required field that is hidden must not be required —
 * the interaction validateAgainstSchema documents. The cross-field checks then run
 * over the assembled record, with the site's own date so a future conducted date is
 * judged against the right day.
 */
function validate(
  schema: ModuleSchema,
  values: Values,
  input: MockDrillInput,
  today: CalendarDate,
): FieldError[] {
  const shown = new Set(visibleFields(schema, values).map((f) => f.key))
  const known = new Set(schema.fields.map((f) => f.key))

  const forSchema: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    // An unknown key is passed through deliberately: validateAgainstSchema reports
    // it, which is how a stale form after a schema change gets a diagnosable message
    // instead of quietly losing what somebody typed.
    if (!known.has(key) || shown.has(key)) forSchema[key] = value
  }

  return [...validateAgainstSchema(schema, forSchema), ...validateDrill(input, today)]
}

/** The site a drill is being recorded at, or a field error explaining why not. */
function resolveSite(
  sites: readonly Site[],
  siteId: unknown,
): { site: Site } | { error: FieldError } {
  if (typeof siteId !== 'string' || siteId.trim() === '') {
    return { error: { field: 'siteId', message: 'Site is required' } }
  }
  const site = sites.find((s) => s.siteId === siteId.trim())
  if (!site) {
    return {
      error: {
        field: 'siteId',
        message:
          `"${siteId}" is not a site you can reach. A drill takes its region and entity from the ` +
          `site register, so it can only be recorded at a site you administer.`,
      },
    }
  }
  return { site }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Schedule a drill, or record one that has already happened.
 *
 * ── One entry point for both, deliberately ───────────────────────────────────
 *
 * A drill that is planned and later conducted is ONE record with a date added, not
 * two records joined up. Two would make the planned-versus-actual comparison — the
 * slip, and whether the planned drill was ever run — a matching problem, and every
 * missed drill would look like a planned record with no partner rather than like a
 * finding.
 *
 * `ref` is the document id, exactly as a site's `code` and a risk assessment's `ref`
 * are. That makes the reference a natural key, so a duplicate create FAILS rather
 * than quietly producing a second record carrying the same reference in an audit.
 */
export async function createDrill(
  principal: Principal,
  submitted: Values,
): Promise<{ id: string; ref: string }> {
  const [sites, schema] = await Promise.all([drillSites(principal), getDrillSchema(principal)])

  const values = withoutServerOwned(submitted)
  const resolved = resolveSite(sites, values['siteId'])
  if ('error' in resolved) throw new DrillInvalid([resolved.error])
  const site = resolved.site

  const target = asTarget(site)
  if (!canCreateDrill(principal, target)) throw new ForbiddenError('create:drill')

  const clock = createClock()
  const today = todayAtSite(site)
  const now = clock.now()
  const ref = drillRef(schema.granularity.numbering, site.siteId, today, now)

  const input = buildInput(schema, values, site, ref, {
    // The entry stage comes from the schema's workflow, so an org that renames its
    // stages does not end up with records parked in one that no longer exists.
    status: schema.granularity.workflow[0] ?? 'planned',
    stageEnteredAt: new Date(now).toISOString(),
    stageHistory: [],
  })

  const errors = validate(schema, values, input, today)
  if (errors.length > 0) throw new DrillInvalid(errors)

  const repo = repoFor(principal)
  const clash = await repo.get<MockDrill>(COLLECTION, ref)
  if (clash) throw new DuplicateDrillRef(ref)

  await repo.create<MockDrillInput>(COLLECTION, input, ref)
  return { id: ref, ref }
}

/**
 * Edit a drill record.
 *
 * ── The MERGED record is validated, not the patch ────────────────────────────
 *
 * A patch that only adds the conducted date never gets the headcount rule applied,
 * and a patch that clears a field looks fine in isolation — both leave an invalid
 * record in the store. So the current record and the patch are merged and the whole
 * thing is validated.
 *
 * It is validated against the schema in force NOW, not the version the record was
 * captured under. A record RENDERS under its pinned version — that is what keeps
 * history readable — but an edit is a new statement and has to satisfy today's rules.
 *
 * `siteId` is not editable. A drill happened where it happened; moving one elsewhere
 * does not amend a record, it invents a different one, and it would move the record
 * between scopes. The rules freeze `siteId` on update too, so accepting it here
 * would produce a write the datastore then denies.
 */
export async function updateDrill(
  principal: Principal,
  id: string,
  submitted: Values,
): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<MockDrill>(COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DrillNotFound(id)
  // Same reasoning as getDrill: no authority means it does not exist.
  if (!canViewDrill(principal, drillTarget(current))) throw new DrillNotFound(id)

  const [sites, schema] = await Promise.all([drillSites(principal), getDrillSchema(principal)])

  const values = withoutServerOwned(submitted)
  delete values['siteId']

  const resolved = resolveSite(sites, current.siteId)
  if ('error' in resolved) throw new DrillInvalid([resolved.error])
  const site = resolved.site

  const target = drillTarget(current)
  if (!canUpdateDrill(principal, target, target)) throw new ForbiddenError('edit:drill')

  const today = todayAtSite(site)
  const merged = buildInput(
    schema,
    values,
    site,
    current.ref,
    {
      status: current.status,
      stageEnteredAt: current.stageEnteredAt,
      stageHistory: current.stageHistory ?? [],
    },
    current,
  )

  const errors = validate(schema, values, merged, today)
  if (errors.length > 0) throw new DrillInvalid(errors)

  // ref, status and the stage fields are stripped rather than written: the reference
  // is the document id and a changed one is a different record, and the stage moves
  // only through the shared machinery. Writing them from here would let a form
  // rewrite the stage history.
  const {
    ref: _ref,
    status: _status,
    stageEnteredAt: _enteredAt,
    stageHistory: _history,
    ...patch
  } = merged

  await repo.update<MockDrill>(COLLECTION, id, patch as Partial<MockDrill>)
}

/**
 * Withdraw a drill record. SOFT delete, always.
 *
 * A drill that failed and was then destroyed leaves a hole in the audit trail
 * exactly where an investigator would look. `delete:drill` is narrower than edit on
 * purpose — a Site Admin holds create and edit but not delete — because the person
 * under most pressure to make a failed drill disappear is the person whose site
 * failed it.
 */
export async function withdrawDrill(principal: Principal, id: string): Promise<void> {
  const repo = repoFor(principal)
  const current = await repo.get<MockDrill>(COLLECTION, id)
  if (!current || current.deletedAt !== null) throw new DrillNotFound(id)
  if (!canViewDrill(principal, drillTarget(current))) throw new DrillNotFound(id)

  if (!canDeleteDrill(principal, drillTarget(current))) {
    throw new ForbiddenError('delete:drill')
  }

  await repo.softDelete(COLLECTION, id)
}

// ── The stage control's context ──────────────────────────────────────────────

export interface DrillStageContext {
  readonly currentStage: string
  readonly workflow: readonly string[]
  readonly options: readonly string[]
  readonly sla: StageSla
  readonly history: readonly StageTransition[]
  readonly canEdit: boolean
}

/**
 * Everything the shared StageControl needs for one drill.
 *
 * ── Records can predate the stage fields ─────────────────────────────────────
 *
 * `stageEnteredAt` and `stageHistory` are normalised on read rather than assumed —
 * a record imported from the reference has neither. An absent `stageEnteredAt` falls
 * back to `createdAt`, which is not a guess: for a record that has never moved,
 * createdAt IS when it entered its stage. Same treatment as riskStageContext.
 */
export async function drillStageContext(
  principal: Principal,
  id: string,
): Promise<DrillStageContext | null> {
  const drill = await getDrill(principal, id)
  const schema = await getDrillSchema(principal)

  const sites = await drillSites(principal)
  const site = sites.find((s) => s.siteId === drill.siteId)

  const staged = {
    status: drill.status,
    stageEnteredAt: drill.stageEnteredAt ?? drill.createdAt,
    stageHistory: drill.stageHistory ?? [],
  }

  return {
    currentStage: staged.status,
    workflow: schema.granularity.workflow,
    options: allowedTransitions(schema, staged.status),
    // The SLA is judged in the site's own zone. UTC as the fallback only when the
    // site has gone missing from the register entirely.
    sla: slaFor(schema, staged, site?.timeZone ?? 'UTC'),
    history: staged.stageHistory,
    canEdit: can(principal, 'edit:drill', drillTarget(drill)),
  }
}
