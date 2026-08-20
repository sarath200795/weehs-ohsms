'use server'

import { revalidatePath } from 'next/cache'
import { requirePrincipal } from '@/server/session'
import {
  DrillInvalid,
  createDrill,
  getDrillSchema,
  updateDrill,
  withdrawDrill,
} from '@/server/drills'
import { drillValuesFromForm, type DrillFormState } from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the drill form.
//
// These call the same createDrill / updateDrill any future API route will call, so
// there is ONE authorization path and one validation path rather than two. A form and
// an API request that disagree about who may write what is the classic way an
// escalation exists in only one of them.
//
// Server actions rather than a client fetch because `<form action={…}>` submits
// without JavaScript. A drill debrief gets written on a phone in a car park
// immediately after the drill, on whatever signal the site has, and a form that needs
// a hydrated bundle before it will submit is a form that loses somebody's numbers —
// which for this module means losing the one measurement the drill was run to produce.
//
// This file exports only async functions. The state shape, the initial value and the
// FormData reader live in ./form-state — a 'use server' module may not export
// anything else.
//
// ── There is no stage action here ────────────────────────────────────────────
//
// Moving a drill from planned to conducted to debriefed goes through
// advanceStageAction in app/_actions/stage.ts, which is generic over the module
// registry. A per-module copy would be a second place that decides whether a drill can
// skip its debrief.
// ─────────────────────────────────────────────────────────────────────────────

/** Turn any thrown error into form state rather than an error page. */
function asFormState(error: unknown): DrillFormState {
  if (error instanceof DrillInvalid) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, ref: null }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input the
  // user can correct in place, so it is shown as a message rather than pinned to a
  // field where there is no input for it to sit beside.
  return {
    ok: false,
    fieldErrors: [],
    message: error instanceof Error ? error.message : 'Something went wrong saving this drill',
    ref: null,
  }
}

export async function createDrillAction(
  _prev: DrillFormState,
  form: FormData,
): Promise<DrillFormState> {
  try {
    const principal = await requirePrincipal()
    // The schema is fetched before reading the form because the schema is what says
    // which fields exist and which are numeric. Reading the form against a hard-coded
    // field list would drift the moment an org adds a field.
    const schema = await getDrillSchema(principal)
    const { ref } = await createDrill(principal, drillValuesFromForm(schema, form))

    revalidatePath('/drills')
    return { ok: true, fieldErrors: [], message: `Drill ${ref} recorded`, ref }
  } catch (error) {
    return asFormState(error)
  }
}

export async function updateDrillAction(
  id: string,
  _prev: DrillFormState,
  form: FormData,
): Promise<DrillFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getDrillSchema(principal)
    await updateDrill(principal, id, drillValuesFromForm(schema, form))

    revalidatePath('/drills')
    revalidatePath(`/drills/${id}/edit`)
    return { ok: true, fieldErrors: [], message: 'Changes saved', ref: id }
  } catch (error) {
    return asFormState(error)
  }
}

/**
 * Withdraw a drill record.
 *
 * Soft delete only — the record keeps its history and stops appearing in the
 * programme. Nothing in this module can destroy the evidence that an evacuation did
 * not work, and `delete:drill` is narrower than edit so a Site Admin cannot reach this
 * at all.
 */
export async function withdrawDrillAction(
  id: string,
  _prev: DrillFormState,
  _form: FormData,
): Promise<DrillFormState> {
  try {
    const principal = await requirePrincipal()
    await withdrawDrill(principal, id)
    revalidatePath('/drills')
    return { ok: true, fieldErrors: [], message: 'Drill record withdrawn', ref: null }
  } catch (error) {
    return asFormState(error)
  }
}
