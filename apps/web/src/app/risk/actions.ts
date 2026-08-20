'use server'

import { revalidatePath } from 'next/cache'
import { requirePrincipal } from '@/server/session'
import {
  RiskValidationFailed,
  createRiskAssessment,
  riskFormContext,
  updateRiskAssessment,
  withdrawRiskAssessment,
} from '@/server/risk'
import { riskValuesFromForm, type RiskFormState } from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the risk assessment form.
//
// These call the same createRiskAssessment / updateRiskAssessment any other entry
// point would, so there is ONE authorization path and one validation path rather
// than two. A form and an API route that disagree about who may write what is the
// classic way an escalation exists in only one of them — and here the disagreement
// would be about the Site Admin boundary, which is the whole point of the module.
//
// Server actions rather than a client fetch because `<form action={…}>` submits
// without JavaScript. A risk assessment gets filled in on a phone while walking a
// warehouse floor, and a form that needs a hydrated bundle before it will submit is
// a form that loses somebody's work.
//
// This file exports only async functions. The state shape, the initial value and
// the FormData reader live in ./form-state — a 'use server' module may not export
// anything else.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Turn any thrown error into form state rather than an error page.
 *
 * `values` echoes what was submitted so a rejected form redisplays it. Losing a
 * page of hazard narrative to a validation error is how people learn to stop
 * filling the form in properly.
 */
function asFormState(error: unknown, values: Record<string, unknown>): RiskFormState {
  if (error instanceof RiskValidationFailed) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, values }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input the
  // assessor can correct in place, so it is shown as a message rather than pinned
  // to a field.
  const message =
    error instanceof Error ? error.message : 'Something went wrong saving this risk assessment'
  return { ok: false, fieldErrors: [], message, values }
}

export async function createRiskAction(
  _prev: RiskFormState,
  form: FormData,
): Promise<RiskFormState> {
  let values: Record<string, unknown> = {}
  try {
    const principal = await requirePrincipal()
    // The schema is fetched before reading the form because the schema is what says
    // which fields exist and which are numeric. Reading the form against a
    // hard-coded field list would drift from the schema the moment an org adds one.
    const { schema } = await riskFormContext(principal)
    values = riskValuesFromForm(schema, form)

    const { ref } = await createRiskAssessment(principal, values)
    revalidatePath('/risk')
    return {
      ok: true,
      fieldErrors: [],
      message: `Risk assessment ${ref} created`,
      values: {},
    }
  } catch (error) {
    return asFormState(error, values)
  }
}

export async function updateRiskAction(
  id: string,
  _prev: RiskFormState,
  form: FormData,
): Promise<RiskFormState> {
  let values: Record<string, unknown> = {}
  try {
    const principal = await requirePrincipal()
    const { schema } = await riskFormContext(principal)
    values = riskValuesFromForm(schema, form)

    await updateRiskAssessment(principal, id, values)
    revalidatePath('/risk')
    return { ok: true, fieldErrors: [], message: 'Changes saved', values }
  } catch (error) {
    return asFormState(error, values)
  }
}

/**
 * Withdraw an assessment.
 *
 * Soft delete only — the record keeps its history and stops appearing in the
 * register. Nothing in this module can destroy a hazard record.
 */
export async function withdrawRiskAction(
  id: string,
  _prev: RiskFormState,
  _form: FormData,
): Promise<RiskFormState> {
  try {
    const principal = await requirePrincipal()
    await withdrawRiskAssessment(principal, id)
    revalidatePath('/risk')
    return { ok: true, fieldErrors: [], message: 'Assessment withdrawn', values: {} }
  } catch (error) {
    return asFormState(error, {})
  }
}
