import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  DEFAULT_SCHEMAS,
  MODULE_BY_KEY,
  ORG_WIDE,
  can,
  defaultSchemaFor,
} from '@weehs/domain'
import { SchemaEditor } from '@/components/schema-editor'
import { getPrincipal } from '@/server/session'
import { getSchemas } from '@/server/schemas'
import { ArrowLeft, SlidersHorizontal } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function EditSchemaPage({
  params,
}: {
  params: Promise<{ moduleId: string }>
}) {
  const { moduleId } = await params

  // Only modules that ship a default are configurable — a module with no schema
  // has nothing to edit, and 404 is the honest answer rather than an empty editor.
  if (!defaultSchemaFor(moduleId)) notFound()

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  if (!can(principal, 'edit:org_settings', ORG_WIDE)) {
    return (
      <Denied>
        A schema change decides what every site in the organization captures, so editing is
        limited to Admins. You may still review it from{' '}
        <Link href="/settings" className="font-semibold text-brand-700 hover:text-brand-800">
          Organization Settings
        </Link>
        .
      </Denied>
    )
  }

  const [entry] = await getSchemas(principal, [moduleId])
  if (!entry?.schema) notFound()

  const label = MODULE_BY_KEY[moduleId]?.label ?? moduleId

  return (
    <main className="mx-auto max-w-4xl px-6 py-10">
      <BackNav />

      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-clay-100 text-ink-600">
          <SlidersHorizontal size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">{label}</h1>
          <p className="mt-1 text-sm text-ink-600">
            Version {entry.schema.version} ·{' '}
            {entry.customised ? 'customised for this organization' : 'using the shipped default'}
          </p>
        </div>
      </header>

      <div className="mt-8">
        <SchemaEditor
          schema={entry.schema}
          moduleLabel={label}
          customised={entry.customised}
        />
      </div>
    </main>
  )
}

export function generateStaticParams() {
  return Object.keys(DEFAULT_SCHEMAS).map((moduleId) => ({ moduleId }))
}

function BackNav() {
  return (
    <nav className="mb-6">
      <Link
        href="/settings"
        className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} />
        Organization Settings
      </Link>
    </nav>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <BackNav />
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-800">{children}</p>
      </div>
    </main>
  )
}
