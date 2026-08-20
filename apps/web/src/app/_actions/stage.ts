'use server'

import { revalidatePath } from 'next/cache'
import { MODULE_BY_KEY } from '@weehs/domain'
import { requirePrincipal } from '@/server/session'
import { advanceStage } from '@/server/workflow'
import { terminalGuardFor } from '@/server/stage-guards'
import { EMPTY_STAGE_STATE, type StageActionState } from './stage-state'

// ─────────────────────────────────────────────────────────────────────────────
// One stage-change action, shared by every module.
//
// The module key is bound by the caller rather than read from the form, so a
// crafted POST cannot redirect a transition at a different module's collection.
// ─────────────────────────────────────────────────────────────────────────────

export async function advanceStageAction(
  moduleKey: string,
  recordId: string,
  _prev: StageActionState,
  form: FormData,
): Promise<StageActionState> {
  try {
    const principal = await requirePrincipal()

    const to = String(form.get('to') ?? '').trim()
    if (to === '') {
      return { ...EMPTY_STAGE_STATE, message: 'Choose the stage to move this record to.' }
    }

    const rawReason = String(form.get('reason') ?? '').trim()
    const { status } = await advanceStage(
      principal,
      moduleKey,
      recordId,
      to,
      rawReason === '' ? null : rawReason,
      terminalGuardFor(moduleKey),
    )

    const href = MODULE_BY_KEY[moduleKey]?.href
    if (href) revalidatePath(href)

    return { ok: true, status, message: `Moved to ${status}.` }
  } catch (error) {
    return {
      ok: false,
      status: null,
      message: error instanceof Error ? error.message : 'The stage could not be changed.',
    }
  }
}
