'use client'

import { useActionState } from 'react'
import Link from 'next/link'
import type { ScopeVocabulary, Site } from '@weehs/domain'
import { EMPTY_FORM_STATE, type FormState } from '@/app/sites/form-state'
import { AlertTriangle, CircleCheckBig, MapPin, Save } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// Create / edit a site.
//
// One component for both, because the fields and the validation are identical and
// two copies would drift — the reference's per-module forms are the cautionary
// case. `existing` decides the mode.
//
// Field errors come back from validateSite on the server, keyed by field, so the
// message next to an input is the same one the API would return. No client-side
// re-implementation of the rules: a second copy of validation is a second thing
// that can disagree with the database.
// ─────────────────────────────────────────────────────────────────────────────

export interface SiteFormProps {
  readonly action: (prev: FormState, form: FormData) => Promise<FormState>
  readonly vocabulary: ScopeVocabulary
  readonly existing?: Site
  /** Regions/entities this caller may actually place a site in. */
  readonly allowedRegions: readonly string[]
  readonly allowedEntities: readonly string[]
  readonly canRelocate: boolean
}

export function SiteForm({
  action,
  vocabulary,
  existing,
  allowedRegions,
  allowedEntities,
  canRelocate,
}: SiteFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE)

  const errorFor = (field: string) => state.fieldErrors.find((e) => e.field === field)?.message
  // A location error is reported against `location`, but the inputs are lat/lng —
  // so it has to be shown against both or it appears nowhere.
  const locationError = errorFor('location')

  const initial = (field: keyof Site | 'lat' | 'lng', fallback = '') => {
    if (state.values[field] !== undefined && state.values[field] !== '') return state.values[field]
    if (!existing) return fallback
    if (field === 'lat') return existing.location ? String(existing.location.lat) : ''
    if (field === 'lng') return existing.location ? String(existing.location.lng) : ''
    const value = existing[field as keyof Site]
    return typeof value === 'string' ? value : fallback
  }

  return (
    <form action={formAction} className="mt-6 space-y-5" noValidate>
      {state.ok && state.message && (
        <Banner tone="ok">
          {state.message}{' '}
          <Link href="/sites" className="underline">
            Back to the register
          </Link>
        </Banner>
      )}

      {!state.ok && state.message && <Banner tone="error">{state.message}</Banner>}

      <Field
        label="Site code"
        name="code"
        required
        hint={
          existing
            ? 'The code identifies the site and cannot be changed after creation.'
            : 'Used as the site’s permanent identifier. Must be unique.'
        }
        error={errorFor('code')}
        defaultValue={initial('code')}
        readOnly={Boolean(existing)}
      />

      <Field
        label="Site name"
        name="name"
        required
        error={errorFor('name')}
        defaultValue={initial('name')}
      />

      <div className="grid gap-5 sm:grid-cols-2">
        <Select
          label="Region"
          name="region"
          required
          error={errorFor('region')}
          defaultValue={initial('region', allowedRegions[0] ?? '')}
          options={allowedRegions}
          /* An admin sees every region; a scoped admin sees only their own, because
             offering a choice that will be refused on submit is a worse experience
             than not offering it. */
          hint={
            canRelocate
              ? undefined
              : 'You can only place sites in the regions you administer.'
          }
          disabled={Boolean(existing) && !canRelocate}
        />

        <Select
          label="Entity"
          name="entity"
          required
          error={errorFor('entity')}
          defaultValue={initial('entity', allowedEntities[0] ?? '')}
          options={allowedEntities}
          disabled={Boolean(existing) && !canRelocate}
        />
      </div>

      {existing && !canRelocate && (
        <p className="-mt-2 text-xs text-ink-600">
          Region and entity are fixed here. Moving a site between them changes which records
          are in scope for whom, so it requires an Admin.
        </p>
      )}

      <Field
        label="Address"
        name="address"
        required
        error={errorFor('address')}
        defaultValue={initial('address')}
      />

      <fieldset>
        <legend className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
          <MapPin size={15} strokeWidth={2} className="text-ink-500" />
          Coordinates
        </legend>
        <p className="mt-1 text-xs text-ink-600">
          Optional. Leave both blank if the site has not been located yet — it will appear in the
          register but not on the map.
        </p>
        <div className="mt-3 grid gap-5 sm:grid-cols-2">
          <Field
            label="Latitude"
            name="lat"
            inputMode="decimal"
            error={locationError}
            defaultValue={initial('lat')}
          />
          <Field
            label="Longitude"
            name="lng"
            inputMode="decimal"
            error={locationError}
            defaultValue={initial('lng')}
          />
        </div>
      </fieldset>

      <div className="grid gap-5 sm:grid-cols-2">
        <Select
          label="Timezone"
          name="timeZone"
          error={errorFor('timeZone')}
          defaultValue={initial('timeZone', 'Asia/Kolkata')}
          options={COMMON_TIME_ZONES}
          hint="Due dates and overdue actions are judged against this site’s local date."
        />
        <Select
          label="Status"
          name="status"
          error={errorFor('status')}
          defaultValue={initial('status', 'active')}
          options={['active', 'inactive']}
          hint={existing ? 'Retiring a site keeps its history intact.' : undefined}
        />
      </div>

      {vocabulary.regions.length === 0 && (
        <Banner tone="error">
          No regions are configured for this organization, so a site cannot be placed.
        </Banner>
      )}

      <div className="flex items-center gap-3 pt-2">
        <button type="submit" disabled={pending} className="btn-primary">
          <Save size={15} strokeWidth={2} />
          {pending ? 'Saving…' : existing ? 'Save changes' : 'Create site'}
        </button>
        <Link href="/sites" className="text-sm text-ink-600 transition-colors hover:text-ink-900">
          Cancel
        </Link>
      </div>
    </form>
  )
}

/** A short list rather than every IANA zone — India first, then the plausible rest. */
const COMMON_TIME_ZONES = [
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
  'UTC',
]

function Field({
  label,
  name,
  error,
  hint,
  required,
  readOnly,
  inputMode,
  defaultValue,
}: {
  label: string
  name: string
  error?: string | undefined
  hint?: string | undefined
  required?: boolean
  readOnly?: boolean
  inputMode?: 'decimal'
  defaultValue?: string
}) {
  const describedBy = [hint ? `${name}-hint` : null, error ? `${name}-error` : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div>
      <label htmlFor={name} className="label mb-0">
        {label}
        {required && (
          <span aria-hidden className="ml-0.5 text-red-600">
            *
          </span>
        )}
        {required && <span className="sr-only"> (required)</span>}
      </label>
      {hint && (
        <p id={`${name}-hint`} className="mt-1 text-xs text-ink-600">
          {hint}
        </p>
      )}
      <input
        id={name}
        name={name}
        defaultValue={defaultValue}
        readOnly={readOnly}
        {...(inputMode ? { inputMode } : {})}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        /* The error border rides on top of `input`'s transparent one rather than
           replacing the class, so a field in error keeps the recessed clay well. */
        className={`input mt-1.5 ${error ? 'border-red-400 ring-2 ring-red-100' : ''} ${
          readOnly ? 'opacity-60' : ''
        }`}
      />
      {error && (
        <p id={`${name}-error`} className="mt-1.5 flex items-center gap-1.5 text-xs text-red-700">
          <AlertTriangle size={12} strokeWidth={2} className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  )
}

function Select({
  label,
  name,
  options,
  error,
  hint,
  required,
  disabled,
  defaultValue,
}: {
  label: string
  name: string
  options: readonly string[]
  error?: string | undefined
  hint?: string | undefined
  required?: boolean
  disabled?: boolean
  defaultValue?: string
}) {
  const describedBy = [hint ? `${name}-hint` : null, error ? `${name}-error` : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div>
      <label htmlFor={name} className="label mb-0">
        {label}
        {required && (
          <span aria-hidden className="ml-0.5 text-red-600">
            *
          </span>
        )}
        {required && <span className="sr-only"> (required)</span>}
      </label>
      {hint && (
        <p id={`${name}-hint`} className="mt-1 text-xs text-ink-600">
          {hint}
        </p>
      )}
      <select
        id={name}
        name={name}
        defaultValue={defaultValue}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={`input mt-1.5 ${error ? 'border-red-400 ring-2 ring-red-100' : ''} ${
          disabled ? 'opacity-60' : ''
        }`}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
      {/* A disabled select submits nothing, so the current value has to ride along
          or an edit would silently blank the field. */}
      {disabled && <input type="hidden" name={name} value={defaultValue ?? ''} />}
      {error && (
        <p id={`${name}-error`} className="mt-1.5 flex items-center gap-1.5 text-xs text-red-700">
          <AlertTriangle size={12} strokeWidth={2} className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  )
}

function Banner({ tone, children }: { tone: 'ok' | 'error'; children: React.ReactNode }) {
  const ok = tone === 'ok'
  const Icon = ok ? CircleCheckBig : AlertTriangle
  return (
    <div
      role={ok ? 'status' : 'alert'}
      className={`clay-inset flex items-start gap-2.5 p-4 text-sm ${
        ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-800'
      }`}
    >
      <Icon size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </div>
  )
}
