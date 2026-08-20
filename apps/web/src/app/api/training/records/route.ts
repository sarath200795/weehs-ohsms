import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { TrainingInvalid, createRecord, listRecords, recordContext } from '@/server/training'
import { toErrorResponse } from '@/server/http'

// ─────────────────────────────────────────────────────────────────────────────
// Certification records: the encrypted half of this module.
//
// ── Why an API route and not a server action ──────────────────────────────────
//
// A server action's payload is a FormData the server reads. That is exactly wrong
// here: the browser has to SEAL four fields before anything leaves it, so the
// browser must control what is sent. Same reasoning, same shape, as
// /api/incidents/[id]/injuries.
//
// GET returns ciphertext for `personName`, `personId`, `certificateNo` and `notes`
// and plaintext for everything else. Whether the caller can make sense of the sealed
// half is decided in their browser by whether their keys are unlocked — not here,
// and not by this route.
// ─────────────────────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  try {
    const principal = await requirePrincipal()
    const sessionId = new URL(request.url).searchParams.get('sessionId')

    const [records, context] = await Promise.all([
      // Undefined rather than null when the parameter is absent: undefined means "no
      // filter", where null would be a legitimate value to filter ON — an external
      // certification stores `sessionId: null`. Collapsing the two would make "all
      // records" and "records with no session" the same request.
      listRecords(principal, sessionId === null ? {} : { sessionId }),
      recordContext(principal),
    ])

    return NextResponse.json(
      { records, mustSeal: context.mustSeal, blindIndexed: context.blindIndexed },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json()) as Record<string, unknown>
    const created = await createRecord(principal, body)
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    // Field errors are returned as a list so the form can put each message beside
    // its own input rather than showing one banner for several problems.
    // `toErrorResponse` only knows how to do that for the site and injury errors, and
    // that file belongs to another owner — so this route shapes its own and delegates
    // everything else.
    if (error instanceof TrainingInvalid) {
      return NextResponse.json(
        { error: 'validation_failed', fieldErrors: error.fieldErrors },
        { status: 422 },
      )
    }
    return toErrorResponse(error)
  }
}
