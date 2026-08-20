// Shapes shared by the user-management forms and their server actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build.

export interface UserFormState {
  readonly ok: boolean
  readonly message: string | null
}

export const EMPTY_USER_FORM_STATE: UserFormState = { ok: false, message: null }
