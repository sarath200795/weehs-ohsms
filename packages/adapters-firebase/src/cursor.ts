// ─────────────────────────────────────────────────────────────────────────────
// Opaque pagination cursors.
//
// The port declares Cursor as an opaque string precisely so callers cannot
// depend on its shape. Here it is the ordered list of sort-key values from the
// last row of the previous page, which is keyset pagination: it works on
// Firestore (startAfter) and on SQL (a compound WHERE), and unlike an offset it
// does not skip or repeat rows when the underlying data changes between pages.
//
// ── The failure this file guards against ─────────────────────────────────────
//
// A cursor is only meaningful against the exact sort it was produced for. Hand a
// cursor built for `orderBy(occurredAt desc)` to a query ordered by
// `severity asc` and Firestore does not error — it compares the value against
// the wrong field and returns a page from an arbitrary position. The caller sees
// plausible rows and no failure, which in a safety list means silently skipping
// records. So the arity and the field names are both bound into the cursor and
// verified on decode.
// ─────────────────────────────────────────────────────────────────────────────

import type { Cursor, Scalar, Sort } from '@weehs/ports'

interface CursorPayload {
  /** Sort fields, in order, that this cursor was produced for. */
  readonly f: readonly string[]
  /** The last row's values for those fields. */
  readonly v: readonly Scalar[]
}

export class CursorMismatchError extends Error {
  constructor(expected: readonly string[], found: readonly string[]) {
    super(
      `Cursor was produced for sort [${found.join(', ')}] but the query orders by ` +
        `[${expected.join(', ')}]. Paging with it would return rows from the wrong ` +
        `position rather than failing, so it is rejected.`,
    )
    this.name = 'CursorMismatchError'
  }
}

export class CursorMalformedError extends Error {
  constructor(reason: string) {
    super(`Malformed cursor: ${reason}`)
    this.name = 'CursorMalformedError'
  }
}

const toBase64Url = (s: string) =>
  Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const fromBase64Url = (s: string) =>
  Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')

export function encodeCursor(orderBy: readonly Sort[], lastRowValues: readonly Scalar[]): Cursor {
  if (orderBy.length !== lastRowValues.length) {
    throw new CursorMalformedError(
      `cannot encode ${lastRowValues.length} values for ${orderBy.length} sort fields`,
    )
  }
  const payload: CursorPayload = { f: orderBy.map((o) => o.field), v: lastRowValues }
  return toBase64Url(JSON.stringify(payload))
}

/**
 * Decode a cursor, verifying it belongs to this sort.
 *
 * Throws rather than returning null: a bad cursor is a programming error or a
 * tampered request, and silently starting from the beginning would show page one
 * again while the caller believes it advanced.
 */
export function decodeCursor(cursor: Cursor, orderBy: readonly Sort[]): readonly Scalar[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(fromBase64Url(cursor))
  } catch {
    throw new CursorMalformedError('not valid base64url-encoded JSON')
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new CursorMalformedError('payload is not an object')
  }
  const { f, v } = parsed as Partial<CursorPayload>
  if (!Array.isArray(f) || !Array.isArray(v)) {
    throw new CursorMalformedError('payload is missing its field or value list')
  }
  if (f.length !== v.length) {
    throw new CursorMalformedError('field and value lists differ in length')
  }

  const expected = orderBy.map((o) => o.field)
  if (f.length !== expected.length || f.some((field, i) => field !== expected[i])) {
    throw new CursorMismatchError(expected, f as readonly string[])
  }

  return v as readonly Scalar[]
}
