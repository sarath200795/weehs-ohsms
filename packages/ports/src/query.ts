// ─────────────────────────────────────────────────────────────────────────────
// A datastore-neutral query description.
//
// The point of this file is that application code never writes a Firestore
// query. The reference implementation had no seam at all — `firebase/firestore`
// was imported directly by module service layers, components and pages — so
// "portable to another database" had nothing to substitute.
//
// The vocabulary here is deliberately the INTERSECTION of what mainstream
// datastores support, not the union. Anything Firestore can do that Postgres
// cannot (or vice versa) is either absent or expressed in a way both can honour.
// Where that costs expressiveness, it costs it once, here, visibly — rather than
// silently coupling a hundred call sites to one vendor.
// ─────────────────────────────────────────────────────────────────────────────

export const OPERATORS = [
  'eq',
  'neq',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'contains', // membership in a stored array
  'startsWith',
] as const
export type Operator = (typeof OPERATORS)[number]

export type Scalar = string | number | boolean | null

export interface Filter {
  readonly field: string
  readonly op: Operator
  readonly value: Scalar | readonly Scalar[]
}

export interface Sort {
  readonly field: string
  readonly direction: 'asc' | 'desc'
}

/**
 * An opaque pagination cursor.
 *
 * Deliberately opaque: Firestore pages by document snapshot, SQL by keyset or
 * offset. Exposing either shape would leak the vendor into callers, so the
 * adapter encodes whatever it needs and callers only pass it back.
 */
export type Cursor = string

export interface QuerySpec {
  readonly where?: readonly Filter[]
  readonly orderBy?: readonly Sort[]
  /**
   * Required. There is no unbounded query in this system: an unbounded read
   * against a multi-tenant collection is both a cost incident and a latency
   * incident waiting for the first large customer.
   */
  readonly limit: number
  readonly cursor?: Cursor
  /** Include soft-deleted records. Defaults to false at the adapter. */
  readonly includeDeleted?: boolean
}

export interface Page<T> {
  readonly rows: readonly T[]
  readonly cursor: Cursor | null
  /**
   * True when the adapter knows more rows exist. Distinct from `cursor !== null`
   * so an adapter that cannot cheaply tell can say so honestly.
   */
  readonly hasMore: boolean
}

// ── Builders ─────────────────────────────────────────────────────────────────
// Small helpers so call sites read as intent rather than object literals.

export const eq = (field: string, value: Scalar): Filter => ({ field, op: 'eq', value })
export const neq = (field: string, value: Scalar): Filter => ({ field, op: 'neq', value })
export const lt = (field: string, value: Scalar): Filter => ({ field, op: 'lt', value })
export const lte = (field: string, value: Scalar): Filter => ({ field, op: 'lte', value })
export const gt = (field: string, value: Scalar): Filter => ({ field, op: 'gt', value })
export const gte = (field: string, value: Scalar): Filter => ({ field, op: 'gte', value })
export const isIn = (field: string, values: readonly Scalar[]): Filter => ({
  field,
  op: 'in',
  value: values,
})
export const contains = (field: string, value: Scalar): Filter => ({
  field,
  op: 'contains',
  value,
})

export const asc = (field: string): Sort => ({ field, direction: 'asc' })
export const desc = (field: string): Sort => ({ field, direction: 'desc' })

/**
 * Firestore caps `in` at 30 values, and most datastores cap it somewhere.
 * Callers that build an `in` from a user's accessible-site list can exceed that,
 * so the limit is named here and chunking is the adapter's job.
 */
export const MAX_IN_VALUES = 30

export function chunkInValues(values: readonly Scalar[]): Scalar[][] {
  const out: Scalar[][] = []
  for (let i = 0; i < values.length; i += MAX_IN_VALUES) {
    out.push(values.slice(i, i + MAX_IN_VALUES) as Scalar[])
  }
  return out
}
