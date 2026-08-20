import { describe, expect, it } from 'vitest'
import {
  custodyCoverage,
  orphanedClassesBy,
  planKeyRotation,
  refuseKeyDestruction,
  refuseKeyReset,
  refuseKeyRotation,
  revocationReach,
  singlyHeldClasses,
  strandedByRotation,
  type KeyCustody,
  type ReencryptionProgress,
  type RotationRecipient,
  type RotationRequest,
} from './key-custody'

const holder = (
  uid: string,
  classes: KeyCustody['classes'],
  active = true,
): KeyCustody => ({ uid, classes, active })

describe('refuseKeyReset', () => {
  it('allows a reset when somebody else holds every class the member holds', () => {
    const holders = [
      holder('u_admin', ['general', 'medical']),
      holder('u_site', ['general']),
    ]

    expect(refuseKeyReset('u_site', holders)).toBeNull()
  })

  it('refuses when the member is the last holder of the general key', () => {
    // The whole org's incident narratives hang off this one wrap.
    const holders = [holder('u_only', ['general'])]

    expect(refuseKeyReset('u_only', holders)).toBe('would_orphan_general')
  })

  it('refuses when the member is the last holder of the medical key', () => {
    const holders = [
      holder('u_officer', ['general', 'medical']),
      holder('u_site', ['general']),
    ]

    // General survives via u_site; medical does not survive at all.
    expect(refuseKeyReset('u_officer', holders)).toBe('would_orphan_medical')
  })

  it('reports a member who holds nothing rather than silently succeeding', () => {
    const holders = [holder('u_admin', ['general', 'medical']), holder('u_new', [])]

    expect(refuseKeyReset('u_new', holders)).toBe('not_a_holder')
  })

  it('reports an unknown uid the same way', () => {
    expect(refuseKeyReset('u_ghost', [holder('u_admin', ['general'])])).toBe('not_a_holder')
  })

  it('does NOT count a suspended member as a surviving holder', () => {
    // A suspended member's wrap still decrypts, but they cannot sign in to do it. Treating
    // them as a copy would let an org reset its last usable holder believing one remained,
    // and discover otherwise only when nobody could read anything.
    const holders = [
      holder('u_active', ['general', 'medical']),
      holder('u_suspended', ['general', 'medical'], false),
    ]

    expect(refuseKeyReset('u_active', holders)).toBe('would_orphan_general')
  })

  it('allows resetting a suspended member freely — they are not anyone’s last copy', () => {
    const holders = [
      holder('u_active', ['general', 'medical']),
      holder('u_suspended', ['general'], false),
    ]

    expect(refuseKeyReset('u_suspended', holders)).toBeNull()
  })

  it('reports general before medical when both would be orphaned', () => {
    // Only one reason is returned, and general is the more fundamental loss: without it
    // nothing at all is readable, so it is the more useful thing to say first.
    const holders = [holder('u_solo', ['general', 'medical'])]

    expect(refuseKeyReset('u_solo', holders)).toBe('would_orphan_general')
  })
})

describe('orphanedClassesBy', () => {
  it('names every class that would be lost', () => {
    expect(orphanedClassesBy('u_solo', [holder('u_solo', ['general', 'medical'])])).toEqual([
      'general',
      'medical',
    ])
  })

  it('names only the classes with no other holder', () => {
    const holders = [
      holder('u_officer', ['general', 'medical']),
      holder('u_site', ['general']),
    ]

    expect(orphanedClassesBy('u_officer', holders)).toEqual(['medical'])
  })

  it('returns nothing for an unknown member', () => {
    expect(orphanedClassesBy('u_ghost', [holder('u_a', ['general'])])).toEqual([])
  })

  it('ignores duplicate custody of the same class', () => {
    const holders = [
      holder('u_a', ['general']),
      holder('u_b', ['general']),
      holder('u_c', ['general']),
    ]

    expect(orphanedClassesBy('u_a', holders)).toEqual([])
  })
})

describe('custodyCoverage', () => {
  it('counts active holders per class', () => {
    const holders = [
      holder('u_a', ['general', 'medical']),
      holder('u_b', ['general']),
      holder('u_c', ['general'], false),
    ]

    expect(custodyCoverage(holders)).toEqual({ general: 2, medical: 1 })
  })

  it('reports zero for a class nobody holds', () => {
    expect(custodyCoverage([holder('u_a', ['general'])])).toEqual({ general: 1, medical: 0 })
  })

  it('reports zero across the board for an org with no holders', () => {
    expect(custodyCoverage([])).toEqual({ general: 0, medical: 0 })
  })
})

describe('singlyHeldClasses', () => {
  it('flags a class that only one active person can open', () => {
    // The state worth warning about while it is still fixable: one resignation away from
    // permanent loss.
    const holders = [holder('u_a', ['general', 'medical']), holder('u_b', ['general'])]

    expect(singlyHeldClasses(holders)).toEqual(['medical'])
  })

  it('flags both when a single person holds everything', () => {
    expect(singlyHeldClasses([holder('u_solo', ['general', 'medical'])])).toEqual([
      'general',
      'medical',
    ])
  })

  it('says nothing when every class has redundancy', () => {
    const holders = [
      holder('u_a', ['general', 'medical']),
      holder('u_b', ['general', 'medical']),
    ]

    expect(singlyHeldClasses(holders)).toEqual([])
  })

  it('does not flag a class with zero holders as singly held', () => {
    // Zero is a different and worse problem than one, and conflating them would produce
    // a warning that reads as "you still have a copy" when nothing can be opened at all.
    expect(singlyHeldClasses([holder('u_a', ['general'])])).toEqual(['general'])
  })
})

// ── Rotation ─────────────────────────────────────────────────────────────────

const recipient = (
  uid: string,
  classes: RotationRecipient['classes'],
  overrides: Partial<RotationRecipient> = {},
): RotationRecipient => ({ uid, classes, active: true, hasPublishedKey: true, ...overrides })

const request = (overrides: Partial<RotationRequest> = {}): RotationRequest => ({
  rotatedBy: 'u_admin',
  rotatorClasses: ['general', 'medical'],
  revoking: [],
  ...overrides,
})

const ADMIN = recipient('u_admin', ['general', 'medical'])

describe('planKeyRotation', () => {
  it('allows a rotation that re-wraps everyone who remains', () => {
    const plan = planKeyRotation(
      [ADMIN, recipient('u_site', ['general']), recipient('u_leaver', ['general'])],
      request({ revoking: ['u_leaver'] }),
    )

    expect(plan.refusal).toBeNull()
    expect(plan.rewrap.map((r) => r.uid)).toEqual(['u_admin', 'u_site'])
    expect(plan.revoked).toEqual(['u_leaver'])
    expect(plan.coverage).toEqual({ general: 2, medical: 1 })
  })

  it('re-wraps from ENTITLEMENT, so a demoted member does not carry a stale grant across', () => {
    // They still hold the old medical key. Their roles no longer entitle them to it, and a
    // generation boundary is exactly where that stops being carried forward.
    const plan = planKeyRotation([ADMIN, recipient('u_demoted', ['general'])], request())

    expect(plan.rewrap.find((r) => r.uid === 'u_demoted')?.classes).toEqual(['general'])
    expect(plan.coverage.medical).toBe(1)
  })

  it('excludes a suspended member from the new generation without stranding them', () => {
    // Their wrap decrypts but they cannot sign in to use it, so counting them as a holder
    // would inflate coverage with a copy nobody can reach.
    const plan = planKeyRotation(
      [ADMIN, recipient('u_suspended', ['general', 'medical'], { active: false })],
      request(),
    )

    expect(plan.refusal).toBeNull()
    expect(plan.rewrap.map((r) => r.uid)).toEqual(['u_admin'])
    expect(plan.stranded).toEqual([])
  })

  it('does not treat a member entitled to nothing as stranded', () => {
    // They had no access before the rotation and have none after. Naming them would bury
    // the people who genuinely lose something.
    const plan = planKeyRotation(
      [ADMIN, recipient('u_viewer', [], { hasPublishedKey: false })],
      request(),
    )

    expect(plan.stranded).toEqual([])
    expect(plan.refusal).toBeNull()
  })
})

describe('refuseKeyRotation', () => {
  it('refuses when the operator would rotate themselves out', () => {
    // The rotation runs in their browser from their own keys. Cutting themselves off
    // mid-operation reads as though it succeeded.
    expect(refuseKeyRotation([ADMIN], request({ revoking: ['u_admin'] }))).toBe('revoking_self')
  })

  it('refuses an unknown revocation target rather than skipping it', () => {
    // Otherwise a typo finishes as a success and somebody keeps access nobody checks again.
    expect(refuseKeyRotation([ADMIN], request({ revoking: ['u_typo'] }))).toBe(
      'revoking_unknown_member',
    )
  })

  it('refuses an operator who does not hold the general key', () => {
    expect(refuseKeyRotation([ADMIN], request({ rotatorClasses: ['medical'] }))).toBe(
      'rotator_lacks_general',
    )
  })

  it('refuses an operator who does not hold the medical key', () => {
    // A generation is both keys, so performing a rotation means holding the new medical
    // private key. That must not be a way to acquire a class your roles exclude you from.
    expect(refuseKeyRotation([ADMIN], request({ rotatorClasses: ['general'] }))).toBe(
      'rotator_lacks_medical',
    )
  })

  it('refuses a rotation that would leave nobody holding the general key', () => {
    const plan = refuseKeyRotation(
      [recipient('u_admin', ['general', 'medical'], { hasPublishedKey: false })],
      request(),
    )

    // Every record written after this rotation would be unreadable from the moment it was
    // written — the same permanent loss refuseKeyReset guards, arriving the other way round.
    expect(plan).toBe('would_orphan_general')
  })

  it('refuses a rotation that would leave nobody holding the medical key', () => {
    expect(
      refuseKeyRotation(
        [recipient('u_admin', ['general']), recipient('u_site', ['general'])],
        request(),
      ),
    ).toBe('would_orphan_medical')
  })

  it('refuses while any member who loses access is unacknowledged', () => {
    const recipients = [ADMIN, recipient('u_nokey', ['general'], { hasPublishedKey: false })]

    expect(refuseKeyRotation(recipients, request())).toBe('would_strand_holders')
  })

  it('proceeds once every stranded member is named individually', () => {
    // Naming them by uid is the whole point: a single "I understand" checkbox would be
    // clicked through without the list ever being read.
    const recipients = [ADMIN, recipient('u_nokey', ['general'], { hasPublishedKey: false })]
    const plan = planKeyRotation(
      recipients,
      request({ acknowledgedStranded: ['u_nokey'] }),
    )

    expect(plan.refusal).toBeNull()
    expect(plan.stranded).toEqual(['u_nokey'])
  })

  it('still refuses when only some of the stranded members are acknowledged', () => {
    const recipients = [
      ADMIN,
      recipient('u_one', ['general'], { hasPublishedKey: false }),
      recipient('u_two', ['general'], { hasPublishedKey: false }),
    ]

    expect(refuseKeyRotation(recipients, request({ acknowledgedStranded: ['u_one'] }))).toBe(
      'would_strand_holders',
    )
  })

  it('does not let an acknowledgement excuse an orphaned class', () => {
    // Acknowledgement covers people losing access. It does not cover the org losing a key.
    const recipients = [recipient('u_admin', ['general', 'medical'], { hasPublishedKey: false })]

    expect(
      refuseKeyRotation(recipients, request({ acknowledgedStranded: ['u_admin'] })),
    ).toBe('would_orphan_general')
  })

  it('reports a revoked member who is also stranded only as revoked', () => {
    const recipients = [ADMIN, recipient('u_leaver', ['general'], { hasPublishedKey: false })]
    const plan = planKeyRotation(recipients, request({ revoking: ['u_leaver'] }))

    expect(plan.refusal).toBeNull()
    expect(plan.stranded).toEqual([])
    expect(plan.revoked).toEqual(['u_leaver'])
  })
})

describe('strandedByRotation', () => {
  it('names everyone who will lose access, before anything is chosen', () => {
    const recipients = [
      ADMIN,
      recipient('u_a', ['general'], { hasPublishedKey: false }),
      recipient('u_b', ['general', 'medical'], { hasPublishedKey: false }),
    ]

    expect(strandedByRotation(recipients, [])).toEqual(['u_a', 'u_b'])
  })

  it('does not name someone who is being revoked on purpose', () => {
    const recipients = [ADMIN, recipient('u_leaver', ['general'], { hasPublishedKey: false })]

    expect(strandedByRotation(recipients, ['u_leaver'])).toEqual([])
  })

  it('does not name a suspended member', () => {
    const recipients = [
      ADMIN,
      recipient('u_susp', ['general'], { hasPublishedKey: false, active: false }),
    ]

    expect(strandedByRotation(recipients, [])).toEqual([])
  })
})

// ── Destroying the retired generation ────────────────────────────────────────

const progress = (overrides: Partial<ReencryptionProgress> = {}): ReencryptionProgress => ({
  retiredKeyId: 'k_20260101_aaaaaa',
  currentKeyId: 'k_20260817_bbbbbb',
  scanned: 1200,
  remaining: 0,
  truncated: false,
  lastSweepAt: '2026-08-17T10:00:00.000Z',
  ...overrides,
})

describe('refuseKeyDestruction', () => {
  it('permits destruction only after a complete sweep found nothing', () => {
    expect(refuseKeyDestruction(progress())).toBeNull()
  })

  it('refuses to destroy the generation still in use', () => {
    expect(
      refuseKeyDestruction(progress({ retiredKeyId: 'k_now', currentKeyId: 'k_now' })),
    ).toBe('not_retired')
  })

  it('refuses when no sweep has ever run', () => {
    // Absence of evidence that records remain is not evidence that none do, and this is the
    // one operation with no way back.
    const p = progress()
    const { lastSweepAt: _ignored, ...withoutSweep } = p
    expect(refuseKeyDestruction(withoutSweep)).toBe('never_swept')
  })

  it('refuses when the sweep stopped at its limit', () => {
    // remaining: 0 out of a partial scan says nothing about the documents never reached.
    expect(refuseKeyDestruction(progress({ truncated: true }))).toBe('sweep_incomplete')
  })

  it('refuses while any record still bears the retired generation', () => {
    expect(refuseKeyDestruction(progress({ remaining: 1 }))).toBe('records_remain')
  })

  it('reports the sweep as incomplete before it reports records remaining', () => {
    // The operator's next action differs: finish the sweep, not chase a count that is not
    // yet trustworthy.
    expect(refuseKeyDestruction(progress({ truncated: true, remaining: 40 }))).toBe(
      'sweep_incomplete',
    )
  })
})

describe('revocationReach', () => {
  it('reports future writes only while any record is still on the old key', () => {
    // The fact no screen may round up: a departed member with a cached copy of the retired
    // key still reads everything written before the rotation.
    expect(revocationReach(progress({ remaining: 4812 }))).toBe('future_writes_only')
  })

  it('reports future writes only when the sweep never completed', () => {
    expect(revocationReach(progress({ truncated: true }))).toBe('future_writes_only')
  })

  it('reports past and future only once re-encryption has genuinely finished', () => {
    expect(revocationReach(progress())).toBe('past_and_future')
  })
})
