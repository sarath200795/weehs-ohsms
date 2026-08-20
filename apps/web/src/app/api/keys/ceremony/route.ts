import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { completeCeremony } from '@/server/keys'
import { publishMyKeyMaterial } from '@/server/member-keys'
import { toErrorResponse } from '@/server/http'

/**
 * POST /api/keys/ceremony
 *
 * Records the outcome of a ceremony performed entirely in the browser. Everything
 * arriving here is either public (the medical public key, the member's public key) or
 * sealed under something the server does not have — the member's passphrase, or the
 * printed recovery code.
 *
 * The server's job is to refuse an incomplete ceremony, not to perform one. It cannot
 * perform one: it has no way to generate keys the client could later unwrap without
 * also being able to read them itself.
 */
export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json()) as {
      keyId?: string
      medicalPublicJwk?: JsonWebKey
      recoveryIv?: string
      recoveryCt?: string
      ownWraps?: Array<{ kind: string; wrapped: string }>
      memberPublicJwk?: JsonWebKey
      sealedPrivateKey?: { iv: string; ct: string; kdf: string }
    }

    const missing = (
      [
        ['keyId', body.keyId],
        ['medicalPublicJwk', body.medicalPublicJwk],
        ['recoveryIv', body.recoveryIv],
        ['recoveryCt', body.recoveryCt],
        ['memberPublicJwk', body.memberPublicJwk],
        ['sealedPrivateKey', body.sealedPrivateKey],
      ] as const
    )
      .filter(([, value]) => value === undefined || value === null || value === '')
      .map(([name]) => name)

    if (missing.length > 0 || !body.ownWraps?.length) {
      // Named explicitly rather than a generic 400: a half-completed ceremony is the one
      // failure mode that could leave an org writing sealed records nobody can open, so
      // whoever is debugging it should not have to guess which piece was absent.
      return NextResponse.json(
        {
          error: 'incomplete_ceremony',
          missing: [...missing, ...(body.ownWraps?.length ? [] : ['ownWraps'])],
        },
        { status: 400 },
      )
    }

    // Member key material first. If the ceremony record landed and this did not, the
    // Admin would hold wraps addressed to a public key the server has never seen, and
    // could never unlock — recoverable only through the recovery code.
    await publishMyKeyMaterial(
      principal,
      body.memberPublicJwk as JsonWebKey,
      body.sealedPrivateKey as { iv: string; ct: string; kdf: string },
    )

    const { keyId } = await completeCeremony(principal, {
      keyId: body.keyId as string,
      medicalPublicJwk: body.medicalPublicJwk as JsonWebKey,
      recoveryIv: body.recoveryIv as string,
      recoveryCt: body.recoveryCt as string,
      ownWraps: body.ownWraps,
    })

    return NextResponse.json({ keyId }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
