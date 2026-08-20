// ─────────────────────────────────────────────────────────────────────────────
// Reading the audit trail.
//
// The writer lives in packages/adapters-firebase/src/audit-log.ts and the rule
// that makes it append-only lives in rules/20-org.rules. This file is the other
// half: everything needed to turn a stored entry into something a human can be
// asked to rely on.
//
// ── There is no writer, no editor and no deleter in this file ────────────────
//
// Deliberately. `AuditLog` on the ports side offers `append` and nothing else,
// the security rules deny create, update and delete to every client, and the
// viewer adds no path back. An audit trail is worth having only because nobody —
// including an Admin, including a well-meant correction — can rewrite it, and a
// "fix this entry" affordance would trade that property away for a convenience
// nobody asked for.
//
// ── The three things a viewer can get wrong, and what is done about each ──────
//
//   1. IT CAN LOOK COMPLETE WHEN IT IS NOT. A page limit, a filter, or a scoped
//      read all cut the trail down, and a list that says nothing about the cut
//      will be read as evidence of what did and did not happen. `auditCoverage`
//      turns every reason the list is partial into something the screen has to
//      render; see its comment.
//
//   2. IT CAN LEAK WHAT WAS SEALED. Payloads are written by whichever module
//      raised the event, and a module that seals a field puts the envelope
//      string into the payload with it. `describeAuditPayload` renders those as
//      withheld rather than as a wall of base64 — which is both useless to the
//      reader and an invitation to paste it somewhere.
//
//   3. IT CAN SAY "Invalid Date". `at` is epoch millis on the port, but entries
//      have been written by more than one path over the life of a system and a
//      viewer that assumes one shape prints garbage for the rest. `auditInstant`
//      accepts the shapes that actually occur and returns null — never NaN — for
//      anything it cannot read, so the UI can say "time not recorded", which is
//      a true statement, instead of "Invalid Date", which is a bug report.
//
// Everything here is pure. Time is passed in; nothing reads a clock.
// ─────────────────────────────────────────────────────────────────────────────

import { dayNumber } from './base'
import { can, type Principal } from './rbac'

/** Collection under `organizations/{orgId}/`, matching the writer's path. */
export const AUDIT_LOG_COLLECTION = 'auditLog'

// ── Sealed values ────────────────────────────────────────────────────────────

/**
 * The envelope prefix, matched by version rather than by literal.
 *
 * `packages/crypto/src/envelope.ts` writes `enc:v1:` today and is built to
 * introduce `enc:v2:` without a migration. This file cannot import that constant
 * — `domain-depends-on-nothing` in .dependency-cruiser.cjs forbids domain
 * reaching into crypto — so it matches any version instead. Matching the literal
 * `enc:v1:` would mean the day a v2 envelope appears the viewer stops
 * recognising it as sealed and starts printing the ciphertext at the reader.
 */
const SEALED_PATTERN = /^enc:v\d+:/

/** Is this payload value a sealed envelope rather than something readable? */
export const isSealedValue = (value: unknown): value is string =>
  typeof value === 'string' && SEALED_PATTERN.test(value)

// ── Instants ─────────────────────────────────────────────────────────────────

/**
 * Numbers below this are seconds, above are milliseconds.
 *
 * 10^11 milliseconds is 1973 and 10^11 seconds is the year 5138, so no timestamp
 * this system will ever hold is ambiguous. Guessing wrong in the other direction
 * is not a cosmetic error: a seconds value read as millis dates every entry to
 * January 1970, which in an audit trail reads as tampering rather than as a unit
 * mistake.
 */
const SECONDS_CUTOFF = 1e11

/** Beyond this the ECMAScript Date is invalid, so it is rejected before it is built. */
const MAX_TIME = 8.64e15

/**
 * Epoch millis from whatever the store handed back, or null.
 *
 * Null rather than a fallback of "now" or zero. A missing time on an audit entry
 * is a fact about the entry and the reader is entitled to see it; substituting a
 * plausible one would put a fabricated timestamp on a record whose only value is
 * that it is not fabricated.
 */
export function auditInstant(value: unknown): number | null {
  if (typeof value === 'number') return finite(value)

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return null
    // A numeric string is an epoch that lost its type somewhere in transit.
    if (/^-?\d+$/.test(trimmed)) return finite(Number(trimmed))
    const parsed = Date.parse(trimmed)
    return Number.isNaN(parsed) ? null : finite(parsed)
  }

  // Firestore Timestamps survive a document read as objects carrying seconds and
  // nanoseconds — under either naming, depending on which SDK serialised them.
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const seconds = record['seconds'] ?? record['_seconds']
    const nanos = record['nanoseconds'] ?? record['_nanoseconds']
    if (typeof seconds === 'number') {
      const extra = typeof nanos === 'number' ? Math.floor(nanos / 1e6) : 0
      return finite(seconds * 1000 + extra)
    }
  }

  return null
}

function finite(value: number): number | null {
  if (!Number.isFinite(value)) return null
  const millis = Math.abs(value) < SECONDS_CUTOFF ? value * 1000 : value
  return Math.abs(millis) > MAX_TIME ? null : Math.trunc(millis)
}

/** Shown wherever a timestamp could not be read. Never the string "Invalid Date". */
export const UNKNOWN_TIME_LABEL = 'Time not recorded'

/**
 * `YYYY-MM-DD HH:MM:SS UTC`, or the unknown-time label.
 *
 * UTC and a fixed layout rather than the reader's locale. Two people comparing
 * the same trail — typically an auditor and the person being audited — must be
 * quoting the same instant, and a locale-formatted local time makes two screens
 * of the same entry disagree by hours without either being wrong.
 */
export function formatAuditInstant(millis: number | null): string {
  if (millis === null) return UNKNOWN_TIME_LABEL
  const iso = new Date(millis).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`
}

/** The day an entry belongs to, for grouping. `UNKNOWN_DAY` when there is no readable time. */
export const UNKNOWN_DAY = 'unknown'

export const auditDayOf = (millis: number | null): string =>
  millis === null ? UNKNOWN_DAY : new Date(millis).toISOString().slice(0, 10)

// ── Event types ──────────────────────────────────────────────────────────────

/**
 * Labels for the event types the platform writes today.
 *
 * Deliberately NOT exhaustive and not a closed union. Modules append their own
 * types as they are built, and a viewer that only renders types it knows about
 * would silently drop the entries it has never seen — the exact failure an audit
 * trail cannot survive. So this map is an improvement on the fallback, not a
 * gate: `auditEventLabel` always returns something readable.
 */
export const AUDIT_EVENT_LABELS: Readonly<Record<string, string>> = {
  'encryption.keys_reset': 'Encryption access reset',
}

/** Labels for the leading segment of a type, used to group the filter list. */
export const AUDIT_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  encryption: 'Encryption',
}

export const UNKNOWN_TYPE_LABEL = 'Unrecorded event type'

/** `encryption.keys_reset` → `encryption`. Empty string when the type is unusable. */
export function auditEventCategory(type: unknown): string {
  if (typeof type !== 'string') return ''
  const head = type.split('.')[0] ?? ''
  return head.trim()
}

export function auditCategoryLabel(type: unknown): string {
  const category = auditEventCategory(type)
  if (category === '') return UNKNOWN_TYPE_LABEL
  return AUDIT_CATEGORY_LABELS[category] ?? humanise(category)
}

/** A readable name for an event type, known or not. */
export function auditEventLabel(type: unknown): string {
  if (typeof type !== 'string' || type.trim() === '') return UNKNOWN_TYPE_LABEL
  const known = AUDIT_EVENT_LABELS[type]
  if (known) return known

  // An unknown type is rendered from its own segments rather than as "Unknown".
  // `equipment.defect_raised` reads perfectly well as "Equipment · Defect
  // raised", and a reader who can see the raw type can still search for it.
  const segments = type.split('.').filter((s) => s.trim() !== '')
  if (segments.length === 0) return UNKNOWN_TYPE_LABEL
  return segments.map(humanise).join(' · ')
}

/** `keys_reset` → `Keys reset`; `subjectUid` → `Subject uid`. */
function humanise(text: string): string {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-]+/g, ' ')
    .trim()
  const words = spaced.split(/\s+/).filter((w) => w !== '')
  const first = words[0]
  if (first === undefined) return ''

  // Sentence case, not title case. A field name split out of camelCase — `Self
  // Service`, `Wraps Revoked` — reads as a proper noun, and a screen full of them
  // looks like headings rather than like data. An all-caps word is left alone
  // because it is an acronym, not an emphasised word.
  const rest = words
    .slice(1)
    .map((w) => (w.length > 1 && w === w.toUpperCase() ? w : w.charAt(0).toLowerCase() + w.slice(1)))

  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ')
}

// ── Entries ──────────────────────────────────────────────────────────────────

/**
 * One entry, normalised.
 *
 * Every field is narrowed to a type the UI can render unconditionally, because
 * the alternative is a defensive `typeof` at each of a dozen call sites and one
 * of them being forgotten. `at` is the exception that keeps its null: it is the
 * one field whose absence has to reach the screen.
 */
export interface AuditEvent {
  readonly id: string
  readonly type: string
  readonly actorUid: string
  /** Epoch millis, or null when the stored value was not a readable time. */
  readonly at: number | null
  readonly region: string
  readonly entity: string
  readonly siteId: string | null
  readonly payload: Readonly<Record<string, unknown>>
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * A stored document → an `AuditEvent`.
 *
 * Takes `unknown` fields rather than a typed row: these arrive from a datastore,
 * and an entry written by an older build is exactly the input a viewer of an
 * append-only log must survive. Nothing here throws — a malformed entry renders
 * as a mostly-empty row, which is honest, rather than taking down the page that
 * shows the other two thousand.
 */
export function normaliseAuditEntry(raw: Readonly<Record<string, unknown>>): AuditEvent {
  const payload = raw['payload']
  return {
    id: str(raw['id']),
    type: str(raw['type']),
    actorUid: str(raw['actorUid']),
    at: auditInstant(raw['at']),
    region: str(raw['region']),
    entity: str(raw['entity']),
    siteId: typeof raw['siteId'] === 'string' && raw['siteId'] !== '' ? raw['siteId'] : null,
    payload:
      payload !== null && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {},
  }
}

/**
 * Newest first, with unreadable times last.
 *
 * Sorted here as well as in the query because a scoped read runs one query per
 * scope and merges them; each arrives ordered and the concatenation does not.
 * Entries with no readable time sort last rather than first so they cannot
 * masquerade as the most recent activity.
 */
export function sortAuditEvents(events: readonly AuditEvent[]): AuditEvent[] {
  return [...events].sort((a, b) => {
    if (a.at === null && b.at === null) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    if (a.at === null) return 1
    if (b.at === null) return -1
    if (a.at !== b.at) return b.at - a.at
    // Ties broken by id so a page is stable between renders. Two entries written
    // in the same millisecond otherwise swap places on refresh, which reads as
    // the trail changing under the reader.
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/**
 * The entries this principal may see, decided from the entry's own placement.
 *
 * Mirrors the read rule on `/auditLog` in rules/20-org.rules: an org-wide grant
 * sees everything, a region or entity grant sees its own slice. Applied in the
 * server layer AFTER the query rather than instead of it — the query is what
 * keeps another region's entries out of the process, and this is what catches a
 * query that was built wrong. Two independent checks that agree cost one pass
 * over a page; one check that is wrong costs a disclosure.
 */
export function visibleAuditEvents(
  principal: Principal,
  events: readonly AuditEvent[],
): AuditEvent[] {
  return events.filter((e) =>
    can(principal, 'view:audit_log', {
      siteId: e.siteId ?? '',
      region: e.region,
      entity: e.entity,
    }),
  )
}

// ── Payload rendering ────────────────────────────────────────────────────────

export type AuditValue =
  | { readonly kind: 'text'; readonly text: string; readonly truncated: boolean }
  /** A sealed value. Present, deliberately unreadable, and said so. */
  | { readonly kind: 'withheld' }
  | { readonly kind: 'empty' }

export interface AuditField {
  /** Dotted path within the payload — `capa.0.owner` — so a reader can locate it. */
  readonly path: string
  readonly label: string
  readonly value: AuditValue
}

export interface AuditPayloadView {
  readonly fields: readonly AuditField[]
  /** Fields the caps below prevented showing. Rendered, never swallowed. */
  readonly omitted: number
}

/** Caps, so one pathological payload cannot make the page unreadable. */
export const MAX_PAYLOAD_FIELDS = 40
export const MAX_PAYLOAD_DEPTH = 4
export const MAX_VALUE_LENGTH = 240

/**
 * A payload, flattened into rows.
 *
 * ── Why sealed values are rendered as withheld ───────────────────────────────
 *
 * A payload is written by whichever module raised the event, and modules seal
 * their sensitive fields. The sealed value travels as an `enc:v1:` string, so a
 * naive renderer shows the reader several kilobytes of base64 — which tells them
 * nothing, buries the fields that would have told them something, and hands them
 * a ciphertext to paste into a support ticket. "Withheld" is both shorter and
 * more accurate: the entry records that the field was there, and the viewer
 * cannot open it because the server holds no private key.
 *
 * ── Why the caps report themselves ───────────────────────────────────────────
 *
 * `omitted` exists so a trimmed payload can say it was trimmed. The same rule as
 * the page limit: an audit record that looks whole and is not will be quoted as
 * though it were.
 */
export function describeAuditPayload(payload: unknown): AuditPayloadView {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { fields: [], omitted: 0 }
  }

  const fields: AuditField[] = []
  let omitted = 0

  const push = (path: readonly string[], value: AuditValue): void => {
    fields.push({
      path: path.join('.'),
      label: path.map(humanise).join(' › '),
      value,
    })
  }

  const visit = (path: readonly string[], value: unknown, depth: number): void => {
    if (fields.length >= MAX_PAYLOAD_FIELDS) {
      omitted += 1
      return
    }

    // Sealed values are checked BEFORE the object branch: an envelope is a
    // string, so this only matters for ordering against the string branch below,
    // but stating it here keeps the rule in one place.
    if (isSealedValue(value)) {
      push(path, { kind: 'withheld' })
      return
    }

    if (value !== null && typeof value === 'object') {
      if (depth >= MAX_PAYLOAD_DEPTH) {
        omitted += 1
        return
      }
      const entries: ReadonlyArray<readonly [string, unknown]> = Array.isArray(value)
        ? value.map((v, i) => [String(i), v] as const)
        : Object.entries(value as Record<string, unknown>)

      if (entries.length === 0) {
        push(path, { kind: 'empty' })
        return
      }
      for (const [key, child] of entries) visit([...path, key], child, depth + 1)
      return
    }

    push(path, scalarValue(value))
  }

  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    visit([key], value, 1)
  }

  return { fields, omitted }
}

function scalarValue(value: unknown): AuditValue {
  if (value === null || value === undefined) return { kind: 'empty' }

  if (typeof value === 'string') {
    if (value.trim() === '') return { kind: 'empty' }
    return value.length > MAX_VALUE_LENGTH
      ? { kind: 'text', text: value.slice(0, MAX_VALUE_LENGTH), truncated: true }
      : { kind: 'text', text: value, truncated: false }
  }

  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? { kind: 'text', text: String(value), truncated: false }
      : { kind: 'empty' }
  }

  // Booleans as Yes/No: `false` renders as an easily-missed word next to a
  // label, and "selfService: No" is what the reader actually wants to know.
  if (typeof value === 'boolean') {
    return { kind: 'text', text: value ? 'Yes' : 'No', truncated: false }
  }

  return { kind: 'text', text: String(value), truncated: false }
}

// ── Grouping ─────────────────────────────────────────────────────────────────

export interface AuditDayGroup {
  /** `YYYY-MM-DD`, or `UNKNOWN_DAY`. */
  readonly day: string
  readonly label: string
  readonly events: readonly AuditEvent[]
}

/**
 * Entries grouped by UTC day, newest day first.
 *
 * Grouped by day rather than by actor or by type because the question a trail is
 * opened with is almost always "what happened around the time of X". Undated
 * entries get their own group at the end instead of being dropped or dated by
 * guesswork.
 */
export function groupAuditByDay(events: readonly AuditEvent[]): readonly AuditDayGroup[] {
  const byDay = new Map<string, AuditEvent[]>()
  for (const event of sortAuditEvents(events)) {
    const day = auditDayOf(event.at)
    byDay.set(day, [...(byDay.get(day) ?? []), event])
  }

  const days = [...byDay.keys()]
    .filter((d) => d !== UNKNOWN_DAY)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))

  const groups: AuditDayGroup[] = days.map((day) => ({
    day,
    label: day,
    events: byDay.get(day) ?? [],
  }))

  const undated = byDay.get(UNKNOWN_DAY)
  if (undated && undated.length > 0) {
    groups.push({ day: UNKNOWN_DAY, label: UNKNOWN_TIME_LABEL, events: undated })
  }

  return groups
}

/** Event types present on a page, with counts, for the filter control. */
export interface AuditTypeOption {
  readonly type: string
  readonly label: string
  readonly count: number
}

/**
 * The types on offer in the filter.
 *
 * Built from the entries actually on the page, unioned with the types this build
 * knows about. Offering only what is on the page would mean a filter that cannot
 * reach anything older than the current page; offering only the known list would
 * hide a type written by a module built after this file.
 */
export function auditTypeOptions(events: readonly AuditEvent[]): readonly AuditTypeOption[] {
  const counts = new Map<string, number>()
  for (const type of Object.keys(AUDIT_EVENT_LABELS)) counts.set(type, 0)
  for (const event of events) {
    if (event.type === '') continue
    counts.set(event.type, (counts.get(event.type) ?? 0) + 1)
  }

  return [...counts.entries()]
    .map(([type, count]) => ({ type, label: auditEventLabel(type), count }))
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
}

// ── Filters ──────────────────────────────────────────────────────────────────

export interface AuditFilter {
  /** An exact event type, or null for every type. */
  readonly type: string | null
  /** `YYYY-MM-DD` as the reader gave it, kept so a link can echo it back. */
  readonly sinceDay: string | null
  /** Epoch millis at UTC midnight of `sinceDay`. */
  readonly since: number | null
}

export const EMPTY_AUDIT_FILTER: AuditFilter = { type: null, sinceDay: null, since: null }

/**
 * An event type has this shape. Anything else is dropped rather than queried.
 *
 * Not about injection — the query port takes values, not fragments — but about
 * what a wrong filter does here. A junk type matches nothing, the page renders
 * empty, and an empty audit trail is read as "nothing happened" rather than as
 * "you typed something that is not a type". Refusing the value means the filter
 * banner can say the filter was ignored.
 */
const TYPE_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i
const MAX_TYPE_LENGTH = 64

export interface RawAuditFilter {
  readonly type?: string | undefined
  readonly since?: string | undefined
}

/** Query-string values → a filter, with anything unusable reduced to null. */
export function normaliseAuditFilter(raw: RawAuditFilter): AuditFilter {
  const rawType = raw.type?.trim() ?? ''
  const type =
    rawType !== '' && rawType.length <= MAX_TYPE_LENGTH && TYPE_PATTERN.test(rawType)
      ? rawType
      : null

  // Reuses base.ts rather than parsing a date here: `dayNumber` already refuses
  // 2026-02-30 and every other date that looks real and is not, and a second
  // opinion about what a date is would eventually disagree with the first.
  const day = dayNumber(raw.since?.trim() ?? '')
  const sinceDay = day === null ? null : (raw.since as string).trim()

  return { type, sinceDay, since: day === null ? null : day * 86_400_000 }
}

export const isAuditFilterActive = (filter: AuditFilter): boolean =>
  filter.type !== null || filter.since !== null

/**
 * Apply a filter in memory.
 *
 * The server pushes the same filter into the query — this is the check that runs
 * over the merged result of a fan-out, where several queries' pages are
 * concatenated and one of them being built wrong would otherwise show a row the
 * reader asked to exclude.
 */
export function filterAuditEvents(
  events: readonly AuditEvent[],
  filter: AuditFilter,
): AuditEvent[] {
  return events.filter((event) => {
    if (filter.type !== null && event.type !== filter.type) return false
    // An entry with no readable time cannot be shown to be inside a date range,
    // so a date filter excludes it. It is still reachable with the filter off,
    // which is where the coverage banner points the reader.
    if (filter.since !== null && (event.at === null || event.at < filter.since)) return false
    return true
  })
}

// ── Coverage ─────────────────────────────────────────────────────────────────

export const AUDIT_LIMITATIONS = ['page_limit', 'filtered', 'partial_scope', 'scoped'] as const
export type AuditLimitation = (typeof AUDIT_LIMITATIONS)[number]

/**
 * What each limitation means, in the words the screen uses.
 *
 * Kept beside the logic that decides them so the two cannot drift: a banner that
 * fires for the wrong reason is worse than none, because it trains the reader to
 * dismiss the one that matters.
 */
export const AUDIT_LIMITATION_MESSAGES: Readonly<Record<AuditLimitation, string>> = {
  page_limit:
    'This page reached its size limit, so there are older entries it does not show. ' +
    'Narrow by date or by event type to reach them.',
  filtered:
    'A filter is applied, so this is a selected part of the trail rather than all of it.',
  partial_scope:
    'You administer more regions and entities than this page can read in one pass, so ' +
    'some of the scopes you hold are not represented here.',
  scoped:
    'You are seeing the part of the trail inside the regions and entities you administer. ' +
    'Entries recorded elsewhere, and organisation-wide entries belonging to no region, are ' +
    'not included.',
}

export interface AuditCoverageInput {
  readonly returned: number
  readonly pageLimit: number
  /** The store said more rows match than were returned. */
  readonly hasMore: boolean
  readonly filtered: boolean
  /** The read was narrowed to the caller's regions and entities. */
  readonly scoped: boolean
  /** Not every scope the caller holds could be queried in this pass. */
  readonly partialScope: boolean
}

export interface AuditCoverage {
  /** True only when this page is the whole of the trail for this caller. */
  readonly complete: boolean
  readonly limitations: readonly AuditLimitation[]
}

/**
 * Every reason this page is not the whole trail.
 *
 * ── Why this is a function and not a boolean at the call site ─────────────────
 *
 * Because there are four independent reasons and they compose. A page can be
 * simultaneously scoped, filtered and cut off at its limit, and the version of
 * this that lives as `truncated: rows.length === LIMIT` next to the query
 * reports one of the four and quietly implies the other three did not happen.
 *
 * The stake is specific to this screen. Every other list in the platform that
 * hides a row is an inconvenience; this one is the record an organisation
 * reaches for when it has to show what happened. A trail that is missing entries
 * and does not say so is not a shorter trail, it is a misleading one, and it
 * will be misleading at precisely the moment somebody is relying on it.
 */
export function auditCoverage(input: AuditCoverageInput): AuditCoverage {
  const limitations: AuditLimitation[] = []

  // `returned >= pageLimit` as well as `hasMore`: an adapter that cannot cheaply
  // tell whether more rows exist reports hasMore false, and a page that came
  // back exactly full is the signature of a query that stopped at its limit.
  if (input.hasMore || (input.pageLimit > 0 && input.returned >= input.pageLimit)) {
    limitations.push('page_limit')
  }
  if (input.filtered) limitations.push('filtered')
  if (input.partialScope) limitations.push('partial_scope')
  if (input.scoped) limitations.push('scoped')

  return { complete: limitations.length === 0, limitations }
}
