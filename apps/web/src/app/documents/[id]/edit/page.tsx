import Link from 'next/link'
import { notFound } from 'next/navigation'
import { IN_FORCE_STATUS, type ControlledDocument, type ModuleSchema } from '@weehs/domain'
import { AlertTriangle, ArrowLeft, FilePen } from 'lucide-react'
import { DocumentForm } from '@/components/document-form'
import { ReviewClock, StatusPill } from '@/components/document-review-badge'
import { getPrincipal } from '@/server/session'
import { DocumentNotFound, documentDetail, documentFormContext, documentSites } from '@/server/documents'
import { listMembers } from '@/server/members'
import { updateDocumentAction } from '../../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Edit document · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// Edit one document version in place.
//
// ── Why an in-force version can be edited at all ─────────────────────────────
//
// Fixing a typo in a published procedure should not require a full revision cycle.
// Forcing one teaches people to leave errors in force rather than raise paperwork,
// which is worse than the typo. A SUBSTANTIVE change is a different thing and goes
// through the revision control on the document's own page, which starts the
// acknowledgement count again from nobody. The line between the two is a judgement
// no system can make, so the edit is recorded with its actor rather than the system
// pretending to police it — and the banner below says so out loud, because somebody
// about to rewrite a clause here needs to know what they are NOT doing.
//
// Identity, lifecycle and the acknowledgement log are absent from this form by
// construction: they are in the server's SERVER_OWNED list, so a submitted value for
// any of them is ignored. There is nothing to hide here, because there is nothing
// rendered.
// ─────────────────────────────────────────────────────────────────────────────

export default async function EditDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id: rawId } = await params
  const id = decodeURIComponent(rawId)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let detail: Awaited<ReturnType<typeof documentDetail>>
  try {
    // NotFound rather than Forbidden for a document the caller may not read —
    // confirming it exists to somebody with no access leaks another site's
    // document set. Whether they may WRITE it is the separate check below.
    detail = await documentDetail(principal, id)
  } catch (error) {
    if (error instanceof DocumentNotFound) notFound()
    throw error
  }

  const document = detail.document

  const [context, sites, members] = await Promise.all([
    documentFormContext(principal),
    documentSites(principal),
    listMembers(principal).catch(() => []),
  ])

  if (!detail.canEdit) {
    return (
      <Denied>
        You can read <strong>{document.documentNumber || document.ref}</strong> but not change it.
        Editing a document is open to Admins, to Region and Entity Admins within their scope, and to
        the Site Admin at the site it is filed against.
      </Denied>
    )
  }

  // documentFormContext offers only sites the caller may CREATE at, which is the
  // right list for a new document and the wrong one here: a caller can hold edit
  // over a document whose site is outside their create scope, and a dropdown missing
  // the document's own site would make "save without moving it" impossible. The
  // server accepts any site the caller can view, so the current one is added back.
  const siteOptions = context.siteOptions.some((option) => option.value === document.siteId)
    ? context.siteOptions
    : [...currentSiteOption(sites, document), ...context.siteOptions]

  const userOptions = members
    .filter((member) => member.status === 'active')
    .map((member) => ({
      value: member.uid,
      label: member.displayName || member.email || member.uid,
    }))

  // The stored owner may no longer be an active member — they left, or their
  // membership was suspended. Keeping them as an option means an edit to the review
  // date does not silently reassign the document to whoever happens to be first in
  // the list, which is what a select with no matching value would do.
  const withOwner =
    document.ownerUserId !== '' && !userOptions.some((o) => o.value === document.ownerUserId)
      ? [
          {
            value: document.ownerUserId,
            label: `${document.ownerUserId} — no longer an active member`,
          },
          ...userOptions,
        ]
      : userOptions

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href={`/documents/${id}`}
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          {document.documentNumber || document.ref}
        </Link>
      </nav>

      <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
          <FilePen size={20} strokeWidth={1.75} />
        </span>
        Edit {document.title}
      </h1>
      <p className="mt-2 text-sm text-ink-600">
        <span className="font-mono">{document.ref}</span> · version{' '}
        <span className="font-mono">{document.versionLabel}</span>
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <StatusPill status={detail.currentStage} />
        <ReviewClock review={detail.summary.review} />
      </div>

      {document.status === IN_FORCE_STATUS && (
        <p
          className="clay-inset mt-4 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-medium)' }}
        >
          <AlertTriangle
            size={15}
            strokeWidth={2}
            aria-hidden
            className="mr-1.5 inline-block align-[-2px]"
            style={{ color: 'var(--color-severity-medium)' }}
          />
          This version is <strong>in force</strong>, so people are working to it now and{' '}
          {detail.acknowledgement.acknowledged.length}{' '}
          {detail.acknowledgement.acknowledged.length === 1 ? 'person has' : 'people have'}{' '}
          acknowledged it as it stands. Correcting a typo here is fine and leaves those
          acknowledgements intact. If the meaning changes, close this and{' '}
          <Link
            href={`/documents/${id}`}
            className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
          >
            open a revision
          </Link>{' '}
          instead — a changed procedure has to be read again, and only a revision asks for that.
        </p>
      )}

      <DocumentForm
        action={updateDocumentAction.bind(null, id)}
        schema={context.schema}
        siteOptions={siteOptions}
        userOptions={withOwner}
        initialValues={initialValuesFor(document, context.schema)}
        mode="edit"
      />

      <p className="mt-6 text-xs text-ink-500">
        The register reference, the version number and the approval stage are set by the system. The
        stage moves through the approval control on the document&rsquo;s own page, which keeps its
        history append-only; the acknowledgement log is never editable from any form, which is what
        makes it evidence.
      </p>
    </main>
  )
}

/**
 * The document's own site as a form option, or nothing.
 *
 * Nothing rather than a placeholder when the site is not in the caller's readable
 * register: a fabricated label would name a site the register cannot confirm, and
 * the save would be refused by resolveSite anyway with a message that says why.
 */
function currentSiteOption(
  sites: readonly { siteId: string; code: string; name: string }[],
  document: Pick<ControlledDocument, 'siteId'>,
): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const site = sites.find((candidate) => candidate.siteId === document.siteId)
  if (!site) return []
  return [{ value: site.siteId, label: `${site.code} — ${site.name}` }]
}

/**
 * Stored values, keyed the way SchemaForm expects.
 *
 * Only keys the schema actually defines, so a field the org has since removed does
 * not arrive back as an unknown key on the next save. Nulls and blanks are omitted
 * rather than passed through: SchemaForm treats a missing value as "not answered",
 * where a null would render as the string "null" in a text input.
 *
 * An EMPTY ARRAY is deliberately kept. `sdsHazardClasses: []` on a sheet filed as
 * not classified is an answer, and dropping it would leave the multiselect unable to
 * tell "nothing applies" from "nobody looked".
 */
function initialValuesFor(
  document: ControlledDocument,
  schema: ModuleSchema,
): Record<string, unknown> {
  const stored = document as unknown as Record<string, unknown>
  const values: Record<string, unknown> = {}
  for (const field of schema.fields) {
    const value = stored[field.key]
    if (value === null || value === undefined || value === '') continue
    values[field.key] = value
  }
  return values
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
