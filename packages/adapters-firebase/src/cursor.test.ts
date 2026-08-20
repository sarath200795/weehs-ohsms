import { describe, expect, it } from 'vitest'
import { asc, desc, type Sort } from '@weehs/ports'
import {
  CursorMalformedError,
  CursorMismatchError,
  decodeCursor,
  encodeCursor,
} from './cursor'

const BY_DATE: Sort[] = [desc('occurredAt')]
const BY_DATE_THEN_ID: Sort[] = [desc('occurredAt'), asc('id')]

describe('cursor round trip', () => {
  it('returns the values it was given', () => {
    const c = encodeCursor(BY_DATE, ['2026-08-17T00:00:00.000Z'])
    expect(decodeCursor(c, BY_DATE)).toEqual(['2026-08-17T00:00:00.000Z'])
  })

  it('handles compound sorts', () => {
    const c = encodeCursor(BY_DATE_THEN_ID, ['2026-08-17T00:00:00.000Z', 'inc_9'])
    expect(decodeCursor(c, BY_DATE_THEN_ID)).toEqual(['2026-08-17T00:00:00.000Z', 'inc_9'])
  })

  it('preserves nulls and numbers rather than stringifying them', () => {
    const sort: Sort[] = [asc('lostDays'), asc('closedAt')]
    const c = encodeCursor(sort, [0, null])
    expect(decodeCursor(c, sort)).toEqual([0, null])
  })

  it('produces a URL-safe token', () => {
    const c = encodeCursor(BY_DATE, ['a/b+c=d'])
    expect(c).not.toMatch(/[+/=]/)
    expect(decodeCursor(c, BY_DATE)).toEqual(['a/b+c=d'])
  })
})

describe('cursor is bound to its sort', () => {
  // Firestore does not error when given a cursor for a different sort — it
  // compares against the wrong field and returns rows from an arbitrary
  // position. In a safety list that means silently skipping records, so the
  // mismatch is caught here instead.
  it('rejects a cursor produced for a different field', () => {
    const c = encodeCursor([desc('occurredAt')], ['x'])
    expect(() => decodeCursor(c, [asc('severity')])).toThrow(CursorMismatchError)
  })

  it('rejects a cursor with the wrong number of sort fields', () => {
    const c = encodeCursor(BY_DATE, ['x'])
    expect(() => decodeCursor(c, BY_DATE_THEN_ID)).toThrow(CursorMismatchError)
  })

  it('rejects a reordered compound sort', () => {
    const c = encodeCursor([desc('occurredAt'), asc('id')], ['x', 'y'])
    expect(() => decodeCursor(c, [asc('id'), desc('occurredAt')])).toThrow(CursorMismatchError)
  })

  it('names both sorts in the error, so the mismatch is diagnosable', () => {
    const c = encodeCursor([desc('occurredAt')], ['x'])
    expect(() => decodeCursor(c, [asc('severity')])).toThrow(/occurredAt[\s\S]*severity|severity[\s\S]*occurredAt/)
  })

  // Direction is deliberately NOT part of the binding: reversing a sort is a
  // legitimate way to page backwards from the same key. Field identity and arity
  // are what make a cursor comparable.
  it('accepts the same field with the direction flipped', () => {
    const c = encodeCursor([desc('occurredAt')], ['x'])
    expect(decodeCursor(c, [asc('occurredAt')])).toEqual(['x'])
  })
})

describe('malformed cursors are rejected loudly', () => {
  // Silently restarting from page one would show the same rows again while the
  // caller believes it advanced.
  it('rejects non-base64 input', () => {
    expect(() => decodeCursor('!!!not base64!!!', BY_DATE)).toThrow(CursorMalformedError)
  })

  it('rejects valid base64 that is not JSON', () => {
    const notJson = Buffer.from('hello', 'utf8').toString('base64url')
    expect(() => decodeCursor(notJson, BY_DATE)).toThrow(CursorMalformedError)
  })

  it('rejects JSON that is not the expected shape', () => {
    const wrong = Buffer.from(JSON.stringify({ nope: true }), 'utf8').toString('base64url')
    expect(() => decodeCursor(wrong, BY_DATE)).toThrow(CursorMalformedError)
  })

  it('rejects a payload whose field and value lists disagree', () => {
    const bad = Buffer.from(JSON.stringify({ f: ['a', 'b'], v: ['x'] }), 'utf8').toString(
      'base64url',
    )
    expect(() => decodeCursor(bad, BY_DATE)).toThrow(CursorMalformedError)
  })

  it('refuses to encode a value count that does not match the sort', () => {
    expect(() => encodeCursor(BY_DATE_THEN_ID, ['only-one'])).toThrow(CursorMalformedError)
  })
})
