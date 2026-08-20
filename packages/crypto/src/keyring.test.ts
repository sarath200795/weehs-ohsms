import { beforeAll, describe, expect, it } from 'vitest'
import {
  RECOVERY_CODE_LENGTH,
  RecoveryFailed,
  createMemberKeyPair,
  createOrgKeys,
  generateRecoveryCode,
  isPlausibleRecoveryCode,
  newKeyId,
  normaliseRecoveryCode,
  openRecoveryBundle,
  sealRecoveryBundle,
  unwrapForRecipient,
  wrapForRecipient,
  type MemberKeyPair,
  type OrgKeys,
} from './keyring'
import { openHybrid, openSymmetric, sealHybrid, sealSymmetric } from './envelope'

const ORG = 'org_acme'
const AT = { orgId: ORG, collection: 'injuries', fieldPath: 'treatment' }
const NOW = 1_755_000_000_000

let keys: OrgKeys
let admin: MemberKeyPair
let siteAdmin: MemberKeyPair
let outsider: MemberKeyPair

beforeAll(async () => {
  keys = await createOrgKeys(NOW)
  ;[admin, siteAdmin, outsider] = await Promise.all([
    createMemberKeyPair(),
    createMemberKeyPair(),
    createMemberKeyPair(),
  ])
})

describe('org key material', () => {
  it('creates a symmetric general key and a medical pair', async () => {
    expect(keys.generalDek).toBeDefined()
    expect(keys.medicalPublicJwk.kty).toBe('EC')
    expect(keys.medicalPrivateJwk.d).toBeTypeOf('string')
  })

  it('mints a dated, unique key id so rotation can be lazy', () => {
    const a = newKeyId(NOW)
    const b = newKeyId(NOW)
    expect(a).toMatch(/^k_\d{8}_[a-z0-9]{6}$/)
    expect(a).not.toBe(b)
  })
})

describe('a member granted only general cannot read clinical fields', () => {
  // The boundary the whole design exists for, exercised through the keyring rather
  // than the primitives: a Site Admin receives what they need to FILE an injury
  // report and nothing that could open one.

  it('receives a general wrap and no medical wrap at all', async () => {
    const wraps = await wrapForRecipient(ORG, keys, 'u_site', siteAdmin.publicJwk, ['general'])
    expect(wraps.map((w) => w.kind)).toEqual(['general'])
  })

  it('can seal a clinical field with the public key alone', async () => {
    // Writers hold nothing secret. This is what makes filing possible without reading.
    const sealed = await sealHybrid('Paracetamol 500mg', keys.medicalPublicJwk, keys.keyId, AT)
    expect(sealed).not.toContain('Paracetamol')
  })

  it('cannot open what it just sealed', async () => {
    const sealed = await sealHybrid('Paracetamol 500mg', keys.medicalPublicJwk, keys.keyId, AT)
    const wraps = await wrapForRecipient(ORG, keys, 'u_site', siteAdmin.publicJwk, ['general'])
    const opened = await unwrapForRecipient(ORG, wraps, siteAdmin.privateJwk, keys.keyId)

    expect(opened.generalDek).not.toBeNull()
    // No medical private key, so there is nothing to attempt a decryption with.
    expect(opened.medicalPrivateJwk).toBeNull()
    await expect(openHybrid(sealed, siteAdmin.privateJwk, AT)).rejects.toThrow()
  })
})

describe('a member granted medical can read clinical fields', () => {
  it('receives both wraps and opens a sealed value', async () => {
    const wraps = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, [
      'general',
      'medical',
    ])
    expect(wraps.map((w) => w.kind).sort()).toEqual(['general', 'medicalPrivate'])

    const opened = await unwrapForRecipient(ORG, wraps, admin.privateJwk, keys.keyId)
    expect(opened.generalDek).not.toBeNull()
    expect(opened.medicalPrivateJwk).not.toBeNull()

    const sealed = await sealHybrid('Sutured laceration', keys.medicalPublicJwk, keys.keyId, AT)
    expect(await openHybrid(sealed, opened.medicalPrivateJwk!, AT)).toBe('Sutured laceration')
  })

  it('the unwrapped general key opens general values', async () => {
    const wraps = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, ['general'])
    const opened = await unwrapForRecipient(ORG, wraps, admin.privateJwk, keys.keyId)

    const sealed = await sealSymmetric('narrative text', keys.generalDek, keys.keyId, AT)
    expect(await openSymmetric(sealed, opened.generalDek!, AT)).toBe('narrative text')
  })
})

describe('wraps are addressed, and cannot be repurposed', () => {
  it('someone else’s wrap opens nothing', async () => {
    const wraps = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, [
      'general',
      'medical',
    ])
    const stolen = await unwrapForRecipient(ORG, wraps, outsider.privateJwk, keys.keyId)

    expect(stolen.generalDek).toBeNull()
    expect(stolen.medicalPrivateJwk).toBeNull()
  })

  it('a general wrap cannot be presented as a medical one', async () => {
    // The AAD names what a wrap contains, so relabelling it fails rather than handing
    // the recipient the wrong key and silently working.
    const [generalWrap] = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, [
      'general',
    ])
    const relabelled = { ...generalWrap!, kind: 'medicalPrivate' as const }

    const opened = await unwrapForRecipient(ORG, [relabelled], admin.privateJwk, keys.keyId)
    expect(opened.medicalPrivateJwk).toBeNull()
  })

  it('a wrap from another org does not open', async () => {
    const wraps = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, ['general'])
    const opened = await unwrapForRecipient('org_other', wraps, admin.privateJwk, keys.keyId)
    expect(opened.generalDek).toBeNull()
  })

  it('wraps from a different generation are skipped, not fatal', async () => {
    // After a rotation a member legitimately holds several generations. One they can no
    // longer open must not prevent them using the ones they can.
    const older = await createOrgKeys(NOW - 86_400_000)
    const oldWraps = await wrapForRecipient(ORG, older, 'u_admin', admin.publicJwk, ['general'])
    const newWraps = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, ['general'])

    const opened = await unwrapForRecipient(
      ORG,
      [...oldWraps, ...newWraps],
      admin.privateJwk,
      keys.keyId,
    )
    expect(opened.generalDek).not.toBeNull()
  })

  it('asking for a generation nobody wrapped yields nothing rather than throwing', async () => {
    const wraps = await wrapForRecipient(ORG, keys, 'u_admin', admin.publicJwk, ['general'])
    const opened = await unwrapForRecipient(ORG, wraps, admin.privateJwk, 'k_19700101_zzzzzz')
    expect(opened.generalDek).toBeNull()
  })
})

describe('recovery codes are built to be transcribed from paper', () => {
  it('is grouped and of the expected length', () => {
    const code = generateRecoveryCode()
    expect(code).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){5}$/)
    expect(normaliseRecoveryCode(code)).toHaveLength(RECOVERY_CODE_LENGTH)
  })

  it('excludes the characters people confuse under pressure', () => {
    // 0/O, 1/I/L and 5/S. A mistyped recovery code is indistinguishable from a wrong
    // one, and this is read off a sheet at the worst possible moment.
    for (let i = 0; i < 40; i += 1) {
      expect(generateRecoveryCode()).not.toMatch(/[01ILOS]/)
    }
  })

  it('is different every time', () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateRecoveryCode()))
    expect(codes.size).toBe(200)
  })

  it('accepts a code however it was typed', () => {
    const code = generateRecoveryCode()
    const messy = `  ${code.toLowerCase().replace(/-/g, ' ')} `
    expect(normaliseRecoveryCode(messy)).toBe(normaliseRecoveryCode(code))
  })

  it('recognises an implausible code without needing the bundle', () => {
    expect(isPlausibleRecoveryCode(generateRecoveryCode())).toBe(true)
    expect(isPlausibleRecoveryCode('too-short')).toBe(false)
    // Contains excluded characters, so it cannot be one of ours.
    expect(isPlausibleRecoveryCode('OOOOO-11111-OOOOO-11111-OOOOO-11111')).toBe(false)
  })
})

describe('recovery restores everything, or nothing', () => {
  it('the code alone recovers the org’s keys', async () => {
    const code = generateRecoveryCode()
    const bundle = await sealRecoveryBundle(ORG, keys, code)
    const restored = await openRecoveryBundle(ORG, bundle, code)

    // The restored medical private key opens a value sealed to the original public key —
    // which is the only proof that matters.
    const sealed = await sealHybrid('clinical detail', keys.medicalPublicJwk, keys.keyId, AT)
    expect(await openHybrid(sealed, restored.medicalPrivateJwk, AT)).toBe('clinical detail')

    const general = await sealSymmetric('narrative', keys.generalDek, keys.keyId, AT)
    expect(await openSymmetric(general, restored.generalDek, AT)).toBe('narrative')
  })

  it('tolerates the code being typed in any case or spacing', async () => {
    const code = generateRecoveryCode()
    const bundle = await sealRecoveryBundle(ORG, keys, code)
    const restored = await openRecoveryBundle(ORG, bundle, code.toLowerCase().replace(/-/g, ' '))
    expect(restored.keyId).toBe(keys.keyId)
  })

  it('refuses a wrong code with an actionable message', async () => {
    const bundle = await sealRecoveryBundle(ORG, keys, generateRecoveryCode())
    await expect(openRecoveryBundle(ORG, bundle, generateRecoveryCode())).rejects.toThrow(
      RecoveryFailed,
    )
  })

  it('refuses a bundle presented as another org’s', async () => {
    // The AAD binds the bundle to its org, so one customer's bundle plus their code
    // cannot be used against another's records.
    const code = generateRecoveryCode()
    const bundle = await sealRecoveryBundle(ORG, keys, code)
    await expect(openRecoveryBundle('org_other', bundle, code)).rejects.toThrow(RecoveryFailed)
  })

  it('refuses a bundle whose key id was altered', async () => {
    const code = generateRecoveryCode()
    const bundle = await sealRecoveryBundle(ORG, keys, code)
    await expect(
      openRecoveryBundle(ORG, { ...bundle, keyId: 'k_19700101_aaaaaa' }, code),
    ).rejects.toThrow(RecoveryFailed)
  })

  it('does not leak the keys into the stored bundle', async () => {
    const code = generateRecoveryCode()
    const bundle = await sealRecoveryBundle(ORG, keys, code)
    const serialised = JSON.stringify(bundle)

    expect(serialised).not.toContain(keys.medicalPrivateJwk.d as string)
    expect(serialised).not.toContain(code)
  })
})
