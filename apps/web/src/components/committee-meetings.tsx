'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarDays, Eye, Lock, MapPin, Pencil, Plus, UsersRound } from 'lucide-react'
import { validateAgainstSchema, type FieldError, type ModuleSchema } from '@weehs/domain'
import { SchemaForm } from '@/components/schema-form'
import { UnlockPrompt } from '@/components/unlock-prompt'
import { QuorumDetail } from '@/components/committee-badges'
import { NotUnlocked, isUnlocked, openForRead, sealForWrite, subscribeToLock } from '@/lib/key-store'
import { committeeValuesFromForm } from '@/app/committees/form-state'
import {
  DEFAULT_MEETING_TYPE,
  MEETINGS_SUBCOLLECTION,
  MEETING_KIND_LABELS,
  MEETING_STATUS_LABELS,
  activeMembers,
  externalAttendee,
  isExternalAttendee,
  meetingCadenceRequirement,
  meetingQuorum,
  pendingMeetingSubject,
  pendingMeetingTypes,
  type AttendanceEntry,
  type Committee,
  type Meeting,
  type MeetingType,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Meetings: the register, and the form that records one.
//
// ── Why this is a client component, and what would happen if it were not ─────
//
// The meeting schema marks `minutes` and `decisions` as encrypted:general — minutes
// record grievances and name individuals. Sealing has to happen where the keys are, which
// is the browser, so:
//
//   Writing: the values are validated in full, then sealed, then POSTed as JSON. A server
//   action cannot be used, because its payload is a form the SERVER reads — by which
//   point the plaintext has already left the device.
//
//   Reading: the values arriving from the server are ciphertext, so they are opened here
//   on demand.
//
// A field marked encrypted whose form posts plaintext is the worst available outcome — a
// declaration of protection that was never applied, with nothing anywhere to reveal it.
// This is the file that makes the declaration true, and it is the same pattern as
// incident-wizard.tsx.
//
// ── Most of this panel works while locked, deliberately ──────────────────────
//
// The dates, the attendance and therefore the QUORUM are all plaintext, so the register
// renders and the compliance verdict is visible without a passphrase. That is not an
// oversight in the encryption, it is the point of the split: an inspector's question
// ("is this committee meeting, and were those meetings valid?") is answerable from the
// metadata, and the discussion inside them is not part of the answer. Unlocking is asked
// for only when somebody actually reads or writes minutes.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The AAD context the seal is bound to.
 *
 * The same string must be used to seal and to open, or the envelope will not
 * authenticate. Taken from the domain's subcollection constant rather than typed as a
 * literal in two places — a mismatch here presents as "could not decrypt" on records that
 * are perfectly intact.
 */
const SEAL_CONTEXT = MEETINGS_SUBCOLLECTION

/** The committee fields quorum is judged from. Everything here is plaintext. */
export type QuorumContext = Pick<
  Committee,
  | 'members'
  | 'quorumMinAttendees'
  | 'quorumMinManagement'
  | 'quorumMinWorkers'
  | 'quorumRequiresChair'
>

export interface CommitteeMeetingsProps {
  readonly committeeId: string
  readonly schema: ModuleSchema
  /** Stored meetings. `minutes` and `decisions` are envelope strings, not prose. */
  readonly meetings: readonly Meeting[]
  readonly committee: QuorumContext
  /** Today at the committee's SITE, resolved server-side from its timezone. */
  readonly today: string
  readonly canEdit: boolean
}

interface Opened {
  readonly values: Record<string, unknown>
  readonly withheld: readonly string[]
}

export function CommitteeMeetings({
  committeeId,
  schema,
  meetings,
  committee,
  today,
  canEdit,
}: CommitteeMeetingsProps) {
  const [unlocked, setUnlocked] = useState(false)
  const [mode, setMode] = useState<
    | { kind: 'closed' }
    | { kind: 'new'; prefill?: Record<string, unknown> }
    | { kind: 'amend'; id: string }
  >({ kind: 'closed' })
  const [opened, setOpened] = useState<Readonly<Record<string, Opened>>>({})
  const [notice, setNotice] = useState<string | null>(null)

  // The month the compliance calendar reports on: the current one at the committee's
  // own site, not the server's. `today` is already resolved from the site's timezone —
  // a UTC server and an Asia/Kolkata site disagree about the date for five and a half
  // hours a day, which at a month boundary is a whole missed requirement.
  const [year, month] = useMemo(() => {
    const parts = today.split('-')
    return [Number(parts[0]), Number(parts[1]) - 1] as const
  }, [today])

  const pending = useMemo(
    () => (Number.isInteger(year) && Number.isInteger(month) ? pendingMeetingTypes(meetings, month, year) : []),
    [meetings, month, year],
  )

  /**
   * Open a blank form pre-filled for a pending statutory requirement.
   *
   * The subject is composed exactly as the reference composes it — `Category _ Month _
   * Year` — because that string is what gets stored and printed, and a migrated record
   * and a newly logged one reading differently would look like two systems.
   */
  const logPending = (type: MeetingType) =>
    setMode({
      kind: 'new',
      prefill: {
        type,
        subject: pendingMeetingSubject(type, month, year),
        heldOn: today,
        kind: 'regular',
      },
    })

  // Read the lock state after mount rather than during render: on the server it is always
  // locked, and rendering that as the initial client state would flash the prompt at
  // somebody who is already unlocked.
  useEffect(() => {
    setUnlocked(isUnlocked())
    return subscribeToLock(() => setUnlocked(isUnlocked()))
  }, [])

  async function reveal(meeting: Meeting) {
    setNotice(null)
    try {
      const result = await openForRead(
        meeting as unknown as Record<string, unknown>,
        schema,
        SEAL_CONTEXT,
      )
      setOpened((current) => ({
        ...current,
        [meeting.id]: { values: result.doc, withheld: result.withheld },
      }))
    } catch (error) {
      setNotice(
        error instanceof NotUnlocked
          ? error.message
          : 'These minutes could not be decrypted. Your keys may not cover this record.',
      )
    }
  }

  const amending = mode.kind === 'amend' ? meetings.find((m) => m.id === mode.id) : undefined

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <CalendarDays size={16} className="shrink-0 text-ink-500" aria-hidden />
          Meetings <span className="font-mono text-xs text-ink-600">({meetings.length})</span>
        </h2>
        {canEdit && mode.kind === 'closed' && (
          <button
            type="button"
            onClick={() => setMode({ kind: 'new' })}
            className="btn-primary"
          >
            <Plus size={15} aria-hidden />
            Record a meeting
          </button>
        )}
      </div>

      {notice && (
        <p
          role="alert"
          className="clay-inset mt-3 p-3 text-xs text-ink-700"
          style={{ borderLeft: '3px solid var(--color-severity-high)' }}
        >
          {notice}
        </p>
      )}

      {mode.kind !== 'closed' && !unlocked && (
        <div className="mt-4">
          <UnlockPrompt purpose="record the minutes of a committee meeting" />
        </div>
      )}

      {mode.kind !== 'closed' && unlocked && (
        <div className="clay-inset mt-4 p-4">
          <MeetingForm
            committeeId={committeeId}
            schema={schema}
            committee={committee}
            today={today}
            meeting={amending}
            initialValues={
              amending
                ? opened[amending.id]?.values
                : mode.kind === 'new'
                  ? mode.prefill
                  : undefined
            }
            onDone={() => setMode({ kind: 'closed' })}
          />
        </div>
      )}

      {/* ── The statutory calendar ────────────────────────────────────────────
          A different question from the cadence badge above it. That one asks whether
          this committee is meeting as often as it undertook to; this asks which
          statutory reviews the year still owes — and a committee can be perfectly
          punctual and still never have reviewed its policy. */}
      {mode.kind === 'closed' && (
        <div className="mt-4">
          <p className="label">Statutory calendar</p>
          {pending.length === 0 ? (
            <p className="clay-inset mt-1 p-3 text-xs text-ink-600">
              Every mandated meeting for this period has been logged.
            </p>
          ) : (
            <ul className="mt-1 space-y-1.5">
              {pending.map((type) => (
                <li
                  key={type}
                  className="clay-inset flex flex-wrap items-center justify-between gap-2 p-3"
                >
                  <span className="text-xs text-ink-800">
                    {type}
                    <span className="ml-1.5 text-ink-600">
                      — {meetingCadenceRequirement(type)?.label ?? 'Requirement'} due
                    </span>
                  </span>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => logPending(type)}
                      className="text-xs text-ink-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink-900"
                    >
                      Log this meeting
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {meetings.length === 0 && (
        <p className="clay-inset mt-4 p-6 text-center text-sm text-ink-600">
          No meetings recorded. Until a quorate meeting is held, the cadence clock runs from the
          date the committee was constituted.
        </p>
      )}

      <ul className="mt-4 space-y-3">
        {meetings.map((meeting, index) => {
          const quorum = meetingQuorum(committee, meeting)
          const revealed = opened[meeting.id]
          return (
            <li
              key={meeting.id}
              className="clay-inset p-4"
              /* Capped at eight steps: a committee meeting monthly accumulates a long
                 list, and a stagger across all of it would still be running once the
                 reader has scrolled. */
              style={{
                animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 8) * 40}ms both`,
              }}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="flex items-baseline gap-2 font-mono text-sm tabular-nums text-ink-900">
                    <CalendarDays
                      size={14}
                      className="shrink-0 translate-y-0.5 text-ink-500"
                      aria-hidden
                    />
                    {meeting.heldOn}
                  </span>
                  {meeting.startTime && (
                    <span className="font-mono text-xs text-ink-600">{meeting.startTime}</span>
                  )}
                  <span className="text-xs text-ink-600">
                    {/* The category first: it is what the compliance calendar counts,
                        so it is the word that answers "which obligation did this
                        discharge?". */}
                    {meeting.type} · {MEETING_KIND_LABELS[meeting.kind] ?? meeting.kind} ·{' '}
                    {MEETING_STATUS_LABELS[meeting.status] ?? meeting.status}
                  </span>
                </div>
                {/* Quorum is computed from plaintext, so it shows whether or not the
                    reader can open the minutes. */}
                <QuorumDetail quorum={quorum} />
              </div>

              {meeting.venue && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-600">
                  <MapPin size={13} className="shrink-0" aria-hidden />
                  {meeting.venue}
                </p>
              )}

              {meeting.subject && (
                <p className="mt-2 text-sm font-medium text-ink-800">{meeting.subject}</p>
              )}

              {meeting.attendance.length > 0 && (
                <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-ink-600">
                  <UsersRound size={13} className="shrink-0" aria-hidden />
                  {meeting.attendance
                    .filter((row) => row.present)
                    .map((row) => (
                      <span key={`${row.memberId ?? 'guest'}:${row.name}`} className="chip">
                        {row.name}
                        {row.role && <span className="ml-1 text-ink-500">({row.role})</span>}
                        {/* The reference badges an outside attendee 'EXT'. Kept, because
                            a roster where guests are indistinguishable from members reads
                            as better attended than it was — the same reason assessQuorum
                            counts them separately. */}
                        {isExternalAttendee(row) && (
                          <span className="ml-1 font-semibold uppercase tracking-wide text-ink-500">
                            ext
                          </span>
                        )}
                      </span>
                    ))}
                </p>
              )}

              {revealed ? (
                <div className="mt-3 space-y-2">
                  {revealed.withheld.length > 0 && (
                    <p
                      role="note"
                      className="clay-pressed flex items-start gap-2 p-3 text-xs text-ink-700"
                      style={{ borderLeft: '3px solid var(--color-severity-medium)' }}
                    >
                      <Lock
                        size={14}
                        className="mt-0.5 shrink-0 text-[var(--color-severity-medium)]"
                        aria-hidden
                      />
                      <span>
                        {/* Saying so matters: an empty minutes box reads as "nothing was
                            discussed", which is a materially different statement from
                            "you may not read this". */}
                        {revealed.withheld.length} field
                        {revealed.withheld.length === 1 ? '' : 's'} could not be decrypted and{' '}
                        {revealed.withheld.length === 1 ? 'is' : 'are'} shown empty.
                      </span>
                    </p>
                  )}
                  <Sealed label="Minutes" value={revealed.values['minutes']} />
                  <Sealed label="Decisions" value={revealed.values['decisions']} />
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap gap-3 text-xs">
                  {unlocked ? (
                    <button
                      type="button"
                      onClick={() => void reveal(meeting)}
                      className="inline-flex items-center gap-1.5 text-ink-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink-900"
                    >
                      <Eye size={13} aria-hidden />
                      Show minutes and decisions
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-ink-600">
                      <Lock size={13} aria-hidden />
                      Minutes are encrypted. Unlock your keys to read them.
                    </span>
                  )}
                </div>
              )}

              {canEdit && revealed && (
                <button
                  type="button"
                  onClick={() => setMode({ kind: 'amend', id: meeting.id })}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs text-ink-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink-900"
                >
                  <Pencil size={13} aria-hidden />
                  Amend this meeting
                </button>
              )}
              {canEdit && !revealed && unlocked && (
                <p className="mt-2 text-xs text-ink-600">
                  {/* Amending before decrypting would post an empty minutes field over real
                      content. Refusing the shortcut is cheaper than recovering the text. */}
                  Show the minutes before amending, so an edit cannot overwrite them with a blank.
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Sealed({ label, value }: { readonly label: string; readonly value: unknown }) {
  const text = typeof value === 'string' ? value : ''
  return (
    <div>
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-ink-900">{label}</span>
        <span
          className="chip"
          style={{
            color: 'var(--color-severity-high)',
            background:
              'color-mix(in srgb, var(--color-severity-high) 12%, var(--color-clay-surface))',
          }}
        >
          <Lock size={12} aria-hidden />
          Encrypted
        </span>
      </p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-ink-800">
        {text === '' ? <span className="text-ink-600">—</span> : text}
      </p>
    </div>
  )
}

// ── The form ─────────────────────────────────────────────────────────────────

interface MeetingFormProps {
  readonly committeeId: string
  readonly schema: ModuleSchema
  readonly committee: QuorumContext
  readonly today: string
  readonly meeting?: Meeting | undefined
  readonly initialValues?: Record<string, unknown> | undefined
  readonly onDone: () => void
}

function MeetingForm({
  committeeId,
  schema,
  committee,
  today,
  meeting,
  initialValues,
  onDone,
}: MeetingFormProps) {
  const router = useRouter()
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  /**
   * The roster the attendance checkboxes are drawn from.
   *
   * As of TODAY, not as of the date typed into the form — the date lives inside
   * SchemaForm's own state and reaching into it would mean hand-rolling the date field,
   * which is the per-field JSX this module does not write. The consequence is worth
   * stating: backdate a meeting to before somebody was appointed and the server will
   * count them as a guest, because it judges quorum against the roster as it stood on the
   * day. The verdict shown after saving is the authoritative one, and it will say so.
   */
  const roster = useMemo(
    () => activeMembers(committee.members, meeting?.heldOn ?? today),
    [committee.members, meeting?.heldOn, today],
  )

  const savedAttendance = useMemo(() => {
    const map = new Map<string, AttendanceEntry>()
    for (const entry of meeting?.attendance ?? []) {
      if (entry.memberId !== null) map.set(entry.memberId, entry)
    }
    return map
  }, [meeting])

  /**
   * Attendees who are not on the roster: a contractor's safety supervisor, an inspector,
   * a visiting engineer.
   *
   * Held in component state rather than as form inputs because the list is built by
   * adding to it, and there is no roster row to hang a checkbox off. They are seeded
   * from the saved register on an amend, so editing a meeting does not silently drop
   * everybody who was not a member — which, before this existed, is what a re-save did.
   */
  const [guests, setGuests] = useState<readonly AttendanceEntry[]>(
    () => (meeting?.attendance ?? []).filter(isExternalAttendee),
  )
  const [guestName, setGuestName] = useState('')
  const [guestDept, setGuestDept] = useState('')

  function addGuest() {
    const name = guestName.trim()
    if (name === '') return
    // The reference refuses a duplicate name rather than merging the rows. Kept: two
    // lines with the same name on a signed roster is a register that disagrees with
    // itself about who was in the room.
    if (
      guests.some((g) => g.name.toLowerCase() === name.toLowerCase()) ||
      roster.some((m) => m.name.toLowerCase() === name.toLowerCase())
    ) {
      setMessage(`${name} is already on the attendance list.`)
      return
    }
    setMessage(null)
    const row = externalAttendee(name)
    setGuests((current) => [...current, { ...row, dept: guestDept.trim() || row.dept }])
    setGuestName('')
    setGuestDept('')
  }

  const startValues = useMemo(() => {
    if (initialValues) return initialValues
    if (!meeting) return { kind: 'regular', type: DEFAULT_MEETING_TYPE, heldOn: today }
    const values: Record<string, unknown> = {}
    for (const field of schema.fields) {
      const value = (meeting as unknown as Record<string, unknown>)[field.key]
      if (value !== undefined && value !== null) values[field.key] = value
    }
    return values
  }, [initialValues, meeting, schema, today])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setErrors([])
    setMessage(null)

    try {
      const form = new FormData(event.currentTarget)
      const values = committeeValuesFromForm(schema, form)

      // Validated here, in full, because this is the last point at which a sealed field is
      // still readable. Afterwards the server can only confirm that it IS sealed.
      const clientErrors = validateAgainstSchema(schema, values)
      if (clientErrors.length > 0) {
        setErrors(clientErrors)
        return
      }

      const attendance: AttendanceEntry[] = [
        ...roster.map((row) => ({
          memberId: row.id,
          name: row.name,
          present: form.get(`attend:${row.id}`) !== null,
          apology: String(form.get(`apology:${row.id}`) ?? '').trim(),
          // The role as typed on this register, defaulting to the roster's designation.
          // Per-meeting rather than per-member because somebody's job title on the day
          // is what the signed roster records, and roster rows are amended in place.
          role: String(form.get(`role:${row.id}`) ?? '').trim() || row.designation,
          dept: String(form.get(`dept:${row.id}`) ?? '').trim(),
        })),
        ...guests,
      ]

      const sealed = await sealForWrite(values, schema, SEAL_CONTEXT)

      const res = await fetch(
        meeting
          ? `/api/committees/${committeeId}/meetings/${meeting.id}`
          : `/api/committees/${committeeId}/meetings`,
        {
          method: meeting ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...sealed, attendance }),
        },
      )

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: FieldError[]
          message?: string
        }
        if (body.fieldErrors?.length) setErrors(body.fieldErrors)
        else setMessage(body.message ?? 'The meeting could not be saved.')
        return
      }

      setMessage(meeting ? 'Changes saved.' : 'Meeting recorded.')
      onDone()
      router.refresh()
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked ? caught.message : 'Something went wrong. Nothing was saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  const orphans = errors.filter((e) => !schema.fields.some((f) => f.key === e.field))

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-5" noValidate>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <CalendarDays size={16} className="shrink-0 text-ink-500" aria-hidden />
        {meeting ? 'Amend meeting' : 'Record a meeting'}
      </h3>

      {message && (
        <p role="status" className="clay-pressed p-3 text-sm text-ink-700">
          {message}
        </p>
      )}

      {orphans.length > 0 && (
        <ul role="alert" className="space-y-1 text-xs" style={{ color: 'var(--color-severity-critical)' }}>
          {orphans.map((e) => (
            <li key={`${e.field}:${e.message}`}>{e.message}</li>
          ))}
        </ul>
      )}

      <SchemaForm
        schema={schema}
        initialValues={startValues}
        serverErrors={errors}
        disabled={busy}
      />

      <fieldset className="space-y-2">
        <legend className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-600">
          <UsersRound size={15} className="shrink-0 text-ink-500" aria-hidden />
          Attendance
        </legend>
        <p className="text-xs text-ink-600">
          {/* Stated up front, because the arithmetic is not obvious from the boxes: the
              quorum is what decides whether this counts as a meeting at all. */}
          Everyone starts marked absent. A meeting that misses the quorum is not a valid meeting
          and does not count towards the required cadence — the verdict is shown as soon as you
          save.
        </p>

        {roster.length === 0 && (
          <p className="text-xs" style={{ color: 'var(--color-severity-high)' }}>
            Nobody was serving on this committee on that date, so no attendance can be recorded
            and the meeting cannot be quorate. Appoint members first.
          </p>
        )}

        {roster.map((row) => {
          const saved = savedAttendance.get(row.id)
          return (
            <div key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <label className="flex min-w-[16rem] cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  name={`attend:${row.id}`}
                  defaultChecked={saved?.present === true}
                  disabled={busy}
                  className="accent-[var(--color-brand-600)]"
                />
                <span className="text-ink-800">
                  {row.name || row.id}
                  <span className="ml-1.5 text-xs text-ink-600">
                    {row.role === 'member' ? row.side : `${row.role}, ${row.side}`}
                  </span>
                </span>
              </label>
              <input
                type="text"
                name={`role:${row.id}`}
                defaultValue={saved?.role ?? row.designation}
                placeholder="Role / affiliation"
                disabled={busy}
                aria-label={`Role or affiliation for ${row.name || row.id}`}
                className="input w-40 py-1.5 text-xs"
              />
              <input
                type="text"
                name={`dept:${row.id}`}
                defaultValue={saved?.dept ?? ''}
                placeholder="Department"
                disabled={busy}
                aria-label={`Department for ${row.name || row.id}`}
                className="input w-36 py-1.5 text-xs"
              />
              <input
                type="text"
                name={`apology:${row.id}`}
                defaultValue={saved?.apology ?? ''}
                placeholder="Reason if absent"
                disabled={busy}
                aria-label={`Reason ${row.name || row.id} was absent`}
                className="input flex-1 py-1.5 text-xs"
              />
            </div>
          )
        })}
      </fieldset>

      {/* ── External attendees ────────────────────────────────────────────────
          A contractor's supervisor, an inspector, a visiting engineer. They are
          recorded because the minutes are the record of who was consulted, and the
          printed roster has always had a line for them — but they are counted
          separately by `assessQuorum` and never towards the quorum. A meeting with
          eleven guests and two members is not a quorate committee meeting, however
          well attended it looks. */}
      <fieldset className="space-y-2">
        <legend className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-600">
          <UsersRound size={15} className="shrink-0 text-ink-500" aria-hidden />
          External attendees
        </legend>
        <p className="text-xs text-ink-600">
          Anyone who was in the room but is not on the committee. They are recorded on the
          register and named on the printed minutes, and they do not count towards the quorum.
        </p>

        {guests.length > 0 && (
          <ul className="space-y-1">
            {guests.map((guest) => (
              <li key={guest.name} className="flex items-center gap-2 text-sm text-ink-800">
                <span className="chip">
                  {guest.name}
                  <span className="ml-1 text-ink-500">
                    ({guest.role}
                    {guest.dept === '' ? '' : ` · ${guest.dept}`})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setGuests((c) => c.filter((g) => g.name !== guest.name))}
                  disabled={busy}
                  className="text-xs text-ink-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink-900"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Enter adds the attendee rather than submitting the meeting. These inputs sit
            inside the form, so without this the obvious keystroke after typing a name
            saves a half-finished record — and the name that was being typed is dropped
            on the way, because it is not a form field. */}
        <div
          className="flex flex-wrap items-center gap-2"
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            addGuest()
          }}
        >
          <input
            type="text"
            value={guestName}
            onChange={(event) => setGuestName(event.target.value)}
            placeholder="Name"
            maxLength={200}
            disabled={busy}
            aria-label="External attendee name"
            className="input w-56 py-1.5 text-xs"
          />
          <input
            type="text"
            value={guestDept}
            onChange={(event) => setGuestDept(event.target.value)}
            placeholder="Company or department"
            maxLength={200}
            disabled={busy}
            aria-label="External attendee company or department"
            className="input w-56 py-1.5 text-xs"
          />
          <button type="button" onClick={addGuest} disabled={busy} className="btn-ghost">
            <Plus size={14} aria-hidden />
            Add
          </button>
        </div>
      </fieldset>

      <div className="flex items-center gap-3 border-t border-clay-200 pt-4">
        <button type="submit" disabled={busy} className="btn-primary">
          <Lock size={15} aria-hidden />
          {busy ? 'Encrypting and saving…' : meeting ? 'Save changes' : 'Record meeting'}
        </button>
        <button type="button" onClick={onDone} disabled={busy} className="btn-ghost">
          Cancel
        </button>
      </div>
    </form>
  )
}
