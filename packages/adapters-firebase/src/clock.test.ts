import { describe, expect, it } from 'vitest'
import { createClock } from './clock'

describe('Clock.today respects the org timezone', () => {
  // These are the cases where a UTC server and an Asia/Kolkata (UTC+5:30) site
  // disagree about the date. Getting this wrong marks actions overdue a day early
  // or lets them run a day late, silently, in the numbers people report upward.

  it('returns the local date, not the UTC date, late in the UTC evening', () => {
    // 2026-08-17T19:00Z is already 2026-08-18 in Kolkata (00:30).
    const clock = createClock(() => Date.parse('2026-08-17T19:00:00.000Z'))
    expect(clock.today('UTC')).toBe('2026-08-17')
    expect(clock.today('Asia/Kolkata')).toBe('2026-08-18')
  })

  it('returns the local date early in the UTC morning', () => {
    // 2026-08-17T02:00Z is 07:30 the same day in Kolkata.
    const clock = createClock(() => Date.parse('2026-08-17T02:00:00.000Z'))
    expect(clock.today('Asia/Kolkata')).toBe('2026-08-17')
  })

  it('handles a timezone behind UTC', () => {
    // 2026-08-17T03:00Z is still 2026-08-16 in New York (23:00).
    const clock = createClock(() => Date.parse('2026-08-17T03:00:00.000Z'))
    expect(clock.today('America/New_York')).toBe('2026-08-16')
  })

  it('pads month and day to two digits', () => {
    const clock = createClock(() => Date.parse('2026-01-05T12:00:00.000Z'))
    expect(clock.today('UTC')).toBe('2026-01-05')
  })

  it('crosses a year boundary correctly', () => {
    const clock = createClock(() => Date.parse('2025-12-31T20:00:00.000Z'))
    expect(clock.today('UTC')).toBe('2025-12-31')
    expect(clock.today('Asia/Kolkata')).toBe('2026-01-01')
  })

  it('now() returns the injected instant', () => {
    const clock = createClock(() => 1_755_000_000_000)
    expect(clock.now()).toBe(1_755_000_000_000)
  })
})
