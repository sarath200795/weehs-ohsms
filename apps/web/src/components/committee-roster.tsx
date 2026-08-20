'use client'

import { useActionState, useMemo, useState } from 'react'
import { Trash2, UserCheck, UserMinus, UserPlus, UsersRound } from 'lucide-react'
import {
  COMMITTEE_MEMBER_ROLES,
  COMMITTEE_MEMBER_ROLE_LABELS,
  COMMITTEE_SIDES,
  COMMITTEE_SIDE_LABELS,
  activeMembers,
  compositionRuleFor,
  memberIsActive,
  newCommitteeMember,
  seatsBySide,
  type CommitteeMember,
  type CommitteeMemberRole,
  type CommitteeSide,
} from '@weehs/domain'
import { setCommitteeMembersAction } from '@/app/committees/actions'
import { EMPTY_ROSTER_FORM_STATE } from '@/app/committees/form-state'
import { CompositionFindings } from '@/components/committee-badges'

// ─────────────────────────────────────────────────────────────────────────────
// Appointing members and standing them down.
//
// ── Why this is not a SchemaForm ─────────────────────────────────────────────
//
// The roster is a repeating group with per-row rules, and the schema engine describes
// scalar fields and choice lists. There is no `FieldDefinition` that means "a list of
// people, each with a side and a role and two dates", so declaring it as one field would
// have meant inventing a field type for a single module — which is how a shared engine
// acquires a special case per module and stops being shared.
//
// The vocabularies still come from the domain (COMMITTEE_SIDES, COMMITTEE_MEMBER_ROLES),
// and every rule about the result is decided by `validateRoster` and
// `compositionProblems` on the server. Nothing about what a valid roster is lives in this
// file.
//
// ── Standing down, not deleting ──────────────────────────────────────────────
//
// A member who leaves gets a date, and stays on the record. Quorum for a past meeting is
// judged against the roster as it stood on the day, so deleting somebody does not just
// lose a name — it makes every meeting they attended unjudgeable. The server refuses a
// submission that drops a saved row (`rosterRemovals`); this UI simply does not offer it,
// so the refusal is never reached by accident. A row added and not yet saved CAN be
// discarded, because there is no history to lose.
//
// ── The composition findings update as you type ───────────────────────────────
//
// Using the same `compositionRuleFor` the server uses, so the panel cannot claim a
// committee is lawfully constituted when the register will say otherwise. It is a preview
// of the server's verdict, not a second opinion.
// ─────────────────────────────────────────────────────────────────────────────

export interface CommitteeRosterProps {
  readonly committeeId: string
  readonly members: readonly CommitteeMember[]
  /** Today at the committee's SITE, resolved server-side from its timezone. */
  readonly today: string
  readonly statutory: boolean
  readonly canEdit: boolean
}

interface Row extends CommitteeMember {
  /** True while the row has never been saved, so it may still be discarded. */
  readonly isNew: boolean
}

export function CommitteeRoster({
  committeeId,
  members,
  today,
  statutory,
  canEdit,
}: CommitteeRosterProps) {
  const [state, action, pending] = useActionState(
    setCommitteeMembersAction.bind(null, committeeId),
    EMPTY_ROSTER_FORM_STATE,
  )
  const [rows, setRows] = useState<readonly Row[]>(() =>
    members.map((m) => ({ ...m, isNew: false })),
  )

  const saved = useMemo(() => rows.map(({ isNew: _isNew, ...member }) => member), [rows])
  const rule = compositionRuleFor(statutory ? 'safety_committee' : 'site_hse')
  const seats = seatsBySide(saved, today)
  const serving = activeMembers(saved, today).length

  const update = (id: string, patch: Partial<CommitteeMember>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)))

  const addRow = () =>
    setRows((current) => [
      ...current,
      {
        // Date.now() is used to mint an id, not to make a decision: `newId` is
        // time-prefixed so ids sort chronologically. Every DATE that affects whether a
        // meeting was quorate is supplied explicitly, and the server re-checks that ids
        // are unique — so a clock skewed on one laptop cannot change a verdict.
        ...newCommitteeMember(
          {
            userId: null,
            name: '',
            designation: '',
            side: 'worker',
            role: 'member',
            appointedOn: today,
            steppedDownOn: null,
          },
          Date.now(),
        ),
        isNew: true,
      },
    ])

  const errorFor = (field: string) =>
    state.fieldErrors.find((e) => e.field === field)?.message

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <UsersRound size={16} className="shrink-0 text-ink-500" aria-hidden />
          Members
        </h2>
        <p className="text-xs text-ink-600">
          {serving} serving · {seats.management} management, {seats.worker} worker
          {seats.worker === 1 ? '' : 's'}
          {' · '}
          {rule.minMembers}–{rule.maxMembers} required
        </p>
      </div>

      <div className="mt-3">
        <CompositionFindings
          problems={previewProblems(saved, today, rule, statutory)}
          statutory={statutory}
        />
      </div>

      {state.message && (
        <p
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset mt-3 p-3 text-xs text-ink-700"
          style={{
            borderLeft: `3px solid ${
              state.ok ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
            }`,
          }}
        >
          {state.message}
        </p>
      )}

      {state.fieldErrors.length > 0 && (
        <ul role="alert" className="mt-3 space-y-1 text-xs" style={{ color: 'var(--color-severity-critical)' }}>
          {state.fieldErrors.map((e) => (
            <li key={`${e.field}:${e.message}`}>{e.message}</li>
          ))}
        </ul>
      )}

      <form action={action} className="mt-4 space-y-3">
        {/* One JSON field rather than indexed form keys. A repeating editor needs
            JavaScript to add rows regardless, so there is no no-JS submission to
            preserve — and two parsers for one shape would be two things that can
            disagree. */}
        <input type="hidden" name="roster" value={JSON.stringify(saved)} />

        {rows.length === 0 && (
          <p className="clay-inset p-6 text-center text-sm text-ink-600">
            Nobody has been appointed yet. A committee with no members cannot reach a quorum, so
            every meeting it records will be invalid.
          </p>
        )}

        {rows.map((row, index) => {
          const stillServing = memberIsActive(row, today)
          return (
            <fieldset
              key={row.id}
              className="clay-inset p-4"
              /* A stood-down member is dimmed rather than removed: quorum for a past
                 meeting is judged against the roster as it stood on the day, so the row
                 has to stay legible. Capped at eight steps so a long roster does not
                 keep animating. */
              style={{
                animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
                ...(stillServing ? {} : { opacity: 0.65 }),
              }}
            >
              <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-ink-500">
                {stillServing ? (
                  <UserCheck size={13} aria-hidden />
                ) : (
                  <UserMinus size={13} aria-hidden />
                )}
                {stillServing ? `Seat ${index + 1}` : 'Stood down'}
              </legend>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Name"
                  error={errorFor(`members[${index}].name`)}
                  input={
                    <input
                      type="text"
                      value={row.name}
                      disabled={!canEdit || pending}
                      onChange={(e) => update(row.id, { name: e.target.value })}
                      className={inputClass(errorFor(`members[${index}].name`))}
                    />
                  }
                />
                <Field
                  label="Designation"
                  input={
                    <input
                      type="text"
                      value={row.designation}
                      disabled={!canEdit || pending}
                      onChange={(e) => update(row.id, { designation: e.target.value })}
                      className={inputClass(undefined)}
                    />
                  }
                />
                <Field
                  label="Represents"
                  help="Quorum is judged per side, so this is not cosmetic."
                  error={errorFor(`members[${index}].side`)}
                  input={
                    <select
                      value={row.side}
                      disabled={!canEdit || pending}
                      onChange={(e) => update(row.id, { side: e.target.value as CommitteeSide })}
                      className={inputClass(errorFor(`members[${index}].side`))}
                    >
                      {COMMITTEE_SIDES.map((side) => (
                        <option key={side} value={side}>
                          {COMMITTEE_SIDE_LABELS[side]}
                        </option>
                      ))}
                    </select>
                  }
                />
                <Field
                  label="Role"
                  input={
                    <select
                      value={row.role}
                      disabled={!canEdit || pending}
                      onChange={(e) =>
                        update(row.id, { role: e.target.value as CommitteeMemberRole })
                      }
                      className={inputClass(undefined)}
                    >
                      {COMMITTEE_MEMBER_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {COMMITTEE_MEMBER_ROLE_LABELS[role]}
                        </option>
                      ))}
                    </select>
                  }
                />
                <Field
                  label="Appointed on"
                  error={errorFor(`members[${index}].appointedOn`)}
                  input={
                    <input
                      type="date"
                      value={row.appointedOn ?? ''}
                      disabled={!canEdit || pending}
                      onChange={(e) =>
                        update(row.id, { appointedOn: e.target.value === '' ? null : e.target.value })
                      }
                      className={inputClass(errorFor(`members[${index}].appointedOn`))}
                    />
                  }
                />
                <Field
                  label="Stood down on"
                  help="Leave blank while they are serving. Their first day off the committee."
                  error={errorFor(`members[${index}].steppedDownOn`)}
                  input={
                    <input
                      type="date"
                      value={row.steppedDownOn ?? ''}
                      disabled={!canEdit || pending}
                      onChange={(e) =>
                        update(row.id, {
                          steppedDownOn: e.target.value === '' ? null : e.target.value,
                        })
                      }
                      className={inputClass(errorFor(`members[${index}].steppedDownOn`))}
                    />
                  }
                />
              </div>

              {canEdit && (
                <div className="mt-3 flex flex-wrap gap-3 text-xs">
                  {stillServing && (
                    <button
                      type="button"
                      onClick={() => update(row.id, { steppedDownOn: today })}
                      className="inline-flex items-center gap-1.5 text-ink-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink-900"
                    >
                      <UserMinus size={13} aria-hidden />
                      Stand down today
                    </button>
                  )}
                  {row.isNew && (
                    // Only an unsaved row. A saved one has meetings behind it, and the
                    // server refuses to drop it — see rosterRemovals.
                    <button
                      type="button"
                      onClick={() => setRows((current) => current.filter((r) => r.id !== row.id))}
                      className="inline-flex items-center gap-1.5 text-ink-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink-900"
                    >
                      <Trash2 size={13} aria-hidden />
                      Discard this row
                    </button>
                  )}
                </div>
              )}
            </fieldset>
          )
        })}

        {canEdit && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button type="button" onClick={addRow} disabled={pending} className="btn-ghost">
              <UserPlus size={15} aria-hidden />
              Appoint a member
            </button>
            <button type="submit" disabled={pending} className="btn-primary">
              {pending ? 'Saving…' : 'Save roster'}
            </button>
          </div>
        )}
      </form>
    </section>
  )
}

/**
 * A preview of the server's composition verdict.
 *
 * Deliberately NOT a second implementation: it calls the same helpers the domain's
 * `compositionProblems` calls and phrases the findings the same way. It exists only so
 * somebody appointing a sixth member can see the breach clear before they save. If the
 * two ever diverge, the server is right — which is why the register renders the server's
 * list, not this one.
 */
function previewProblems(
  members: readonly CommitteeMember[],
  today: string,
  rule: ReturnType<typeof compositionRuleFor>,
  statutory: boolean,
): Array<{ readonly message: string }> {
  const serving = activeMembers(members, today)
  const seats = seatsBySide(members, today)
  const what = statutory ? 'A statutory safety committee' : 'This committee'
  const problems: Array<{ message: string }> = []

  if (serving.length < rule.minMembers) {
    problems.push({
      message: `${what} needs at least ${rule.minMembers} serving members; it has ${serving.length}.`,
    })
  }
  if (serving.length > rule.maxMembers) {
    problems.push({ message: `${what} may have at most ${rule.maxMembers} members.` })
  }
  if (rule.workersAtLeastManagement && seats.worker < seats.management) {
    problems.push({
      message: `Worker representatives (${seats.worker}) are outnumbered by management (${seats.management}).`,
    })
  }
  for (const role of ['chair', 'secretary'] as const) {
    const required = role === 'chair' ? rule.requireChair : rule.requireSecretary
    if (!required) continue
    const holders = serving.filter((m) => m.role === role)
    if (holders.length === 0) {
      problems.push({
        message: `${what} needs a ${COMMITTEE_MEMBER_ROLE_LABELS[role].toLowerCase()}.`,
      })
    } else if (holders.length > 1) {
      problems.push({
        message: `There are ${holders.length} people recorded as ${COMMITTEE_MEMBER_ROLE_LABELS[role].toLowerCase()}. There can be only one at a time.`,
      })
    }
  }

  return problems
}

/**
 * The design system's `input`, with an error border laid over it.
 *
 * The border only appears when there IS an error: `input` sits on a transparent border
 * by default so the recessed well is the whole affordance, and a permanent visible
 * outline would make every field look like it had been rejected.
 */
const inputClass = (error: string | undefined) =>
  `input${error ? ' border-[var(--color-severity-critical)]' : ''}`

function Field({
  label,
  help,
  error,
  input,
}: {
  readonly label: string
  readonly help?: string
  readonly error?: string | undefined
  readonly input: React.ReactNode
}) {
  return (
    <label className="block text-xs">
      <span className="label">{label}</span>
      {input}
      {help && <span className="mt-1 block text-ink-600">{help}</span>}
      {error && (
        <span className="mt-1 block" style={{ color: 'var(--color-severity-critical)' }}>
          {error}
        </span>
      )}
    </label>
  )
}
