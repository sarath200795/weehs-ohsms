// ─────────────────────────────────────────────────────────────────────────────
// Fields every stored document carries, and the identity rules around them.
// ─────────────────────────────────────────────────────────────────────────────

/** ISO-8601 instant. Stored as a string, not a vendor timestamp type. */
export type Instant = string

/** Calendar date, `YYYY-MM-DD`. Due dates are dates, not instants. */
export type CalendarDate = string

/**
 * Encryption metadata written beside sealed fields.
 *
 * `keyId` is per-document so a rotation can re-encrypt lazily: a document still
 * bearing the old id is still readable, and the backfill can walk at its own
 * pace instead of requiring a stop-the-world migration.
 */
export interface EncMeta {
  readonly keyClass: 'general' | 'medical'
  readonly keyId: string
  readonly alg: 'AES-GCM-256'
  /** Policy version the seal was written under, so a reader knows the shape. */
  readonly policyVersion: number
}

/**
 * Base of every document under `organizations/{orgId}/`.
 *
 * `schemaVersion` is not optional. A record must render under the schema it was
 * captured with: an org that adds a required field, renames a select option, or
 * retires a classification must not retroactively change what a closed incident
 * from two years ago says. Without a pinned version the audit trail becomes
 * unreliable, which for a compliance system is the whole asset.
 */
export interface BaseDocument {
  readonly id: string
  readonly orgId: string
  /** Null only for org-level records that belong to no single site. */
  readonly siteId: string | null
  readonly schemaVersion: number
  readonly createdAt: Instant
  readonly createdBy: string
  readonly updatedAt: Instant
  readonly updatedBy: string
  /** Soft delete. Queries must filter on this; nothing is hard-deleted. */
  readonly deletedAt: Instant | null
  readonly encMeta?: EncMeta
}

// ── Calendar arithmetic ──────────────────────────────────────────────────────
//
// One implementation, here, because three modules independently wrote their own
// and they disagreed about the edge cases: one returned a bare number, one
// returned null for bad input, and one rejected impossible dates while another
// silently rolled them over. Overdue state and SLA breach are both computed from
// this, so a disagreement about whether 2026-02-30 is a date is a disagreement
// about whether something is compliant.
//
// Days are compared as UTC day numbers rather than by subtracting Date values, so
// a DST transition inside the span cannot produce a 23- or 25-hour day and round
// the wrong way.

/**
 * UTC day number for `YYYY-MM-DD`, or null if it is not a real date.
 *
 * Takes `unknown` rather than `string`: these values arrive from Firestore
 * documents, form fields and CSV cells, none of which the type system has actually
 * checked. A validator that can only be handed a string cannot reject the number
 * `20260817` or a null, which are precisely the inputs worth rejecting.
 */
export function dayNumber(date: unknown): number | null {
  if (typeof date !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  const ms = Date.UTC(year, month - 1, day)
  const back = new Date(ms)
  // Date.UTC rolls 2026-02-30 over to 2 March. Accepting that would shift an SLA
  // or a service date by two days without anyone noticing.
  if (back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return null

  return Math.floor(ms / 86_400_000)
}

export const isCalendarDate = (date: unknown): date is CalendarDate => dayNumber(date) !== null

/**
 * Whole days from `from` to `to`, or null if either is unreadable.
 *
 * Null rather than 0 for bad input, deliberately: 0 reads as "today", which would
 * silently reset an SLA or mark an out-of-date extinguisher as freshly serviced.
 */
export function daysBetween(from: unknown, to: unknown): number | null {
  const a = dayNumber(from)
  const b = dayNumber(to)
  if (a === null || b === null) return null
  return b - a
}

/** Days from `today` until `due`; negative when past. Null if either is unreadable. */
export const daysUntil = (due: unknown, today: unknown): number | null => daysBetween(today, due)

/** `YYYY-MM-DD` from an ISO instant, or '' when unreadable. */
export const calendarDateOf = (instant: unknown): string =>
  typeof instant === 'string' && instant.length >= 10 ? instant.slice(0, 10) : ''

/**
 * A stable, sortable, collision-resistant id.
 *
 * Time-prefixed so that ids sort chronologically, which makes them usable as a
 * cursor and makes a raw Firestore console listing readable. `crypto.randomUUID`
 * alone would sort arbitrarily.
 */
export function newId(prefix: string, now: number, random: () => number = Math.random): string {
  const t = now.toString(36).padStart(9, '0')
  const r = Array.from({ length: 8 }, () => Math.floor(random() * 36).toString(36)).join('')
  return `${prefix}_${t}${r}`
}
