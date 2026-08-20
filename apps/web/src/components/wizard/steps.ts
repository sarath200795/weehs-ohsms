import {
  orderedFields,
  visibleFields,
  type FieldDefinition,
  type ModuleSchema,
} from '@weehs/domain'
import {
  ClipboardList,
  HeartPulse,
  ListChecks,
  Network,
  Share2,
  Users,
  type LucideIcon,
} from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// The six steps, and which schema fields each one shows.
//
// ── Why steps claim GROUPS and not field keys ────────────────────────────────
//
// A hard-coded list of keys per step would be a second definition of the incident form,
// silently disagreeing with the schema the moment an org admin adds a custom field —
// and a field in no step is a field nobody can fill in. Steps claim schema GROUPS
// instead, and anything in an unclaimed group falls through to the initial report. A
// custom field therefore lands somewhere sensible without this file knowing it exists.
//
// ── Why visibility is evaluated here and not inside each step's form ─────────
//
// `rcaMethod` is shown only for classifications that warrant an investigation, and
// `classification` is answered on step 1 while `rcaMethod` lives on step 3. Handing each
// step a schema containing only its own fields would leave `isVisible` unable to find the
// controlling field, and — per its documented behaviour for a dangling reference — hide
// the dependent one forever.
//
// So conditions are evaluated ONCE against the whole record, which is the only place the
// answer is knowable, and each step is handed the fields that survived with their
// conditions stripped. The alternative, duplicating the controlling field into every step
// that depends on it, would put two inputs on screen for one answer.
// ─────────────────────────────────────────────────────────────────────────────

export const STEP_KEYS = [
  'initial',
  'team',
  'investigation',
  'capa',
  'injuries',
  'horizontal',
] as const
export type StepKey = (typeof STEP_KEYS)[number]

export interface StepDefinition {
  readonly key: StepKey
  readonly label: string
  /** One line under the heading, saying what this step is for. */
  readonly hint: string
  readonly icon: LucideIcon
  /** The workflow stage reaching this step corresponds to, for the progress trail. */
  readonly stage: string
  readonly groups: readonly string[]
}

export const WIZARD_STEPS: readonly StepDefinition[] = [
  {
    key: 'initial',
    label: 'Initial report',
    hint: 'What happened, when, where, and who was involved. File it with what you know.',
    icon: ClipboardList,
    stage: 'reporting',
    groups: ['What happened', 'When', 'Where', 'People'],
  },
  {
    key: 'team',
    label: 'Investigation team',
    hint: 'Who is looking into this, and what part each of them holds.',
    icon: Users,
    stage: 'investigation_team',
    groups: ['Investigation team'],
  },
  {
    key: 'investigation',
    label: 'Investigation',
    hint: 'The method used and the cause it reached — the part that prevents the next one.',
    icon: Network,
    stage: 'investigation',
    groups: ['Investigation'],
  },
  {
    key: 'capa',
    label: 'Corrective actions',
    hint: 'What will be done, by whom, by when. These become rows in the Action Tracker.',
    icon: ListChecks,
    stage: 'capa',
    groups: [],
  },
  {
    key: 'injuries',
    label: 'Injury reports',
    hint: 'One record per injured person, encrypted under the medical key.',
    icon: HeartPulse,
    stage: 'capa',
    groups: ['Injury'],
  },
  {
    key: 'horizontal',
    label: 'Horizontal deployment',
    hint: 'Where else this hazard exists, and how the fix reaches those places.',
    icon: Share2,
    stage: 'horizontal',
    groups: ['Horizontal deployment'],
  },
]

const FALLBACK_STEP: StepKey = 'initial'

/**
 * Fields the wizard renders itself rather than handing to SchemaForm.
 *
 * `occurredAt` because one stored field is captured by two inputs — a date and a time —
 * and the shared renderer has no notion of that pairing. The other two because a list of
 * people is edited as rows and stored as text; a bare textarea would work and would ask
 * somebody to type a roster by hand.
 */
export const BESPOKE_FIELDS: ReadonlySet<string> = new Set([
  'occurredAt',
  'affectedPersonnel',
  'investigationTeam',
])

const STEP_OF_GROUP: ReadonlyMap<string, StepKey> = new Map(
  WIZARD_STEPS.flatMap((step) => step.groups.map((group) => [group, step.key] as const)),
)

/** Which step a field belongs to. Anything in an unclaimed group falls to the first step. */
export function stepOfField(field: FieldDefinition): StepKey {
  return STEP_OF_GROUP.get(field.group ?? '') ?? FALLBACK_STEP
}

/** Which step an error should be shown on, so a failed save can jump to it. */
export function stepOfKey(schema: ModuleSchema, key: string): StepKey {
  const field = orderedFields(schema).find((f) => f.key === key)
  return field ? stepOfField(field) : FALLBACK_STEP
}

/**
 * The sub-schema one step renders.
 *
 * Conditions are already resolved against `values` — the whole record, across every step
 * — so they are stripped from the copies handed down. Leaving them in would have the
 * shared renderer re-evaluate them against one step's fields alone and reach the opposite
 * answer.
 */
export function stepSchema(
  schema: ModuleSchema,
  step: StepKey,
  values: Readonly<Record<string, unknown>>,
): ModuleSchema {
  return {
    ...schema,
    fields: visibleFields(schema, values)
      .filter((field) => !BESPOKE_FIELDS.has(field.key) && stepOfField(field) === step)
      .map((field) => ({ ...field, visibleWhen: undefined })),
  }
}
