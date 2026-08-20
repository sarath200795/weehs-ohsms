// ─────────────────────────────────────────────────────────────────────────────
// QuerySpec → a Firestore-shaped plan.
//
// Kept as a PURE function returning a plan, rather than reaching straight for a
// Firestore query builder. Two reasons, both about being able to test it:
//
//   · Every rule below — the soft-delete default, the in-chunking, the
//     startsWith desugaring, the inequality/orderBy constraint — is a place where
//     a wrong answer is silent rather than loud. A plan can be asserted against
//     in a unit test with no emulator, so these are checked on every run rather
//     than only when someone happens to page a large collection.
//   · A second adapter (SQL, say) can reuse the validation and only re-implement
//     the application step.
// ─────────────────────────────────────────────────────────────────────────────

import {
  MAX_IN_VALUES,
  chunkInValues,
  type Filter,
  type QuerySpec,
  type Scalar,
  type Sort,
} from '@weehs/ports'
import { decodeCursor } from './cursor'

export interface PlannedFilter {
  readonly field: string
  readonly op: '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'array-contains'
  readonly value: Scalar | readonly Scalar[]
}

export interface QueryPlan {
  readonly filters: readonly PlannedFilter[]
  readonly orderBy: readonly Sort[]
  readonly limit: number
  readonly startAfter: readonly Scalar[] | null
  /**
   * Present when an `in` exceeded the datastore's cap and the query must be run
   * once per chunk and merged. Non-null means `filters` is a template and the
   * caller substitutes each chunk into `fanOut.field`.
   */
  readonly fanOut: { readonly field: string; readonly chunks: readonly Scalar[][] } | null
}

export class QueryTranslationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QueryTranslationError'
  }
}

const OP_MAP = {
  eq: '==',
  neq: '!=',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  in: 'in',
  contains: 'array-contains',
} as const

const INEQUALITY_OPS = new Set(['<', '<=', '>', '>=', '!='])

export function translate(spec: QuerySpec): QueryPlan {
  if (!Number.isInteger(spec.limit) || spec.limit <= 0) {
    throw new QueryTranslationError(`limit must be a positive integer, got ${spec.limit}`)
  }

  const filters: PlannedFilter[] = []
  let fanOut: QueryPlan['fanOut'] = null

  for (const f of spec.where ?? []) {
    filters.push(...planFilter(f))

    if (f.op === 'in') {
      const values = f.value as readonly Scalar[]
      if (!Array.isArray(values)) {
        throw new QueryTranslationError(`'in' on ${f.field} requires an array of values`)
      }
      if (values.length === 0) {
        // Firestore rejects an empty `in`, and an empty accessible-site list is a
        // real case (a newly provisioned admin with no sites yet). Signalling it
        // as an explicit empty fan-out lets the caller return no rows rather than
        // throwing at the SDK boundary.
        fanOut = { field: f.field, chunks: [] }
      } else if (values.length > MAX_IN_VALUES) {
        fanOut = { field: f.field, chunks: chunkInValues(values) }
      }
    }
  }

  // Soft delete is excluded unless explicitly requested. Defaulting the other way
  // would mean every list in the app has to remember the filter, and the one that
  // forgets shows deleted records as live.
  if (!spec.includeDeleted) {
    filters.push({ field: 'deletedAt', op: '==', value: null })
  }

  const orderBy = spec.orderBy ?? []
  validateInequalityOrdering(filters, orderBy)

  const startAfter = spec.cursor ? decodeCursor(spec.cursor, orderBy) : null
  if (spec.cursor && orderBy.length === 0) {
    throw new QueryTranslationError(
      'a cursor is meaningless without an orderBy: paging would return an arbitrary window',
    )
  }

  return { filters, orderBy, limit: spec.limit, startAfter, fanOut }
}

function planFilter(f: Filter): PlannedFilter[] {
  if (f.op === 'startsWith') {
    if (typeof f.value !== 'string') {
      throw new QueryTranslationError(`'startsWith' on ${f.field} requires a string`)
    }
    // Firestore has no prefix operator. The standard desugaring is a range over
    // the code-point successor of the last character. `￿` is the usual
    // shortcut and is wrong for a prefix ending in a high character, so the
    // successor is computed properly.
    // An empty prefix matches everything, so it contributes no filter at all.
    //
    // Desugaring it like any other prefix produces `>= '' AND < '\u0000'`, a range
    // that contains only the empty string itself — so a cleared search box would
    // return nothing instead of every row. There is no upper bound to express here,
    // which is exactly why the filter has to be dropped rather than computed.
    if (f.value === '') return []

    return [
      { field: f.field, op: '>=', value: f.value },
      { field: f.field, op: '<', value: successor(f.value) },
    ]
  }

  const op = OP_MAP[f.op]
  if (!op) throw new QueryTranslationError(`unsupported operator: ${f.op}`)
  return [{ field: f.field, op, value: f.value }]
}

/** The smallest string strictly greater than `s` under code-point ordering. */
function successor(s: string): string {
  // Never called with an empty string: planFilter drops an empty prefix before it gets
  // here, because "the smallest string greater than nothing" has no useful answer —
  // the previous one, U+0000, produced an empty range.
  if (s.length === 0) throw new QueryTranslationError('successor of an empty prefix')
  const codePoints = Array.from(s)
  const last = codePoints[codePoints.length - 1] as string
  const next = String.fromCodePoint((last.codePointAt(0) as number) + 1)
  return [...codePoints.slice(0, -1), next].join('')
}

/**
 * Firestore requires the first orderBy to be the inequality-filtered field.
 *
 * Getting this wrong produces a FAILED_PRECONDITION at runtime, typically only
 * once real data exists and only on the code path that happens to combine them —
 * so it is checked here, where a unit test catches it.
 */
function validateInequalityOrdering(
  filters: readonly PlannedFilter[],
  orderBy: readonly Sort[],
): void {
  const inequalityFields = [
    ...new Set(filters.filter((f) => INEQUALITY_OPS.has(f.op)).map((f) => f.field)),
  ]
  if (inequalityFields.length === 0) return

  if (inequalityFields.length > 1) {
    throw new QueryTranslationError(
      `inequality filters on multiple fields (${inequalityFields.join(', ')}) are not ` +
        `supported by Firestore; filter on one and narrow the rest in application code`,
    )
  }

  const field = inequalityFields[0] as string
  if (orderBy.length === 0) return

  if (orderBy[0]?.field !== field) {
    throw new QueryTranslationError(
      `an inequality filter on '${field}' requires it to be the first orderBy, but the ` +
        `query orders by '${orderBy[0]?.field}' first`,
    )
  }
}
