import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { TrainingInvalid, createRecords, listRecords, recordContext } from '@/server/training'
import { toErrorResponse } from '@/server/http'

// ─────────────────────────────────────────────────────────────────────────────
// Certification records: the encrypted half of this module.
//
// ── Why an API route and not a server action ──────────────────────────────────
//
// A server action's payload is a FormData the server reads. That is exactly wrong
// here: the browser has to SEAL the employee's name and the note before anything
// leaves it, so the browser must control what is sent. Same reasoning, same shape, as
// /api/incidents/[id]/injuries.
//
// ── POST takes a LIST, because one submission is N records ───────────────────
//
// "Log training" picks several employees at once and writes one record per person —
// each with its own certification lifecycle and its own separately-sealed name. The
// server cannot fan out from a single payload: it has no key, so it could not
// produce the sealed name for the second employee. So the browser seals one envelope
// per person and posts them together, and this route hands the whole list to
// `createRecords`.
//
// GET returns ciphertext for `employeeName` and `notes` and plaintext for everything
// else. Whether the caller can make sense of the sealed half is decided in their
// browser by whether their keys are unlocked — not here, and not by this route.
// ─────────────────────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  try {
    const principal = await requirePrincipal()
    const params = new URL(request.url).searchParams
    const employeeUid = params.get('employeeUid')
    const courseId = params.get('courseId')

    const [records, context] = await Promise.all([
      // Undefined rather than null when a parameter is absent: undefined means "no
      // filter", where null would be a legitimate value to filter ON. Collapsing the
      // two would make "all records" and "records with no course" the same request.
      listRecords(principal, {
        ...(employeeUid === null ? {} : { employeeUid }),
        ...(courseId === null ? {} : { courseId }),
      }),
      recordContext(principal),
    ])

    return NextResponse.json(
      {
        records,
        mustSeal: context.mustSeal,
        roster: context.roster,
        today: context.today,
      },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json()) as { records?: unknown }

    // A bare object is refused rather than wrapped, because a caller that sent one
    // record where a list was expected has almost certainly lost the other employees
    // somewhere — and silently storing one certification out of six is worse than a
    // 422 saying so.
    if (!Array.isArray(body.records)) {
      return NextResponse.json(
        {
          error: 'validation_failed',
          fieldErrors: [
            {
              field: 'employeeUid',
              message:
                'Send { records: [...] } — one sealed record per employee. Logging a training ' +
                'writes one certification each, so the list is the payload.',
            },
          ],
        },
        { status: 422 },
      )
    }

    const created = await createRecords(
      principal,
      body.records as ReadonlyArray<Record<string, unknown>>,
    )
    return NextResponse.json({ created }, { status: 201 })
  } catch (error) {
    // Field errors are returned as a list so the form can put each message beside its
    // own input rather than showing one banner for several problems.
    if (error instanceof TrainingInvalid) {
      return NextResponse.json(
        { error: 'validation_failed', fieldErrors: error.fieldErrors },
        { status: 422 },
      )
    }
    return toErrorResponse(error)
  }
}
