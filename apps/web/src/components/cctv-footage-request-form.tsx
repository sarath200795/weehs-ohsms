'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarClock, Lock } from 'lucide-react'
import {
  orderedFields,
  validateAgainstSchema,
  type FieldError,
  type ModuleSchema,
} from '@weehs/domain'
import { SchemaForm } from './schema-form'
import { UnlockPrompt } from './unlock-prompt'
import { NotUnlocked, isUnlocked, sealForWrite, subscribeToLock } from '@/lib/key-store'
import { CCTV_FOOTAGE_REQUEST_COLLECTION } from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// Raising a footage request.
//
// ── Why this is a client component and the camera form is not ─────────────────
//
// The footage-request schema marks `justification` and `releaseTo` as
// encrypted:general. A justification names people and states what they are believed
// to have done, written by somebody who does not yet know whether it is true; a
// list of who footage was released to is a disclosure log about named individuals.
//
// A field marked encrypted whose form writes plaintext is the worst possible
// outcome — a declaration of protection that was never applied, with no error
// anywhere to reveal it. So sealing happens where the keys are, which is here, and
// two consequences follow:
//
//   Writing: values are validated IN FULL first, because this is the last point at
//   which a sealed field is still readable. Then they are sealed, then posted as
//   JSON. A server action cannot be used, because its payload is a form the server
//   itself reads.
//
//   Reading back: this form only ever creates. A request is not edited after it is
//   raised — the decision trail is the record — so there is no sealed-value-to-open
//   path here. The queue at /cctv/requests does that.
//
// The camera form next door is a plain server action precisely because every camera
// field is `plain`, and it stays that way so the register remains queryable.
// ─────────────────────────────────────────────────────────────────────────────

export interface FootageRequestFormProps {
  readonly schema: ModuleSchema
  /** The camera this request is about. Fixed by the route, never a form field. */
  readonly cameraName: string
  /** Today at the camera's site — the latest day footage can be asked for. */
  readonly today: string
  /** The camera's retention, stated so the requester can narrow before submitting. */
  readonly retentionDays: number
  readonly earliestAvailable: string | null
}

export function FootageRequestForm({
  schema,
  cameraName,
  today,
  retentionDays,
  earliestAvailable,
}: FootageRequestFormProps) {
  const router = useRouter()

  const [unlocked, setUnlocked] = useState(false)
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setUnlocked(isUnlocked())
    return subscribeToLock(() => setUnlocked(isUnlocked()))
  }, [])

  if (!unlocked) {
    return <UnlockPrompt purpose="raise a footage request" />
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setErrors([])
    setMessage(null)

    try {
      const values = readValues(schema, new FormData(event.currentTarget))

      // Validated here, in full, because this is the last point at which the
      // justification is still readable. The server can only confirm afterwards
      // that it arrived sealed.
      const clientErrors = validateAgainstSchema(schema, values)
      if (clientErrors.length > 0) {
        setErrors(clientErrors)
        return
      }

      const sealed = await sealForWrite(values, schema, CCTV_FOOTAGE_REQUEST_COLLECTION)

      const res = await fetch('/api/cctv/footage-requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...sealed, cameraName }),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: FieldError[]
          message?: string
        }
        if (body.fieldErrors?.length) setErrors(body.fieldErrors)
        else setMessage(body.message ?? 'The request could not be saved.')
        return
      }

      setMessage('Request raised. It now needs a decision from someone other than you.')
      router.push('/cctv/requests')
    } catch (caught) {
      setMessage(
        caught instanceof NotUnlocked
          ? caught.message
          : 'Something went wrong. Nothing was saved.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="mt-6 space-y-6" noValidate>
      <div role="note" className="clay-inset flex items-start gap-3 p-4 text-sm">
        <CalendarClock size={18} className="mt-0.5 shrink-0 text-ink-500" aria-hidden />
        <div>
          {/* Stated before the form rather than after a rejection: the requester is the
              only person who can narrow the window, and they can only do that if they
              know where the edge is. */}
          <p>
            <strong className="font-mono">{cameraName}</strong> keeps footage for{' '}
            <strong>{retentionDays} days</strong>.
            {earliestAvailable ? (
              <>
                {' '}
                The oldest day still recorded is{' '}
                <span className="font-mono tabular-nums">{earliestAvailable}</span>; anything before
                that has been overwritten.
              </>
            ) : null}
          </p>
          <p className="mt-1 text-ink-600">
            Footage cannot be requested past {today}. Narrow the window as far as you can — less
            footage to review is also less footage disclosed.
          </p>
        </div>
      </div>

      {message && (
        <div role="status" className="clay-inset p-4 text-sm text-ink-700">
          {message}
        </div>
      )}

      <Orphans schema={schema} errors={errors} />

      <SchemaForm schema={schema} serverErrors={errors} />

      <div className="flex items-center gap-3 border-t border-clay-200 pt-5">
        <button type="submit" disabled={busy} className="btn-primary">
          <Lock size={15} aria-hidden />
          {busy ? 'Encrypting and saving…' : 'Raise request'}
        </button>
        <a href={`/cctv/${encodeURIComponent(cameraName)}/edit`} className="btn-ghost">
          Cancel
        </a>
      </div>
    </form>
  )
}

/**
 * Errors keyed to something the schema does not define.
 *
 * `footageFrom` and `footageTo` are schema fields, so those land beside their
 * inputs. `cameraName` and `retentionDays` are server-owned and have no input at
 * all, and silently dropping their messages would mean a rejected save with no
 * visible reason anywhere on the page.
 */
function Orphans({
  schema,
  errors,
}: {
  readonly schema: ModuleSchema
  readonly errors: readonly FieldError[]
}) {
  const known = new Set(schema.fields.map((f) => f.key))
  const orphans = errors.filter((e) => !known.has(e.field))
  if (orphans.length === 0) return null

  return (
    <div
      role="alert"
      className="clay-inset p-4 text-sm text-ink-700"
      style={{ borderLeft: '3px solid var(--color-severity-critical)' }}
    >
      <ul className="space-y-1">
        {orphans.map((e) => (
          <li key={`${e.field}:${e.message}`}>{e.message}</li>
        ))}
      </ul>
    </div>
  )
}

/** Read form values using the schema as the guide to what exists and its type. */
function readValues(schema: ModuleSchema, form: FormData): Record<string, unknown> {
  const values: Record<string, unknown> = {}

  for (const field of orderedFields(schema)) {
    switch (field.type) {
      case 'boolean':
        // An unchecked box submits nothing, which for a boolean means no rather than
        // unanswered.
        values[field.key] = form.get(field.key) !== null
        break
      case 'multiselect': {
        const all = form.getAll(field.key).filter((v): v is string => typeof v === 'string')
        if (all.length > 0) values[field.key] = all
        break
      }
      case 'number': {
        const raw = form.get(field.key)
        if (typeof raw === 'string' && raw.trim() !== '') values[field.key] = Number(raw)
        break
      }
      default: {
        const raw = form.get(field.key)
        if (typeof raw === 'string' && raw.trim() !== '') values[field.key] = raw.trim()
      }
    }
  }

  return values
}
