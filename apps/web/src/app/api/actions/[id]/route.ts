import { NextResponse } from 'next/server'
import { ACTION_STATUSES, type ActionStatus } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { setStatus } from '@/server/actions-tracker'
import { toErrorResponse } from '@/server/http'

/**
 * PATCH /api/actions/[id] — change one action's status.
 *
 * A JSON route rather than a server action because the tracker updates rows in place
 * without a full navigation: marking six actions done should not reload the page six times.
 *
 * The id in the path is the only way an action is addressed. That is the whole point — see
 * the header of `packages/domain/src/action.ts` for the array-index bug this replaces.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const principal = await requirePrincipal()
    const { id } = await context.params
    const body = (await request.json().catch(() => ({}))) as {
      status?: string
      reason?: string | null
    }

    if (!body.status || !ACTION_STATUSES.includes(body.status as ActionStatus)) {
      return NextResponse.json(
        { message: `Status must be one of: ${ACTION_STATUSES.join(', ')}.` },
        { status: 400 },
      )
    }

    const action = await setStatus(
      principal,
      id,
      body.status as ActionStatus,
      body.reason ?? null,
    )

    return NextResponse.json({ action })
  } catch (error) {
    return toErrorResponse(error)
  }
}
