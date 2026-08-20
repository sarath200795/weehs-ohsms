import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { IN_FORCE_STATUS, isUsableSourceUrl } from '@weehs/domain'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileStack,
  FlaskConical,
  Link2Off,
  Text,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react'
import {
  AcknowledgementPill,
  ReviewClock,
  StatusPill,
} from '@/components/document-review-badge'
import { DocumentStageControl } from '@/components/document-stage-control'
import { getPrincipal } from '@/server/session'
import { DocumentNotFound, documentDetail } from '@/server/documents'
import { listMembers } from '@/server/members'
import { EMPTY_DOCUMENT_ACTION_STATE } from '../form-state'
import {
  acknowledgeDocumentAction,
  reviseDocumentAction,
  setDocumentAudienceAction,
  withdrawDocumentAction,
} from '../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Document · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// One document version: whether it is current, who has read it, and what else
// exists in its chain.
//
// ── The order on the page is the order somebody acts in ──────────────────────
//
// The review clock is first, because "is this current" is the question the register
// exists to answer and the reason anybody opens this page. Integrity problems come
// next: a chain with two versions in force means the rest of the page is describing
// one of two contradictory sets of instructions, so it has to be said before
// anything else is believed.
//
// Acknowledgement sits above the version chain because it is about THIS version,
// and the chain is context. Withdrawal is last and behind a disclosure, because it
// is the one control here that takes a document off the register.
//
// ── Why the small controls are inline server actions ─────────────────────────
//
// Acknowledging, revising, setting an audience and withdrawing are wired here as
// inline 'use server' closures over the module's existing actions rather than
// through a client component. The actions are written for `useActionState`, which
// only a client component can call, and this module ships no client component for
// them — DocumentForm covers the schema form and DocumentStageControl the approval
// lifecycle, and inventing three more client components was not this page's job.
//
// The consequence is honest and worth naming: these four controls surrender the
// action's returned MESSAGE. What replaces it is the revalidated page — an
// acknowledgement appears in the list with your name on it, a revision appears in
// the chain as a draft, an audience change appears in the counts. Every one of them
// is also gated on a decision the server already made (`canAcknowledge`,
// `canRevise`, `canSetAudience`, `canWithdraw`), and the refusal reason for the one
// that has a nuanced "no" is rendered in full. So a control that is offered is one
// the server has already agreed to; what is lost is the wording of a failure in a
// race, not the ability to see that nothing happened. A client wrapper reporting
// `DocumentActionState` inline is the follow-up.
// ─────────────────────────────────────────────────────────────────────────────

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params
  const id = decodeURIComponent(rawId)

  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  let detail: Awaited<ReturnType<typeof documentDetail>>
  try {
    // documentDetail answers NotFound rather than Forbidden for a document the
    // caller may not read. Confirming that HSE-POL-004 exists to somebody with no
    // access leaks the shape of another site's document set.
    detail = await documentDetail(principal, id)
  } catch (error) {
    if (error instanceof DocumentNotFound) notFound()
    throw error
  }

  const document = detail.document
  const members = await listMembers(principal).catch(() => [])
  const nameFor = new Map(
    members.map((member) => [member.uid, member.displayName || member.email || member.uid]),
  )
  const who = (uid: string): string => nameFor.get(uid) ?? uid

  // ── The controls, bound to this document ───────────────────────────────────
  //
  // `id` is closed over rather than read from the submitted form, so a crafted POST
  // cannot redirect an acknowledgement or a withdrawal at somebody else's document.

  async function acknowledge(form: FormData): Promise<void> {
    'use server'
    await acknowledgeDocumentAction(id, EMPTY_DOCUMENT_ACTION_STATE, form)
  }

  async function revise(form: FormData): Promise<void> {
    'use server'
    await reviseDocumentAction(id, EMPTY_DOCUMENT_ACTION_STATE, form)
  }

  async function setAudience(form: FormData): Promise<void> {
    'use server'
    await setDocumentAudienceAction(id, EMPTY_DOCUMENT_ACTION_STATE, form)
  }

  async function withdraw(form: FormData): Promise<void> {
    'use server'
    await withdrawDocumentAction(id, EMPTY_DOCUMENT_ACTION_STATE, form)
    // Back to the register rather than re-rendering this page: the record is now
    // soft-deleted, so staying here would answer the caller's own withdrawal with a
    // 404 and read as something having gone wrong.
    redirect('/documents')
  }

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <nav className="mb-6 text-sm">
        <Link
          href="/documents"
          className="inline-flex items-center gap-1.5 text-ink-600 transition-colors hover:text-brand-700"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Documents &amp; SDS
        </Link>
      </nav>

      <header className="card p-6">
        <p className="font-mono text-xs text-ink-500">{document.ref}</p>
        <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink-900">
          {document.title}
        </h1>
        <p className="mt-1 text-sm text-ink-600">
          <span className="font-mono">{document.documentNumber}</span> · {document.documentType} ·
          version <span className="font-mono">{document.versionLabel}</span> (
          {document.versionNo} of the chain) · {document.region} / {document.entity}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <StatusPill status={detail.currentStage} />
          <ReviewClock review={detail.summary.review} />
          <AcknowledgementPill state={detail.acknowledgement} />
        </div>
        <p className="mt-3 text-xs text-ink-500">
          Judged against {detail.today}, the current date in this site&rsquo;s timezone. Owner{' '}
          <span className="font-mono">{who(document.ownerUserId)}</span>.
        </p>
      </header>

      {detail.integrity.length > 0 && (
        <section
          role="alert"
          className="card mt-6 border-l-4 p-4"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <AlertTriangle
              size={16}
              strokeWidth={2}
              style={{ color: 'var(--color-severity-critical)' }}
            />
            This version chain does not add up
          </h2>
          <ul className="mt-2 space-y-1.5 text-sm text-ink-600">
            {detail.integrity.map((problem) => (
              <li key={`${problem.code}:${problem.message}`}>{problem.message}</li>
            ))}
          </ul>
        </section>
      )}

      {document.summary && (
        <section className="mt-6">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-900">
            <Text size={14} strokeWidth={2} className="text-ink-500" />
            Summary
          </h2>
          <p className="mt-1.5 text-sm text-ink-700">{document.summary}</p>
        </section>
      )}

      <section className="mt-6">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-900">
          {isUsableSourceUrl(document.sourceUrl) ? (
            <ExternalLink size={14} strokeWidth={2} className="text-ink-500" />
          ) : (
            <Link2Off size={14} strokeWidth={2} className="text-ink-500" />
          )}
          The controlled copy
        </h2>
        {isUsableSourceUrl(document.sourceUrl) ? (
          <>
            {/* An ordinary external link, and labelled as one. This register stores no
                file bytes and makes no claim about protecting whatever is at the other
                end — see the header of server/documents.ts for why that is a scope
                decision rather than an omission. rel guards against the opened page
                reaching back through window.opener. */}
            <a
              href={document.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1.5 block break-all text-sm text-brand-700 underline decoration-dotted underline-offset-2"
            >
              {document.sourceUrl}
            </a>
            <p className="mt-1 text-xs text-ink-500">
              Opens elsewhere. WEEHS holds the register entry, not the file.
            </p>
          </>
        ) : (
          <p className="mt-1.5 text-sm text-ink-600">
            No link recorded, so the register says this document exists without saying where the
            controlled copy is held.
          </p>
        )}
      </section>

      {document.documentType === 'Safety Data Sheet' && (
        <section className="clay-inset mt-6 p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <FlaskConical size={16} strokeWidth={1.75} className="text-amber-600" />
            Safety data sheet
          </h2>
          <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <Pair label="Product" value={document.sdsProductName} />
            <Pair label="Supplier" value={document.sdsSupplier} />
            <Pair label="CAS number" value={document.sdsCasNumber} mono />
            <Pair label="Signal word" value={document.sdsSignalWord} />
            <Pair label="Supplier revision" value={document.sdsRevisionDate} mono />
            <div className="sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">
                Hazard classification
              </dt>
              <dd className="mt-1">
                {(document.sdsHazardClasses ?? []).length === 0 ? (
                  <span className="text-ink-500">Not classified on file</span>
                ) : (
                  <ul className="flex flex-wrap gap-1.5">
                    {(document.sdsHazardClasses ?? []).map((hazard) => (
                      <li key={hazard} className="chip bg-amber-50 text-amber-700">
                        {hazard}
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          </dl>
        </section>
      )}

      <div className="mt-8">
        <DocumentStageControl
          documentId={id}
          currentStage={detail.currentStage}
          workflow={detail.workflow}
          options={detail.stageOptions}
          sla={detail.sla}
          history={detail.stageHistory}
          canEdit={detail.canEditStage}
          supersedesEarlierVersion={document.supersedesDocumentId !== null}
        />
      </div>

      {detail.approval !== null && (
        <p className="mt-3 text-xs text-ink-500">
          Approved by <span className="font-mono">{who(detail.approval.by)}</span> on{' '}
          {detail.approval.at.slice(0, 10)}.
          {/* Named rather than blocked. Whether one person may write and approve their
              own procedure is a policy question this system does not get to decide for
              an organisation — but an auditor asks, so the record answers. */}
          {detail.selfApproved && (
            <span style={{ color: 'var(--color-severity-medium)' }}>
              {' '}
              The approver is also the owner, so this version was self-approved.
            </span>
          )}
        </p>
      )}

      {/* ── Acknowledgement ──────────────────────────────────────────────────── */}
      <section className="mt-10 border-t border-clay-200 pt-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <UserCheck size={16} strokeWidth={1.75} className="text-ink-500" />
          Who has read this version
        </h2>
        <p className="mt-1 text-sm text-ink-600">
          Bound to version <span className="font-mono">{document.versionLabel}</span>{' '}
          specifically. Nobody carries an acknowledgement across a revision: the point of the
          feature is that a changed procedure has to be read again.
        </p>

        {detail.acknowledgement.stale.length > 0 && (
          <p
            role="alert"
            className="clay-inset mt-3 border-l-4 p-3 text-sm text-ink-700"
            style={{ borderLeftColor: 'var(--color-severity-critical)' }}
          >
            {detail.acknowledgement.stale.length}{' '}
            {detail.acknowledgement.stale.length === 1 ? 'entry' : 'entries'} on this record{' '}
            {detail.acknowledgement.stale.length === 1 ? 'is' : 'are'} stamped with a different
            version number, which means acknowledgements were copied across a revision. They count
            for nothing here and are shown rather than filtered away, because the copying itself is
            the problem.
          </p>
        )}

        {!detail.acknowledgement.hasAudience ? (
          <p className="mt-3 text-sm text-ink-600">
            Nobody has been asked to read this version. It reports as having no audience rather than
            as fully acknowledged — a completion figure drawn from an empty set is a compliance
            claim about nothing.
          </p>
        ) : (
          /* Two states, two icons: a tick for read and a hollow ring for
             outstanding, so the list survives being printed without colour. */
          <ul className="clay-inset mt-3 space-y-1.5 p-4 text-sm">
            {detail.acknowledgement.acknowledged.map((uid) => (
              <li
                key={uid}
                className="flex items-center gap-2"
                style={{ color: 'var(--color-severity-low)' }}
              >
                <CheckCircle2 size={14} strokeWidth={2} aria-hidden className="shrink-0" />
                Read · <span className="font-mono text-xs">{who(uid)}</span>
              </li>
            ))}
            {detail.acknowledgement.outstanding.map((uid) => (
              <li
                key={uid}
                className="flex items-center gap-2"
                style={{ color: 'var(--color-severity-medium)' }}
              >
                <span
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 rounded-full border-2 border-current"
                />
                Outstanding · <span className="font-mono text-xs">{who(uid)}</span>
              </li>
            ))}
          </ul>
        )}

        {detail.acknowledgement.volunteered.length > 0 && (
          <p className="mt-3 text-xs text-ink-500">
            Also read by{' '}
            {detail.acknowledgement.volunteered.map((uid) => who(uid)).join(', ')} — not on the
            required list. Kept and reported rather than discarded: reading a procedure nobody
            assigned you is a good thing.
          </p>
        )}

        {detail.canAcknowledge ? (
          <form action={acknowledge} className="mt-4">
            <button type="submit" className="btn-primary">
              <CheckCircle2 size={16} strokeWidth={2} />I have read this version
            </button>
            <p className="mt-1.5 text-xs text-ink-500">
              Records your own name against version {document.versionLabel}, with today&rsquo;s
              date. It cannot be submitted on anybody else&rsquo;s behalf.
            </p>
          </form>
        ) : (
          detail.acknowledgeRefusal !== null && (
            <p className="mt-4 text-sm text-ink-600">
              {detail.acknowledgeRefusal === 'already_acknowledged'
                ? 'You have already acknowledged this version.'
                : 'This version is not in force, so there is nothing to acknowledge yet.'}
            </p>
          )
        )}
      </section>

      {detail.canSetAudience && (
        <section className="mt-8">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Users size={16} strokeWidth={1.75} className="text-ink-500" />
            Who must read it
          </h3>
          <p className="mt-1 text-sm text-ink-600">
            Replaces the list rather than adding to it, so somebody who has changed role can be
            taken off. Their acknowledgement is not erased — taking somebody off the list does not
            unsay that they read it, so the entry stays and reports as volunteered.
          </p>
          {/* Not a schema field: `requiredAcknowledgerIds` is server-owned and moves
              only through setDocumentAudience, which is what keeps the acknowledgement
              log attributable. So there is no SchemaForm field to render it with. */}
          <form action={setAudience} className="mt-3 space-y-3">
            <label className="block">
              <span className="label">Required readers</span>
              <span className="mb-1.5 block text-xs text-ink-500">
                Hold Ctrl or Cmd to select more than one. Submitting with nothing selected clears
                the audience.
              </span>
              {/* The `?? []` is not defensive noise: a record written before this
                  field existed has none, and spreading undefined throws. The server
                  layer makes the same allowance for the same reason. */}
              <select
                name="userId"
                multiple
                size={Math.min(8, Math.max(3, members.length))}
                defaultValue={[...(document.requiredAcknowledgerIds ?? [])]}
                className="input"
              >
                {members
                  .filter((member) => member.status === 'active')
                  .map((member) => (
                    <option key={member.uid} value={member.uid}>
                      {member.displayName || member.email || member.uid}
                    </option>
                  ))}
              </select>
            </label>
            <button type="submit" className="btn-ghost">
              Set the audience
            </button>
          </form>
        </section>
      )}

      {/* ── The version chain ────────────────────────────────────────────────── */}
      <section className="mt-10 border-t border-clay-200 pt-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <FileStack size={16} strokeWidth={1.75} className="text-ink-500" />
          Versions <span className="font-mono text-xs text-ink-500">({detail.versions.length})</span>
        </h2>
        <p className="mt-1 text-sm text-ink-600">
          Newest first. A revision opens as a draft ALONGSIDE the version in force, and the
          predecessor is retired in the same step that publishes its successor — so the register
          never shows a period with no current copy of a document people are still working to.
        </p>
        <ol className="mt-3 space-y-2">
          {detail.versions.map((version, index) => {
            const here = version.id === document.id
            return (
              <li
                key={version.id}
                /* The version being read is RAISED and the rest sit recessed, so
                   "you are here" is carried by depth as well as by the words. */
                className={here ? 'card p-3 text-sm' : 'clay-inset p-3 text-sm'}
                style={{
                  animation: `fadeInUp 300ms var(--ease-emil) ${Math.min(index, 12) * 40}ms both`,
                }}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span>
                    {here ? (
                      <span className="font-semibold text-ink-900">
                        Version {version.versionLabel}
                        <span className="ml-1.5 text-xs font-normal text-ink-500">
                          (you are here)
                        </span>
                      </span>
                    ) : (
                      <Link
                        href={`/documents/${version.id}`}
                        className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
                      >
                        Version {version.versionLabel}
                      </Link>
                    )}
                    <span className="ml-2 font-mono text-[11px] text-ink-500">{version.ref}</span>
                  </span>
                  <StatusPill status={version.status} />
                </div>
                <p className="mt-1 text-xs text-ink-500">
                  {version.effectiveDate
                    ? `Effective ${version.effectiveDate}`
                    : 'No effective date'}
                  {' · '}
                  {version.reviewDueDate ? `review ${version.reviewDueDate}` : 'no review date'}
                  {version.status === IN_FORCE_STATUS && ' · this is the copy in force'}
                </p>
              </li>
            )
          })}
        </ol>

        {detail.canRevise && (
          <form action={revise} className="mt-4 flex flex-wrap items-end gap-3">
            <label className="min-w-48 flex-1">
              <span className="label mb-0">
                Open a new version, labelled
                <span aria-hidden className="ml-0.5 text-[var(--color-severity-critical)]">
                  *
                </span>
                <span className="sr-only"> (required)</span>
              </span>
              <span className="mb-1.5 mt-0.5 block text-xs normal-case tracking-normal text-ink-500">
                As it will be printed on the document — 3, 2.1, Rev C. Its dates are collected on
                its own edit form, because a revision nobody has read yet would be guessing at
                them.
              </span>
              <input name="versionLabel" required maxLength={40} className="input" />
            </label>
            <button type="submit" className="btn-ghost">
              Open a revision
            </button>
          </form>
        )}
      </section>

      <section className="mt-10 border-t border-clay-200 pt-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <Text size={16} strokeWidth={1.75} className="text-ink-500" />
          The document record
        </h2>
        {detail.canEdit ? (
          <p className="mt-1.5 text-sm text-ink-600">
            <Link
              href={`/documents/${id}/edit`}
              className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
            >
              Edit the fields
            </Link>{' '}
            — a typo in a published procedure can be fixed in place; a substantive change is a
            revision, which preserves what people acknowledged.
          </p>
        ) : (
          <p className="mt-1.5 text-sm text-ink-600">
            You can read this document but not change it.
          </p>
        )}

        {detail.canWithdraw && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium text-ink-700">
              Withdraw from the register
            </summary>
            <p className="mt-2 text-sm text-ink-600">
              Withdrawal is not supersession. Superseding hands the obligation to a successor;
              withdrawing says the obligation has gone away entirely. The record and its
              acknowledgement history are kept — that history is exactly what an auditor asks for
              when they want to know who was working to this and when it stopped applying.
            </p>
            <form action={withdraw} className="mt-3">
              <button type="submit" className="btn-danger">
                <Trash2 size={16} strokeWidth={2} />
                Withdraw {document.documentNumber || document.ref}
              </button>
            </form>
          </details>
        )}
      </section>
    </main>
  )
}

function Pair({
  label,
  value,
  mono = false,
}: {
  readonly label: string
  readonly value: string | null
  readonly mono?: boolean | undefined
}) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</dt>
      <dd className={`mt-0.5 text-ink-800 ${mono ? 'font-mono text-xs' : ''}`}>
        {value === null || value === '' ? (
          <span className="text-ink-500">Not recorded</span>
        ) : (
          value
        )}
      </dd>
    </div>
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
