import type { FieldError } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes and initial values shared by the CCTV forms and their actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build with "can only
// export async functions, found object". Keeping the data here also means a client
// component importing an initial value does not pull the action module, and with it
// the Admin SDK dependency graph, into consideration at all.
//
// ── Why there is no `values` echo ────────────────────────────────────────────
//
// The camera form is SchemaForm, which holds its values in React state — a rejected
// action re-renders the same component and the values are still there. Echoing them
// back from the server would be a second copy of the truth, and the copy would win
// on a re-render.
// ─────────────────────────────────────────────────────────────────────────────

export interface CameraFormState {
  readonly ok: boolean
  /** Keyed by field, so SchemaForm can show each message beside its input. */
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Set on a successful create, so the page can link to what was created. */
  readonly cameraName: string | null
}

export const EMPTY_CAMERA_FORM_STATE: CameraFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  cameraName: null,
}

/**
 * Recording a check is its own submission with its own outcome.
 *
 * `statusChanged` is carried separately from `message` because the consequence is
 * the part the checker needs to see: whether the camera they just looked at is
 * still counted as coverage, or has been raised as a fault.
 */
export interface HealthCheckFormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  readonly statusChanged: boolean
}

export const EMPTY_HEALTH_CHECK_FORM_STATE: HealthCheckFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  statusChanged: false,
}

/**
 * A decision on a footage request.
 *
 * `refusal` is carried as its own field rather than folded into `message` because
 * the two refusals that matter — self-approval and footage already overwritten —
 * call for different next steps, and a caller should be able to branch on which
 * without matching on prose.
 */
export interface FootageDecisionFormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  readonly refusal: string | null
}

export const EMPTY_FOOTAGE_DECISION_FORM_STATE: FootageDecisionFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  refusal: null,
}
