'use client'

import { useActionState, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  FIELD_TYPES,
  SCOPE_LEVELS_CAPTURE,
  SENSITIVITIES,
  isEncrypted,
  orderedFields,
  type FieldDefinition,
  type FieldType,
  type ModuleSchema,
  type SchemaChange,
  type Sensitivity,
} from '@weehs/domain'
import {
  publishSchemaAction,
  resetSchemaAction,
  reviewSchemaAction,
} from '@/app/settings/actions'
import { EMPTY_EDITOR_STATE, encodeDraft } from '@/app/settings/editor-state'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CircleCheckBig,
  Eye,
  ListChecks,
  Lock,
  Plus,
  Search,
  Settings,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// Edit a module schema.
//
// ── Review before publish ────────────────────────────────────────────────────
//
// Saving is two steps, like the CSV import. A schema is the interpretation of
// every record captured under it, so the consequences — which edits are safe,
// which change what history means, which are refused — are shown and confirmed
// rather than discovered later.
//
// ── What the editor will not let you do ──────────────────────────────────────
//
// Core fields cannot be deleted or retyped, and sensitivity cannot be changed on
// any existing field. Those controls are DISABLED here with the reason stated
// inline, rather than left enabled to fail on publish: a form that lets you make a
// change and then refuses it teaches nothing, and the server refuses it anyway
// (assessSchemaChange), so the only question is whether the user finds out before
// or after they have done the work.
// ─────────────────────────────────────────────────────────────────────────────

export interface SchemaEditorProps {
  readonly schema: ModuleSchema
  readonly moduleLabel: string
  readonly customised: boolean
}

export function SchemaEditor({ schema, moduleLabel, customised }: SchemaEditorProps) {
  const [draft, setDraft] = useState<ModuleSchema>(schema)
  const [expanded, setExpanded] = useState<string | null>(null)

  const [review, reviewAction, reviewing] = useActionState(reviewSchemaAction, EMPTY_EDITOR_STATE)
  const [publish, publishAction, publishing] = useActionState(publishSchemaAction, EMPTY_EDITOR_STATE)
  const [reset, resetAction, resetting] = useActionState(
    resetSchemaAction.bind(null, schema.moduleId),
    EMPTY_EDITOR_STATE,
  )

  const fields = useMemo(() => orderedFields(draft), [draft])
  const dirty = useMemo(() => encodeDraft(draft) !== encodeDraft(schema), [draft, schema])

  // The most recent action's outcome is what matters; showing all three at once
  // would leave competing answers to "what just happened".
  const outcome =
    publish.stage === 'published' || publish.message
      ? publish
      : reset.message
        ? reset
        : review.message || review.stage === 'reviewed'
          ? review
          : null

  const patchField = (key: string, patch: Partial<FieldDefinition>) =>
    setDraft((d) => ({
      ...d,
      fields: d.fields.map((f) => (f.key === key ? { ...f, ...patch } : f)),
    }))

  const removeField = (key: string) =>
    setDraft((d) => ({ ...d, fields: d.fields.filter((f) => f.key !== key) }))

  /**
   * Move a field one place in display order.
   *
   * Up/down buttons rather than drag-and-drop: they work from the keyboard, need no
   * library, and a safety officer configuring this on a tablet can actually hit
   * them. Orders are renumbered in tens so a later insertion has room between.
   */
  const move = (key: string, direction: -1 | 1) =>
    setDraft((d) => {
      const sorted = orderedFields(d)
      const index = sorted.findIndex((f) => f.key === key)
      const target = index + direction
      if (index < 0 || target < 0 || target >= sorted.length) return d

      const reordered = [...sorted]
      const [moved] = reordered.splice(index, 1)
      reordered.splice(target, 0, moved as FieldDefinition)

      return { ...d, fields: reordered.map((f, i) => ({ ...f, order: (i + 1) * 10 })) }
    })

  const addField = () => {
    const suffix = draft.fields.length + 1
    let key = `custom${suffix}`
    let n = suffix
    while (draft.fields.some((f) => f.key === key)) key = `custom${++n}`

    const field: FieldDefinition = {
      key,
      label: 'New field',
      type: 'text',
      required: false,
      sensitivity: 'plain',
      order: (orderedFields(draft).length + 1) * 10,
      core: false,
    }
    setDraft((d) => ({ ...d, fields: [...d.fields, field] }))
    setExpanded(key)
  }

  const patchGranularity = (patch: Partial<ModuleSchema['granularity']>) =>
    setDraft((d) => ({ ...d, granularity: { ...d.granularity, ...patch } }))

  return (
    <div className="space-y-8">
      {outcome?.message && (
        <div
          role={outcome.publishable || outcome.stage === 'published' ? 'status' : 'alert'}
          /* Three states, three tones: published is done, publishable is merely a
             report, and anything else is a refusal. Collapsing the middle one into
             either of the outer two would make a review read as a verdict. */
          className={`clay-inset flex items-start gap-2.5 p-4 text-sm ${
            outcome.stage === 'published'
              ? 'bg-emerald-50 text-emerald-900'
              : outcome.publishable
                ? 'text-ink-800'
                : 'bg-red-50 text-red-800'
          }`}
        >
          {outcome.stage === 'published' ? (
            <CircleCheckBig size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle
              size={16}
              strokeWidth={2}
              className={`mt-0.5 shrink-0 ${outcome.publishable ? 'text-ink-500' : ''}`}
            />
          )}
          <span>
            {outcome.message}
            {outcome.stage === 'published' && (
              <>
                {' '}
                <Link href="/settings" className="font-semibold underline">
                  Back to settings
                </Link>
              </>
            )}
          </span>
        </div>
      )}

      {outcome && outcome.stage === 'reviewed' && (
        <ChangeReport changes={[...outcome.structural, ...outcome.changes]} />
      )}

      {/* ── Granularity ─────────────────────────────────────────────────────── */}
      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <span
            className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-clay-100 text-ink-500"
            aria-hidden
          >
            <Settings size={15} strokeWidth={2} />
          </span>
          How this module behaves
        </h2>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="label mb-0">Capture location to</span>
            <span className="mt-1 block text-xs text-ink-600">
              How precisely a record must say where it happened.
            </span>
            <select
              value={draft.granularity.captureLevel}
              onChange={(e) =>
                patchGranularity({ captureLevel: e.target.value as ModuleSchema['granularity']['captureLevel'] })
              }
              className="input mt-1.5"
            >
              {SCOPE_LEVELS_CAPTURE.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="label mb-0">Reference number prefix</span>
            <span className="mt-1 block text-xs text-ink-600">
              e.g. {draft.granularity.numbering.prefix}-2026-014
            </span>
            <input
              value={draft.granularity.numbering.prefix}
              onChange={(e) =>
                patchGranularity({
                  numbering: { ...draft.granularity.numbering, prefix: e.target.value.toUpperCase() },
                })
              }
              className="input mt-1.5"
            />
          </label>
        </div>

        <ListEditor
          label="Classifications"
          help="How records are categorised. Removing one keeps it on existing records but stops it being chosen."
          values={draft.granularity.classifications}
          onChange={(classifications) => patchGranularity({ classifications })}
        />

        <ListEditor
          label="Workflow stages"
          help="In order, first to last. A stage cannot be removed while records sit in it — they would have nowhere to advance from."
          values={draft.granularity.workflow}
          onChange={(workflow) => patchGranularity({ workflow })}
        />
      </section>

      {/* ── Fields ──────────────────────────────────────────────────────────── */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2">
            <span
              className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-clay-100 text-ink-500"
              aria-hidden
            >
              <ListChecks size={15} strokeWidth={2} />
            </span>
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
              Fields
            </span>
            <span className="chip bg-clay-100 text-ink-600">{fields.length}</span>
          </h2>
          <button type="button" onClick={addField} className="btn-ghost px-3 py-2 text-sm">
            <Plus size={14} strokeWidth={2.25} />
            Add field
          </button>
        </div>

        <ul className="mt-3 space-y-2">
          {fields.map((field, index) => (
            <li
              key={field.key}
              style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
            >
              <FieldEditor
                field={field}
                isFirst={index === 0}
                isLast={index === fields.length - 1}
                expanded={expanded === field.key}
                otherFieldKeys={fields.filter((f) => f.key !== field.key).map((f) => f.key)}
                onToggle={() => setExpanded((e) => (e === field.key ? null : field.key))}
                onPatch={(patch) => patchField(field.key, patch)}
                onRemove={() => removeField(field.key)}
                onMove={(d) => move(field.key, d)}
              />
            </li>
          ))}
        </ul>
      </section>

      {/* ── Save ────────────────────────────────────────────────────────────── */}
      <div className="clay-inset flex flex-wrap items-center gap-3 p-4">
        <form action={reviewAction}>
          <input type="hidden" name="draft" value={encodeDraft(draft)} />
          <button type="submit" disabled={reviewing || !dirty} className="btn-ghost">
            <Search size={15} strokeWidth={2} />
            {reviewing ? 'Checking…' : 'Review changes'}
          </button>
        </form>

        {outcome?.stage === 'reviewed' && outcome.publishable && (
          <form action={publishAction}>
            <input type="hidden" name="draft" value={encodeDraft(draft)} />
            <button type="submit" disabled={publishing} className="btn-primary">
              <Upload size={15} strokeWidth={2} />
              {publishing ? 'Publishing…' : `Publish version ${draft.version + 1}`}
            </button>
          </form>
        )}

        {!dirty && <span className="text-xs text-ink-500">No changes yet.</span>}

        {customised && (
          <form action={resetAction} className="ml-auto">
            <button
              type="submit"
              disabled={resetting}
              className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900 disabled:opacity-50"
            >
              <Undo2 size={14} strokeWidth={2} />
              {resetting ? 'Resetting…' : 'Reset to shipped default'}
            </button>
          </form>
        )}
      </div>

      <p className="text-xs text-ink-600">
        Editing {moduleLabel}. Nothing is saved until you publish, and publishing never changes a
        record that already exists — each one keeps the schema version it was captured under.
      </p>
    </div>
  )
}

function ChangeReport({ changes }: { changes: readonly SchemaChange[] }) {
  if (changes.length === 0) return null

  const order: Record<SchemaChange['severity'], number> = { blocked: 0, warning: 1, safe: 2 }
  const sorted = [...changes].sort((a, b) => order[a.severity] - order[b.severity])

  return (
    <section className="card overflow-hidden">
      <h2 className="flex items-center gap-2 border-b border-clay-200 px-5 py-3 text-sm font-semibold text-ink-900">
        <Eye size={15} strokeWidth={2} className="text-ink-500" />
        What publishing this would do
      </h2>
      <ul className="divide-y divide-clay-200">
        {sorted.map((change, i) => (
          <li key={`${change.field}-${i}`} className="px-5 py-3">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {/* The word carries the severity; the colour reinforces it. Never
                  colour alone. */}
              <span className={`chip ${SEVERITY_TONE[change.severity]}`}>
                {change.severity === 'blocked'
                  ? 'Blocked'
                  : change.severity === 'warning'
                    ? 'Warning'
                    : 'Safe'}
              </span>
              <span className="font-mono text-xs text-ink-500">{change.field}</span>
            </p>
            <p className="mt-1.5 text-sm text-ink-600">{change.message}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

const SEVERITY_TONE: Record<SchemaChange['severity'], string> = {
  blocked: 'bg-red-50 text-red-700',
  warning: 'bg-amber-50 text-amber-700',
  safe: 'bg-emerald-50 text-emerald-700',
}

interface FieldEditorProps {
  readonly field: FieldDefinition
  readonly isFirst: boolean
  readonly isLast: boolean
  readonly expanded: boolean
  readonly otherFieldKeys: readonly string[]
  readonly onToggle: () => void
  readonly onPatch: (patch: Partial<FieldDefinition>) => void
  readonly onRemove: () => void
  readonly onMove: (direction: -1 | 1) => void
}

function FieldEditor({
  field,
  isFirst,
  isLast,
  expanded,
  otherFieldKeys,
  onToggle,
  onPatch,
  onRemove,
  onMove,
}: FieldEditorProps) {
  const optionsText = (field.options ?? []).join('\n')

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
        <div className="flex flex-col text-ink-500">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={isFirst}
            aria-label={`Move ${field.label} up`}
            className="px-1 leading-none transition-colors hover:text-ink-900 disabled:opacity-30"
          >
            <ChevronUp size={14} strokeWidth={2.25} />
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={isLast}
            aria-label={`Move ${field.label} down`}
            className="px-1 leading-none transition-colors hover:text-ink-900 disabled:opacity-30"
          >
            <ChevronDown size={14} strokeWidth={2.25} />
          </button>
        </div>

        <button
          type="button"
          onClick={onToggle}
          className="flex flex-1 flex-wrap items-center gap-2 text-left"
        >
          <span className="text-sm font-semibold text-ink-900">{field.label}</span>
          <span className="font-mono text-xs text-ink-500">{field.key}</span>
          {field.core && (
            <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-500">
              core
            </span>
          )}
          {field.required && <span className="text-xs text-ink-500">required</span>}
          {isEncrypted(field.sensitivity) && (
            <span className="chip bg-orange-50 text-orange-700">
              <Lock size={11} strokeWidth={2.25} />
              {field.sensitivity === 'encrypted:medical' ? 'medical key' : 'encrypted'}
            </span>
          )}
        </button>

        <span className="text-xs text-ink-500">{field.type}</span>

        <button
          type="button"
          onClick={onRemove}
          disabled={field.core}
          title={
            field.core
              ? 'Core fields cannot be removed — queries, security rules and reports depend on them.'
              : undefined
          }
          className="btn-ghost px-2.5 py-1.5 text-xs"
        >
          <Trash2 size={13} strokeWidth={2} />
          Remove
        </button>
      </div>

      {expanded && (
        <div className="clay-inset space-y-4 rounded-none px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="label mb-0">Label</span>
              <input
                value={field.label}
                onChange={(e) => onPatch({ label: e.target.value })}
                className="input mt-1"
              />
            </label>

            <label className="block">
              <span className="label mb-0">Type</span>
              <select
                value={field.type}
                disabled={field.core}
                onChange={(e) => onPatch({ type: e.target.value as FieldType })}
                className="input mt-1 disabled:opacity-60"
              >
                {FIELD_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              {field.core && (
                <span className="mt-1 block text-xs text-ink-600">
                  A core field’s type is fixed — values already stored were captured as{' '}
                  {field.type}.
                </span>
              )}
            </label>
          </div>

          <label className="block">
            <span className="label mb-0">Help text</span>
            <input
              value={field.help ?? ''}
              onChange={(e) => onPatch({ help: e.target.value })}
              placeholder="Shown under the label. Say what a good answer looks like."
              className="input mt-1"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-ink-800">
              <input
                type="checkbox"
                checked={field.required}
                onChange={(e) => onPatch({ required: e.target.checked })}
              />
              Required
            </label>

            <label className="block">
              <span className="label mb-0">Group</span>
              <input
                value={field.group ?? ''}
                onChange={(e) => onPatch({ group: e.target.value })}
                placeholder="Optional heading"
                className="input mt-1"
              />
            </label>
          </div>

          {/* ── Sensitivity: locked on every existing field ─────────────────── */}
          <label className="block">
            <span className="label mb-0">Storage</span>
            <select
              value={field.sensitivity}
              disabled
              onChange={(e) => onPatch({ sensitivity: e.target.value as Sensitivity })}
              className="input mt-1 opacity-60"
            >
              {SENSITIVITIES.map((s) => (
                <option key={s} value={s}>
                  {s === 'plain'
                    ? 'Plain — queryable and chartable'
                    : s === 'encrypted:general'
                      ? 'Encrypted — general key'
                      : 'Encrypted — medical key'}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-ink-600">
              Encryption cannot be switched on an existing field. Publishing that change would not
              re-encrypt what is already stored, leaving some values readable that should not be, or
              sealed under a key nothing looks for. It needs a migration.
            </span>
          </label>

          {(field.type === 'select' || field.type === 'multiselect') && (
            <label className="block">
              <span className="label mb-0">Options</span>
              <span className="mt-1 block text-xs text-ink-600">
                One per line. Removing one keeps it on records that already use it.
              </span>
              <textarea
                rows={Math.max(3, (field.options ?? []).length + 1)}
                value={optionsText}
                onChange={(e) =>
                  onPatch({
                    options: e.target.value
                      .split('\n')
                      .map((o) => o.trim())
                      .filter((o) => o !== ''),
                  })
                }
                className="input mt-1"
              />
            </label>
          )}

          {(field.type === 'number' || field.type === 'text' || field.type === 'textarea') && (
            <div className="grid gap-4 sm:grid-cols-3">
              {field.type === 'number' ? (
                <>
                  <NumberInput
                    label="Minimum"
                    value={field.validation?.min}
                    onChange={(min) => onPatch({ validation: { ...field.validation, min } })}
                  />
                  <NumberInput
                    label="Maximum"
                    value={field.validation?.max}
                    onChange={(max) => onPatch({ validation: { ...field.validation, max } })}
                  />
                </>
              ) : (
                <NumberInput
                  label="Max length"
                  value={field.validation?.maxLength}
                  onChange={(maxLength) =>
                    onPatch({ validation: { ...field.validation, maxLength } })
                  }
                />
              )}
            </div>
          )}

          {/* ── Conditional visibility ──────────────────────────────────────── */}
          <fieldset className="clay p-4">
            <legend className="label mb-0 px-1">Show this field only when…</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="label mb-0">Controlling field</span>
                <select
                  value={field.visibleWhen?.field ?? ''}
                  onChange={(e) =>
                    onPatch(
                      e.target.value === ''
                        ? { visibleWhen: undefined }
                        : {
                            visibleWhen: {
                              field: e.target.value,
                              in: field.visibleWhen?.in ?? [],
                            },
                          },
                    )
                  }
                  className="input mt-1"
                >
                  <option value="">Always shown</option>
                  {otherFieldKeys.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>

              {field.visibleWhen && (
                <label className="block">
                  <span className="label mb-0">…has one of these values</span>
                  <input
                    value={field.visibleWhen.in.map(String).join(', ')}
                    onChange={(e) =>
                      onPatch({
                        visibleWhen: {
                          field: field.visibleWhen!.field,
                          in: e.target.value
                            .split(',')
                            .map((v) => v.trim())
                            .filter((v) => v !== ''),
                        },
                      })
                    }
                    placeholder="lost_time, reportable"
                    className="input mt-1"
                  />
                </label>
              )}
            </div>
            {field.required && field.visibleWhen && (
              <p className="mt-2 text-xs text-ink-600">
                This field is required, but only while it is shown — it will not block a record
                where the condition does not apply.
              </p>
            )}
          </fieldset>
        </div>
      )}
    </div>
  )
}

function NumberInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | undefined
  onChange: (value: number | undefined) => void
}) {
  return (
    <label className="block">
      <span className="label mb-0">{label}</span>
      <input
        type="number"
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        className="input mt-1"
      />
    </label>
  )
}

/** Edit an ordered list of short strings — classifications, workflow stages. */
function ListEditor({
  label,
  help,
  values,
  onChange,
}: {
  label: string
  help: string
  values: readonly string[]
  onChange: (values: string[]) => void
}) {
  const [text, setText] = useState(values.join('\n'))

  return (
    <label className="mt-4 block">
      <span className="label mb-0">{label}</span>
      <span className="mt-1 block text-xs text-ink-600">{help}</span>
      <textarea
        rows={Math.max(3, values.length + 1)}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          onChange(
            e.target.value
              .split('\n')
              .map((v) => v.trim())
              .filter((v) => v !== ''),
          )
        }}
        className="input mt-1.5 font-mono"
      />
    </label>
  )
}
