import type { FieldError, ModuleSchema } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes, initial values and the FormData→values reader shared by the risk form
// and its server actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object or a synchronous helper from one fails the
// build with "can only export async functions, found object". Keeping the data
// here also means the client component importing an initial value does not drag
// the action module's Admin SDK dependency graph into consideration.
// ─────────────────────────────────────────────────────────────────────────────

export interface RiskFormState {
  readonly ok: boolean
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /**
   * Echoed back so a rejected form redisplays what was entered.
   *
   * Typed as `unknown` per value rather than `string`, because a schema form's
   * values are already typed — numbers are numbers and a multiselect is an array —
   * and stringifying them here would mean parsing them back in the component.
   */
  readonly values: Readonly<Record<string, unknown>>
}

export const EMPTY_RISK_FORM_STATE: RiskFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  values: {},
}

/**
 * Read a submitted form into schema-typed values.
 *
 * ── Why this exists at all ───────────────────────────────────────────────────
 *
 * FormData is all strings. The shared validator is not: it checks that a number
 * field holds a finite number and a multiselect holds an array, because those are
 * the types the record stores. Something has to bridge the two, and the SCHEMA is
 * what says which is which — so this reads the schema rather than carrying its own
 * list of which risk fields are numeric. Add a field to the schema and this keeps
 * working; hard-code the list and it silently stops.
 *
 * The empty string is preserved rather than coerced, for one specific reason:
 * `Number('')` is 0, and 0 on a 1–5 matrix reads as "no risk" when it means "not
 * answered". So a blank numeric field becomes `''`, which the validator reports as
 * required-and-missing instead of storing a measurement of nothing.
 */
export function riskValuesFromForm(
  schema: ModuleSchema,
  form: Pick<FormData, 'getAll'>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const field of schema.fields) {
    const raw = form.getAll(field.key).filter((v): v is string => typeof v === 'string')

    switch (field.type) {
      case 'multiselect':
        // Every checked box arrives under the same name. An unchecked group sends
        // nothing, which is an empty selection rather than a missing answer.
        values[field.key] = raw.map((v) => v.trim()).filter((v) => v !== '')
        break

      case 'boolean':
        // An unchecked checkbox sends nothing at all, so absence is `false`. A
        // checked one sends 'on' unless a value was set.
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
