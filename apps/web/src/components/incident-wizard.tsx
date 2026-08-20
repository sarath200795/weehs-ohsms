'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ChevronLeft, ChevronRight, Loader2, Save } from 'lucide-react'
import {
  combineOccurredAt,
  incidentCrossFieldErrors,
  orderedFields,
  splitOccurredAt,
  validateAgainstSchema,
  type ClosureBlocker,
  type FieldError,
  type ModuleSchema,
  type TrackedAction,
} from '@weehs/domain'
import { NotUnlocked, ensureKeys, openForRead, sealForWrite } from '@/lib/key-store'
import { type CapaDraft } from './action-editor'
import { StepCapa } from './wizard/step-capa'
import { StepHorizontal } from './wizard/step-horizontal'
import { StepInitial } from './wizard/step-initial'
import { StepInjuries } from './wizard/step-injuries'
import { StepInvestigation } from './wizard/step-investigation'
import { StepTeam } from './wizard/step-team'
import { StepPanel } from './wizard/step-shell'
import { STEP_KEYS, WIZARD_STEPS, stepOfKey, type StepKey } from './wizard/steps'

// ─────────────────────────────────────────────────────────────────────────────
// Reporting and investigating an incident, as six steps.
//
// ── How a half-filled wizard survives step navigation ────────────────────────
//
// Every step is mounted, all the time. Only the current one is visible; the rest are
// hidden with the `hidden` attribute, which removes them from the page and from the
// accessibility tree while leaving their inputs mounted, populated and readable by
// `FormData`. Moving between steps changes one number in state and unmounts nothing.
//
// This was chosen over the two obvious alternatives, both of which lose work:
//
//   Rendering only the active step unmounts the others. React state inside SchemaForm
//   goes with them, so a typed narrative disappears on a mis-click and the person
//   retypes it — or, far more likely, does not, and the incident goes unreported. That
//   is the failure that stops people reporting incidents at all.
//
//   Putting the step in the URL — which is what the reference does, on React Router —
//   is worse here rather than better. These pages are `force-dynamic`, so a router
//   push re-renders the server component and remounts this whole client tree. The
//   reference's approach would silently destroy the draft on every Next click.
//
// What is deliberately NOT done: nothing is written to sessionStorage or localStorage.
// The narrative and the affected personnel are encrypted fields, and stashing their
// plaintext in site storage — where any injected script can read it and where it
// outlives the tab, the sign-out and the browser restart — would quietly undo the one
// protection the schema promises. The trade is honest: a reload loses an unsaved draft,
// and the incident can be filed from any step at any point with whatever is known.
//
// ── Encryption ───────────────────────────────────────────────────────────────
//
// `narrative`, `immediateAction`, `probableCause` and `affectedPersonnel` are
// encrypted:general. Values are validated in full here — the last point at which a
// sealed field is still readable — then sealed by `sealForWrite`, then posted as JSON.
// A server action cannot be used, because its payload is a form the server reads.
// ─────────────────────────────────────────────────────────────────────────────

export interface IncidentWizardProps {
  readonly schema: ModuleSchema
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  /** The site's local date, for the "not in the future" check. */
  readonly today: string

  /** Present when editing. Sensitive fields arrive sealed and are opened here. */
  readonly incidentId?: string | undefined
  readonly sealedValues?: Record<string, unknown> | undefined
  readonly notifiedAt?: string | null | undefined
  readonly injurySchema?: ModuleSchema | undefined
  readonly raisedActions?: readonly TrackedAction[] | undefined
  readonly blockers?: readonly ClosureBlocker[] | undefined
  readonly stageControl?: React.ReactNode | undefined

  readonly canEdit: boolean
  readonly submitLabel: string
  /** Raise the drafted corrective actions once the incident has an id. */
  readonly onRaiseActions: (
    incidentId: string,
    drafts: readonly CapaDraft[],
  ) => Promise<{ ok: boolean; message: string }>
}

export function IncidentWizard({
  schema,
  siteOptions,
  userOptions,
  today,
  incidentId,
  sealedValues,
  notifiedAt = null,
  injurySchema,
  raisedActions = [],
  blockers = [],
  stageControl,
  canEdit,
  submitLabel,
  onRaiseActions,
}: IncidentWizardProps) {
  const router = useRouter()

  const [initialValues, setInitialValues] = useState<Record<string, unknown> | null>(
    sealedValues ? null : {},
  )
  const [withheld, setWithheld] = useState<readonly string[]>([])
  const [keyError, setKeyError] = useState<string | null>(null)

  const [stepIndex, setStepIndex] = useState(0)
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notifying, setNotifying] = useState(false)
  const [notified, setNotified] = useState<string | null>(notifiedAt ?? null)

  const [drafts, setDrafts] = useState<readonly CapaDraft[]>([])

  // The id allocated by a successful create on this page.
  //
  // Remembered so that a second save is an UPDATE and not a second incident. Anything
  // after the create can still fail — raising the corrective actions, most obviously —
  // and the natural response to an error message is to press save again. Without this,
  // that produces two records of the same event with two reference numbers, which is the
  // one mistake that cannot be corrected afterwards: both numbers have already been
  // quoted by then.
  const [createdId, setCreatedId] = useState<string | null>(null)
  const recordId = incidentId ?? createdId

  // Values the wizard renders itself rather than handing to SchemaForm. Held in React
  // state, not in the DOM, because the date/time pair is two inputs for one stored field
  // and the person lists are rows for one stored string — neither maps to a single
  // control the shared renderer could own.
  const [occurredDate, setOccurredDate] = useState('')
  const [occurredTime, setOccurredTime] = useState('')
  const [affectedPersonnel, setAffectedPersonnel] = useState('')
  const [investigationTeam, setInvestigationTeam] = useState('')

  const forms = useRef<Partial<Record<StepKey, HTMLFormElement | null>>>({})
  const [values, setValues] = useState<Record<string, unknown>>({})

  // Stable ref setters. An inline arrow would be a new function on every keystroke, so
  // React would detach and reattach all six form refs on each one.
  const stepRefs = useMemo(() => {
    const setters = {} as Record<StepKey, (element: HTMLFormElement | null) => void>
    for (const key of STEP_KEYS) {
      setters[key] = (element) => {
        forms.current[key] = element
      }
    }
    return setters
  }, [])

  // Fetched once per tab. Warmed on mount rather than lazily at save, so a member whose
  // session has expired finds out before typing an account of what happened, not after.
  useEffect(() => {
    let cancelled = false
    void ensureKeys().catch((caught: unknown) => {
      if (!cancelled) {
        setKeyError(caught instanceof Error ? caught.message : new NotUnlocked().message)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Open the sealed values. Until this finishes there is nothing sensible to render, so
  // the form waits rather than putting envelope strings into inputs.
  //
  // Hydrated ONCE per incident. These pages are `force-dynamic`, so any `router.refresh`
  // — recording a statutory notification, or a stage transition — sends a fresh copy of
  // the record down. Re-seeding on that would reset the date, the personnel and the team
  // to what is stored and quietly discard whatever had been typed since. The narrative
  // survives such a refresh regardless, because SchemaForm reads its seed only at mount;
  // this makes the wizard's own controls behave the same way.
  const hydratedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!sealedValues) return
    if (hydratedFor.current === (incidentId ?? '')) return
    hydratedFor.current = incidentId ?? ''
    let cancelled = false

    void openForRead(sealedValues, schema, 'incidents')
      .then((result) => {
        if (cancelled) return
        setInitialValues(result.doc)
        setWithheld(result.withheld)

        const moment = splitOccurredAt(result.doc['occurredAt'])
        setOccurredDate(moment.date)
        setOccurredTime(moment.time)
        setAffectedPersonnel(stringOf(result.doc['affectedPersonnel']))
        setInvestigationTeam(stringOf(result.doc['investigationTeam']))
        setValues(result.doc)
      })
      .catch(() => {
        if (!cancelled) setMessage('Could not decrypt this incident’s narrative fields.')
      })

    return () => {
      cancelled = true
    }
  }, [sealedValues, schema, incidentId])

  const bespoke = useMemo(
    () => ({ occurredDate, occurredTime, affectedPersonnel, investigationTeam }),
    [occurredDate, occurredTime, affectedPersonnel, investigationTeam],
  )

  const collect = useCallback(
    () => collectValues(schema, forms.current, bespoke),
    [schema, bespoke],
  )

  // Re-read every step on any change anywhere. That is what lets a condition declared on
  // one step's field be evaluated against an answer given on another — the one thing a
  // per-step form cannot work out for itself.
  const refresh = useCallback(() => setValues(collect()), [collect])

  useEffect(() => {
    if (initialValues !== null) refresh()
  }, [initialValues, bespoke, refresh])

  if (keyError) {
    return (
      <div role="alert" className="card mt-6 p-5 text-sm text-ink-700">
        {keyError}
      </div>
    )
  }

  if (initialValues === null) {
    return <p className="mt-6 text-sm text-ink-500">Decrypting…</p>
  }

  const step = WIZARD_STEPS[stepIndex] ?? WIZARD_STEPS[0]!
  const disabled = !canEdit || busy

  async function save() {
    setBusy(true)
    setErrors([])
    setMessage(null)

    try {
      const submitted = collect()

      // Validated here, in full, because this is the last point at which a sealed field
      // is still readable. The server can only confirm afterwards that it is sealed.
      const schemaErrors = validateAgainstSchema(schema, submitted)
      const rejected = new Set(schemaErrors.map((e) => e.field))
      const crossFieldErrors = incidentCrossFieldErrors(submitted, today).filter(
        // One mistake, one message.
        (e) => !rejected.has(e.field),
      )
      const found = [...schemaErrors, ...crossFieldErrors]

      if (found.length > 0) {
        setErrors(found)
        jumpToFirstError(found)
        setMessage(
          `${found.length} ${found.length === 1 ? 'answer needs' : 'answers need'} attention. ` +
            `Nothing was saved.`,
        )
        return
      }

      const sealed = await sealForWrite(submitted, schema, 'incidents')

      const res = await fetch(recordId ? `/api/incidents/${recordId}` : '/api/incidents', {
        method: recordId ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sealed),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: FieldError[]
          message?: string
        }
        if (body.fieldErrors?.length) {
          setErrors(body.fieldErrors)
          jumpToFirstError(body.fieldErrors)
        }
        setMessage(body.message ?? 'The incident could not be saved.')
        return
      }

      const body = (await res.json()) as { id?: string; refNo?: string }
      const savedId = body.id ?? recordId
      if (body.id) setCreatedId(body.id)

      // Actions are raised only after the incident is stored, and only once it has an id
      // for them to point back at. A failure here is reported rather than swallowed: the
      // incident IS saved at this point, and saying "saved" while a corrective action
      // silently went nowhere is how work gets lost.
      let actionsOk = true
      let actionMessage = ''
      const usable = drafts.filter((d) => d.title.trim() !== '')
      if (savedId && usable.length > 0) {
        const raised = await onRaiseActions(savedId, usable)
        actionsOk = raised.ok
        actionMessage = ` ${raised.message}`
        if (raised.ok) setDrafts([])
      }

      setMessage((body.refNo ? `Reported as ${body.refNo}.` : 'Changes saved.') + actionMessage)

      // Stay put when the actions did not land, so the drafts are still on screen to
      // retry — the incident is already stored under `createdId`, so pressing save again
      // updates it rather than filing a second one.
      if (!actionsOk) return
      if (body.id) router.push(`/incidents/${body.id}/edit`)
      else router.refresh()
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked ? caught.message : 'Something went wrong. Nothing was saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  function jumpToFirstError(found: readonly FieldError[]) {
    const first = found[0]
    if (!first) return
    const target = STEP_KEYS.indexOf(stepOfKey(schema, first.field))
    if (target >= 0) setStepIndex(target)
  }

  async function recordNotification() {
    if (!recordId) return
    setNotifying(true)
    try {
      const res = await fetch(`/api/incidents/${recordId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'recordNotification' }),
      })
      if (!res.ok) throw new Error('The notification could not be recorded.')
      setNotified(new Date().toISOString())
      router.refresh()
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'The notification was not recorded.')
    } finally {
      setNotifying(false)
    }
  }

  const shared = {
    schema,
    values,
    initialValues,
    errors,
    siteOptions,
    userOptions,
    disabled,
  } as const

  return (
    // One handler for every input under it: React's change events bubble, so a keystroke
    // anywhere refreshes the cross-step view of the record without each step reporting up.
    <div className="mt-6" onChange={refresh}>
      <ol className="card mb-6 flex flex-wrap gap-1 p-2">
        {WIZARD_STEPS.map((definition, index) => {
          const active = index === stepIndex
          const behind = index < stepIndex
          return (
            <li key={definition.key} className="flex flex-1 basis-28">
              <button
                type="button"
                onClick={() => setStepIndex(index)}
                aria-current={active ? 'step' : undefined}
                className={`flex w-full items-center justify-center gap-2 rounded-2xl px-3 py-2 text-xs font-bold transition ${
                  active
                    ? 'bg-brand-600 text-white shadow-clay-brand'
                    : behind
                      ? 'bg-brand-50 text-brand-700'
                      : 'text-ink-500 hover:bg-clay-100'
                }`}
              >
                <span
                  className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10px] ${
                    active
                      ? 'bg-white/25'
                      : behind
                        ? 'bg-brand-600 text-white'
                        : 'bg-clay-200 text-ink-500'
                  }`}
                >
                  {behind ? <Check size={12} /> : index + 1}
                </span>
                <span className="hidden truncate sm:inline">{definition.label}</span>
              </button>
            </li>
          )
        })}
      </ol>

      {message && (
        <div
          role="status"
          className="mb-5 rounded-2xl border p-3 text-sm"
          style={{ borderColor: 'var(--color-border)' }}
        >
          {message}
        </div>
      )}

      {withheld.length > 0 && (
        <div
          role="note"
          className="mb-5 rounded-2xl border p-3 text-sm"
          style={{ borderColor: 'var(--color-severity-medium)' }}
        >
          {/* Saying so matters: an empty narrative box that silently overwrote real
              content on save would destroy the account of what happened. */}
          {withheld.length} field{withheld.length === 1 ? '' : 's'} could not be decrypted and{' '}
          {withheld.length === 1 ? 'is' : 'are'} shown empty. Saving now would replace{' '}
          {withheld.length === 1 ? 'it' : 'them'} — ask someone who holds the key.
        </div>
      )}

      {/* Every step stays mounted. `hidden` takes the inactive ones out of the page and
          out of the accessibility tree while leaving their values intact and readable. */}
      {WIZARD_STEPS.map((definition, index) => (
        <div key={definition.key} hidden={index !== stepIndex}>
          <StepPanel icon={definition.icon} title={definition.label} hint={definition.hint}>
            {definition.key === 'initial' && (
              <StepInitial
                {...shared}
                formRef={stepRefs.initial}
                occurredDate={occurredDate}
                occurredTime={occurredTime}
                onOccurredDate={setOccurredDate}
                onOccurredTime={setOccurredTime}
                affectedPersonnel={affectedPersonnel}
                onAffectedPersonnel={setAffectedPersonnel}
              />
            )}
            {definition.key === 'team' && (
              <StepTeam
                {...shared}
                formRef={stepRefs.team}
                team={investigationTeam}
                onTeam={setInvestigationTeam}
              />
            )}
            {definition.key === 'investigation' && (
              <StepInvestigation
                {...shared}
                formRef={stepRefs.investigation}
                notifiedAt={notified}
                notifying={notifying}
                {...(recordId ? { onRecordNotification: () => void recordNotification() } : {})}
              />
            )}
            {definition.key === 'capa' && (
              <StepCapa
                drafts={drafts}
                onDrafts={setDrafts}
                raised={raisedActions}
                userOptions={userOptions}
                disabled={disabled}
                incidentExists={recordId !== null}
              />
            )}
            {definition.key === 'injuries' && (
              <StepInjuries
                {...shared}
                formRef={stepRefs.injuries}
                incidentId={incidentId}
                injurySchema={injurySchema}
                canEdit={canEdit}
              />
            )}
            {definition.key === 'horizontal' && (
              <StepHorizontal
                {...shared}
                formRef={stepRefs.horizontal}
                blockers={blockers}
                stageControl={stageControl}
              />
            )}
          </StepPanel>
        </div>
      ))}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className="btn-ghost"
          disabled={stepIndex === 0}
          onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
        >
          <ChevronLeft size={16} /> Back
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {/* Save is offered on EVERY step, not only the last. An incident reported with
              what is known now beats a complete one filed next week, and a wizard that
              can only be saved at the end is a wizard people abandon halfway. */}
          {canEdit && (
            <button
              type="button"
              className="btn-primary"
              disabled={busy || withheld.length > 0}
              onClick={() => void save()}
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
              {/* Once a create has succeeded the button updates that record, so it stops
                  offering to file one. Leaving it saying "file this incident" would invite
                  exactly the duplicate `createdId` exists to prevent. */}
              {busy
                ? 'Encrypting and saving…'
                : createdId !== null && incidentId === undefined
                  ? 'Save changes'
                  : submitLabel}
            </button>
          )}
          <button
            type="button"
            className="btn-ghost"
            disabled={stepIndex === WIZARD_STEPS.length - 1}
            onClick={() => setStepIndex((i) => Math.min(WIZARD_STEPS.length - 1, i + 1))}
          >
            Next <ChevronRight size={16} />
          </button>
        </div>
      </div>

      <p className="mt-3 text-xs text-ink-500">
        Step {stepIndex + 1} of {WIZARD_STEPS.length} · {step.label}. Moving between steps keeps
        everything you have typed; only saving writes it.
      </p>
    </div>
  )
}

const stringOf = (value: unknown): string => (typeof value === 'string' ? value : '')

interface BespokeValues {
  readonly occurredDate: string
  readonly occurredTime: string
  readonly affectedPersonnel: string
  readonly investigationTeam: string
}

/**
 * The whole record, gathered from six forms and the wizard's own controls.
 *
 * Each step's inputs are read from its own form, then merged, so the schema decides what
 * exists and of what type — exactly as the single-form version did. The three bespoke
 * fields are layered on afterwards because they have no single control to read.
 */
function collectValues(
  schema: ModuleSchema,
  forms: Partial<Record<StepKey, HTMLFormElement | null>>,
  bespoke: BespokeValues,
): Record<string, unknown> {
  const merged = new FormData()
  for (const key of STEP_KEYS) {
    const form = forms[key]
    if (form) new FormData(form).forEach((value, name) => merged.append(name, value))
  }

  const values = readValues(schema, merged)

  // One stored instant from two inputs. Empty rather than a fabricated midnight when no
  // date was given, so the required-field check reports the real problem.
  const occurredAt = combineOccurredAt(bespoke.occurredDate, bespoke.occurredTime)
  if (occurredAt !== '') values['occurredAt'] = occurredAt

  if (bespoke.affectedPersonnel.trim() !== '') {
    values['affectedPersonnel'] = bespoke.affectedPersonnel
  }
  if (bespoke.investigationTeam.trim() !== '') {
    values['investigationTeam'] = bespoke.investigationTeam
  }

  return values
}

/** Read form values using the schema as the guide to what exists and its type. */
function readValues(schema: ModuleSchema, form: FormData): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const field of orderedFields(schema)) {
    switch (field.type) {
      case 'boolean':
        // An unchecked box submits nothing, which for a boolean means no rather than
        // unanswered.
        values[field.key] = form.get(field.key) !== null
        break
      case 'multiselect': {
        const all = form.getAll(field.key).filter((v): v is string => typeof v === 'string')
        if (all.length > 0) values[field.key] = all
        break
      }
      case 'number': {
        const raw = form.get(field.key)
        if (typeof raw === 'string' && raw.trim() !== '') values[field.key] = Number(raw)
        break
      }
      default: {
        const raw = form.get(field.key)
        if (typeof raw === 'string' && raw.trim() !== '') values[field.key] = raw.trim()
      }
    }
  }

  return values
}
