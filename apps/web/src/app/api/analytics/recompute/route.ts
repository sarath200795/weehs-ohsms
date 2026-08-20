import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { recomputeRollup, reconcileRollup } from '@/server/analytics'
import { toErrorResponse } from '@/server/http'

/**
 * POST /api/analytics/recompute — rebuild a rollup, or check one for drift.
 *
 * ── Why the reconciler is the same endpoint ──────────────────────────────────
 *
 * Because it is the same computation, and the only difference is whether the result is
 * stored. Splitting them into two endpoints invites two code paths, and the whole point
 * of drift detection is that it recomputes through the SAME formulas the write does —
 * otherwise a disagreement only tells you the two implementations differ.
 *
 * `exposure` — hours worked and headcount — has to be supplied by the caller. There is
 * no defensible default: a frequency rate over an assumed denominator is a wrong number
 * that looks exactly like a right one, and this is the figure a regulator reads.
 */
export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json().catch(() => ({}))) as {
      siteId?: string | null
      from?: string
      to?: string
      hoursWorked?: number
      headcount?: number
      reconcileOnly?: boolean
    }

    if (typeof body.from !== 'string' || typeof body.to !== 'string') {
      return NextResponse.json(
        { message: 'A reporting period (from, to) is required.' },
        { status: 400 },
      )
    }
    if (typeof body.hoursWorked !== 'number' || typeof body.headcount !== 'number') {
      return NextResponse.json(
        {
          message:
            'hoursWorked and headcount are required. LTIFR and TRIR are rates over hours ' +
            'worked, and a rate computed against an assumed denominator is wrong in a way ' +
            'nobody can see on the dashboard.',
        },
        { status: 400 },
      )
    }

    const options = {
      siteId: body.siteId ?? null,
      period: { from: body.from, to: body.to },
      exposure: { hoursWorked: body.hoursWorked, headcount: body.headcount },
    }

    if (body.reconcileOnly === true) {
      const report = await reconcileRollup(principal, options)
      return NextResponse.json({ report })
    }

    const { key, rollup, truncated } = await recomputeRollup(principal, options)
    return NextResponse.json({ key, computedAt: rollup.meta.computedAt, truncated })
  } catch (error) {
    return toErrorResponse(error)
  }
}
