import { NextResponse } from 'next/server'
import { ValidationFailed } from './sites'
import { InjuryInvalid } from './injuries'

/**
 * Turn a thrown domain error into an HTTP response.
 *
 * ── What is deliberately NOT leaked ──────────────────────────────────────────
 *
 * An unrecognised error becomes a bare 500 with a generic message. Echoing
 * `error.message` would be more convenient to debug and would also hand a caller
 * fragments of Firestore paths, collection names and stack detail — which for a
 * multi-tenant system is a reconnaissance aid. The real message goes to the server
 * log, where it belongs.
 *
 * Errors we DO recognise carry a status and a message written to be read by the
 * person who hit them, so those are returned as-is.
 */
export function toErrorResponse(error: unknown): NextResponse {
  // Field errors are returned as a list so a form can put each message beside its own
  // input rather than showing one banner for several problems.
  if (error instanceof InjuryInvalid) {
    return NextResponse.json(
      { error: 'validation_failed', fieldErrors: error.fieldErrors },
      { status: 422 },
    )
  }

  if (error instanceof ValidationFailed) {
    return NextResponse.json(
      { error: 'validation_failed', fieldErrors: error.fieldErrors },
      { status: 422 },
    )
  }

  if (isStatusError(error)) {
    return NextResponse.json({ error: error.name, message: error.message }, { status: error.status })
  }

  console.error('[api] unhandled error', error)
  return NextResponse.json({ error: 'internal_error' }, { status: 500 })
}

function isStatusError(error: unknown): error is Error & { status: number } {
  return (
    error instanceof Error &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  )
}
