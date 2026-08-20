import { NextResponse } from 'next/server'
import { CommitteeInvalid, MeetingInvalid } from '@/server/committees'
import { toErrorResponse } from '@/server/http'

/**
 * Turn a committee-module error into a response, keeping the field errors.
 *
 * ── Why this shim exists ─────────────────────────────────────────────────────
 *
 * `toErrorResponse` in server/http.ts already special-cases `InjuryInvalid` and
 * `ValidationFailed` so a form can put each message beside its own input. It does not
 * know about `CommitteeInvalid` or `MeetingInvalid`, and its generic branch returns only
 * `{ error, message }` — so a rejected meeting would arrive at the browser as one banner
 * saying nothing useful, with the per-field messages discarded on the way out.
 *
 * http.ts is shared infrastructure and not this module's to edit. The right fix is two
 * more branches there, at which point this file should be deleted and both routes should
 * call `toErrorResponse` directly. Until then this wraps it: recognised here,
 * everything else delegated, so there is still exactly one place that decides what an
 * unrecognised error leaks.
 */
export function toCommitteeErrorResponse(error: unknown): NextResponse {
  if (error instanceof CommitteeInvalid || error instanceof MeetingInvalid) {
    return NextResponse.json(
      { error: 'validation_failed', fieldErrors: error.fieldErrors },
      { status: 422 },
    )
  }
  return toErrorResponse(error)
}
