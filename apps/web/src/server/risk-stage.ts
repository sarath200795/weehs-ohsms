import 'server-only'

import {
  allowedTransitions,
  can,
  type ModuleSchema,
  type Principal,
  type StageSla,
  type StageTransition,
} from '@weehs/domain'
import { getSchema } from './schemas'
import { getRiskAssessment } from './risk'
import { slaFor } from './workflow'

// ─────────────────────────────────────────────────────────────────────────────
// Everything the stage control needs for one risk assessment.
//
// ── Records predate the stage fields ─────────────────────────────────────────
//
// `stageEnteredAt` and `stageHistory` were added after assessments already
// existed, so they are normalised on read rather than assumed: an absent
// `stageEnteredAt` falls back to `createdAt` (the record has been in its stage
// since it was made, which is true and the least surprising answer), and an absent
// history to empty.
//
// The alternative — a migration writing the fields onto every record — would be
// the right move if the fallback were a guess. It is not: for a record that has
// never moved, createdAt IS when it entered its stage.
// ─────────────────────────────────────────────────────────────────────────────

export interface RiskStageContext {
  readonly schema: ModuleSchema
  readonly currentStage: string
  readonly workflow: readonly string[]
  readonly options: readonly string[]
  readonly sla: StageSla
  readonly history: readonly StageTransition[]
  readonly canEdit: boolean
}

interface MaybeStaged {
  readonly status: string
  readonly createdAt: string
  readonly stageEnteredAt?: string
  readonly stageHistory?: readonly StageTransition[]
  readonly siteId: string
  readonly region: string
  readonly entity: string
  readonly siteTimeZone?: string
}

export async function riskStageContext(
  principal: Principal,
  id: string,
): Promise<RiskStageContext | null> {
  const record = (await getRiskAssessment(principal, id)) as unknown as MaybeStaged | null
  if (!record) return null

  const schema = await getSchema(principal, 'risk')
  if (!schema) return null

  const staged = {
    status: record.status,
    stageEnteredAt: record.stageEnteredAt ?? record.createdAt,
    stageHistory: record.stageHistory ?? [],
  }

  return {
    schema,
    currentStage: staged.status,
    workflow: schema.granularity.workflow,
    options: allowedTransitions(schema, staged.status),
    // Asia/Kolkata rather than UTC as the fallback: these are Indian sites, and a
    // UTC default would mis-date an SLA by a day for five and a half hours daily.
    sla: slaFor(schema, staged, record.siteTimeZone ?? 'Asia/Kolkata'),
    history: staged.stageHistory,
    canEdit: can(principal, 'edit:risk', {
      siteId: record.siteId,
      region: record.region,
      entity: record.entity,
    }),
  }
}
