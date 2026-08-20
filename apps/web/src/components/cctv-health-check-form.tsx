'use client'

import { useActionState, useState } from 'react'
import { ClipboardCheck, EyeOff, TriangleAlert } from 'lucide-react'
import {
  CAMERA_RECORDING_LABELS,
  CAMERA_RECORDING_STATES,
  CAMERA_STATUSES,
  CAMERA_STATUS_LABELS,
  type CameraRecordingState,
  type CameraStatus,
} from '@weehs/domain'
import {
  EMPTY_HEALTH_CHECK_FORM_STATE,
  type HealthCheckFormState,
} from '@/app/cctv/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Recording a physical check of a camera, and raising or clearing its defects.
//
// ── Why these are not SchemaForm ─────────────────────────────────────────────
//
// Both are OBSERVATIONS about the device rather than fields on the record, and the
// reference treated them the same way: its add/edit modal held the inventory
// fields, and a second per-row modal ("Defects — {device}") held the fault chips
// and the date they were found. Neither is in the `cctv` schema.
//
// So the controls here are written out, and the vocabulary they render is imported
// from the domain rather than restated: the statuses, the recording states and the
// defect labels all come from packages/domain, and the same validateHealthCheck /
// validateCameraDefectReport that run server-side are what refuse a bad
// submission. Nothing here is a second opinion about what a valid check is.
//
// The one thing gone from this file is the repair-cycle control. It moved a camera
// through in_service → fault_reported → under_repair, a lifecycle the reference
// module does not have; there is nothing left for it to move.
// ─────────────────────────────────────────────────────────────────────────────

export interface DefectOption {
  readonly value: string
  readonly label: string
  /** Whether this fault means the footage is worthless, not merely imperfect. */
  readonly blindsCamera: boolean
}

export interface HealthCheckFormProps {
  readonly action: (
    prev: HealthCheckFormState,
    form: FormData,
  ) => Promise<HealthCheckFormState>
  readonly options: readonly DefectOption[]
  /** Today at the camera's site. A check may not be dated after it. */
  readonly today: string
  /** The earliest day a check can be dated, when the camera has a commission date. */
  readonly earliest?: string | undefined
  readonly noteMaxLength: number
}

export function HealthCheckForm({
  action,
  options,
  today,
  earliest,
  noteMaxLength,
}: HealthCheckFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_HEALTH_CHECK_FORM_STATE)
  const [picked, setPicked] = useState<readonly string[]>([])
  const [status, setStatus] = useState<CameraStatus>('online')
  const [recording, setRecording] = useState<CameraRecordingState>('recording')

  const errorFor = (field: string) => state.fieldErrors.find((e) => e.field === field)?.message

  const toggle = (value: string, on: boolean) =>
    setPicked((current) => (on ? [...current, value] : current.filter((v) => v !== value)))

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset p-4 text-sm text-ink-700"
          style={{
            borderLeft: `3px solid ${
              state.ok ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
            }`,
          }}
        >
          {state.message}
        </div>
      )}

      <div>
        <label htmlFor="chk-date" className="label">
          Day you checked it
          <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
            *
          </span>
          <span className="sr-only"> (required)</span>
        </label>
        <p id="chk-date-help" className="mb-1.5 text-xs text-ink-600">
          {/* Rounds are routinely typed up days later, so backdating is normal and
              expected. A future date is refused: it would hide the camera from the
              overdue list for a check nobody has made. */}
          Backdate it if you are typing up an earlier round. It cannot be after {today}.
        </p>
        <input
          id="chk-date"
          name="checkedOn"
          type="date"
          required
          defaultValue={today}
          max={today}
          {...(earliest ? { min: earliest } : {})}
          disabled={pending}
          aria-describedby="chk-date-help"
          className="input"
        />
        {errorFor('checkedOn') && (
          <p className="mt-1 text-xs text-[var(--color-severity-critical)]">
            {errorFor('checkedOn')}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="chk-status" className="label">
            Was it streaming?
          </label>
          <select
            id="chk-status"
            name="status"
            value={status}
            onChange={(e) => setStatus(e.target.value as CameraStatus)}
            disabled={pending}
            className="input"
          >
            {CAMERA_STATUSES.map((value) => (
              <option key={value} value={value}>
                {CAMERA_STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="chk-recording" className="label">
            Was it recording?
          </label>
          <p id="chk-recording-help" className="mb-1.5 text-xs text-ink-600">
            {/* The distinction that matters for evidence: a camera can stream to a
                monitor perfectly and be writing nothing to disk. */}
            A camera can be streaming and still writing nothing to disk.
          </p>
          <select
            id="chk-recording"
            name="recording"
            value={recording}
            onChange={(e) => setRecording(e.target.value as CameraRecordingState)}
            disabled={pending}
            aria-describedby="chk-recording-help"
            className="input"
          >
            {CAMERA_RECORDING_STATES.map((value) => (
              <option key={value} value={value}>
                {CAMERA_RECORDING_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <fieldset>
        <legend className="text-sm font-semibold text-ink-900">Anything wrong with the picture?</legend>
        <p className="mt-1 text-xs text-ink-600">
          {/* The reference's caption, in its own words: connectivity is tracked by
              the status above and “Offline” is worked out from it, never ticked
              here — otherwise a streaming camera could be flagged offline for ever. */}
          Leave all of these clear if the camera was sound; a check with none ticked clears
          whatever was standing against it. “Offline” is not on this list — it comes from the
          status above.
        </p>
        <div className="clay-inset mt-2 space-y-2 p-3.5">
          {options.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-2.5 text-sm text-ink-800"
            >
              <input
                type="checkbox"
                name="defects"
                value={option.value}
                checked={picked.includes(option.value)}
                onChange={(e) => toggle(option.value, e.target.checked)}
                disabled={pending}
                className="mt-0.5 accent-[var(--color-brand-600)]"
              />
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {option.label}
                {option.blindsCamera && (
                  /* Kept as a worded flag beside the fault, not a colour on the label:
                     "the picture is imperfect" and "the footage is worthless" are
                     different findings and only one of them ends an investigation. */
                  <span
                    className="chip"
                    style={{
                      color: 'var(--color-severity-high)',
                      background:
                        'color-mix(in srgb, var(--color-severity-high) 12%, var(--color-clay-surface))',
                    }}
                  >
                    <EyeOff size={12} aria-hidden />
                    footage unusable
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
        {errorFor('defects') && (
          <p className="mt-1 text-xs text-[var(--color-severity-critical)]">
            {errorFor('defects')}
          </p>
        )}
      </fieldset>

      <div>
        <label htmlFor="chk-note" className="label">
          What you saw
        </label>
        <p id="chk-note-help" className="mb-1.5 text-xs text-ink-600">
          {/* The reference's fault vocabulary is three codes and no `other`. This
              box is where anything outside them goes, which is why it survived the
              removal of the invented "Other" option and its mandatory note. */}
          Optional. Anything the three faults above do not cover belongs here — whoever picks
          this up has only what you write.
        </p>
        <textarea
          id="chk-note"
          name="note"
          rows={3}
          maxLength={noteMaxLength}
          disabled={pending}
          aria-describedby="chk-note-help"
          className="input"
        />
        {errorFor('note') && (
          <p className="mt-1 text-xs text-[var(--color-severity-critical)]">{errorFor('note')}</p>
        )}
      </div>

      <button type="submit" disabled={pending} className="btn-primary">
        <ClipboardCheck size={15} aria-hidden />
        {pending ? 'Recording…' : 'Record this check'}
      </button>
    </form>
  )
}

// ── Raising and clearing defects by hand ─────────────────────────────────────

/**
 * The reference's "Defects — {device}" modal, as a panel.
 *
 * ── Why this is separate from the check ──────────────────────────────────────
 *
 * A check is a round somebody walked, on a day. This is a correction to what is
 * currently standing against the camera — a fault a contractor cleared between
 * rounds, or a date that was typed in wrong. The reference kept them apart for the
 * same reason, and merging them would mean the only way to clear a fault was to
 * claim you had been out to look at the camera.
 *
 * ── The date, and the two hints ─────────────────────────────────────────────
 *
 * `defectReportedOn` is the day the fault was FOUND, which is not the day it was
 * typed in. The reference needed it because `updatedAt` moves whenever anyone
 * corrects an IP address, so a lens smeared in March would report as March only
 * if the date belonged to the fault. The hint under the input changes with the
 * chips for the reason the reference gave: with nothing ticked there is nothing
 * left for a date to describe.
 *
 * The auto-fill mirrors `nextReportedOn` in the domain — raising the FIRST fault on
 * a clean camera dates it today, clearing the last one blanks it, and anything else
 * keeps what is already there, including blank. The server applies the same rule,
 * so a submission with JavaScript off lands identically.
 */
export function CameraDefectsForm({
  action,
  options,
  current,
  currentReportedOn,
  today,
}: {
  readonly action: (
    prev: HealthCheckFormState,
    form: FormData,
  ) => Promise<HealthCheckFormState>
  readonly options: readonly DefectOption[]
  readonly current: readonly string[]
  readonly currentReportedOn: string
  /** Today at the camera's site. A defect may not be reported after it. */
  readonly today: string
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_HEALTH_CHECK_FORM_STATE)
  const [picked, setPicked] = useState<readonly string[]>(current)
  const [reportedOn, setReportedOn] = useState(currentReportedOn)

  const errorFor = (field: string) => state.fieldErrors.find((e) => e.field === field)?.message

  const toggle = (value: string) => {
    const after = picked.includes(value)
      ? picked.filter((v) => v !== value)
      : [...picked, value]
    setPicked(after)
    // The date follows the chips but never overwrites one already on screen.
    setReportedOn((date) => {
      if (after.length === 0) return ''
      if (picked.length === 0) return today
      return date
    })
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className="clay-inset p-4 text-sm text-ink-700"
          style={{
            borderLeft: `3px solid ${
              state.ok ? 'var(--color-severity-low)' : 'var(--color-severity-critical)'
            }`,
          }}
        >
          {state.message}
        </div>
      )}

      <fieldset>
        <legend className="sr-only">Faults standing against this camera</legend>
        <div className="flex flex-wrap gap-2">
          {options.map((option) => {
            const on = picked.includes(option.value)
            return (
              <label
                key={option.value}
                className="chip cursor-pointer"
                style={{
                  color: on ? 'var(--color-severity-medium)' : 'var(--color-ink-muted)',
                  background: on
                    ? 'color-mix(in srgb, var(--color-severity-medium) 14%, var(--color-clay-surface))'
                    : 'var(--color-clay-surface)',
                }}
              >
                <input
                  type="checkbox"
                  name="defects"
                  value={option.value}
                  checked={on}
                  onChange={() => toggle(option.value)}
                  disabled={pending}
                  className="accent-[var(--color-brand-600)]"
                />
                {option.label}
                {option.blindsCamera && (
                  <span className="inline-flex items-center gap-1 text-[11px]">
                    <EyeOff size={11} aria-hidden />
                    footage unusable
                  </span>
                )}
              </label>
            )
          })}
        </div>
        {errorFor('defects') && (
          <p className="mt-1 text-xs text-[var(--color-severity-critical)]">
            {errorFor('defects')}
          </p>
        )}
      </fieldset>

      <div>
        <label htmlFor="def-date" className="label">
          Reported on
        </label>
        <p id="def-date-help" className="mb-1.5 text-xs text-ink-600">
          {picked.length === 0
            ? 'Clearing every fault clears the date with it — there is nothing left for it to describe.'
            : 'The day the fault was found, not the day it was typed in. Correct it if the walk-round was earlier.'}
        </p>
        <input
          id="def-date"
          name="defectReportedOn"
          type="date"
          value={reportedOn}
          max={today}
          disabled={pending || picked.length === 0}
          onChange={(e) => setReportedOn(e.target.value)}
          aria-describedby="def-date-help"
          className="input font-mono"
        />
        {errorFor('defectReportedOn') && (
          <p className="mt-1 text-xs text-[var(--color-severity-critical)]">
            {errorFor('defectReportedOn')}
          </p>
        )}
      </div>

      <button type="submit" disabled={pending} className="btn-ghost">
        <TriangleAlert size={15} aria-hidden />
        {pending ? 'Saving…' : 'Save faults'}
      </button>
    </form>
  )
}
