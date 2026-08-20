import type { FieldError } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes shared by the training forms and their actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build with "can only export
// async functions, found object". Keeping the data here also means a client component
// importing an initial value does not pull the action module, and with it the Admin
// SDK dependency graph, into consideration at all.
//
// There is no `values` echo. Both forms are SchemaForm, which holds its values in
// React state, so a rejected action re-renders the same component with what was
// typed still in place. Echoing them would be a second copy of the truth, and the
// copy would win on a re-render.
// ─────────────────────────────────────────────────────────────────────────────

export interface TrainingFormState {
  readonly ok: boolean
  /** Keyed by field, so SchemaForm can show each message beside its input. */
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Set on a successful create, so the page can link to what was created. */
  readonly id: string | null
}

export const EMPTY_TRAINING_FORM_STATE: TrainingFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  id: null,
}
