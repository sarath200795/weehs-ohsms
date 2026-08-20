import { redirect } from 'next/navigation'
import { SignInForm } from '@/components/sign-in-form'
import { getPrincipal } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function SignInPage() {
  // Already signed in — send them on rather than showing a form that would just
  // replace a working session with an identical one.
  if (await getPrincipal()) redirect('/')

  return (
    /* The aurora ground, from the reference: warm kraft and coral glows drifting
       over deep umber. It is the one place in the product with continuous motion,
       and it is deliberately the page where nobody is trying to read a table — the
       global prefers-reduced-motion rule stops it for anyone who needs it stopped. */
    <main className="aurora flex min-h-screen flex-col items-center justify-center px-6 py-10">
      <div className="glass w-full max-w-sm rounded-3xl p-8 shadow-glow">
        <h1 className="text-xl font-semibold tracking-tight text-white">WEEHS</h1>
        <p className="mt-1 text-sm text-white/70">
          Occupational Health &amp; Safety Management System
        </p>

        <SignInForm />

        <p className="mt-6 text-xs text-white/60">
          Accounts are created by an administrator. If you do not have one, ask whoever manages
          safety at your site to invite you.
        </p>
      </div>
    </main>
  )
}
