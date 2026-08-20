import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { createSite, listAccessibleSites } from '@/server/sites'
import { toErrorResponse } from '@/server/http'

/**
 * GET  /api/sites  — sites the caller may reach
 * POST /api/sites  — create one
 *
 * Authorization is enforced in the server functions, not here. This layer only
 * translates HTTP to a call and an error to a status, so there is exactly one
 * place a permission decision is made per operation.
 */
export async function GET() {
  try {
    const principal = await requirePrincipal()
    const sites = await listAccessibleSites(principal)
    return NextResponse.json({ sites })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json()) as Record<string, unknown>
    const { id } = await createSite(principal, body)
    return NextResponse.json({ id }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
