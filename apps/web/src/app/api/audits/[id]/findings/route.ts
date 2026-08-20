import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { findingContext, listFindings, raiseFinding } from '@/server/audits'
import { auditErrorResponse } from '../../error-response'

interface Params {
  readonly params: Promise<{ readonly id: string }>
}

// ─────────────────────────────────────────────────────────────────────────────
// GET  — findings for one audit, sealed fields intact.
// POST — raise one from values the browser has already sealed.
//
// JSON routes rather than server actions, and only for findings. A finding's
// `description`, `evidence` and `rootCause` are encrypted before they leave the
// device, and a server action's payload is a form the server itself reads — so the
// browser has to control exactly what leaves it. The AUDIT form has nothing to
// seal (every audit field is plain) and uses server actions, which submit without
// JavaScript.
// ─────────────────────────────────────────────────────────────────────────────

export async function GET(_request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params

    const [findings, context] = await Promise.all([
      listFindings(principal, id),
      findingContext(principal, id),
    ])

    return NextResponse.json(
      {
        findings,
        // Returned rather than left for the client to derive from the schema: if the
        // two ever walked it differently, the mismatch would surface as a narrative
        // naming a colleague stored in the clear.
        mustSeal: context.mustSeal,
        clausesInScope: context.clausesInScope,
      },
      // Never cached. These are ciphertext, but the SET of findings on an audit is
      // itself information about a site, and a shared cache is the wrong place for it.
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    return auditErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    const body = (await request.json()) as Record<string, unknown>

    const created = await raiseFinding(principal, id, body)
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    return auditErrorResponse(error)
  }
}
