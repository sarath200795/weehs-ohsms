import type { FieldError, ModuleSchema } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes, initial values and the FormData→values reader shared by the committee
// form, the roster editor and their server actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object or a synchronous helper from one fails the
// build with "can only export async functions, found object". Keeping the data here
// also means a client component importing an initial value does not drag the action
// module's Admin SDK dependency graph into consideration.
// ─────────────────────────────────────────────────────────────────────────────

export interface CommitteeFormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /**
   * Echoed back so a rejected form redisplays what was entered.
   *
   * Typed as `unknown` per value rather than `string`, because a schema form's values
   * are already typed — a quorum minimum is a number and a checkbox is a boolean — and
   * stringifying them here would mean parsing them back in the component.
   */
  readonly values: Readonly<Record<string, unknown>>
  /** Set on a successful create, so the caller can link to the new record. */
  readonly id: string | null
}

export const EMPTY_COMMITTEE_FORM_STATE: CommitteeFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  values: {},
  id: null,
}

export interface RosterFormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
}

export const EMPTY_ROSTER_FORM_STATE: RosterFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
}

/**
 * Read a submitted form into schema-typed values.
 *
 * FormData is all strings; the shared validator is not — it checks that a number field
 * holds a finite number and a boolean holds a boolean, because those are the types the
 * record stores. Something has to bridge the two, and the SCHEMA is what says which is
 * which. So this reads the schema rather than carrying its own list of which committee
 * fields are numeric: add a field and this keeps working, hard-code the list and it
 * silently stops.
 *
 * The empty string is preserved rather than coerced, for one specific reason:
 * `Number('')` is 0, and a quorum of 0 means a meeting nobody attended would count. A
 * blank numeric field becomes `''`, which the validator reports as required-and-missing
 * instead of storing the most dangerous possible value.
 */
export function committeeValuesFromForm(
  schema: ModuleSchema,
  form: Pick<FormData, 'getAll'>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const field of schema.fields) {
    const raw = form.getAll(field.key).filter((v): v is string => typeof v === 'string')

    switch (field.type) {
      case 'multiselect':
        values[field.key] = raw.map((v) => v.trim()).filter((v) => v !== '')
        break

      case 'boolean':
        // An unchecked checkbox sends nothing at all, so absence is `false`. A checked
        // one sends 'on' unless a value was set.
        values[field.key] = raw.length > 0 && raw[0] !== '' && raw[0] !== 'false'
        break

      case 'number': {
        const first = (raw[0] ?? '').trim()
        values[field.key] = first === '' ? '' : Number(first)
        break
      }

      default:
        values[field.key] = (raw[0] ?? '').trim()
    }
  }

  return values
}
