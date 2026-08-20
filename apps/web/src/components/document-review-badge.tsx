import {
  DOCUMENT_REVIEW_LABELS,
  DOCUMENT_STATUS_LABELS,
  type AcknowledgementState,
  type DocumentReviewState,
  type DocumentReviewStatus,
  type DocumentStatus,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Badges for the document register.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the WORD as well as the colour. Red and amber are
// indistinguishable to a red-green colourblind reader, this list is the one that
// says whether a site is working to current instructions, and "the red ones" is
// how people describe it out loud — so the state has to survive being printed in
// black and white, screen-read, or looked at by somebody who cannot tell the two
// apart. The shapes differ too (filled dot for a finding, hollow otherwise),
// which gives a third channel at no cost.
//
// Same construction as equipment-due-badge.tsx. Duplicated rather than shared
// because the two vocabularies are different — DueLevel has four values, this has
// six — and a generic badge parameterised over both would take a label map, a rank
// map and a tone map as props, which is more surface than the markup it saves.
// ─────────────────────────────────────────────────────────────────────────────

const TONE: Readonly<Record<DocumentReviewState, { color: string; filled: boolean }>> = {
  overdue: { color: 'var(--color-severity-critical)', filled: true },
  due_soon: { color: 'var(--color-severity-medium)', filled: true },
  // Deliberately not grey-and-ignorable: an in-force document with no review date
  // is not compliant, it is unaccounted for. It is a finding, so it is filled.
  not_scheduled: { color: 'var(--color-severity-high)', filled: true },
  current: { color: 'var(--color-severity-low)', filled: false },
  not_yet_effective: { color: 'var(--color-ink-muted)', filled: false },
  not_in_force: { color: 'var(--color-ink-muted)', filled: false },
}

/**
 * The soft fill behind a badge, mixed from the badge's OWN hue.
 *
 * The severity ramp was validated as a set for protanopia and deuteranopia with
 * measured ΔE, so a hand-picked pastel per state would be a second, unvalidated
 * palette sitting behind the validated one. Deriving the fill from the same colour
 * keeps that guarantee and keeps the chip legible on kraft, which a bare border on
 * a warm surface is not.
 */
const tint = (colour: string): string => `color-mix(in srgb, ${colour} 14%, transparent)`

export function ReviewBadge({
  state,
  children,
}: {
  readonly state: DocumentReviewState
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
      {children ?? DOCUMENT_REVIEW_LABELS[state]}
    </span>
  )
}

/**
 * The review clock in full: what state, against which date, and how late.
 *
 * The number of days is spelled out rather than left to the reader to subtract.
 * "Overdue" and "overdue by 118 days" call for different conversations, and the
 * second one is the one that gets a review meeting booked.
 *
 * `basis` is shown when the clock is the EXPIRY rather than the review date,
 * because those mean different things to whoever picks it up: an overdue review is
 * paperwork, an expired permit means the work should have stopped.
 */
export function ReviewClock({ review }: { readonly review: DocumentReviewStatus }) {
  const days = review.daysUntil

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
      <ReviewBadge state={review.state}>
        {DOCUMENT_REVIEW_LABELS[review.state]}
        {review.state !== 'not_in_force' && review.state !== 'not_yet_effective' && (
          <>
            {' · '}
            {detail}
          </>
        )}
      </ReviewBadge>
      {review.date && (
        <span className="font-mono text-[11px] tabular-nums text-ink-500">
          {review.date}
          {review.basis === 'expiry' && ' (expiry)'}
        </span>
      )}
    </div>
  )
}

/**
 * Where a document sits in its lifecycle.
 *
 * `published` is the only stage that carries weight, so it is the only one given a
 * colour. Colouring the rest would make a register of drafts look like a register
 * of problems.
 */
export function StatusPill({ status }: { readonly status: DocumentStatus }) {
  const color =
    status === 'published'
      ? 'var(--color-severity-low)'
      : status === 'superseded'
        ? 'var(--color-ink-muted)'
        : 'var(--color-severity-medium)'

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium" style={{ color }}>
      <span
        aria-hidden
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: 'currentColor' }}
      />
      {/* The dot is decorative; the word carries the meaning. */}
      {DOCUMENT_STATUS_LABELS[status] ?? status}
    </span>
  )
}

/**
 * How much of the required audience has read this version.
 *
 * ── "No audience set" is not the same as "everybody has read it" ──────────────
 *
 * A document nobody was asked to read shows as having no audience, never as 100%.
 * Coverage is null in that case by design — see AcknowledgementState — and
 * rendering it as complete would be a compliance claim drawn from an empty set.
 */
export function AcknowledgementPill({ state }: { readonly state: AcknowledgementState }) {
  if (!state.hasAudience) {
    return <span className="text-xs text-ink-500">No audience set</span>
  }

  const read = state.acknowledged.length
  const total = state.required.length
  const color = state.complete
    ? 'var(--color-severity-low)'
    : read === 0
      ? 'var(--color-severity-high)'
      : 'var(--color-severity-medium)'

  return (
    <span className="text-xs font-medium" style={{ color }}>
      <span className="tabular-nums">
        {read}/{total}
      </span>{' '}
      read
      {!state.complete && (
        <span className="font-normal text-ink-500">
          {' · '}
          {state.outstanding.length} outstanding
        </span>
      )}
    </span>
  )
}
