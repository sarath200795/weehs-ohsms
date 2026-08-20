import { describe, expect, it } from 'vitest'
import { SEALED_VALUE_PREFIX, looksSealed } from '@weehs/domain'
import { isSealed } from './envelope'
import { createOrgKeys } from './keyring'
import { sealDoc } from './seal'

describe('domain and crypto agree on what a sealed value looks like', () => {
  // packages/domain deliberately does not depend on packages/crypto: domain is the
  // vocabulary every layer shares, including the Firestore rules tests and Cloud
  // Functions, and pulling WebCrypto into that graph would be wrong. The cost is one
  // duplicated constant, and this test is what stops the two drifting apart.
  //
  // If they drift, validateSealedRecord starts rejecting genuinely sealed values as
  // plaintext, or worse, accepting plaintext as sealed.

  it('the prefix domain expects is the prefix crypto produces', async () => {
    const keys = await createOrgKeys(1_755_000_000_000)
    const sealed = await sealDoc(
      { narrative: 'a note' },
      [{ path: 'narrative', keyClass: 'general' }],
      {
        keyId: keys.keyId,
        generalDek: keys.generalDek,
        medicalPublicJwk: keys.medicalPublicJwk,
        medicalPrivateJwk: keys.medicalPrivateJwk,
      },
      { orgId: 'org_acme', collection: 'incidents' },
    )

    const value = sealed.narrative as string
    expect(isSealed(value)).toBe(true)
    // The real assertion: domain's independent check agrees.
    expect(looksSealed(value)).toBe(true)
    expect(value.startsWith(SEALED_VALUE_PREFIX)).toBe(true)
  })

  it('both agree that plaintext is not sealed', () => {
    expect(isSealed('an ordinary note')).toBe(false)
    expect(looksSealed('an ordinary note')).toBe(false)
  })
})
