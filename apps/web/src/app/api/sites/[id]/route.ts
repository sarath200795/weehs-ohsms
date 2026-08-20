import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { retireSite, updateSite } from '@/server/sites'
import { toErrorResponse } from '@/server/http'

interface Params {
  readonly params: Promise<{ readonly id: string }>
}

/**
 * PATCH  /api/sites/:id  — edit
 * DELETE /api/sites/:id  — retire (status change, never a hard delete)
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    const body = (await request.json()) as Record<string, unknown>
    await updateSite(principal, id, body)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/**
 * DELETE retires rather than deletes.
 *
 * Every incident, inspection and equipment record references its site forever, so
 * removing the registry entry would orphan history that a regulator may ask about
 * years later. The HTTP verb is DELETE because that is what a client means; the
 * effect is `status: 'inactive'`.
 */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    await retireSite(principal, id)
    return NextResponse.json({ ok: true, retired: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
