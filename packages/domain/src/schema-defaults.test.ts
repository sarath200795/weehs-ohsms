import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEMAS, defaultSchemaFor } from './schema-defaults'
import { EQUIPMENT_STATUSES } from './equipment'
import { keyClassesUsed, orderedFields, validateSchema, visibleFields } from './schema'

describe('every shipped schema is internally coherent', () => {
  // These are executed by the form renderer and the validator. A duplicate key or a
  // dangling visibility condition produces a form that cannot be filled in rather
  // than an error message, so it has to be caught here.
  for (const [id, schema] of Object.entries(DEFAULT_SCHEMAS)) {
    it(`${id} passes validateSchema`, () => {
      expect(validateSchema(schema)).toEqual([])
    })

    it(`${id} has a stable field order`, () => {
      const keys = orderedFields(schema).map((f) => f.key)
      expect(new Set(keys).size).toBe(keys.length)
    })

    it(`${id} declares an SLA only for real workflow stages`, () => {
      for (const stage of Object.keys(schema.granularity.slaDays)) {
        expect(schema.granularity.workflow).toContain(stage)
      }
    })
  }
})

describe('the plaintext/encrypted split keeps analytics possible', () => {
  it('leaves incident classification, severity and date queryable', () => {
    const byKey = new Map(DEFAULT_SCHEMAS.incidents!.fields.map((f) => [f.key, f]))
    for (const key of ['classification', 'severity', 'occurredAt', 'siteId']) {
      expect(byKey.get(key)?.sensitivity, key).toBe('plain')
    }
  })

  it('seals the incident narrative and probable cause', () => {
    const byKey = new Map(DEFAULT_SCHEMAS.incidents!.fields.map((f) => [f.key, f]))
    expect(byKey.get('narrative')?.sensitivity).toBe('encrypted:general')
    expect(byKey.get('probableCause')?.sensitivity).toBe('encrypted:general')
  })

  it('seals injured-person identity and clinical detail under the medical key', () => {
    const byKey = new Map(DEFAULT_SCHEMAS.injuries!.fields.map((f) => [f.key, f]))
    for (const key of ['personName', 'bodyPartDetail', 'treatment', 'medication']) {
      expect(byKey.get(key)?.sensitivity, key).toBe('encrypted:medical')
    }
  })

  it('keeps the coarse body-part category and lost days plain, so LTIFR works', () => {
    // Charting "left ring finger" is not what a safety dashboard needs, and keeping
    // it plain would leak more than it informs.
    const byKey = new Map(DEFAULT_SCHEMAS.injuries!.fields.map((f) => [f.key, f]))
    expect(byKey.get('bodyPartCategory')?.sensitivity).toBe('plain')
    expect(byKey.get('lostDays')?.sensitivity).toBe('plain')
  })

  it('reports the key classes each module actually needs', () => {
    expect(keyClassesUsed(DEFAULT_SCHEMAS.incidents!)).toEqual(['general'])
    expect(keyClassesUsed(DEFAULT_SCHEMAS.injuries!)).toEqual(['medical'])
    expect(keyClassesUsed(DEFAULT_SCHEMAS.equipment!)).toEqual([])
  })
})

describe('conditional fields behave as configured', () => {
  it('shows extinguisher fields only for extinguishers', () => {
    const s = DEFAULT_SCHEMAS.equipment!
    const forExtinguisher = visibleFields(s, { kind: 'Fire Extinguisher' }).map((f) => f.key)
    const forAed = visibleFields(s, { kind: 'AED' }).map((f) => f.key)

    expect(forExtinguisher).toContain('dateOfNextHPT')
    expect(forExtinguisher).toContain('capacity')
    expect(forAed).not.toContain('dateOfNextHPT')
    expect(forAed).toContain('dateOfNextService')
  })

  it('shows the investigation method only where an investigation is warranted', () => {
    const s = DEFAULT_SCHEMAS.incidents!
    expect(visibleFields(s, { classification: 'near_miss' }).map((f) => f.key)).not.toContain(
      'rcaMethod',
    )
    expect(visibleFields(s, { classification: 'lost_time' }).map((f) => f.key)).toContain(
      'rcaMethod',
    )
  })
})

describe('core fields', () => {
  it('marks every shipped field as core, so none can be deleted by an org', () => {
    for (const [id, schema] of Object.entries(DEFAULT_SCHEMAS)) {
      for (const field of schema.fields) {
        expect(field.core, `${id}.${field.key}`).toBe(true)
      }
    }
  })
})

describe('defaultSchemaFor', () => {
  it('returns a schema for a known module', () => {
    expect(defaultSchemaFor('incidents')?.moduleId).toBe('incidents')
  })
  it('returns null for an unknown one rather than an empty schema', () => {
    expect(defaultSchemaFor('nope')).toBeNull()
  })
})

describe('a schema\u2019s declared workflow must match the statuses its module uses', () => {
  // The defect this catches: the equipment schema once declared
  // ['active','defect_reported','in_service','retired'] while the module used
  // ['active','to_be_refilled','in_process_refilling','closed'] \u2014 disjoint sets, so
  // refuseTransition would have reported every real asset as sitting in an unknown
  // stage. A schema that describes stages the code does not have is a schema that
  // lies to the workflow engine.
  it('equipment', () => {
    expect([...DEFAULT_SCHEMAS.equipment!.granularity.workflow].sort()).toEqual(
      [...EQUIPMENT_STATUSES].sort(),
    )
  })

  it('every SLA names a status that exists', () => {
    for (const [id, schema] of Object.entries(DEFAULT_SCHEMAS)) {
      for (const stage of Object.keys(schema.granularity.slaDays)) {
        expect(schema.granularity.workflow, `${id}.slaDays.${stage}`).toContain(stage)
      }
    }
  })
})
