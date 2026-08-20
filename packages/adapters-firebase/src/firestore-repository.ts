// ─────────────────────────────────────────────────────────────────────────────
// The Firestore implementation of the Repository port.
//
// This file, and only files in this package, may touch a datastore SDK — enforced
// by .dependency-cruiser.cjs, not by convention.
//
// Uses the Admin SDK. All writes and all sensitive reads in this system go
// through server route handlers rather than a client SDK, which gives one place
// to enforce authorization, one place to write the audit trail, and no dependence
// on Firestore security rules as the authorization mechanism (rules stay as
// defence in depth). Field encryption happens in the browser before the bytes
// arrive here, so this layer moves ciphertext it cannot read.
// ─────────────────────────────────────────────────────────────────────────────

import type {
  Firestore,
  Query,
  Transaction as FsTransaction,
  DocumentData,
} from 'firebase-admin/firestore'
import type {
  Page,
  QuerySpec,
  Repository,
  RepositoryContext,
  Scalar,
  Sort,
  Transaction,
  WriteResult,
} from '@weehs/ports'
import { encodeCursor } from './cursor'
import { translate, type PlannedFilter, type QueryPlan } from './query-translate'

export interface FirestoreRepositoryDeps {
  readonly db: Firestore
  /** Injected so writes are deterministic in tests. */
  readonly now: () => string
}

export function createFirestoreRepository(
  deps: FirestoreRepositoryDeps,
  context: RepositoryContext,
): Repository {
  const { db, now } = deps
  const { orgId, actorUid } = context

  /**
   * Every path is built from the bound orgId.
   *
   * The tenant is never a parameter to a query method, so there is no call site
   * that can forget it. That is the single most consequential decision in this
   * file: a missing orgId in a multi-tenant query is a cross-customer data leak,
   * and the type system cannot catch an argument that was simply left out.
   */
  const coll = (collection: string) => db.collection(`organizations/${orgId}/${collection}`)

  const applyFilters = (q: Query, filters: readonly PlannedFilter[]): Query => {
    let out = q
    for (const f of filters) {
      // `!=` in Firestore also excludes documents where the field is absent.
      // Callers relying on it must write the field explicitly; the base document
      // shape guarantees that for every field the rules or queries depend on.
      out = out.where(f.field, f.op, f.value as never)
    }
    return out
  }

  const applySort = (q: Query, orderBy: readonly Sort[]): Query => {
    let out = q
    for (const s of orderBy) out = out.orderBy(s.field, s.direction)
    return out
  }

  const buildQuery = (collection: string, plan: QueryPlan, inValues?: readonly Scalar[]): Query => {
    const filters = inValues
      ? plan.filters.map((f) =>
          f.field === plan.fanOut?.field && f.op === 'in' ? { ...f, value: inValues } : f,
        )
      : plan.filters

    let q = applySort(applyFilters(coll(collection), filters), plan.orderBy)
    if (plan.startAfter) q = q.startAfter(...(plan.startAfter as unknown[]))
    return q.limit(plan.limit)
  }

  const rowsOf = <T>(snap: { docs: Array<{ id: string; data: () => DocumentData }> }): T[] =>
    snap.docs.map((d) => ({ id: d.id, ...d.data() }) as T)

  const pageOf = <T>(rows: readonly T[], plan: QueryPlan): Page<T> => {
    const hasMore = rows.length === plan.limit
    let cursor: string | null = null
    if (hasMore && plan.orderBy.length > 0) {
      const last = rows[rows.length - 1] as Record<string, Scalar>
      cursor = encodeCursor(
        plan.orderBy,
        plan.orderBy.map((o) => last[o.field] ?? null),
      )
    }
    return { rows, cursor, hasMore }
  }

  return {
    async get<T>(collection: string, id: string): Promise<T | null> {
      const snap = await coll(collection).doc(id).get()
      if (!snap.exists) return null
      return { id: snap.id, ...snap.data() } as T
    },

    async query<T>(collection: string, spec: QuerySpec): Promise<Page<T>> {
      const plan = translate(spec)

      if (plan.fanOut) {
        // An empty accessible-site list is legitimate (a newly provisioned admin),
        // and Firestore rejects an empty `in`. No sites means no rows.
        if (plan.fanOut.chunks.length === 0) {
          return { rows: [], cursor: null, hasMore: false }
        }

        // Each chunk is fetched to the full limit, then merged and re-truncated.
        // Fetching limit/k per chunk would be cheaper and WRONG: if one chunk
        // holds all of the most recent records, a fair share from each would omit
        // rows that belong on this page.
        const snaps = await Promise.all(
          plan.fanOut.chunks.map((chunk) => buildQuery(collection, plan, chunk).get()),
        )
        const merged = snaps.flatMap((s) => rowsOf<T>(s))
        const sorted = sortRows(merged, plan.orderBy).slice(0, plan.limit)
        return pageOf(sorted, plan)
      }

      const snap = await buildQuery(collection, plan).get()
      return pageOf(rowsOf<T>(snap), plan)
    },

    async count(collection: string, spec: Omit<QuerySpec, 'limit' | 'cursor'>): Promise<number> {
      // `limit` is required by QuerySpec but irrelevant to an aggregate: the
      // filters are what matter, and Firestore computes count() server-side
      // without reading documents. A placeholder 1 keeps the shared validation
      // (soft-delete default, in-chunking, inequality checks) in one place rather
      // than duplicating it for counts.
      const plan = translate({ ...spec, limit: 1 })

      if (plan.fanOut) {
        if (plan.fanOut.chunks.length === 0) return 0
        // Counting per chunk and summing double-counts nothing only because a
        // document matches exactly one value of the fanned-out field.
        const counts = await Promise.all(
          plan.fanOut.chunks.map(async (chunk) => {
            const q = applyFilters(
              coll(collection),
              plan.filters.map((f) =>
                f.field === plan.fanOut?.field && f.op === 'in' ? { ...f, value: chunk } : f,
              ),
            )
            return (await q.count().get()).data().count
          }),
        )
        return counts.reduce((a, b) => a + b, 0)
      }

      const q = applyFilters(coll(collection), plan.filters)
      return (await q.count().get()).data().count
    },

    async create<T>(collection: string, data: T, id?: string): Promise<WriteResult> {
      const ref = id ? coll(collection).doc(id) : coll(collection).doc()
      const at = now()
      await ref.set({
        ...(data as Record<string, unknown>),
        orgId,
        createdAt: at,
        createdBy: actorUid,
        updatedAt: at,
        updatedBy: actorUid,
        deletedAt: null,
      })
      return { id: ref.id }
    },

    async update<T>(collection: string, id: string, patch: Partial<T>): Promise<void> {
      // orgId, createdAt and createdBy are stripped rather than trusted: they are
      // immutable, and the rules reject a change to them, so letting a caller
      // include one would turn a harmless mistake into a denied write.
      const { orgId: _o, createdAt: _c, createdBy: _b, ...rest } = patch as Record<string, unknown>
      await coll(collection)
        .doc(id)
        .update({ ...rest, updatedAt: now(), updatedBy: actorUid })
    },

    async softDelete(collection: string, id: string): Promise<void> {
      await coll(collection)
        .doc(id)
        .update({ deletedAt: now(), updatedAt: now(), updatedBy: actorUid })
    },

    async purge(collection: string, id: string): Promise<void> {
      // Reachable only from retention and erasure jobs. Ordinary deletion is
      // soft, so a safety record cannot be destroyed by a user action.
      await coll(collection).doc(id).delete()
    },

    async transaction<R>(fn: (tx: Transaction) => Promise<R>): Promise<R> {
      return db.runTransaction(async (fsTx: FsTransaction) => {
        const at = now()
        const adapter: Transaction = {
          async get<T>(collection: string, id: string): Promise<T | null> {
            const snap = await fsTx.get(coll(collection).doc(id))
            return snap.exists ? ({ id: snap.id, ...snap.data() } as T) : null
          },
          create<T>(collection: string, id: string | null, data: T): void {
            const ref = id ? coll(collection).doc(id) : coll(collection).doc()
            fsTx.set(ref, {
              ...(data as Record<string, unknown>),
              orgId,
              createdAt: at,
              createdBy: actorUid,
              updatedAt: at,
              updatedBy: actorUid,
              deletedAt: null,
            })
          },
          update<T>(collection: string, id: string, patch: Partial<T>): void {
            const { orgId: _o, createdAt: _c, createdBy: _b, ...rest } = patch as Record<
              string,
              unknown
            >
            fsTx.update(coll(collection).doc(id), {
              ...rest,
              updatedAt: at,
              updatedBy: actorUid,
            })
          },
          softDelete(collection: string, id: string): void {
            fsTx.update(coll(collection).doc(id), {
              deletedAt: at,
              updatedAt: at,
              updatedBy: actorUid,
            })
          },
        }
        return fn(adapter)
      })
    },

    // `subscribe` is deliberately not implemented on the server adapter. Realtime
    // is the one capability that does not port cleanly, and the port declares it
    // optional so callers must degrade rather than assume it. The client adapter
    // provides it for the small allowlist of views that genuinely need it.
  }
}

/**
 * Merge-sort rows fetched across fan-out chunks.
 *
 * Firestore sorted each chunk; the merged list has to be re-sorted by the same
 * keys or the page would be ordered by chunk rather than by the sort the caller
 * asked for — a list that looks sorted and is not, which is the failure mode
 * hardest to notice in review.
 */
export function sortRows<T>(rows: readonly T[], orderBy: readonly Sort[]): T[] {
  if (orderBy.length === 0) return [...rows]
  return [...rows].sort((a, b) => {
    for (const s of orderBy) {
      const av = (a as Record<string, unknown>)[s.field]
      const bv = (b as Record<string, unknown>)[s.field]
      const cmp = compareValues(av, bv)
      if (cmp !== 0) return s.direction === 'asc' ? cmp : -cmp
    }
    return 0
  })
}

function compareValues(a: unknown, b: unknown): number {
  // Nulls sort first, matching Firestore's ordering of missing/null values.
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : -1
  if (b === null || b === undefined) return 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}
