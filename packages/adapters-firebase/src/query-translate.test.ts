import { describe, expect, it } from 'vitest'
import { MAX_IN_VALUES, asc, contains, desc, eq, gte, isIn, type QuerySpec } from '@weehs/ports'
import { encodeCursor } from './cursor'
import { QueryTranslationError, translate } from './query-translate'

const spec = (over: Partial<QuerySpec> = {}): QuerySpec => ({ limit: 25, ...over })

describe('soft delete is excluded by default', () => {
  // Defaulting the other way would make every list in the app responsible for
  // remembering the filter, and the one that forgets shows deleted records as
  // live — in a safety register, a closed-and-deleted incident reappearing as open.
  it('adds deletedAt == null when not asked otherwise', () => {
    const plan = translate(spec())
    expect(plan.filters).toEqual([{ field: 'deletedAt', op: '==', value: null }])
  })

  it('omits the filter when includeDeleted is set', () => {
    const plan = translate(spec({ includeDeleted: true }))
    expect(plan.filters).toEqual([])
  })

  it('appends it alongside caller filters', () => {
    const plan = translate(spec({ where: [eq('status', 'open')] }))
    expect(plan.filters).toEqual([
      { field: 'status', op: '==', value: 'open' },
      { field: 'deletedAt', op: '==', value: null },
    ])
  })
})

describe('operator mapping', () => {
  it('maps the neutral operators to Firestore ones', () => {
    const plan = translate(
      spec({
        where: [eq('a', 1), gte('b', 2), contains('c', 'x'), isIn('d', ['p', 'q'])],
        includeDeleted: true,
      }),
    )
    expect(plan.filters).toEqual([
      { field: 'a', op: '==', value: 1 },
      { field: 'b', op: '>=', value: 2 },
      { field: 'c', op: 'array-contains', value: 'x' },
      { field: 'd', op: 'in', value: ['p', 'q'] },
    ])
  })
})

describe('startsWith desugaring', () => {
  // Firestore has no prefix operator, so it becomes a half-open range.
  it('becomes a >= / < range', () => {
    const plan = translate(
      spec({ where: [{ field: 'serialNo', op: 'startsWith', value: 'EXT-2026' }], includeDeleted: true }),
    )
    expect(plan.filters).toEqual([
      { field: 'serialNo', op: '>=', value: 'EXT-2026' },
      { field: 'serialNo', op: '<', value: 'EXT-2027' },
    ])
  })

  it('computes the true code-point successor rather than appending a sentinel', () => {
    // The common shortcut is `prefix + '￿'`, which fails for a prefix ending
    // in a high code point. Incrementing the last character is correct.
    const plan = translate(
      spec({ where: [{ field: 'name', op: 'startsWith', value: 'aZ' }], includeDeleted: true }),
    )
    expect(plan.filters[1]?.value).toBe('a[')
  })

  it('rejects a non-string prefix', () => {
    expect(() =>
      translate(spec({ where: [{ field: 'n', op: 'startsWith', value: 5 }] })),
    ).toThrow(QueryTranslationError)
  })
})

describe('in-clause fan-out', () => {
  // A Region Admin over a large region holds more accessible sites than Firestore
  // accepts in one `in`. Truncating would hide records from someone entitled to
  // see them — an open action nobody is shown.
  it('does not fan out at or below the cap', () => {
    const values = Array.from({ length: MAX_IN_VALUES }, (_, i) => `s${i}`)
    expect(translate(spec({ where: [isIn('siteId', values)] })).fanOut).toBeNull()
  })

  it('fans out above the cap, losing no values', () => {
    const values = Array.from({ length: MAX_IN_VALUES + 5 }, (_, i) => `s${i}`)
    const plan = translate(spec({ where: [isIn('siteId', values)] }))
    expect(plan.fanOut?.field).toBe('siteId')
    expect(plan.fanOut?.chunks.flat()).toEqual(values)
  })

  it('signals an empty in-clause as an empty fan-out rather than throwing', () => {
    // Firestore rejects an empty `in`. An admin provisioned with no sites yet is a
    // real case, and the right answer is no rows, not a 500.
    const plan = translate(spec({ where: [isIn('siteId', [])] }))
    expect(plan.fanOut).toEqual({ field: 'siteId', chunks: [] })
  })

  it('rejects a non-array in-value', () => {
    expect(() =>
      translate(spec({ where: [{ field: 'siteId', op: 'in', value: 'not-an-array' }] })),
    ).toThrow(QueryTranslationError)
  })
})

describe('inequality and orderBy constraints', () => {
  // Violating these produces a FAILED_PRECONDITION at runtime, typically only
  // once real data exists and only on the path that combines them.
  it('accepts an inequality that leads the sort', () => {
    expect(() =>
      translate(spec({ where: [gte('occurredAt', 'x')], orderBy: [desc('occurredAt')] })),
    ).not.toThrow()
  })

  it('rejects an inequality that does not lead the sort', () => {
    expect(() =>
      translate(spec({ where: [gte('occurredAt', 'x')], orderBy: [asc('severity')] })),
    ).toThrow(/first orderBy/)
  })

  it('rejects inequalities on two different fields', () => {
    expect(() =>
      translate(spec({ where: [gte('a', 1), gte('b', 2)], orderBy: [asc('a')] })),
    ).toThrow(/multiple fields/)
  })

  it('allows an inequality with no sort at all', () => {
    expect(() => translate(spec({ where: [gte('a', 1)] }))).not.toThrow()
  })

  it('treats a startsWith range as one inequality field, not two', () => {
    expect(() =>
      translate(
        spec({ where: [{ field: 'serialNo', op: 'startsWith', value: 'E' }], orderBy: [asc('serialNo')] }),
      ),
    ).not.toThrow()
  })
})

describe('limit', () => {
  it('rejects a missing or nonsensical limit', () => {
    expect(() => translate({ limit: 0 })).toThrow(QueryTranslationError)
    expect(() => translate({ limit: -1 })).toThrow(QueryTranslationError)
    expect(() => translate({ limit: 1.5 })).toThrow(QueryTranslationError)
  })
})

describe('cursor handling', () => {
  it('decodes a matching cursor into startAfter values', () => {
    const orderBy = [desc('occurredAt')]
    const cursor = encodeCursor(orderBy, ['2026-08-17T00:00:00.000Z'])
    const plan = translate(spec({ orderBy, cursor }))
    expect(plan.startAfter).toEqual(['2026-08-17T00:00:00.000Z'])
  })

  it('rejects a cursor with no orderBy — the window would be arbitrary', () => {
    const cursor = encodeCursor([desc('occurredAt')], ['x'])
    expect(() => translate(spec({ cursor }))).toThrow()
  })

  it('leaves startAfter null when no cursor is given', () => {
    expect(translate(spec({ orderBy: [desc('occurredAt')] })).startAfter).toBeNull()
  })
})

describe('an empty prefix', () => {
  it('contributes no filter, so a cleared search box matches everything', () => {
    // The bug this replaces: desugaring an empty prefix like any other produced
    // `>= '' AND < '\u0000'`, a range containing only the empty string. A search box
    // whose input had been cleared returned nothing instead of every row.
    const plan = translate(spec({ where: [{ field: 'name', op: 'startsWith', value: '' }] }))

    expect(plan.filters).toEqual([{ field: 'deletedAt', op: '==', value: null }])
  })

  it('still desugars a one-character prefix into a range', () => {
    const plan = translate(
      spec({ where: [{ field: 'name', op: 'startsWith', value: 'a' }], includeDeleted: true }),
    )

    expect(plan.filters).toEqual([
      { field: 'name', op: '>=', value: 'a' },
      { field: 'name', op: '<', value: 'b' },
    ])
  })
})
