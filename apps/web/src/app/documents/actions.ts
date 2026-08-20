'use server'

import { revalidatePath } from 'next/cache'
import type { RevisionInput } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import {
  DocumentActionRefused,
  DocumentInvalid,
  acknowledgeDocument,
  advanceDocumentStage,
  createDocument,
  getDocumentSchema,
  reviseDocument,
  setDocumentAudience,
  updateDocument,
  withdrawDocument,
} from '@/server/documents'
import {
  EMPTY_DOCUMENT_ACTION_STATE,
  documentValuesFromForm,
  type DocumentActionState,
  type DocumentFormState,
} from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the document register.
//
// Every one of these calls the SAME function any future API route would call, so
// there is one authorization path and one validation path rather than two. A form
// and an API request that disagree about who may write what is the classic way an
// escalation ends up existing in only one of them — and here the disagreement
// would be about whether an Employee can acknowledge, which is the whole point of
// the acknowledgement feature.
//
// Server actions rather than client fetch because a `<form action={…}>` submits
// without JavaScript. Somebody acknowledges a procedure on a phone in a plant room
// on a bad connection, and a form that needs a hydrated bundle before it will
// submit is a form that loses their acknowledgement.
// ─────────────────────────────────────────────────────────────────────────────

/** Turn any thrown error into form state rather than an error page. */
function asFormState(error: unknown): DocumentFormState {
  if (error instanceof DocumentInvalid) {
    return { ok: false, fieldErrors: error.fieldErrors, message: null, ref: null }
  }
  // A refusal or a conflict belongs to the request as a whole, not to one input
  // somebody can correct in place, so it is shown as a message.
  return {
    ok: false,
    fieldErrors: [],
    message: error instanceof Error ? error.message : 'Something went wrong saving this document',
    ref: null,
  }
}

/** The same, for the operations that are not schema forms. */
function asActionState(error: unknown, fallback: string): DocumentActionState {
  if (error instanceof DocumentActionRefused) {
    return { ok: false, code: error.code, message: error.message }
  }
  if (error instanceof DocumentInvalid) {
    return {
      ok: false,
      code: 'invalid',
      // Field-keyed messages have nowhere to land on a control that is not a
      // schema form, so they are joined rather than dropped. A refused action
      // with no visible reason anywhere reads as a broken button.
      message: error.fieldErrors.map((e) => e.message).join(' '),
    }
  }
  return {
    ok: false,
    code: null,
    message: error instanceof Error ? error.message : fallback,
  }
}

const refreshDocument = (ref: string) => {
  revalidatePath('/documents')
  revalidatePath(`/documents/${ref}`)
}

// ── The capture form ─────────────────────────────────────────────────────────

export async function createDocumentAction(
  _prev: DocumentFormState,
  form: FormData,
): Promise<DocumentFormState> {
  try {
    const principal = await requirePrincipal()
    // The schema is fetched before reading the form because the schema is what
    // says which fields exist and which are numeric. Reading the form against a
    // hardcoded field list would drift the moment an org adds one.
    const schema = await getDocumentSchema(principal)
    const { ref } = await createDocument(principal, documentValuesFromForm(schema, form))
    revalidatePath('/documents')
    return { ok: true, fieldErrors: [], message: `${ref} added to the register`, ref }
  } catch (error) {
    return asFormState(error)
  }
}

export async function updateDocumentAction(
  id: string,
  _prev: DocumentFormState,
  form: FormData,
): Promise<DocumentFormState> {
  try {
    const principal = await requirePrincipal()
    const schema = await getDocumentSchema(principal)
    await updateDocument(principal, id, documentValuesFromForm(schema, form))
    refreshDocument(id)
    revalidatePath(`/documents/${id}/edit`)
    return { ok: true, fieldErrors: [], message: 'Changes saved', ref: id }
  } catch (error) {
    return asFormState(error)
  }
}

// ── The lifecycle ────────────────────────────────────────────────────────────

/**
 * Move a document to another stage.
 *
 * The id is bound by the caller rather than read from the form, so a crafted POST
 * cannot redirect a transition at somebody else's document.
 */
export async function advanceDocumentStageAction(
  id: string,
  _prev: DocumentActionState,
  form: FormData,
): Promise<DocumentActionState> {
  try {
    const principal = await requirePrincipal()

    const to = String(form.get('to') ?? '').trim()
    if (to === '') {
      return { ...EMPTY_DOCUMENT_ACTION_STATE, message: 'Choose the stage to move this to.' }
    }

    const rawReason = String(form.get('reason') ?? '').trim()
    const { status } = await advanceDocumentStage(
      principal,
      id,
      to,
      rawReason === '' ? null : rawReason,
    )

    refreshDocument(id)
    return { ok: true, code: null, message: `Moved to ${status}.` }
  } catch (error) {
    return asActionState(error, 'The stage could not be changed.')
  }
}

/**
 * Open a new version.
 *
 * Only the version label is required. The new draft's dates are collected on its
 * own edit form, because a revision that had to declare its effective and review
 * dates before anyone had read it would be guessing at both.
 */
export async function reviseDocumentAction(
  id: string,
  _prev: DocumentActionState,
  form: FormData,
): Promise<DocumentActionState> {
  try {
    const principal = await requirePrincipal()

    const versionLabel = String(form.get('versionLabel') ?? '').trim()
    if (versionLabel === '') {
      return {
        ...EMPTY_DOCUMENT_ACTION_STATE,
        message: 'Give the new version a label, e.g. 3 or Rev C.',
      }
    }

    // Built explicitly rather than spread from the form. `RevisionInput` is
    // deliberately narrow — a revision restates content and dates, it does not
    // move the document or renumber it — and spreading would quietly widen it.
    const changes: RevisionInput = { versionLabel }

    const { ref } = await reviseDocument(principal, id, changes)
    refreshDocument(id)
    revalidatePath(`/documents/${ref}`)

    return {
      ok: true,
      code: 'revised',
      message:
        `Version ${versionLabel} opened as ${ref}. It is a draft with no acknowledgements — the ` +
        `version in force stays in force until this one is published.`,
    }
  } catch (error) {
    return asActionState(error, 'A new version could not be opened.')
  }
}

/**
 * Acknowledge a document.
 *
 * Takes no uid: the actor is the verified principal. An acknowledgement somebody
 * else can submit on your behalf is not evidence of anything.
 */
export async function acknowledgeDocumentAction(
  id: string,
  _prev: DocumentActionState,
  _form: FormData,
): Promise<DocumentActionState> {
  try {
    const principal = await requirePrincipal()
    await acknowledgeDocument(principal, id)
    refreshDocument(id)
    return {
      ok: true,
      code: 'acknowledged',
      message: 'Recorded. Your name is now against this version of the document.',
    }
  } catch (error) {
    return asActionState(error, 'Your acknowledgement could not be recorded.')
  }
}

/**
 * Set who must read this version.
 *
 * The list arrives as repeated `userId` values from a multi-select, which is what
 * a form submits without JavaScript.
 */
export async function setDocumentAudienceAction(
  id: string,
  _prev: DocumentActionState,
  form: FormData,
): Promise<DocumentActionState> {
  try {
    const principal = await requirePrincipal()
    const userIds = form.getAll('userId').filter((v): v is string => typeof v === 'string')
    const { required } = await setDocumentAudience(principal, id, userIds)
    refreshDocument(id)
    return {
      ok: true,
      code: 'audience_set',
      message:
        required === 0
          ? 'Nobody is required to read this. It will show as having no audience rather than as ' +
            'fully acknowledged.'
          : `${required} ${required === 1 ? 'person' : 'people'} must read this version.`,
    }
  } catch (error) {
    return asActionState(error, 'The audience could not be changed.')
  }
}

/**
 * Withdraw a document.
 *
 * Soft delete only — the record keeps its acknowledgement history and stops
 * appearing in the register. Nothing in this module can destroy a document record.
 */
export async function withdrawDocumentAction(
  id: string,
  _prev: DocumentActionState,
  _form: FormData,
): Promise<DocumentActionState> {
  try {
    const principal = await requirePrincipal()
    await withdrawDocument(principal, id)
    revalidatePath('/documents')
    return { ok: true, code: 'withdrawn', message: 'Document withdrawn from the register.' }
  } catch (error) {
    return asActionState(error, 'The document could not be withdrawn.')
  }
}
