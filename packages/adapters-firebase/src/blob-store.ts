// ─────────────────────────────────────────────────────────────────────────────
// The BlobStore port, over Cloud Storage.
//
// Ciphertext only. The port exposes no plaintext write, and this implementation
// adds none — which is what makes the reference's production bug structurally
// impossible here. Its crypto/policy.js header records that bug: when the bucket
// was unavailable, an upload fell back to writing the image base64 INSIDE the
// document, and because that copy had no Storage object the object backfill
// skipped it "correctly", while the field backfill ignored it too. "The
// photograph stayed in the clear while both jobs reported success, which is the
// one outcome worse than an error."
//
// There is deliberately no inline fallback here. An upload that cannot reach the
// bucket fails, loudly, and the caller retries.
// ─────────────────────────────────────────────────────────────────────────────

import type { Bucket } from '@google-cloud/storage'
import type { BlobStore, StoredBlob } from '@weehs/ports'
import type { KeyClass } from '@weehs/domain'

export interface BlobStoreDeps {
  readonly bucket: Bucket
}

/**
 * Object keys are `organizations/{orgId}/{keyClass}/…`, matching storage.rules.
 *
 * The key class is in the PATH rather than in metadata because the Storage rule
 * has to decide read access from the path alone — it cannot open the object to
 * discover what class it belongs to.
 */
export function blobKey(orgId: string, keyClass: KeyClass, name: string): string {
  return `organizations/${orgId}/${keyClass}/${name}`
}

export function createBlobStore({ bucket }: BlobStoreDeps): BlobStore {
  return {
    async putEncrypted(
      key: string,
      ciphertext: Uint8Array,
      contentType: string,
    ): Promise<StoredBlob> {
      const file = bucket.file(key)
      await file.save(Buffer.from(ciphertext), {
        contentType,
        // Resumable uploads add a round trip and buy nothing at our size cap.
        resumable: false,
        metadata: {
          // Marks the object as sealed so a reader knows to decrypt rather than
          // hand the URL straight to an <img>. The reference decrypts at a seam
          // for exactly this reason: without a marker, a renderer given a
          // ciphertext URL shows a broken image.
          metadata: { sealed: 'true' },
        },
      })
      return { key, size: ciphertext.byteLength, contentType }
    },

    async getEncrypted(key: string): Promise<Uint8Array | null> {
      const file = bucket.file(key)
      try {
        const [buffer] = await file.download()
        return new Uint8Array(buffer)
      } catch (error) {
        // A missing object is a normal outcome — a record whose attachment was
        // purged under retention. Anything else is a real fault and must surface.
        if (isNotFound(error)) return null
        throw error
      }
    },

    async signedUrl(key: string, ttlSeconds: number): Promise<string> {
      const [url] = await bucket.file(key).getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: Date.now() + ttlSeconds * 1000,
      })
      return url
    },

    async delete(key: string): Promise<void> {
      // `ignoreNotFound` so a retention sweep re-running is idempotent rather
      // than failing on the second pass.
      await bucket.file(key).delete({ ignoreNotFound: true })
    },
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 404
}
