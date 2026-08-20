import { DUE_LEVEL_LABELS, type DueEntry, type DueLevel } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Due-state badges.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the WORD as well as the colour. Red and amber are
// indistinguishable to a red-green colourblind reader, this list is the one that
// says whether the fire cover at a site is legal, and "the red ones" is how people
// describe it out loud — so the state has to survive being printed in black and
// white, screen-read, or looked at by someone who cannot tell the two apart.
//
// The shapes differ too (filled dot for overdue, hollow for the rest), which gives
// a third channel at no cost.
// ─────────────────────────────────────────────────────────────────────────────

const TONE: Readonly<Record<DueLevel, { color: string; filled: boolean }>> = {
  overdue: { color: 'var(--color-severity-critical)', filled: true },
  due_soon: { color: 'var(--color-severity-medium)', filled: true },
  ok: { color: 'var(--color-severity-low)', filled: false },
  // Deliberately not grey-and-ignorable: an asset with no service date recorded
  // is not compliant, it is unaccounted for.
  unknown: { color: 'var(--color-severity-high)', filled: false },
}

export function DueBadge({
  level,
  children,
}: {
  readonly level: DueLevel
  readonly children?: React.ReactNode
}) {
  const tone = TONE[level]
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium"
      style={{ color: tone.color, borderColor: tone.color }}
    >
      <span
        aria-hidden
        className="h-1.5 w-1.5 rounded-full border"
        style={{
          borderColor: 'currentColor',
          background: tone.filled ? 'currentColor' : 'transparent',
        }}
      />
      {children ?? DUE_LEVEL_LABELS[level]}
    </span>
  )
}

/**
 * One service clock: what it is, when it is due, and how late.
 *
 * The number of days is spelled out rather than left to the reader to subtract.
 * "Overdue" and "overdue by 118 days" call for different conversations, and the
 * second one is the one that gets a contractor booked.
 */
export function DueClock({ entry }: { readonly entry: DueEntry }) {
  const days = entry.daysUntil

  const detail =
    days === null
      ? 'no date recorded'
      : days < 0
        ? `overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`
        : days === 0
          ? 'due today'
          : `in ${days} ${days === 1 ? 'day' : 'days'}`

  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="text-xs text-[var(--color-ink-muted)]">{entry.label}</span>
      <DueBadge level={entry.level}>
        {DUE_LEVEL_LABELS[entry.level]}
        {' · '}
        {detail}
      </DueBadge>
      {entry.date && <span className="font-mono text-[11px] tabular-nums">{entry.date}</span>}
    </div>
  )
}
