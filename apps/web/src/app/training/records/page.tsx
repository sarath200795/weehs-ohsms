import Link from 'next/link'
import { AlertTriangle, ArrowLeft, BadgeCheck, KeyRound } from 'lucide-react'
import { TrainingRecordPanel } from '@/components/training-record-panel'
import { getPrincipal } from '@/server/session'
import { recordContext, trainingSites, type RecordContext } from '@/server/training'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Certifications · WEEHS' }

// ─────────────────────────────────────────────────────────────────────────────
// The certification register — the only page in the module that names anybody.
//
// ── Why this page is thin and the panel is thick ─────────────────────────────
//
// Everything below the header runs in the browser, because the browser is the only
// place a key exists: the server sends ciphertext for `employeeName` and `notes` and
// the panel opens them. The compliance half of the module is the opposite way round
// and lives on /training, computed server-side from the plaintext fields.
//
// ── There is no session-scoped roll here any more ────────────────────────────
//
// The previous version accepted `?sessionId=` and showed one sitting's attendance,
// pre-filling the course and the site from the session. A reference certification
// record carries no session reference at all — attendance is not modelled — so the
// filter had nothing to filter on and the pre-fill would have submitted a field the
// schema no longer defines. Removed rather than left to fail validation. What was
// genuinely lost with it is the ability to work down a sitting's roll in one screen;
// that is worth rebuilding on top of a real attendance link, not on top of this.
// ─────────────────────────────────────────────────────────────────────────────

export default async function RecordsPage() {
  const principal = await getPrincipal()

  if (!principal) {
    return (
      <Shell>
        <p className="clay-inset p-6 text-center text-sm text-ink-700">
          Sign in to see the certification register.
        </p>
      </Shell>
    )
  }

  let context: RecordContext | null = null
  let siteCount = 0
  let loadError: string | null = null

  try {
    const [ctx, sites] = await Promise.all([recordContext(principal), trainingSites(principal)])
    context = ctx
    siteCount = sites.length
  } catch (error) {
    // Reported rather than thrown into a blank error page: "no records" and "the
    // register is unreachable" call for entirely different actions — and neither of
    // them is "your keys are locked", which the panel reports separately.
    loadError =
      error instanceof Error ? error.message : 'Could not load the certification register'
  }

  return (
    <Shell>
      <header>
        <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight text-ink-900">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
            <BadgeCheck size={20} strokeWidth={1.75} aria-hidden />
          </span>
          Certifications
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-600">
          One record per person per course, soonest to expire first. Logging a training picks several
          employees at once and writes one certification each, so every person keeps their own
          expiry date. This is the only page that names anybody: the employee&rsquo;s name and the
          note are encrypted in the browser before they are sent, so reading them needs your keys
          unlocked.
        </p>
      </header>

      {loadError !== null && (
        <div
          role="alert"
          className="clay-inset mt-6 flex gap-2.5 border-l-4 p-3 text-sm text-ink-700"
          style={{ borderLeftColor: 'var(--color-severity-critical)' }}
        >
          <AlertTriangle
            size={16}
            strokeWidth={2}
            aria-hidden
            className="mt-px shrink-0"
            style={{ color: 'var(--color-severity-critical)' }}
          />
          <div>{loadError}</div>
        </div>
      )}

      {context !== null && (
        <>
          <div className="mt-8">
            <TrainingRecordPanel
              schema={context.schema}
              siteOptions={context.siteOptions}
              roster={context.roster}
              canCreate={context.siteOptions.length > 0 || siteCount === 0}
              today={context.today}
              heading="Certifications"
              blurb={
                context.siteOptions.length > 0 || siteCount === 0
                  ? 'The employee’s name and the note are sealed in this browser before they are sent. The course, the completion date and the expiry are not, which is what lets the compliance counts be computed without a key.'
                  : 'You can read these records but not add to them. Logging a training needs create:training at the site the person works at.'
              }
            />
          </div>

          <section className="clay-inset mt-10 p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <KeyRound size={16} strokeWidth={1.75} className="text-ink-500" aria-hidden />
              What is encrypted, and what is not
            </h2>
            <p className="mt-2 max-w-2xl text-xs text-ink-600">
              Sealed before leaving this browser:{' '}
              <span className="font-mono">{context.mustSeal.join(', ') || 'nothing'}</span>.
              Everything compliance is computed from — the course, the completion date and the
              expiry date — is stored in the clear on purpose. Had the expiry date been sealed too,
              the{' '}
              <Link
                href="/training"
                className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2"
              >
                expiry position
              </Link>{' '}
              could only have been produced by shipping every record to a browser and decrypting
              it, which is impossible for a locked session and unavailable to a scheduled report.
            </p>
            <p className="mt-2 max-w-2xl text-xs text-ink-600">
              One thing worth knowing about the seal: a record is bound to a member by
              <span className="font-mono"> employeeUid</span>, and the member directory holds that
              person&rsquo;s display name in the clear. So sealing the name here keeps it out of
              every query, index and export this register produces — it does not hide who a record
              is about from somebody who can read both collections.
            </p>
          </section>
        </>
      )}
    </Shell>
  )
}

function Shell({ children }: { readonly children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8">
      <Link
        href="/training"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900"
      >
        <ArrowLeft size={15} strokeWidth={2} aria-hidden />
        Training
      </Link>
      <div className="mt-3">{children}</div>
    </main>
  )
}
