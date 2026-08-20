import Link from 'next/link'
import { ORG_WIDE, can } from '@weehs/domain'
import { KeyCeremony } from '@/components/key-ceremony'
import { getPrincipal } from '@/server/session'
import { getOrgPublicKeys } from '@/server/keys'
import { ArrowLeft, KeyRound, ShieldCheck } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function EncryptionSetupPage() {
  const principal = await getPrincipal()
  if (!principal)
    return (
      <Shell>
        <p className="text-sm text-ink-900">Not signed in.</p>
      </Shell>
    )

  if (!can(principal, 'edit:org_settings', ORG_WIDE)) {
    return (
      <Shell>
        <p className="text-sm text-ink-800">
          Setting up encryption is limited to Admins. It decides who can ever read the
          organization&rsquo;s clinical records, including in years to come.
        </p>
      </Shell>
    )
  }

  const existing = await getOrgPublicKeys(principal)

  return (
    <Shell>
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <KeyRound size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Encryption</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-600">
            Sensitive fields are sealed in the browser before they are sent, under keys this
            server never holds. That is what makes clinical detail unreadable to us as well as to
            an attacker who reaches the database.
          </p>
        </div>
      </header>

      {existing ? (
        <section className="card mt-6 p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
            <ShieldCheck size={15} strokeWidth={2} className="text-emerald-600" />
            Already set up
          </h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex gap-2">
              <dt className="w-36 shrink-0 text-ink-600">Key generation</dt>
              <dd className="font-mono text-xs text-ink-900">{existing.keyId}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-36 shrink-0 text-ink-600">Created</dt>
              <dd className="text-ink-900">{existing.createdAt.slice(0, 10)}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-36 shrink-0 text-ink-600">Recovery bundle</dt>
              {/* A missing bundle is not a warning, it is the state in which every
                  clinical record ever written is one lost browser from being gone.
                  It gets the loudest tone on the page. */}
              <dd>
                <span
                  className={`chip ${
                    existing.hasRecovery
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-red-50 text-red-700'
                  }`}
                >
                  {existing.hasRecovery ? 'Present' : 'MISSING — records are unrecoverable'}
                </span>
              </dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-ink-600">
            A second set of keys is refused: every record written under the first would become
            unreadable. Changing keys is a rotation, which re-wraps to existing members.
          </p>
        </section>
      ) : (
        <div className="mt-8">
          <KeyCeremony uid={principal.uid} orgId={principal.orgId} />
        </div>
      )}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <nav className="mb-6">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 text-sm text-ink-600 transition-colors hover:text-ink-900"
        >
          <ArrowLeft size={15} strokeWidth={2} />
          Organization Settings
        </Link>
      </nav>
      {children}
    </main>
  )
}
