import 'server-only'

import { createClock, createFirestoreRepository } from '@weehs/adapters-firebase'
import {
  INCIDENT_COLLECTION,
  RCA_BARRIER_KINDS,
  RCA_BARRIER_STATES,
  RCA_COLLECTION,
  RCA_EDGE_KINDS,
  RCA_GATE_TYPES,
  RCA_METHOD_LABELS,
  RCA_NODE_KINDS,
  RCA_OUTCOME_SEVERITIES,
  allowedEdgeKinds,
  allowedNodeKinds,
  can,
  emptyRcaDiagram,
  isFishboneCategory,
  rcaCompletionBlockers,
  rcaMethodFromLabel,
  rcaStructureViolations,
  type ClosureBlocker,
  type Principal,
  type RcaDiagram,
  type RcaEdge,
  type RcaEdgeKind,
  type RcaMethod,
  type RcaNode,
  type RcaNodeKind,
  type RcaViolation,
  type RecordTarget,
} from '@weehs/domain'
import type { Repository } from '@weehs/ports'
import { getServerFirebase } from './firebase'
import { getIncident } from './incidents'
import { ForbiddenError } from './session'

// ─────────────────────────────────────────────────────────────────────────────
// Root cause analysis diagrams: load, save, and the two gates on both.
//
// ── What this layer can and cannot see ───────────────────────────────────────
//
// Node labels and notes arrive sealed and are stored sealed. Nothing here can read
// what a cause says about a named person, and there is no code path that could —
// the general key never reaches the server.
//
// Everything that carries the ANALYSIS is plain, so this layer validates it in
// full: gate types, barrier sides, branch polarity, the lot. That is unusual and
// worth stating plainly, because the injury module (see the header of injuries.ts)
// has to admit that server-side validation under encryption is nearly empty. Here
// it is not: `rcaStructureViolations` is the same function the browser runs, on the
// same data, and a crafted POST that would store a fault tree with a one-input gate
// is refused by the server as firmly as by the form.
//
// ── One diagram per method, not one per incident ─────────────────────────────
//
// The document id is the METHOD id, under the incident. An incident whose
// `rcaMethod` is changed part-way — which happens, usually when a 5-Why runs out of
// road and the team moves to a fault tree — keeps the earlier diagram instead of
// having it destroyed. The reference implementation prompted "this will wipe your
// diagram" and then wiped it; there is no reason to make that trade when the key is
// free.
//
// The incident's current `rcaMethod` decides which diagram counts for closure. The
// others remain readable as working history.
// ─────────────────────────────────────────────────────────────────────────────

export class RcaNotFound extends Error {
  readonly status = 404
  constructor(incidentId: string) {
    super(`No incident ${incidentId}`)
    this.name = 'RcaNotFound'
  }
}

export class RcaMethodNotChosen extends Error {
  readonly status = 422
  constructor() {
    super(
      'This incident has no investigation method recorded yet. Choose one on the incident before ' +
        'starting the analysis.',
    )
    this.name = 'RcaMethodNotChosen'
  }
}

export class RcaInvalid extends Error {
  readonly status = 422
  constructor(readonly violations: readonly RcaViolation[]) {
    super(`Invalid diagram: ${violations.map((v) => v.code).join(', ')}`)
    this.name = 'RcaInvalid'
  }
}

function repoFor(principal: Principal): Repository {
  const { db } = getServerFirebase()
  const clock = createClock()
  return createFirestoreRepository(
    { db, now: () => new Date(clock.now()).toISOString() },
    { orgId: principal.orgId, actorUid: principal.uid },
  )
}

const collectionFor = (incidentId: string) =>
  `${INCIDENT_COLLECTION}/${incidentId}/${RCA_COLLECTION}`

/**
 * A diagram as it travels: identical to `RcaDiagram` except that `label` and `note`
 * are envelope objects rather than strings.
 *
 * Typed as `unknown` rather than as the crypto envelope type because nothing outside
 * `packages/adapters-firebase` and the browser's key store should be reasoning about
 * envelope internals — this layer's only correct behaviour is to move them through
 * untouched.
 */
export interface SealedRcaNode extends Omit<RcaNode, 'label' | 'note'> {
  readonly label: unknown
  readonly note?: unknown
}

export interface SealedRcaDiagram {
  readonly incidentId: string
  readonly method: RcaMethod
  readonly nodes: readonly SealedRcaNode[]
  readonly edges: readonly RcaEdge[]
}

export interface RcaContext {
  readonly incidentId: string
  readonly refNo: string
  /** Null when the incident has no `rcaMethod` recorded yet. */
  readonly method: RcaMethod | null
  readonly methodLabel: string
  readonly canEdit: boolean
  /** Sealed. Opened in the browser, or not at all. */
  readonly diagram: SealedRcaDiagram | null
  /** Methods this incident already has a saved diagram for. */
  readonly otherMethods: readonly RcaMethod[]
}

const asTarget = (r: {
  siteId: string
  region: string
  entity: string
}): RecordTarget => ({ siteId: r.siteId, region: r.region, entity: r.entity })

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * Everything the canvas needs to render, in one round trip.
 *
 * A missing diagram comes back as null rather than as a seeded one. Seeding is
 * `emptyRcaDiagram`, and doing it here would write a document to Firestore for every
 * person who merely opened the page — including the ones with no permission to
 * change anything.
 */
export async function rcaContext(principal: Principal, incidentId: string): Promise<RcaContext> {
  const incident = await getIncident(principal, incidentId)
  if (!incident) throw new RcaNotFound(incidentId)

  const values = incident as unknown as Record<string, unknown>
  const method = rcaMethodFromLabel(values['rcaMethod'])
  const canEdit = can(principal, 'edit:incident', asTarget(incident))

  const stored = await repoFor(principal).query<Record<string, unknown>>(
    collectionFor(incidentId),
    { limit: 20 },
  )

  const saved = stored.rows
    .filter((row) => row['deletedAt'] === null || row['deletedAt'] === undefined)
    .map((row) => rcaMethodFromLabel(row['method']))
    .filter((m): m is RcaMethod => m !== null)

  const current =
    method === null
      ? null
      : (stored.rows.find((row) => row['method'] === method) as SealedRcaDiagram | undefined) ?? null

  return {
    incidentId,
    refNo: incident.refNo,
    method,
    methodLabel: method === null ? '' : RCA_METHOD_LABELS[method],
    canEdit,
    diagram: current,
    otherMethods: saved.filter((m) => m !== method),
  }
}

/**
 * Closure blockers from the diagram belonging to the incident's current method.
 *
 * `labelGapCount` is 0 and cannot be otherwise: the labels are sealed, so this
 * process genuinely cannot tell a blank box from a paragraph. Passing 0 says "not
 * checked" rather than "checked and clean" — the canvas, which holds the key, reports
 * the prose gaps to the person editing. Inventing a number here would be the worse
 * failure of the two, because it would look authoritative.
 *
 * Returns an empty list when no method is recorded. An incident that never needed a
 * formal analysis must not be blocked by the absence of one; whether a formal
 * analysis was required is a question `warrantsInvestigation` already answers.
 */
export async function rcaClosureBlockers(
  principal: Principal,
  incidentId: string,
): Promise<readonly ClosureBlocker[]> {
  const context = await rcaContext(principal, incidentId).catch(() => null)
  if (!context || context.method === null) return []

  if (!context.diagram) {
    return [
      {
        code: 'rca_not_started',
        message:
          `${RCA_METHOD_LABELS[context.method]} was chosen as the investigation method but no ` +
          `analysis has been drawn. Recording the method without doing the analysis states that ` +
          `an investigation happened when it has not.`,
      },
    ]
  }

  const parsed = parseSealedDiagram(incidentId, context.method, context.diagram)
  if (!parsed) {
    return [
      {
        code: 'rca_unreadable',
        message: 'The stored analysis could not be read. Open it and save it again.',
      },
    ]
  }

  return rcaCompletionBlockers({ diagram: parsed, labelGapCount: 0 })
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Store a diagram whose prose was sealed in the browser.
 *
 * Validated before it is written, using the same rules the canvas used — the payload
 * is JSON from a browser, so "the form already checked it" is not a check.
 */
export async function saveRcaDiagram(
  principal: Principal,
  incidentId: string,
  payload: unknown,
): Promise<{ method: RcaMethod }> {
  const incident = await getIncident(principal, incidentId)
  if (!incident) throw new RcaNotFound(incidentId)
  if (!can(principal, 'edit:incident', asTarget(incident))) throw new ForbiddenError('edit:incident')

  const method = rcaMethodFromLabel((payload as { method?: unknown } | null)?.method)
  if (method === null) throw new RcaMethodNotChosen()

  const parsed = parseSealedDiagram(incidentId, method, payload)
  if (!parsed) {
    throw new RcaInvalid([
      { code: 'unreadable_payload', message: 'The diagram could not be read.' },
    ])
  }

  const violations = rcaStructureViolations(parsed)
  if (violations.length > 0) throw new RcaInvalid(violations)

  const sealed = sanitiseSealed(incidentId, method, payload)
  const repo = repoFor(principal)
  const collection = collectionFor(incidentId)

  // The method is the document id, so the same method saved twice updates in place and
  // a change of method leaves the earlier diagram intact.
  const existing = await repo.get<Record<string, unknown>>(collection, method)
  if (existing) await repo.update<Record<string, unknown>>(collection, method, sealed)
  else await repo.create<Record<string, unknown>>(collection, sealed, method)

  return { method }
}

/**
 * A blank diagram for a method, seeded but NOT saved.
 *
 * Returned to the caller to render; it reaches storage only when somebody saves. The
 * ids are minted here rather than in the browser so that two people opening an
 * unstarted analysis at the same moment cannot both save a first version under
 * different ids — the second write lands on the same document and the last one wins,
 * which is a lost edit rather than a duplicate diagram.
 */
export function seedRcaDiagram(incidentId: string, method: RcaMethod): RcaDiagram {
  const clock = createClock()
  return emptyRcaDiagram(incidentId, method, clock.now())
}

// ── Parsing ──────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null

/**
 * Read an untrusted payload into a diagram whose prose is blanked out.
 *
 * ── Why the labels are replaced with '' ──────────────────────────────────────
 *
 * They arrive as envelope objects, and `rcaStructureViolations` never reads them —
 * that is the whole point of keeping structure plain. Substituting an empty string
 * gives a value the type system accepts without pretending the server saw anything,
 * and it makes the substitution deliberate rather than a cast that would quietly
 * start lying the day a rule did look at a label.
 *
 * Returns null only for a payload with no readable node list at all. Individual bad
 * values become violations rather than a flat rejection, so the user is told what is
 * wrong with their diagram instead of being told it is unreadable.
 */
export function parseSealedDiagram(
  incidentId: string,
  method: RcaMethod,
  payload: unknown,
): RcaDiagram | null {
  if (!isRecord(payload)) return null
  const rawNodes = payload['nodes']
  const rawEdges = payload['edges']
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) return null

  const nodeKinds = allowedNodeKinds(method)
  const edgeKinds = allowedEdgeKinds(method)

  const nodes: RcaNode[] = []
  for (const raw of rawNodes) {
    if (!isRecord(raw)) continue
    const id = typeof raw['id'] === 'string' ? raw['id'] : ''
    // An unrecognised kind is kept as the method's own root kind so the node survives to
    // be reported by `node_kind_not_in_method`, rather than vanishing from the diagram
    // the user is being asked to fix.
    const kind: RcaNodeKind =
      oneOf(raw['kind'], RCA_NODE_KINDS) ?? (nodeKinds[0] ?? 'problem')

    const node: RcaNode = {
      id,
      kind,
      label: '',
      ...optional('category', isFishboneCategory(raw['category']) ? raw['category'] : null),
      ...optional('gateType', oneOf(raw['gateType'], RCA_GATE_TYPES)),
      ...optional('barrierKind', oneOf(raw['barrierKind'], RCA_BARRIER_KINDS)),
      ...optional('barrierState', oneOf(raw['barrierState'], RCA_BARRIER_STATES)),
      ...optional('outcomeSeverity', oneOf(raw['outcomeSeverity'], RCA_OUTCOME_SEVERITIES)),
      ...optional('actual', raw['actual'] === true ? true : null),
      ...optional('carriedForward', raw['carriedForward'] === true ? true : null),
      ...optional('ruledOut', raw['ruledOut'] === true ? true : null),
    }
    nodes.push(node)
  }

  const edges: RcaEdge[] = []
  for (const raw of rawEdges) {
    if (!isRecord(raw)) continue
    const kind: RcaEdgeKind = oneOf(raw['kind'], RCA_EDGE_KINDS) ?? (edgeKinds[0] ?? 'causes')
    const probability = raw['probability']
    edges.push({
      id: typeof raw['id'] === 'string' ? raw['id'] : '',
      from: typeof raw['from'] === 'string' ? raw['from'] : '',
      to: typeof raw['to'] === 'string' ? raw['to'] : '',
      kind,
      ...optional('probability', typeof probability === 'number' ? probability : null),
    })
  }

  return { incidentId, method, nodes, edges }
}

/**
 * Include a key only when there is a value for it.
 *
 * `exactOptionalPropertyTypes` distinguishes an absent key from one set to undefined,
 * and Firestore does too — writing `gateType: undefined` is an error there rather than
 * a no-op. Spreading nothing is the only form that means "absent" to both.
 */
function optional<K extends string, V>(k: K, v: V | null): Record<K, V> | Record<string, never> {
  return v === null ? {} : ({ [k]: v } as Record<K, V>)
}

/**
 * The payload reduced to keys this module owns, with the sealed prose untouched.
 *
 * Whitelisted rather than filtered, because the reference implementation persisted its
 * canvas library's whole node object — `selected`, `dragging`, `measured` and all —
 * straight into the datastore. Those fields are one person's transient UI state written
 * into a shared record, and they arrive back on everybody else's screen.
 */
function sanitiseSealed(
  incidentId: string,
  method: RcaMethod,
  payload: unknown,
): Record<string, unknown> {
  const source = isRecord(payload) ? payload : {}
  const rawNodes = Array.isArray(source['nodes']) ? source['nodes'] : []
  const rawEdges = Array.isArray(source['edges']) ? source['edges'] : []

  const structural = parseSealedDiagram(incidentId, method, payload)
  const byId = new Map((structural?.nodes ?? []).map((n) => [n.id, n]))
  const edgeById = new Map((structural?.edges ?? []).map((e) => [e.id, e]))

  const nodes = rawNodes.flatMap((raw): Record<string, unknown>[] => {
    if (!isRecord(raw)) return []
    const checked = byId.get(typeof raw['id'] === 'string' ? raw['id'] : '')
    if (!checked) return []
    const { label: _label, ...plain } = checked
    return [
      {
        ...plain,
        // Passed through exactly as it arrived. Re-encoding a sealed value would change
        // the ciphertext and break the AAD binding it was written under.
        label: raw['label'] ?? '',
        ...(raw['note'] === undefined ? {} : { note: raw['note'] }),
      },
    ]
  })

  const edges = rawEdges.flatMap((raw): Record<string, unknown>[] => {
    if (!isRecord(raw)) return []
    const checked = edgeById.get(typeof raw['id'] === 'string' ? raw['id'] : '')
    return checked ? [{ ...checked }] : []
  })

  return { incidentId, method, nodes, edges }
}
