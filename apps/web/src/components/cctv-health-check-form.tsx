'use client'

import { useActionState, useState } from 'react'
import { ClipboardCheck, EyeOff, Wrench } from 'lucide-react'
import {
  CAMERA_RECORDING_LABELS,
  CAMERA_RECORDING_STATES,
  CAMERA_REPORTED_STATUSES,
  CAMERA_REPORTED_STATUS_LABELS,
  OTHER_CAMERA_DEFECT_CODE,
  type CameraRecordingState,
  type CameraReportedStatus,
} from '@weehs/domain'
import {
  EMPTY_HEALTH_CHECK_FORM_STATE,
  type HealthCheckFormState,
} from '@/app/cctv/form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Recording a physical check of a camera, and moving it along the repair cycle.
//
// ── Why these are not SchemaForm ─────────────────────────────────────────────
//
// A check is an OBSERVATION appended to the camera, not a field on it, and the
// camera's status is workflow. Neither is in the `cctv` schema, deliberately — a
// form that could set `status` would let whoever registered a camera declare it
// healthy in the same action, which is the reasoning workflow.ts gives for keeping
// `status` out of every module's schema.
//
// So the controls here are written out, and the vocabulary they render is imported
// from the domain rather than restated: the statuses, the recording states, the
// defect labels and the "requires a note" rule all come from packages/domain, and
// the same validateHealthCheck that runs server-side is what refuses a bad
// submission. Nothing here is a second opinion about what a valid check is.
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
  const [reportedStatus, setReportedStatus] = useState<CameraReportedStatus>('online')
  const [recording, setRecording] = useState<CameraRecordingState>('recording')

  const needsNote = picked.includes(OTHER_CAMERA_DEFECT_CODE)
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
            name="reportedStatus"
            value={reportedStatus}
            onChange={(e) => setReportedStatus(e.target.value as CameraReportedStatus)}
            disabled={pending}
            className="input"
          >
            {CAMERA_REPORTED_STATUSES.map((value) => (
              <option key={value} value={value}>
                {CAMERA_REPORTED_STATUS_LABELS[value]}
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
          Leave all of these clear if the camera was sound. A clean check puts a camera under
          repair back into service — the observation is what proves the repair.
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
          {needsNote && (
            <>
              <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          )}
        </label>
        {needsNote && (
          <p id="chk-note-help" className="mb-1.5 text-xs text-[var(--color-severity-high)]">
            {/* Mirrors the domain rule rather than inventing a second one: a bare
                "Other" cannot be triaged or actioned without walking back to the
                camera, which is the trip the check was supposed to save. */}
            “Other” needs a description — nobody picking this up can act on it otherwise.
          </p>
        )}
        <textarea
          id="chk-note"
          name="note"
          rows={3}
          required={needsNote}
          maxLength={noteMaxLength}
          disabled={pending}
          aria-describedby={needsNote ? 'chk-note-help' : undefined}
          className="input"
        />
        {errorFor('note') && (
          <p className="mt-1 text-xs text-[var(--color-severity-critical)]">{errorFor('note')}</p>
        )}
      </div>

      {errorFor('status') && (
        <p role="alert" className="text-xs text-[var(--color-severity-critical)]">
          {errorFor('status')}
        </p>
      )}

      <button type="submit" disabled={pending} className="btn-primary">
        <ClipboardCheck size={15} aria-hidden />
        {pending ? 'Recording…' : 'Record this check'}
      </button>
    </form>
  )
}

// ── Moving the camera by hand ────────────────────────────────────────────────

export interface StatusTransition {
  readonly value: string
  readonly label: string
  /** Shown beside the option, so the consequence is visible before the click. */
  readonly note?: string | undefined
}

/**
 * The repair cycle, driven by hand.
 *
 * Only the moves the domain's transition table allows are offered, so the form
 * cannot present a change the server would refuse. Decommissioning is offered
 * separately by the caller because it needs a wider permission than the rest.
 */
export function CameraStatusForm({
  action,
  transitions,
}: {
  readonly action: (
    prev: HealthCheckFormState,
    form: FormData,
  ) => Promise<HealthCheckFormState>
  readonly transitions: readonly StatusTransition[]
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_HEALTH_CHECK_FORM_STATE)
  const first = transitions[0]?.value ?? ''
  const [choice, setChoice] = useState(first)

  if (transitions.length === 0) return null

  const selected = transitions.find((t) => t.value === choice)

  return (
    <form action={formAction} className="space-y-3" noValidate>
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

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[16rem] flex-1">
          <label htmlFor="cam-status" className="label">
            Move this camera to
          </label>
          <select
            id="cam-status"
            name="status"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            disabled={pending}
            className="input"
          >
            {transitions.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={pending} className="btn-ghost">
          <Wrench size={15} aria-hidden />
          {pending ? 'Saving…' : 'Change status'}
        </button>
      </div>

      {selected?.note && (
        <p className="text-xs text-ink-600">{selected.note}</p>
      )}
    </form>
  )
}
