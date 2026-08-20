import Link from 'next/link'
import {
  ROLE_LABELS,
  ROLE_SCOPE,
  assignableRoles,
  type Member,
  type Principal,
  type Site,
} from '@weehs/domain'
import { InviteMember } from '@/components/invite-member'
import { MemberRow } from '@/components/member-row'
import { getPrincipal } from '@/server/session'
import { listMembers } from '@/server/members'
import { listAccessibleSites } from '@/server/sites'
import { AlertTriangle, ArrowLeft, UserCog, UserPlus, Users } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function UsersPage() {
  const principal = await getPrincipal()
  if (!principal) return <Denied>Not signed in.</Denied>

  const grantable = assignableRoles(principal)
  const canManage = grantable.length > 0

  let members: readonly Member[] = []
  let sites: Site[] = []
  let loadError: string | null = null
  try {
    ;[members, sites] = await Promise.all([listMembers(principal), listAccessibleSites(principal)])
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Could not load members'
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
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600">
          <UserCog size={22} strokeWidth={1.75} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Users &amp; Roles</h1>
          <p className="mt-1 text-sm text-ink-600">
            {canManage
              ? `You can grant: ${grantable.map((r) => ROLE_LABELS[r]).join(', ')}.`
              : 'You can see your own membership. Granting roles requires Region Admin authority or above.'}
          </p>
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

      {canManage && (
        <section className="mt-8">
          <h2 className="flex items-center gap-2">
            <span
              className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700"
              aria-hidden
            >
              <UserPlus size={15} strokeWidth={2} />
            </span>
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
              Invite someone
            </span>
          </h2>
          <InviteMember
            assignableRoles={grantable}
            sites={sites.map((s) => ({ siteId: s.siteId, label: `${s.code} — ${s.name}` }))}
            regions={[...new Set(sites.map((s) => s.region))].sort()}
            entities={[...new Set(sites.map((s) => s.entity))].sort()}
          />
        </section>
      )}

      <section className="mt-10">
        <h2 className="flex items-center gap-2">
          <span
            className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-violet-50 text-violet-600"
            aria-hidden
          >
            <Users size={15} strokeWidth={2} />
          </span>
          <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
            {members.length} {members.length === 1 ? 'member' : 'members'}
          </span>
        </h2>

        {members.length === 0 && !loadError && (
          <div className="clay-inset mt-3 p-8 text-center">
            <p className="text-sm text-ink-600">No members yet. Invite the first one above.</p>
          </div>
        )}

        <ul className="mt-3 space-y-3">
          {members.map((member, index) => (
            <li
              key={member.uid}
              style={{ animation: `fadeInUp 300ms var(--ease-emil) ${index * 40}ms both` }}
            >
              <MemberRow
                member={{
                  uid: member.uid,
                  email: member.email,
                  displayName: member.displayName,
                  status: member.status,
                  assignments: member.assignments.map((a) => ({
                    role: a.role,
                    roleLabel: ROLE_LABELS[a.role],
                    scopeId: a.scopeId,
                    dimension: ROLE_SCOPE[a.role],
                  })),
                }}
                isSelf={member.uid === principal.uid}
                editable={canManage && isEditableBy(principal, member)}
                assignableRoles={grantable}
                sites={sites.map((s) => ({ siteId: s.siteId, label: `${s.code} — ${s.name}` }))}
                regions={[...new Set(sites.map((s) => s.region))].sort()}
                entities={[...new Set(sites.map((s) => s.entity))].sort()}
              />
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}

/**
 * Can this caller edit this member?
 *
 * Never yourself — changing your own authority requires a second person, and it is
 * how the last Admin locks everyone out. Otherwise: only members whose every
 * current grant the caller could itself have made, since taking a role away is as
 * consequential as giving one.
 */
function isEditableBy(principal: Principal, member: Member): boolean {
  if (member.uid === principal.uid) return false
  const grantable = new Set(assignableRoles(principal))
  return member.assignments.every((a) => grantable.has(a.role))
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
        <Link href="/sign-in" className="btn-primary mt-4 px-4 py-2 text-sm">
          Sign in
        </Link>
      </div>
    </main>
  )
}
