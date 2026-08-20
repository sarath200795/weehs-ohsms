// ─────────────────────────────────────────────────────────────────────────────
// The data-access port. `packages/adapters-firebase` is the only implementation
// today; nothing outside that package may import a datastore SDK.
// ─────────────────────────────────────────────────────────────────────────────

import type { Page, QuerySpec } from './query'

/**
 * Every repository is opened for one tenant.
 *
 * Passing `orgId` per call was the alternative, and it is the shape that
 * produces cross-tenant leaks: one forgotten argument in one query and a
 * customer sees another customer's incidents. Binding the tenant when the
 * repository is constructed makes the unscoped query unrepresentable.
 */
export interface RepositoryContext {
  readonly orgId: string
  /** uid recorded on writes; also what the audit trail attributes them to. */
  readonly actorUid: string
}

export interface WriteResult {
  readonly id: string
}

/**
 * A transaction handle. Reads inside a transaction must go through it, or the
 * datastore cannot guarantee the read set it is validating against.
 */
export interface Transaction {
  get<T>(collection: string, id: string): Promise<T | null>
  create<T>(collection: string, id: string | null, data: T): void
  update<T>(collection: string, id: string, patch: Partial<T>): void
  softDelete(collection: string, id: string): void
}

export interface Repository {
  get<T>(collection: string, id: string): Promise<T | null>

  query<T>(collection: string, spec: QuerySpec): Promise<Page<T>>

  /**
   * Count matching rows. Separate from `query` because most datastores have a
   * cheap aggregate path, and materialising rows just to length them is the
   * commonest accidental cost in a dashboard.
   */
  count(collection: string, spec: Omit<QuerySpec, 'limit' | 'cursor'>): Promise<number>

  create<T>(collection: string, data: T, id?: string): Promise<WriteResult>

  update<T>(collection: string, id: string, patch: Partial<T>): Promise<void>

  /** Sets `deletedAt`. Nothing in this system is hard-deleted. */
  softDelete(collection: string, id: string): Promise<void>

  /** Permanent removal, for retention/erasure obligations only. */
  purge(collection: string, id: string): Promise<void>

  transaction<R>(fn: (tx: Transaction) => Promise<R>): Promise<R>

  /**
   * Live updates, where a view genuinely needs them.
   *
   * Optional on the interface because it is the one capability that does not
   * port cleanly — Firestore gives it for free, a SQL adapter needs polling or
   * a change-feed. Callers must degrade gracefully when it is absent rather
   * than assuming realtime, which is why it returns `null` instead of throwing.
   */
  subscribe?<T>(
    collection: string,
    spec: QuerySpec,
    onChange: (page: Page<T>) => void,
    onError: (error: Error) => void,
  ): Unsubscribe | null
}

export type Unsubscribe = () => void

/** Constructs a repository bound to one tenant and actor. */
export type RepositoryFactory = (context: RepositoryContext) => Repository
