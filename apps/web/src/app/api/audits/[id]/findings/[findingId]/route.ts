import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { recordFindingResponse, verifyFinding } from '@/server/audits'
import { auditErrorResponse } from '../../../error-response'

interface Params {
  readonly params: Promise<{ readonly id: string; readonly findingId: string }>
}

// ─────────────────────────────────────────────────────────────────────────────
// PATCH — record a response to a finding, or verify that its correction worked.
//
// ── Why one route with an `intent`, and not two ──────────────────────────────
//
// Responding and verifying are two different events with two different actors, and
// the obvious REST shape is two sub-resources (`…/response`, `…/verification`).
// One route is used instead because the distinction that matters is enforced in the
// server layer, not the URL: `verifyFinding` refuses the person who wrote the
// response (see verificationConflict), and that check runs the same way whichever
// path arrives.
//
// The `intent` is read from the body and matched exhaustively. Anything else is a
// 422 rather than a silent fallthrough to one of the two — a PATCH whose intent
// nobody recognised must not be interpreted as "verify", because verification is
// the irreversible half.
// ─────────────────────────────────────────────────────────────────────────────

export async function PATCH(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id, findingId } = await params
    const body = (await request.json()) as Record<string, unknown>

    const { intent, ...values } = body

    if (intent === 'respond') {
      await recordFindingResponse(principal, id, findingId, values)
      return NextResponse.json({ ok: true })
    }

    if (intent === 'verify') {
      await verifyFinding(principal, id, findingId)
      return NextResponse.json({ ok: true })
    }

    return NextResponse.json(
      {
        error: 'unknown_intent',
        message:
          `"${String(intent)}" is not something that can be done to a finding. Send ` +
          `intent: "respond" or intent: "verify".`,
      },
      { status: 422 },
    )
  } catch (error) {
    return auditErrorResponse(error)
  }
}
