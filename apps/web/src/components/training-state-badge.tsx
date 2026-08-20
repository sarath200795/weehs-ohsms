import {
  ASSIGNMENT_META,
  CELL_LABEL,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_LEARNER_LABELS,
  SESSION_STATE_LABELS,
  SESSION_STATE_LEARNER_LABELS,
  type AssignmentUrgency,
  type MatrixCellStatus,
  type RequestStatus,
  type SessionState,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Badges for the module's four vocabularies.
//
// FOUR, not one, and that is the whole point of this file. A certification status,
// an assignment's urgency, a request's decision and a sitting's position in its
// window are on different axes; a single badge component over a single union is how
// they got conflated before, and how a session came to be describable as "revoked".
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the WORD as well as the colour. Red and amber are
// indistinguishable to a red-green colourblind reader, this is the list that says
// whether somebody may lawfully do the work they are about to do, and "the red ones"
// is how people describe it out loud — so the state has to survive being printed in
// black and white, screen-read, or looked at by somebody who cannot tell the two
// apart. The dot's fill gives a third channel at no cost.
//
// The reference's own hex colours are NOT used. It shipped raw hexes (#16a34a,
// #d97706, #dc2626, #8a7660) which have no dark-mode counterpart here and were never
// contrast-checked against this surface; the severity ramp was validated as a set for
// protanopia and deuteranopia with measured ΔE, so the tone name maps onto that ramp
// instead. The stored VALUE is identical, which is what parity is about.
// ─────────────────────────────────────────────────────────────────────────────

interface Tone {
  readonly color: string
  readonly filled: boolean
}

const CRITICAL = 'var(--color-severity-critical)'
const MEDIUM = 'var(--color-severity-medium)'
const LOW = 'var(--color-severity-low)'
const NEUTRAL = 'var(--color-ink-500)'

/**
 * `none` is green but HOLLOW, so a certification that cannot lapse does not read as
 * identical to one with a live date on it. `missing` is filled critical rather than
 * grey-and-ignorable: a person with no record against a course is the most important
 * row in the module, and a grey chip is how it gets scrolled past.
 */
const CERT_TONE: Readonly<Record<MatrixCellStatus, Tone>> = {
  missing: { color: CRITICAL, filled: true },
  expired: { color: CRITICAL, filled: true },
  expiring: { color: MEDIUM, filled: true },
  valid: { color: LOW, filled: false },
  none: { color: LOW, filled: false },
}

const ASSIGNMENT_TONE: Readonly<Record<AssignmentUrgency, Tone>> = {
  overdue: { color: CRITICAL, filled: true },
  due_soon: { color: MEDIUM, filled: true },
  open: { color: NEUTRAL, filled: false },
}

const REQUEST_TONE: Readonly<Record<RequestStatus, Tone>> = {
  pending: { color: MEDIUM, filled: true },
  approved: { color: LOW, filled: false },
  declined: { color: CRITICAL, filled: true },
}

const SESSION_TONE: Readonly<Record<SessionState, Tone>> = {
  open: { color: LOW, filled: true },
  upcoming: { color: MEDIUM, filled: false },
  closed: { color: NEUTRAL, filled: false },
}

/**
 * The soft fill behind a badge, mixed from the badge's OWN hue.
 *
 * Deriving the fill from the same colour keeps the validated-palette guarantee and
 * keeps the chip legible on kraft, which a bare hairline border on a warm surface is
 * not.
 */
const tint = (colour: string): string => `color-mix(in srgb, ${colour} 14%, transparent)`

function Chip({ tone, children }: { readonly tone: Tone; readonly children: React.ReactNode }) {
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
      {children}
    </span>
  )
}

/** A certification's status, or a matrix cell's. */
export function TrainingStateBadge({
  state,
  children,
}: {
  readonly state: MatrixCellStatus
  readonly children?: React.ReactNode
}) {
  return <Chip tone={CERT_TONE[state]}>{children ?? CELL_LABEL[state]}</Chip>
}

/** How urgent an OPEN assignment is. Never the stored status. */
export function AssignmentBadge({ urgency }: { readonly urgency: AssignmentUrgency }) {
  return <Chip tone={ASSIGNMENT_TONE[urgency]}>{ASSIGNMENT_META[urgency].label}</Chip>
}

/**
 * A request's decision.
 *
 * `audience` picks which of the two label maps is used for the SAME stored value —
 * an admin is deciding, a learner is waiting, and "Declined" reads as a judgement
 * where "Not this time" reads as a queue.
 */
export function RequestBadge({
  status,
  audience = 'admin',
}: {
  readonly status: RequestStatus
  readonly audience?: 'admin' | 'learner'
}) {
  const labels = audience === 'learner' ? REQUEST_STATUS_LEARNER_LABELS : REQUEST_STATUS_LABELS
  return <Chip tone={REQUEST_TONE[status]}>{labels[status]}</Chip>
}

/** Where a sitting sits against its window. */
export function SessionStateBadge({
  state,
  audience = 'admin',
}: {
  readonly state: SessionState
  readonly audience?: 'admin' | 'learner'
}) {
  const labels = audience === 'learner' ? SESSION_STATE_LEARNER_LABELS : SESSION_STATE_LABELS
  return <Chip tone={SESSION_TONE[state]}>{labels[state]}</Chip>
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
  readonly state: MatrixCellStatus
  readonly expiresOn: string | null
  readonly daysUntilExpiry: number | null
}) {
  const days = daysUntilExpiry
  const plural = (n: number) => (n === 1 ? 'day' : 'days')

  const detail =
    state === 'none'
      ? 'does not expire'
      : state === 'missing'
        ? 'no record'
        : days === null
          ? 'no expiry recorded'
          : days < 0
            ? `expired ${Math.abs(days)} ${plural(Math.abs(days))} ago`
            : days === 0
              ? 'expires today'
              : `in ${days} ${plural(days)}`

  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <TrainingStateBadge state={state}>
        {CELL_LABEL[state]}
        {' · '}
        {detail}
      </TrainingStateBadge>
      {expiresOn && (
        <span className="font-mono text-[11px] tabular-nums text-ink-500">{expiresOn}</span>
      )}
    </span>
  )
}
