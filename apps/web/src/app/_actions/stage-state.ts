// Shape shared by the stage control and its server action.
//
// Separate from the 'use server' module because that may only export async
// functions — exporting a plain object from one fails the build.

export interface StageActionState {
  readonly ok: boolean
  readonly status: string | null
  readonly message: string | null
}

export const EMPTY_STAGE_STATE: StageActionState = { ok: false, status: null, message: null }
