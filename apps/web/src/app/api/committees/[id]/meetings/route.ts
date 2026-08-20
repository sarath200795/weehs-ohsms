import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { committeeDetail, createMeeting, listMeetings } from '@/server/committees'
import { toCommitteeErrorResponse } from '@/app/api/committees/errors'

interface Params {
  readonly params: Promise<{ readonly id: string }>
}

// ─────────────────────────────────────────────────────────────────────────────
// GET  — meetings for a committee, sealed fields intact.
// POST — record one from values the browser has already sealed.
//
// An API route rather than a server action, for the same reason as the injuries route:
// the client must encrypt `minutes` and `decisions` before sending, and a server
// action's payload is a form the server reads. Here the browser controls exactly what
// leaves it.
//
// The response deliberately returns ciphertext. Whether the caller can read it is
// decided in their browser by whether their keys are unlocked — the server holds none,
// so there is no code path here that could decide otherwise.
// ─────────────────────────────────────────────────────────────────────────────

export async function GET(_request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params

    const [meetings, detail] = await Promise.all([
      listMeetings(principal, id),
      committeeDetail(principal, id),
    ])

    return NextResponse.json(
      {
        meetings,
        mustSeal: detail.mustSeal,
        today: detail.today,
        attendanceTemplate: detail.attendanceTemplate,
      },
      // no-store, because a meeting list carries an encrypted payload keyed to the
      // caller's session. A shared cache entry would be useless to anyone else and is a
      // liability if it is ever served to them.
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    return toCommitteeErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    const body = (await request.json()) as Record<string, unknown>

    const created = await createMeeting(principal, id, body)
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    return toCommitteeErrorResponse(error)
  }
}
