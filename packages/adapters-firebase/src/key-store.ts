// ─────────────────────────────────────────────────────────────────────────────
// The KeyStore port, over Firestore.
//
// Stores wrapped data-encryption keys and nothing else. There is no `unwrap`
// here because there is none on the port: the server holds no private key, and
// that absence is the control rather than a convention. See the KeyStore comment
// in packages/ports/src/services.ts.
//
// `/keys` is unwritable from any client — `rules/20-org.rules` denies write
// outright, verified by a rules test asserting that not even an Admin may write
// there. An admin who could wrap the medical key to themselves would defeat the
// cryptographic half of the access model, which exists precisely to hold when a
// Firestore rule is accidentally widened.
// ─────────────────────────────────────────────────────────────────────────────

import type { Firestore } from 'firebase-admin/firestore'
import type { KeyStore, WrappedKey } from '@weehs/ports'

export interface KeyStoreDeps {
  readonly db: Firestore
  readonly orgId: string
}

/**
 * One document per (recipient, class, key) triple.
 *
 * A deterministic id rather than a generated one, so re-running a key ceremony
 * overwrites the existing wrap instead of accumulating duplicates — and so
 * `removeWrapsFor` can be reasoned about without a query on every field.
 */
export function wrapDocId(wrap: Pick<WrappedKey, 'recipientUid' | 'keyClass' | 'keyId'>): string {
  return `${wrap.recipientUid}__${wrap.keyClass}__${wrap.keyId}`
}

export function createKeyStore({ db, orgId }: KeyStoreDeps): KeyStore {
  const coll = () => db.collection(`organizations/${orgId}/keys`)

  return {
    async putWrap(wrap: WrappedKey): Promise<void> {
      await coll().doc(wrapDocId(wrap)).set({ ...wrap, orgId })
    },

    async wrapsFor(uid: string): Promise<readonly WrappedKey[]> {
      const snap = await coll().where('recipientUid', '==', uid).get()
      return snap.docs.map((d) => d.data() as WrappedKey)
    },

    /**
     * Delete every wrap addressed to a user.
     *
     * Half of revocation, and the callers must know it. If the member ever
     * unwrapped the DEK they may still hold it in memory or in IndexedDB, so the
     * class has to be rotated and re-wrapped to the remaining members afterwards.
     * Removing the wrap alone stops them getting the key AGAIN; it does not take
     * back the copy they already have.
     */
    async removeWrapsFor(uid: string): Promise<void> {
      const snap = await coll().where('recipientUid', '==', uid).get()
      if (snap.empty) return

      // Batched, so a partial failure does not leave some classes revoked and
      // others not — a state in which the member's access is neither intact nor
      // withdrawn, and nobody can tell which.
      const batch = db.batch()
      for (const doc of snap.docs) batch.delete(doc.ref)
      await batch.commit()
    },
  }
}
