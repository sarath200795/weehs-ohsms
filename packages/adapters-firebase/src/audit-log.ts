// ─────────────────────────────────────────────────────────────────────────────
// The AuditLog port, over Firestore.
//
// Append-only. `rules/20-org.rules` denies create, update AND delete on
// /auditLog to every client, so entries can only arrive through this
// server-side writer — which is what makes an entry unforgeable as well as
// unalterable. A client-writable trail can be padded with entries attributing
// actions to someone else, which is worse than having no trail, because it looks
// authoritative.
//
// The trail is the compliance asset. An OHSMS whose incident history can be
// rewritten is not evidence of anything.
// ─────────────────────────────────────────────────────────────────────────────

import type { Firestore } from 'firebase-admin/firestore'
import type { AuditLog, DomainEvent } from '@weehs/ports'

export interface AuditLogDeps {
  readonly db: Firestore
  readonly orgId: string
}

/**
 * Scope fields lifted out of the payload onto the entry.
 *
 * The read rule in 20-org.rules tests `resource.data.region` and
 * `resource.data.entity` so a Region or Entity Admin sees their own slice of the
 * trail. Leaving them buried in `payload` would mean the rule could not scope the
 * read and the whole trail would be all-or-nothing.
 */
function scopeOf(event: DomainEvent): { region: string; entity: string; siteId: string | null } {
  const p = event.payload as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  return {
    region: str(p['region']),
    entity: str(p['entity']),
    siteId: typeof p['siteId'] === 'string' ? (p['siteId'] as string) : null,
  }
}

export function createAuditLog({ db, orgId }: AuditLogDeps): AuditLog {
  return {
    async append(event: DomainEvent): Promise<void> {
      // `create` rather than `set`: a generated id can in principle collide, and
      // `set` would overwrite the earlier entry — a silent loss of exactly the
      // record that must not be lost. `create` fails instead, and the caller
      // retries with a fresh id.
      const ref = db.collection(`organizations/${orgId}/auditLog`).doc()
      await ref.create({
        ...scopeOf(event),
        orgId,
        type: event.type,
        actorUid: event.actorUid,
        at: event.at,
        payload: event.payload,
      })
    },
  }
}
