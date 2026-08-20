'use server'

import { revalidatePath } from 'next/cache'
import type { Role, RoleAssignment } from '@weehs/domain'
import { ROLE_SCOPE, ROLES } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { inviteMember, setAssignments, setMemberStatus } from '@/server/members'
import type { UserFormState } from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// Server actions for user management.
//
// All three call into server/members.ts, which is the only place a role
// assignment can change (there is no client write path to /members at all). These
// actions do nothing but translate a form into a call and an error into a message.
// ─────────────────────────────────────────────────────────────────────────────

const str = (form: FormData, key: string): string => {
  const raw = form.get(key)
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * Read role assignments from the form.
 *
 * Encoded as repeated `assignment` values of `role:scopeId`, matching the claim
 * format so there is one encoding in the system rather than two.
 */
function readAssignments(form: FormData): RoleAssignment[] {
  const out: RoleAssignment[] = []
  const known = new Set<string>(ROLES)

  for (const raw of form.getAll('assignment')) {
    if (typeof raw !== 'string' || raw === '') continue
    const sep = raw.indexOf(':')
    if (sep <= 0) continue

    const role = raw.slice(0, sep)
    const scope = raw.slice(sep + 1)
    // Unknown roles are dropped rather than defaulted — the same rule as
    // parseGrants. A value nobody validated must not become an authority level.
    if (!known.has(role)) continue

    const typed = role as Role
    if (ROLE_SCOPE[typed] === 'org') {
      out.push({ role: typed, scopeId: null })
    } else if (scope !== '' && scope !== '*') {
      out.push({ role: typed, scopeId: scope })
    }
  }

  // Deduplicate: submitting the same grant twice should not produce two rows.
  const seen = new Set<string>()
  return out.filter((a) => {
    const key = `${a.role}:${a.scopeId ?? '*'}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function failure(error: unknown): UserFormState {
  const message =
    error instanceof Error ? error.message : 'Something went wrong. Please try again.'
  return { ok: false, message }
}

export async function inviteMemberAction(
  _prev: UserFormState,
  form: FormData,
): Promise<UserFormState> {
  try {
    const principal = await requirePrincipal()
    const email = str(form, 'email')
    if (email === '') return { ok: false, message: 'An email address is required.' }

    const assignments = readAssignments(form)
    if (assignments.length === 0) {
      return { ok: false, message: 'Choose at least one role and scope for this person.' }
    }

    await inviteMember(principal, {
      email,
      displayName: str(form, 'displayName') || email,
      assignments,
    })

    revalidatePath('/users')
    return { ok: true, message: `${email} invited.` }
  } catch (error) {
    return failure(error)
  }
}

export async function setAssignmentsAction(
  uid: string,
  _prev: UserFormState,
  form: FormData,
): Promise<UserFormState> {
  try {
    const principal = await requirePrincipal()
    const assignments = readAssignments(form)
    if (assignments.length === 0) {
      // Removing every role would leave a member who can sign in and do nothing,
      // which looks like a broken account rather than a withdrawn one. Suspending
      // is the operation they want.
      return {
        ok: false,
        message: 'A member needs at least one role. To withdraw access, suspend them instead.',
      }
    }

    await setAssignments(principal, uid, assignments)
    revalidatePath('/users')
    return { ok: true, message: 'Roles updated. The member’s next request uses the new roles.' }
  } catch (error) {
    return failure(error)
  }
}

export async function setStatusAction(
  uid: string,
  status: 'active' | 'suspended',
  _prev: UserFormState,
  _form: FormData,
): Promise<UserFormState> {
  try {
    const principal = await requirePrincipal()
    await setMemberStatus(principal, uid, status)
    revalidatePath('/users')
    return {
      ok: true,
      message:
        status === 'suspended'
          ? 'Member suspended. Their existing sessions were revoked immediately.'
          : 'Member reinstated.',
    }
  } catch (error) {
    return failure(error)
  }
}
