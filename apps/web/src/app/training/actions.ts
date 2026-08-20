'use server'

import { revalidatePath } from 'next/cache'
import type { FieldDefinition, ModuleSchema } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import {
  TrainingInvalid,
  courseSchema,
  createCourse,
  createSession,
  retireCourse,
  sessionSchema,
  updateCourse,
  updateSession,
  withdrawRecord,
} from '@/server/training'
import { EMPTY_TRAINING_FORM_STATE, type TrainingFormState } from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the course and session forms.
//
// These call the SAME createCourse / createSession / updateSession that
// /api/training/* would, so there is one authorization path rather than two. A form
// and an API request that disagree about who may write what is the classic way an
// escalation appears in only one of them.
//
// Server actions rather than client fetch because a `<form action={…}>` submits
// without JavaScript. Certification records are the exception and go through an API
// route instead — they have to be sealed in the browser first, which needs script by
// definition.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read a submission into values the schema validator understands.
 *
 * Coercion is driven by the SCHEMA rather than by a hardcoded field list, because an
 * org may add custom fields of any type. FormData is all strings; a `number` field
 * submitted as "36" must arrive as 36 or `validateAgainstSchema` would reject it with
 * "must be a number" — a validation error caused entirely by the transport.
 *
 * Keys prefixed `hidden.` are skipped. SchemaForm submits the values of
 * conditionally-hidden fields under that prefix so nothing typed is lost when a field
 * is hidden and shown again; they are not part of the record.
 */
function readValues(schema: ModuleSchema, form: FormData): Record<string, unknown> {
  const byKey = new Map<string, FieldDefinition>(schema.fields.map((f) => [f.key, f]))
  const values: Record<string, unknown> = {}

  for (const key of new Set(form.keys())) {
    if (key.startsWith('hidden.')) continue

    const raw = form.getAll(key).filter((v): v is string => typeof v === 'string')
    const field = byKey.get(key)

    // An unrecognised key is passed through as text rather than dropped, so
    // validateAgainstSchema can report it. A stale form after a schema change is then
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
        // Blank means "not answered", not zero. `Number('')` is 0, and for a validity
        // period a zero is the one wrong answer that changes the meaning of the whole
        // course — see validityPeriodOf.
        values[key] = first.trim() === '' ? '' : Number(first)
        break
      }
      default:
        values[key] = raw[0] ?? ''
    }
  }

  // A boolean field the browser omitted entirely still has to reach the validator as
  // false, or "was it answered" and "was the answer no" become the same thing.
  for (const field of schema.fields) {
    if (field.type === 'boolean' && !(field.key in values)) values[field.key] = false
  }

  // A multiselect with nothing chosen submits nothing, and the cross-field rule about
  // a mandatory course applying to nobody has to see the empty list rather than an
  // absent key.
  for (const field of schema.fields) {
    if (field.type === 'multiselect' && !(field.key in values)) values[field.key] = []
  }

  return values
}

/** Turn any thrown error into form state rather than an error page. */
function asFormState(error: unknown): TrainingFormState {
  if (error instanceof TrainingInvalid) {
    return { ...EMPTY_TRAINING_FORM_STATE, fieldErrors: error.fieldErrors }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input the
  // user can correct in place, so it is shown as a message. The catalogue refusal in
  // particular is a paragraph explaining the boundary, and losing it would leave a
  // Region Admin reading "forbidden" against a form they can see.
  return {
    ...EMPTY_TRAINING_FORM_STATE,
    message: error instanceof Error ? error.message : 'Something went wrong saving this',
  }
}

// ── Courses ──────────────────────────────────────────────────────────────────

export async function createCourseAction(
  _prev: TrainingFormState,
  form: FormData,
): Promise<TrainingFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await courseSchema(principal)
    const { code } = await createCourse(principal, readValues(schema, form))
    revalidatePath('/training/courses')
    revalidatePath('/training')
    return { ok: true, fieldErrors: [], message: `${code} added to the catalogue`, id: code }
  } catch (error) {
    return asFormState(error)
  }
}

export async function updateCourseAction(
  code: string,
  _prev: TrainingFormState,
  form: FormData,
): Promise<TrainingFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await courseSchema(principal)
    await updateCourse(principal, code, readValues(schema, form))
    revalidatePath('/training/courses')
    revalidatePath('/training')
    return {
      ok: true,
      fieldErrors: [],
      // Said out loud because it is the question anyone editing a validity period
      // asks next, and guessing wrong about it is a compliance error.
      message:
        'Changes saved. Certificates already issued keep the expiry date they were issued with — ' +
        'this affects records created from now on.',
      id: code,
    }
  } catch (error) {
    return asFormState(error)
  }
}

export async function retireCourseAction(code: string): Promise<TrainingFormState> {
  try {
    const principal = await requirePrincipal()
    await retireCourse(principal, code)
    revalidatePath('/training/courses')
    revalidatePath('/training')
    return {
      ok: true,
      fieldErrors: [],
      message: `${code} retired. Certifications already issued under it keep their history.`,
      id: code,
    }
  } catch (error) {
    return asFormState(error)
  }
}

// ── Sessions ─────────────────────────────────────────────────────────────────

export async function createSessionAction(
  _prev: TrainingFormState,
  form: FormData,
): Promise<TrainingFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await sessionSchema(principal)
    const { id } = await createSession(principal, readValues(schema, form))
    revalidatePath('/training/sessions')
    revalidatePath('/training')
    return { ok: true, fieldErrors: [], message: 'Session recorded', id }
  } catch (error) {
    return asFormState(error)
  }
}

export async function updateSessionAction(
  id: string,
  _prev: TrainingFormState,
  form: FormData,
): Promise<TrainingFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await sessionSchema(principal)
    await updateSession(principal, id, readValues(schema, form))
    revalidatePath('/training/sessions')
    revalidatePath(`/training/sessions/${id}/edit`)
    revalidatePath('/training')
    return { ok: true, fieldErrors: [], message: 'Changes saved', id }
  } catch (error) {
    return asFormState(error)
  }
}

// ── Records ──────────────────────────────────────────────────────────────────

/**
 * Withdraw a certification.
 *
 * Creating one goes through /api/training/records because it must be sealed in the
 * browser. Withdrawing one does not touch a sealed value at all, so it stays a server
 * action and keeps working without script.
 */
export async function withdrawRecordAction(id: string): Promise<TrainingFormState> {
  try {
    const principal = await requirePrincipal()
    await withdrawRecord(principal, id)
    revalidatePath('/training')
    revalidatePath('/training/records')
    return { ok: true, fieldErrors: [], message: 'Certification withdrawn', id }
  } catch (error) {
    return asFormState(error)
  }
}
