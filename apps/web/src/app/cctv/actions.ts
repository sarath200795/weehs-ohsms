'use server'

import { revalidatePath } from 'next/cache'
import type { FieldDefinition, ModuleSchema } from '@weehs/domain'
import {
  CAMERA_STATUS_LABELS,
  FOOTAGE_REQUEST_STATUS_LABELS,
  isFootageRequestStatus,
} from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import {
  CctvInvalid,
  CctvTransitionRefused,
  createCamera,
  decideFootageRequest,
  getCctvSchema,
  recordHealthCheck,
  setCameraDefects,
  updateCamera,
} from '@/server/cctv'
import {
  EMPTY_FOOTAGE_DECISION_FORM_STATE,
  EMPTY_HEALTH_CHECK_FORM_STATE,
  type CameraFormState,
  type FootageDecisionFormState,
  type HealthCheckFormState,
} from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the CCTV forms.
//
// These call the SAME createCamera / updateCamera / recordHealthCheck /
// decideFootageRequest that any future API route calls, so there is one
// authorization path rather than two. A form and an API request that disagree about
// who may write what is the classic way an escalation appears in only one of them.
//
// Server actions rather than client fetch, because a `<form action={…}>` submits
// without JavaScript. Camera rounds happen in plant rooms and stairwells on bad
// connections, and a form that needs a hydrated bundle before it will submit is a
// form that loses someone's round.
//
// ── The one exception ───────────────────────────────────────────────────────
//
// RAISING a footage request is not here. Its justification and recipient are
// encrypted before they leave the device, and a server action's payload is a form
// the server itself reads — so that path is a client component posting sealed JSON
// to /api/cctv/footage-requests. DECIDING a request is here, because a decision
// carries no sealed field.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read a submission into values the schema validator understands.
 *
 * Coercion is driven by the SCHEMA rather than by a hardcoded list of camera
 * fields, because an org may add custom fields of any type. FormData is all
 * strings; a `number` field submitted as "30" must arrive as 30 or the validator
 * would reject it with "must be a number" — a validation error caused entirely by
 * the transport.
 *
 * Keys prefixed `hidden.` are skipped. SchemaForm submits the values of
 * conditionally-hidden fields under that prefix so nothing typed is lost when a
 * field is hidden and shown again; they are not part of the record.
 */
function readValues(schema: ModuleSchema, form: FormData): Record<string, unknown> {
  const byKey = new Map<string, FieldDefinition>(schema.fields.map((f) => [f.key, f]))
  const values: Record<string, unknown> = {}

  for (const key of new Set(form.keys())) {
    if (key.startsWith('hidden.')) continue

    const raw = form.getAll(key).filter((v): v is string => typeof v === 'string')
    const field = byKey.get(key)

    // An unrecognised key is passed through as text rather than dropped, so the
    // validator can report it. A stale form after a schema change is then
    // diagnosable instead of quietly losing what somebody typed.
    if (!field) {
      values[key] = raw[0] ?? ''
      continue
    }

    switch (field.type) {
      case 'multiselect':
        values[key] = raw
        break
      case 'boolean':
        // An unchecked checkbox submits nothing at all, so absence is false.
        values[key] = raw.includes('on') || raw.includes('true')
        break
      case 'number': {
        const first = raw[0] ?? ''
        // Blank means "not answered", not zero. Number('') is 0, and a retention of
        // zero days is a value nobody typed.
        values[key] = first.trim() === '' ? '' : Number(first)
        break
      }
      default:
        values[key] = raw[0] ?? ''
    }
  }

  // A boolean field the browser omitted entirely still has to reach the validator
  // as false, or "was it answered" and "was the answer no" become the same thing.
  for (const field of schema.fields) {
    if (field.type === 'boolean' && !(field.key in values)) values[field.key] = false
  }

  return values
}

/** Turn any thrown error into form state rather than an error page. */
function asCameraFormState(error: unknown): CameraFormState {
  if (error instanceof CctvInvalid) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, cameraName: null }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input the
  // user can correct in place, so it is shown as a message.
  return {
    ok: false,
    fieldErrors: [],
    message: error instanceof Error ? error.message : 'Something went wrong saving this camera',
    cameraName: null,
  }
}

export async function createCameraAction(
  _prev: CameraFormState,
  form: FormData,
): Promise<CameraFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getCctvSchema(principal)
    const { id } = await createCamera(principal, readValues(schema, form))
    revalidatePath('/cctv')
    return { ok: true, fieldErrors: [], message: `${id} added to the register`, cameraName: id }
  } catch (error) {
    return asCameraFormState(error)
  }
}

export async function updateCameraAction(
  name: string,
  _prev: CameraFormState,
  form: FormData,
): Promise<CameraFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getCctvSchema(principal)
    await updateCamera(principal, name, readValues(schema, form))
    revalidatePath('/cctv')
    revalidatePath(`/cctv/${name}/edit`)
    return { ok: true, fieldErrors: [], message: 'Changes saved', cameraName: name }
  } catch (error) {
    return asCameraFormState(error)
  }
}

/**
 * Record a check.
 *
 * The check writes the camera's reported status and its live defect list; there is
 * no lifecycle consequence to report any more, because there is no lifecycle. What
 * comes back is the plain fact the person holding the clipboard needs: what the
 * camera now says about itself, and whether that changed.
 */
export async function recordHealthCheckAction(
  name: string,
  _prev: HealthCheckFormState,
  form: FormData,
): Promise<HealthCheckFormState> {
  try {
    const principal = await requirePrincipal()
    const { status, statusChanged } = await recordHealthCheck(principal, name, {
      checkedOn: String(form.get('checkedOn') ?? ''),
      status: String(form.get('status') ?? ''),
      recording: String(form.get('recording') ?? ''),
      defects: form.getAll('defects').filter((v): v is string => typeof v === 'string'),
      note: String(form.get('note') ?? ''),
    })

    revalidatePath('/cctv')
    revalidatePath(`/cctv/${name}/edit`)

    return {
      ok: true,
      fieldErrors: [],
      statusChanged,
      message: statusChanged
        ? `Check recorded. ${name} is now “${CAMERA_STATUS_LABELS[status]}”.`
        : `Check recorded. ${name} stays “${CAMERA_STATUS_LABELS[status]}”.`,
    }
  } catch (error) {
    if (error instanceof CctvInvalid) {
      return { ...EMPTY_HEALTH_CHECK_FORM_STATE, fieldErrors: error.fieldErrors }
    }
    return {
      ...EMPTY_HEALTH_CHECK_FORM_STATE,
      message: error instanceof Error ? error.message : 'Could not record this check',
    }
  }
}

/**
 * Raise or clear the faults standing against a camera.
 *
 * The reference's second modal. Needed alongside the check because a fault a
 * contractor cleared between rounds has to be clearable without somebody claiming
 * they went out and looked at the camera.
 *
 * `defectReportedOn` is passed through only when the form actually sent one. An
 * absent key means "work it out", which is what applyCameraDefectReport does with
 * the reference's nextReportedOn rules; sending '' would instead mean "clear it",
 * and the two are different instructions.
 */
export async function setCameraDefectsAction(
  name: string,
  _prev: HealthCheckFormState,
  form: FormData,
): Promise<HealthCheckFormState> {
  try {
    const principal = await requirePrincipal()
    const defects = form.getAll('defects').filter((v): v is string => typeof v === 'string')
    const raw = form.get('defectReportedOn')

    const { defects: saved, defectReportedOn } = await setCameraDefects(principal, name, {
      defects,
      ...(typeof raw === 'string' ? { defectReportedOn: raw } : {}),
    })

    revalidatePath('/cctv')
    revalidatePath(`/cctv/${name}/edit`)

    return {
      ok: true,
      fieldErrors: [],
      statusChanged: false,
      message:
        saved.length === 0
          ? `Nothing is standing against ${name} now.`
          : `${saved.length} ${saved.length === 1 ? 'fault' : 'faults'} recorded against ${name}` +
            `${defectReportedOn === '' ? ', with no date' : `, reported ${defectReportedOn}`}.`,
    }
  } catch (error) {
    if (error instanceof CctvInvalid) {
      return { ...EMPTY_HEALTH_CHECK_FORM_STATE, fieldErrors: error.fieldErrors }
    }
    return {
      ...EMPTY_HEALTH_CHECK_FORM_STATE,
      message: error instanceof Error ? error.message : 'Could not record these faults',
    }
  }
}

/**
 * Approve, refuse, release or withdraw a footage request.
 *
 * A server action rather than a JSON route because nothing in a decision is sealed.
 * The reason IS stored in plaintext, and that is a deliberate limit rather than an
 * oversight: it is written by an approver about the request, and it is the field a
 * later audit reads to see why a disclosure was or was not made. It is recorded in
 * the module's report as a field that would be worth sealing if approvers start
 * naming people in it.
 */
export async function decideFootageRequestAction(
  id: string,
  _prev: FootageDecisionFormState,
  form: FormData,
): Promise<FootageDecisionFormState> {
  try {
    const principal = await requirePrincipal()
    const to = String(form.get('to') ?? '')
    const rawReason = String(form.get('reason') ?? '').trim()

    const { status } = await decideFootageRequest(
      principal,
      id,
      to,
      rawReason === '' ? null : rawReason,
    )

    revalidatePath('/cctv/requests')

    return {
      ok: true,
      fieldErrors: [],
      refusal: null,
      message: `Request is now “${
        isFootageRequestStatus(status) ? FOOTAGE_REQUEST_STATUS_LABELS[status] : status
      }”.`,
    }
  } catch (error) {
    if (error instanceof CctvTransitionRefused) {
      return {
        ...EMPTY_FOOTAGE_DECISION_FORM_STATE,
        refusal: error.refusal,
        message: error.message,
      }
    }
    if (error instanceof CctvInvalid) {
      return { ...EMPTY_FOOTAGE_DECISION_FORM_STATE, fieldErrors: error.fieldErrors }
    }
    return {
      ...EMPTY_FOOTAGE_DECISION_FORM_STATE,
      message: error instanceof Error ? error.message : 'Could not record this decision',
    }
  }
}
