import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { updateMeeting } from '@/server/committees'
import { toCommitteeErrorResponse } from '@/app/api/committees/errors'

interface Params {
  readonly params: Promise<{ readonly id: string; readonly meetingId: string }>
}

/**
 * PATCH — amend a meeting from values the browser has already sealed.
 *
 * Same reasoning as the POST beside it: the minutes are encrypted before they leave the
 * browser, so the write cannot go through a server action.
 *
 * There is no DELETE here. Withdrawing a meeting is a soft delete with narrower
 * authority and no payload to seal, so it goes through `withdrawMeetingAction` — and
 * offering a DELETE verb on a set of minutes would invite the assumption that something
 * here can destroy one. Nothing can.
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id, meetingId } = await params
    const body = (await request.json()) as Record<string, unknown>

    await updateMeeting(principal, id, meetingId, body)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return toCommitteeErrorResponse(error)
  }
}
