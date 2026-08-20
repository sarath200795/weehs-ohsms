'use client'

import { useActionState, useMemo, useState } from 'react'
import {
  ASSIGNMENT_GROUP_MODES,
  ASSIGNMENT_GROUP_MODE_LABELS,
  DEFAULT_ASSIGNMENT_GROUP_MODE,
  groupLabelFor,
  type AssignmentGroupMode,
  type TrainingCourse,
} from '@weehs/domain'
import { AlertTriangle, CalendarPlus, Check, CheckCircle2 } from 'lucide-react'
import { EMPTY_TRAINING_FORM_STATE, type TrainingFormState } from '@/app/training/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// "Assign training" — the LMS chase.
//
// ── Why the target list is resolved here and posted ──────────────────────────
//
// Working out who is "everyone at site X" needs the roster and the site register,
// both of which this component already has open in order to show the live "N
// employees will be assigned" preview. Re-deriving the same rule on the server would
// be a second implementation of it, and the two would eventually disagree about who
// is in a group — which is the kind of disagreement nobody notices until somebody's
// mandatory training was never assigned. The server still refuses anybody who is not
// an active member, so posting the list widens nothing.
//
// ── Why this is hand-built rather than a SchemaForm ──────────────────────────
//
// The group picker is one field whose LABEL and whose OPTIONS both change with
// another field's value — "Department *", then "Site *" — and whose value is not
// stored raw but rendered into `groupLabel`. Our schema engine has `visibleWhen` but
// no dependent option source, so this is the one training surface where per-field
// markup earns its place. Every stored value it produces is still the vocabulary from
// packages/domain/src/schemas/training.ts.
//
// ── The one group mode that cannot be targeted ───────────────────────────────
//
// 'department' is in the vocabulary because the reference stores it, and it is
// offered here so the value stays reachable. But `Member` in
// packages/domain/src/membership.ts carries no department field, so there is nothing
// to populate the picker from and nothing to match against. Choosing it says so
// rather than showing an empty dropdown that looks broken.
// ─────────────────────────────────────────────────────────────────────────────

export interface AssignableEmployee {
  readonly uid: string
  readonly name: string
  readonly email: string
  readonly siteId: string
  readonly region: string
  readonly entity: string
}

export interface TrainingAssignFormProps {
  readonly action: (prev: TrainingFormState, form: FormData) => Promise<TrainingFormState>
  readonly courses: readonly TrainingCourse[]
  readonly roster: readonly AssignableEmployee[]
  readonly sites: ReadonlyArray<{ readonly siteId: string; readonly name: string }>
  /** Today at the org, so the due date cannot be set in the past. */
  readonly today: string
}

export function TrainingAssignForm({
  action,
  courses,
  roster,
  sites,
  today,
}: TrainingAssignFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_TRAINING_FORM_STATE)
  const [mode, setMode] = useState<AssignmentGroupMode>(DEFAULT_ASSIGNMENT_GROUP_MODE)
  const [groupValue, setGroupValue] = useState('')
  const [picked, setPicked] = useState<readonly string[]>([])

  const entities = useMemo(
    () => [...new Set(roster.map((e) => e.entity).filter(Boolean))].sort(),
    [roster],
  )
  const regions = useMemo(
    () => [...new Set(roster.map((e) => e.region).filter(Boolean))].sort(),
    [roster],
  )

  const targets = useMemo(() => {
    if (mode === 'people') return roster.filter((e) => picked.includes(e.uid))
    if (!groupValue) return []
    if (mode === 'site') return roster.filter((e) => e.siteId === groupValue)
    if (mode === 'entity') return roster.filter((e) => e.entity === groupValue)
    if (mode === 'region') return roster.filter((e) => e.region === groupValue)
    // 'department' — see the header. No source to match against.
    return []
  }, [mode, groupValue, picked, roster])

  const siteName = sites.find((s) => s.siteId === groupValue)?.name ?? ''
  const label = groupLabelFor(mode, groupValue, siteName)

  const groupOptions =
    mode === 'site'
      ? sites.map((s) => ({ value: s.siteId, label: s.name }))
      : mode === 'entity'
        ? entities.map((v) => ({ value: v, label: v }))
        : mode === 'region'
          ? regions.map((v) => ({ value: v, label: v }))
          : []

  return (
    <form action={formAction} className="card space-y-4 p-5" noValidate>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <CalendarPlus size={16} strokeWidth={1.75} className="text-ink-500" aria-hidden />
        Assign training
      </h2>

      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{
            borderLeftColor: state.ok
              ? 'var(--color-severity-low)'
              : 'var(--color-severity-critical)',
          }}
        >
          {state.ok ? (
            <CheckCircle2 size={16} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
          ) : (
            <AlertTriangle size={16} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
          )}
          <div>{state.message}</div>
        </div>
      )}

      <ErrorList state={state} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Course" htmlFor="a-course" required>
          <select
            id="a-course"
            name="courseId"
            className="input"
            defaultValue=""
            disabled={pending}
          >
            <option value="">Select course…</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Assign to" htmlFor="a-mode" required>
          <select
            id="a-mode"
            name="groupMode"
            className="input"
            value={mode}
            disabled={pending}
            onChange={(e) => {
              setMode(e.target.value as AssignmentGroupMode)
              // Clearing on a mode change is not cosmetic: a site id left behind
              // while the mode says "region" would be stored as "Region: site-a".
              setGroupValue('')
            }}
          >
            {ASSIGNMENT_GROUP_MODES.map((m) => (
              <option key={m} value={m}>
                {ASSIGNMENT_GROUP_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </Field>

        {mode !== 'people' && (
          <Field
            label={
              mode === 'department'
                ? 'Department'
                : mode === 'site'
                  ? 'Site'
                  : mode === 'entity'
                    ? 'Entity'
                    : 'Region'
            }
            htmlFor="a-group"
            required
          >
            <select
              id="a-group"
              name="groupValue"
              className="input"
              value={groupValue}
              disabled={pending || mode === 'department'}
              onChange={(e) => setGroupValue(e.target.value)}
            >
              <option value="">Select…</option>
              {groupOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        )}

        <Field label="Due date" htmlFor="a-due" required>
          <input
            id="a-due"
            name="dueDate"
            type="date"
            min={today}
            className="input"
            disabled={pending}
          />
        </Field>
      </div>

      {/* The site name travels with the id so the campaign reads as
          "Site: Milton Keynes" rather than "Site: site-a". */}
      <input type="hidden" name="groupValueLabel" value={siteName} />

      {mode === 'people' ? (
        <ChipPicker roster={roster} picked={picked} onToggle={(uid) =>
          setPicked((p) => (p.includes(uid) ? p.filter((x) => x !== uid) : [...p, uid]))
        } />
      ) : mode === 'department' ? (
        <p className="clay-inset p-3 text-sm text-ink-700">
          Departments are not recorded against members in this platform, so there is nothing to
          match a department against. The value is kept in the vocabulary because the reference
          stores it — pick a site, an entity, a region, or the individual employees instead.
        </p>
      ) : (
        <p className="clay-inset p-3 text-sm text-ink-700">
          {groupValue ? (
            <>
              <b>{targets.length}</b> employee{targets.length === 1 ? '' : 's'} in <b>{label}</b>{' '}
              will be assigned — anyone who already has this course open is skipped.
            </>
          ) : (
            'Pick a group to see how many employees it covers.'
          )}
        </p>
      )}

      {targets.map((t) => (
        <input key={t.uid} type="hidden" name="targets" value={t.uid} />
      ))}

      <div className="flex justify-end">
        <button type="submit" disabled={pending} className="btn-primary text-sm">
          <CalendarPlus size={15} strokeWidth={2} aria-hidden />
          {pending
            ? 'Assigning…'
            : `Assign to ${targets.length || '…'} employee${targets.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </form>
  )
}

const MAX_CHIPS = 60

function ChipPicker({
  roster,
  picked,
  onToggle,
}: {
  readonly roster: readonly AssignableEmployee[]
  readonly picked: readonly string[]
  readonly onToggle: (uid: string) => void
}) {
  const [search, setSearch] = useState('')

  const { shown, hidden } = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matches = q
      ? roster.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(q))
      : roster
    const selected = roster.filter((u) => picked.includes(u.uid))
    const rest = matches.filter((u) => !picked.includes(u.uid))
    const capped = rest.slice(0, Math.max(0, MAX_CHIPS - selected.length))
    return { shown: [...selected, ...capped], hidden: Math.max(0, rest.length - capped.length) }
  }, [roster, search, picked])

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-ink-500">
          Employees <span className="text-[var(--color-severity-critical)]">*</span> (
          {picked.length} selected)
        </span>
        {roster.length > 6 && (
          <input
            className="input !w-52 !py-1.5 !text-xs"
            placeholder="Search employees…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search employees"
          />
        )}
      </div>
      <div className="clay-inset flex max-h-40 flex-wrap gap-2 overflow-y-auto p-2.5">
        {shown.map((u) => {
          const selected = picked.includes(u.uid)
          return (
            <button
              key={u.uid}
              type="button"
              aria-pressed={selected}
              onClick={() => onToggle(u.uid)}
              className={`chip transition ${selected ? 'bg-brand-500 text-white' : 'text-ink-600'}`}
            >
              {selected && <Check size={12} strokeWidth={2.5} aria-hidden />}
              {u.name}
            </button>
          )
        })}
        {shown.length === 0 && (
          <span className="px-1 text-xs italic text-ink-500">No employees match.</span>
        )}
        {hidden > 0 && (
          <span className="px-1 py-1 text-xs italic text-ink-500">
            +{hidden} more — refine the search to narrow.
          </span>
        )}
      </div>
    </div>
  )
}

function Field({
  label,
  htmlFor,
  required,
  children,
}: {
  readonly label: string
  readonly htmlFor: string
  readonly required?: boolean
  readonly children: React.ReactNode
}) {
  return (
    <div>
      <label
        htmlFor={htmlFor}
        className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500"
      >
        <span>{label}</span>
        {required && (
          <>
            <span aria-hidden className="text-[var(--color-severity-critical)]">
              *
            </span>
            <span className="sr-only">(required)</span>
          </>
        )}
      </label>
      {children}
    </div>
  )
}

function ErrorList({ state }: { readonly state: TrainingFormState }) {
  if (state.fieldErrors.length === 0) return null
  return (
    <div
      role="alert"
      className="clay-inset flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
      style={{ borderLeftColor: 'var(--color-severity-critical)' }}
    >
      <AlertTriangle size={16} strokeWidth={2} aria-hidden className="mt-px shrink-0" />
      <ul className="space-y-1">
        {state.fieldErrors.map((e) => (
          <li key={`${e.field}:${e.message}`}>{e.message}</li>
        ))}
      </ul>
    </div>
  )
}
