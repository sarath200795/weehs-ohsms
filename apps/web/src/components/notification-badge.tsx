import type { NotificationStatus } from '@weehs/domain'

/**
 * The statutory notification clock.
 *
 * Shown prominently because missing the window is a prosecution rather than a
 * paperwork failure. The word carries the state; colour only reinforces it.
 */
export function NotificationBadge({ status }: { status: NotificationStatus }) {
  if (status.state === 'not_reportable') return null

  if (status.state === 'notified') {
    return (
      <span className="text-xs" style={{ color: 'var(--color-severity-low)' }}>
        Authority notified
      </span>
    )
  }

  const overdue = status.state === 'overdue'
  const colour = overdue
    ? 'var(--color-severity-critical)'
    : (status.daysRemaining ?? 0) <= 2
      ? 'var(--color-severity-high)'
      : 'var(--color-severity-medium)'

  return (
    <span className="text-xs" style={{ color: colour }}>
      {overdue
        ? `Notification overdue by ${Math.abs(status.daysRemaining ?? 0)} ${Math.abs(status.daysRemaining ?? 0) === 1 ? 'day' : 'days'}`
        : status.daysRemaining === null
          ? 'Notification due — occurrence date unreadable'
          : `Notify authority within ${status.daysRemaining} ${status.daysRemaining === 1 ? 'day' : 'days'}`}
      {status.deadline && (
        <span className="text-[var(--color-ink-muted)]"> · by {status.deadline}</span>
      )}
    </span>
  )
}
