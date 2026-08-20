import { describe, expect, it } from 'vitest'
import {
  AUDIT_LIMITATION_MESSAGES,
  MAX_PAYLOAD_DEPTH,
  MAX_PAYLOAD_FIELDS,
  MAX_VALUE_LENGTH,
  UNKNOWN_DAY,
  UNKNOWN_TIME_LABEL,
  UNKNOWN_TYPE_LABEL,
  auditCategoryLabel,
  auditCoverage,
  auditDayOf,
  auditEventCategory,
  auditEventLabel,
  auditInstant,
  auditTypeOptions,
  describeAuditPayload,
  filterAuditEvents,
  formatAuditInstant,
  groupAuditByDay,
  isAuditFilterActive,
  isSealedValue,
  normaliseAuditEntry,
  normaliseAuditFilter,
  sortAuditEvents,
  visibleAuditEvents,
  type AuditEvent,
  type AuditLimitation,
} from './audit-trail'
import type { Principal, RoleAssignment } from './rbac'

const AT = Date.UTC(2026, 7, 17, 9, 30) // 2026-08-17T09:30:00Z

const event = (over: Partial<AuditEvent> = {}): AuditEvent => ({
  id: 'aud_1',
  type: 'encryption.keys_reset',
  actorUid: 'uid_admin',
  at: AT,
  region: 'North',
  entity: 'COCO',
  siteId: null,
  payload: {},
  ...over,
})

const principal = (assignments: readonly RoleAssignment[]): Principal => ({
  uid: 'uid_admin',
  orgId: 'org_1',
  assignments,
})

describe('isSealedValue', () => {
  it('recognises the envelope prefix', () => {
    expect(isSealedValue('enc:v1:abc')).toBe(true)
  })

  it('recognises a FUTURE envelope version', () => {
    // The whole point of matching by version rather than by literal: the day
    // packages/crypto introduces v2, a viewer keyed to `enc:v1:` starts printing
    // ciphertext at the reader instead of withholding it.
    expect(isSealedValue('enc:v2:abc')).toBe(true)
    expect(isSealedValue('enc:v11:abc')).toBe(true)
  })

  it('does not treat ordinary text that mentions encryption as sealed', () => {
    expect(isSealedValue('enc:')).toBe(false)
    expect(isSealedValue('encrypted')).toBe(false)
    expect(isSealedValue('the value was enc:v1:xyz')).toBe(false)
    expect(isSealedValue(42)).toBe(false)
    expect(isSealedValue(null)).toBe(false)
  })
})

describe('auditInstant', () => {
  it('takes epoch millis, which is what the port declares', () => {
    expect(auditInstant(AT)).toBe(AT)
  })

  it('takes epoch SECONDS, because stored entries vary', () => {
    // Read as millis this would date the entry to 21 January 1970 — which in an
    // audit trail reads as tampering rather than as a unit mistake.
    expect(auditInstant(AT / 1000)).toBe(AT)
  })

  it('takes an ISO instant', () => {
    expect(auditInstant('2026-08-17T09:30:00.000Z')).toBe(AT)
  })

  it('takes an epoch that arrived as a string', () => {
    expect(auditInstant(String(AT))).toBe(AT)
    expect(auditInstant(String(AT / 1000))).toBe(AT)
  })

  it('takes a Firestore timestamp under either naming', () => {
    expect(auditInstant({ seconds: AT / 1000, nanoseconds: 0 })).toBe(AT)
    expect(auditInstant({ _seconds: AT / 1000, _nanoseconds: 0 })).toBe(AT)
  })

  it('returns null — never NaN — for anything unreadable', () => {
    // Null is what lets the UI say "time not recorded". NaN is what produces
    // "Invalid Date" on a compliance record.
    expect(auditInstant(undefined)).toBeNull()
    expect(auditInstant(null)).toBeNull()
    expect(auditInstant('')).toBeNull()
    expect(auditInstant('   ')).toBeNull()
    expect(auditInstant('not a date')).toBeNull()
    expect(auditInstant(Number.NaN)).toBeNull()
    expect(auditInstant(Number.POSITIVE_INFINITY)).toBeNull()
    expect(auditInstant({})).toBeNull()
    expect(auditInstant([])).toBeNull()
  })

  it('rejects a value outside the range a Date can hold', () => {
    expect(auditInstant(9e15)).toBeNull()
  })
})

describe('formatAuditInstant', () => {
  it('formats in UTC with a fixed layout', () => {
    expect(formatAuditInstant(AT)).toBe('2026-08-17 09:30:00 UTC')
  })

  it('never renders Invalid Date', () => {
    expect(formatAuditInstant(null)).toBe(UNKNOWN_TIME_LABEL)
    expect(formatAuditInstant(null)).not.toContain('Invalid')
  })
})

describe('auditDayOf', () => {
  it('takes the UTC day', () => {
    expect(auditDayOf(AT)).toBe('2026-08-17')
  })

  it('gives undated entries their own bucket rather than a guessed one', () => {
    expect(auditDayOf(null)).toBe(UNKNOWN_DAY)
  })
})

describe('auditEventLabel', () => {
  it('uses the known label for a type this build writes', () => {
    expect(auditEventLabel('encryption.keys_reset')).toBe('Encryption access reset')
  })

  it('renders an UNKNOWN type readably rather than dropping it', () => {
    // A module built after this file will write types it has never seen. Dropping
    // or blanking them is the one failure an append-only trail cannot survive.
    expect(auditEventLabel('equipment.defect_raised')).toBe('Equipment · Defect raised')
    expect(auditEventLabel('siteRetired')).toBe('Site retired')
  })

  it('never returns an empty string', () => {
    expect(auditEventLabel('')).toBe(UNKNOWN_TYPE_LABEL)
    expect(auditEventLabel('   ')).toBe(UNKNOWN_TYPE_LABEL)
    expect(auditEventLabel(undefined)).toBe(UNKNOWN_TYPE_LABEL)
    expect(auditEventLabel(7)).toBe(UNKNOWN_TYPE_LABEL)
  })
})

describe('auditEventCategory', () => {
  it('takes the leading segment', () => {
    expect(auditEventCategory('encryption.keys_reset')).toBe('encryption')
    expect(auditCategoryLabel('encryption.keys_reset')).toBe('Encryption')
  })

  it('humanises an unknown category', () => {
    expect(auditCategoryLabel('audit_finding.closed')).toBe('Audit finding')
  })

  it('says so when there is no usable type', () => {
    expect(auditEventCategory(null)).toBe('')
    expect(auditCategoryLabel('')).toBe(UNKNOWN_TYPE_LABEL)
  })
})

describe('normaliseAuditEntry', () => {
  it('reads a well-formed stored entry', () => {
    const normalised = normaliseAuditEntry({
      id: 'aud_9',
      type: 'encryption.keys_reset',
      actorUid: 'uid_a',
      at: AT,
      region: 'North',
      entity: 'COCO',
      siteId: 'BLR001',
      payload: { subjectUid: 'uid_b' },
    })

    expect(normalised).toEqual({
      id: 'aud_9',
      type: 'encryption.keys_reset',
      actorUid: 'uid_a',
      at: AT,
      region: 'North',
      entity: 'COCO',
      siteId: 'BLR001',
      payload: { subjectUid: 'uid_b' },
    })
  })

  it('survives an entry written by an older build', () => {
    // A viewer of an append-only log cannot demand that history match today's
    // shape: the entry is there forever and has to render as something.
    const normalised = normaliseAuditEntry({ id: 'aud_x' })

    expect(normalised.type).toBe('')
    expect(normalised.actorUid).toBe('')
    expect(normalised.at).toBeNull()
    expect(normalised.region).toBe('')
    expect(normalised.siteId).toBeNull()
    expect(normalised.payload).toEqual({})
  })

  it('treats an empty siteId as no site, matching the writer', () => {
    expect(normaliseAuditEntry({ id: 'a', siteId: '' }).siteId).toBeNull()
  })

  it('refuses a payload that is not an object', () => {
    expect(normaliseAuditEntry({ id: 'a', payload: 'oops' }).payload).toEqual({})
    expect(normaliseAuditEntry({ id: 'a', payload: ['a'] }).payload).toEqual({})
  })
})

describe('sortAuditEvents', () => {
  it('puts the newest first', () => {
    const rows = sortAuditEvents([
      event({ id: 'a', at: AT - 1000 }),
      event({ id: 'b', at: AT }),
      event({ id: 'c', at: AT - 5000 }),
    ])
    expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c'])
  })

  it('puts undated entries LAST, not first', () => {
    // Sorting them first would present an entry whose time nobody knows as the
    // most recent thing that happened.
    const rows = sortAuditEvents([event({ id: 'a', at: null }), event({ id: 'b', at: AT })])
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
  })

  it('breaks ties by id so a page does not reshuffle between renders', () => {
    const rows = sortAuditEvents([event({ id: 'b', at: AT }), event({ id: 'a', at: AT })])
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('does not mutate its input', () => {
    const input = [event({ id: 'a', at: AT - 1 }), event({ id: 'b', at: AT })]
    sortAuditEvents(input)
    expect(input.map((r) => r.id)).toEqual(['a', 'b'])
  })
})

describe('visibleAuditEvents', () => {
  const north = event({ id: 'n', region: 'North', entity: 'COCO' })
  const south = event({ id: 's', region: 'South', entity: 'FOFO' })
  const orgWide = event({ id: 'o', region: '', entity: '' })

  it('shows an Admin everything, including entries belonging to no region', () => {
    const admin = principal([{ role: 'admin', scopeId: null }])
    expect(visibleAuditEvents(admin, [north, south, orgWide]).map((e) => e.id)).toEqual([
      'n',
      's',
      'o',
    ])
  })

  it('shows a Region Admin only their own region', () => {
    const regional = principal([{ role: 'region_admin', scopeId: 'North' }])
    expect(visibleAuditEvents(regional, [north, south, orgWide]).map((e) => e.id)).toEqual(['n'])
  })

  it('shows an Entity Admin only their own entity', () => {
    const entity = principal([{ role: 'entity_admin', scopeId: 'FOFO' }])
    expect(visibleAuditEvents(entity, [north, south, orgWide]).map((e) => e.id)).toEqual(['s'])
  })

  it('shows a Site Admin nothing — they hold no view:audit_log at all', () => {
    const site = principal([{ role: 'site_admin', scopeId: 'BLR001' }])
    expect(visibleAuditEvents(site, [north, south, orgWide])).toEqual([])
  })

  it('shows an Employee nothing', () => {
    const employee = principal([{ role: 'employee', scopeId: 'BLR001' }])
    expect(visibleAuditEvents(employee, [north, south, orgWide])).toEqual([])
  })
})

describe('describeAuditPayload', () => {
  it('flattens a real keys_reset payload', () => {
    const view = describeAuditPayload({
      subjectUid: 'uid_b',
      selfService: false,
      wrapsRevoked: 3,
      keyId: 'key_2026',
    })

    expect(view.omitted).toBe(0)
    expect(view.fields.map((f) => [f.label, f.value])).toEqual([
      ['Subject uid', { kind: 'text', text: 'uid_b', truncated: false }],
      ['Self service', { kind: 'text', text: 'No', truncated: false }],
      ['Wraps revoked', { kind: 'text', text: '3', truncated: false }],
      ['Key id', { kind: 'text', text: 'key_2026', truncated: false }],
    ])
  })

  it('withholds a sealed value instead of dumping base64 at the reader', () => {
    const view = describeAuditPayload({
      narrative: 'enc:v1:eyJ2IjoxLCJhbGciOiJBRVMtR0NNLTI1NiJ9',
      siteId: 'BLR001',
    })

    expect(view.fields[0]?.value).toEqual({ kind: 'withheld' })
    expect(view.fields[1]?.value).toEqual({ kind: 'text', text: 'BLR001', truncated: false })
  })

  it('withholds a sealed value nested inside an array', () => {
    const view = describeAuditPayload({ capa: [{ owner: 'enc:v1:abc' }] })
    expect(view.fields).toEqual([
      { path: 'capa.0.owner', label: 'Capa › 0 › Owner', value: { kind: 'withheld' } },
    ])
  })

  it('marks a value it had to shorten rather than shortening it silently', () => {
    const long = 'x'.repeat(MAX_VALUE_LENGTH + 50)
    const value = describeAuditPayload({ note: long }).fields[0]?.value

    expect(value).toEqual({
      kind: 'text',
      text: 'x'.repeat(MAX_VALUE_LENGTH),
      truncated: true,
    })
  })

  it('reports fields the field cap dropped', () => {
    const payload: Record<string, number> = {}
    for (let i = 0; i < MAX_PAYLOAD_FIELDS + 5; i += 1) payload[`f${i}`] = i

    const view = describeAuditPayload(payload)
    expect(view.fields).toHaveLength(MAX_PAYLOAD_FIELDS)
    expect(view.omitted).toBe(5)
  })

  it('reports detail the depth cap dropped', () => {
    let nested: Record<string, unknown> = { deep: 'value' }
    for (let i = 0; i < MAX_PAYLOAD_DEPTH + 2; i += 1) nested = { level: nested }

    const view = describeAuditPayload(nested)
    expect(view.omitted).toBeGreaterThan(0)
  })

  it('distinguishes empty from absent without inventing a value', () => {
    const view = describeAuditPayload({ a: '', b: null, c: {}, d: [] })
    expect(view.fields.map((f) => f.value.kind)).toEqual(['empty', 'empty', 'empty', 'empty'])
  })

  it('returns nothing for a payload that is not an object', () => {
    expect(describeAuditPayload(null)).toEqual({ fields: [], omitted: 0 })
    expect(describeAuditPayload('text')).toEqual({ fields: [], omitted: 0 })
    expect(describeAuditPayload(['a'])).toEqual({ fields: [], omitted: 0 })
  })
})

describe('groupAuditByDay', () => {
  it('groups by UTC day, newest day first', () => {
    const groups = groupAuditByDay([
      event({ id: 'a', at: Date.UTC(2026, 7, 15, 12) }),
      event({ id: 'b', at: Date.UTC(2026, 7, 17, 9) }),
      event({ id: 'c', at: Date.UTC(2026, 7, 17, 18) }),
    ])

    expect(groups.map((g) => g.day)).toEqual(['2026-08-17', '2026-08-15'])
    expect(groups[0]?.events.map((e) => e.id)).toEqual(['c', 'b'])
  })

  it('keeps undated entries in a group of their own, at the end', () => {
    const groups = groupAuditByDay([event({ id: 'a', at: null }), event({ id: 'b', at: AT })])

    expect(groups.map((g) => g.day)).toEqual(['2026-08-17', UNKNOWN_DAY])
    expect(groups[1]?.label).toBe(UNKNOWN_TIME_LABEL)
  })

  it('returns nothing for no entries', () => {
    expect(groupAuditByDay([])).toEqual([])
  })
})

describe('auditTypeOptions', () => {
  it('counts the types on the page', () => {
    const options = auditTypeOptions([
      event({ type: 'encryption.keys_reset' }),
      event({ type: 'encryption.keys_reset' }),
    ])
    expect(options.find((o) => o.type === 'encryption.keys_reset')?.count).toBe(2)
  })

  it('offers a type this build knows about even when the page has none', () => {
    const options = auditTypeOptions([])
    expect(options.map((o) => o.type)).toContain('encryption.keys_reset')
    expect(options[0]?.count).toBe(0)
  })

  it('offers a type it has never seen, when the page contains one', () => {
    const options = auditTypeOptions([event({ type: 'equipment.defect_raised' })])
    expect(options.map((o) => o.type)).toContain('equipment.defect_raised')
  })

  it('ignores entries with no type rather than offering a blank filter', () => {
    const options = auditTypeOptions([event({ type: '' })])
    expect(options.every((o) => o.type !== '')).toBe(true)
  })
})

describe('normaliseAuditFilter', () => {
  it('accepts a well-formed type', () => {
    expect(normaliseAuditFilter({ type: 'encryption.keys_reset' }).type).toBe(
      'encryption.keys_reset',
    )
  })

  it('drops a type that could not be one, so the page is not silently empty', () => {
    expect(normaliseAuditFilter({ type: 'drop table' }).type).toBeNull()
    expect(normaliseAuditFilter({ type: '../../etc' }).type).toBeNull()
    expect(normaliseAuditFilter({ type: '' }).type).toBeNull()
    expect(normaliseAuditFilter({ type: 'a'.repeat(80) }).type).toBeNull()
    expect(normaliseAuditFilter({}).type).toBeNull()
  })

  it('turns a since date into UTC midnight millis', () => {
    const filter = normaliseAuditFilter({ since: '2026-08-17' })
    expect(filter.sinceDay).toBe('2026-08-17')
    expect(filter.since).toBe(Date.UTC(2026, 7, 17))
  })

  it('refuses a date that looks real and is not', () => {
    // dayNumber in base.ts already refuses 2026-02-30; parsing it here would be a
    // second opinion about what a date is, and the two would eventually disagree.
    expect(normaliseAuditFilter({ since: '2026-02-30' }).since).toBeNull()
    expect(normaliseAuditFilter({ since: 'yesterday' }).since).toBeNull()
    expect(normaliseAuditFilter({}).since).toBeNull()
  })

  it('knows whether anything is actually being filtered', () => {
    expect(isAuditFilterActive(normaliseAuditFilter({}))).toBe(false)
    expect(isAuditFilterActive(normaliseAuditFilter({ type: 'a.b' }))).toBe(true)
    expect(isAuditFilterActive(normaliseAuditFilter({ since: '2026-01-01' }))).toBe(true)
    // A rejected filter is not an active one — otherwise the banner would claim a
    // filter narrowed the page when nothing did.
    expect(isAuditFilterActive(normaliseAuditFilter({ type: 'nope!' }))).toBe(false)
  })
})

describe('filterAuditEvents', () => {
  const rows = [
    event({ id: 'a', type: 'encryption.keys_reset', at: Date.UTC(2026, 7, 17) }),
    event({ id: 'b', type: 'site.retired', at: Date.UTC(2026, 7, 10) }),
    event({ id: 'c', type: 'site.retired', at: null }),
  ]

  it('filters by exact type', () => {
    const kept = filterAuditEvents(rows, normaliseAuditFilter({ type: 'site.retired' }))
    expect(kept.map((e) => e.id)).toEqual(['b', 'c'])
  })

  it('filters from a date inclusive of the day itself', () => {
    const kept = filterAuditEvents(rows, normaliseAuditFilter({ since: '2026-08-17' }))
    expect(kept.map((e) => e.id)).toEqual(['a'])
  })

  it('excludes an undated entry from a date range rather than assuming it qualifies', () => {
    const kept = filterAuditEvents(rows, normaliseAuditFilter({ since: '2020-01-01' }))
    expect(kept.map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('keeps everything when nothing is filtered', () => {
    expect(filterAuditEvents(rows, normaliseAuditFilter({}))).toHaveLength(3)
  })
})

describe('auditCoverage', () => {
  const base = {
    returned: 3,
    pageLimit: 200,
    hasMore: false,
    filtered: false,
    scoped: false,
    partialScope: false,
  }

  it('calls a whole, unfiltered, org-wide page complete', () => {
    expect(auditCoverage(base)).toEqual({ complete: true, limitations: [] })
  })

  it('reports a page that hit its limit', () => {
    expect(auditCoverage({ ...base, returned: 200 }).limitations).toEqual(['page_limit'])
    expect(auditCoverage({ ...base, hasMore: true }).limitations).toEqual(['page_limit'])
  })

  it('reports every reason at once, because they compose', () => {
    // The version of this that lives as `truncated: rows.length === LIMIT` beside
    // the query reports one reason and implies the other three did not happen.
    const coverage = auditCoverage({
      ...base,
      returned: 200,
      filtered: true,
      scoped: true,
      partialScope: true,
    })

    expect(coverage.complete).toBe(false)
    expect(coverage.limitations).toEqual(['page_limit', 'filtered', 'partial_scope', 'scoped'])
  })

  it('reports a scoped read even when the page is short and unfiltered', () => {
    // The trap this closes: three entries, no filter, nothing truncated — and it
    // is still not the whole trail, because the reader only administers one region.
    const coverage = auditCoverage({ ...base, scoped: true })
    expect(coverage.complete).toBe(false)
    expect(coverage.limitations).toEqual(['scoped'])
  })

  it('has a message for every limitation it can report', () => {
    const all: readonly AuditLimitation[] = auditCoverage({
      ...base,
      returned: 200,
      filtered: true,
      scoped: true,
      partialScope: true,
    }).limitations

    for (const limitation of all) {
      expect(AUDIT_LIMITATION_MESSAGES[limitation].length).toBeGreaterThan(0)
    }
  })
})
