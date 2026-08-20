'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { ensureKeys, isUnlocked, subscribeToLock } from '@/lib/key-store'

// ─────────────────────────────────────────────────────────────────────────────
// Loading the org's encryption keys.
//
// ── This used to ask for a passphrase ────────────────────────────────────────
//
// It no longer does, and the component is kept only so the call sites did not all have
// to change at once. The keys now come from the server on first use, so there is
// nothing for a person to type and nothing to gate: the fetch either succeeds, in which
// case this renders nothing and the form appears, or it fails, in which case this says
// so.
//
// The `purpose` prop survives for the failure message — "could not load the keys needed
// to read this incident" is more use than a generic error, and the caller is the only
// thing that knows which record is affected.
//
// ── Why it still renders something on failure ────────────────────────────────
//
// Because the alternative is a form that silently refuses to save. A sealed field
// cannot be written without the key, and a submit button that does nothing is the worst
// version of that — the person retypes the narrative, tries again, and loses it twice.
// ─────────────────────────────────────────────────────────────────────────────

export interface UnlockPromptProps {
  /** What the caller is trying to read or write, for the failure message. */
  readonly purpose: string
  readonly onUnlocked?: () => void
}

export function UnlockPrompt({ purpose, onUnlocked }: UnlockPromptProps) {
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Read the state after mount rather than during render: on the server it is always
  // empty, and rendering that as the initial client state would flash a message at
  // somebody whose keys are already held.
  useEffect(() => {
    setReady(isUnlocked())
    return subscribeToLock(() => setReady(isUnlocked()))
  }, [])

  useEffect(() => {
    if (isUnlocked()) return
    let cancelled = false

    void ensureKeys()
      .then(() => {
        if (cancelled) return
        setReady(true)
        onUnlocked?.()
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        setError(caught instanceof Error ? caught.message : 'Could not load the encryption keys.')
      })

    return () => {
      cancelled = true
    }
    // onUnlocked is deliberately not a dependency: callers pass an inline closure, and
    // depending on it would refetch the keys on every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (ready) return null

  if (!error) {
    return (
      <div className="clay-inset flex items-center gap-3 p-4 text-sm text-ink-600">
        <span className="skeleton h-4 w-4 rounded-full" aria-hidden />
        Loading encryption keys…
      </div>
    )
  }

  return (
    <div
      role="alert"
      className="clay-inset flex items-start gap-3 p-4"
      style={{ borderLeft: '3px solid var(--color-severity-critical)' }}
    >
      <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--color-severity-critical)]" />
      <div className="text-sm">
        <p className="font-semibold">Could not load the keys needed to {purpose}</p>
        <p className="mt-1 text-ink-600">{error}</p>
      </div>
    </div>
  )
}
