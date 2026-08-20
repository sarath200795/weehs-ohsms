// ─────────────────────────────────────────────────────────────────────────────
// The module schema engine.
//
// This is the subsystem the whole platform leans on. Get it right and eleven
// modules become configuration; get it wrong and they become eleven codebases —
// which is precisely what happened in the reference implementation, where a
// shared form kit existed and exactly one module out of sixteen used it.
//
// A schema describes what a module captures for one organization: the custom
// fields, and the "granularity" — how deep location capture goes, which
// classifications exist, which workflow stages a record passes through.
//
// ── Three invariants that everything else depends on ─────────────────────────
//
// 1. CORE FIELDS ARE CODE, NOT CONFIG. Anything a query filters on, a rule reads,
//    or a statutory report needs is defined in TypeScript and cannot be removed by
//    an org admin. Custom fields sit alongside under `data.custom.*`. An org that
//    could delete `severity` would break every dashboard and every Firestore
//    index at once.
//
// 2. RECORDS PIN THEIR SCHEMA VERSION. A record renders under the schema it was
//    captured with, forever. Without this, an org renaming a classification
//    silently rewrites the meaning of every closed incident from previous years —
//    and for a compliance system the historical record IS the asset.
//
// 3. SENSITIVITY IS PART OF THE SCHEMA, AND CHANGING IT IS A MIGRATION.
//    A field's sensitivity decides whether its value is encrypted and under which
//    key. Flipping it on a live schema does not re-encrypt what is already stored:
//    plain→encrypted leaves old values in the clear while new ones are sealed, and
//    encrypted→plain leaves old ciphertext that no longer has anywhere to be
//    decrypted. See assessSchemaChange.
// ─────────────────────────────────────────────────────────────────────────────

import type { FieldError } from './site'

// ── Field types ──────────────────────────────────────────────────────────────

export const FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'boolean',
  'date',
  'select',
  'multiselect',
  'site',
  'user',
  'file',
] as const
export type FieldType = (typeof FIELD_TYPES)[number]

/**
 * Where a field's value is stored, and whether it is encrypted.
 *
 * Mirrors the two key classes in rbac.ts. `plain` values are queryable; encrypted
 * ones are not — which is why anything a list filters or sorts on must stay plain.
 */
export const SENSITIVITIES = ['plain', 'encrypted:general', 'encrypted:medical'] as const
export type Sensitivity = (typeof SENSITIVITIES)[number]

export const isEncrypted = (s: Sensitivity): boolean => s !== 'plain'

/** A condition under which a field is shown. */
export interface VisibleWhen {
  readonly field: string
  /** Shown when the controlling field's value is one of these. */
  readonly in: readonly (string | number | boolean)[]
}

// Optional properties spell out `| undefined` throughout because the project runs
// with exactOptionalPropertyTypes. Without it, clearing a constraint in the schema
// editor — which necessarily produces an explicit `undefined` — is a type error,
// and the workaround would be building objects that omit keys conditionally.
export interface FieldValidation {
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly maxLength?: number | undefined
  /** Serialised regex source. Applied to `text` and `textarea` only. */
  readonly pattern?: string | undefined
}

export interface FieldDefinition {
  readonly key: string
  readonly label: string
  readonly type: FieldType
  readonly required: boolean
  readonly sensitivity: Sensitivity
  /** For select/multiselect. Ignored otherwise. */
  readonly options?: readonly string[] | undefined
  readonly help?: string | undefined

  /**
   * Lucide icon NAME for the field label, e.g. 'Calendar'.
   *
   * A string rather than a component, deliberately: this package is forbidden from
   * depending on anything — dependency-cruiser enforces `domain-depends-on-nothing` —
   * and importing lucide here would be the first crack in that. The web layer maps the
   * name to a component and falls back to a per-TYPE default, so a field that names no
   * icon still gets a sensible one rather than a gap in the column.
   */
  readonly icon?: string | undefined
  readonly group?: string | undefined
  readonly order: number
  readonly visibleWhen?: VisibleWhen | undefined
  readonly validation?: FieldValidation | undefined
  /**
   * True for fields defined in code. Org admins may reorder, relabel and add help
   * to a core field, but never delete it or change its type or sensitivity.
   */
  readonly core: boolean
}

// ── Granularity ──────────────────────────────────────────────────────────────

export const SCOPE_LEVELS_CAPTURE = ['site', 'building', 'zone', 'department'] as const
export type CaptureLevel = (typeof SCOPE_LEVELS_CAPTURE)[number]

export interface NumberingConfig {
  readonly prefix: string
  readonly scope: 'org' | 'site'
  readonly reset: 'never' | 'yearly'
}

export interface GranularityConfig {
  /** How deep location capture is required for this module. */
  readonly captureLevel: CaptureLevel
  /** Record classifications, e.g. near_miss / lost_time. Order is display order. */
  readonly classifications: readonly string[]
  /** Workflow stages, in order. First is the entry stage, last is terminal. */
  readonly workflow: readonly string[]
  /** Days allowed per stage before a record is overdue. Keyed by stage. */
  readonly slaDays: Readonly<Record<string, number>>
  readonly numbering: NumberingConfig
}

export interface ModuleSchema {
  readonly moduleId: string
  /** Incremented on every published change. Records store the version they used. */
  readonly version: number
  readonly granularity: GranularityConfig
  readonly fields: readonly FieldDefinition[]
  readonly updatedAt: string
  readonly updatedBy: string
}

// ── Reading a schema ─────────────────────────────────────────────────────────

/** Fields sorted for display, grouped-safe. */
export function orderedFields(schema: ModuleSchema): FieldDefinition[] {
  return [...schema.fields].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
}

/**
 * Is this field shown, given the values entered so far?
 *
 * A field with no condition is always shown. A condition on a field that does not
 * exist evaluates to HIDDEN rather than shown: a dangling reference means the
 * schema is inconsistent, and showing a field whose relevance cannot be
 * established is worse than omitting it — particularly if it is required, which
 * would make the form unsubmittable with no way to satisfy it.
 */
export function isVisible(
  field: FieldDefinition,
  values: Readonly<Record<string, unknown>>,
  schema: ModuleSchema,
): boolean {
  const condition = field.visibleWhen
  if (!condition) return true

  const controller = schema.fields.find((f) => f.key === condition.field)
  if (!controller) return false

  const value = values[condition.field]
  if (Array.isArray(value)) return value.some((v) => condition.in.includes(v as never))
  return condition.in.includes(value as never)
}

/** Fields currently shown, in display order. */
export function visibleFields(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
): FieldDefinition[] {
  return orderedFields(schema).filter((f) => isVisible(f, values, schema))
}

/**
 * A stored record narrowed to the schema's own field space.
 *
 * ── Why a validator must never be handed a whole stored document ─────────────
 *
 * An edit is validated as the MERGED record — the patch over what is already
 * stored — so a partial edit cannot leave the whole invalid. But a stored document
 * carries more than its form fields: `id`, `orgId`, `refNo`, `schemaVersion`, the
 * workflow trio (`status`, `stageEnteredAt`, `stageHistory`), the audit stamps and
 * `deletedAt`. None of those are schema fields, and `validateAgainstSchema` reports
 * every key it does not recognise — correctly, because that is what catches a stale
 * client after a schema change.
 *
 * Merge the raw document in and that check fires on the server's own bookkeeping,
 * rejecting every edit with a dozen errors naming fields the user never saw. So the
 * stored half is narrowed to the schema's fields first. The unknown-key check then
 * still runs in full over what the CLIENT sent, which is the half it is for.
 *
 * Keys the record does not carry stay absent rather than becoming `undefined`, which
 * a required-field check reads as empty either way.
 */
export function schemaFieldValues(
  schema: ModuleSchema,
  record: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = record[field.key]
    if (value !== undefined) out[field.key] = value
  }
  return out
}

/** Which key class a schema's sealed fields need, if any. */
export function keyClassesUsed(schema: ModuleSchema): Array<'general' | 'medical'> {
  const out = new Set<'general' | 'medical'>()
  for (const f of schema.fields) {
    if (f.sensitivity === 'encrypted:general') out.add('general')
    if (f.sensitivity === 'encrypted:medical') out.add('medical')
  }
  return [...out]
}

// ── Validating submitted data against a schema ───────────────────────────────

/**
 * Validate values against a schema.
 *
 * ── The interaction that causes bugs ─────────────────────────────────────────
 *
 * A required field that is currently HIDDEN must not be required. Otherwise a form
 * becomes unsubmittable through no fault of the user: they cannot satisfy a field
 * they cannot see, and the error points at nothing on screen. Every rule below is
 * therefore evaluated only for visible fields.
 *
 * Unknown keys are reported rather than ignored. An unrecognised key means the
 * submitted form and the schema disagree — almost always a stale client after a
 * schema change — and silently dropping the value loses whatever the user typed.
 */
export function validateAgainstSchema(
  schema: ModuleSchema,
  values: Readonly<Record<string, unknown>>,
): FieldError[] {
  const errors: FieldError[] = []
  const shown = visibleFields(schema, values)
  const shownKeys = new Set(shown.map((f) => f.key))
  const knownKeys = new Set(schema.fields.map((f) => f.key))

  for (const key of Object.keys(values)) {
    if (!knownKeys.has(key)) {
      errors.push({
        field: key,
        message: `"${key}" is not a field in this form. It may have been removed since the page was opened — reload and try again.`,
      })
    }
  }

  for (const field of shown) {
    const value = values[field.key]
    const empty =
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0)

    if (field.required && empty) {
      errors.push({ field: field.key, message: `${field.label} is required` })
      continue
    }
    // Nothing further to check on an empty optional field. Running type checks on
    // it would report "must be a number" for a field the user chose to skip.
    if (empty) continue

    errors.push(...checkType(field, value))
    errors.push(...checkConstraints(field, value))
  }

  // A value supplied for a hidden field is dropped silently rather than reported:
  // it is the ordinary result of answering a question and then changing the answer
  // that hid it, and complaining would be pedantic.
  void shownKeys

  return errors
}

function checkType(field: FieldDefinition, value: unknown): FieldError[] {
  const wrong = (expected: string): FieldError[] => [
    { field: field.key, message: `${field.label} must be ${expected}` },
  ]

  switch (field.type) {
    case 'text':
    case 'textarea':
    case 'date':
    case 'site':
    case 'user':
    case 'file':
      return typeof value === 'string' ? [] : wrong('text')

    case 'number':
      // Rejects NaN and Infinity as well as non-numbers: Number('') is 0 and
      // Number('abc') is NaN, both reachable from a form field.
      return typeof value === 'number' && Number.isFinite(value) ? [] : wrong('a number')

    case 'boolean':
      return typeof value === 'boolean' ? [] : wrong('true or false')

    case 'select':
      if (typeof value !== 'string') return wrong('a single choice')
      return (field.options ?? []).includes(value)
        ? []
        : [
            {
              field: field.key,
              message: `"${value}" is not one of the choices for ${field.label}`,
            },
          ]

    case 'multiselect': {
      if (!Array.isArray(value)) return wrong('a list of choices')
      const allowed = new Set(field.options ?? [])
      const bad = value.filter((v) => typeof v !== 'string' || !allowed.has(v))
      return bad.length === 0
        ? []
        : [
            {
              field: field.key,
              message: `Not valid choices for ${field.label}: ${bad.join(', ')}`,
            },
          ]
    }

    default:
      return []
  }
}

function checkConstraints(field: FieldDefinition, value: unknown): FieldError[] {
  const rules = field.validation
  if (!rules) return []
  const errors: FieldError[] = []

  if (typeof value === 'number') {
    if (rules.min !== undefined && value < rules.min) {
      errors.push({ field: field.key, message: `${field.label} must be at least ${rules.min}` })
    }
    if (rules.max !== undefined && value > rules.max) {
      errors.push({ field: field.key, message: `${field.label} must be at most ${rules.max}` })
    }
  }

  if (typeof value === 'string') {
    if (rules.maxLength !== undefined && value.length > rules.maxLength) {
      errors.push({
        field: field.key,
        message: `${field.label} must be ${rules.maxLength} characters or fewer`,
      })
    }
    if (rules.pattern !== undefined && (field.type === 'text' || field.type === 'textarea')) {
      // A malformed pattern in a schema must not take the form down. Treat an
      // uncompilable regex as "no constraint" and let the schema-change check be
      // the place that rejects it.
      try {
        if (!new RegExp(rules.pattern).test(value)) {
          errors.push({ field: field.key, message: `${field.label} is not in the expected format` })
        }
      } catch {
        /* ignored deliberately — see above */
      }
    }
  }

  return errors
}

// ── Changing a schema safely ─────────────────────────────────────────────────

export type ChangeSeverity = 'safe' | 'warning' | 'blocked'

export interface SchemaChange {
  readonly severity: ChangeSeverity
  readonly field: string
  readonly message: string
}

/**
 * What would this schema edit do to the records already stored?
 *
 * A schema is not a form definition, it is the interpretation of every record
 * captured under it. Some edits are harmless, some silently change what history
 * means, and a few would strand data where nothing can read it. This returns all
 * three so an org admin sees the consequence before publishing rather than
 * discovering it in an audit.
 */
export function assessSchemaChange(
  current: ModuleSchema,
  next: ModuleSchema,
): SchemaChange[] {
  const changes: SchemaChange[] = []
  const before = new Map(current.fields.map((f) => [f.key, f]))
  const after = new Map(next.fields.map((f) => [f.key, f]))

  for (const [key, field] of before) {
    const updated = after.get(key)

    if (!updated) {
      changes.push(
        field.core
          ? {
              severity: 'blocked',
              field: key,
              message: `${field.label} is a core field and cannot be removed. Queries, security rules and reports depend on it.`,
            }
          : {
              severity: 'warning',
              field: key,
              message: `Removing ${field.label} hides it from new records. Existing records keep their stored value and will still show it under the schema version they were captured with.`,
            },
      )
      continue
    }

    if (updated.type !== field.type) {
      changes.push({
        severity: field.core ? 'blocked' : 'warning',
        field: key,
        message: `${field.label} changes type from ${field.type} to ${updated.type}. Values already stored were captured as ${field.type} and may not read back correctly.`,
      })
    }

    // ── The one that is genuinely dangerous ──────────────────────────────────
    if (updated.sensitivity !== field.sensitivity) {
      changes.push({
        severity: 'blocked',
        field: key,
        message:
          `${field.label} cannot change sensitivity from "${field.sensitivity}" to ` +
          `"${updated.sensitivity}" in place. Publishing this would not re-encrypt what is ` +
          `already stored: values captured before the change would keep their old form, ` +
          `leaving some readable that should not be, or some sealed under a key nothing looks ` +
          `for. Changing sensitivity requires a migration that re-encrypts existing values.`,
      })
    }

    if (updated.required && !field.required) {
      changes.push({
        severity: 'warning',
        field: key,
        message: `${field.label} becomes required. Records already saved without it stay valid — they are read under their own schema version — but they cannot be edited without filling it in.`,
      })
    }

    if (field.type === 'select' || field.type === 'multiselect') {
      const removed = (field.options ?? []).filter((o) => !(updated.options ?? []).includes(o))
      if (removed.length > 0) {
        changes.push({
          severity: 'warning',
          field: key,
          message: `Removing the choice${removed.length > 1 ? 's' : ''} ${removed.join(', ')} from ${field.label}. Records already using ${removed.length > 1 ? 'them' : 'it'} keep the stored value, which will no longer be selectable.`,
        })
      }
    }
  }

  for (const [key, field] of after) {
    if (before.has(key)) continue
    changes.push({
      severity: field.required ? 'warning' : 'safe',
      field: key,
      message: field.required
        ? `Adding ${field.label} as required. New records must supply it; existing records remain valid under their own schema version.`
        : `Adding ${field.label}.`,
    })
  }

  changes.push(...assessGranularityChange(current, next))
  return changes
}

function assessGranularityChange(current: ModuleSchema, next: ModuleSchema): SchemaChange[] {
  const changes: SchemaChange[] = []
  const a = current.granularity
  const b = next.granularity

  const removedClassifications = a.classifications.filter((c) => !b.classifications.includes(c))
  if (removedClassifications.length > 0) {
    changes.push({
      severity: 'warning',
      field: 'granularity.classifications',
      message: `Removing ${removedClassifications.join(', ')}. Existing records classified that way keep their classification but it can no longer be chosen, and dashboards grouping by classification will show a category nobody can add to.`,
    })
  }

  const removedStages = a.workflow.filter((s) => !b.workflow.includes(s))
  if (removedStages.length > 0) {
    changes.push({
      severity: 'blocked',
      field: 'granularity.workflow',
      message:
        `Removing the workflow stage${removedStages.length > 1 ? 's' : ''} ${removedStages.join(', ')} ` +
        `would strand any record currently sitting there: it could not advance, because the stage ` +
        `it is in no longer exists in the sequence. Move those records on first.`,
    })
  }

  // ── Emptying a lifecycle, versus never having had one ────────────────────
  //
  // This used to refuse ANY empty workflow: "a module needs at least one stage".
  // That assumed every module is staged, and three of the training schemas are
  // legitimately not — a course, a session and a certification record carry no
  // status in the reference implementation, because there is nothing for them to
  // progress through. Blocking them made their own shipped defaults unpublishable.
  //
  // The hazard the rule was reaching for is real but narrower: a module that HAS
  // stages losing them all strands every record in a stage that no longer exists.
  // That case is already caught above, by removedStages — and caught better, since
  // it names which stages went. So the check here is only for the transition from
  // some to none, which is what makes it a migration rather than a configuration.
  //
  // The stage machine already tolerates the empty case: firstStage returns '',
  // isTerminal and nextStage guard on length, and a module with no workflow simply
  // never calls initialStage.
  if (a.workflow.length > 0 && b.workflow.length === 0) {
    changes.push({
      severity: 'blocked',
      field: 'granularity.workflow',
      message:
        'Removing every workflow stage would strand each record in a stage that no longer ' +
        'exists. A module that never had stages may keep none, but one that has them cannot ' +
        'drop them all.',
    })
  }

  // Same distinction. A module with nothing to classify may have no
  // classifications; one that HAS them cannot lose them all, because existing
  // records keep a classification that can no longer be chosen or explained.
  if (a.classifications.length > 0 && b.classifications.length === 0) {
    changes.push({
      severity: 'blocked',
      field: 'granularity.classifications',
      message:
        'Removing every classification would leave existing records classified in a way that ' +
        'can no longer be chosen, and no way to classify a new one.',
    })
  }

  return changes
}

/** Can this edit be published? */
export function canPublish(changes: readonly SchemaChange[]): boolean {
  return !changes.some((c) => c.severity === 'blocked')
}

// ── Structural validation of a schema itself ─────────────────────────────────

/**
 * Is this schema internally coherent?
 *
 * Checked before publishing, because a schema is executed by the form renderer
 * and the validator: a duplicate key or a circular visibility condition produces a
 * form that cannot be filled in rather than an error message.
 */
export function validateSchema(schema: ModuleSchema): FieldError[] {
  const errors: FieldError[] = []
  const seen = new Set<string>()

  for (const field of schema.fields) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field.key)) {
      errors.push({
        field: field.key,
        message: `"${field.key}" is not a usable field key. Use letters, digits and underscores, starting with a letter.`,
      })
    }
    if (seen.has(field.key)) {
      errors.push({ field: field.key, message: `Duplicate field key "${field.key}"` })
    }
    seen.add(field.key)

    if (field.label.trim() === '') {
      errors.push({ field: field.key, message: 'Every field needs a label' })
    }

    if ((field.type === 'select' || field.type === 'multiselect') && (field.options ?? []).length === 0) {
      errors.push({
        field: field.key,
        message: `${field.label} is a choice field, so it needs at least one option`,
      })
    }

    if (field.validation?.pattern !== undefined) {
      try {
        new RegExp(field.validation.pattern)
      } catch {
        errors.push({
          field: field.key,
          message: `The pattern for ${field.label} is not a valid regular expression`,
        })
      }
    }
  }

  errors.push(...validateVisibilityGraph(schema))

  for (const stage of Object.keys(schema.granularity.slaDays)) {
    if (!schema.granularity.workflow.includes(stage)) {
      errors.push({
        field: 'granularity.slaDays',
        message: `An SLA is set for "${stage}", which is not one of the workflow stages`,
      })
    }
  }

  return errors
}

/**
 * Visibility conditions must point at real fields and must not form a cycle.
 *
 * A cycle — A shown when B is set, B shown when A is set — produces a pair of
 * fields neither of which can ever appear. The form renders without them and the
 * user has no way to discover why, so it is rejected at publish time instead.
 */
function validateVisibilityGraph(schema: ModuleSchema): FieldError[] {
  const errors: FieldError[] = []
  const byKey = new Map(schema.fields.map((f) => [f.key, f]))

  for (const field of schema.fields) {
    const condition = field.visibleWhen
    if (!condition) continue

    if (!byKey.has(condition.field)) {
      errors.push({
        field: field.key,
        message: `${field.label} is shown based on "${condition.field}", which is not a field in this module.`,
      })
      continue
    }
    if (condition.field === field.key) {
      errors.push({
        field: field.key,
        message: `${field.label} cannot control its own visibility.`,
      })
      continue
    }
    if (condition.in.length === 0) {
      errors.push({
        field: field.key,
        message: `${field.label} has a visibility condition with no values, so it would never appear.`,
      })
    }
  }

  // Cycle detection over the "depends on" edges.
  const visiting = new Set<string>()
  const done = new Set<string>()

  const walk = (key: string, trail: string[]): void => {
    if (done.has(key)) return
    if (visiting.has(key)) {
      const cycle = [...trail.slice(trail.indexOf(key)), key].join(' → ')
      errors.push({
        field: key,
        message: `Visibility conditions form a loop (${cycle}), so those fields could never appear.`,
      })
      return
    }
    visiting.add(key)
    const controller = byKey.get(key)?.visibleWhen?.field
    if (controller && byKey.has(controller)) walk(controller, [...trail, key])
    visiting.delete(key)
    done.add(key)
  }

  for (const field of schema.fields) walk(field.key, [])
  return errors
}
