import {
  CERTIFICATION_STATE_LABELS,
  type CertificationState,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Certification-state badges.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the WORD as well as the colour. Red and amber are
// indistinguishable to a red-green colourblind reader, this list is the one that says
// whether somebody may lawfully do the work they are about to do, and "the red ones"
// is how people describe it out loud — so the state has to survive being printed in
// black and white, screen-read, or looked at by somebody who cannot tell the two
// apart. The dot's fill gives a third channel at no cost.
//
// `unknown` is deliberately not grey-and-ignorable. A certification whose expiry
// nobody recorded is not compliant, it is unaccounted for — the same decision, for
// the same reason, as the equipment badge's `unknown`.
//
// `never_expires` is green but hollow, so it does not read as identical to a
// certificate with a live date on it.
// ─────────────────────────────────────────────────────────────────────────────

const TONE: Readonly<Record<CertificationState, { color: string; filled: boolean }>> = {
  not_recorded: { color: 'var(--color-severity-critical)', filled: true },
  not_certified: { color: 'var(--color-severity-critical)', filled: true },
  expired: { color: 'var(--color-severity-critical)', filled: true },
  expiring: { color: 'var(--color-severity-medium)', filled: true },
  unknown: { color: 'var(--color-severity-high)', filled: false },
  valid: { color: 'var(--color-severity-low)', filled: false },
  never_expires: { color: 'var(--color-severity-low)', filled: false },
}

/**
 * The soft fill behind a badge, mixed from the badge's OWN hue.
 *
 * The severity ramp was validated as a set for protanopia and deuteranopia with
 * measured ΔE, so hand-picking a pastel per state would put a second, unvalidated
 * palette behind the validated one. Deriving the fill from the same colour keeps
 * that guarantee and keeps the chip legible on kraft, which a bare hairline border
 * on a warm surface is not.
 */
const tint = (colour: string): string => `color-mix(in srgb, ${colour} 14%, transparent)`

export function TrainingStateBadge({
  state,
  children,
}: {
  readonly state: CertificationState
  readonly children?: React.ReactNode
}) {
  const tone = TONE[state]
  return (
    <span
      className="chip whitespace-nowrap"
      style={{ color: tone.color, background: tint(tone.color) }}
    >
      <span
        aria-hidden
        className="h-1.5 w-1.5 shrink-0 rounded-full border"
        style={{
          borderColor: 'currentColor',
          background: tone.filled ? 'currentColor' : 'transparent',
        }}
      />
      {children ?? CERTIFICATION_STATE_LABELS[state]}
    </span>
  )
}

/**
 * How long until it expires, spelled out.
 *
 * The number of days is stated rather than left to the reader to subtract. "Expired"
 * and "expired 118 days ago" call for different conversations, and the second one is
 * the one that gets somebody booked onto a course.
 */
export function ExpiryDetail({
  state,
  expiresOn,
  daysUntilExpiry,
}: {
  readonly state: CertificationState
  readonly expiresOn: string | null
  readonly daysUntilExpiry: number | null
}) {
  const days = daysUntilExpiry
  const plural = (n: number) => (n === 1 ? 'day' : 'days')

  const detail =
    state === 'never_expires'
      ? 'does not expire'
      : state === 'not_recorded'
        ? 'no record'
        : state === 'not_certified'
          ? 'never held'
          : days === null
            ? 'expiry not recorded'
            : days < 0
              ? `expired ${Math.abs(days)} ${plural(Math.abs(days))} ago`
              : days === 0
                ? 'expires today'
                : `in ${days} ${plural(days)}`

  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <TrainingStateBadge state={state}>
        {CERTIFICATION_STATE_LABELS[state]}
        {' · '}
        {detail}
      </TrainingStateBadge>
      {expiresOn && (
        <span className="font-mono text-[11px] tabular-nums text-ink-500">{expiresOn}</span>
      )}
    </span>
  )
}
