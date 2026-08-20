import { describe, expect, it } from 'vitest'
import { MAX_IN_VALUES, chunkInValues, eq, isIn } from './query'

describe('chunkInValues', () => {
  // A Region Admin over a large region can easily hold more accessible sites
  // than a datastore allows in one `in` clause. Silently truncating there would
  // hide records from someone entitled to see them, which in a safety system
  // means an open action nobody is shown.
  it('returns nothing for an empty list', () => {
    expect(chunkInValues([])).toEqual([])
  })

  it('keeps a short list in one chunk', () => {
    expect(chunkInValues(['a', 'b', 'c'])).toEqual([['a', 'b', 'c']])
  })

  it('splits exactly at the limit', () => {
    const values = Array.from({ length: MAX_IN_VALUES }, (_, i) => `s${i}`)
    expect(chunkInValues(values)).toHaveLength(1)
  })

  it('splits one past the limit into two chunks', () => {
    const values = Array.from({ length: MAX_IN_VALUES + 1 }, (_, i) => `s${i}`)
    const chunks = chunkInValues(values)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toHaveLength(MAX_IN_VALUES)
    expect(chunks[1]).toHaveLength(1)
  })

  it('loses no values and preserves order', () => {
    const values = Array.from({ length: 97 }, (_, i) => i)
    const flat = chunkInValues(values).flat()
    expect(flat).toEqual(values)
  })
})

describe('filter builders', () => {
  it('build the neutral shape', () => {
    expect(eq('status', 'open')).toEqual({ field: 'status', op: 'eq', value: 'open' })
    expect(isIn('siteId', ['a', 'b'])).toEqual({ field: 'siteId', op: 'in', value: ['a', 'b'] })
  })
})
