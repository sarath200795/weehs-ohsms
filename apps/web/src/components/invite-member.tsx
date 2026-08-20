'use client'

import { useActionState, useState } from 'react'
import type { Role } from '@weehs/domain'
import { inviteMemberAction } from '@/app/users/actions'
import { EMPTY_USER_FORM_STATE } from '@/app/users/form-state'
import { RoleScopePicker, type ScopeChoices } from './role-scope-picker'
import { AlertTriangle, CircleCheckBig, Plus, Send, ShieldCheck } from 'lucide-react'

export interface InviteMemberProps extends ScopeChoices {
  readonly assignableRoles: readonly Role[]
}

export function InviteMember({ assignableRoles, sites, regions, entities }: InviteMemberProps) {
  const [state, formAction, pending] = useActionState(inviteMemberAction, EMPTY_USER_FORM_STATE)
  // Row keys, not indices — removing the middle row must not renumber the others
  // and silently move their state, the same reason CAPA rows carry stable ids.
  const [rows, setRows] = useState<number[]>([0])
  const [nextKey, setNextKey] = useState(1)

  return (
    <form action={formAction} className="card mt-3 space-y-5 p-5">
      {state.message && (
        <div
          role={state.ok ? 'status' : 'alert'}
          className={`clay-inset flex items-start gap-2.5 p-4 text-sm ${
            state.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-800'
          }`}
        >
          {state.ok ? (
            <CircleCheckBig size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          )}
          <span>{state.message}</span>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="email" className="label">
            Email
          </label>
          <input id="email" name="email" type="email" required className="input" />
        </div>
        <div>
          <label htmlFor="displayName" className="label">
            Name
          </label>
          <input id="displayName" name="displayName" className="input" />
        </div>
      </div>

      <div>
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
          <ShieldCheck size={15} strokeWidth={2} className="text-ink-500" />
          Roles
        </p>
        <p className="mt-1 text-xs text-ink-600">
          A member can hold several — a region grant and an entity grant together reach the union
          of both.
        </p>
        <div className="mt-2 space-y-2">
          {rows.map((key) => (
            <RoleScopePicker
              key={key}
              assignableRoles={assignableRoles}
              sites={sites}
              regions={regions}
              entities={entities}
              onRemove={rows.length > 1 ? () => setRows((r) => r.filter((k) => k !== key)) : undefined}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            setRows((r) => [...r, nextKey])
            setNextKey((n) => n + 1)
          }}
          className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 transition-colors hover:text-brand-800"
        >
          <Plus size={13} strokeWidth={2.25} />
          Add another role
        </button>
      </div>

      <button type="submit" disabled={pending} className="btn-primary">
        <Send size={15} strokeWidth={2} />
        {pending ? 'Inviting…' : 'Send invitation'}
      </button>
    </form>
  )
}
