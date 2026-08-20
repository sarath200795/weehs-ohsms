import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { createInjury, injuryContext, listInjuries } from '@/server/injuries'
import { toErrorResponse } from '@/server/http'

interface Params {
  readonly params: Promise<{ readonly id: string }>
}

/**
 * GET  — injury records for an incident, sealed fields intact.
 * POST — create one from values the browser has already sealed.
 *
 * An API route rather than a server action, because the client must seal before sending
 * and a server action's payload is assembled from a form the server then reads. Here the
 * browser controls exactly what leaves it.
 */
export async function GET(_request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    const [injuries, context] = await Promise.all([
      listInjuries(principal, id),
      injuryContext(principal, id),
    ])

    return NextResponse.json(
      { injuries, mustSeal: context.mustSeal },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    const body = (await request.json()) as Record<string, unknown>

    const created = await createInjury(principal, id, body)
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
