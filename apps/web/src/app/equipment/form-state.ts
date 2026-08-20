import type { FieldError } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes and initial values shared by the equipment forms and their actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build with "can only
// export async functions, found object". Keeping the data here also means a client
// component importing an initial value does not pull the action module, and with
// it the Admin SDK dependency graph, into consideration at all.
//
// ── Why there is no `values` echo, unlike the site form ──────────────────────
//
// The site form is built from uncontrolled inputs, so a rejected submit needs the
// server to echo what was typed. The equipment form is SchemaForm, which holds its
// values in React state — a rejected action re-renders the same component and the
// values are still there. Echoing them would be a second copy of the truth, and
// the copy would win on a re-render.
// ─────────────────────────────────────────────────────────────────────────────

export interface EquipmentFormState {
  readonly ok: boolean
  /** Keyed by field, so SchemaForm can show each message beside its input. */
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Set on a successful create, so the page can link to what was created. */
  readonly serialNo: string | null
}

export const EMPTY_EQUIPMENT_FORM_STATE: EquipmentFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  serialNo: null,
}

/**
 * Reporting a defect is its own submission with its own outcome.
 *
 * `statusChanged` is carried separately from `message` because the consequence is
 * the part the reporter needs to see: whether the asset they just inspected is
 * still counted as fire cover, or has gone into the refill queue.
 */
export interface DefectFormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  readonly statusChanged: boolean
}

export const EMPTY_DEFECT_FORM_STATE: DefectFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  statusChanged: false,
}
