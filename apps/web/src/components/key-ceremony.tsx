'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  assessPassphrase,
  createMemberKeyPair,
  createOrgKeys,
  generateRecoveryCode,
  normaliseRecoveryCode,
  sealPrivateKey,
  sealRecoveryBundle,
  wrapForRecipient,
  type OrgKeys,
} from '@weehs/crypto'
import { AlertTriangle, CircleCheckBig, KeyRound, ShieldCheck, TriangleAlert } from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// The key ceremony.
//
// Everything here happens in the browser. The server receives public key material and
// blobs sealed under things it does not have — the Admin's passphrase and the printed
// recovery code. It could not perform this itself: any key it generated for the client
// to later unwrap would be a key it could also read.
//
// ── Why the recovery code must be typed back ─────────────────────────────────
//
// A checkbox saying "I have saved this" is clicked without reading. The consequence of
// clicking it untruthfully is not an inconvenience: if the last key-holder's browser is
// wiped, every clinical record ever written becomes permanently unreadable, no backup
// helps because a restore returns the same ciphertext, and there is no support path.
//
// Typing it back is the only confirmation that survives someone in a hurry. It is
// deliberate friction in the one place where friction is cheaper than the alternative.
// ─────────────────────────────────────────────────────────────────────────────

type Stage = 'passphrase' | 'recovery' | 'saving' | 'done'

export function KeyCeremony({ uid, orgId }: { uid: string; orgId: string }) {
  const router = useRouter()

  const [stage, setStage] = useState<Stage>('passphrase')
  const [passphrase, setPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [typedBack, setTypedBack] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [generated, setGenerated] = useState<{ org: OrgKeys } | null>(null)

  const verdict = assessPassphrase(passphrase)
  const passphrasesMatch = passphrase.length > 0 && passphrase === confirmPassphrase
  const canGenerate = verdict.acceptable && passphrasesMatch

  const typedBackMatches =
    normaliseRecoveryCode(typedBack) === normaliseRecoveryCode(recoveryCode) &&
    recoveryCode.length > 0

  async function generate() {
    setError(null)
    try {
      const org = await createOrgKeys(Date.now())
      setGenerated({ org })
      setRecoveryCode(generateRecoveryCode())
      setStage('recovery')
    } catch {
      setError('Could not generate keys in this browser. WebCrypto may be unavailable.')
    }
  }

  async function complete() {
    if (!generated) return
    setStage('saving')
    setError(null)

    try {
      const { org } = generated
      const member = await createMemberKeyPair()

      const [sealedPrivateKey, bundle, wraps] = await Promise.all([
        sealPrivateKey(member.privateJwk, passphrase, uid),
        sealRecoveryBundle(orgId, org, recoveryCode),
        wrapForRecipient(orgId, org, uid, member.publicJwk, ['general', 'medical']),
      ])

      const res = await fetch('/api/keys/ceremony', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          keyId: org.keyId,
          medicalPublicJwk: org.medicalPublicJwk,
          recoveryIv: bundle.iv,
          recoveryCt: bundle.ct,
          ownWraps: wraps.map((w) => ({ kind: w.kind, wrapped: w.wrapped })),
          memberPublicJwk: member.publicJwk,
          sealedPrivateKey,
        }),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; missing?: string[] }
        throw new Error(
          body.error === 'incomplete_ceremony'
            ? `The ceremony was incomplete (${body.missing?.join(', ')}). Nothing was saved.`
            : body.error === 'KeysAlreadyExist'
              ? 'This organization already has keys. Nothing was changed.'
              : 'The keys could not be saved. Nothing was changed.',
        )
      }

      setStage('done')
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong.')
      setStage('recovery')
    }
  }

  if (stage === 'done') {
    return (
      <div
        role="status"
        className="clay-inset flex items-start gap-2.5 bg-emerald-50 p-5 text-emerald-900"
      >
        <CircleCheckBig size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
        <div>
          <p className="text-sm font-semibold">Encryption is set up</p>
          <p className="mt-1 text-sm">
            Sensitive fields will be sealed in this browser before they are sent. Keep the recovery
            code somewhere physical and separate from the system it protects.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="clay-inset flex items-start gap-2.5 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {stage === 'passphrase' && (
        <section className="card space-y-4 p-5">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <ShieldCheck size={15} strokeWidth={2} className="text-emerald-600" />
              Choose an encryption passphrase
            </h2>
            <p className="mt-1.5 text-sm text-ink-600">
              This is <strong>not</strong> your sign-in password. It never leaves this device, which
              is what stops anyone — including us — from reading clinical records. It also cannot be
              reset: a reset we could perform would be a way in.
            </p>
          </div>

          <label className="block">
            <span className="label">Encryption passphrase</span>
            <input
              type="password"
              autoComplete="new-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              className="input"
            />
            {passphrase.length > 0 && (
              <span
                className={`mt-1.5 block text-xs font-medium ${
                  verdict.acceptable ? 'text-emerald-700' : 'text-orange-700'
                }`}
              >
                {/* The word carries the verdict; colour only reinforces it. */}
                {verdict.acceptable
                  ? verdict.strength === 'strong'
                    ? 'Strong'
                    : 'Acceptable'
                  : verdict.problems[0]}
              </span>
            )}
          </label>

          <label className="block">
            <span className="label">Type it again</span>
            <input
              type="password"
              autoComplete="new-password"
              value={confirmPassphrase}
              onChange={(e) => setConfirmPassphrase(e.target.value)}
              className="input"
            />
            {confirmPassphrase.length > 0 && !passphrasesMatch && (
              <span className="mt-1.5 block text-xs font-medium text-orange-700">
                These do not match.
              </span>
            )}
          </label>

          <button
            type="button"
            onClick={() => void generate()}
            disabled={!canGenerate}
            className="btn-primary"
          >
            <KeyRound size={15} strokeWidth={2} />
            Generate keys
          </button>
        </section>
      )}

      {(stage === 'recovery' || stage === 'saving') && (
        <section className="space-y-4">
          {/* Amber rather than clay, and the only tinted panel in the flow. Everything
              on this screen can be redone except losing this code. */}
          <div className="clay-inset bg-amber-50 p-5 text-amber-900">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <TriangleAlert size={15} strokeWidth={2} className="shrink-0" />
              Write this down before continuing
            </h2>
            <p className="mt-1.5 text-sm">
              This is the only way back if every key-holder loses access. It is shown once. A
              database backup does not help — a restore returns the same unreadable data.
            </p>
            <p className="clay-pressed mt-3 select-all break-all bg-clay-surface p-3 font-mono text-base tracking-wider text-ink-900">
              {recoveryCode}
            </p>
            <p className="mt-2 text-xs">
              Store it physically, somewhere separate from this system. Not in it.
            </p>
          </div>

          <div className="card p-5">
            <label className="block">
              <span className="label mb-0">Type the recovery code back</span>
              <span className="mt-1 block text-xs text-ink-600">
                Not a checkbox, deliberately. If this code is lost, the records it protects are
                gone permanently — typing it is the only confirmation that survives being in a
                hurry. Case and hyphens do not matter.
              </span>
              <input
                value={typedBack}
                onChange={(e) => setTypedBack(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="input mt-2 font-mono"
              />
              {typedBack.length > 0 && !typedBackMatches && (
                <span className="mt-1.5 block text-xs font-medium text-orange-700">
                  Does not match yet.
                </span>
              )}
            </label>

            <button
              type="button"
              onClick={() => void complete()}
              disabled={!typedBackMatches || stage === 'saving'}
              className="btn-primary mt-4"
            >
              <ShieldCheck size={15} strokeWidth={2} />
              {stage === 'saving' ? 'Saving…' : 'Confirm and enable encryption'}
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
