import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { sessionKeys } from '@/server/keys'
import { toErrorResponse } from '@/server/http'

/**
 * GET /api/keys/session — the org's key material for this member.
 *
 * Fetched once per tab, immediately after sign-in, and held in memory only. There is no
 * passphrase: the server holds the keys, escrowed under a master secret, and issues them
 * to any authenticated member. See packages/crypto/src/escrow.ts for what that protects
 * against and — importantly — what it does not.
 *
 * The response contains real key material, so it must never be cached. `no-store` is not
 * an optimisation here: a cached copy in a shared browser outlives the session it
 * belongs to, which is the exact failure the in-memory-only rule exists to prevent.
 */
export async function GET() {
  try {
    const principal = await requirePrincipal()
    const keys = await sessionKeys(principal)

    return NextResponse.json(keys, {
      headers: { 'cache-control': 'no-store, no-cache, must-revalidate, private' },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
