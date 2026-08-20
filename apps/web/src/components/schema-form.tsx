'use client'

import { useMemo, useState } from 'react'
import {
  isVisible,
  orderedFields,
  validateAgainstSchema,
  type FieldDefinition,
  type FieldError,
  type ModuleSchema,
} from '@weehs/domain'
import { FieldLabel } from './field-icon'

// ─────────────────────────────────────────────────────────────────────────────
// Render a module schema as a form.
//
// This is the component that makes eleven modules configuration instead of eleven
// codebases. Every operational module's capture form is this, driven by its schema
// — so a module cannot arrive with its own hand-rolled form, which is exactly how
// the reference implementation ended up with ~60,000 lines of per-module code and a
// shared form kit that one module out of sixteen used.
//
// ── Why validation runs here as well as on the server ────────────────────────
//
// It is the SAME function — validateAgainstSchema from packages/domain — not a
// re-implementation. Running it client-side gives immediate feedback; running it
// server-side is the actual gate. A second, hand-written client validator would be
// a second thing that can disagree with the database, which is the bug this avoids.
//
// ── Conditional visibility is live ───────────────────────────────────────────
//
// Values live in state so `isVisible` re-evaluates as the user types. A field that
// appears only for lost-time injuries has to appear the moment that classification
// is chosen, not after a round trip — and a required field that is hidden must not
// block submission, which is why the shared validator handles that pairing.
// ─────────────────────────────────────────────────────────────────────────────

export type FieldValues = Record<string, unknown>

export interface SchemaFormProps {
  readonly schema: ModuleSchema
  readonly initialValues?: FieldValues
  /** Server-reported errors, keyed by field. Merged with live client errors. */
  readonly serverErrors?: readonly FieldError[]
  /** Options for `site` and `user` typed fields, which the schema cannot know. */
  readonly siteOptions?: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions?: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly disabled?: boolean
}

export function SchemaForm({
  schema,
  initialValues = {},
  serverErrors = [],
  siteOptions = [],
  userOptions = [],
  disabled = false,
}: SchemaFormProps) {
  const [values, setValues] = useState<FieldValues>(initialValues)
  const [touched, setTouched] = useState<Set<string>>(new Set())

  const shown = useMemo(
    () => orderedFields(schema).filter((f) => isVisible(f, values, schema)),
    [schema, values],
  )

  // Only surface a client-side error once the user has been near the field.
  // Showing "required" on every blank field before they have typed anything reads
  // as the form shouting at them for not having started.
  const liveErrors = useMemo(() => {
    const all = validateAgainstSchema(schema, values)
    return all.filter((e) => touched.has(e.field))
  }, [schema, values, touched])

  const errorFor = (key: string) =>
    serverErrors.find((e) => e.field === key)?.message ??
    liveErrors.find((e) => e.field === key)?.message

  const set = (key: string, value: unknown) => setValues((v) => ({ ...v, [key]: value }))
  const markTouched = (key: string) => setTouched((t) => new Set(t).add(key))

  const groups = groupFields(shown)

  return (
    <div className="space-y-6">
      {/* Values for hidden fields are still submitted so a re-shown field keeps
          what was typed; the shared validator ignores them. */}
      {Object.entries(values).map(([key, value]) =>
        shown.some((f) => f.key === key) ? null : (
          <input key={key} type="hidden" name={`hidden.${key}`} value={serialise(value)} />
        ),
      )}

      {groups.map(([groupName, fields]) => (
        <fieldset key={groupName ?? '_ungrouped'} className="space-y-4">
          {groupName && (
            <legend className="mb-1 text-xs font-bold uppercase tracking-widest text-ink-500">
              {groupName}
            </legend>
          )}
          {fields.map((field) => (
            <FieldControl
              key={field.key}
              field={field}
              value={values[field.key]}
              error={errorFor(field.key)}
              disabled={disabled}
              siteOptions={siteOptions}
              userOptions={userOptions}
              onChange={(v) => set(field.key, v)}
              onBlur={() => markTouched(field.key)}
            />
          ))}
        </fieldset>
      ))}
    </div>
  )
}

/** Group in first-appearance order so grouping never reorders the form. */

/**
 * A stored option value, as a person should read it.
 *
 * Schema options are stored in the form a query filters on — `near_miss`,
 * `in_process_refilling` — because that is what lands in Firestore and what a rule and
 * a rollup key off. Rendering that raw put "near_miss" in a dropdown a safety officer
 * has to choose from, which reads as a leaked database value rather than a choice.
 *
 * Only the DISPLAY changes. The submitted value is untouched, so nothing downstream —
 * validation, rules, analytics — sees a different string than before.
 *
 * Values that already contain a space or a capital are left exactly as written: the HSE
 * category list is prose the schema author chose, and title-casing it would turn
 * "Slip, Trip or Fall (same level)" into something subtly wrong.
 */
function optionLabel(value: string): string {
  if (/[A-Z\s]/.test(value)) return value
  const words = value.split(/[_-]/).filter(Boolean)
  if (words.length === 0) return value
  const [first, ...rest] = words
  return [(first as string).charAt(0).toUpperCase() + (first as string).slice(1), ...rest].join(' ')
}

function groupFields(fields: readonly FieldDefinition[]): Array<[string | null, FieldDefinition[]]> {
  const groups: Array<[string | null, FieldDefinition[]]> = []
  for (const field of fields) {
    const name = field.group ?? null
    const existing = groups.find(([g]) => g === name)
    if (existing) existing[1].push(field)
    else groups.push([name, [field]])
  }
  return groups
}

const serialise = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)

interface ControlProps {
  readonly field: FieldDefinition
  readonly value: unknown
  readonly error: string | undefined
  readonly disabled: boolean
  readonly siteOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly userOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly onChange: (value: unknown) => void
  readonly onBlur: () => void
}

function FieldControl({
  field,
  value,
  error,
  disabled,
  siteOptions,
  userOptions,
  onChange,
  onBlur,
}: ControlProps) {
  const id = `f_${field.key}`
  const describedBy = [field.help ? `${id}-help` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ')

  const shared = {
    id,
    name: field.key,
    disabled,
    onBlur,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy || undefined,
    className: `input ${error ? 'border-[var(--color-severity-critical)] ring-2 ring-red-200' : ''}`,
  } as const

  return (
    <div>
      <FieldLabel field={field} htmlFor={id}>
        {field.sensitivity !== 'plain' && (
          <span
            className="chip ml-1 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700"
            title={
              // Worth saying on the form itself: it changes what the person
              // entering it should expect about who can read it back.
              field.sensitivity === 'encrypted:medical'
                ? 'Encrypted. Readable only by roles holding the medical key.'
                : 'Encrypted before it leaves this device.'
            }
          >
            {field.sensitivity === 'encrypted:medical' ? 'Medical' : 'Encrypted'}
          </span>
        )}
      </FieldLabel>

      {field.help && (
        <p id={`${id}-help`} className="mb-1.5 text-xs text-ink-600">
          {field.help}
        </p>
      )}

      {renderControl()}

      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-[var(--color-severity-critical)]">
          {error}
        </p>
      )}
    </div>
  )

  function renderControl() {
    switch (field.type) {
      case 'textarea':
        return (
          <textarea
            {...shared}
            rows={4}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          />
        )

      case 'number':
        return (
          <input
            {...shared}
            type="number"
            inputMode="decimal"
            value={typeof value === 'number' ? String(value) : ''}
            onChange={(e) =>
              // Empty means "not answered", not zero. Coercing '' to 0 would record
              // a real measurement of nothing.
              onChange(e.target.value === '' ? '' : Number(e.target.value))
            }
            {...(field.validation?.min !== undefined ? { min: field.validation.min } : {})}
            {...(field.validation?.max !== undefined ? { max: field.validation.max } : {})}
          />
        )

      case 'boolean':
        return (
          <label className="mt-1.5 flex items-center gap-2 text-sm">
            <input
              id={id}
              name={field.key}
              type="checkbox"
              disabled={disabled}
              checked={value === true}
              onChange={(e) => onChange(e.target.checked)}
              onBlur={onBlur}
            />
            <span className="text-[var(--color-ink-muted)]">Yes</span>
          </label>
        )

      case 'date':
        return (
          <input
            {...shared}
            type="date"
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          />
        )

      case 'select':
        return (
          <select
            {...shared}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">Choose…</option>
            {(field.options ?? []).map((o) => (
              <option key={o} value={o}>
                {optionLabel(o)}
              </option>
            ))}
          </select>
        )

      case 'multiselect': {
        const selected = Array.isArray(value) ? (value as string[]) : []
        return (
          <div className="mt-1.5 space-y-1.5">
            {(field.options ?? []).map((o) => (
              <label key={o} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name={field.key}
                  value={o}
                  disabled={disabled}
                  checked={selected.includes(o)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked ? [...selected, o] : selected.filter((s) => s !== o),
                    )
                  }
                  onBlur={onBlur}
                />
                <span>{o}</span>
              </label>
            ))}
          </div>
        )
      }

      case 'site':
      case 'user': {
        const options = field.type === 'site' ? siteOptions : userOptions
        return (
          <select
            {...shared}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">Choose…</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )
      }

      case 'file':
        return <input {...shared} type="file" onChange={(e) => onChange(e.target.value)} />

      case 'text':
      default:
        return (
          <input
            {...shared}
            type="text"
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
            {...(field.validation?.maxLength !== undefined
              ? { maxLength: field.validation.maxLength }
              : {})}
          />
        )
    }
  }
}
