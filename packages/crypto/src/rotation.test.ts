import { beforeAll, describe, expect, it } from 'vitest'
import {
  generationsIn,
  keyIdOf,
  openAcrossGenerations,
  resealDoc,
  rotateOrgKeys,
  scanGenerations,
} from './rotation'
import { createOrgKeys, type OrgKeys } from './keyring'
import { openDoc, sealDoc, type SealKeys, type SealedField } from './seal'
import { sealSymmetric } from './envelope'

const ORG = 'org_acme'
const CTX = { orgId: ORG, collection: 'injuries' }
const NOW = 1_755_000_000_000

const FIELDS: readonly SealedField[] = [
  { path: 'narrative', keyClass: 'general' },
  { path: 'treatment', keyClass: 'medical' },
  { path: 'bodyParts', keyClass: 'medical' },
  { path: 'capa[].owner', keyClass: 'general' },
]

/** Everything a session holds for one generation: both classes, read and write. */
const fullKeys = (keys: OrgKeys): SealKeys => ({
  keyId: keys.keyId,
  generalDek: keys.generalDek,
  medicalPublicJwk: keys.medicalPublicJwk,
  medicalPrivateJwk: keys.medicalPrivateJwk,
})

/** What an operator who is entitled to the general class only actually holds. */
const generalOnly = (keys: OrgKeys): SealKeys => ({
  keyId: keys.keyId,
  generalDek: keys.generalDek,
  medicalPublicJwk: keys.medicalPublicJwk,
  medicalPrivateJwk: null,
})

const record = () => ({
  ref: 'INJ-2026-004',
  narrative: 'Slipped on the ramp by bay 3.',
  treatment: 'Two sutures, tetanus booster given.',
  bodyParts: ['left forearm', 'left palm'],
  capa: [{ owner: 'j.okafor@example.com' }, { owner: 'a.wu@example.com' }],
})

let gen1: OrgKeys
let gen2: OrgKeys

beforeAll(async () => {
  gen1 = await createOrgKeys(NOW)
  gen2 = await rotateOrgKeys(gen1.keyId, NOW + 86_400_000)
})

describe('rotateOrgKeys', () => {
  it('produces material unrelated to the outgoing generation', async () => {
    expect(gen2.keyId).not.toBe(gen1.keyId)
    // A new medical pair, not the old one re-exported: the departing member's cached copy
    // of the old private key must not open anything written from here on.
    expect(gen2.medicalPublicJwk.x).not.toBe(gen1.medicalPublicJwk.x)
  })

  it('never returns the previous key id', async () => {
    // Forced collision: createOrgKeys is asked for an id that already exists, and the
    // caller must not receive it. A reused id would make historical records look current.
    const collision = await rotateOrgKeys(gen1.keyId, NOW)
    expect(collision.keyId).not.toBe(gen1.keyId)
  })

  it('stamps the new generation onto values sealed after it', async () => {
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen2), CTX)
    expect(keyIdOf(sealed['narrative'])).toBe(gen2.keyId)
  })
})

describe('keyIdOf', () => {
  it('reads the generation out of a sealed value with no key at all', async () => {
    const sealed = await sealSymmetric('x', gen1.generalDek, gen1.keyId, {
      orgId: ORG,
      collection: 'incidents',
      fieldPath: 'narrative',
    })

    expect(keyIdOf(sealed)).toBe(gen1.keyId)
  })

  it('returns null for plaintext, numbers, null and nonsense', () => {
    expect(keyIdOf('Slipped on the ramp')).toBeNull()
    expect(keyIdOf(42)).toBeNull()
    expect(keyIdOf(null)).toBeNull()
    expect(keyIdOf(undefined)).toBeNull()
  })

  it('returns null for a corrupt envelope rather than throwing', () => {
    // One damaged document must not abort a progress sweep over ten thousand others.
    expect(keyIdOf('enc:v1:not-base64-json!!')).toBeNull()
    expect(keyIdOf('enc:v1:')).toBeNull()
  })
})

describe('scanGenerations', () => {
  it('finds every generation nested anywhere in a document', async () => {
    const doc = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    // One field dragged forward by hand, to model a half-migrated record.
    doc['narrative'] = await sealSymmetric('moved', gen2.generalDek, gen2.keyId, {
      orgId: ORG,
      collection: 'injuries',
      fieldPath: 'narrative',
    })

    expect([...scanGenerations(doc)].sort()).toEqual([gen1.keyId, gen2.keyId].sort())
  })

  it('needs no schema — it finds a sealed field the policy no longer names', async () => {
    // The reason counting is schema-free: a field dropped from the schema would otherwise
    // stop being counted, and the retired key would be reported destroyable while a record
    // still depended on it.
    const doc = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    expect([...scanGenerations({ leftover: doc['narrative'] })]).toEqual([gen1.keyId])
  })

  it('does not walk into objects with a prototype of their own', () => {
    // A stored document holds Timestamps. Recursing into one walks platform internals and
    // finds nothing.
    expect([...scanGenerations({ at: new Date(NOW), n: 3 })]).toEqual([])
  })

  it('reports nothing for a document with no sealed values', () => {
    expect([...scanGenerations(record())]).toEqual([])
  })
})

describe('generationsIn', () => {
  it('reports the single generation of a freshly sealed document', async () => {
    const doc = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    expect(generationsIn(doc, FIELDS)).toEqual([gen1.keyId])
  })

  it('reports nothing when nothing is sealed', () => {
    expect(generationsIn(record(), FIELDS)).toEqual([])
  })
})

describe('resealDoc', () => {
  it('moves every field onto the new generation and keeps the values identical', async () => {
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)

    const result = await resealDoc(
      sealed,
      FIELDS,
      [fullKeys(gen1), fullKeys(gen2)],
      fullKeys(gen2),
      CTX,
    )

    expect(result.changed).toBe(true)
    expect(result.carried).toEqual([])
    expect(result.staleKeyIds).toEqual([])
    expect(generationsIn(result.doc, FIELDS)).toEqual([gen2.keyId])

    // The point of the whole exercise: the new generation opens the same values.
    const opened = await openDoc(result.doc, FIELDS, fullKeys(gen2), CTX)
    expect(opened.withheld).toEqual([])
    expect(opened.doc).toEqual(original)
  })

  it('leaves the retired generation unable to open what has moved', async () => {
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    const result = await resealDoc(sealed, FIELDS, [fullKeys(gen1)], fullKeys(gen2), CTX)

    const stillOld = await openDoc(result.doc, FIELDS, fullKeys(gen1), CTX)
    // Everything sealed is withheld from the old generation. This is the property that
    // makes rotation worth doing: a cached copy of gen1 no longer reads these records.
    expect([...stillOld.withheld].sort()).toEqual(
      ['narrative', 'treatment', 'bodyParts', 'capa[].owner'].sort(),
    )
  })

  it('is idempotent — a second pass moves nothing and reports no change', async () => {
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    const once = await resealDoc(sealed, FIELDS, [fullKeys(gen1)], fullKeys(gen2), CTX)
    const twice = await resealDoc(once.doc, FIELDS, [fullKeys(gen1)], fullKeys(gen2), CTX)

    expect(twice.changed).toBe(false)
    expect(twice.resealed).toEqual([])
    // `changed: false` is what lets a batch worker skip the write rather than churn every
    // document on every sweep.
  })

  it('CARRIES a field it cannot open instead of dropping it', async () => {
    // The failure this guards: an operator without the medical key sweeping injury records.
    // openDoc would delete the clinical fields and the write-back would redact the record
    // permanently.
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)

    const result = await resealDoc(
      sealed,
      FIELDS,
      [generalOnly(gen1)],
      generalOnly(gen2),
      CTX,
    )

    expect(result.changed).toBe(true)
    expect([...result.resealed].sort()).toEqual(['capa[].owner', 'narrative'])
    expect([...result.carried].sort()).toEqual(['bodyParts', 'treatment'])
    expect(result.staleKeyIds).toEqual([gen1.keyId])

    // Byte-identical, not re-sealed, not removed.
    expect(result.doc['treatment']).toBe(sealed['treatment'])
    expect(result.doc['bodyParts']).toBe(sealed['bodyParts'])

    // And still openable by somebody who does hold the old medical key.
    const opened = await openAcrossGenerations(
      result.doc,
      FIELDS,
      [fullKeys(gen1), fullKeys(gen2)],
      CTX,
    )
    expect(opened.withheld).toEqual([])
    expect(opened.doc).toEqual(original)
  })

  it('reports the stale generation so the old key is not destroyed underneath it', async () => {
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    const result = await resealDoc(sealed, FIELDS, [generalOnly(gen1)], generalOnly(gen2), CTX)

    // A sweep that ends with staleKeyIds non-empty has NOT finished, however many documents
    // it touched. This is the number that decides whether the retired key can go.
    expect(result.staleKeyIds).toContain(gen1.keyId)
  })

  it('carries a field whose generation it holds no keys for at all', async () => {
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    // Target only. gen1 is not offered, so nothing can be opened.
    const result = await resealDoc(sealed, FIELDS, [fullKeys(gen2)], fullKeys(gen2), CTX)

    expect(result.changed).toBe(false)
    expect([...result.carried].sort()).toEqual(
      ['bodyParts', 'capa[].owner', 'narrative', 'treatment'].sort(),
    )
    expect(result.doc).toEqual(sealed)
  })

  it('leaves plaintext fields alone rather than sealing them', async () => {
    // Sealing an unsealed field here would be a policy change smuggled into a migration.
    const plain = record()
    const result = await resealDoc(plain, FIELDS, [fullKeys(gen1)], fullKeys(gen2), CTX)

    expect(result.changed).toBe(false)
    expect(result.doc).toEqual(plain)
  })

  it('re-seals array elements without disturbing their order', async () => {
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)
    const result = await resealDoc(sealed, FIELDS, [fullKeys(gen1)], fullKeys(gen2), CTX)

    const opened = await openDoc(result.doc, FIELDS, fullKeys(gen2), CTX)
    expect(opened.doc['capa']).toEqual(original.capa)
  })

  it('preserves the type of a non-string value across the rotation', async () => {
    // bodyParts is an array. sealDoc encodes it with a `json:` marker; re-sealing the
    // decoded value instead of the marked string would change `json:5` into `json:"5"`.
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)
    const result = await resealDoc(sealed, FIELDS, [fullKeys(gen1)], fullKeys(gen2), CTX)
    const opened = await openDoc(result.doc, FIELDS, fullKeys(gen2), CTX)

    expect(opened.doc['bodyParts']).toEqual(original.bodyParts)
    expect(Array.isArray(opened.doc['bodyParts'])).toBe(true)
  })

  it('does not move a value to a target generation whose class it lacks', async () => {
    // Target holds no medical public key, so the medical fields have nowhere to go. They
    // stay where they are rather than being written back in the clear.
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    const target: SealKeys = {
      keyId: gen2.keyId,
      generalDek: gen2.generalDek,
      medicalPublicJwk: null,
      medicalPrivateJwk: null,
    }

    const result = await resealDoc(sealed, FIELDS, [fullKeys(gen1)], target, CTX)
    expect([...result.carried].sort()).toEqual(['bodyParts', 'treatment'])
    expect(result.doc['treatment']).toBe(sealed['treatment'])
  })
})

describe('openAcrossGenerations', () => {
  it('reads a record left entirely on the retired generation', async () => {
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)

    const opened = await openAcrossGenerations(
      sealed,
      FIELDS,
      [fullKeys(gen2), fullKeys(gen1)],
      CTX,
    )

    expect(opened.withheld).toEqual([])
    expect(opened.doc).toEqual(original)
  })

  it('reads a half-migrated record, choosing the generation per field', async () => {
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)
    const half = await resealDoc(sealed, FIELDS, [generalOnly(gen1)], generalOnly(gen2), CTX)

    const opened = await openAcrossGenerations(
      half.doc,
      FIELDS,
      [fullKeys(gen2), fullKeys(gen1)],
      CTX,
    )

    expect(opened.withheld).toEqual([])
    expect(opened.doc).toEqual(original)
  })

  it('withholds — and does not throw for — a generation the session does not hold', async () => {
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    const opened = await openAcrossGenerations(sealed, FIELDS, [fullKeys(gen2)], CTX)

    expect([...opened.withheld].sort()).toEqual(
      ['bodyParts', 'capa[].owner', 'narrative', 'treatment'].sort(),
    )
    // Removed rather than nulled, so `(doc.bodyParts ?? []).map(...)` still works.
    expect('narrative' in opened.doc).toBe(false)
  })

  it('withholds only the class a reader lacks', async () => {
    const original = record()
    const sealed = await sealDoc(original, FIELDS, fullKeys(gen1), CTX)

    const opened = await openAcrossGenerations(sealed, FIELDS, [generalOnly(gen1)], CTX)

    expect([...opened.withheld].sort()).toEqual(['bodyParts', 'treatment'])
    expect(opened.doc['narrative']).toBe(original.narrative)
  })

  it('leaves plaintext fields untouched', async () => {
    const plain = record()
    const opened = await openAcrossGenerations(plain, FIELDS, [fullKeys(gen1)], CTX)

    expect(opened.withheld).toEqual([])
    expect(opened.doc).toEqual(plain)
  })

  it('refuses a value moved to a different field, exactly as openDoc does', async () => {
    // AAD binds the field path, so a clinical note pasted into the narrative field does not
    // open — and it is reported as withheld rather than as a distinguishable error.
    const sealed = await sealDoc(record(), FIELDS, fullKeys(gen1), CTX)
    const moved = { ...sealed, narrative: sealed['capa'] }

    const opened = await openAcrossGenerations(
      { ...moved, narrative: (sealed['treatment'] as string) },
      FIELDS,
      [fullKeys(gen1)],
      CTX,
    )

    expect(opened.withheld).toContain('narrative')
  })
})

