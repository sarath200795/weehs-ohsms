import type { FieldError, ModuleSchema } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Shapes and the FormData reader shared by the document forms and their actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object or a synchronous helper from one fails the
// build with "can only export async functions, found object". Keeping the data
// here also means a client component importing an initial value does not pull the
// action module, and with it the Admin SDK dependency graph, into consideration.
// ─────────────────────────────────────────────────────────────────────────────

export interface DocumentFormState {
  readonly ok: boolean
  /** Keyed by field, so SchemaForm can show each message beside its input. */
  readonly fieldErrors: readonly FieldError[]
  readonly message: string | null
  /** Set on a successful create, so the page can link to what was created. */
  readonly ref: string | null
}

export const EMPTY_DOCUMENT_FORM_STATE: DocumentFormState = {
  ok: false,
  fieldErrors: [],
  message: null,
  ref: null,
}

/**
 * Outcome of an operation that is not a form: acknowledging, revising, moving a
 * stage, setting an audience.
 *
 * `code` is carried separately from `message` because a caller sometimes needs to
 * branch — an `already_acknowledged` is a shrug, a `not_in_force` means the button
 * should not have been offered — and parsing the prose to find out is how a UI
 * ends up matching on an error string.
 */
export interface DocumentActionState {
  readonly ok: boolean
  readonly code: string | null
  readonly message: string | null
}

export const EMPTY_DOCUMENT_ACTION_STATE: DocumentActionState = {
  ok: false,
  code: null,
  message: null,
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
 * list of which document fields are which type. Add a field to the schema and this
 * keeps working; hard-code the list and it silently stops.
 *
 * Keys prefixed `hidden.` are skipped. SchemaForm submits the values of
 * conditionally-hidden fields under that prefix so nothing typed is lost when a
 * field is hidden and shown again; they are not part of the record.
 *
 * Iterating the FORM's keys rather than the schema's is deliberate: an
 * unrecognised key is passed through as text so validateAgainstSchema can report
 * it, which is how a stale form after a schema change becomes diagnosable instead
 * of quietly losing what somebody typed.
 */
export function documentValuesFromForm(
  schema: ModuleSchema,
  form: FormData,
): Record<string, unknown> {
  const byKey = new Map(schema.fields.map((f) => [f.key, f]))
  const values: Record<string, unknown> = {}

  for (const key of new Set(form.keys())) {
    if (key.startsWith('hidden.')) continue

    const raw = form.getAll(key).filter((v): v is string => typeof v === 'string')
    const field = byKey.get(key)

    if (!field) {
      values[key] = raw[0] ?? ''
      continue
    }

    switch (field.type) {
      case 'multiselect':
        // Every checked box arrives under the same name. An unchecked group sends
        // nothing, which is an empty selection rather than a missing answer.
        values[key] = raw.map((v) => v.trim()).filter((v) => v !== '')
        break
      case 'boolean':
        // An unchecked checkbox submits nothing at all, so absence is false.
        values[key] = raw.includes('on') || raw.includes('true')
        break
      case 'number': {
        const first = (raw[0] ?? '').trim()
        // Blank means "not answered", not zero. Number('') is 0, which would
        // record a real measurement of nothing.
        values[key] = first === '' ? '' : Number(first)
        break
      }
      default:
        values[key] = raw[0] ?? ''
    }
  }

  // A boolean field the browser omitted entirely still has to reach the validator
  // as false, or "was it answered" and "was the answer no" become the same thing.
  for (const field of schema.fields) {
    if (field.type === 'boolean' && !(field.key in values)) values[field.key] = false
  }

  return values
}
