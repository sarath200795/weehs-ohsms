import { describe, expect, it } from 'vitest'
import { asc, desc } from '@weehs/ports'
import { sortRows } from './firestore-repository'

interface Row {
  id: string
  occurredAt: string | null
  lostDays?: number
}

const rows: Row[] = [
  { id: 'b', occurredAt: '2026-08-02' },
  { id: 'a', occurredAt: '2026-08-03' },
  { id: 'c', occurredAt: '2026-08-01' },
]

describe('sortRows — merging fan-out results', () => {
  // Firestore sorts each chunk, but the merged list arrives ordered by chunk. Not
  // re-sorting produces a list that LOOKS sorted and is not, which is the failure
  // mode hardest to catch in review.
  it('sorts descending', () => {
    expect(sortRows(rows, [desc('occurredAt')]).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  it('sorts ascending', () => {
    expect(sortRows(rows, [asc('occurredAt')]).map((r) => r.id)).toEqual(['c', 'b', 'a'])
  })

  it('breaks ties with the second sort key', () => {
    const tied: Row[] = [
      { id: 'y', occurredAt: '2026-08-01' },
      { id: 'x', occurredAt: '2026-08-01' },
    ]
    expect(sortRows(tied, [desc('occurredAt'), asc('id')]).map((r) => r.id)).toEqual(['x', 'y'])
  })

  it('compares numbers numerically, not lexically', () => {
    // String comparison would order 10 before 9.
    const nums: Row[] = [
      { id: 'a', occurredAt: null, lostDays: 9 },
      { id: 'b', occurredAt: null, lostDays: 10 },
      { id: 'c', occurredAt: null, lostDays: 2 },
    ]
    expect(sortRows(nums, [asc('lostDays')]).map((r) => r.id)).toEqual(['c', 'a', 'b'])
  })

  it('sorts nulls first ascending, matching Firestore’s ordering', () => {
    const withNull: Row[] = [
      { id: 'a', occurredAt: '2026-08-01' },
      { id: 'n', occurredAt: null },
    ]
    expect(sortRows(withNull, [asc('occurredAt')]).map((r) => r.id)).toEqual(['n', 'a'])
  })

  it('treats a missing field like null rather than throwing', () => {
    const partial = [{ id: 'a', occurredAt: '2026-08-01' }, { id: 'm' }] as Row[]
    expect(sortRows(partial, [asc('occurredAt')]).map((r) => r.id)).toEqual(['m', 'a'])
  })

  it('returns a copy, leaving the input untouched', () => {
    const original = [...rows]
    sortRows(rows, [desc('occurredAt')])
    expect(rows).toEqual(original)
  })

  it('is a no-op copy with no sort keys', () => {
    expect(sortRows(rows, []).map((r) => r.id)).toEqual(['b', 'a', 'c'])
  })
})
