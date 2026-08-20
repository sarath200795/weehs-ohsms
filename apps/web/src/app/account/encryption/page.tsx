import { redirect } from 'next/navigation'
import { ShieldCheck } from 'lucide-react'
import { getPrincipal } from '@/server/session'

export const metadata = { title: 'Encryption · WEEHS' }

/**
 * What encryption does in this organization.
 *
 * ── Why there is nothing to do on this page ──────────────────────────────────
 *
 * It used to be where a member set an encryption passphrase, and where they came to
 * reset a forgotten one. Both are gone: the server now holds the org's key material and
 * issues it on sign-in, so there is no second password and no enrolment step.
 *
 * The page is kept because the question it answers is still worth answering. Somebody
 * entering an injury report should be able to find out what happens to it, and "there
 * is nothing for you to configure" is a better answer than a 404 — which reads as a
 * feature that broke rather than one that was deliberately removed.
 */
export default async function EncryptionPage() {
  const principal = await getPrincipal()
  if (!principal) redirect('/sign-in')

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="text-xl font-semibold tracking-tight">Encryption</h1>
      <p className="mt-1 text-sm text-ink-600">
        What happens to injury records and incident narratives.
      </p>

      <div className="card mt-6 p-6">
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <ShieldCheck size={22} strokeWidth={1.75} />
        </span>

        <h2 className="mt-4 text-base font-semibold">Nothing to set up</h2>
        <p className="mt-2 text-sm text-ink-600">
          Sensitive fields — incident narratives, probable cause, and the clinical detail on an
          injury record — are encrypted before they are stored. Your keys are issued automatically
          when you sign in, so there is no second password to remember.
        </p>

        <h3 className="mt-6 text-sm font-semibold">What this protects against</h3>
        <p className="mt-1 text-sm text-ink-600">
          {/* Stated precisely rather than reassuringly. A page that implies more than the
              design delivers is worse than one that says nothing, because somebody will
              rely on it. */}
          A copy of the database that ends up somewhere it should not — an exported backup, a
          misconfigured storage bucket, or a security rule that turns out to be too broad. In each
          of those the sensitive fields are unreadable ciphertext.
        </p>

        <h3 className="mt-4 text-sm font-semibold">What it does not</h3>
        <p className="mt-1 text-sm text-ink-600">
          It does not hide anything from whoever operates this system, because the server holds the
          keys in order to issue them to you. If that matters for your organization, it is a
          decision to revisit rather than a setting to change.
        </p>

        <h3 className="mt-6 text-sm font-semibold">Clinical detail is still separate</h3>
        <p className="mt-1 text-sm text-ink-600">
          Injury records use a second key that only Admins, Region Admins and Entity Admins
          receive. A Site Admin can file an injury report and cannot read its clinical fields back
          — that boundary is unchanged.
        </p>
      </div>
    </main>
  )
}
