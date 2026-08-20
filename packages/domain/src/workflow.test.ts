import { describe, expect, it } from 'vitest'
import {
  allowedTransitions,
  applyTransition,
  canTransition,
  firstStage,
  initialStage,
  isTerminal,
  nextStage,
  refuseTransition,
  stageIndex,
  stageSla,
  type Staged,
} from './workflow'
import type { ModuleSchema } from './schema'
import { daysBetween } from './base'

const WORKFLOW = ['reporting', 'investigation_team', 'investigation', 'capa', 'horizontal', 'closed']

const schema = (over: Partial<ModuleSchema['granularity']> = {}): ModuleSchema => ({
  moduleId: 'incidents',
  version: 1,
  granularity: {
    captureLevel: 'site',
    classifications: ['near_miss'],
    workflow: WORKFLOW,
    slaDays: { reporting: 1, investigation: 7, capa: 30 },
    numbering: { prefix: 'INC', scope: 'site', reset: 'yearly' },
    ...over,
  },
  fields: [],
  updatedAt: '2026-08-17T00:00:00.000Z',
  updatedBy: 'u1',
})

const s = schema()

const record = (status: string, enteredAt = '2026-08-17T09:00:00.000Z'): Staged => ({
  status,
  stageEnteredAt: enteredAt,
  stageHistory: [],
})

describe('forward moves are one stage at a time', () => {
  // The compliance-relevant rule: "we closed it" and "we investigated it and then
  // closed it" are different claims, and only one is defensible to a regulator.
  it('permits the immediate next stage', () => {
    expect(refuseTransition(s, 'reporting', 'investigation_team', null)).toBeNull()
    expect(refuseTransition(s, 'investigation', 'capa', null)).toBeNull()
    expect(refuseTransition(s, 'horizontal', 'closed', null)).toBeNull()
  })

  it('refuses skipping one stage', () => {
    expect(refuseTransition(s, 'reporting', 'investigation', null)).toBe('skips_forward')
  })

  it('refuses jumping straight to closed', () => {
    expect(refuseTransition(s, 'reporting', 'closed', null)).toBe('skips_forward')
  })

  it('does not need a reason to move forward', () => {
    expect(canTransition(s, 'capa', 'horizontal', null)).toBe(true)
  })

  it('has nowhere to advance from the terminal stage', () => {
    expect(nextStage(s, 'closed')).toBeNull()
    expect(isTerminal(s, 'closed')).toBe(true)
    expect(isTerminal(s, 'capa')).toBe(false)
  })
})

describe('backward moves need a reason', () => {
  // Sending an investigation back is ordinary and healthy; the reason is what makes
  // the history readable to whoever picks it up next.
  it('refuses a backward move with no reason', () => {
    expect(refuseTransition(s, 'capa', 'investigation', null)).toBe('reason_required')
    expect(refuseTransition(s, 'capa', 'investigation', '')).toBe('reason_required')
    expect(refuseTransition(s, 'capa', 'investigation', '   ')).toBe('reason_required')
  })

  it('permits it with a reason', () => {
    expect(refuseTransition(s, 'capa', 'investigation', 'Root cause not established')).toBeNull()
  })

  it('permits skipping backward — returning to the start is legitimate', () => {
    // Forcing it back one stage at a time would generate meaningless intermediate
    // history entries nobody asked for.
    expect(refuseTransition(s, 'closed', 'reporting', 'Reopened: new evidence')).toBeNull()
  })

  it('allows reopening a closed record, recorded as a backward move', () => {
    const closed = record('closed')
    const next = applyTransition(closed, s, 'capa', 'u9', '2026-08-20T10:00:00.000Z', 'Reopened')
    expect(next.status).toBe('capa')
    expect(next.stageHistory[0]?.reason).toBe('Reopened')
  })
})

describe('degenerate transitions', () => {
  it('refuses moving to the same stage', () => {
    expect(refuseTransition(s, 'capa', 'capa', null)).toBe('same_stage')
  })

  it('reports an unknown source stage distinctly', () => {
    // A record predating a workflow change. Diagnosable rather than looking like a
    // skip.
    expect(refuseTransition(s, 'ghost', 'capa', null)).toBe('unknown_from')
  })

  it('reports an unknown destination distinctly', () => {
    expect(refuseTransition(s, 'capa', 'ghost', null)).toBe('unknown_to')
  })

  it('handles an empty workflow without throwing', () => {
    const empty = schema({ workflow: [] })
    expect(firstStage(empty)).toBe('')
    expect(allowedTransitions(empty, 'anything')).toEqual([])
    expect(isTerminal(empty, 'anything')).toBe(false)
  })

  it('treats a single-stage workflow as immediately terminal', () => {
    const one = schema({ workflow: ['done'] })
    expect(isTerminal(one, 'done')).toBe(true)
    expect(nextStage(one, 'done')).toBeNull()
    expect(allowedTransitions(one, 'done')).toEqual([])
  })
})

describe('allowedTransitions drives the UI', () => {
  // The options offered must match what the server permits, or the UI invites a
  // submission it already knows will fail.
  it('offers one forward and every backward stage', () => {
    expect(allowedTransitions(s, 'capa')).toEqual([
      'reporting',
      'investigation_team',
      'investigation',
      'horizontal',
    ])
  })

  it('offers only forward from the first stage', () => {
    expect(allowedTransitions(s, 'reporting')).toEqual(['investigation_team'])
  })

  it('offers only backward from the terminal stage', () => {
    expect(allowedTransitions(s, 'closed')).toEqual([
      'reporting',
      'investigation_team',
      'investigation',
      'capa',
      'horizontal',
    ])
  })

  it('never offers a move refuseTransition would reject', () => {
    for (const from of WORKFLOW) {
      for (const to of allowedTransitions(s, from)) {
        const backward = stageIndex(s, to) < stageIndex(s, from)
        const refusal = refuseTransition(s, from, to, backward ? 'because' : null)
        expect(refusal, `${from} → ${to}`).toBeNull()
      }
    }
  })
})

describe('applyTransition records history', () => {
  it('appends an entry with who, when and the move', () => {
    const next = applyTransition(record('reporting'), s, 'investigation_team', 'u7', '2026-08-18T08:00:00.000Z')
    expect(next.status).toBe('investigation_team')
    expect(next.stageHistory).toHaveLength(1)
    expect(next.stageHistory[0]).toEqual({
      from: 'reporting',
      to: 'investigation_team',
      at: '2026-08-18T08:00:00.000Z',
      by: 'u7',
      reason: null,
    })
  })

  it('resets stageEnteredAt so the next stage’s SLA runs from now', () => {
    const next = applyTransition(record('reporting', '2026-08-01T00:00:00.000Z'), s, 'investigation_team', 'u7', '2026-08-18T08:00:00.000Z')
    expect(next.stageEnteredAt).toBe('2026-08-18T08:00:00.000Z')
  })

  it('accumulates history across several moves', () => {
    let r: Staged = record('reporting')
    r = { ...r, ...applyTransition(r, s, 'investigation_team', 'u1', '2026-08-18T00:00:00.000Z') }
    r = { ...r, ...applyTransition(r, s, 'investigation', 'u2', '2026-08-19T00:00:00.000Z') }
    r = { ...r, ...applyTransition(r, s, 'investigation_team', 'u3', '2026-08-20T00:00:00.000Z', 'Needs more detail') }

    expect(r.status).toBe('investigation_team')
    expect(r.stageHistory.map((h) => `${h.from}→${h.to}`)).toEqual([
      'reporting→investigation_team',
      'investigation_team→investigation',
      'investigation→investigation_team',
    ])
    expect(r.stageHistory[2]?.reason).toBe('Needs more detail')
  })

  it('trims a reason and stores blank as null', () => {
    const next = applyTransition(record('capa'), s, 'investigation', 'u1', '2026-08-18T00:00:00.000Z', '  needs work  ')
    expect(next.stageHistory[0]?.reason).toBe('needs work')
  })

  it('throws on an illegal move — reaching it is a programming error', () => {
    expect(() => applyTransition(record('reporting'), s, 'closed', 'u1', '2026-08-18T00:00:00.000Z')).toThrow(
      /Illegal transition/,
    )
  })

  it('never mutates the record it was given', () => {
    const original = record('reporting')
    applyTransition(original, s, 'investigation_team', 'u1', '2026-08-18T00:00:00.000Z')
    expect(original.status).toBe('reporting')
    expect(original.stageHistory).toHaveLength(0)
  })
})

describe('initialStage', () => {
  it('opens at the first stage with empty history', () => {
    const opened = initialStage(s, '2026-08-17T09:00:00.000Z')
    expect(opened.status).toBe('reporting')
    expect(opened.stageEnteredAt).toBe('2026-08-17T09:00:00.000Z')
    expect(opened.stageHistory).toEqual([])
  })
})

describe('stage SLAs are computed, never stored', () => {
  const at = (enteredAt: string) => record('investigation', enteredAt)

  it('reports no SLA for a stage that has none', () => {
    // 'horizontal' has no entry in slaDays.
    expect(stageSla(s, record('horizontal'), '2026-09-01').state).toBe('no_sla')
  })

  it('is within while days remain', () => {
    // investigation allows 7 days; entered on the 17th, today the 20th → 4 left.
    const sla = stageSla(s, at('2026-08-17T09:00:00.000Z'), '2026-08-20')
    expect(sla.state).toBe('within')
    expect(sla.daysRemaining).toBe(4)
    expect(sla.allowedDays).toBe(7)
  })

  it('is due_today on the last allowed day, not breached', () => {
    const sla = stageSla(s, at('2026-08-17T09:00:00.000Z'), '2026-08-24')
    expect(sla.state).toBe('due_today')
    expect(sla.daysRemaining).toBe(0)
  })

  it('is breached the day after', () => {
    const sla = stageSla(s, at('2026-08-17T09:00:00.000Z'), '2026-08-25')
    expect(sla.state).toBe('breached')
    expect(sla.daysRemaining).toBe(-1)
  })

  it('is within on the day it was entered', () => {
    const sla = stageSla(s, at('2026-08-17T09:00:00.000Z'), '2026-08-17')
    expect(sla.state).toBe('within')
    expect(sla.daysRemaining).toBe(7)
  })

  it('handles a one-day SLA', () => {
    const reporting = record('reporting', '2026-08-17T09:00:00.000Z')
    expect(stageSla(s, reporting, '2026-08-17').state).toBe('within')
    expect(stageSla(s, reporting, '2026-08-18').state).toBe('due_today')
    expect(stageSla(s, reporting, '2026-08-19').state).toBe('breached')
  })

  it('does not claim compliance when the entry timestamp is unreadable', () => {
    // Returning 'within' here would report an SLA as met on the strength of a
    // corrupt field, which is the one direction a compliance metric must not fail.
    const sla = stageSla(s, at('not-a-date'), '2026-08-20')
    expect(sla.state).toBe('no_sla')
    expect(sla.daysRemaining).toBeNull()
  })
})

describe('daysBetween', () => {
  it('counts whole days forward and backward', () => {
    expect(daysBetween('2026-08-17', '2026-08-20')).toBe(3)
    expect(daysBetween('2026-08-20', '2026-08-17')).toBe(-3)
    expect(daysBetween('2026-08-17', '2026-08-17')).toBe(0)
  })

  it('crosses month and year boundaries', () => {
    expect(daysBetween('2026-08-31', '2026-09-01')).toBe(1)
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1)
  })

  it('handles a leap day', () => {
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2)
    // 2026 is not a leap year, so the 29th does not exist.
    expect(daysBetween('2026-02-29', '2026-03-01')).toBeNull()
  })

  it('rejects impossible dates rather than rolling them over', () => {
    // Date.UTC turns 2026-02-30 into 2 March; treating that as valid would shift
    // an SLA by two days.
    expect(daysBetween('2026-02-30', '2026-03-01')).toBeNull()
    expect(daysBetween('2026-13-01', '2026-03-01')).toBeNull()
    expect(daysBetween('2026-00-10', '2026-03-01')).toBeNull()
  })

  it('rejects unreadable input rather than returning zero', () => {
    expect(daysBetween('', '2026-08-17')).toBeNull()
    expect(daysBetween('17/08/2026', '2026-08-17')).toBeNull()
    expect(daysBetween('2026-08-17T09:00:00Z', '2026-08-17')).toBeNull()
  })
})
