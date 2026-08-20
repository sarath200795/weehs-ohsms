'use server'

import { revalidatePath } from 'next/cache'
import type { RcaViolation } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { RcaInvalid, saveRcaDiagram } from '@/server/rca'

// ─────────────────────────────────────────────────────────────────────────────
// Saving a diagram.
//
// A server action taking a plain object rather than FormData, because the payload is
// a nested graph whose prose has already been encrypted in the browser — flattening
// envelope objects into form fields and reassembling them server-side would be a
// second encoding of the one thing that must arrive byte-identical.
//
// The incident id is bound by the caller and not read from the payload, so a crafted
// submission cannot attach a diagram to somebody else's incident. Authorization is
// `can(principal, 'edit:incident', …)` inside saveRcaDiagram — the same check the
// incident form itself passes through, so there is one answer to "who may change
// this incident" rather than two.
// ─────────────────────────────────────────────────────────────────────────────

export async function saveRcaAction(
  incidentId: string,
  payload: unknown,
): Promise<{ ok: boolean; message: string; violations: readonly RcaViolation[] }> {
  try {
    const principal = await requirePrincipal()
    await saveRcaDiagram(principal, incidentId, payload)

    // The incident page shows the closure blockers, which this changes.
    revalidatePath('/incidents')

    return { ok: true, message: 'Analysis saved.', violations: [] }
  } catch (error) {
    if (error instanceof RcaInvalid) {
      return {
        ok: false,
        // The server re-ran the same structural rules the canvas did. Reaching here means
        // they disagreed, which is worth showing rather than smoothing over.
        message: 'The server refused the diagram. Nothing was saved.',
        violations: error.violations,
      }
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'The analysis could not be saved.',
      violations: [],
    }
  }
}
