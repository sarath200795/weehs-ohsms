import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { getOrgPublicKeys, myWraps } from '@/server/keys'
import { getMySealedPrivateKey } from '@/server/member-keys'
import { toErrorResponse } from '@/server/http'

/**
 * GET /api/keys/mine — everything this member needs to unlock, all of it ciphertext.
 *
 * Safe to serve because none of it is openable without the encryption passphrase, which
 * the server never receives. `no-store` because a cached copy in a shared browser would
 * outlive the session it belongs to.
 */
export async function GET() {
  try {
    const principal = await requirePrincipal()
    const [org, wraps, sealedPrivateKey] = await Promise.all([
      getOrgPublicKeys(principal),
      myWraps(principal),
      getMySealedPrivateKey(principal),
    ])

    if (!org) {
      return NextResponse.json({ error: 'keys_not_set_up' }, { status: 412 })
    }

    return NextResponse.json(
      {
        uid: principal.uid,
        orgId: principal.orgId,
        keyId: org.keyId,
        medicalPublicJwk: org.medicalPublicJwk,
        sealedPrivateKey,
        wraps,
      },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}
