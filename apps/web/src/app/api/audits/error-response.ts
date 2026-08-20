import { NextResponse } from 'next/server'
import { AuditInvalid, FindingInvalid } from '@/server/audits'
import { toErrorResponse } from '@/server/http'

// ─────────────────────────────────────────────────────────────────────────────
// Turning this module's errors into HTTP responses.
//
// ── Why not just toErrorResponse ─────────────────────────────────────────────
//
// server/http.ts is the shared translator and does almost all of this already: it
// honours any error carrying a numeric `status`, and it deliberately reduces an
// unrecognised error to a bare 500 rather than echoing a message that would leak
// collection paths to a caller.
//
// What it cannot do is return `fieldErrors`. It lists the two error classes that
// carry them by name — InjuryInvalid and ValidationFailed — and it is owned by
// another module, so AuditInvalid and FindingInvalid are unpacked here and
// everything else is handed straight to the shared function. Without this, a
// refused finding would arrive at the browser as a single banner instead of a
// message beside the field that caused it, and the grading rules in particular are
// only actionable next to the input.
//
// The right end state is for http.ts to recognise any error with a `fieldErrors`
// array rather than a list of named classes. That is a change to a shared file this
// module does not own, so it is noted rather than made.
// ─────────────────────────────────────────────────────────────────────────────

export function auditErrorResponse(error: unknown): NextResponse {
  if (error instanceof AuditInvalid || error instanceof FindingInvalid) {
    return NextResponse.json(
      { error: 'validation_failed', fieldErrors: error.fieldErrors },
      { status: 422 },
    )
  }
  return toErrorResponse(error)
}
