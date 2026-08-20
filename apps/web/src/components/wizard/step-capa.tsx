'use client'

import Link from 'next/link'
import { CircleDot, Clock3 } from 'lucide-react'
import type { TrackedAction } from '@weehs/domain'
import { ActionEditor, type CapaDraft } from '../action-editor'

// ─────────────────────────────────────────────────────────────────────────────
// Step 4 — corrective and preventive actions.
//
// No schema fields at all: an action is not a property of an incident, it is a row in
// `/actions` with an origin pointing back here. That is what lets one tracker hold every
// module's outstanding work instead of eleven lists nobody reads together.
//
// Already-raised actions are shown read-only. Their status belongs to whoever owns them
// and is worked in the tracker; a second writer here would be exactly the per-module
// adapter the tracker exists to avoid.
// ─────────────────────────────────────────────────────────────────────────────

export interface StepCapaProps {
  readonly drafts: readonly CapaDraft[]
  readonly onDrafts: (next: readonly CapaDraft[]) => void
  readonly raised: readonly TrackedAction[]
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled: boolean
  /** False before the incident exists, when there is nothing for an action to hang off. */
  readonly incidentExists: boolean
}

export function StepCapa({
  drafts,
  onDrafts,
  raised,
  userOptions,
  disabled,
  incidentExists,
}: StepCapaProps) {
  return (
    <div className="space-y-5">
      {raised.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-widest text-ink-500">
            Already raised
          </h3>
          <ul className="space-y-2">
            {raised.map((action) => (
              <li
                key={action.id}
                className="clay-inset flex flex-wrap items-center gap-3 px-4 py-3"
              >
                <CircleDot
                  size={14}
                  className={action.status === 'done' ? 'text-ink-300' : 'text-brand-600'}
                />
                <span className="flex-1 text-sm text-ink-800">{action.title}</span>
                <span className="chip bg-clay-100 text-ink-600">{action.kind}</span>
                <span className="text-xs text-ink-500">
                  {action.ownerName || 'Unassigned'}
                  {action.dueDate ? ` · due ${action.dueDate}` : ''}
                </span>
                {action.overdue && (
                  <span
                    className="chip bg-red-50 text-xs"
                    style={{ color: 'var(--color-severity-critical)' }}
                  >
                    <Clock3 size={12} /> Overdue
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink-500">
            Status is changed in the{' '}
            <Link
              href={{ pathname: '/actions', query: { source: 'incident' } }}
              className="underline decoration-dotted"
            >
              Action Tracker
            </Link>
            , where the owner works it.
          </p>
        </div>
      )}

      <div>
        <h3 className="mb-2 text-xs font-bold uppercase tracking-widest text-ink-500">
          {raised.length > 0 ? 'Draft more' : 'Drafts'}
        </h3>
        <ActionEditor
          value={drafts}
          onChange={onDrafts}
          userOptions={userOptions}
          disabled={disabled}
        />
      </div>

      {drafts.length > 0 && (
        <p className="text-xs text-ink-500">
          {/* Said plainly, because the difference matters to the person named as owner:
              nobody has been told about a draft. */}
          {incidentExists
            ? 'Drafts become tracker rows when you save. Until then nobody has been assigned anything.'
            : 'Drafts are raised once this incident is filed and has a reference number.'}
        </p>
      )}
    </div>
  )
}
