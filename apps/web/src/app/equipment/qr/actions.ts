'use server'

import { revalidatePath } from 'next/cache'
import { requirePrincipal } from '@/server/session'
import { EquipmentInvalid, adoptQrToken, issueQrToken } from '@/server/equipment'
import {
  EMPTY_ADOPT_TAG_STATE,
  EMPTY_ISSUE_TAGS_STATE,
  type AdoptTagState,
  type IssueTagsState,
} from './form-state'

// ─────────────────────────────────────────────────────────────────────────────
// The two writes the QR page can make.
//
// Both call the same server functions any future API route would, so there is one
// authorization path rather than two. Neither of them prints anything: printing is
// a browser concern and happens entirely on the client.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How many assets one backfill submission may touch.
 *
 * Each one is a transaction, so an unbounded submit is an unbounded write burst
 * against a shared datastore — and a request that takes four minutes will be cut
 * off by a platform timeout somewhere in the middle, leaving the user with no idea
 * how far it got. A capped batch that reports its own count is recoverable: press
 * it again.
 */
const ISSUE_BATCH_LIMIT = 250

export async function issueQrTagsAction(
  _prev: IssueTagsState,
  form: FormData,
): Promise<IssueTagsState> {
  try {
    const principal = await requirePrincipal()

    const serials = form
      .getAll('serialNo')
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter((v) => v !== '')

    const unique = [...new Set(serials)]
    if (unique.length === 0) {
      return { ...EMPTY_ISSUE_TAGS_STATE, message: 'Nothing selected that needs a tag.' }
    }

    const batch = unique.slice(0, ISSUE_BATCH_LIMIT)
    const failed: string[] = []
    let issued = 0

    // Sequential, not Promise.all. Each call is a Firestore transaction and the
    // whole batch targets one tenant; firing 250 at once is how a backfill turns
    // into contention and retries against the datastore rather than 250 writes.
    for (const serialNo of batch) {
      try {
        await issueQrToken(principal, serialNo)
        issued += 1
      } catch {
        // One asset the caller cannot edit must not abandon the other 249. The
        // serial is reported so the gap is visible rather than silent.
        failed.push(serialNo)
      }
    }

    revalidatePath('/equipment/qr')
    revalidatePath('/equipment')

    const skipped = unique.length - batch.length
    return {
      ok: failed.length === 0,
      issued,
      failed,
      message:
        `Issued ${issued} ${issued === 1 ? 'tag' : 'tags'}.` +
        (failed.length > 0
          ? ` ${failed.length} could not be tagged — you may not have edit rights at their site.`
          : '') +
        (skipped > 0 ? ` ${skipped} left for a second pass (${ISSUE_BATCH_LIMIT} at a time).` : ''),
    }
  } catch (error) {
    return {
      ...EMPTY_ISSUE_TAGS_STATE,
      message: error instanceof Error ? error.message : 'Could not issue tags',
    }
  }
}

/**
 * Adopt a label already stuck on the asset.
 *
 * The value may be the whole URL the old sticker scans to or just the code printed
 * under it — `tokenFromQrValue` decides. Refusals come back as a field error so
 * they land beside the box the code was pasted into.
 */
export async function adoptQrTagAction(
  _prev: AdoptTagState,
  form: FormData,
): Promise<AdoptTagState> {
  try {
    const principal = await requirePrincipal()
    const serialNo = String(form.get('serialNo') ?? '').trim()
    const qrValue = String(form.get('qrValue') ?? '')

    if (serialNo === '') {
      return {
        ...EMPTY_ADOPT_TAG_STATE,
        fieldErrors: [{ field: 'serialNo', message: 'Choose the asset this label is on' }],
      }
    }

    const token = await adoptQrToken(principal, serialNo, qrValue)

    revalidatePath('/equipment/qr')
    revalidatePath(`/qr/${token}`)

    return {
      ok: true,
      fieldErrors: [],
      message: `${serialNo} now answers to the code "${token}". The label already on it works — nothing to reprint.`,
    }
  } catch (error) {
    if (error instanceof EquipmentInvalid) {
      return { ...EMPTY_ADOPT_TAG_STATE, fieldErrors: error.fieldErrors }
    }
    return {
      ...EMPTY_ADOPT_TAG_STATE,
      message: error instanceof Error ? error.message : 'Could not adopt this code',
    }
  }
}
