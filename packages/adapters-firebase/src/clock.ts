// ─────────────────────────────────────────────────────────────────────────────
// The Clock port.
//
// ── Why `today` takes a timezone ─────────────────────────────────────────────
//
// "Overdue" is the most consequential derived value in the system: it drives
// escalation, the tracker's red rows, and the compliance percentages. It is
// computed by comparing a due DATE against today's DATE, so which day "today"
// is decides whether an action is late.
//
// A server in UTC serving a site in Asia/Kolkata (UTC+5:30) disagrees with that
// site about the current date for five and a half hours out of every twenty-four.
// An action due today would show as overdue from 18:30 local the day before, and
// one due yesterday would still show as on time until 05:30. So the org's
// reporting timezone is passed explicitly and there is no zero-argument variant
// to reach for by mistake.
// ─────────────────────────────────────────────────────────────────────────────

import type { Clock } from '@weehs/ports'

export function createClock(source: () => number = Date.now): Clock {
  return {
    now: source,

    today(timeZone: string): string {
      // `en-CA` yields YYYY-MM-DD, which is the format used for CalendarDate
      // throughout the domain. Building it from parts avoids a dependency and
      // avoids the locale surprises of toLocaleDateString with a custom format.
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date(source()))

      const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
      return `${get('year')}-${get('month')}-${get('day')}`
    },
  }
}
