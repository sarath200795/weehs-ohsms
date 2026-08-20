import Link from 'next/link'
import { ArrowLeft, FilePlus2 } from 'lucide-react'
import { DocumentForm } from '@/components/document-form'
import { getPrincipal } from '@/server/session'
import { documentFormContext } from '@/server/documents'
import { listMembers } from '@/server/members'
import { createDocumentAction } from '../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Add a document · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Register a document's first version.
//
// Every field on this page comes from the org's `documents` schema and is rendered
// by SchemaForm inside DocumentForm — including the safety-data-sheet group, which
// appears only once the type is set to Safety Data Sheet. There is no per-field
// markup here, and that is deliberate: a module that hand-writes its own form is a
// module whose fields stop being configuration.
//
// A new document always enters at the workflow's FIRST stage — a draft. It is not
// in force, imposes no obligation and cannot be acknowledged until it is published,
// which happens through the approval control on its own page.
// ─────────────────────────────────────────────────────────────────────────────

export default async function NewDocumentPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let context: Awaited<ReturnType<typeof documentFormContext>> | null = null
  let members: Awaited<ReturnType<typeof listMembers>> = []
  let loadError: string | null = null
  try {
    // The member list is allowed to fail on its own: a caller who cannot read the
    // directory still gets a diagnosable page below rather than a blank error, and
    // the schema failing is a different problem with a different message.
    const loaded = await Promise.all([
      documentFormContext(principal),
      listMembers(principal).catch(() => []),
    ])
    context = loaded[0]
    members = loaded[1]
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load the document form'
  }

  if (loadError !== null || context === null) {
    return <Denied>{loadError ?? 'Could not load the document form.'}</Denied>
  }

  // No site the caller may file at means no create authority anywhere. Say so
  // before rendering a form whose every submission would be refused.
  if (context.siteOptions.length === 0) {
    return (
      <Denied>
        Your roles do not allow adding a document anywhere. A document takes its region and entity
        from the site register, so it can only be filed at a site you administer — Employees read the
        register and acknowledge what applies to them.
      </Denied>
    )
  }

  const userOptions = members
    .filter((member) => member.status === 'active')
    .map((member) => ({
      value: member.uid,
      label: member.displayName || member.email || member.uid,
    }))

  // The owner is a required `user` field, and SchemaForm renders a `user` field as a
  // select over options the schema cannot know. With none, the form is unsubmittable
  // and the error would point at a field with nothing in it — so the cause is named
  // here instead of being discovered on submit.
  if (userOptions.length === 0) {
    return (
      <Denied>
        No active members could be listed, so there is nobody to name as the document&rsquo;s owner.
        That field is required, because a document with no owner is one nobody gets asked about when
        its review falls due. Check that the organization has active members and that your role
        allows you to see them.
      </Denied>
    )
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/documents"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Documents &amp; SDS
        </Link>
      </nav>
      <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <FilePlus2 size={20} strokeWidth={1.75} />
        </span>
        Add a document
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        A register reference is allocated on save, numbered per site and reset yearly. Your own
        document number is a separate field and is the one a printed footer carries — the register
        refuses a second live document sharing it at the same site, because two authoritative copies
        of one procedure is how somebody ends up working to the wrong instructions.
      </p>

      <DocumentForm
        action={createDocumentAction}
        schema={context.schema}
        siteOptions={context.siteOptions}
        userOptions={userOptions}
        mode="create"
      />
    </main>
  )
}

function Denied({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/documents"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Documents &amp; SDS
        </Link>
      </nav>
      <div className="clay-inset p-8 text-center">
        <p className="text-sm text-ink-700">{children}</p>
      </div>
    </main>
  )
}
