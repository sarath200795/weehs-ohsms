'use client'

import { Building2, Trash2, User, UserPlus } from 'lucide-react'
import { formatPeople, parsePeople, type IncidentPerson } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// A list of people, edited as rows and stored as text.
//
// Carried across from the reference's PersonEditor, which backs both the affected
// personnel on an incident and the investigation team. Two lists, one editor: they ask
// the same questions and a second component would be a second place for them to drift.
//
// ── Why the value crossing this boundary is a string ─────────────────────────
//
// The schema engine has no repeating-group type, deliberately — every field is something
// a query, a rule or a statutory report can name, and a list of people is none of those.
// So the rows are serialised to one line per person by `formatPeople` and stored in an
// ordinary textarea field. See the header of IncidentPerson in packages/domain for why
// legible-at-rest was chosen over convenient-to-parse.
//
// The consequence worth stating: parse then format is lossless for anything this editor
// produced, and forgiving for anything typed by hand before it existed. A line that does
// not use the separator is still somebody's name, and refusing to read it would delete a
// person from the record on the next save.
// ─────────────────────────────────────────────────────────────────────────────

export interface PersonEditorProps {
  /** The stored text. Owned by the caller; this component holds no state of its own. */
  readonly value: string
  readonly onChange: (next: string) => void
  /** Org members, so an internal colleague is picked rather than typed. */
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  /** Whether to ask what part each person played. Off for a simple list of those involved. */
  readonly askRole?: boolean | undefined
  readonly rolePlaceholder?: string | undefined
  readonly disabled?: boolean | undefined
  readonly emptyHint?: string | undefined
}

export function PersonEditor({
  value,
  onChange,
  userOptions,
  askRole = true,
  rolePlaceholder = 'Role',
  disabled = false,
  emptyHint = 'Nobody added yet.',
}: PersonEditorProps) {
  const rows = parsePeople(value)

  const commit = (next: readonly IncidentPerson[]) => onChange(formatPeople(next))

  const patch = (index: number, change: Partial<IncidentPerson>) =>
    commit(rows.map((row, i) => (i === index ? { ...row, ...change } : row)))

  const remove = (index: number) => commit(rows.filter((_, i) => i !== index))

  // A blank row is appended to the PARSED list, which drops it again on the way out —
  // `formatPeople` refuses rows with no name. So an empty row exists only while it is
  // being filled in, and an abandoned one never reaches the record.
  const add = (name: string) => commit([...rows, { name, role: '', organisation: '' }])

  return (
    <div className="space-y-3">
      {rows.length === 0 && (
        <p className="clay-inset px-4 py-3 text-sm text-ink-400">{emptyHint}</p>
      )}

      {rows.map((row, index) => (
        <div key={index} className="clay-inset space-y-2 p-3">
          <div className="flex items-start gap-2">
            <div className="grid flex-1 gap-2 sm:grid-cols-2">
              <input
                className="input"
                placeholder="Full name"
                value={row.name}
                disabled={disabled}
                onChange={(e) => patch(index, { name: e.target.value })}
                aria-label="Full name"
              />
              {askRole && (
                <input
                  className="input"
                  placeholder={rolePlaceholder}
                  value={row.role}
                  disabled={disabled}
                  onChange={(e) => patch(index, { role: e.target.value })}
                  aria-label="Role"
                />
              )}
              <input
                className="input sm:col-span-2"
                placeholder="Employer or department"
                value={row.organisation}
                disabled={disabled}
                onChange={(e) => patch(index, { organisation: e.target.value })}
                aria-label="Employer or department"
              />
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() => remove(index)}
              className="mt-1 rounded-xl p-2 text-ink-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
              aria-label={`Remove ${row.name || 'this person'}`}
            >
              <Trash2 size={15} />
            </button>
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-soft px-3 py-1.5 text-xs"
          disabled={disabled}
          onClick={() => add('')}
        >
          <UserPlus size={14} /> Add someone
        </button>

        {/* Picking a colleague fills the name rather than storing their uid. The stored
            value has to stay readable years later, and a uid belonging to a member who
            has since left the org resolves to nothing. */}
        {userOptions.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-ink-500">
            <User size={14} className="text-ink-400" />
            <span className="sr-only">Add a colleague</span>
            <select
              className="input w-auto py-1.5 text-xs"
              value=""
              disabled={disabled}
              onChange={(e) => {
                const picked = userOptions.find((o) => o.value === e.target.value)
                if (picked) add(picked.label)
              }}
            >
              <option value="">Add a colleague…</option>
              {userOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <span className="flex items-center gap-1 text-xs text-ink-400">
          <Building2 size={13} /> External parties: type the name and their employer.
        </span>
      </div>
    </div>
  )
}
