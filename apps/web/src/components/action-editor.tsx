'use client'

import { ListChecks, Plus, Trash2 } from 'lucide-react'
import { ACTION_KINDS, type ActionKind } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Corrective and preventive actions, drafted on the incident and raised into the tracker.
//
// ── Why these are drafts and not rows on the incident ────────────────────────
//
// The reference stored `capa` as an array on the incident document, and addressed each
// action by its index in that array — the bug documented at the top of
// packages/domain/src/action.ts. Here an action is a row in `/actions` with its own id and
// an `origin` pointing back at the incident, so it appears in one tracker beside every
// other module's work.
//
// What that costs: an action cannot be created until the incident it belongs to has an id.
// So rows drafted here are held in the wizard's state and raised on save — before the
// incident exists on `/incidents/new`, immediately on an incident being edited. A draft
// that has not been raised yet is labelled as such rather than shown as though it were
// already assigned to somebody, because "Priya owns this, due Friday" is a claim about
// another person's workload.
//
// ── Why raised actions are read-only here ────────────────────────────────────
//
// Once raised, an action's status belongs to whoever owns it, and the Action Tracker is
// where it is worked. Offering an edit here would be a second writer with its own
// opinions about status — the per-module adapters the tracker was built to delete.
// ─────────────────────────────────────────────────────────────────────────────

/** An action drafted in the wizard but not yet written to the tracker. */
export interface CapaDraft {
  readonly key: string
  readonly kind: ActionKind
  readonly title: string
  readonly description: string
  readonly ownerUid: string
  readonly ownerName: string
  readonly dueDate: string
}

export interface ActionEditorProps {
  readonly value: readonly CapaDraft[]
  readonly onChange: (next: readonly CapaDraft[]) => void
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled?: boolean | undefined
}

const KIND_LABEL: Readonly<Record<ActionKind, string>> = {
  corrective: 'Corrective',
  preventive: 'Preventive',
}

let sequence = 0
/** A key for React only. The real, stable id is minted by newAction when the row is raised. */
const nextKey = (): string => `draft_${(sequence += 1)}`

export function newCapaDraft(): CapaDraft {
  return {
    key: nextKey(),
    kind: 'corrective',
    title: '',
    description: '',
    ownerUid: '',
    ownerName: '',
    dueDate: '',
  }
}

export function ActionEditor({
  value,
  onChange,
  userOptions,
  disabled = false,
}: ActionEditorProps) {
  const patch = (key: string, change: Partial<CapaDraft>) =>
    onChange(value.map((row) => (row.key === key ? { ...row, ...change } : row)))

  const remove = (key: string) => onChange(value.filter((row) => row.key !== key))

  return (
    <div className="space-y-3">
      {value.length === 0 && (
        <div className="clay-inset flex flex-col items-center gap-2 px-4 py-8 text-center text-ink-400">
          <ListChecks size={26} />
          <p className="text-sm">No actions drafted yet.</p>
          <p className="max-w-sm text-xs">
            An investigation that finds a cause and raises nothing has documented the problem and
            not fixed it.
          </p>
        </div>
      )}

      {value.map((row, index) => (
        <div key={row.key} className="clay-inset space-y-2 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="grid h-6 w-6 place-items-center rounded-full bg-brand-600 text-xs font-bold text-white">
                {index + 1}
              </span>
              <div className="flex gap-1 rounded-xl bg-white/60 p-0.5">
                {ACTION_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    disabled={disabled}
                    onClick={() => patch(row.key, { kind })}
                    className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                      row.kind === kind ? 'bg-brand-600 text-white' : 'text-ink-500'
                    }`}
                  >
                    {KIND_LABEL[kind]}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() => remove(row.key)}
              className="rounded-xl p-2 text-ink-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
              aria-label={`Remove action ${index + 1}`}
            >
              <Trash2 size={15} />
            </button>
          </div>

          <input
            className="input"
            placeholder="What needs doing — one line"
            value={row.title}
            disabled={disabled}
            maxLength={160}
            onChange={(e) => patch(row.key, { title: e.target.value })}
            aria-label="Action title"
          />
          <textarea
            className="input min-h-[64px] resize-y"
            placeholder="Any detail the owner needs to act on it without asking."
            value={row.description}
            disabled={disabled}
            maxLength={1000}
            onChange={(e) => patch(row.key, { description: e.target.value })}
            aria-label="Action detail"
          />

          <div className="grid gap-2 sm:grid-cols-2">
            <select
              className="input"
              value={row.ownerUid}
              disabled={disabled}
              onChange={(e) => {
                const picked = userOptions.find((o) => o.value === e.target.value)
                // Both are stored: the uid is what "my actions" filters on, the name is
                // what still reads correctly after that person leaves the organisation.
                patch(row.key, {
                  ownerUid: e.target.value,
                  ownerName: picked?.label ?? '',
                })
              }}
              aria-label="Action owner"
            >
              <option value="">Owner — unassigned</option>
              {userOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <input
              type="date"
              className="input"
              value={row.dueDate}
              disabled={disabled}
              onChange={(e) => patch(row.key, { dueDate: e.target.value })}
              aria-label="Due date"
            />
          </div>
        </div>
      ))}

      <button
        type="button"
        className="btn-soft px-3 py-1.5 text-xs"
        disabled={disabled}
        onClick={() => onChange([...value, newCapaDraft()])}
      >
        <Plus size={14} /> Draft an action
      </button>
    </div>
  )
}
