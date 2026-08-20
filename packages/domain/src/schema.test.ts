import { describe, expect, it } from 'vitest'
import {
  assessSchemaChange,
  canPublish,
  isVisible,
  keyClassesUsed,
  orderedFields,
  schemaFieldValues,
  validateAgainstSchema,
  validateSchema,
  visibleFields,
  type FieldDefinition,
  type ModuleSchema,
} from './schema'

const field = (over: Partial<FieldDefinition> & Pick<FieldDefinition, 'key'>): FieldDefinition => ({
  label: over.key,
  type: 'text',
  required: false,
  sensitivity: 'plain',
  order: 0,
  core: false,
  ...over,
})

const schema = (fields: FieldDefinition[], over: Partial<ModuleSchema> = {}): ModuleSchema => ({
  moduleId: 'incident',
  version: 1,
  granularity: {
    captureLevel: 'site',
    classifications: ['near_miss', 'lost_time'],
    workflow: ['reported', 'investigation', 'closed'],
    slaDays: { reported: 1, investigation: 7 },
    numbering: { prefix: 'INC', scope: 'site', reset: 'yearly' },
  },
  fields,
  updatedAt: '2026-08-17T00:00:00.000Z',
  updatedBy: 'u1',
  ...over,
})

const fieldsWithErrors = (errors: { field: string }[]) => errors.map((e) => e.field)

describe('required fields that are hidden are not required', () => {
  // The interaction that makes a form unsubmittable: a required field the user
  // cannot see, with an error pointing at nothing on screen.
  const s = schema([
    field({ key: 'classification', type: 'select', options: ['near_miss', 'lost_time'], required: true }),
    field({
      key: 'lostDays',
      type: 'number',
      required: true,
      visibleWhen: { field: 'classification', in: ['lost_time'] },
    }),
  ])

  it('does not require a hidden field', () => {
    const errors = validateAgainstSchema(s, { classification: 'near_miss' })
    expect(fieldsWithErrors(errors)).not.toContain('lostDays')
    expect(errors).toEqual([])
  })

  it('requires it once it is shown', () => {
    const errors = validateAgainstSchema(s, { classification: 'lost_time' })
    expect(fieldsWithErrors(errors)).toContain('lostDays')
  })

  it('accepts it when shown and supplied', () => {
    expect(validateAgainstSchema(s, { classification: 'lost_time', lostDays: 3 })).toEqual([])
  })

  it('ignores a value left behind for a field that is now hidden', () => {
    // The ordinary result of answering, then changing the answer that hid it.
    // Complaining here would be pedantic.
    expect(validateAgainstSchema(s, { classification: 'near_miss', lostDays: 3 })).toEqual([])
  })
})

describe('visibility', () => {
  it('shows a field with no condition', () => {
    const s = schema([field({ key: 'a' })])
    expect(isVisible(s.fields[0]!, {}, s)).toBe(true)
  })

  it('hides a field whose controller does not exist', () => {
    // A dangling reference means the schema is inconsistent. Showing a field whose
    // relevance cannot be established is worse than omitting it — especially if it
    // is required.
    const s = schema([field({ key: 'a', visibleWhen: { field: 'ghost', in: ['x'] } })])
    expect(isVisible(s.fields[0]!, { ghost: 'x' }, s)).toBe(false)
  })

  it('matches against a multiselect controller', () => {
    const s = schema([
      field({ key: 'hazards', type: 'multiselect', options: ['fire', 'noise'] }),
      field({ key: 'detail', visibleWhen: { field: 'hazards', in: ['fire'] } }),
    ])
    expect(isVisible(s.fields[1]!, { hazards: ['noise', 'fire'] }, s)).toBe(true)
    expect(isVisible(s.fields[1]!, { hazards: ['noise'] }, s)).toBe(false)
  })

  it('matches boolean and numeric controllers', () => {
    const s = schema([
      field({ key: 'injured', type: 'boolean' }),
      field({ key: 'detail', visibleWhen: { field: 'injured', in: [true] } }),
    ])
    expect(isVisible(s.fields[1]!, { injured: true }, s)).toBe(true)
    expect(isVisible(s.fields[1]!, { injured: false }, s)).toBe(false)
  })

  it('visibleFields returns display order', () => {
    const s = schema([
      field({ key: 'b', order: 2 }),
      field({ key: 'a', order: 1 }),
      field({ key: 'c', order: 3, visibleWhen: { field: 'a', in: ['show'] } }),
    ])
    expect(visibleFields(s, {}).map((f) => f.key)).toEqual(['a', 'b'])
    expect(visibleFields(s, { a: 'show' }).map((f) => f.key)).toEqual(['a', 'b', 'c'])
  })

  it('orders by key when order ties, so rendering is stable', () => {
    const s = schema([field({ key: 'z', order: 1 }), field({ key: 'a', order: 1 })])
    expect(orderedFields(s).map((f) => f.key)).toEqual(['a', 'z'])
  })
})

describe('type checking', () => {
  it('rejects a non-number in a number field, including NaN', () => {
    const s = schema([field({ key: 'n', type: 'number' })])
    expect(fieldsWithErrors(validateAgainstSchema(s, { n: 'abc' }))).toContain('n')
    expect(fieldsWithErrors(validateAgainstSchema(s, { n: Number.NaN }))).toContain('n')
    expect(fieldsWithErrors(validateAgainstSchema(s, { n: Number.POSITIVE_INFINITY }))).toContain('n')
    expect(validateAgainstSchema(s, { n: 0 })).toEqual([])
  })

  it('rejects a select value outside the options', () => {
    const s = schema([field({ key: 's', type: 'select', options: ['a', 'b'] })])
    expect(validateAgainstSchema(s, { s: 'a' })).toEqual([])
    expect(fieldsWithErrors(validateAgainstSchema(s, { s: 'c' }))).toContain('s')
  })

  it('rejects invalid members of a multiselect and names them', () => {
    const s = schema([field({ key: 'm', type: 'multiselect', options: ['a', 'b'] })])
    expect(validateAgainstSchema(s, { m: ['a', 'b'] })).toEqual([])
    const errors = validateAgainstSchema(s, { m: ['a', 'zz'] })
    expect(errors[0]?.message).toContain('zz')
  })

  it('rejects a non-boolean in a boolean field', () => {
    const s = schema([field({ key: 'b', type: 'boolean' })])
    expect(fieldsWithErrors(validateAgainstSchema(s, { b: 'true' }))).toContain('b')
    expect(validateAgainstSchema(s, { b: false })).toEqual([])
  })

  it('does not type-check an empty optional field', () => {
    // Otherwise skipping an optional number reports "must be a number".
    const s = schema([field({ key: 'n', type: 'number' })])
    expect(validateAgainstSchema(s, { n: '' })).toEqual([])
    expect(validateAgainstSchema(s, {})).toEqual([])
  })
})

describe('constraints', () => {
  it('applies min and max to numbers', () => {
    const s = schema([field({ key: 'n', type: 'number', validation: { min: 1, max: 5 } })])
    expect(validateAgainstSchema(s, { n: 3 })).toEqual([])
    expect(fieldsWithErrors(validateAgainstSchema(s, { n: 0 }))).toContain('n')
    expect(fieldsWithErrors(validateAgainstSchema(s, { n: 6 }))).toContain('n')
    // Boundaries are inclusive.
    expect(validateAgainstSchema(s, { n: 1 })).toEqual([])
    expect(validateAgainstSchema(s, { n: 5 })).toEqual([])
  })

  it('applies maxLength to text', () => {
    const s = schema([field({ key: 't', validation: { maxLength: 3 } })])
    expect(validateAgainstSchema(s, { t: 'abc' })).toEqual([])
    expect(fieldsWithErrors(validateAgainstSchema(s, { t: 'abcd' }))).toContain('t')
  })

  it('applies a pattern', () => {
    const s = schema([field({ key: 't', validation: { pattern: '^[A-Z]{3}-\\d{3}$' } })])
    expect(validateAgainstSchema(s, { t: 'ABC-123' })).toEqual([])
    expect(fieldsWithErrors(validateAgainstSchema(s, { t: 'nope' }))).toContain('t')
  })

  it('treats an uncompilable pattern as no constraint rather than crashing', () => {
    // A malformed pattern must not take the whole form down; validateSchema is
    // where it gets rejected.
    const s = schema([field({ key: 't', validation: { pattern: '([' } })])
    expect(validateAgainstSchema(s, { t: 'anything' })).toEqual([])
  })
})

describe('unknown keys are reported, not dropped', () => {
  it('names the stale key', () => {
    // Almost always a client that was open across a schema change. Silently
    // discarding the value loses whatever the user typed.
    const s = schema([field({ key: 'a' })])
    const errors = validateAgainstSchema(s, { a: 'x', removedField: 'y' })
    expect(fieldsWithErrors(errors)).toContain('removedField')
    expect(errors[0]?.message).toMatch(/reload/i)
  })
})

describe('keyClassesUsed', () => {
  it('reports only the classes actually needed', () => {
    expect(keyClassesUsed(schema([field({ key: 'a' })]))).toEqual([])
    expect(
      keyClassesUsed(schema([field({ key: 'a', sensitivity: 'encrypted:general' })])),
    ).toEqual(['general'])
    expect(
      keyClassesUsed(
        schema([
          field({ key: 'a', sensitivity: 'encrypted:general' }),
          field({ key: 'b', sensitivity: 'encrypted:medical' }),
        ]),
      ),
    ).toEqual(['general', 'medical'])
  })
})

describe('validateSchema — structural coherence', () => {
  it('accepts a sound schema', () => {
    expect(validateSchema(schema([field({ key: 'a' })]))).toEqual([])
  })

  it('rejects a duplicate key', () => {
    const errors = validateSchema(schema([field({ key: 'a' }), field({ key: 'a' })]))
    expect(errors.some((e) => /Duplicate/.test(e.message))).toBe(true)
  })

  it('rejects an unusable key', () => {
    expect(validateSchema(schema([field({ key: '2bad' })])).length).toBeGreaterThan(0)
    expect(validateSchema(schema([field({ key: 'has space' })])).length).toBeGreaterThan(0)
  })

  it('rejects a choice field with no options', () => {
    const errors = validateSchema(schema([field({ key: 's', type: 'select', options: [] })]))
    expect(errors.some((e) => /at least one option/.test(e.message))).toBe(true)
  })

  it('rejects a blank label', () => {
    const errors = validateSchema(schema([field({ key: 'a', label: '  ' })]))
    expect(errors.some((e) => /needs a label/.test(e.message))).toBe(true)
  })

  it('rejects an invalid regex pattern', () => {
    const errors = validateSchema(schema([field({ key: 'a', validation: { pattern: '([' } })]))
    expect(errors.some((e) => /regular expression/.test(e.message))).toBe(true)
  })

  it('rejects an SLA for a stage that does not exist', () => {
    const s = schema([field({ key: 'a' })], {
      granularity: {
        captureLevel: 'site',
        classifications: ['x'],
        workflow: ['reported'],
        slaDays: { ghost: 3 },
        numbering: { prefix: 'INC', scope: 'site', reset: 'yearly' },
      },
    })
    expect(validateSchema(s).some((e) => /not one of the workflow stages/.test(e.message))).toBe(true)
  })
})

describe('visibility graph', () => {
  it('rejects a condition on a field that does not exist', () => {
    const errors = validateSchema(
      schema([field({ key: 'a', visibleWhen: { field: 'ghost', in: ['x'] } })]),
    )
    expect(errors.some((e) => /not a field in this module/.test(e.message))).toBe(true)
  })

  it('rejects a field controlling its own visibility', () => {
    const errors = validateSchema(
      schema([field({ key: 'a', visibleWhen: { field: 'a', in: ['x'] } })]),
    )
    expect(errors.some((e) => /its own visibility/.test(e.message))).toBe(true)
  })

  it('rejects a condition with no values — it would never appear', () => {
    const errors = validateSchema(
      schema([field({ key: 'a' }), field({ key: 'b', visibleWhen: { field: 'a', in: [] } })]),
    )
    expect(errors.some((e) => /never appear/.test(e.message))).toBe(true)
  })

  it('rejects a visibility loop', () => {
    // A and B each shown only when the other is set: neither can ever appear, and
    // the form renders without them with no explanation.
    const errors = validateSchema(
      schema([
        field({ key: 'a', visibleWhen: { field: 'b', in: ['x'] } }),
        field({ key: 'b', visibleWhen: { field: 'a', in: ['x'] } }),
      ]),
    )
    expect(errors.some((e) => /loop/.test(e.message))).toBe(true)
  })

  it('accepts a legitimate chain', () => {
    expect(
      validateSchema(
        schema([
          field({ key: 'a' }),
          field({ key: 'b', visibleWhen: { field: 'a', in: ['x'] } }),
          field({ key: 'c', visibleWhen: { field: 'b', in: ['y'] } }),
        ]),
      ),
    ).toEqual([])
  })
})

describe('assessSchemaChange — sensitivity changes are blocked', () => {
  // The genuinely dangerous edit: publishing it would not re-encrypt what is
  // already stored, leaving some values readable that should not be, or sealed
  // under a key nothing looks for.
  const before = schema([field({ key: 'notes', sensitivity: 'plain' })])

  it('blocks plain → encrypted', () => {
    const after = schema([field({ key: 'notes', sensitivity: 'encrypted:medical' })])
    const changes = assessSchemaChange(before, after)
    expect(changes.some((c) => c.severity === 'blocked' && c.field === 'notes')).toBe(true)
    expect(canPublish(changes)).toBe(false)
  })

  it('blocks encrypted → plain', () => {
    const sealed = schema([field({ key: 'notes', sensitivity: 'encrypted:general' })])
    expect(canPublish(assessSchemaChange(sealed, before))).toBe(false)
  })

  it('blocks a change between key classes', () => {
    const general = schema([field({ key: 'notes', sensitivity: 'encrypted:general' })])
    const medical = schema([field({ key: 'notes', sensitivity: 'encrypted:medical' })])
    expect(canPublish(assessSchemaChange(general, medical))).toBe(false)
  })

  it('explains that a migration is needed', () => {
    const after = schema([field({ key: 'notes', sensitivity: 'encrypted:medical' })])
    const change = assessSchemaChange(before, after).find((c) => c.field === 'notes')
    expect(change?.message).toMatch(/migration/i)
  })
})

describe('assessSchemaChange — core fields are protected', () => {
  const before = schema([field({ key: 'severity', type: 'select', options: ['low'], core: true })])

  it('blocks removing a core field', () => {
    const changes = assessSchemaChange(before, schema([]))
    expect(changes.some((c) => c.severity === 'blocked')).toBe(true)
    expect(changes[0]?.message).toMatch(/core field/)
  })

  it('blocks changing a core field’s type', () => {
    const after = schema([field({ key: 'severity', type: 'text', core: true })])
    expect(canPublish(assessSchemaChange(before, after))).toBe(false)
  })

  it('permits removing a custom field, with a warning', () => {
    const custom = schema([field({ key: 'extra' })])
    const changes = assessSchemaChange(custom, schema([]))
    expect(canPublish(changes)).toBe(true)
    expect(changes[0]?.severity).toBe('warning')
  })
})

describe('assessSchemaChange — additive and option edits', () => {
  it('treats adding an optional field as safe', () => {
    const changes = assessSchemaChange(schema([]), schema([field({ key: 'extra' })]))
    expect(changes.every((c) => c.severity === 'safe')).toBe(true)
    expect(canPublish(changes)).toBe(true)
  })

  it('warns when adding a required field', () => {
    const changes = assessSchemaChange(schema([]), schema([field({ key: 'extra', required: true })]))
    expect(changes.some((c) => c.severity === 'warning')).toBe(true)
    expect(canPublish(changes)).toBe(true)
  })

  it('warns when making an existing field required', () => {
    const changes = assessSchemaChange(
      schema([field({ key: 'a' })]),
      schema([field({ key: 'a', required: true })]),
    )
    expect(changes.some((c) => c.severity === 'warning')).toBe(true)
  })

  it('warns when removing a select option, naming it', () => {
    const changes = assessSchemaChange(
      schema([field({ key: 's', type: 'select', options: ['a', 'b'] })]),
      schema([field({ key: 's', type: 'select', options: ['a'] })]),
    )
    expect(changes.some((c) => c.message.includes('b'))).toBe(true)
    expect(canPublish(changes)).toBe(true)
  })
})

describe('assessSchemaChange — granularity', () => {
  const base = schema([field({ key: 'a' })])

  const withGranularity = (over: Partial<ModuleSchema['granularity']>) =>
    schema([field({ key: 'a' })], { granularity: { ...base.granularity, ...over } })

  it('blocks removing a workflow stage — records there would be stranded', () => {
    const changes = assessSchemaChange(base, withGranularity({ workflow: ['reported', 'closed'] }))
    const blocked = changes.find((c) => c.field === 'granularity.workflow')
    expect(blocked?.severity).toBe('blocked')
    expect(blocked?.message).toMatch(/strand/)
    // Names the stage, so the admin knows which records to move on first.
    expect(blocked?.message).toMatch(/investigation/)
  })

  it('permits adding a workflow stage', () => {
    const changes = assessSchemaChange(
      base,
      withGranularity({ workflow: ['reported', 'investigation', 'capa', 'closed'] }),
    )
    expect(canPublish(changes)).toBe(true)
  })

  it('warns when removing a classification', () => {
    const changes = assessSchemaChange(base, withGranularity({ classifications: ['near_miss'] }))
    const change = changes.find((c) => c.field === 'granularity.classifications')
    expect(change?.severity).toBe('warning')
    expect(change?.message).toMatch(/lost_time/)
  })

  it('blocks an empty workflow or classification list', () => {
    expect(canPublish(assessSchemaChange(base, withGranularity({ workflow: [] })))).toBe(false)
    expect(canPublish(assessSchemaChange(base, withGranularity({ classifications: [] })))).toBe(
      false,
    )
  })

  it('treats an unchanged schema as publishable with nothing to report', () => {
    expect(assessSchemaChange(base, base)).toEqual([])
  })
})

describe('schemaFieldValues', () => {
  // ── Why this is tested at all ───────────────────────────────────────────────
  //
  // It is the fix for a bug that made every incident PATCH return 422: the update path
  // merged the whole stored document so it could validate the complete record, and the
  // unknown-key check then fired on `refNo`, `status`, `stageHistory` and the rest of
  // the system's own bookkeeping. Editing an incident was impossible.
  //
  // It shipped because every test covered the CREATE path, where values come from a
  // form and contain only form fields. Every module's edit path now depends on this
  // function, so it gets its own tests rather than being covered incidentally.

  const s = schema([
    field({ key: 'classification', required: true }),
    field({ key: 'severity' }),
    field({ key: 'narrative', type: 'textarea' }),
  ])

  it('keeps the schema’s fields and drops everything else', () => {
    const stored = {
      classification: 'near_miss',
      severity: 'low',
      narrative: 'A pallet fell.',
      // System bookkeeping — never the form's to send, and not schema fields.
      id: 'inc_1',
      orgId: 'org_demo',
      refNo: 'INC-BLR001-2026-004',
      status: 'investigation',
      stageHistory: [],
      createdAt: '2026-08-10T09:00:00.000Z',
      deletedAt: null,
    }

    expect(schemaFieldValues(s, stored)).toEqual({
      classification: 'near_miss',
      severity: 'low',
      narrative: 'A pallet fell.',
    })
  })

  it('leaves a missing field absent rather than setting it undefined', () => {
    // An explicit `undefined` and an absent key read the same to a required-field
    // check, but not to an unknown-key check or to `in`. Absent is the honest shape.
    const out = schemaFieldValues(s, { classification: 'near_miss' })

    expect(out).toEqual({ classification: 'near_miss' })
    expect('severity' in out).toBe(false)
  })

  it('preserves falsy values, which are answers', () => {
    // `0`, `false` and `''` are things somebody entered. Filtering on truthiness here
    // would silently drop "no lost days" and turn it into "not recorded".
    const withFalsy = schema([
      field({ key: 'lostDays', type: 'number' }),
      field({ key: 'reportable', type: 'boolean' }),
      field({ key: 'narrative', type: 'textarea' }),
    ])

    expect(schemaFieldValues(withFalsy, { lostDays: 0, reportable: false, narrative: '' })).toEqual(
      { lostDays: 0, reportable: false, narrative: '' },
    )
  })

  it('returns nothing for a record that shares no field with the schema', () => {
    expect(schemaFieldValues(s, { refNo: 'INC-1', status: 'closed' })).toEqual({})
  })

  it('produces a record the validator accepts, which is the whole point', () => {
    const stored = {
      classification: 'near_miss',
      severity: 'low',
      narrative: 'A pallet fell.',
      refNo: 'INC-BLR001-2026-004',
      status: 'investigation',
      id: 'inc_1',
    }

    // The naive merge is the counter-example: it fails on the bookkeeping.
    expect(validateAgainstSchema(s, stored).length).toBeGreaterThan(0)
    expect(validateAgainstSchema(s, schemaFieldValues(s, stored))).toEqual([])
  })
})
