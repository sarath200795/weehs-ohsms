import { NextResponse } from 'next/server'
import { requirePrincipal } from '@/server/session'
import { CctvInvalid, createFootageRequest } from '@/server/cctv'
import { toErrorResponse } from '@/server/http'

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/cctv/footage-requests — create from values the browser has sealed.
//
// An API route rather than a server action: the justification and the recipient are
// encrypted before they leave the device, and a server action's payload is a form
// the server itself reads. Here the browser decides exactly what leaves it.
//
// ── Why the 422 is built here instead of in toErrorResponse ───────────────────
//
// apps/web/src/server/http.ts maps two named validation errors to a field-error
// list and anything else with a `status` to a bare message. `CctvInvalid` is not in
// that list, and http.ts belongs to another owner — so rather than lose the
// per-field messages the form needs, this route maps its own and delegates
// everything else. Adding CctvInvalid to `toErrorResponse` alongside the others is
// the one-line follow-up that makes this branch unnecessary.
// ─────────────────────────────────────────────────────────────────────────────

export async function POST(request: Request) {
  try {
    const principal = await requirePrincipal()
    const body = (await request.json()) as Record<string, unknown>

    // The camera is chosen by the route the form was opened from, not by the
    // payload, but it still travels in the body — so it is read here and handed to
    // the server layer, which resolves the real camera and takes the placement and
    // retention from it. A crafted `siteId` or `retentionDays` in the body is
    // ignored entirely.
    const cameraName = typeof body['cameraName'] === 'string' ? body['cameraName'] : ''
    if (cameraName.trim() === '') {
      return NextResponse.json(
        {
          error: 'validation_failed',
          fieldErrors: [
            { field: 'cameraName', message: 'A footage request has to name a camera' },
          ],
        },
        { status: 422 },
      )
    }

    const created = await createFootageRequest(principal, cameraName, body)
    return NextResponse.json(created, { status: 201 })
  } catch (error) {
    if (error instanceof CctvInvalid) {
      return NextResponse.json(
        { error: 'validation_failed', fieldErrors: error.fieldErrors },
        { status: 422 },
      )
    }
    return toErrorResponse(error)
  }
}
