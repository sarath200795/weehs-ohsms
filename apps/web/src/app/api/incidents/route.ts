import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { createIncident } from '@/server/incidents'
import { toErrorResponse } from '@/server/http'

/**
 * POST /api/incidents — create from values the browser has already sealed.
 *
 * An API route rather than a server action: the narrative and probable-cause fields are
 * encrypted before they leave the device, and a server action's payload is a form the
 * server itself reads. Here the browser decides exactly what leaves it.
 */
export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json()) as Record<string, unknown>
    const created = await createIncident(principal, body)
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
