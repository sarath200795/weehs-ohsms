import {
  DRILL_CADENCE_LABELS,
  DRILL_OUTCOME_LABELS,
  DRILL_SCHEDULE_LABELS,
  formatDuration,
  type DrillCadence,
  type DrillCadenceState,
  type DrillOutcome,
  type DrillOutcomeReport,
  type DrillSchedule,
  type DrillScheduleState,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Badges for the three states a drill has: where it stands, whether it passed,
// and whether the site has drilled recently enough.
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
