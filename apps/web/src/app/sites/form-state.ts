import type { FieldError, SiteImportResult } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes and initial values shared by the site forms and their server actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build with "can only
// export async functions, found object". Keeping the data here also means a client
// component importing an initial value does not pull the action module (and its
// Admin SDK dependency graph) into consideration at all.
// ─────────────────────────────────────────────────────────────────────────────

export interface FormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Echoed back so a rejected form redisplays what was typed. */
  readonly values: Readonly<Record<string, string>>
}

export const EMPTY_FORM_STATE: FormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  values: {},
}

export interface ImportState {
  readonly stage: 'idle' | 'previewed' | 'committed'
  readonly result: SiteImportResult | null
  /** Parsed rows serialised so the commit step needs no re-upload. */
  readonly payload: string | null
  readonly written: number
  readonly failures: ReadonlyArray<{ readonly code: string; readonly reason: string }>
  readonly message: string | null
}

export const EMPTY_IMPORT_STATE: ImportState = {
  stage: 'idle',
  result: null,
  payload: null,
  written: 0,
  failures: [],
  message: null,
}
