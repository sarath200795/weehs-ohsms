import { beforeAll, describe, expect, it } from 'vitest'
import {
  DecryptionFailed,
  ENVELOPE_VERSION,
  MalformedEnvelope,
  buildAad,
  exportDataKey,
  fromBase64Url,
  generateDataKey,
  generateKeyPair,
  importDataKey,
  isHybridClass,
  isSealed,
  openHybrid,
  openSymmetric,
  sealHybrid,
  sealSymmetric,
  toBase64Url,
  type FieldLocation,
  type KeyPairJwk,
} from './envelope'

const AT: FieldLocation = {
  orgId: 'org_acme',
  collection: 'injuries',
  fieldPath: 'treatment',
}

const KID = 'key_2026_08'

let key: CryptoKey
let pair: KeyPairJwk
let otherKey: CryptoKey
let otherPair: KeyPairJwk

beforeAll(async () => {
  key = await generateDataKey()
  otherKey = await generateDataKey()
  pair = await generateKeyPair()
  otherPair = await generateKeyPair()
})

describe('symmetric round trip', () => {
  it('recovers exactly what was sealed', async () => {
    const sealed = await sealSymmetric('Sutured 3cm laceration', key, KID, AT)
    expect(await openSymmetric(sealed, key, AT)).toBe('Sutured 3cm laceration')
  })

  it('produces something that does not contain the plaintext', async () => {
    const sealed = await sealSymmetric('Ravi Kumar', key, KID, AT)
    expect(sealed).not.toContain('Ravi')
    expect(sealed).not.toContain('Kumar')
  })

  it('is recognisable as sealed', async () => {
    const sealed = await sealSymmetric('x', key, KID, AT)
    expect(isSealed(sealed)).toBe(true)
    expect(isSealed('plain text')).toBe(false)
    expect(isSealed(null)).toBe(false)
    expect(isSealed(42)).toBe(false)
  })

  it('never reuses an IV, so identical plaintexts differ', async () => {
    // A repeated IV under the same key is catastrophic for GCM — it leaks the XOR of
    // the plaintexts and can forge tags. Identical output for identical input would
    // also let anyone with read access to the store detect which records share a value.
    const a = await sealSymmetric('same', key, KID, AT)
    const b = await sealSymmetric('same', key, KID, AT)
    expect(a).not.toBe(b)
    expect(await openSymmetric(a, key, AT)).toBe(await openSymmetric(b, key, AT))
  })

  it('handles empty strings, unicode and long values', async () => {
    for (const value of ['', 'à€ ी 🩹', 'x'.repeat(20_000)]) {
      const sealed = await sealSymmetric(value, key, KID, AT)
      expect(await openSymmetric(sealed, key, AT)).toBe(value)
    }
  })

  it('carries the key id so rotation can be lazy', async () => {
    const sealed = await sealSymmetric('x', key, KID, AT)
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(sealed.slice(7))))
    expect(decoded.kid).toBe(KID)
    expect(decoded.v).toBe(ENVELOPE_VERSION)
  })
})

describe('symmetric refuses the wrong key', () => {
  it('fails with a different data key', async () => {
    const sealed = await sealSymmetric('secret', key, KID, AT)
    await expect(openSymmetric(sealed, otherKey, AT)).rejects.toThrow(DecryptionFailed)
  })

  it('does not say WHICH of key, ciphertext or location was wrong', async () => {
    // Distinguishing them is an oracle: an attacker could probe for a valid location
    // or confirm a guessed key.
    const sealed = await sealSymmetric('secret', key, KID, AT)
    const wrongKey = openSymmetric(sealed, otherKey, AT).catch((e: Error) => e.message)
    const wrongPlace = openSymmetric(sealed, key, { ...AT, fieldPath: 'medication' }).catch(
      (e: Error) => e.message,
    )
    expect(await wrongKey).toBe(await wrongPlace)
  })
})

describe('AAD binds a value to its exact location', () => {
  // The property: a sealed value cannot be relocated. Moving ciphertext to another
  // field, collection or tenant must fail rather than silently decrypt somewhere it
  // was never meant to be readable.
  it('refuses a different field', async () => {
    const sealed = await sealSymmetric('clinical note', key, KID, AT)
    await expect(
      openSymmetric(sealed, key, { ...AT, fieldPath: 'medication' }),
    ).rejects.toThrow(DecryptionFailed)
  })

  it('refuses a different collection', async () => {
    const sealed = await sealSymmetric('clinical note', key, KID, AT)
    await expect(
      openSymmetric(sealed, key, { ...AT, collection: 'incidents' }),
    ).rejects.toThrow(DecryptionFailed)
  })

  it('refuses a different tenant — a copied document does not become readable', async () => {
    const sealed = await sealSymmetric('clinical note', key, KID, AT)
    await expect(openSymmetric(sealed, key, { ...AT, orgId: 'org_other' })).rejects.toThrow(
      DecryptionFailed,
    )
  })

  it('binds the written path, not a concrete index', async () => {
    // `capa[].owner` rather than `capa[3].owner`, so reordering or deleting an entry
    // leaves the rest readable. Binding the index would make drag-to-reorder into
    // silent data loss.
    const at: FieldLocation = { ...AT, collection: 'incidents', fieldPath: 'capa[].owner' }
    const sealed = await sealSymmetric('A Kumar', key, KID, at)
    expect(await openSymmetric(sealed, key, at)).toBe('A Kumar')
    await expect(
      openSymmetric(sealed, key, { ...at, fieldPath: 'capa[3].owner' }),
    ).rejects.toThrow(DecryptionFailed)
  })

  it('cannot be confused by concatenation — two locations never share an AAD', async () => {
    // A printable delimiter would let ('a','bc') and ('ab','c') collide.
    const one = buildAad({ orgId: 'a', collection: 'bc', fieldPath: 'd' }, 'general')
    const two = buildAad({ orgId: 'ab', collection: 'c', fieldPath: 'd' }, 'general')
    expect(toBase64Url(one)).not.toBe(toBase64Url(two))
  })

  it('separates the key classes in the AAD', async () => {
    expect(toBase64Url(buildAad(AT, 'general'))).not.toBe(toBase64Url(buildAad(AT, 'medical')))
  })
})

describe('tampering is detected', () => {
  it('rejects an altered ciphertext', async () => {
    const sealed = await sealSymmetric('original', key, KID, AT)
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(sealed.slice(7))))
    const bytes = fromBase64Url(decoded.ct)
    bytes[0] = (bytes[0]! ^ 0xff) as number
    decoded.ct = toBase64Url(bytes)

    const tampered =
      'enc:v1:' + toBase64Url(new TextEncoder().encode(JSON.stringify(decoded)))
    await expect(openSymmetric(tampered, key, AT)).rejects.toThrow(DecryptionFailed)
  })

  it('rejects a swapped IV', async () => {
    const a = await sealSymmetric('first', key, KID, AT)
    const b = await sealSymmetric('second', key, KID, AT)
    const da = JSON.parse(new TextDecoder().decode(fromBase64Url(a.slice(7))))
    const db = JSON.parse(new TextDecoder().decode(fromBase64Url(b.slice(7))))
    da.iv = db.iv

    const frankenstein =
      'enc:v1:' + toBase64Url(new TextEncoder().encode(JSON.stringify(da)))
    await expect(openSymmetric(frankenstein, key, AT)).rejects.toThrow(DecryptionFailed)
  })
})

describe('malformed envelopes are rejected, not guessed at', () => {
  it('rejects plaintext', async () => {
    await expect(openSymmetric('just a string', key, AT)).rejects.toThrow(MalformedEnvelope)
  })

  it('rejects a prefix with rubbish after it', async () => {
    await expect(openSymmetric('enc:v1:!!!!', key, AT)).rejects.toThrow(MalformedEnvelope)
  })

  it('rejects a header missing required fields', async () => {
    const bad = 'enc:v1:' + toBase64Url(new TextEncoder().encode(JSON.stringify({ v: 1 })))
    await expect(openSymmetric(bad, key, AT)).rejects.toThrow(MalformedEnvelope)
  })

  it('refuses a newer envelope version rather than guessing its meaning', async () => {
    // A future format may bind different AAD; decrypting it under today's rules could
    // return the wrong plaintext for the wrong field.
    const future = {
      v: ENVELOPE_VERSION + 1,
      alg: 'AES-GCM-256',
      kc: 'general',
      kid: KID,
      iv: 'aa',
      ct: 'bb',
    }
    const sealed = 'enc:v1:' + toBase64Url(new TextEncoder().encode(JSON.stringify(future)))
    await expect(openSymmetric(sealed, key, AT)).rejects.toThrow(/newer than this build/)
  })
})

describe('hybrid: write without being able to read', () => {
  // The property that makes "a Site Admin files an injury report and cannot read it
  // back" cryptographic rather than a policy someone can widen by editing a rule.

  it('round trips for a holder of the private key', async () => {
    const sealed = await sealHybrid('Paracetamol 500mg', pair.publicKey, KID, AT)
    expect(await openHybrid(sealed, pair.privateKey, AT)).toBe('Paracetamol 500mg')
  })

  it('needs only the public key to seal', async () => {
    // The writer holds nothing secret — that is the whole point.
    await expect(sealHybrid('x', pair.publicKey, KID, AT)).resolves.toBeTypeOf('string')
  })

  it('cannot be read with the wrong private key', async () => {
    const sealed = await sealHybrid('confidential', pair.publicKey, KID, AT)
    await expect(openHybrid(sealed, otherPair.privateKey, AT)).rejects.toThrow(DecryptionFailed)
  })

  it('cannot be read with the public key it was sealed to', async () => {
    const sealed = await sealHybrid('confidential', pair.publicKey, KID, AT)
    // Passing the public half where a private one is needed must fail, not partially
    // work.
    await expect(openHybrid(sealed, pair.publicKey, AT)).rejects.toThrow()
  })

  it('uses a fresh ephemeral key per value, so identical plaintexts differ', async () => {
    const a = await sealHybrid('same', pair.publicKey, KID, AT)
    const b = await sealHybrid('same', pair.publicKey, KID, AT)
    expect(a).not.toBe(b)
  })

  it('binds AAD exactly as the symmetric class does', async () => {
    const sealed = await sealHybrid('note', pair.publicKey, KID, AT)
    await expect(
      openHybrid(sealed, pair.privateKey, { ...AT, fieldPath: 'medication' }),
    ).rejects.toThrow(DecryptionFailed)
  })

  it('rejects a hybrid envelope stripped of its wrapped key', async () => {
    const sealed = await sealHybrid('note', pair.publicKey, KID, AT)
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(sealed.slice(7))))
    delete decoded.wk
    const stripped = 'enc:v1:' + toBase64Url(new TextEncoder().encode(JSON.stringify(decoded)))
    await expect(openHybrid(stripped, pair.privateKey, AT)).rejects.toThrow(MalformedEnvelope)
  })
})

describe('the key classes cannot be confused for one another', () => {
  it('refuses to open a medical value as general', async () => {
    const sealed = await sealHybrid('clinical', pair.publicKey, KID, AT)
    await expect(openSymmetric(sealed, key, AT)).rejects.toThrow(/medical key, not general/)
  })

  it('refuses to open a general value as medical', async () => {
    const sealed = await sealSymmetric('ordinary', key, KID, AT)
    await expect(openHybrid(sealed, pair.privateKey, AT)).rejects.toThrow(/general key, not medical/)
  })

  it('declares which classes are hybrid', () => {
    expect(isHybridClass('medical')).toBe(true)
    expect(isHybridClass('general')).toBe(false)
  })
})

describe('key export and import', () => {
  it('round trips a data key through its raw form', async () => {
    const raw = await exportDataKey(key)
    const reimported = await importDataKey(raw)
    const sealed = await sealSymmetric('portable', key, KID, AT)
    expect(await openSymmetric(sealed, reimported, AT)).toBe('portable')
  })

  it('produces a url-safe export', async () => {
    expect(await exportDataKey(key)).not.toMatch(/[+/=]/)
  })
})

describe('base64url helpers', () => {
  it('round trips arbitrary bytes', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(257))
    expect([...fromBase64Url(toBase64Url(bytes))]).toEqual([...bytes])
  })

  it('emits nothing that needs escaping in a URL or JSON', () => {
    const bytes = new Uint8Array([251, 255, 254, 0, 62, 63])
    expect(toBase64Url(bytes)).not.toMatch(/[+/=]/)
  })
})
