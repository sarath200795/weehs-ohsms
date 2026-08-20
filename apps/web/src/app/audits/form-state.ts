import type { FieldError } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes and initial values shared by the audit form and its actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build with "can only
// export async functions, found object". Keeping the data here also means a client
// component importing an initial value does not pull the action module, and with
// it the Admin SDK dependency graph, into consideration at all.
//
// There is deliberately no `values` echo. The audit form is SchemaForm, which
// holds its values in React state, so a rejected action re-renders the same
// component with the values still in it. Echoing them would be a second copy of
// the truth, and the copy would win on a re-render.
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditFormState {
  readonly ok: boolean
  /** Keyed by field, so SchemaForm can show each message beside its input. */
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Set on a successful create, so the page can link to what was created. */
  readonly auditId: string | null
  readonly refNo: string | null
}

export const EMPTY_AUDIT_FORM_STATE: AuditFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  auditId: null,
  refNo: null,
}
