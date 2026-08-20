'use server'

import { revalidatePath } from 'next/cache'
import type { FieldDefinition, ModuleSchema } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import {
  AuditInvalid,
  advanceAuditStage,
  createAudit,
  getAuditSchema,
  updateAudit,
} from '@/server/audits'
import { EMPTY_AUDIT_FORM_STATE, type AuditFormState } from './form-state'
import { EMPTY_STAGE_STATE, type StageActionState } from '@/app/_actions/stage-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the audit form and its stage control.
//
// These call the SAME createAudit / updateAudit / advanceAuditStage that the JSON
// routes call, so there is one authorization path rather than two. A form and an
// API request that disagree about who may write what is the classic way an
// escalation appears in only one of them.
//
// Server actions rather than a client fetch because a `<form action={…}>` submits
// without JavaScript, and because nothing on an AUDIT is encrypted — every field
// is plain (see the header of schemas/internal-audit.ts), so the browser has
// nothing to seal and no reason to hold the submission. FINDINGS are the
// opposite: their narrative fields are sealed in the browser, so they go through
// /api/audits/[id]/findings instead. The split is not arbitrary, it follows the
// sensitivity.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read a submission into values the schema validator understands.
 *
 * Coercion is driven by the SCHEMA rather than a hardcoded list of audit fields,
 * because an org may add custom fields of any type. FormData is all strings; a
 * `number` field submitted as "6" must arrive as 6 or validateAgainstSchema would
 * reject it with "must be a number" — a validation error caused entirely by the
 * transport.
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
    // then diagnosable instead of quietly losing what somebody typed.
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
function asFormState(error: unknown): AuditFormState {
  if (error instanceof AuditInvalid) {
    return { ...EMPTY_AUDIT_FORM_STATE, fieldErrors: error.fieldErrors }
  }
  // A refusal or a missing schema belongs to the request as a whole, not to one
  // input the user can correct in place, so it is shown as a message.
  return {
    ...EMPTY_AUDIT_FORM_STATE,
    message: error instanceof Error ? error.message : 'Something went wrong saving this audit',
  }
}

export async function createAuditAction(
  _prev: AuditFormState,
  form: FormData,
): Promise<AuditFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getAuditSchema(principal)
    const { id, refNo } = await createAudit(principal, readValues(schema, form))
    revalidatePath('/audits')
    return {
      ok: true,
      fieldErrors: [],
      message: `Planned as ${refNo}`,
      auditId: id,
      refNo,
    }
  } catch (error) {
    return asFormState(error)
  }
}

export async function updateAuditAction(
  auditId: string,
  _prev: AuditFormState,
  form: FormData,
): Promise<AuditFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getAuditSchema(principal)
    await updateAudit(principal, auditId, readValues(schema, form))
    revalidatePath('/audits')
    revalidatePath(`/audits/${auditId}`)
    return { ok: true, fieldErrors: [], message: 'Changes saved', auditId, refNo: null }
  } catch (error) {
    return asFormState(error)
  }
}

/**
 * Move an audit through its workflow.
 *
 * Uses the shared StageActionState so the existing StageControl component drives
 * it unchanged — the module gets the progress trail, the backward-move reason box
 * and the SLA badge without a line of new UI. See advanceAuditStage for why the
 * shared `advanceStageAction` cannot be used directly yet.
 *
 * The audit id is bound by the caller rather than read from the form, so a crafted
 * POST cannot redirect a transition at another record.
 */
export async function advanceAuditStageAction(
  auditId: string,
  _prev: StageActionState,
  form: FormData,
): Promise<StageActionState> {
  try {
    const principal = await requirePrincipal()

    const to = String(form.get('to') ?? '').trim()
    if (to === '') {
      return { ...EMPTY_STAGE_STATE, message: 'Choose the stage to move this audit to.' }
    }

    const rawReason = String(form.get('reason') ?? '').trim()
    const { status } = await advanceAuditStage(
      principal,
      auditId,
      to,
      rawReason === '' ? null : rawReason,
    )

    revalidatePath('/audits')
    revalidatePath(`/audits/${auditId}`)

    return { ok: true, status, message: `Moved to ${status}.` }
  } catch (error) {
    return {
      ok: false,
      status: null,
      message: error instanceof Error ? error.message : 'The stage could not be changed.',
    }
  }
}
