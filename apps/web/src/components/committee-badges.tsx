import { AlertTriangle, Landmark, ShieldCheck } from 'lucide-react'
import {
  MEETING_DUE_LEVEL_LABELS,
  MEETING_FREQUENCY_LABELS,
  type CadenceState,
  type MeetingDueLevel,
  type QuorumAssessment,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Badges for the two verdicts this module produces: is the committee meeting often
// enough, and was a given meeting valid.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge carries the WORD as well as the colour, and the dot's fill gives a third
// channel at no cost. Red and amber are indistinguishable to a red-green colourblind
// reader; this is the list that says whether an organization is consulting its workforce
// at all, so the state has to survive being printed in black and white or read aloud.
// Same reasoning, and deliberately the same visual language, as equipment-due-badge.tsx.
// ─────────────────────────────────────────────────────────────────────────────

const CADENCE_TONE: Readonly<Record<MeetingDueLevel, { color: string; filled: boolean }>> = {
  overdue: { color: 'var(--color-severity-critical)', filled: true },
  due_soon: { color: 'var(--color-severity-medium)', filled: true },
  ok: { color: 'var(--color-severity-low)', filled: false },
  // Deliberately not grey-and-ignorable. A committee whose cadence cannot be measured is
  // not compliant, it is unaccounted for — which is why MEETING_DUE_LEVEL_RANK sorts it
  // above a committee with a date in the future.
  unknown: { color: 'var(--color-severity-high)', filled: false },
  // The one level that IS grey, because it is a statement about the committee rather than
  // about its punctuality: a dissolved committee cannot be late.
  not_required: { color: 'var(--color-ink-muted)', filled: false },
}

/**
 * The design system's `chip`, tinted by severity.
 *
 * The tone colours stay as raw severity variables rather than becoming Tailwind
 * palette classes: they were validated as a SET for protanopia and deuteranopia with
 * measured ΔE (see globals.css). The chip's ground is mixed from the same value, so
 * one number drives the whole badge and the pair cannot drift apart.
 */
function Chip({
  color,
  filled,
  children,
}: {
  readonly color: string
  readonly filled: boolean
  readonly children: React.ReactNode
}) {
  return (
    <span
      className="chip whitespace-nowrap"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 12%, var(--color-clay-surface))`,
      }}
    >
      <span
        aria-hidden
        className="h-1.5 w-1.5 shrink-0 rounded-full border"
        style={{ borderColor: 'currentColor', background: filled ? 'currentColor' : 'transparent' }}
      />
      {children}
    </span>
  )
}

export function CadenceBadge({
  level,
  children,
}: {
  readonly level: MeetingDueLevel
  readonly children?: React.ReactNode
}) {
  const tone = CADENCE_TONE[level]
  return (
    <Chip color={tone.color} filled={tone.filled}>
      {children ?? MEETING_DUE_LEVEL_LABELS[level]}
    </Chip>
  )
}

/**
 * The cadence in full: how often it must meet, when it last validly did, and how late.
 *
 * The number of days is spelled out rather than left to the reader to subtract.
 * "Overdue" and "overdue by 118 days" call for different conversations, and the second
 * one is the one that gets a meeting into diaries.
 *
 * It also says which date the clock is running from, because "overdue since the
 * committee was constituted" and "overdue since the last meeting" are different
 * situations: the first means it has never met at all.
 */
export function CadenceDetail({ cadence }: { readonly cadence: CadenceState }) {
  const remaining = cadence.daysRemaining

  const detail =
    remaining === null
      ? 'nothing to measure from'
      : remaining < 0
        ? `overdue by ${Math.abs(remaining)} ${Math.abs(remaining) === 1 ? 'day' : 'days'}`
        : remaining === 0
          ? 'due today'
          : `${remaining} ${remaining === 1 ? 'day' : 'days'} left`

  const from =
    cadence.reference === 'last_quorate_meeting'
      ? 'since the last quorate meeting'
      : cadence.reference === 'constituted'
        ? 'since it was constituted — it has never held a valid meeting'
        : null

  return (
    <div className="space-y-1">
      <CadenceBadge level={cadence.level}>
        {MEETING_DUE_LEVEL_LABELS[cadence.level]}
        {cadence.level !== 'not_required' && cadence.level !== 'unknown' ? ` · ${detail}` : ''}
      </CadenceBadge>
      {from && cadence.referenceDate && (
        <p className="text-xs text-ink-600">
          <span className="font-mono tabular-nums">{cadence.referenceDate}</span> — {from}
        </p>
      )}
      {cadence.level === 'unknown' && (
        <p className="text-xs text-ink-600">
          No quorate meeting and no constitution date, so nothing can be measured. This is not
          the same as being on schedule.
        </p>
      )}
    </div>
  )
}

/**
 * "Statutory".
 *
 * Shared between the register and the committee's own page because it is not
 * decoration: a statutory committee is held to a legal floor on composition and sorts
 * ahead of a voluntary one at the same cadence level. Two copies of it would be two
 * chances to describe the same legal status differently.
 */
export function StatutoryChip() {
  return (
    <span
      className="chip"
      style={{
        color: 'var(--color-severity-high)',
        background: 'color-mix(in srgb, var(--color-severity-high) 12%, var(--color-clay-surface))',
      }}
    >
      <Landmark size={12} aria-hidden />
      Statutory
    </span>
  )
}

export function FrequencyLabel({ frequency }: { readonly frequency: string }) {
  const known = MEETING_FREQUENCY_LABELS[frequency as keyof typeof MEETING_FREQUENCY_LABELS]
  return <span>{known ?? frequency}</span>
}

/**
 * Was this meeting valid?
 *
 * ── Why the shortfalls are spelled out and not summarised ─────────────────────
 *
 * "Not quorate" tells a secretary nothing they can act on. "Three of six members
 * attended; four are needed" and "no worker representative attended" lead to two
 * completely different fixes — invite one more person, or invite the right person — and
 * only the second one is the failure that matters legally. So every unmet condition is
 * listed, in the domain's own words, rather than collapsed into a badge.
 */
export function QuorumBadge({ quorum }: { readonly quorum: QuorumAssessment }) {
  const color = quorum.met ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'

  return (
    <Chip color={color} filled={quorum.met}>
      {quorum.met ? 'Quorate' : 'Not quorate'}
      {' · '}
      {quorum.present}/{quorum.required}
    </Chip>
  )
}

export function QuorumDetail({ quorum }: { readonly quorum: QuorumAssessment }) {
  return (
    <div className="space-y-1.5">
      <QuorumBadge quorum={quorum} />
      <p className="text-xs text-ink-600">
        {quorum.presentBySide.management} management, {quorum.presentBySide.worker} worker
        {quorum.presentBySide.worker === 1 ? '' : 's'}
        {quorum.guestsPresent > 0 && `, ${quorum.guestsPresent} guest${quorum.guestsPresent === 1 ? '' : 's'}`}
        {' · roster of '}
        {quorum.rosterSize}
      </p>
      {quorum.shortfalls.length > 0 && (
        <ul className="space-y-1 text-xs text-ink-600">
          {quorum.shortfalls.map((shortfall) => (
            <li key={shortfall.code} className="flex gap-1.5">
              <span aria-hidden style={{ color: 'var(--color-severity-critical)' }}>
                ·
              </span>
              <span>{shortfall.message}</span>
            </li>
          ))}
        </ul>
      )}
      {!quorum.met && (
        <p className="text-xs" style={{ color: 'var(--color-severity-high)' }}>
          This meeting does not count towards the required cadence.
        </p>
      )}
    </div>
  )
}

/**
 * Composition findings.
 *
 * Rendered as findings rather than as form errors, because that is what they are: a
 * statutory committee is assembled a member at a time and the write path deliberately
 * does not refuse an incomplete one. Showing the breach is the honest state — "this
 * committee is not lawfully constituted" is exactly what a compliance list should say
 * out loud.
 */
export function CompositionFindings({
  problems,
  statutory,
}: {
  readonly problems: readonly { readonly message: string }[]
  readonly statutory: boolean
}) {
  if (problems.length === 0) {
    return (
      <p
        className="inline-flex items-center gap-1.5 text-xs"
        style={{ color: 'var(--color-severity-low)' }}
      >
        <ShieldCheck size={14} aria-hidden />
        Composition meets the {statutory ? 'statutory' : 'configured'} rule.
      </p>
    )
  }

  return (
    /* The severity edge is a left border on a clay-inset panel rather than a full
       outline: a recessed well already reads as a distinct region, so the colour is
       spent only where it carries the finding's weight. */
    <div
      className="clay-inset p-3"
      style={{ borderLeft: '3px solid var(--color-severity-high)' }}
      role="note"
    >
      <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-900">
        <AlertTriangle size={14} className="shrink-0 text-[var(--color-severity-high)]" aria-hidden />
        {statutory
          ? 'Not lawfully constituted'
          : `${problems.length} composition ${problems.length === 1 ? 'problem' : 'problems'}`}
      </p>
      <ul className="mt-1.5 space-y-1 text-xs text-ink-600">
        {problems.map((problem) => (
          <li key={problem.message}>{problem.message}</li>
        ))}
      </ul>
    </div>
  )
}
