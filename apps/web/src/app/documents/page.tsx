import Link from 'next/link'
import {
  DOCUMENT_TYPES,
  IN_FORCE_STATUS,
  isDocumentType,
  type DocumentType,
} from '@weehs/domain'
import {
  Album,
  AlertTriangle,
  ArrowLeft,
  Award,
  ClipboardList,
  FileText,
  FlaskConical,
  Inbox,
  KeyRound,
  ListChecks,
  Plus,
  Scale,
  type LucideIcon,
} from 'lucide-react'
import {
  AcknowledgementPill,
  ReviewClock,
  StatusPill,
} from '@/components/document-review-badge'
import { getPrincipal } from '@/server/session'
import { listDocuments, type DocumentRegister, type DocumentRow } from '@/server/documents'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Documents & SDS · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The controlled-document register.
//
// ── Why it is ordered worst-first and not by reference ───────────────────────
//
// The register's whole promise is that somebody can find out whether the copy in
// their hand is current, and the organisation can find out which of its documents
// have quietly gone out of date. Sorted by reference this is a filing cabinet;
// ordered by review urgency — which is what `compareDocumentUrgency` does on the
// server — it is a work list. The server has already sorted, so this page does not
// re-sort and cannot disagree with the export about which document is worst.
//
// ── Why the filters are links and not a control ──────────────────────────────
//
// Every filter is a plain <a> carrying a query string, so it works with no
// JavaScript, is bookmarkable, and can be pasted into an email — "here are the
// eleven overdue ones" is a message somebody actually sends. The filtering itself
// happens over the rows already fetched rather than as a second query: the server
// read is bounded and site-scoped, and a per-filter query would multiply the cost
// of the multi-tenant read to save nothing.
//
// Review state is judged against each SITE's local date, upstream in listDocuments.
// Nothing on this page recomputes it, which is what stops a server in UTC reporting
// an Asia/Kolkata document overdue five and a half hours early.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One saved way of looking at the register.
 *
 * `match` rather than a status string because the useful cuts are not all one
 * field: "needs attention" is the domain's own `isFinding`, which folds review
 * date, expiry and in-force status into the single question the module exists to
 * answer. Reconstructing that here from the review state would be a second
 * definition of a compliance finding.
 */
interface RegisterView {
  readonly key: string
  readonly label: string
  readonly match: (row: DocumentRow) => boolean
}

const ALL_DOCUMENTS: RegisterView = { key: 'all', label: 'All', match: () => true }

const VIEWS: readonly RegisterView[] = [
  ALL_DOCUMENTS,
  { key: 'findings', label: 'Needs attention', match: (r) => r.summary.review.isFinding },
  { key: 'overdue', label: 'Review overdue', match: (r) => r.summary.review.state === 'overdue' },
  { key: 'due_soon', label: 'Due soon', match: (r) => r.summary.review.state === 'due_soon' },
  {
    key: 'not_scheduled',
    label: 'No review date',
    match: (r) => r.summary.review.state === 'not_scheduled',
  },
  { key: 'in_force', label: 'In force', match: (r) => r.summary.status === IN_FORCE_STATUS },
  {
    key: 'unread',
    label: 'Not fully read',
    match: (r) =>
      r.summary.status === IN_FORCE_STATUS &&
      r.summary.acknowledgement.hasAudience &&
      !r.summary.acknowledgement.complete,
  },
  {
    key: 'in_progress',
    label: 'In drafting or review',
    match: (r) =>
      r.summary.status === 'draft' ||
      r.summary.status === 'in_review' ||
      r.summary.status === 'approved',
  },
]

/* ── The icon a row leads with ────────────────────────────────────────────────
   Keyed off what the document IS, so a safety data sheet is recognisable in a
   register of policies at a glance rather than after reading the Type column.
   Kept here rather than in the domain schema for the same reason page.tsx keeps
   its module icons in the web app: a lucide component is presentation.
   ─────────────────────────────────────────────────────────────────────────── */
const TYPE_ICON: Readonly<Record<DocumentType, LucideIcon>> = {
  Policy: Scale,
  Procedure: ListChecks,
  'Safety Data Sheet': FlaskConical,
  Form: ClipboardList,
  Permit: KeyRound,
  Certificate: Award,
}

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; type?: string }>
}) {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <Empty
          title="Not signed in"
          body="Sign in to see the controlled documents and safety data sheets at the sites your roles cover."
        />
        <p className="mt-4 text-center">
          <Link href="/sign-in" className="text-sm font-semibold text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </Shell>
    )
  }

  const params = await searchParams

  let register: DocumentRegister | null = null
  let loadError: string | null = null
  try {
    register = await listDocuments(principal)
  } catch (error) {
    // Reported, not thrown into a blank error page. "The register is empty" and
    // "the register is unreachable" call for entirely different actions, and a
    // register that fails silently is one nobody knows to distrust.
    loadError = error instanceof Error ? error.message : 'Could not load the document register'
  }

  const view = VIEWS.find((v) => v.key === params.view) ?? ALL_DOCUMENTS
  const type: DocumentType | null = isDocumentType(params.type) ? params.type : null

  const all = register?.rows ?? []
  // Type first, so the counts on the view chips describe what clicking one would
  // actually show. Counting against the unfiltered set would put a number on a chip
  // that does not match the table it leads to.
  const byType = type === null ? all : all.filter((r) => r.summary.documentType === type)
  const rows = byType.filter((r) => view.match(r))

  const stats = register?.stats
  const query = (over: Record<string, string>): Record<string, string> => ({
    ...(view.key === ALL_DOCUMENTS.key ? {} : { view: view.key }),
    ...(type === null ? {} : { type }),
    ...over,
  })

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-sky-50 text-sky-600">
            <FileText size={22} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-900">
              Documents &amp; SDS
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              {stats
                ? `${stats.total} ${stats.total === 1 ? 'document' : 'documents'} you can reach · ` +
                  `${stats.inForce} in force`
                : 'Policies, procedures, permits, certificates and safety data sheets'}
            </p>
          </div>
        </div>
        {/* Hidden when the caller may author nowhere. Presentation only —
            createDocument still decides, and a crafted POST bypasses this. */}
        {register?.canCreate && (
          <Link href="/documents/new" className="btn-primary">
            <Plus size={16} strokeWidth={2.25} />
            Add a document
          </Link>
        )}
      </header>

      {loadError && <LoadError title="Could not load the document register" detail={loadError} />}

      {register && register.rows.length === 0 && (
        <div className="mt-6">
          <Empty
            title="Nothing on the register yet"
            body="A controlled document is a policy, procedure, permit, certificate, form or safety data sheet with a version, an owner and a date it must be looked at again. Add the first one and the review clock starts."
          />
        </div>
      )}

      {stats && register && register.rows.length > 0 && (
        <>
          {/* Findings is the headline: it is the count of documents that are a
              compliance problem TODAY, computed once in the domain so the register,
              the tiles and any future export cannot disagree about it. */}
          <section className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile
              label="Needs attention"
              value={stats.findings}
              index={0}
              tone={stats.findings > 0 ? 'var(--color-severity-critical)' : undefined}
            />
            <Tile label="Review overdue" value={stats.byReviewState.overdue} index={1} />
            <Tile label="Review due soon" value={stats.byReviewState.due_soon} index={2} />
            {/* Its own number rather than folded into the rest: a document with no
                review date never becomes overdue, so it never escalates. It is the
                register's blind spot, and naming it is what makes it fixable. */}
            <Tile
              label="No review date"
              value={stats.byReviewState.not_scheduled}
              index={3}
              tone={
                stats.byReviewState.not_scheduled > 0 ? 'var(--color-severity-high)' : undefined
              }
            />
          </section>

          <section className="mt-3 grid gap-3 sm:grid-cols-3">
            <Tile label="In force" value={stats.inForce} index={4} />
            <Tile
              label="Awaiting acknowledgement"
              value={stats.acknowledgementOutstanding}
              index={5}
            />
            <Tile label="In drafting or review" value={stats.inProgress} index={6} />
          </section>

          {register.integrity.length > 0 && (
            <section
              className="card mt-6 border-l-4 p-4"
              style={{ borderLeftColor: 'var(--color-severity-critical)' }}
              role="alert"
            >
              <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                <AlertTriangle
                  size={16}
                  strokeWidth={2}
                  style={{ color: 'var(--color-severity-critical)' }}
                />
                Version chains that do not add up
              </h2>
              <p className="mt-1 text-sm text-ink-600">
                Surfaced here rather than left to be discovered. The worst of these — two versions
                of one procedure in force at the same time — means nobody at the sharp end can tell
                which instructions apply. None of the write paths in this module can produce them,
                so a problem below arrived by import, migration or restore.
              </p>
              <ul className="mt-2 space-y-1.5 text-sm text-ink-700">
                {register.integrity.map((problem) => (
                  <li key={`${problem.code}:${problem.message}`}>{problem.message}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="mt-8">
            <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-ink-900">
              <Album size={15} strokeWidth={2} className="text-ink-500" />
              Register
            </h2>

            <div className="mt-3 flex flex-wrap gap-2 text-sm">
              {VIEWS.map((candidate) => {
                const count = byType.filter(candidate.match).length
                return (
                  <FilterLink
                    key={candidate.key}
                    query={query({
                      ...(candidate.key === ALL_DOCUMENTS.key ? {} : { view: candidate.key }),
                    })}
                    // The "All" chip has to clear the view rather than set it, and
                    // spreading nothing over a query that already carries one would
                    // leave it in place.
                    replace={candidate.key === ALL_DOCUMENTS.key ? 'view' : null}
                    label={`${candidate.label} (${count})`}
                    active={candidate.key === view.key}
                  />
                )
              })}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-500">
                Type
              </span>
              <FilterLink
                query={query({})}
                replace="type"
                label="Any"
                active={type === null}
              />
              {DOCUMENT_TYPES.map((candidate) => (
                <FilterLink
                  key={candidate}
                  query={query({ type: candidate })}
                  replace={null}
                  label={candidate}
                  active={type === candidate}
                />
              ))}
            </div>

            {rows.length === 0 ? (
              <p className="clay-inset mt-4 p-6 text-center text-sm text-ink-600">
                No document on the register matches this filter. That is good news for
                &ldquo;{view.label}&rdquo; and worth checking for anything else.
              </p>
            ) : (
              /* Wide tables scroll inside their own container so the page body never
                 scrolls horizontally on a phone. */
              <div className="card mt-4 overflow-x-auto p-0">
                <table className="w-full min-w-[64rem] text-sm">
                  <caption className="sr-only">
                    Controlled documents, most urgent review first. Each row states its review
                    state in words as well as in colour.
                  </caption>
                  <thead className="bg-clay-100 text-left text-xs text-ink-600">
                    <tr>
                      <Th>Number</Th>
                      <Th>Title</Th>
                      <Th>Type</Th>
                      <Th>Site</Th>
                      <Th>Version</Th>
                      <Th>Stage</Th>
                      <Th>Review</Th>
                      <Th>Read</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ summary, siteCode, siteName, editable }, index) => {
                      const Icon = isDocumentType(summary.documentType)
                        ? TYPE_ICON[summary.documentType]
                        : FileText

                      return (
                        <tr
                          key={summary.id}
                          className="border-t border-clay-200 transition-colors hover:bg-clay-50"
                          // Staggered 40ms apart, and capped: on a register of two
                          // hundred documents an uncapped stagger would still be
                          // animating eight seconds after the page was usable.
                          style={{
                            animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both`,
                          }}
                        >
                          <Td>
                            <span className="flex items-start gap-2">
                              <Icon
                                size={16}
                                strokeWidth={1.75}
                                aria-hidden
                                className="mt-0.5 shrink-0 text-ink-400"
                              />
                              <span>
                                <Link
                                  href={`/documents/${summary.id}`}
                                  className="font-mono text-xs font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
                                >
                                  {summary.documentNumber || summary.ref}
                                </Link>
                                <span className="mt-0.5 block font-mono text-[11px] text-ink-500">
                                  {summary.ref}
                                </span>
                                {/* Per row, because a Region Admin's register can contain
                                    documents they may not write — one reached by an entity
                                    grant crossing into another region. */}
                                {!editable && (
                                  <span className="mt-0.5 block text-[11px] text-ink-500">
                                    View only
                                  </span>
                                )}
                              </span>
                            </span>
                          </Td>
                          <Td>
                            <span className="font-medium text-ink-900">{summary.title}</span>
                          </Td>
                          <Td className="text-ink-700">
                            {summary.documentType}
                            {/* A type the schema no longer offers is flagged rather than
                                rendered as if it were normal: its conditional fields have
                                stopped applying, so the record may be missing what its
                                kind requires. */}
                            {!summary.typeRecognised && (
                              <span
                                className="mt-0.5 block text-[11px]"
                                style={{ color: 'var(--color-severity-high)' }}
                              >
                                Not a type this organisation uses
                              </span>
                            )}
                          </Td>
                          <Td>
                            <span className="font-mono text-xs text-ink-700">{siteCode}</span>
                            <span className="mt-0.5 block text-[11px] text-ink-500">
                              {siteName}
                            </span>
                          </Td>
                          <Td className="font-mono text-xs tabular-nums text-ink-700">
                            {summary.versionLabel || '—'}
                          </Td>
                          <Td>
                            <StatusPill status={summary.status} />
                          </Td>
                          <Td>
                            <ReviewClock review={summary.review} />
                          </Td>
                          <Td>
                            <AcknowledgementPill state={summary.acknowledgement} />
                          </Td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </Shell>
  )
}

/**
 * A filter link.
 *
 * The query is passed as an object rather than a formatted string because
 * `typedRoutes` validates route literals and `"/documents?view=overdue"` is not
 * one. A UrlObject keeps the route checked and the query free-form, instead of
 * casting the check away.
 *
 * `replace` names a key to DROP from the inherited query — how the "Any"/"All"
 * chips clear their own dimension while leaving the other one alone. Spreading an
 * empty object over an existing query would leave the value in place, which is the
 * bug where clearing a filter does nothing.
 */
function FilterLink({
  query,
  replace,
  label,
  active,
}: {
  readonly query: Record<string, string>
  readonly replace: string | null
  readonly label: string
  readonly active: boolean
}) {
  const final: Record<string, string> = { ...query }
  if (replace !== null) delete final[replace]

  return (
    <Link
      href={{ pathname: '/documents', query: final }}
      aria-current={active ? 'page' : undefined}
      /* The selected filter is filled in brand rather than merely outlined. It is
         the one control on the page whose state has to survive a glance across
         sixteen chips, and `aria-current` carries the same fact for a screen
         reader — the colour is never the only channel. */
      className={
        active
          ? 'chip bg-brand-600 text-white shadow-clay-brand'
          : 'chip bg-clay-surface text-ink-700 transition hover:bg-clay-100'
      }
    >
      {label}
    </Link>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <nav className="mb-8 text-sm">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          WEEHS
        </Link>
      </nav>
      {children}
    </main>
  )
}

function LoadError({ title, detail }: { readonly title: string; readonly detail: string }) {
  return (
    <div
      role="alert"
      className="card mt-6 border-l-4 p-4"
      style={{ borderLeftColor: 'var(--color-severity-critical)' }}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-ink-900">
        <AlertTriangle
          size={16}
          strokeWidth={2}
          style={{ color: 'var(--color-severity-critical)' }}
        />
        {title}
      </p>
      <p className="mt-1 text-sm text-ink-600">{detail}</p>
    </div>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="clay-inset p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-clay-100 text-ink-500">
        <Inbox size={20} strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-semibold text-ink-900">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-600">{body}</p>
    </div>
  )
}

function Tile({
  label,
  value,
  tone,
  index,
}: {
  readonly label: string
  readonly value: number
  readonly tone?: string | undefined
  readonly index: number
}) {
  return (
    <div
      className="clay-inset p-4"
      style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p>
      <p
        className="mt-1 font-mono text-lg tabular-nums text-ink-900"
        style={tone ? { color: tone } : undefined}
      >
        {value}
      </p>
    </div>
  )
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-3 py-2.5 font-semibold uppercase tracking-wide">{children}</th>
  )
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 align-top ${className ?? ''}`}>{children}</td>
}
