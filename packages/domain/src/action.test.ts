import { describe, expect, it } from 'vitest'
import { isOverdue, newAction, setActionStatus, type Action } from './action'

const AT = 1_755_000_000_000

const act = (id: string, over: Partial<Action> = {}): Action => ({
  id,
  kind: 'corrective',
  title: `Action ${id}`,
  description: '',
  ownerUid: null,
  ownerName: 'A Kumar',
  dueDate: null,
  status: 'open',
  closedAt: null,
  closedBy: null,
  ...over,
})

describe('setActionStatus — regression: array index must never be an identity', () => {
  // The reference used the array index as the action handle for drill and
  // committee CAPA rows. These tests encode the failures that produced.

  it('closes the row with the matching id, not the row at that position', () => {
    const actions = [act('act_a'), act('act_b'), act('act_c')]
    const next = setActionStatus(actions, 'act_b', 'done', 'u1', '2026-08-17T00:00:00.000Z')

    expect(next[1]?.status).toBe('done')
    expect(next[0]?.status).toBe('open')
    expect(next[2]?.status).toBe('open')
  })

  it('still targets the right row after an earlier row is inserted', () => {
    // The exact race the reference was open to: the tracker reads, someone
    // prepends a row, the tracker writes. With index identity, the write lands
    // on the wrong action.
    const read = [act('act_a'), act('act_b')]
    const afterInsert = [act('act_new'), ...read]

    const next = setActionStatus(afterInsert, 'act_b', 'done', 'u1', '2026-08-17T00:00:00.000Z')

    expect(next.find((a) => a.id === 'act_b')?.status).toBe('done')
    expect(next.find((a) => a.id === 'act_new')?.status).toBe('open')
    expect(next.find((a) => a.id === 'act_a')?.status).toBe('open')
  })

  it('still targets the right row after an earlier row is deleted', () => {
    const afterDelete = [act('act_b'), act('act_c')]
    const next = setActionStatus(afterDelete, 'act_c', 'done', 'u1', '2026-08-17T00:00:00.000Z')

    expect(next.find((a) => a.id === 'act_c')?.status).toBe('done')
    expect(next.find((a) => a.id === 'act_b')?.status).toBe('open')
  })

  it('is a detectable no-op for an unknown id rather than a positional guess', () => {
    const actions = [act('act_a'), act('act_b')]
    const next = setActionStatus(actions, 'act_gone', 'done', 'u1', '2026-08-17T00:00:00.000Z')

    expect(next.every((a) => a.status === 'open')).toBe(true)
  })

  it('clears closure metadata when an action is reopened', () => {
    const closed = [act('act_a', { status: 'done', closedAt: 'x', closedBy: 'u9' })]
    const next = setActionStatus(closed, 'act_a', 'open', 'u1', '2026-08-17T00:00:00.000Z')

    expect(next[0]?.closedAt).toBeNull()
    expect(next[0]?.closedBy).toBeNull()
  })
})

describe('newAction', () => {
  it('always assigns an id', () => {
    const a = newAction(
      {
        kind: 'preventive',
        title: 'Re-mark the bay',
        description: '',
        ownerUid: null,
        ownerName: '',
        dueDate: null,
      },
      AT,
    )
    expect(a.id).toMatch(/^act_/)
    expect(a.status).toBe('open')
  })

  it('mints distinct ids for actions created in the same millisecond', () => {
    const mk = () =>
      newAction(
        {
          kind: 'corrective',
          title: 't',
          description: '',
          ownerUid: null,
          ownerName: '',
          dueDate: null,
        },
        AT,
      )
    const ids = new Set(Array.from({ length: 200 }, () => mk().id))
    expect(ids.size).toBe(200)
  })
})

describe('isOverdue', () => {
  it('is false when there is no due date', () => {
    expect(isOverdue({ status: 'open', dueDate: null }, '2026-08-17')).toBe(false)
  })

  it('is false for a completed action even when the date has passed', () => {
    expect(isOverdue({ status: 'done', dueDate: '2020-01-01' }, '2026-08-17')).toBe(false)
  })

  it('is false on the due date itself', () => {
    expect(isOverdue({ status: 'open', dueDate: '2026-08-17' }, '2026-08-17')).toBe(false)
  })

  it('is true the day after', () => {
    expect(isOverdue({ status: 'open', dueDate: '2026-08-16' }, '2026-08-17')).toBe(true)
  })
})
