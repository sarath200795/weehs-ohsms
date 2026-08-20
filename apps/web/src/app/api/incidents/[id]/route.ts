import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { recordNotification, updateIncident } from '@/server/incidents'
import { toErrorResponse } from '@/server/http'

interface Params {
  readonly params: Promise<{ readonly id: string }>
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const principal = await requirePrincipal()
    const { id } = await params
    const body = (await request.json()) as Record<string, unknown>

    // A notification is a distinct act with its own meaning, not a field edit — it stops a
    // statutory clock. Routed separately so it cannot be set as a side effect of saving
    // some other change.
    if (body['action'] === 'recordNotification') {
      await recordNotification(principal, id)
      return NextResponse.json({ ok: true, notified: true })
    }

    await updateIncident(principal, id, body)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
