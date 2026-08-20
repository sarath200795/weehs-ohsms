'use server'

import { revalidatePath } from 'next/cache'
import type { ModuleSchema } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { previewSchema, publishSchema, resetSchema, SchemaRejected } from '@/server/schemas'
import { EMPTY_EDITOR_STATE, type SchemaEditorState } from './editor-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for the schema editor.
//
// Review and publish are separate actions on purpose, mirroring the CSV import:
// publishing a schema changes the interpretation of every record captured under it,
// so the consequence is shown first and confirmed second. An editor that published
// on save would let someone discover the effect in an audit.
// ─────────────────────────────────────────────────────────────────────────────

function readDraft(form: FormData): ModuleSchema | null {
  const raw = form.get('draft')
  if (typeof raw !== 'string' || raw === '') return null
  try {
    return JSON.parse(raw) as ModuleSchema
  } catch {
    return null
  }
}

function failure(error: unknown): SchemaEditorState {
  if (error instanceof SchemaRejected) {
    return {
      ...EMPTY_EDITOR_STATE,
      stage: 'reviewed',
      changes: error.changes,
      publishable: false,
      message: error.message,
    }
  }
  return {
    ...EMPTY_EDITOR_STATE,
    message: error instanceof Error ? error.message : 'Something went wrong.',
  }
}

/** Assess a draft against what is stored. Writes nothing. */
export async function reviewSchemaAction(
  _prev: SchemaEditorState,
  form: FormData,
): Promise<SchemaEditorState> {
  try {
    const principal = await requirePrincipal()
    const draft = readDraft(form)
    if (!draft) {
      return { ...EMPTY_EDITOR_STATE, message: 'The draft could not be read. Reload and try again.' }
    }

    const { changes, structural, publishable } = await previewSchema(principal, draft)

    return {
      stage: 'reviewed',
      changes,
      structural,
      publishable,
      publishedVersion: null,
      message:
        structural.length === 0 && changes.length === 0
          ? 'No changes to publish.'
          : publishable
            ? null
            : 'This cannot be published yet — see the blocked items below.',
    }
  } catch (error) {
    return failure(error)
  }
}

/** Publish a reviewed draft. */
export async function publishSchemaAction(
  _prev: SchemaEditorState,
  form: FormData,
): Promise<SchemaEditorState> {
  try {
    const principal = await requirePrincipal()
    const draft = readDraft(form)
    if (!draft) {
      return { ...EMPTY_EDITOR_STATE, message: 'The draft could not be read. Reload and try again.' }
    }

    // publishSchema re-runs the assessment server-side rather than trusting that
    // the review step happened: a crafted POST could otherwise skip straight here.
    const { version } = await publishSchema(principal, draft)
    revalidatePath('/settings')
    revalidatePath(`/settings/${draft.moduleId}`)

    return {
      stage: 'published',
      changes: [],
      structural: [],
      publishable: false,
      publishedVersion: version,
      message: `Published version ${version}. New records use it; existing records keep the version they were captured under.`,
    }
  } catch (error) {
    return failure(error)
  }
}

/** Discard the org's customisation and fall back to the shipped default. */
export async function resetSchemaAction(
  moduleId: string,
  _prev: SchemaEditorState,
  _form: FormData,
): Promise<SchemaEditorState> {
  try {
    const principal = await requirePrincipal()
    await resetSchema(principal, moduleId)
    revalidatePath('/settings')
    revalidatePath(`/settings/${moduleId}`)
    return {
      ...EMPTY_EDITOR_STATE,
      stage: 'published',
      message:
        'Reset to the shipped default. Records already captured keep their own schema version and still render as they were entered.',
    }
  } catch (error) {
    return failure(error)
  }
}
