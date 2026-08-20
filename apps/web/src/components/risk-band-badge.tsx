import type { ReviewState, RiskBand, RiskScore } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Risk band badges.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the BAND NAME as text. The colour is redundant reinforcement
// and nothing more, which is what makes the register readable to the roughly one
// man in twelve with a red-green deficiency, in a printed black-and-white copy
// pinned to a noticeboard, and to a screen reader.
//
// This is not a box-ticking accessibility note for a safety module. Red and orange
// at small sizes are the pair most often confused, and they are precisely the pair
// that separates "High" from "Critical" — the boundary that decides whether work
// stops. A badge that says only "amber-ish square" is a badge that gets misread by
// the person deciding.
//
// The score is shown alongside the word for the same reason: 20 and Critical say
// the same thing twice, and the number is what someone recalculating the matrix by
// hand needs.
// ─────────────────────────────────────────────────────────────────────────────

const BAND_COLOR: Readonly<Record<RiskBand, string>> = {
  Low: 'var(--color-severity-low)',
  Medium: 'var(--color-severity-medium)',
  High: 'var(--color-severity-high)',
  Critical: 'var(--color-severity-critical)',
}

/**
 * A short, non-colour cue that survives a monochrome print.
 *
 * Deliberately not an emoji: emoji render inconsistently, are announced verbosely
 * by screen readers, and the character is decorative here — the word beside it is
 * the meaning.
 */
const BAND_MARK: Readonly<Record<RiskBand, string>> = {
  Low: '○',
  Medium: '◔',
  High: '◕',
  Critical: '●',
}

export function RiskBandBadge({
  score,
  label,
}: {
  readonly score: RiskScore | null
  /** Which side of the matrix this is — "Before controls" / "After controls". */
  readonly label?: string
}) {
  // A record whose ratings do not form a valid score gets an explicit "not rated"
  // rather than a default band. Rendering it as Low would be a risk judgement the
  // data does not support.
  if (!score) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-ink-muted)]">
        <span aria-hidden>—</span>
        Not rated
        {label && <span className="sr-only"> ({label})</span>}
      </span>
    )
  }

  const color = BAND_COLOR[score.band]

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium"
      style={{ color, borderColor: color }}
    >
      <span aria-hidden>{BAND_MARK[score.band]}</span>
      <span>{score.band}</span>
      <span className="font-mono text-[10px] opacity-80">
        {score.likelihood}×{score.severity}={score.score}
      </span>
      {label && <span className="sr-only"> ({label})</span>}
    </span>
  )
}

/**
 * Inherent and residual, side by side.
 *
 * Shown as a pair because neither number means much alone: Critical→Medium is a
 * controlled hazard and Medium→Medium is an uncontrolled one, and a register that
 * showed only the residual band would make them look identical.
 */
export function RiskBandPair({
  inherent,
  residual,
  reduction,
}: {
  readonly inherent: RiskScore | null
  readonly residual: RiskScore | null
  readonly reduction: number | null
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <RiskBandBadge score={inherent} label="before controls" />
      <span aria-hidden className="text-[var(--color-ink-muted)]">
        →
      </span>
      <RiskBandBadge score={residual} label="after controls" />
      {reduction !== null && (
        <span className="text-[10px] text-[var(--color-ink-muted)]">
          {reduction === 0
            ? // Worth naming rather than showing "0". Equal scores are a legitimate
              // answer — the controls in place do not measurably reduce this risk —
              // and it is the row a committee should look at hardest.
              'no reduction'
            : `−${reduction}`}
        </span>
      )}
    </span>
  )
}

const REVIEW_LABEL: Readonly<Record<ReviewState, string>> = {
  not_scheduled: 'No review set',
  overdue: 'Review overdue',
  due_soon: 'Review due',
  scheduled: 'In date',
}

const REVIEW_COLOR: Readonly<Record<ReviewState, string>> = {
  not_scheduled: 'var(--color-ink-muted)',
  overdue: 'var(--color-severity-critical)',
  due_soon: 'var(--color-severity-medium)',
  scheduled: 'var(--color-severity-low)',
}

/**
 * Review status — computed from the site's local date on every render, never read
 * from a stored flag. See `reviewState` in packages/domain/src/risk.ts.
 */
export function ReviewPill({
  state,
  dueDate,
  inDays,
}: {
  readonly state: ReviewState
  readonly dueDate: string | null
  readonly inDays: number | null
}) {
  const detail =
    state === 'not_scheduled'
      ? null
      : state === 'overdue' && inDays !== null
        ? `${Math.abs(inDays)}d late`
        : inDays !== null
          ? `in ${inDays}d`
          : null

  return (
    <span
      className="inline-flex flex-col gap-0.5 text-xs"
      style={{ color: REVIEW_COLOR[state] }}
    >
      {/* The word carries the state; the colour repeats it. */}
      <span className="font-medium">{REVIEW_LABEL[state]}</span>
      {(dueDate || detail) && (
        <span className="font-mono text-[10px] text-[var(--color-ink-muted)]">
          {dueDate ?? ''}
          {dueDate && detail ? ' · ' : ''}
          {detail ?? ''}
        </span>
      )}
    </span>
  )
}
