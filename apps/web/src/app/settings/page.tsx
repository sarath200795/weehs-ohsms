import Link from 'next/link'
import {
  DEFAULT_SCHEMAS,
  MODULE_BY_KEY,
  ORG_WIDE,
  can,
  isEncrypted,
  orderedFields,
  type FieldDefinition,
  type ModuleSchema,
} from '@weehs/domain'
import { getPrincipal } from '@/server/session'
import { getSchemas } from '@/server/schemas'
import {
  AlertTriangle,
  ArrowLeft,
  Info,
  Lock,
  Settings,
  SlidersHorizontal,
} from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  if (!can(principal, 'view:org_settings', ORG_WIDE)) {
    return (
      <Denied>
        Organization Settings decides what every site in the organization captures, so it is
        limited to Admins.
      </Denied>
    )
  }

  const editable = can(principal, 'edit:org_settings', ORG_WIDE)
  const moduleIds = Object.keys(DEFAULT_SCHEMAS)

  let schemas: Awaited<ReturnType<typeof getSchemas>> = []
  let loadError: string | null = null
  try {
    schemas = await getSchemas(principal, moduleIds)
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load schemas'
  }

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <nav className="mb-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          WEEHS
        </Link>
      </nav>

      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-clay-100 text-ink-600">
          <Settings size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">
            Organization Settings
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-600">
            What each module captures, and how deeply. Changes apply to new records only — every
            record keeps the schema version it was captured under, so historical reports continue
            to mean what they meant.
          </p>
          {!editable && (
            <p className="mt-2 text-xs text-ink-500">You can review these but not change them.</p>
          )}
        </div>
      </header>

      {loadError && (
        <div
          role="alert"
          className="clay-inset mt-6 flex items-start gap-2.5 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          {loadError}
        </div>
      )}

      <div className="mt-8 space-y-8">
        {schemas.map(({ moduleId, schema, customised }, index) =>
          schema ? (
            <ModuleSchemaPanel
              key={moduleId}
              moduleId={moduleId}
              schema={schema}
              customised={customised}
              editable={editable}
              index={index}
            />
          ) : null,
        )}
      </div>

      <section className="clay-inset mt-12 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <Info size={15} strokeWidth={2} className="text-ink-500" />
          Why some fields cannot be changed
        </h2>
        <ul className="mt-3 space-y-2 text-sm text-ink-600">
          <li>
            <strong className="text-ink-800">Core fields</strong> are relied on by queries,
            security rules and statutory reports. They can be relabelled and reordered, but not
            removed or retyped.
          </li>
          <li>
            <strong className="text-ink-800">Encryption cannot be switched in place.</strong>{' '}
            Turning it on or off would not re-encrypt what is already stored, leaving some values
            readable that should not be, or sealed under a key nothing looks for. It requires a
            migration.
          </li>
          <li>
            <strong className="text-ink-800">A workflow stage cannot be removed</strong> while
            records sit in it — they could not advance, because the stage they are in would no
            longer exist.
          </li>
        </ul>
      </section>
    </main>
  )
}

function ModuleSchemaPanel({
  moduleId,
  schema,
  customised,
  editable,
  index,
}: {
  moduleId: string
  schema: ModuleSchema
  customised: boolean
  editable: boolean
  index: number
}) {
  const label = MODULE_BY_KEY[moduleId]?.label ?? moduleId
  const fields = orderedFields(schema)
  const sealed = fields.filter((f) => isEncrypted(f.sensitivity))

  return (
    <section
      className="card overflow-hidden"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-clay-200 px-5 py-4">
        <div className="flex items-center gap-3">
          <span
            className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-clay-100 text-ink-500"
            aria-hidden
          >
            <SlidersHorizontal size={19} strokeWidth={1.75} />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-ink-900">{label}</h2>
            <p className="mt-0.5 text-xs text-ink-600">
              Version {schema.version} · {fields.length} fields
              {sealed.length > 0 && ` · ${sealed.length} encrypted`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={`chip ${
              customised ? 'bg-brand-50 text-brand-700' : 'bg-clay-100 text-ink-600'
            }`}
          >
            {customised ? 'Customised for this organization' : 'Using the shipped default'}
          </span>
          {editable && (
            <Link
              href={`/settings/${moduleId}` as '/settings'}
              className="btn-ghost px-3 py-2 text-sm"
            >
              Configure
            </Link>
          )}
        </div>
      </header>

      <div className="grid gap-4 border-b border-clay-200 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Location captured to" value={schema.granularity.captureLevel} />
        <Fact
          label="Reference numbers"
          value={`${schema.granularity.numbering.prefix}-… per ${schema.granularity.numbering.scope}${
            schema.granularity.numbering.reset === 'yearly' ? ', reset yearly' : ''
          }`}
        />
        <Fact
          label="Classifications"
          value={`${schema.granularity.classifications.length}`}
          detail={schema.granularity.classifications.join(', ')}
        />
        <Fact
          label="Workflow"
          value={`${schema.granularity.workflow.length} stages`}
          detail={schema.granularity.workflow.join(' → ')}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="text-left">
            <tr>
              <Th>Field</Th>
              <Th>Type</Th>
              <Th>Required</Th>
              <Th>Storage</Th>
              <Th>Shown when</Th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => (
              <FieldRow key={field.key} field={field} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function FieldRow({ field }: { field: FieldDefinition }) {
  return (
    <tr className="border-t border-clay-200">
      <td className="px-5 py-2.5 align-top">
        <span className="font-medium text-ink-900">{field.label}</span>
        <span className="ml-2 font-mono text-xs text-ink-500">{field.key}</span>
        {field.core && (
          <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide text-ink-500">
            core
          </span>
        )}
        {field.group && <p className="text-xs text-ink-500">{field.group}</p>}
      </td>
      <td className="px-5 py-2.5 align-top text-ink-600">
        {field.type}
        {(field.options?.length ?? 0) > 0 && (
          <p className="text-xs text-ink-500">{field.options?.length} options</p>
        )}
      </td>
      <td className="px-5 py-2.5 align-top text-ink-800">{field.required ? 'Yes' : '—'}</td>
      <td className="px-5 py-2.5 align-top">
        {isEncrypted(field.sensitivity) ? (
          <span
            className="chip bg-orange-50 text-orange-700"
            title="Encrypted client-side. Not queryable or aggregatable."
          >
            <Lock size={11} strokeWidth={2.25} />
            {field.sensitivity === 'encrypted:medical' ? 'Medical key' : 'Encrypted'}
          </span>
        ) : (
          <span className="chip bg-clay-100 text-ink-600" title="Queryable and chartable.">
            Plain
          </span>
        )}
      </td>
      <td className="px-5 py-2.5 align-top text-xs text-ink-600">
        {field.visibleWhen
          ? `${field.visibleWhen.field} is ${field.visibleWhen.in.join(' or ')}`
          : 'Always'}
      </td>
    </tr>
  )
}

function Fact({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p>
      <p className="mt-1 text-sm text-ink-900">{value}</p>
      {detail && <p className="mt-0.5 text-xs text-ink-600">{detail}</p>}
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-5 py-2.5 text-xs font-semibold uppercase tracking-wide text-ink-600">
      {children}
    </th>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          WEEHS
        </Link>
      </nav>
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-800">{children}</p>
      </div>
    </main>
  )
}
