'use server'

import { revalidatePath } from 'next/cache'
import { ACTION_KINDS, type ActionKind } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { raiseAction } from '@/server/actions-tracker'
import { getIncident } from '@/server/incidents'

// ─────────────────────────────────────────────────────────────────────────────
// Raising the wizard's drafted corrective actions into the tracker.
//
// A server action rather than an API route, because — unlike the incident itself —
// nothing here is encrypted. An action's title, owner and due date are deliberately
// plaintext: the tracker filters and sorts on them, and a corrective action nobody can
// query is a corrective action nobody chases.
//
// The incident id is bound by the caller and the origin fields are read from the stored
// incident, never from the payload. A crafted submission therefore cannot attach work to
// somebody else's incident or place an action in a site it has no business in.
// Authorization is `can(principal, 'create:action', …)` inside raiseAction, the same
// check every other module passes through.
// ─────────────────────────────────────────────────────────────────────────────

interface CapaDraftInput {
  readonly kind: string
  readonly title: string
  readonly description: string
  readonly ownerUid: string
  readonly ownerName: string
  readonly dueDate: string
}

export async function raiseIncidentActions(
  incidentId: string,
  drafts: readonly CapaDraftInput[],
): Promise<{ ok: boolean; message: string }> {
  try {
    const principal = await requirePrincipal()
    const incident = await getIncident(principal, incidentId)
    if (!incident) {
      return { ok: false, message: 'The incident could not be found, so nothing was raised.' }
    }

    const usable = drafts.filter((draft) => draft.title.trim() !== '')
    if (usable.length === 0) return { ok: true, message: '' }

    // Sequential rather than concurrent. Each raise is a write against the same
    // collection and a partial failure has to be reportable as "the first two landed",
    // which a Promise.all rejection cannot tell you.
    let raised = 0
    for (const draft of usable) {
      await raiseAction(principal, {
        kind: isActionKind(draft.kind) ? draft.kind : 'corrective',
        title: draft.title.trim(),
        description: draft.description.trim(),
        // Null rather than an empty string: unassigned is a real state the tracker
        // reports on, and '' would make every unassigned action share one "owner".
        ownerUid: draft.ownerUid.trim() === '' ? null : draft.ownerUid.trim(),
        ownerName: draft.ownerName.trim(),
        dueDate: draft.dueDate.trim() === '' ? null : draft.dueDate.trim(),
        source: 'incident',
        sourceDocId: incidentId,
        sourceReference: incident.refNo,
        siteId: incident.siteId,
        region: incident.region,
        entity: incident.entity,
      })
      raised += 1
    }

    // Both screens change: the incident's closure blockers count open actions, and the
    // tracker has new rows.
    revalidatePath('/incidents')
    revalidatePath('/actions')

    return {
      ok: true,
      message: `${raised} corrective ${raised === 1 ? 'action' : 'actions'} raised.`,
    }
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? `The incident was saved, but the actions were not raised: ${error.message}`
          : 'The incident was saved, but the actions were not raised.',
    }
  }
}

const isActionKind = (value: string): value is ActionKind =>
  (ACTION_KINDS as readonly string[]).includes(value)
