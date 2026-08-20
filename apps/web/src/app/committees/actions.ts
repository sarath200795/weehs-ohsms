'use server'

import { revalidatePath } from 'next/cache'
import { requirePrincipal } from '@/server/session'
import {
  CommitteeInvalid,
  createCommittee,
  getCommitteeSchema,
  setCommitteeMembers,
  setCommitteeStatus,
  setMeetingStatus,
  updateCommittee,
  withdrawCommittee,
  withdrawMeeting,
} from '@/server/committees'
import type { CommitteeMember } from '@weehs/domain'
import {
  committeeValuesFromForm,
  type CommitteeFormState,
  type RosterFormState,
} from './form-state'
import type { StageActionState } from '@/app/_actions/stage-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the committee form, the roster editor and the two stage
// controls.
//
// These call the same createCommittee / updateCommittee / setCommitteeMembers the API
// routes call, so there is ONE authorization path and one validation path. A form and
// an API route that disagree about who may write what is the classic way an escalation
// exists in only one of them — and here the disagreement would be about who may change
// the membership of a statutory committee.
//
// Server actions rather than a client fetch, because `<form action={…}>` submits
// without JavaScript. The exception is the MEETING form, which cannot be a server
// action: its minutes must be encrypted in the browser before they leave it, and a
// server action's payload is a form the server reads. That form posts to
// /api/committees/[id]/meetings instead. See committee-meeting-form.tsx.
//
// This file exports only async functions. The state shapes and the FormData reader live
// in ./form-state — a 'use server' module may not export anything else.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Turn any thrown error into form state rather than an error page.
 *
 * `values` echoes what was submitted so a rejected form redisplays it. Losing a page of
 * committee detail to a validation error is how people learn to stop filling forms in
 * properly.
 */
function asFormState(error: unknown, values: Record<string, unknown>): CommitteeFormState {
  if (error instanceof CommitteeInvalid) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, values, id: null }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input the
  // user can correct in place, so it is shown as a message rather than pinned to a field.
  const message =
    error instanceof Error ? error.message : 'Something went wrong saving this committee'
  return { ok: false, fieldErrors: [], message, values, id: null }
}

export async function createCommitteeAction(
  _prev: CommitteeFormState,
  form: FormData,
): Promise<CommitteeFormState> {
  let values: Record<string, unknown> = {}
  try {
    const principal = await requirePrincipal()
    // The schema is fetched before reading the form because the schema is what says
    // which fields exist and which are numeric. Reading the form against a hard-coded
    // field list would drift the moment an org adds one.
    const schema = await getCommitteeSchema(principal)
    values = committeeValuesFromForm(schema, form)

    const { id } = await createCommittee(principal, values)
    revalidatePath('/committees')
    return {
      ok: true,
      fieldErrors: [],
      message:
        'Committee constituted. It starts as “being formed” and takes on its meeting obligation ' +
        'when you appoint its members and make it active.',
      values: {},
      id,
    }
  } catch (error) {
    return asFormState(error, values)
  }
}

export async function updateCommitteeAction(
  id: string,
  _prev: CommitteeFormState,
  form: FormData,
): Promise<CommitteeFormState> {
  let values: Record<string, unknown> = {}
  try {
    const principal = await requirePrincipal()
    const schema = await getCommitteeSchema(principal)
    values = committeeValuesFromForm(schema, form)

    await updateCommittee(principal, id, values)
    revalidatePath('/committees')
    return { ok: true, fieldErrors: [], message: 'Changes saved', values, id }
  } catch (error) {
    return asFormState(error, values)
  }
}

/**
 * Save the roster.
 *
 * The rows arrive as one JSON field rather than as `member.0.name`-style keys. A
 * repeating editor needs JavaScript to add and remove rows regardless, so there is no
 * no-JS submission to preserve here — and indexed form keys would need a parser on this
 * side that could disagree with the builder on the other. One JSON payload has one
 * shape, and `validateRoster` in the domain is what decides whether it is usable.
 */
export async function setCommitteeMembersAction(
  id: string,
  _prev: RosterFormState,
  form: FormData,
): Promise<RosterFormState> {
  try {
    const principal = await requirePrincipal()

    const raw = form.get('roster')
    if (typeof raw !== 'string' || raw.trim() === '') {
      return { ok: false, fieldErrors: [], message: 'No roster was submitted.' }
    }

    let members: readonly CommitteeMember[]
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) throw new Error('not a list')
      members = parsed as readonly CommitteeMember[]
    } catch {
      return {
        ok: false,
        fieldErrors: [],
        message: 'The roster could not be read. Reload the page and try again.',
      }
    }

    await setCommitteeMembers(principal, id, members)
    revalidatePath('/committees')
    return { ok: true, fieldErrors: [], message: 'Roster saved' }
  } catch (error) {
    if (error instanceof CommitteeInvalid) {
      return { ok: false, fieldErrors: error.fieldErrors, message: null }
    }
    return {
      ok: false,
      fieldErrors: [],
      message: error instanceof Error ? error.message : 'The roster could not be saved.',
    }
  }
}

/**
 * Move a committee along its lifecycle.
 *
 * Reuses the shared StageActionState shape so the existing StageControl component
 * renders it — the control is generic over any module's workflow, which is the point of
 * having one.
 */
export async function setCommitteeStatusAction(
  id: string,
  _prev: StageActionState,
  form: FormData,
): Promise<StageActionState> {
  try {
    const principal = await requirePrincipal()

    const to = String(form.get('to') ?? '').trim()
    if (to === '') {
      return { ok: false, status: null, message: 'Choose the stage to move this committee to.' }
    }
    const reason = String(form.get('reason') ?? '').trim()

    const { status } = await setCommitteeStatus(principal, id, to, reason === '' ? null : reason)
    revalidatePath('/committees')
    return { ok: true, status, message: `Moved to ${status}.` }
  } catch (error) {
    return {
      ok: false,
      status: null,
      message: error instanceof Error ? error.message : 'The stage could not be changed.',
    }
  }
}

/** Move a meeting from held → minutes circulated → closed. */
export async function setMeetingStatusAction(
  committeeId: string,
  meetingId: string,
  _prev: StageActionState,
  form: FormData,
): Promise<StageActionState> {
  try {
    const principal = await requirePrincipal()

    const to = String(form.get('to') ?? '').trim()
    if (to === '') {
      return { ok: false, status: null, message: 'Choose the stage to move this meeting to.' }
    }
    const reason = String(form.get('reason') ?? '').trim()

    const { status } = await setMeetingStatus(
      principal,
      committeeId,
      meetingId,
      to,
      reason === '' ? null : reason,
    )
    revalidatePath('/committees')
    return { ok: true, status, message: `Moved to ${status}.` }
  } catch (error) {
    return {
      ok: false,
      status: null,
      message: error instanceof Error ? error.message : 'The stage could not be changed.',
    }
  }
}

/**
 * Withdraw a committee from the register. Soft delete only.
 *
 * Distinct from dissolving it: dissolving records that the committee came to an end,
 * which is history worth keeping visible; withdrawing hides a record that should not
 * have been created. Nothing in this module can destroy a set of minutes.
 */
export async function withdrawCommitteeAction(
  id: string,
  _prev: CommitteeFormState,
  _form: FormData,
): Promise<CommitteeFormState> {
  try {
    const principal = await requirePrincipal()
    await withdrawCommittee(principal, id)
    revalidatePath('/committees')
    return { ok: true, fieldErrors: [], message: 'Committee withdrawn', values: {}, id: null }
  } catch (error) {
    return asFormState(error, {})
  }
}

export async function withdrawMeetingAction(
  committeeId: string,
  meetingId: string,
  _prev: StageActionState,
  _form: FormData,
): Promise<StageActionState> {
  try {
    const principal = await requirePrincipal()
    await withdrawMeeting(principal, committeeId, meetingId)
    revalidatePath('/committees')
    return { ok: true, status: null, message: 'Meeting withdrawn' }
  } catch (error) {
    return {
      ok: false,
      status: null,
      message: error instanceof Error ? error.message : 'The meeting could not be withdrawn.',
    }
  }
}
