// ─────────────────────────────────────────────────────────────────────────────
// Publishing a module schema, against the emulator.
//
// The review step is verified through the real editor UI; what is covered here is
// the write itself — version monotonicity, that a blocked assessment is refused
// server-side even if a caller skips the review, and that reset falls back to the
// shipped default without touching records.
//
// Mirrors apps/web/src/server/schemas.ts rather than importing it, because that
// module is `server-only` and pulls in Next's request context. The DOMAIN functions
// it calls are the real ones, which is what these tests are about.
// ─────────────────────────────────────────────────────────────────────────────

import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_SCHEMAS,
  assessSchemaChange,
  canPublish,
  defaultSchemaFor,
  validateSchema,
  type FieldDefinition,
  type ModuleSchema,
} from '@weehs/domain'

const ORG = 'org_schema_test'
const PROJECT = 'demo-weehs-rules'
const ACTOR = 'u_admin'

let app: App
let db: Firestore

beforeAll(() => {
  process.env['FIRESTORE_EMULATOR_HOST'] ??= '127.0.0.1:8080'
  app = initializeApp({ projectId: PROJECT }, `schema-test-${Date.now()}`)
  db = getFirestore(app)
})
afterAll(async () => {
  await deleteApp(app)
})
afterEach(async () => {
  const snap = await db.collection(`organizations/${ORG}/moduleSchemas`).get()
  if (snap.empty) return
  const batch = db.batch()
  snap.docs.forEach((d) => batch.delete(d.ref))
  await batch.commit()
})

const ref = (moduleId: string) => db.doc(`organizations/${ORG}/moduleSchemas/${moduleId}`)

async function stored(moduleId: string): Promise<ModuleSchema | null> {
  const snap = await ref(moduleId).get()
  if (!snap.exists) return null
  const data = snap.data() as ModuleSchema & { deletedAt: string | null }
  return data.deletedAt ? null : data
}

/** The schema in force: the org's override, else the shipped default. */
async function inForce(moduleId: string): Promise<ModuleSchema | null> {
  return (await stored(moduleId)) ?? defaultSchemaFor(moduleId)
}

interface PublishResult {
  ok: boolean
  version?: number
  blocked?: string[]
}

/** Mirrors publishSchema in apps/web/src/server/schemas.ts. */
async function publish(next: ModuleSchema): Promise<PublishResult> {
  const structural = validateSchema(next)
  const current = await inForce(next.moduleId)
  const changes = current ? assessSchemaChange(current, next) : []

  if (structural.length > 0 || !canPublish(changes)) {
    return {
      ok: false,
      blocked: [
        ...structural.map((e) => e.field),
        ...changes.filter((c) => c.severity === 'blocked').map((c) => c.field),
      ],
    }
  }

  const version = (current?.version ?? 0) + 1
  await ref(next.moduleId).set({
    ...next,
    orgId: ORG,
    version,
    updatedAt: '2026-08-17T00:00:00.000Z',
    updatedBy: ACTOR,
    deletedAt: null,
  })
  return { ok: true, version }
}

async function reset(moduleId: string): Promise<void> {
  await ref(moduleId).set({ deletedAt: '2026-08-17T00:00:00.000Z' }, { merge: true })
}

/**
 * A mutable view of a type whose properties are all `readonly`.
 *
 * ModuleSchema is readonly throughout, which is right for the real code — a schema in
 * force must not be edited in place. These cases build a CANDIDATE schema by mutating a
 * fresh deep clone, which is a different thing, so they need a type that permits it.
 * Casting each assignment away individually would have hidden the distinction.
 *
 * Shallow on purpose: these cases REPLACE whole properties (`next.fields = [...]`,
 * `next.version = 1`) and never edit a field object in place, so the element types stay
 * readonly and a case that tried to mutate one would still be caught.
 */
type Writable<T> = { -readonly [K in keyof T]: T[K] }

// Deep clone per call, so mutating the result cannot reach the shipped defaults.
const base = (): Writable<ModuleSchema> =>
  JSON.parse(JSON.stringify(DEFAULT_SCHEMAS.incidents)) as Writable<ModuleSchema>

const customField = (over: Partial<FieldDefinition> = {}): FieldDefinition => ({
  key: 'contractorRef',
  label: 'Contractor reference',
  type: 'text',
  required: false,
  sensitivity: 'plain',
  order: 999,
  core: false,
  ...over,
})

describe('publishing a safe change', () => {
  it('writes it and increments the version from the default', async () => {
    const next = base()
    next.fields = [...next.fields, customField()]

    const result = await publish(next)
    expect(result.ok).toBe(true)
    // The shipped default is v1, so the first override is v2.
    expect(result.version).toBe(2)

    const saved = await stored('incidents')
    expect(saved?.version).toBe(2)
    expect(saved?.fields.some((f) => f.key === 'contractorRef')).toBe(true)
    expect(saved?.updatedBy).toBe(ACTOR)
  })

  it('increments monotonically across successive publishes', async () => {
    const first = base()
    first.fields = [...first.fields, customField()]
    expect((await publish(first)).version).toBe(2)

    const second = base()
    second.fields = [...second.fields, customField(), customField({ key: 'extra2', label: 'Extra 2' })]
    expect((await publish(second)).version).toBe(3)

    // A stale client claiming an old version cannot roll the schema backwards:
    // the version is derived from what is in force, never taken from the caller.
    const stale = base()
    stale.version = 1
    stale.fields = [...stale.fields, customField()]
    expect((await publish(stale)).version).toBe(4)
  })
})

describe('blocked changes are refused server-side', () => {
  // Each of these is refused even though the caller skipped the review step —
  // publishSchema re-runs the assessment rather than trusting that review happened.

  it('refuses a sensitivity flip on an existing field', async () => {
    const next = base()
    next.fields = next.fields.map((f) =>
      f.key === 'locationDetail' ? { ...f, sensitivity: 'encrypted:medical' as const } : f,
    )
    const result = await publish(next)
    expect(result.ok).toBe(false)
    expect(result.blocked).toContain('locationDetail')
    expect(await stored('incidents')).toBeNull()
  })

  it('refuses removing a core field', async () => {
    const next = base()
    next.fields = next.fields.filter((f) => f.key !== 'severity')
    const result = await publish(next)
    expect(result.ok).toBe(false)
    expect(result.blocked).toContain('severity')
  })

  it('refuses retyping a core field', async () => {
    const next = base()
    next.fields = next.fields.map((f) =>
      f.key === 'severity' ? { ...f, type: 'text' as const } : f,
    )
    expect((await publish(next)).ok).toBe(false)
  })

  it('refuses removing a workflow stage', async () => {
    const next = base()
    next.granularity = {
      ...next.granularity,
      workflow: next.granularity.workflow.filter((s) => s !== 'investigation'),
    }
    const result = await publish(next)
    expect(result.ok).toBe(false)
    expect(result.blocked).toContain('granularity.workflow')
  })

  it('refuses a visibility loop', async () => {
    const next = base()
    next.fields = [
      ...next.fields,
      customField({ key: 'loopA', label: 'A', visibleWhen: { field: 'loopB', in: ['x'] } }),
      customField({ key: 'loopB', label: 'B', visibleWhen: { field: 'loopA', in: ['x'] } }),
    ]
    expect((await publish(next)).ok).toBe(false)
  })

  it('refuses a duplicate field key', async () => {
    const next = base()
    next.fields = [...next.fields, customField(), customField()]
    expect((await publish(next)).ok).toBe(false)
  })

  it('leaves nothing written when refused', async () => {
    const next = base()
    next.fields = next.fields.filter((f) => f.key !== 'severity')
    await publish(next)
    expect(await stored('incidents')).toBeNull()
  })
})

describe('reset falls back to the shipped default', () => {
  it('stops the override applying without deleting records', async () => {
    const next = base()
    next.fields = [...next.fields, customField()]
    await publish(next)
    expect((await inForce('incidents'))?.version).toBe(2)

    await reset('incidents')

    const after = await inForce('incidents')
    expect(after?.version).toBe(1)
    expect(after?.fields.some((f) => f.key === 'contractorRef')).toBe(false)
  })

  it('a later publish after reset starts from the default version again', async () => {
    const next = base()
    next.fields = [...next.fields, customField()]
    await publish(next)
    await reset('incidents')

    // In force is the v1 default again, so the next publish is v2 — not v3.
    expect((await publish(next)).version).toBe(2)
  })
})

describe('every shipped default is publishable as-is', () => {
  // A default that could not be published would mean the engine rejects its own
  // seed data — worth asserting, because the assessment rules are strict.
  for (const moduleId of Object.keys(DEFAULT_SCHEMAS)) {
    it(`${moduleId} republishes unchanged`, async () => {
      const next = JSON.parse(JSON.stringify(DEFAULT_SCHEMAS[moduleId])) as ModuleSchema
      const result = await publish(next)
      expect(result.ok, `${moduleId}: ${result.blocked?.join(', ')}`).toBe(true)
    })
  }
})
