import type { FieldError, ModuleSchema } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes, initial values and the FormData→values reader shared by the drill form
// and its server actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object or a synchronous helper from one fails the
// build with "can only export async functions, found object". Keeping the data here
// also means the client component importing an initial value does not pull the
// action module, and with it the Admin SDK dependency graph, into consideration.
//
// ── Why there is no `values` echo, unlike the risk form ──────────────────────
//
// The drill form is SchemaForm, which holds its values in React state — a rejected
// action re-renders the same component and the values are still there. Echoing them
// would be a second copy of the truth, and the copy would win on a re-render. Same
// decision as the equipment form.
// ─────────────────────────────────────────────────────────────────────────────

export interface DrillFormState {
  readonly ok: boolean
  /** Keyed by field, so SchemaForm can show each message beside its input. */
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Set on a successful create, so the page can link to what was created. */
  readonly ref: string | null
}

export const EMPTY_DRILL_FORM_STATE: DrillFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  ref: null,
}

/**
 * Read a submitted form into schema-typed values.
 *
 * ── Why this exists at all ───────────────────────────────────────────────────
 *
 * FormData is all strings. The shared validator is not: it checks that a number field
 * holds a finite number and a multiselect holds an array, because those are the types
 * the record stores. Something has to bridge the two, and the SCHEMA is what says
 * which is which — so this reads the schema rather than carrying its own list of
 * which drill fields are numeric. Add a field to the schema and this keeps working;
 * hard-code the list and it silently stops.
 *
 * ── The empty string is preserved rather than coerced ────────────────────────
 *
 * `Number('')` is 0, and on this form 0 is a real measurement: zero people accounted
 * for is a catastrophic drill and zero seconds is a stopwatch that never started. So a
 * blank numeric field becomes `''`, which the validator reports as missing rather
 * than storing a measurement of nothing — and, crucially, so that a blank headcount on
 * a conducted drill is refused instead of silently passing its reconciliation
 * criterion with 0 == 0.
 *
 * Keys prefixed `hidden.` are skipped. SchemaForm submits the values of
 * conditionally-hidden fields under that prefix so nothing typed is lost when a field
 * is hidden and shown again; they are not part of the record.
 */
export function drillValuesFromForm(
  schema: ModuleSchema,
  form: Pick<FormData, 'getAll' | 'keys'>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  const submitted = new Set<string>()
  for (const key of form.keys()) {
    if (!key.startsWith('hidden.')) submitted.add(key)
  }

  for (const field of schema.fields) {
    const raw = form.getAll(field.key).filter((v): v is string => typeof v === 'string')

    switch (field.type) {
      case 'multiselect':
        // Every checked box arrives under the same name. An unchecked group sends
        // nothing, which is an empty selection rather than a missing answer.
        values[field.key] = raw.map((v) => v.trim()).filter((v) => v !== '')
        break

      case 'boolean':
        // An unchecked checkbox sends nothing at all, so absence is `false`. A checked
        // one sends 'on' unless a value was set. This is also why "was it answered"
        // and "was the answer no" cannot be distinguished for a checkbox, and why
        // assemblyPointVerified is a criterion that fails rather than one that goes
        // unassessed.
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

  // An unrecognised key is passed through as text rather than dropped, so
  // validateAgainstSchema can report it. A stale form after a schema change is then
  // diagnosable instead of quietly losing whatever somebody typed.
  for (const key of submitted) {
    if (!(key in values)) values[key] = form.getAll(key)[0] ?? ''
  }

  return values
}
