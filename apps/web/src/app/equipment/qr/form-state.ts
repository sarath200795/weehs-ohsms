import type { FieldError } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Outcome shapes for the two writes on the QR page.
//
// A separate module from actions.ts for the same reason as equipment/form-state.ts:
// a 'use server' module may only export async functions, so an exported initial
// value there fails the build. It also keeps the client component off the action
// module's import graph, and with it the Admin SDK.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Backfilling tags for assets that have none.
 *
 * `issued` is carried separately from the message because a partial result is the
 * normal one: a selection can span sites, and a Site Admin holds edit rights at
 * some of them and not others. "12 of 15" is the honest answer, and hiding the
 * three would leave three unlabelled assets nobody knows about.
 */
export interface IssueTagsState {
  readonly ok: boolean
  readonly issued: number
  readonly failed: readonly string[]
  readonly message: string | null
}

export const EMPTY_ISSUE_TAGS_STATE: IssueTagsState = {
  ok: false,
  issued: 0,
  failed: [],
  message: null,
}

/** Adopting a label the organisation had already printed. */
export interface AdoptTagState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
}

export const EMPTY_ADOPT_TAG_STATE: AdoptTagState = {
  ok: false,
  fieldErrors: [],
  message: null,
}
