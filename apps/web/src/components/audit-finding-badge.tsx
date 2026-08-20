'use client'

import {
  FINDING_STATE_LABELS,
  FINDING_TYPE_LABELS,
  isFindingType,
  type FindingState,
  type ResponseStatus,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// The badges on a finding.
//
// ── Colour never carries meaning on its own ──────────────────────────────────
//
// Every badge here states its meaning in words. A red-green colourblind reader
// cannot distinguish "major nonconformity" from "conforming" by hue, and this is
// the list that decides whether an organisation's certificate is at risk. Same
// rule as DUE_LEVEL_LABELS in equipment.ts, and the reason it exists.
//
// The reference implementation carried four separate colour maps for finding type
// — one in InternalAudit.jsx, one in FindingsRegister.jsx, one in CapaRegister.jsx
// and one derived inline — and they disagreed: `OFI` was amber in one and blue in
// another. One map, here.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Type colours.
 *
 * A conformity is deliberately given the "low severity" colour rather than a
 * neutral grey: recording that a clause was met is a positive result and reads as
 * one. An unrecognised type falls through to muted with the raw value shown,
 * because a finding whose type nothing recognises is a finding whose grade cannot
 * be established — and quietly styling it as conforming would be the reassuring
 * answer this codebase avoids.
 */
const TYPE_COLOUR: Readonly<Record<string, string>> = {
  conformity: 'var(--color-severity-low)',
  opportunity_for_improvement: 'var(--color-ink-muted)',
  observation: 'var(--color-severity-medium)',
  minor_nc: 'var(--color-severity-high)',
  major_nc: 'var(--color-severity-critical)',
}

/**
 * The soft fill behind a badge, mixed from the badge's OWN hue.
 *
 * The severity ramp was validated as a set for protanopia and deuteranopia with
 * measured ΔE, so hand-picking a pastel per grade would put a second, unvalidated
 * palette behind the validated one. Deriving the fill from the same colour keeps
 * that guarantee and keeps the chip legible on kraft, which a bare hairline border
 * on a warm surface is not.
 */
const tint = (colour: string): string => `color-mix(in srgb, ${colour} 14%, transparent)`

export function FindingTypeBadge({ type }: { readonly type: string }) {
  const colour = TYPE_COLOUR[type] ?? 'var(--color-ink-muted)'
  const label = isFindingType(type) ? FINDING_TYPE_LABELS[type] : `Unrecognised type “${type}”`

  return (
    <span
      className="chip px-2.5 py-0.5 text-[11px]"
      style={{ color: colour, background: tint(colour) }}
    >
      {label}
    </span>
  )
}

export function SeverityBadge({ severity }: { readonly severity: string }) {
  const colour =
    severity === 'critical'
      ? 'var(--color-severity-critical)'
      : severity === 'high'
        ? 'var(--color-severity-high)'
        : severity === 'medium'
          ? 'var(--color-severity-medium)'
          : 'var(--color-severity-low)'

  if (severity === '') return null

  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] font-medium"
      style={{ color: colour }}
    >
      <span
        aria-hidden
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: 'currentColor' }}
      />
      {/* The dot is decorative; the word carries the meaning. */}
      {severity} severity
    </span>
  )
}

export function FindingStateBadge({ state }: { readonly state: FindingState | null }) {
  // Null means the finding needs no corrective action at all. Rendering "open"
  // for it is how a dashboard reports forty outstanding items when three are
  // outstanding, so nothing is rendered.
  if (state === null) return null

  const colour =
    state === 'verified'
      ? 'var(--color-severity-low)'
      : state === 'responded'
        ? 'var(--color-severity-medium)'
        : 'var(--color-severity-high)'

  return (
    <span className="text-[11px] font-medium" style={{ color: colour }}>
      {FINDING_STATE_LABELS[state]}
    </span>
  )
}

/**
 * How the response deadline is going.
 *
 * `unknown` is shown, not hidden. It means the date the finding was raised cannot
 * be read, so nobody knows whether the deadline has passed — and a blank there
 * reads as "nothing to worry about", which is the opposite of what is true.
 */
export function ResponseDueBadge({ status }: { readonly status: ResponseStatus }) {
  if (status.state === 'not_required') return null

  if (status.state === 'answered') {
    return (
      <span className="text-[11px] text-ink-500">
        Answered{status.allowedDays !== null && ` · ${status.allowedDays}-day window`}
      </span>
    )
  }

  if (status.state === 'unknown') {
    return (
      <span className="text-[11px] font-medium" style={{ color: 'var(--color-severity-high)' }}>
        Deadline unknown — the date this was raised cannot be read
      </span>
    )
  }

  const colour =
    status.state === 'overdue'
      ? 'var(--color-severity-critical)'
      : status.state === 'due_today'
        ? 'var(--color-severity-medium)'
        : 'var(--color-severity-low)'

  const days = Math.abs(status.daysRemaining ?? 0)
  const label =
    status.state === 'overdue'
      ? `Response overdue by ${days} ${days === 1 ? 'day' : 'days'}`
      : status.state === 'due_today'
        ? 'Response due today'
        : `${days} ${days === 1 ? 'day' : 'days'} to respond`

  return (
    <span className="text-[11px] font-medium" style={{ color: colour }}>
      {label}
      {status.allowedDays !== null && (
        <span className="font-normal text-ink-500"> · {status.allowedDays}-day window</span>
      )}
    </span>
  )
}
