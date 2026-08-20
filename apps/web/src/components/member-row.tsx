'use client'

import { useActionState, useState } from 'react'
import type { Role } from '@weehs/domain'
import { setAssignmentsAction, setStatusAction } from '@/app/users/actions'
import { EMPTY_USER_FORM_STATE } from '@/app/users/form-state'
import { RoleScopePicker, type ScopeChoices } from './role-scope-picker'
import {
  AlertTriangle,
  Ban,
  BadgeCheck,
  CircleCheckBig,
  Mail,
  Pencil,
  Plus,
  Save,
  UserRound,
  X,
} from 'lucide-react'

export interface MemberRowProps extends ScopeChoices {
  readonly member: {
    readonly uid: string
    readonly email: string
    readonly displayName: string
    readonly status: 'invited' | 'active' | 'suspended'
    readonly assignments: ReadonlyArray<{
      readonly role: Role
      readonly roleLabel: string
      readonly scopeId: string | null
      readonly dimension: string
    }>
  }
  readonly isSelf: boolean
  readonly editable: boolean
  readonly assignableRoles: readonly Role[]
}

export function MemberRow({
  member,
  isSelf,
  editable,
  assignableRoles,
  sites,
  regions,
  entities,
}: MemberRowProps) {
  const [editing, setEditing] = useState(false)

  const [rolesState, rolesAction, rolesPending] = useActionState(
    setAssignmentsAction.bind(null, member.uid),
    EMPTY_USER_FORM_STATE,
  )
  const nextStatus = member.status === 'suspended' ? 'active' : 'suspended'
  const [statusState, statusAction, statusPending] = useActionState(
    setStatusAction.bind(null, member.uid, nextStatus),
    EMPTY_USER_FORM_STATE,
  )

  const [rows, setRows] = useState(() =>
    member.assignments.map((a, i) => ({ key: i, role: a.role, scopeId: a.scopeId })),
  )
  const [nextKey, setNextKey] = useState(member.assignments.length)

  const banner = rolesState.message ?? statusState.message
  const bannerOk = rolesState.message ? rolesState.ok : statusState.ok

  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 gap-3">
          <span
            className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-600"
            aria-hidden
          >
            <UserRound size={19} strokeWidth={1.75} />
          </span>

          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink-900">
              {member.displayName || member.email}
              {isSelf && <span className="ml-2 text-xs font-normal text-ink-500">(you)</span>}
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-600">
              <Mail size={12} strokeWidth={2} className="shrink-0 text-ink-400" />
              {member.email}
            </p>

            <ul className="mt-2 flex flex-wrap gap-1.5">
              {member.assignments.map((a) => (
                <li key={`${a.role}:${a.scopeId ?? '*'}`} className="chip bg-clay-100 text-ink-700">
                  {a.roleLabel}
                  <span className="font-normal text-ink-500">
                    {' · '}
                    {a.scopeId ?? 'organization'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <StatusPill status={member.status} />

          {editable && (
            <>
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className="btn-ghost px-3 py-2 text-sm"
              >
                {editing ? <X size={14} strokeWidth={2} /> : <Pencil size={14} strokeWidth={2} />}
                {editing ? 'Cancel' : 'Edit roles'}
              </button>

              <form action={statusAction}>
                <button
                  type="submit"
                  disabled={statusPending}
                  /* Suspending removes someone's access; reinstating restores it. The
                     destructive direction gets the danger button and the restorative
                     one does not, so the two cannot be confused at a glance. */
                  className={`${
                    member.status === 'suspended' ? 'btn-ghost' : 'btn-danger'
                  } px-3 py-2 text-sm`}
                >
                  {member.status === 'suspended' ? (
                    <BadgeCheck size={14} strokeWidth={2} />
                  ) : (
                    <Ban size={14} strokeWidth={2} />
                  )}
                  {statusPending
                    ? 'Working…'
                    : member.status === 'suspended'
                      ? 'Reinstate'
                      : 'Suspend'}
                </button>
              </form>
            </>
          )}

          {isSelf && (
            // Stated rather than silently omitted: a missing Edit button on your own
            // row looks like a bug until you know it is deliberate.
            <span className="text-xs text-ink-500">You cannot change your own roles</span>
          )}
        </div>
      </div>

      {banner && (
        <div
          role={bannerOk ? 'status' : 'alert'}
          className={`clay-inset mt-3 flex items-start gap-2.5 p-4 text-sm ${
            bannerOk ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-800'
          }`}
        >
          {bannerOk ? (
            <CircleCheckBig size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          )}
          <span>{banner}</span>
        </div>
      )}

      {editing && editable && (
        <form action={rolesAction} className="clay-inset mt-4 space-y-2 p-4">
          {rows.map((row) => (
            <RoleScopePicker
              key={row.key}
              assignableRoles={assignableRoles}
              sites={sites}
              regions={regions}
              entities={entities}
              initialRole={row.role}
              initialScopeId={row.scopeId}
              onRemove={
                rows.length > 1
                  ? () => setRows((r) => r.filter((x) => x.key !== row.key))
                  : undefined
              }
            />
          ))}

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                // Narrowed rather than cast. `assignableRoles[0]` is `Role | undefined`
                // under noUncheckedIndexedAccess, and the cast said "trust me" on the
                // strength of an invariant held somewhere else — the button only renders
                // when the caller may grant something. That invariant is true today and
                // is not enforced here, so if it ever moved this would have pushed
                // `{ role: undefined }` into a form that assigns authority.
                const first = assignableRoles[0]
                if (!first) return
                setRows((r) => [...r, { key: nextKey, role: first, scopeId: null }])
                setNextKey((n) => n + 1)
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 transition-colors hover:text-brand-800"
            >
              <Plus size={13} strokeWidth={2.25} />
              Add role
            </button>
            <button
              type="submit"
              disabled={rolesPending}
              className="btn-primary ml-auto px-3 py-2 text-sm"
            >
              <Save size={14} strokeWidth={2} />
              {rolesPending ? 'Saving…' : 'Save roles'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

/* Tone follows what the state means for access, not a rotation through the palette:
   active is granted, invited is pending, suspended is withdrawn. */
const STATUS_TONE: Record<'invited' | 'active' | 'suspended', string> = {
  active: 'bg-emerald-50 text-emerald-700',
  invited: 'bg-amber-50 text-amber-700',
  suspended: 'bg-red-50 text-red-700',
}

function StatusPill({ status }: { status: 'invited' | 'active' | 'suspended' }) {
  return (
    <span className={`chip ${STATUS_TONE[status]}`}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {/* The word carries the meaning; the dot is decorative, so state is never
          conveyed by colour alone. */}
      {status === 'invited' ? 'Invited' : status === 'active' ? 'Active' : 'Suspended'}
    </span>
  )
}
