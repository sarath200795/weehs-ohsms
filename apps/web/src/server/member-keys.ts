import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import type { Principal } from '@weehs/domain'
import type { Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'

// ─────────────────────────────────────────────────────────────────────────────
// A member's sealed private key.
//
// Stored server-side and unopenable there: it is sealed under a passphrase the server
// never receives. Keeping it server-side rather than only on one device is what lets a
// member unlock from a second machine — the alternative would tie their keys to one
// browser profile and make a lost laptop equivalent to lost access.
// ─────────────────────────────────────────────────────────────────────────────

export class KeyAlreadyPublished extends Error {
  readonly status = 409
  constructor() {
    super(
      'An encryption key has already been published for this account. A passphrase cannot be ' +
        'changed by setting a new one — it was never stored, so there is nothing to compare. ' +
        'Access has to be reset by an Admin.',
    )
    this.name = 'KeyAlreadyPublished'
  }
}

export interface SealedPrivateKeyRecord {
  readonly iv: string
  readonly ct: string
  readonly kdf: string
}

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

export async function getMySealedPrivateKey(
  principal: Principal,
): Promise<SealedPrivateKeyRecord | null> {
  const record = await repoFor(principal).get<{
    sealedPrivateKey?: SealedPrivateKeyRecord
  }>('memberKeys', principal.uid)

  return record?.sealedPrivateKey ?? null
}

/**
 * Store the caller's own sealed private key and public key.
 *
 * Self-only, and non-overwriting once set: replacing it would orphan every wrap already
 * made to the old public key, and allowing it for another member would let someone
 * substitute a key they control and receive every subsequent wrap.
 */
export async function publishMyKeyMaterial(
  principal: Principal,
  publicJwk: JsonWebKey,
  sealedPrivateKey: SealedPrivateKeyRecord,
): Promise<void> {
  const repo = repoFor(principal)
  const existing = await repo.get<{ publicJwk: JsonWebKey }>('memberKeys', principal.uid)

  // Refused, not ignored. A silent no-op here is a trap: the member would set a second
  // passphrase, the server would keep the first, the screen would say enrolled, and
  // nothing they ever typed would unlock anything. Overwriting is worse still — it
  // orphans every wrap already made to the old public key.
  if (existing) throw new KeyAlreadyPublished()

  await repo.create<Record<string, unknown>>(
    'memberKeys',
    { uid: principal.uid, publicJwk, sealedPrivateKey },
    principal.uid,
  )
}
