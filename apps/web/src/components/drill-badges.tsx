import {
  DRILL_CADENCE_LABELS,
  DRILL_OUTCOME_LABELS,
  DRILL_SCHEDULE_LABELS,
  DRILL_SCORE_FAIR,
  DRILL_SCORE_GOOD,
  formatDuration,
  type DrillCadence,
  type DrillCadenceState,
  type DrillOutcome,
  type DrillOutcomeReport,
  type DrillSchedule,
  type DrillScheduleState,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Badges for what a drill record has to say: where it stands, whether the
// measurements say it passed, what grade and score the site filed, and whether the
// site has drilled recently enough.
//
// The filed grade and the derived one are rendered by DIFFERENT components on
// purpose. They answer different questions and can contradict each other, and one
// badge that showed whichever was available would hide exactly the case worth
// looking at.
//
// ── Colour is never the only carrier of meaning ──────────────────────────────
//
// Every badge shows the WORD as well as the colour, and the shapes differ too
// (filled dot for a failure, hollow for the rest). Red and amber are
// indistinguishable to a red-green colourblind reader, "the red ones" is how people
// describe this list out loud, and the list is the one that says whether a site has
// ever demonstrated it can get people out of the building. So the state has to
// survive being printed in black and white, screen-read, or looked at by somebody who
// cannot tell the two apart. Same reasoning and same three channels as
// equipment-due-badge.tsx.
// ─────────────────────────────────────────────────────────────────────────────

interface Tone {
  readonly color: string
  readonly filled: boolean
}

const SCHEDULE_TONE: Readonly<Record<DrillScheduleState, Tone>> = {
  overdue: { color: 'var(--color-severity-critical)', filled: true },
  due_soon: { color: 'var(--color-severity-medium)', filled: true },
  scheduled: { color: 'var(--color-ink-muted)', filled: false },
  // Deliberately not grey-and-ignorable: a drill nobody has put a date against is
  // not "not started yet", it is a drill nobody has committed to running.
  unscheduled: { color: 'var(--color-severity-high)', filled: false },
  conducted: { color: 'var(--color-severity-low)', filled: false },
}

const OUTCOME_TONE: Readonly<Record<DrillOutcome, Tone>> = {
  pass: { color: 'var(--color-severity-low)', filled: false },
  fail: { color: 'var(--color-severity-critical)', filled: true },
  not_assessed: { color: 'var(--color-ink-muted)', filled: false },
}

const CADENCE_TONE: Readonly<Record<DrillCadenceState, Tone>> = {
  // The worst state gets the strongest treatment. A site that has never drilled has
  // no evidence its evacuation plan works at all, which is a worse position than
  // being a few days late for the second drill.
  never_drilled: { color: 'var(--color-severity-critical)', filled: true },
  overdue: { color: 'var(--color-severity-critical)', filled: true },
  due_soon: { color: 'var(--color-severity-medium)', filled: true },
  compliant: { color: 'var(--color-severity-low)', filled: false },
}

/**
 * The design system's `chip`, tinted by severity.
 *
 * The tone colours stay as raw severity variables rather than becoming Tailwind
 * palette classes: they were validated as a SET for protanopia and deuteranopia with
 * measured ΔE (see globals.css). The chip's ground is mixed from the same value, so
 * one number still drives the whole pill.
 */
function Pill({ tone, children }: { readonly tone: Tone; readonly children: React.ReactNode }) {
  return (
    <span
      className="chip whitespace-nowrap"
      style={{
        color: tone.color,
        background: `color-mix(in srgb, ${tone.color} 12%, var(--color-clay-surface))`,
      }}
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

/**
 * Where a drill stands, and how many days that is.
 *
 * The number of days is spelled out rather than left to the reader to subtract.
 * "Missed" and "missed 118 days ago" call for different conversations, and the second
 * one is the one that gets a drill booked.
 */
export function ScheduleBadge({ schedule }: { readonly schedule: DrillSchedule }) {
  const days = schedule.daysUntilPlanned
  const detail =
    schedule.state === 'conducted' || schedule.state === 'unscheduled' || days === null
      ? null
      : days < 0
        ? `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ago`
        : days === 0
          ? 'today'
          : `in ${days} ${days === 1 ? 'day' : 'days'}`

  return (
    <Pill tone={SCHEDULE_TONE[schedule.state]}>
      {DRILL_SCHEDULE_LABELS[schedule.state]}
      {detail && ` · ${detail}`}
    </Pill>
  )
}

/**
 * Whether the drill met its criteria.
 *
 * Shows how many criteria failed rather than only that one did. "Failed" and "failed
 * all three" are different findings, and the count is what says whether this was a
 * near miss on the clock or a drill where nothing worked.
 */
export function OutcomeBadge({ outcome }: { readonly outcome: DrillOutcomeReport }) {
  const failures = outcome.failed.length
  return (
    <Pill tone={OUTCOME_TONE[outcome.outcome]}>
      {DRILL_OUTCOME_LABELS[outcome.outcome]}
      {failures > 0 && ` · ${failures} of ${outcome.criteria.length}`}
    </Pill>
  )
}

/**
 * The grade the site FILED, which is a different question from the one above.
 *
 * Two badges saying "Passed" and "Pass" beside each other would be noise, so this one
 * is always prefixed "Filed as": the reader has to be able to tell at a glance which
 * of the two answers they are looking at. Where they disagree — a drill filed as Pass
 * whose measurements failed — the disagreement is the interesting part, and the
 * `disagrees` flag lets the caller mark it without this component having to re-derive
 * the comparison.
 *
 * A record with no filed grade renders nothing at all rather than a grey "unrecorded"
 * pill: every planned drill is ungraded, and a badge on all of them would be a column
 * of noise saying only that the drill has not happened yet — which the schedule badge
 * beside it already says.
 */
export function FiledOutcomeBadge({
  outcome,
  disagrees = false,
}: {
  readonly outcome: string
  readonly disagrees?: boolean | undefined
}) {
  if (outcome.trim() === '') return null
  // Keyed on the literal stored strings, which are the reference's display labels.
  // Anything an org has added to the select falls through to the neutral tone rather
  // than crashing on a missing key — the same reason the rollup is keyed by string.
  const tone: Tone =
    outcome === 'Fail'
      ? { color: 'var(--color-severity-critical)', filled: true }
      : outcome === 'Pass with actions'
        ? { color: 'var(--color-severity-medium)', filled: false }
        : outcome === 'Pass'
          ? { color: 'var(--color-severity-low)', filled: false }
          : { color: 'var(--color-ink-muted)', filled: false }

  return (
    <Pill tone={tone}>
      Filed as {outcome}
      {disagrees && ' · disputed by the measurements'}
    </Pill>
  )
}

/**
 * The protocol score, on the reference's own thresholds.
 *
 * 100 is the only green: a procedural checklist is a list of things that all had to
 * happen, so "we did most of the protocol" is not a pass at anything. Amber from 70,
 * red below — the reference's numbers, kept because they are what its dashboards and
 * any imported history were graded against.
 */
export function ScoreBadge({ score }: { readonly score: number | null }) {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return <span className="text-xs text-ink-600">not scored</span>
  }
  const tone: Tone =
    score >= DRILL_SCORE_GOOD
      ? { color: 'var(--color-severity-low)', filled: false }
      : score >= DRILL_SCORE_FAIR
        ? { color: 'var(--color-severity-medium)', filled: false }
        : { color: 'var(--color-severity-critical)', filled: true }

  return <Pill tone={tone}>{Math.round(score)}% of protocol</Pill>
}

/**
 * Every criterion, with the numbers behind it.
 *
 * Shown in full, including the ones that were not assessed. A list that hid them
 * would make "we could not judge the headcount" and "the headcount was fine" look
 * identical, which is the ambiguity the computed outcome exists to remove.
 */
export function CriteriaList({ outcome }: { readonly outcome: DrillOutcomeReport }) {
  return (
    <ul className="space-y-1.5">
      {outcome.criteria.map((criterion) => (
        <li key={criterion.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <Pill tone={OUTCOME_TONE[criterion.outcome]}>
            {DRILL_OUTCOME_LABELS[criterion.outcome]}
          </Pill>
          <span className="text-sm">{criterion.label}</span>
          <span className="text-xs text-ink-600">{criterion.detail}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * How long since a site last ran this kind of drill, against how long it may leave it.
 *
 * The headroom is stated in days rather than as a next-due date, because that is what
 * the domain computes — see the note on DrillCadence.daysOfHeadroom for why adding
 * days to a date was rejected.
 */
export function CadenceBadge({ cadence }: { readonly cadence: DrillCadence }) {
  const headroom = cadence.daysOfHeadroom

  const detail =
    cadence.state === 'never_drilled'
      ? 'no drill on record'
      : headroom === null
        ? null
        : headroom < 0
          ? `${Math.abs(headroom)} ${Math.abs(headroom) === 1 ? 'day' : 'days'} over`
          : headroom === 0
            ? 'due today'
            : `${headroom} ${headroom === 1 ? 'day' : 'days'} left`

  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <Pill tone={CADENCE_TONE[cadence.state]}>
        {DRILL_CADENCE_LABELS[cadence.state]}
        {detail && ` · ${detail}`}
      </Pill>
      {cadence.lastConductedDate && (
        <span className="font-mono text-[11px] tabular-nums text-ink-600">
          last {cadence.lastConductedDate}
        </span>
      )}
      <span className="text-[11px] text-ink-600">
        every {cadence.intervalDays} days
      </span>
    </div>
  )
}

/**
 * The evacuation time against its target.
 *
 * Both numbers, always. A bare "2m 45s" says nothing about whether that is good, and
 * the target varies by scenario and can be overridden per site — so showing the time
 * without the bar it was measured against would be a number nobody can act on.
 */
export function EvacuationTime({
  seconds,
  target,
}: {
  readonly seconds: number | null
  readonly target: number | null
}) {
  if (seconds === null) {
    return <span className="text-xs text-ink-600">not timed</span>
  }
  const over = target !== null && seconds > target
  return (
    <span className="whitespace-nowrap font-mono text-xs tabular-nums">
      <span style={over ? { color: 'var(--color-severity-critical)' } : undefined}>
        {formatDuration(seconds)}
      </span>
      {target !== null && (
        <span className="text-ink-600"> / {formatDuration(target)}</span>
      )}
    </span>
  )
}
