'use server'

import { revalidatePath } from 'next/cache'
import {
  EQUIPMENT_STATUS_LABELS,
  type EquipmentStatus,
  type FieldDefinition,
  type ModuleSchema,
} from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import {
  EquipmentInvalid,
  createEquipment,
  getEquipmentSchema,
  reportDefect,
  setEquipmentStatus,
  updateEquipment,
} from '@/server/equipment'
import {
  EMPTY_DEFECT_FORM_STATE,
  type DefectFormState,
  type EquipmentFormState,
} from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the equipment forms.
//
// These call the SAME createEquipment / updateEquipment / reportDefect that any
// future API route will call, so there is one authorization path rather than two.
// A form and an API request that disagree about who may write what is the classic
// way an escalation appears in only one of them.
//
// Server actions rather than client fetch because a `<form action={…}>` submits
// without JavaScript. Inspection rounds happen in plant rooms and stairwells on
// bad connections, and a form that needs a hydrated bundle before it will submit
// is a form that loses someone's round.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read a submission into values the schema validator understands.
 *
 * Coercion is driven by the SCHEMA rather than by a hardcoded list of equipment
 * fields, because an org may add custom fields of any type. FormData is all
 * strings; a `number` field submitted as "6" must arrive as 6 or
 * validateAgainstSchema would reject it with "must be a number" — a validation
 * error caused entirely by the transport.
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

    // An unrecognised key is passed through as text rather than dropped, so
    // validateAgainstSchema can report it. A stale form after a schema change is
    // then diagnosable instead of quietly losing what someone typed.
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
        // Blank means "not answered", not zero. Number('') is 0, which would
        // record a real measurement of nothing.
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
function asFormState(error: unknown): EquipmentFormState {
  if (error instanceof EquipmentInvalid) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, serialNo: null }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input
  // the user can correct in place, so it is shown as a message.
  return {
    ok: false,
    fieldErrors: [],
    message: error instanceof Error ? error.message : 'Something went wrong saving this asset',
    serialNo: null,
  }
}

export async function createEquipmentAction(
  _prev: EquipmentFormState,
  form: FormData,
): Promise<EquipmentFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getEquipmentSchema(principal)
    const { id } = await createEquipment(principal, readValues(schema, form))
    revalidatePath('/equipment')
    return {
      ok: true,
      fieldErrors: [],
      message: `${id} added to the register`,
      serialNo: id,
    }
  } catch (error) {
    return asFormState(error)
  }
}

export async function updateEquipmentAction(
  serialNo: string,
  _prev: EquipmentFormState,
  form: FormData,
): Promise<EquipmentFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getEquipmentSchema(principal)
    await updateEquipment(principal, serialNo, readValues(schema, form))
    revalidatePath('/equipment')
    revalidatePath(`/equipment/${serialNo}/edit`)
    return { ok: true, fieldErrors: [], message: 'Changes saved', serialNo }
  } catch (error) {
    return asFormState(error)
  }
}

/**
 * Report a defect.
 *
 * The status consequence is decided by the domain, not here — this only reports
 * what happened, in the words the person holding the clipboard needs: whether the
 * asset is still fire cover or has gone into the refill queue.
 */
export async function reportDefectAction(
  serialNo: string,
  _prev: DefectFormState,
  form: FormData,
): Promise<DefectFormState> {
  try {
    const principal = await requirePrincipal()
    const code = String(form.get('code') ?? '')
    const note = String(form.get('note') ?? '')

    const { status, statusChanged } = await reportDefect(principal, serialNo, { code, note })

    revalidatePath('/equipment')
    revalidatePath(`/equipment/${serialNo}/edit`)

    return {
      ok: true,
      fieldErrors: [],
      statusChanged,
      message: statusChanged
        ? `Defect logged. ${serialNo} is now "${EQUIPMENT_STATUS_LABELS[status]}" and no longer ` +
          `counts as working fire cover until it comes back.`
        : `Defect logged. ${serialNo} stays in service — fix it in place.`,
    }
  } catch (error) {
    if (error instanceof EquipmentInvalid) {
      return { ...EMPTY_DEFECT_FORM_STATE, fieldErrors: error.fieldErrors }
    }
    return {
      ...EMPTY_DEFECT_FORM_STATE,
      message: error instanceof Error ? error.message : 'Could not log this defect',
    }
  }
}

/**
 * Move an asset along the service pipeline.
 *
 * Needed because a defect that sends a cylinder for refill has to have a way back:
 * without this the refill queue only grows, and an asset that has been serviced
 * still reads as out of service.
 */
export async function setEquipmentStatusAction(
  serialNo: string,
  _prev: DefectFormState,
  form: FormData,
): Promise<DefectFormState> {
  try {
    const principal = await requirePrincipal()
    const status = String(form.get('status') ?? '')
    await setEquipmentStatus(principal, serialNo, status)

    revalidatePath('/equipment')
    revalidatePath(`/equipment/${serialNo}/edit`)

    return {
      ok: true,
      fieldErrors: [],
      statusChanged: true,
      message: `${serialNo} is now "${
        EQUIPMENT_STATUS_LABELS[status as EquipmentStatus] ?? status
      }"`,
    }
  } catch (error) {
    if (error instanceof EquipmentInvalid) {
      return { ...EMPTY_DEFECT_FORM_STATE, fieldErrors: error.fieldErrors }
    }
    return {
      ...EMPTY_DEFECT_FORM_STATE,
      message: error instanceof Error ? error.message : 'Could not change the status',
    }
  }
}
