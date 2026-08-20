'use client'

import { useState } from 'react'
import { ROLE_LABELS, ROLE_SCOPE, type Role } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Pick a role and the scope it applies to.
//
// The scope selector changes with the role, because a role's scope DIMENSION is
// fixed by the role itself (see ROLE_SCOPE): an Admin has no scope, a Region Admin
// takes a region, a Site Admin takes a site. Offering a free choice of dimension
// would let someone build an assignment that is not representable — "employee at
// region North" — which the server would then have to reject for a reason the form
// could have prevented.
//
// Submits as a single `assignment` field of `role:scopeId`, the same encoding the
// custom claims use, so there is one format in the system rather than two.
// ─────────────────────────────────────────────────────────────────────────────

export interface ScopeChoices {
  readonly sites: ReadonlyArray<{ readonly siteId: string; readonly label: string }>
  readonly regions: readonly string[]
  readonly entities: readonly string[]
}

export interface RoleScopePickerProps extends ScopeChoices {
  readonly assignableRoles: readonly Role[]
  // `| undefined` spelled out because the project runs with
  // exactOptionalPropertyTypes: passing an explicitly-undefined prop is otherwise
  // a type error, and it is exactly what a conditional `onRemove` produces.
  readonly initialRole?: Role | undefined
  readonly initialScopeId?: string | null | undefined
  readonly onRemove?: (() => void) | undefined
}

export function RoleScopePicker({
  assignableRoles,
  sites,
  regions,
  entities,
  initialRole,
  initialScopeId,
  onRemove,
}: RoleScopePickerProps) {
  const [role, setRole] = useState<Role>(initialRole ?? (assignableRoles[0] as Role))
  const [scopeId, setScopeId] = useState<string>(initialScopeId ?? '')

  const dimension = ROLE_SCOPE[role]
  const options =
    dimension === 'region'
      ? regions.map((r) => ({ value: r, label: r }))
      : dimension === 'entity'
        ? entities.map((e) => ({ value: e, label: e }))
        : dimension === 'site'
          ? sites.map((s) => ({ value: s.siteId, label: s.label }))
          : []

  // An org-level role carries no scope; the claim format writes `*` for it.
  const encoded = dimension === 'org' ? `${role}:*` : `${role}:${scopeId}`

  return (
    <div className="clay-inset flex flex-wrap items-end gap-3 p-3">
      <input type="hidden" name="assignment" value={encoded} />

      <div className="min-w-40 flex-1">
        <label className="label mb-1">Role</label>
        <select
          value={role}
          onChange={(e) => {
            const next = e.target.value as Role
            setRole(next)
            // Clear the scope when the dimension changes — carrying a region name
            // over into a site selector would submit a scope that does not exist.
            if (ROLE_SCOPE[next] !== ROLE_SCOPE[role]) setScopeId('')
          }}
          className="input py-2 text-sm"
        >
          {assignableRoles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </div>

      <div className="min-w-48 flex-1">
        <label className="label mb-1">
          {dimension === 'org'
            ? 'Scope'
            : dimension === 'region'
              ? 'Region'
              : dimension === 'entity'
                ? 'Entity'
                : 'Site'}
        </label>

        {dimension === 'org' ? (
          <p className="py-2 text-sm text-ink-600">
            Whole organization
          </p>
        ) : options.length === 0 ? (
          <p className="py-2 text-xs text-[var(--color-severity-high)]">
            None available to you
          </p>
        ) : (
          <select
            value={scopeId}
            onChange={(e) => setScopeId(e.target.value)}
            required
            className="input py-2 text-sm"
          >
            <option value="">Choose…</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>

      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="btn-ghost px-3 py-2 text-xs"
        >
          Remove
        </button>
      )}
    </div>
  )
}
