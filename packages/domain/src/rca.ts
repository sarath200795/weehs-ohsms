// ─────────────────────────────────────────────────────────────────────────────
// Root cause analysis — the diagram behind an incident's `rcaMethod`.
//
// schema-defaults.ts already offers five methods on the incident form. Picking one
// and then having nowhere to do the analysis is the state this file ends: the
// method a user chose now determines what they can draw, what the drawing MEANS,
// and what has to be true before the investigation may be called finished.
//
// ── One store, five shapes ───────────────────────────────────────────────────
//
// Everything persists as one envelope — a method tag, a bag of nodes, a bag of
// edges — so there is a single load path, a single save path and a single
// authorization check. That is the only thing the five methods share.
//
// What they do NOT share is meaning, and the trap here is a generic "cause node"
// graph that pretends otherwise. A 5-Why is a CHAIN, and its discipline is that
// you keep asking. A Fishbone is CATEGORIES hanging off a spine, and its
// discipline is that you consider every category even to rule it out. A Bow-Tie
// has a left side that prevents and a right side that mitigates, and a barrier on
// the wrong side is a false claim about what stopped the event. A Fault Tree has
// AND/OR gates, and a fault tree drawn without gate semantics is a picture, not an
// analysis — you cannot derive a cut set from it, so it tells you nothing about
// which single failure would have been enough. An Event Tree branches on
// success/failure and its point is which path actually ran.
//
// So the node kinds admitted, the edge semantics, the validity rules and the
// completeness rules are all per-method. `RCA_METHOD_SHAPES` is the table; the
// rest of the file reads from it.
//
// ── Structure is plain, prose is sealed ──────────────────────────────────────
//
// A node's `label` and `note` say things like "supervisor signed the permit
// without walking the job" — exactly the speculation-about-fault that the incident
// schema already seals on `narrative` and `probableCause`. They are therefore
// encrypted:general and sealed in the browser (see RCA_SEALED_FIELDS).
//
// Everything that carries the ANALYSIS — ids, kinds, gate types, barrier sides,
// branch polarity, which causes are being acted on — is plain. That split is
// deliberate and it is what makes this file useful: the server can check that a
// gate has two inputs, that a preventive barrier is on the threat side and that
// every event-tree path terminates, while never being able to read a word about
// any named person. The two rule sets are split accordingly —
// `rcaStructureViolations` never touches a label, `rcaLabelGaps` only does — and
// only a client that holds the key can run the second.
//
// ── Identity ─────────────────────────────────────────────────────────────────
//
// Every node and every edge carries a required `id`. Nothing in this file, and
// nothing that may be built on it, may address a node by its position in the
// array — see the header of `action.ts` for the concurrent-edit bug that array
// indices as handles produced in the reference implementation. A diagram is edited
// by several people during an investigation and nodes are inserted and deleted
// constantly, which is the exact workload that turns an index into a wrong write.
//
// ── Geometry is derived, never stored ────────────────────────────────────────
//
// `layoutRca` computes positions. No coordinates are persisted, because for four
// of the five methods the geometry IS the notation: a bone dragged off the spine
// is not a fishbone, a fault tree whose gate floats beside its output is
// unreadable, and an event tree whose failure branch is drawn above its success
// branch inverts what a reader assumes. Storing positions would also add a second
// thing that can disagree with the structure, and the disagreement would surface
// as a diagram that renders wrongly for everyone except whoever last dragged it.
// ─────────────────────────────────────────────────────────────────────────────

import { newId } from './base'
import type { ClosureBlocker } from './incident'

export const RCA_COLLECTION = 'rca'

// ── Methods ──────────────────────────────────────────────────────────────────

/**
 * Internal method ids.
 *
 * The incident record stores `rcaMethod` as the human LABEL, because that is what
 * schema-defaults.ts puts in the select's options and an org may re-word its own
 * options. A diagram must not be bound to that string: relabelling
 * "Fishbone (Ishikawa)" to "Cause & Effect Diagram" would orphan every fishbone
 * ever drawn. So the diagram stores an id, and `rcaMethodFromLabel` is the one
 * place the two are reconciled.
 */
export const RCA_METHOD_IDS = [
  'five_why',
  'fishbone',
  'bow_tie',
  'fault_tree',
  'event_tree',
] as const
export type RcaMethod = (typeof RCA_METHOD_IDS)[number]

/** Must match the option strings in schema-defaults.ts exactly. */
export const RCA_METHOD_LABELS: Readonly<Record<RcaMethod, string>> = {
  five_why: '5-Why Analysis',
  fishbone: 'Fishbone (Ishikawa)',
  bow_tie: 'Bow-Tie Analysis',
  fault_tree: 'Fault Tree Analysis',
  event_tree: 'Event Tree Analysis',
}

export const isRcaMethod = (value: unknown): value is RcaMethod =>
  typeof value === 'string' && (RCA_METHOD_IDS as readonly string[]).includes(value)

/**
 * Resolve a stored `rcaMethod` label to a method id.
 *
 * Tolerant of case and surrounding whitespace, because these strings have been
 * hand-edited in org schemas. Returns null rather than a default: guessing
 * "5-Why" for an unrecognised value would silently apply chain rules to a diagram
 * somebody drew as a fault tree, and the validation output would then be nonsense
 * rather than absent.
 */
export function rcaMethodFromLabel(label: unknown): RcaMethod | null {
  if (typeof label !== 'string') return null
  const wanted = label.trim().toLowerCase()
  if (wanted === '') return null
  for (const id of RCA_METHOD_IDS) {
    if (RCA_METHOD_LABELS[id].toLowerCase() === wanted) return id
    if (id === wanted) return id
  }
  return null
}

// ── Nodes ────────────────────────────────────────────────────────────────────

export const RCA_NODE_KINDS = [
  // 5-Why
  'problem',
  'why',
  // Fishbone
  'effect',
  'category',
  'cause',
  // Bow-Tie
  'hazard',
  'threat',
  'consequence',
  'barrier',
  'escalation_factor',
  // Bow-Tie and Fault Tree both centre on the undesired event.
  'top_event',
  // Fault Tree
  'gate',
  'intermediate_event',
  'basic_event',
  'undeveloped_event',
  // Event Tree
  'initiating_event',
  'pivotal_event',
  'outcome',
] as const
export type RcaNodeKind = (typeof RCA_NODE_KINDS)[number]

export const RCA_NODE_KIND_LABELS: Readonly<Record<RcaNodeKind, string>> = {
  problem: 'Problem statement',
  why: 'Why',
  effect: 'Effect',
  category: 'Category',
  cause: 'Cause',
  hazard: 'Hazard',
  threat: 'Threat',
  consequence: 'Consequence',
  barrier: 'Barrier',
  escalation_factor: 'Escalation factor',
  top_event: 'Top event',
  gate: 'Gate',
  intermediate_event: 'Intermediate event',
  basic_event: 'Basic event',
  undeveloped_event: 'Undeveloped event',
  initiating_event: 'Initiating event',
  pivotal_event: 'Pivotal event',
  outcome: 'Outcome',
}

/**
 * The 6M categories.
 *
 * Kept to the classic six rather than extended, because a fishbone's value comes
 * from the prompt being short enough that an investigation team actually walks all
 * of it. `environment` covers the "Mother Nature" of the traditional 6M naming,
 * spelled plainly. Management/leadership causes are recorded under `method` —
 * a procedure that permitted the work is a method failure, and giving management
 * its own bone in a safety investigation reliably turns the exercise into a
 * discussion about blame instead of about causes.
 *
 * The first category is `people`, not the traditional "Man" the reference
 * implementation used. Same category, and the rename is not cosmetic: half the
 * workforce this system records incidents for is not a man, and a bone labelled
 * that way in a document an injured person may read is a needless thing to defend.
 */
export const FISHBONE_CATEGORIES = [
  'people',
  'machine',
  'method',
  'material',
  'measurement',
  'environment',
] as const
export type FishboneCategory = (typeof FISHBONE_CATEGORIES)[number]

export const FISHBONE_CATEGORY_LABELS: Readonly<Record<FishboneCategory, string>> = {
  people: 'People',
  machine: 'Machine',
  method: 'Method',
  material: 'Material',
  measurement: 'Measurement',
  environment: 'Environment',
}

export const isFishboneCategory = (value: unknown): value is FishboneCategory =>
  typeof value === 'string' && (FISHBONE_CATEGORIES as readonly string[]).includes(value)

/**
 * Gate logic.
 *
 * AND and OR only. The wider IEC 61025 set (XOR, PRIORITY-AND, INHIBIT) is
 * deliberately absent: each needs quantitative or sequence information this module
 * does not capture, and offering a gate whose semantics the cut-set derivation
 * cannot honour would produce a diagram that claims more rigour than the analysis
 * behind it. AND and OR are what an incident investigation actually uses, and they
 * are enough to distinguish a single point of failure from a defended one.
 */
export const RCA_GATE_TYPES = ['and', 'or'] as const
export type RcaGateType = (typeof RCA_GATE_TYPES)[number]

export const RCA_GATE_TYPE_LABELS: Readonly<Record<RcaGateType, string>> = {
  and: 'AND — every input must occur',
  or: 'OR — any one input is enough',
}

/**
 * Which side of the bow-tie a barrier belongs to.
 *
 * This is the single most consequential field on a bow-tie. A PREVENTIVE barrier
 * stops the top event happening; a MITIGATIVE one limits the harm once it has. Draw
 * a mitigative barrier on the threat side and the diagram asserts that the
 * emergency response would have prevented the release, which is both false and the
 * kind of false that gets a corrective action pointed at the wrong control.
 *
 * `escalation_control` is a barrier on an escalation pathway — it protects another
 * barrier from the factor that would defeat it.
 */
export const RCA_BARRIER_KINDS = ['preventive', 'mitigative', 'escalation_control'] as const
export type RcaBarrierKind = (typeof RCA_BARRIER_KINDS)[number]

export const RCA_BARRIER_KIND_LABELS: Readonly<Record<RcaBarrierKind, string>> = {
  preventive: 'Preventive',
  mitigative: 'Mitigative',
  escalation_control: 'Escalation control',
}

/**
 * How the barrier actually performed in this incident.
 *
 * A bow-tie drawn after an event is not a design study — it is the record of which
 * defences held and which did not, so barrier state is the finding. `absent` and
 * `failed` are kept distinct because the corrective actions differ completely:
 * one is "build the control", the other "find out why the control we have did
 * nothing".
 */
export const RCA_BARRIER_STATES = ['effective', 'degraded', 'failed', 'absent'] as const
export type RcaBarrierState = (typeof RCA_BARRIER_STATES)[number]

export const RCA_BARRIER_STATE_LABELS: Readonly<Record<RcaBarrierState, string>> = {
  effective: 'Held',
  degraded: 'Degraded',
  failed: 'Failed',
  absent: 'Not in place',
}

/** Barrier states that are, in themselves, a finding to act on. */
export const isBarrierBreach = (state: unknown): boolean => state === 'failed' || state === 'absent'

/** How bad the branch ended up. Coarse on purpose — an event tree ranks, it does not score. */
export const RCA_OUTCOME_SEVERITIES = ['none', 'minor', 'serious', 'major', 'catastrophic'] as const
export type RcaOutcomeSeverity = (typeof RCA_OUTCOME_SEVERITIES)[number]

export interface RcaNode {
  /**
   * Required, and never an array index. A diagram is edited by several people at
   * once during an investigation, with nodes inserted and removed throughout —
   * the exact workload under which an index handle writes to the wrong node. See
   * the header of `action.ts`.
   */
  readonly id: string
  readonly kind: RcaNodeKind
  /** encrypted:general. Blank is allowed in storage; `rcaLabelGaps` reports it. */
  readonly label: string
  /** encrypted:general. Evidence, or why an undeveloped branch was left alone. */
  readonly note?: string | undefined
  /** Fishbone `category` nodes only. */
  readonly category?: FishboneCategory | undefined
  /** Fault-tree `gate` nodes only. Absent means the diagram has no logic yet. */
  readonly gateType?: RcaGateType | undefined
  /** `barrier` nodes only. */
  readonly barrierKind?: RcaBarrierKind | undefined
  readonly barrierState?: RcaBarrierState | undefined
  /** Event-tree `outcome` nodes only. */
  readonly outcomeSeverity?: RcaOutcomeSeverity | undefined
  /**
   * Event-tree `outcome` nodes only: this is the path the incident actually took.
   *
   * An event tree drawn for a real incident that does not say which sequence ran is
   * an interesting hypothetical and nothing more. Exactly one outcome must carry it.
   */
  readonly actual?: boolean | undefined
  /**
   * This node is a cause the investigation is acting on.
   *
   * A boolean and not an action id, deliberately. The Action Tracker owns the link
   * from an action back to what raised it (`ActionOrigin` in action.ts); storing the
   * action id here too would give the platform two answers to "is this cause being
   * dealt with", and they would diverge the first time an action was reassigned or
   * superseded. This flag says only "we concluded this matters", which is a
   * statement the diagram is entitled to make on its own.
   */
  readonly carriedForward?: boolean | undefined
  /**
   * A category considered and found not to contribute.
   *
   * Fishbone only, and the reason the method works: the discipline is walking every
   * bone, and a bone left empty is indistinguishable from a bone nobody thought
   * about. Ruling one out explicitly is a finding; leaving it blank is a gap.
   */
  readonly ruledOut?: boolean | undefined
}

// ── Edges ────────────────────────────────────────────────────────────────────

/**
 * Edge semantics, kept to the four that change what a diagram MEANS.
 *
 * DIRECTION IS ALWAYS CAUSE OR TIME: `from` is the earlier or causing node, `to`
 * the later or caused one. That reads the same way as the published form of every
 * one of these methods — fishbone bones point into the spine, fault-tree arrows
 * point up at the top event, bow-tie and event-tree run left to right — so a
 * reader's intuition and the stored direction never disagree. For a 5-Why it means
 * the deeper cause points at the shallower one, which is the opposite of the order
 * you discover them in; that is a cost worth paying to have one rule.
 *
 * `causes` carries the ordinary flow in every method. `defeats` marks an escalation
 * pathway on a bow-tie. `success` and `failure` are separate kinds because on an
 * event tree the polarity of a branch is the whole content of the branch — the same
 * two nodes joined by a success edge and by a failure edge describe opposite
 * sequences. Gate logic is NOT an edge kind: AND/OR is a property of how a set of
 * inputs combine, so it lives on the gate node.
 */
export const RCA_EDGE_KINDS = ['causes', 'defeats', 'success', 'failure'] as const
export type RcaEdgeKind = (typeof RCA_EDGE_KINDS)[number]

export const RCA_EDGE_KIND_LABELS: Readonly<Record<RcaEdgeKind, string>> = {
  causes: 'leads to',
  defeats: 'defeats',
  success: 'succeeds',
  failure: 'fails',
}

export interface RcaEdge {
  /** Required, for the same reason a node's is. */
  readonly id: string
  readonly from: string
  readonly to: string
  readonly kind: RcaEdgeKind
  /**
   * Branch probability, 0–1. Event tree only, and optional throughout.
   *
   * Most incident event trees are qualitative and forcing a number would invite
   * invented ones. When both branches of a pivotal event carry a probability they
   * must be complementary — see `rcaStructureViolations`.
   */
  readonly probability?: number | undefined
}

// ── The diagram ──────────────────────────────────────────────────────────────

export interface RcaDiagram {
  readonly incidentId: string
  readonly method: RcaMethod
  readonly nodes: readonly RcaNode[]
  readonly edges: readonly RcaEdge[]
}

/**
 * Paths the browser must seal before a diagram is sent to the server.
 *
 * `nodes[].label`, not `nodes[3].label`. The array-shaped path binds the seal's AAD
 * to the field rather than to a position, so inserting, deleting or reordering nodes
 * leaves every other node readable — the reference implementation's crypto layer had
 * already learned this on `capa[].owner` (see packages/crypto/src/envelope.ts), and
 * a diagram is edited far more aggressively than a CAPA list.
 */
export const RCA_SEALED_FIELDS = [
  { path: 'nodes[].label', keyClass: 'general' },
  { path: 'nodes[].note', keyClass: 'general' },
] as const

// ── What each method admits ──────────────────────────────────────────────────

export interface RcaMethodShape {
  readonly method: RcaMethod
  readonly nodeKinds: readonly RcaNodeKind[]
  readonly edgeKinds: readonly RcaEdgeKind[]
  /** The node every other node ultimately points at (or flows from, for an event tree). */
  readonly rootKind: RcaNodeKind
  /** One line for the canvas, describing the discipline of the method. */
  readonly guidance: string
}

export const RCA_METHOD_SHAPES: Readonly<Record<RcaMethod, RcaMethodShape>> = {
  five_why: {
    method: 'five_why',
    nodeKinds: ['problem', 'why'],
    edgeKinds: ['causes'],
    rootKind: 'problem',
    guidance:
      'State the problem, then ask why until you reach something worth changing. Each answer ' +
      'has exactly one thing it explains — if a cause explains two problems you are drawing a ' +
      'fault tree, not a 5-Why.',
  },
  fishbone: {
    method: 'fishbone',
    nodeKinds: ['effect', 'category', 'cause'],
    edgeKinds: ['causes'],
    rootKind: 'effect',
    guidance:
      'Walk every bone. A category with nothing on it is only useful once you have said it was ' +
      'considered and ruled out — a blank bone and an unexamined bone look identical.',
  },
  bow_tie: {
    method: 'bow_tie',
    nodeKinds: [
      'hazard',
      'top_event',
      'threat',
      'consequence',
      'barrier',
      'escalation_factor',
    ],
    edgeKinds: ['causes', 'defeats'],
    rootKind: 'top_event',
    guidance:
      'Threats on the left with the barriers that should have prevented the event; consequences ' +
      'on the right with the barriers that should have limited it. Record how each barrier ' +
      'actually performed — the ones that failed are the findings.',
  },
  fault_tree: {
    method: 'fault_tree',
    nodeKinds: ['top_event', 'gate', 'intermediate_event', 'basic_event', 'undeveloped_event'],
    edgeKinds: ['causes'],
    rootKind: 'top_event',
    guidance:
      'Decompose the failure through AND and OR gates until you reach failures you cannot ' +
      'usefully break down further. The gates are the analysis: they are what tells you which ' +
      'single failure would have been enough on its own.',
  },
  event_tree: {
    method: 'event_tree',
    nodeKinds: ['initiating_event', 'pivotal_event', 'outcome'],
    edgeKinds: ['causes', 'success', 'failure'],
    rootKind: 'initiating_event',
    guidance:
      'From the initiating event, branch on whether each defence worked. Every branch point has ' +
      'both a success and a failure path, every path ends in an outcome, and exactly one outcome ' +
      'is what actually happened.',
  },
}

export const allowedNodeKinds = (method: RcaMethod): readonly RcaNodeKind[] =>
  RCA_METHOD_SHAPES[method].nodeKinds

export const allowedEdgeKinds = (method: RcaMethod): readonly RcaEdgeKind[] =>
  RCA_METHOD_SHAPES[method].edgeKinds

// ── Construction ─────────────────────────────────────────────────────────────

/**
 * Mint a node. Pure — the id's time component is supplied.
 *
 * `now` is a parameter and not a `Date.now()` call because every id this produces
 * ends up in a stored document and in a test assertion, and a clock read inside
 * domain logic makes both non-reproducible.
 */
export function newRcaNode(
  input: Omit<RcaNode, 'id'>,
  now: number,
  random: () => number = Math.random,
): RcaNode {
  return { ...input, id: newId('rn', now, random) }
}

export function newRcaEdge(
  input: Omit<RcaEdge, 'id'>,
  now: number,
  random: () => number = Math.random,
): RcaEdge {
  return { ...input, id: newId('re', now, random) }
}

/**
 * A diagram seeded with the nodes its method cannot exist without.
 *
 * This is where the five shapes first diverge visibly, and seeding them is not a
 * convenience. An empty canvas with an "add node" button produces a generic blob
 * whatever method was chosen; a fishbone that opens with its six bones already on
 * the spine makes the discipline of the method — consider all of them — the default
 * behaviour rather than something a facilitator has to remember.
 */
export function emptyRcaDiagram(
  incidentId: string,
  method: RcaMethod,
  now: number,
  random: () => number = Math.random,
): RcaDiagram {
  const node = (input: Omit<RcaNode, 'id'>): RcaNode => newRcaNode(input, now, random)
  const edge = (from: string, to: string, kind: RcaEdgeKind = 'causes'): RcaEdge =>
    newRcaEdge({ from, to, kind }, now, random)

  switch (method) {
    case 'five_why': {
      return { incidentId, method, nodes: [node({ kind: 'problem', label: '' })], edges: [] }
    }
    case 'fishbone': {
      const effect = node({ kind: 'effect', label: '' })
      const categories = FISHBONE_CATEGORIES.map((category) =>
        node({ kind: 'category', label: FISHBONE_CATEGORY_LABELS[category], category }),
      )
      return {
        incidentId,
        method,
        nodes: [effect, ...categories],
        edges: categories.map((c) => edge(c.id, effect.id)),
      }
    }
    case 'bow_tie': {
      const hazard = node({ kind: 'hazard', label: '' })
      const topEvent = node({ kind: 'top_event', label: '' })
      return {
        incidentId,
        method,
        nodes: [hazard, topEvent],
        edges: [edge(hazard.id, topEvent.id)],
      }
    }
    case 'fault_tree': {
      return { incidentId, method, nodes: [node({ kind: 'top_event', label: '' })], edges: [] }
    }
    case 'event_tree': {
      return {
        incidentId,
        method,
        nodes: [node({ kind: 'initiating_event', label: '' })],
        edges: [],
      }
    }
  }
}

// ── Graph helpers ────────────────────────────────────────────────────────────

interface RcaGraph {
  readonly byId: ReadonlyMap<string, RcaNode>
  /** Edges leaving a node — toward what it causes. */
  readonly out: ReadonlyMap<string, readonly RcaEdge[]>
  /** Edges arriving at a node — from what causes it. */
  readonly in: ReadonlyMap<string, readonly RcaEdge[]>
}

function buildGraph(diagram: RcaDiagram): RcaGraph {
  const byId = new Map<string, RcaNode>()
  for (const n of diagram.nodes) if (!byId.has(n.id)) byId.set(n.id, n)

  const out = new Map<string, RcaEdge[]>()
  const inbound = new Map<string, RcaEdge[]>()
  for (const e of diagram.edges) {
    // Only edges whose endpoints exist go into the adjacency maps. A dangling edge is
    // reported by rcaStructureViolations; letting it into the traversals as well would
    // turn one mistake into a cascade of confusing secondary complaints.
    if (!byId.has(e.from) || !byId.has(e.to)) continue
    const fromList = out.get(e.from)
    if (fromList) fromList.push(e)
    else out.set(e.from, [e])
    const toList = inbound.get(e.to)
    if (toList) toList.push(e)
    else inbound.set(e.to, [e])
  }

  return { byId, out, in: inbound }
}

const outgoing = (g: RcaGraph, id: string): readonly RcaEdge[] => g.out.get(id) ?? []
const incoming = (g: RcaGraph, id: string): readonly RcaEdge[] => g.in.get(id) ?? []

const nodesOfKind = (diagram: RcaDiagram, kind: RcaNodeKind): readonly RcaNode[] =>
  diagram.nodes.filter((n) => n.kind === kind)

/** Ids on a cycle. Empty when the graph is acyclic. */
function findCycleNodes(g: RcaGraph, ids: readonly string[]): readonly string[] {
  const WHITE = 0
  const GREY = 1
  const BLACK = 2
  const colour = new Map<string, number>(ids.map((id) => [id, WHITE]))
  const onCycle = new Set<string>()

  const visit = (id: string, path: string[]): void => {
    colour.set(id, GREY)
    path.push(id)
    for (const e of outgoing(g, id)) {
      const state = colour.get(e.to) ?? WHITE
      if (state === GREY) {
        // Everything from the first appearance of e.to onward is on the cycle.
        const start = path.indexOf(e.to)
        for (const member of path.slice(start === -1 ? 0 : start)) onCycle.add(member)
      } else if (state === WHITE) {
        visit(e.to, path)
      }
    }
    path.pop()
    colour.set(id, BLACK)
  }

  for (const id of ids) if ((colour.get(id) ?? WHITE) === WHITE) visit(id, [])
  return [...onCycle]
}

/** Every node reachable from `startId` following edge direction. Excludes the start. */
function reachableFrom(g: RcaGraph, startId: string, kinds?: readonly RcaEdgeKind[]): Set<string> {
  const seen = new Set<string>()
  const queue = [startId]
  while (queue.length > 0) {
    const id = queue.pop()
    if (id === undefined) break
    for (const e of outgoing(g, id)) {
      if (kinds && !kinds.includes(e.kind)) continue
      if (seen.has(e.to)) continue
      seen.add(e.to)
      queue.push(e.to)
    }
  }
  return seen
}

/** Every node that reaches `targetId` following edge direction. Excludes the target. */
function reachesTo(g: RcaGraph, targetId: string, kinds?: readonly RcaEdgeKind[]): Set<string> {
  const seen = new Set<string>()
  const queue = [targetId]
  while (queue.length > 0) {
    const id = queue.pop()
    if (id === undefined) break
    for (const e of incoming(g, id)) {
      if (kinds && !kinds.includes(e.kind)) continue
      if (seen.has(e.from)) continue
      seen.add(e.from)
      queue.push(e.from)
    }
  }
  return seen
}

// ── Structural validity ──────────────────────────────────────────────────────

export interface RcaViolation {
  readonly code: string
  readonly message: string
  /** The node at fault. An id, never a position. */
  readonly nodeId?: string | undefined
  readonly edgeId?: string | undefined
}

/**
 * Can this diagram be read as an analysis under its own method?
 *
 * Never looks at a `label` or a `note`, so it runs identically on the server, where
 * those are ciphertext. Prose gaps are `rcaLabelGaps`.
 *
 * Returns every problem it finds rather than the first, because the person fixing a
 * diagram wants to see the whole list once — the alternative is a save that is
 * refused five times for five different reasons.
 */
export function rcaStructureViolations(diagram: RcaDiagram): readonly RcaViolation[] {
  const violations: RcaViolation[] = [...identityViolations(diagram)]
  const g = buildGraph(diagram)
  const shape = RCA_METHOD_SHAPES[diagram.method]

  for (const node of diagram.nodes) {
    if (!shape.nodeKinds.includes(node.kind)) {
      violations.push({
        code: 'node_kind_not_in_method',
        nodeId: node.id,
        message:
          `A ${RCA_NODE_KIND_LABELS[node.kind]} has no meaning in a ` +
          `${RCA_METHOD_LABELS[diagram.method]}. Change the method or remove the node.`,
      })
    }
  }

  for (const edge of diagram.edges) {
    if (!shape.edgeKinds.includes(edge.kind)) {
      violations.push({
        code: 'edge_kind_not_in_method',
        edgeId: edge.id,
        message:
          `A “${RCA_EDGE_KIND_LABELS[edge.kind]}” link has no meaning in a ` +
          `${RCA_METHOD_LABELS[diagram.method]}.`,
      })
    }
  }

  // A cycle says "A causes B causes A", which is not a finding — it is a diagram that
  // cannot be read in any order. Detected before the per-method rules because most of
  // them walk the graph, and several would not terminate on a cyclic one.
  const cycle = findCycleNodes(
    g,
    diagram.nodes.map((n) => n.id),
  )
  for (const id of cycle) {
    violations.push({
      code: 'cycle',
      nodeId: id,
      message:
        'This node is part of a loop — following the arrows comes back to where it started. ' +
        'A causal chain that closes on itself identifies nothing to change.',
    })
  }
  if (cycle.length > 0) return violations

  switch (diagram.method) {
    case 'five_why':
      violations.push(...fiveWhyViolations(diagram, g))
      break
    case 'fishbone':
      violations.push(...fishboneViolations(diagram, g))
      break
    case 'bow_tie':
      violations.push(...bowTieViolations(diagram, g))
      break
    case 'fault_tree':
      violations.push(...faultTreeViolations(diagram, g))
      break
    case 'event_tree':
      violations.push(...eventTreeViolations(diagram, g))
      break
  }

  return violations
}

function identityViolations(diagram: RcaDiagram): readonly RcaViolation[] {
  const violations: RcaViolation[] = []

  const nodeIds = new Set<string>()
  for (const node of diagram.nodes) {
    if (node.id.trim() === '') {
      violations.push({
        code: 'blank_node_id',
        message: 'A node has no id. Every node needs one before the diagram can be saved.',
      })
      continue
    }
    if (nodeIds.has(node.id)) {
      violations.push({
        code: 'duplicate_node_id',
        nodeId: node.id,
        // Two nodes answering to one id is how an edit lands on the wrong one, which is
        // precisely the failure ids exist to prevent.
        message: `Two nodes share the id ${node.id}. An edit to one would change the other.`,
      })
    }
    nodeIds.add(node.id)
  }

  const edgeIds = new Set<string>()
  const pairs = new Set<string>()
  for (const edge of diagram.edges) {
    if (edge.id.trim() === '') {
      violations.push({ code: 'blank_edge_id', message: 'A link has no id.' })
      continue
    }
    if (edgeIds.has(edge.id)) {
      violations.push({
        code: 'duplicate_edge_id',
        edgeId: edge.id,
        message: `Two links share the id ${edge.id}.`,
      })
    }
    edgeIds.add(edge.id)

    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      violations.push({
        code: 'dangling_edge',
        edgeId: edge.id,
        message: 'A link points at a node that is not on the diagram. Delete the link.',
      })
      continue
    }
    if (edge.from === edge.to) {
      violations.push({
        code: 'self_link',
        edgeId: edge.id,
        message: 'A node cannot cause itself.',
      })
    }
    const pair = `${edge.from}\u001f${edge.to}\u001f${edge.kind}`
    if (pairs.has(pair)) {
      violations.push({
        code: 'duplicate_link',
        edgeId: edge.id,
        message: 'The same two nodes are already linked the same way.',
      })
    }
    pairs.add(pair)

    if (edge.probability !== undefined) {
      if (!Number.isFinite(edge.probability) || edge.probability < 0 || edge.probability > 1) {
        violations.push({
          code: 'probability_out_of_range',
          edgeId: edge.id,
          message: 'A branch probability must be between 0 and 1.',
        })
      }
    }
  }

  return violations
}

/** Exactly-one-of-kind, the check four of the five methods need. */
function singletonViolations(
  diagram: RcaDiagram,
  kind: RcaNodeKind,
  missingMessage: string,
): readonly RcaViolation[] {
  const found = nodesOfKind(diagram, kind)
  if (found.length === 0) {
    return [{ code: `missing_${kind}`, message: missingMessage }]
  }
  if (found.length > 1) {
    return found.map((n) => ({
      code: `multiple_${kind}`,
      nodeId: n.id,
      message:
        `There is more than one ${RCA_NODE_KIND_LABELS[kind].toLowerCase()}. ` +
        `A ${RCA_METHOD_LABELS[diagram.method]} has exactly one.`,
    }))
  }
  return []
}

function fiveWhyViolations(diagram: RcaDiagram, g: RcaGraph): readonly RcaViolation[] {
  const violations: RcaViolation[] = [
    ...singletonViolations(
      diagram,
      'problem',
      'There is no problem statement. A 5-Why starts from the thing being explained.',
    ),
  ]

  for (const node of diagram.nodes) {
    const out = outgoing(g, node.id)

    if (node.kind === 'problem') {
      if (out.length > 0) {
        violations.push({
          code: 'problem_explains_something',
          nodeId: node.id,
          message:
            'The problem statement is what everything else explains, so nothing should lead out ' +
            'of it.',
        })
      }
      continue
    }

    if (node.kind !== 'why') continue

    if (out.length === 0) {
      violations.push({
        code: 'why_explains_nothing',
        nodeId: node.id,
        message: 'This answer is not attached to the thing it explains.',
      })
    } else if (out.length > 1) {
      // The honest boundary of the method. One cause behind two effects is a real
      // finding, but it is a network, and a 5-Why has no way to say whether both
      // effects were needed or either was enough — that is what a fault tree's gates
      // are for. Silently allowing it produces a diagram that looks like a chain and
      // reads like a tree.
      violations.push({
        code: 'why_explains_several',
        nodeId: node.id,
        message:
          'This answer is attached to more than one thing. A 5-Why cannot say whether both ' +
          'needed to happen or either was enough — switch to a Fault Tree if that distinction ' +
          'matters.',
      })
    }
  }

  return violations
}

function fishboneViolations(diagram: RcaDiagram, g: RcaGraph): readonly RcaViolation[] {
  const violations: RcaViolation[] = [
    ...singletonViolations(
      diagram,
      'effect',
      'There is no effect at the head of the fishbone. Say what is being explained.',
    ),
  ]

  const effect = nodesOfKind(diagram, 'effect')[0]
  const seenCategories = new Set<FishboneCategory>()

  for (const node of diagram.nodes) {
    const out = outgoing(g, node.id)

    if (node.kind === 'effect') {
      if (out.length > 0) {
        violations.push({
          code: 'effect_leads_somewhere',
          nodeId: node.id,
          message: 'The effect is the head of the fishbone; nothing leads out of it.',
        })
      }
      continue
    }

    if (node.kind === 'category') {
      if (node.category === undefined) {
        violations.push({
          code: 'category_unset',
          nodeId: node.id,
          message: 'This bone has no category. Pick one of the six.',
        })
      } else if (seenCategories.has(node.category)) {
        // Two bones for one category splits the causes for it across the diagram, and a
        // reader checking whether "Machine" was considered would find one of them.
        violations.push({
          code: 'duplicate_category',
          nodeId: node.id,
          message: `There is already a ${FISHBONE_CATEGORY_LABELS[node.category]} bone.`,
        })
      } else {
        seenCategories.add(node.category)
      }

      const attachedToEffect =
        effect !== undefined && out.length === 1 && out[0]?.to === effect.id
      if (!attachedToEffect) {
        violations.push({
          code: 'category_not_on_spine',
          nodeId: node.id,
          message: 'A bone attaches to the effect at the head of the spine, and to nothing else.',
        })
      }
      continue
    }

    if (node.kind !== 'cause') continue

    if (out.length !== 1) {
      violations.push({
        code: 'cause_not_attached',
        nodeId: node.id,
        message:
          out.length === 0
            ? 'This cause is not attached to a bone.'
            : 'A cause attaches to exactly one bone or parent cause.',
      })
      continue
    }
    const parent = g.byId.get(out[0]?.to ?? '')
    if (parent && parent.kind !== 'category' && parent.kind !== 'cause') {
      // A cause wired straight to the effect skips the categorisation, which is the
      // only thing a fishbone does that a flat list of causes does not.
      violations.push({
        code: 'cause_bypasses_category',
        nodeId: node.id,
        message: 'A cause hangs off a category bone, not off the effect directly.',
      })
    }
  }

  return violations
}

function bowTieViolations(diagram: RcaDiagram, g: RcaGraph): readonly RcaViolation[] {
  const violations: RcaViolation[] = [
    ...singletonViolations(
      diagram,
      'top_event',
      'There is no top event. A bow-tie is built around the moment control was lost.',
    ),
  ]

  const hazards = nodesOfKind(diagram, 'hazard')
  if (hazards.length > 1) {
    for (const h of hazards) {
      violations.push({
        code: 'multiple_hazards',
        nodeId: h.id,
        message: 'A bow-tie covers one hazard. Draw a second diagram for the other.',
      })
    }
  }

  const topEvent = nodesOfKind(diagram, 'top_event')[0]
  if (!topEvent) return violations

  // Which side of the bow-tie each node sits on. This is the whole geometry of the
  // method and every remaining rule is expressed in terms of it.
  const preventionSide = reachesTo(g, topEvent.id, ['causes'])
  const mitigationSide = reachableFrom(g, topEvent.id, ['causes'])

  for (const node of diagram.nodes) {
    if (node.id === topEvent.id) continue

    switch (node.kind) {
      case 'threat': {
        if (!preventionSide.has(node.id)) {
          violations.push({
            code: 'threat_not_on_prevention_side',
            nodeId: node.id,
            message: 'A threat has to lead, through its barriers, to the top event.',
          })
        }
        if (incoming(g, node.id).some((e) => e.kind === 'causes')) {
          violations.push({
            code: 'threat_has_a_cause',
            nodeId: node.id,
            message:
              'A threat is where a bow-tie pathway starts. If something causes it, that thing ' +
              'is the threat.',
          })
        }
        break
      }
      case 'consequence': {
        if (!mitigationSide.has(node.id)) {
          violations.push({
            code: 'consequence_not_on_mitigation_side',
            nodeId: node.id,
            message: 'A consequence follows the top event, through the barriers meant to limit it.',
          })
        }
        if (outgoing(g, node.id).some((e) => e.kind === 'causes')) {
          violations.push({
            code: 'consequence_leads_on',
            nodeId: node.id,
            message: 'A consequence is the end of a pathway. Nothing follows it.',
          })
        }
        break
      }
      case 'barrier': {
        violations.push(...barrierViolations(node, g, preventionSide, mitigationSide))
        break
      }
      case 'escalation_factor': {
        const out = outgoing(g, node.id)
        if (out.length === 0 || out.some((e) => e.kind !== 'defeats')) {
          violations.push({
            code: 'escalation_factor_not_aimed_at_a_barrier',
            nodeId: node.id,
            message:
              'An escalation factor has to point, as a “defeats” link, at the barrier it ' +
              'undermines. On its own it says nothing.',
          })
        }
        break
      }
      case 'hazard': {
        const out = outgoing(g, node.id)
        if (out.length !== 1 || out[0]?.to !== topEvent.id) {
          violations.push({
            code: 'hazard_not_on_top_event',
            nodeId: node.id,
            message: 'The hazard attaches to the top event and to nothing else.',
          })
        }
        break
      }
      default:
        // Kind/method mismatches are already reported by rcaStructureViolations.
        break
    }
  }

  return violations
}

function barrierViolations(
  node: RcaNode,
  g: RcaGraph,
  preventionSide: ReadonlySet<string>,
  mitigationSide: ReadonlySet<string>,
): readonly RcaViolation[] {
  const violations: RcaViolation[] = []

  if (node.barrierKind === undefined) {
    violations.push({
      code: 'barrier_kind_unset',
      nodeId: node.id,
      message:
        'Say whether this barrier was meant to prevent the event or to limit the harm once it ' +
        'happened. Without that the diagram does not say what the barrier was for.',
    })
    return violations
  }

  if (node.barrierKind === 'escalation_control') {
    const defeatsIn = incoming(g, node.id).filter((e) => e.kind === 'defeats')
    const defeatsOut = outgoing(g, node.id).filter((e) => e.kind === 'defeats')
    if (defeatsIn.length === 0 || defeatsOut.length === 0) {
      violations.push({
        code: 'escalation_control_off_pathway',
        nodeId: node.id,
        message:
          'An escalation control sits on the escalation pathway: the factor points at it, and ' +
          'it points at the barrier being protected.',
      })
    }
    return violations
  }

  const onPreventionSide = preventionSide.has(node.id)
  const onMitigationSide = mitigationSide.has(node.id)

  if (!onPreventionSide && !onMitigationSide) {
    violations.push({
      code: 'barrier_not_on_a_pathway',
      nodeId: node.id,
      message:
        'This barrier is not on any pathway. A barrier only means something sitting between two ' +
        'things — a threat and the top event, or the top event and a consequence.',
    })
    return violations
  }

  // ── The rule this method exists for ──────────────────────────────────────
  //
  // A preventive barrier drawn on the right asserts that something done after the
  // event would have stopped it; a mitigative barrier on the left asserts that the
  // emergency response prevented the release. Both are false, and both send a
  // corrective action at the wrong control — which is worse than no diagram,
  // because the diagram is what the action gets justified by.
  if (node.barrierKind === 'preventive' && !onPreventionSide) {
    violations.push({
      code: 'preventive_barrier_on_mitigation_side',
      nodeId: node.id,
      message:
        'This is marked preventive but sits after the top event. Something on that side limits ' +
        'the harm; it cannot have prevented the event.',
    })
  }
  if (node.barrierKind === 'mitigative' && !onMitigationSide) {
    violations.push({
      code: 'mitigative_barrier_on_prevention_side',
      nodeId: node.id,
      message:
        'This is marked mitigative but sits before the top event. Something on that side ' +
        'prevents the event; it does not limit harm that has not happened yet.',
    })
  }

  return violations
}

function faultTreeViolations(diagram: RcaDiagram, g: RcaGraph): readonly RcaViolation[] {
  const violations: RcaViolation[] = [
    ...singletonViolations(
      diagram,
      'top_event',
      'There is no top event. A fault tree decomposes one failure.',
    ),
  ]

  const topEvent = nodesOfKind(diagram, 'top_event')[0]

  for (const node of diagram.nodes) {
    const out = outgoing(g, node.id)
    const inb = incoming(g, node.id)

    switch (node.kind) {
      case 'gate': {
        if (node.gateType === undefined) {
          // Without this the diagram is decoration. An undecided gate means the tree does
          // not say whether both inputs were needed or either was enough, which is the only
          // question a fault tree answers.
          violations.push({
            code: 'gate_type_unset',
            nodeId: node.id,
            message:
              'This gate is neither AND nor OR, so the tree does not say whether both inputs ' +
              'were needed or either was enough.',
          })
        }
        if (inb.length < MIN_GATE_INPUTS) {
          violations.push({
            code: 'gate_with_too_few_inputs',
            nodeId: node.id,
            message:
              `A gate combines at least ${MIN_GATE_INPUTS} inputs. With ` +
              `${inb.length === 0 ? 'none' : 'one'} it restates its input under a new name and ` +
              `the logic means nothing.`,
          })
        }
        if (out.length !== 1) {
          violations.push({
            code: 'gate_output_wrong',
            nodeId: node.id,
            message: 'A gate feeds exactly one event above it.',
          })
        } else {
          const above = g.byId.get(out[0]?.to ?? '')
          if (above && above.kind !== 'top_event' && above.kind !== 'intermediate_event') {
            violations.push({
              code: 'gate_output_not_an_event',
              nodeId: node.id,
              message: 'A gate feeds an event, not another gate.',
            })
          }
        }
        break
      }
      case 'top_event':
      case 'intermediate_event': {
        if (node.kind === 'top_event' && out.length > 0) {
          violations.push({
            code: 'top_event_has_a_parent',
            nodeId: node.id,
            message: 'The top event is the top of the tree; nothing sits above it.',
          })
        }
        if (node.kind === 'intermediate_event' && out.length !== 1) {
          violations.push({
            code: 'intermediate_event_not_attached',
            nodeId: node.id,
            message: 'An intermediate event feeds exactly one gate above it.',
          })
        }
        // Counted by what is actually below, not by how many edges arrive. Two causes
        // wired straight onto an event is one mistake — no gate — and reporting it as
        // "several gates" as well would send the user looking for a second gate that
        // does not exist.
        const gatesBelow = inb.filter((edge) => g.byId.get(edge.from)?.kind === 'gate')
        if (gatesBelow.length > 1) {
          violations.push({
            code: 'event_with_several_gates',
            nodeId: node.id,
            message:
              'An event is decomposed by one gate. Two gates below it leaves the tree without a ' +
              'single reading.',
          })
        }
        if (gatesBelow.length < inb.length) {
          // Children wired straight onto an event carry no logic — the reader cannot tell
          // whether all of them were needed or any one sufficed.
          violations.push({
            code: 'event_decomposed_without_a_gate',
            nodeId: node.id,
            message:
              'Causes are attached to this event directly, with no gate between them. Insert ' +
              'an AND or OR gate to say how they combine.',
          })
        }
        break
      }
      case 'basic_event':
      case 'undeveloped_event': {
        if (inb.length > 0) {
          violations.push({
            code: 'leaf_event_decomposed',
            nodeId: node.id,
            message:
              node.kind === 'basic_event'
                ? 'A basic event is one you stop at. If it breaks down further, make it an ' +
                  'intermediate event.'
                : 'An undeveloped event is one deliberately not broken down. Remove what is ' +
                  'below it, or make it an intermediate event.',
          })
        }
        if (out.length !== 1) {
          violations.push({
            code: 'leaf_event_not_attached',
            nodeId: node.id,
            message: 'Every event feeds exactly one gate above it.',
          })
        }
        break
      }
      default:
        break
    }

    if (topEvent && node.id !== topEvent.id) {
      const reaches = reachableFrom(g, node.id).has(topEvent.id)
      if (!reaches && out.length > 0) {
        violations.push({
          code: 'branch_detached_from_top_event',
          nodeId: node.id,
          message:
            'Following the arrows up from here never arrives at the top event, so this branch ' +
            'does not contribute to the failure being analysed.',
        })
      }
    }
  }

  return violations
}

function eventTreeViolations(diagram: RcaDiagram, g: RcaGraph): readonly RcaViolation[] {
  const violations: RcaViolation[] = [
    ...singletonViolations(
      diagram,
      'initiating_event',
      'There is no initiating event. An event tree starts from the thing that went wrong first.',
    ),
  ]

  for (const node of diagram.nodes) {
    const out = outgoing(g, node.id)
    const inb = incoming(g, node.id)

    switch (node.kind) {
      case 'initiating_event': {
        if (inb.length > 0) {
          violations.push({
            code: 'initiating_event_has_a_cause',
            nodeId: node.id,
            message: 'The initiating event is where the sequence starts; nothing precedes it.',
          })
        }
        // More than one is wrong — an event tree has a single trunk. Zero is not, because
        // that is every event tree between being created and having its first branch point
        // added. An unwired trunk is caught by `rcaCompletionBlockers` instead, at the
        // point somebody claims the analysis is finished.
        if (out.length > 1 || out.some((edge) => edge.kind !== 'causes')) {
          violations.push({
            code: 'initiating_event_not_wired',
            nodeId: node.id,
            message:
              'The initiating event leads to one first branch point. A sequence has a single ' +
              'trunk before it starts branching.',
          })
        }
        break
      }
      case 'pivotal_event': {
        if (inb.length !== 1) {
          violations.push({
            code: 'pivotal_event_predecessor_wrong',
            nodeId: node.id,
            message:
              inb.length === 0
                ? 'This branch point is not reached from anywhere.'
                : 'A branch point is reached down exactly one path. Two would make the ' +
                  'sequences ambiguous.',
          })
        }
        // ── The rule this method exists for ────────────────────────────────
        //
        // A branch point with one branch is not a branch point. Allowing it lets an
        // event tree quietly omit the case where the defence worked, and the diagram
        // then only ever shows the path to disaster — which reads as inevitability
        // rather than as a defence that can be fixed.
        const success = out.filter((e) => e.kind === 'success')
        const failure = out.filter((e) => e.kind === 'failure')
        if (success.length !== 1 || failure.length !== 1) {
          violations.push({
            code: 'pivotal_event_missing_a_branch',
            nodeId: node.id,
            message:
              'A branch point needs exactly one success path and one failure path. ' +
              `This has ${success.length} and ${failure.length}.`,
          })
        }
        if (out.some((e) => e.kind === 'causes')) {
          violations.push({
            code: 'pivotal_event_plain_link',
            nodeId: node.id,
            message: 'Paths out of a branch point are success or failure, never a plain link.',
          })
        }
        for (const e of out) {
          const next = g.byId.get(e.to)
          if (next && next.kind !== 'pivotal_event' && next.kind !== 'outcome') {
            violations.push({
              code: 'branch_leads_nowhere_useful',
              edgeId: e.id,
              message: 'A branch leads to another branch point or to an outcome.',
            })
          }
        }
        // Both quantified, so they must be complementary — a pair that sums to 1.3
        // makes every downstream sequence probability wrong, and nothing else in the
        // diagram would reveal it.
        const p = success[0]?.probability
        const q = failure[0]?.probability
        if (p !== undefined && q !== undefined && Math.abs(p + q - 1) > PROBABILITY_TOLERANCE) {
          violations.push({
            code: 'branch_probabilities_not_complementary',
            nodeId: node.id,
            message:
              `The success and failure probabilities here sum to ${(p + q).toFixed(3)}, not 1. ` +
              `Every sequence probability downstream of this point is wrong until they do.`,
          })
        }
        break
      }
      case 'outcome': {
        if (inb.length === 0) {
          violations.push({
            code: 'outcome_unreachable',
            nodeId: node.id,
            message: 'This outcome is not reached by any path.',
          })
        }
        if (out.length > 0) {
          violations.push({
            code: 'outcome_leads_on',
            nodeId: node.id,
            message: 'An outcome ends a sequence. Nothing follows it.',
          })
        }
        break
      }
      default:
        break
    }
  }

  return violations
}

// ── Prose gaps: client-side only ─────────────────────────────────────────────

/**
 * Nodes whose text is missing.
 *
 * Split out from `rcaStructureViolations` because labels and notes are sealed: the
 * server receives envelope strings and genuinely cannot tell a blank one from a
 * paragraph. Only a client holding the general key can run this, and it must run it
 * before saving — the same division of labour as the injury form (see the header of
 * apps/web/src/server/injuries.ts).
 */
export function rcaLabelGaps(diagram: RcaDiagram): readonly RcaViolation[] {
  const gaps: RcaViolation[] = []

  for (const node of diagram.nodes) {
    // A ruled-out category is allowed a bare label — its label is the category name and
    // the finding is the ruling-out, recorded in the note.
    if (node.label.trim() === '') {
      gaps.push({
        code: 'node_label_blank',
        nodeId: node.id,
        message: `A ${RCA_NODE_KIND_LABELS[node.kind].toLowerCase()} has nothing written in it.`,
      })
    }

    if (node.kind === 'undeveloped_event' && (node.note ?? '').trim() === '') {
      // The whole difference between an undeveloped event and a lazy one is the stated
      // reason. Without it a reader cannot tell a deliberate boundary from an abandoned
      // branch, and the tree's cut sets silently understate the failure.
      gaps.push({
        code: 'undeveloped_event_without_reason',
        nodeId: node.id,
        message:
          'Say why this branch was not developed. An undeveloped event without a reason is ' +
          'indistinguishable from one nobody got round to.',
      })
    }

    if (node.kind === 'category' && node.ruledOut === true && (node.note ?? '').trim() === '') {
      gaps.push({
        code: 'ruled_out_without_reason',
        nodeId: node.id,
        message: 'Say what was checked before ruling this category out.',
      })
    }
  }

  return gaps
}

// ── Fault tree: minimal cut sets ─────────────────────────────────────────────

export const MIN_GATE_INPUTS = 2
export const PROBABILITY_TOLERANCE = 1e-6

/**
 * A cap on the derivation, because cut sets are combinatorial.
 *
 * An OR of ten AND gates of ten inputs is 10^10 sets. The cap is not a performance
 * nicety: without it a plausible tree locks the tab, and a locked tab during an
 * investigation looks like data loss. Truncation is REPORTED so no caller can mistake
 * a partial answer for the whole one.
 */
export const CUT_SET_LIMIT = 2000

export interface CutSetResult {
  /** Each set is a sorted list of leaf-event node ids that together cause the top event. */
  readonly sets: ReadonlyArray<readonly string[]>
  /** True when the derivation hit CUT_SET_LIMIT and `sets` is incomplete. */
  readonly truncated: boolean
}

/**
 * Minimal cut sets of a fault tree.
 *
 * ── Why this function is the point of the whole method ───────────────────────
 *
 * A cut set is a combination of leaf failures that is sufficient, on its own, to
 * produce the top event. A cut set of size ONE is a single point of failure: one
 * thing went wrong and nothing else had to. That is the finding an investigation
 * acts on, and it cannot be read off the picture — an OR gate three levels down
 * behind two AND gates looks the same on the canvas as an AND gate does.
 *
 * A fault tree that cannot be reduced to cut sets is decoration. This is what makes
 * it analysis.
 *
 * The derivation: an OR gate's cut sets are the UNION of its inputs' (any one input
 * suffices), an AND gate's are the CARTESIAN PRODUCT (all inputs are needed). Leaf
 * events are their own singleton set. Then supersets are dropped, which is what
 * makes the result minimal — {pump, alarm} is uninteresting if {pump} alone is
 * already enough.
 *
 * Returns no sets for anything that is not a valid fault tree; check
 * `rcaStructureViolations` first. Producing a confident cut set from a tree with an
 * ungated event would be worse than producing none.
 */
export function minimalCutSets(diagram: RcaDiagram): CutSetResult {
  if (diagram.method !== 'fault_tree') return { sets: [], truncated: false }

  const g = buildGraph(diagram)
  const topEvent = nodesOfKind(diagram, 'top_event')[0]
  if (!topEvent) return { sets: [], truncated: false }
  if (
    findCycleNodes(
      g,
      diagram.nodes.map((n) => n.id),
    ).length > 0
  ) {
    return { sets: [], truncated: false }
  }

  let truncated = false

  const setsFor = (nodeId: string, visiting: ReadonlySet<string>): string[][] => {
    const node = g.byId.get(nodeId)
    if (!node) return []
    // A shared sub-tree is legitimate; a shared sub-tree that contains itself is not.
    // Cycles are already refused above, so this only guards the recursion.
    if (visiting.has(nodeId)) return []
    const nextVisiting = new Set(visiting).add(nodeId)

    if (node.kind === 'basic_event' || node.kind === 'undeveloped_event') {
      return [[nodeId]]
    }

    const below = incoming(g, nodeId).map((e) => e.from)

    if (node.kind === 'top_event' || node.kind === 'intermediate_event') {
      const gateId = below[0]
      // An undeveloped intermediate event contributes nothing rather than being treated
      // as a leaf. Treating it as a leaf would name the intermediate event as a single
      // point of failure, which is a claim the tree has not earned.
      if (gateId === undefined || below.length !== 1) return []
      return setsFor(gateId, nextVisiting)
    }

    if (node.kind !== 'gate' || node.gateType === undefined) return []

    const inputSets = below.map((id) => setsFor(id, nextVisiting)).filter((s) => s.length > 0)
    if (inputSets.length === 0) return []

    if (node.gateType === 'or') {
      const union: string[][] = []
      for (const sets of inputSets) {
        for (const set of sets) {
          if (union.length >= CUT_SET_LIMIT) {
            truncated = true
            return union
          }
          union.push(set)
        }
      }
      return union
    }

    // AND: every combination of one cut set from each input.
    let product: string[][] = [[]]
    for (const sets of inputSets) {
      const next: string[][] = []
      for (const partial of product) {
        for (const set of sets) {
          if (next.length >= CUT_SET_LIMIT) {
            truncated = true
            return dedupe(next)
          }
          next.push([...new Set([...partial, ...set])])
        }
      }
      product = next
    }
    return product
  }

  return { sets: minimise(setsFor(topEvent.id, new Set())), truncated }
}

const key = (set: readonly string[]): string => [...set].sort().join('\u001f')

function dedupe(sets: readonly (readonly string[])[]): string[][] {
  const seen = new Map<string, string[]>()
  for (const set of sets) {
    const sorted = [...set].sort()
    const k = sorted.join('\u001f')
    if (!seen.has(k)) seen.set(k, sorted)
  }
  return [...seen.values()]
}

/** Drop any set that contains another. What makes a cut set MINIMAL. */
function minimise(sets: readonly (readonly string[])[]): string[][] {
  const unique = dedupe(sets)
  unique.sort((a, b) => a.length - b.length || key(a).localeCompare(key(b)))

  const kept: string[][] = []
  for (const candidate of unique) {
    const candidateSet = new Set(candidate)
    // Only shorter-or-equal sets already kept can be subsets, which is why the sort above
    // is by size — it turns an O(n²) comparison into one that stops early in practice.
    const redundant = kept.some((k2) => k2.every((id) => candidateSet.has(id)))
    if (!redundant) kept.push(candidate)
  }
  return kept
}

/**
 * Leaf events that cause the top event on their own.
 *
 * The single most useful output of a fault tree in an incident investigation: these
 * are the failures where nothing else had to go wrong, so a corrective action on any
 * one of them removes a whole pathway.
 */
export function singlePointFailures(diagram: RcaDiagram): readonly RcaNode[] {
  const g = buildGraph(diagram)
  const out: RcaNode[] = []
  for (const set of minimalCutSets(diagram).sets) {
    if (set.length !== 1) continue
    const node = g.byId.get(set[0] ?? '')
    if (node) out.push(node)
  }
  return out
}

// ── Event tree: sequences ────────────────────────────────────────────────────

export interface RcaSequence {
  /** Pivotal events in order, each with the branch taken. */
  readonly branches: ReadonlyArray<{ readonly nodeId: string; readonly kind: 'success' | 'failure' }>
  readonly outcomeId: string
  /** Product of the branch probabilities, or null when any branch is unquantified. */
  readonly probability: number | null
  /** This is the sequence the incident actually followed. */
  readonly actual: boolean
}

/**
 * Every path from the initiating event to an outcome.
 *
 * The analytical output of an event tree: not "these things could happen" but "here
 * are the distinct sequences, here is which defence failed in each, and here is the
 * one that actually ran". The last of those is what connects the diagram to the
 * incident it belongs to — an event tree that does not identify the real sequence is
 * a hypothetical.
 *
 * Capped by CUT_SET_LIMIT for the same reason cut sets are: paths double with every
 * branch point.
 */
export function eventTreeSequences(diagram: RcaDiagram): readonly RcaSequence[] {
  if (diagram.method !== 'event_tree') return []

  const g = buildGraph(diagram)
  const start = nodesOfKind(diagram, 'initiating_event')[0]
  if (!start) return []
  if (
    findCycleNodes(
      g,
      diagram.nodes.map((n) => n.id),
    ).length > 0
  ) {
    return []
  }

  const sequences: RcaSequence[] = []

  const walk = (
    nodeId: string,
    branches: ReadonlyArray<{ nodeId: string; kind: 'success' | 'failure' }>,
    probability: number | null,
  ): void => {
    if (sequences.length >= CUT_SET_LIMIT) return
    const node = g.byId.get(nodeId)
    if (!node) return

    if (node.kind === 'outcome') {
      sequences.push({
        branches,
        outcomeId: nodeId,
        probability,
        actual: node.actual === true,
      })
      return
    }

    for (const e of outgoing(g, nodeId)) {
      if (e.kind === 'causes') {
        walk(e.to, branches, probability)
        continue
      }
      if (e.kind !== 'success' && e.kind !== 'failure') continue
      // Null is sticky: one unquantified branch makes the whole sequence probability
      // unknown, and reporting a partial product as the answer would understate it.
      const next =
        probability === null || e.probability === undefined ? null : probability * e.probability
      walk(e.to, [...branches, { nodeId, kind: e.kind }], next)
    }
  }

  walk(start.id, [], 1)
  return sequences
}

// ── 5-Why: depth ─────────────────────────────────────────────────────────────

/**
 * How many whys deep the analysis goes.
 *
 * The name of the method is its rule of thumb: five is the number at which teams
 * typically stop describing the event and start describing the system that allowed
 * it. Fewer than five is not invalid — sometimes the answer is genuinely three deep
 * — so this reports the depth and `rcaCompletionBlockers` decides what to make of it.
 */
export const MIN_WHY_DEPTH = 5

/** Whys along the longest chain, not counting the problem statement. */
export function whyDepth(diagram: RcaDiagram): number {
  if (diagram.method !== 'five_why') return 0
  const g = buildGraph(diagram)
  const problem = nodesOfKind(diagram, 'problem')[0]
  if (!problem) return 0

  let deepest = 0
  const walk = (nodeId: string, depth: number, seen: ReadonlySet<string>): void => {
    if (seen.has(nodeId)) return
    const nextSeen = new Set(seen).add(nodeId)
    if (depth > deepest) deepest = depth
    for (const e of incoming(g, nodeId)) walk(e.from, depth + 1, nextSeen)
  }
  walk(problem.id, 0, new Set())
  return deepest
}

/**
 * Whys at the deep end of a chain — nothing explains them yet.
 *
 * A 5-Why is finished when every open end is somewhere the organisation can act. A
 * leaf nobody has marked as carried forward is an unanswered question, not a root
 * cause.
 */
export function openWhyEnds(diagram: RcaDiagram): readonly RcaNode[] {
  if (diagram.method !== 'five_why') return []
  const g = buildGraph(diagram)
  return diagram.nodes.filter(
    (n) => n.kind === 'why' && incoming(g, n.id).length === 0 && n.carriedForward !== true,
  )
}

// ── Bow-tie: undefended pathways ─────────────────────────────────────────────

/** Threats with no preventive barrier between them and the top event. */
export function unbarrieredThreats(diagram: RcaDiagram): readonly RcaNode[] {
  if (diagram.method !== 'bow_tie') return []
  const g = buildGraph(diagram)
  return nodesOfKind(diagram, 'threat').filter((threat) => {
    for (const id of reachableFrom(g, threat.id, ['causes'])) {
      const node = g.byId.get(id)
      if (node?.kind === 'barrier' && node.barrierKind === 'preventive') return false
    }
    return true
  })
}

/** Consequences with no mitigative barrier between them and the top event. */
export function unbarrieredConsequences(diagram: RcaDiagram): readonly RcaNode[] {
  if (diagram.method !== 'bow_tie') return []
  const g = buildGraph(diagram)
  return nodesOfKind(diagram, 'consequence').filter((consequence) => {
    for (const id of reachesTo(g, consequence.id, ['causes'])) {
      const node = g.byId.get(id)
      if (node?.kind === 'barrier' && node.barrierKind === 'mitigative') return false
    }
    return true
  })
}

/** Barriers recorded as failed or absent that nobody has carried into an action. */
export function unactionedBarrierBreaches(diagram: RcaDiagram): readonly RcaNode[] {
  if (diagram.method !== 'bow_tie') return []
  return diagram.nodes.filter(
    (n) => n.kind === 'barrier' && isBarrierBreach(n.barrierState) && n.carriedForward !== true,
  )
}

// ── Summary ──────────────────────────────────────────────────────────────────

export interface RcaSummary
  extends Readonly<{
    method: RcaMethod
    nodeCount: number
    edgeCount: number
    /** Nodes flagged as causes the investigation is acting on. */
    carriedForwardCount: number
    /** 5-Why only. */
    whyDepth: number
    /** Fault tree only. */
    minimalCutSetCount: number
    singlePointFailureCount: number
    cutSetsTruncated: boolean
    /** Event tree only. */
    sequenceCount: number
    /** Fishbone only: categories with at least one cause, or explicitly ruled out. */
    categoriesConsidered: number
  }> {}

/** Counts for a header, derived rather than stored so they cannot drift. */
export function rcaSummary(diagram: RcaDiagram): RcaSummary {
  const cutSets = minimalCutSets(diagram)
  const g = buildGraph(diagram)

  const categoriesConsidered = nodesOfKind(diagram, 'category').filter(
    (c) => c.ruledOut === true || incoming(g, c.id).length > 0,
  ).length

  return {
    method: diagram.method,
    nodeCount: diagram.nodes.length,
    edgeCount: diagram.edges.length,
    carriedForwardCount: diagram.nodes.filter((n) => n.carriedForward === true).length,
    whyDepth: whyDepth(diagram),
    minimalCutSetCount: cutSets.sets.length,
    singlePointFailureCount: cutSets.sets.filter((s) => s.length === 1).length,
    cutSetsTruncated: cutSets.truncated,
    sequenceCount: eventTreeSequences(diagram).length,
    categoriesConsidered,
  }
}

// ── Completeness ─────────────────────────────────────────────────────────────

export interface RcaCompletionContext {
  readonly diagram: RcaDiagram
  /**
   * How many nodes the caller found with blank text.
   *
   * Passed in rather than computed, because labels are sealed and the server cannot
   * read them — the same reason `ClosureContext` takes `openActionCount` rather than
   * fetching it (see incident.ts). A caller that cannot open the diagram passes 0 and
   * the blocker list is honest about what it could check: pretending to have verified
   * the prose would be worse than not checking it.
   */
  readonly labelGapCount: number
}

/**
 * What stops this analysis being called finished?
 *
 * ── Why this is not just "is the diagram valid" ──────────────────────────────
 *
 * A structurally perfect diagram can still be an unfinished investigation: a fault
 * tree with every gate correct and no cause carried forward has established how the
 * failure happened and committed to changing nothing. Closure is the organisation's
 * statement that the matter is dealt with, so the bar is what would make that
 * statement true — and the bar is different per method, because each method's
 * discipline is different.
 *
 * Returned in the same `ClosureBlocker` shape incidents already use, so a caller can
 * concatenate these with `closureBlockers()` and show one list. Deliberately NOT
 * wired into `closureBlockers` itself: that would make every incident's closure
 * depend on a diagram, including the majority that never needed one.
 */
export function rcaCompletionBlockers(context: RcaCompletionContext): readonly ClosureBlocker[] {
  const { diagram, labelGapCount } = context
  const blockers: ClosureBlocker[] = []
  const g = buildGraph(diagram)

  const structural = rcaStructureViolations(diagram)
  if (structural.length > 0) {
    blockers.push({
      code: 'rca_invalid',
      message:
        `The ${RCA_METHOD_LABELS[diagram.method]} diagram has ${structural.length} ` +
        `${structural.length === 1 ? 'problem' : 'problems'} that stop it being read as an ` +
        `analysis. The first is: ${structural[0]?.message ?? ''}`,
    })
  }

  if (labelGapCount > 0) {
    blockers.push({
      code: 'rca_blank_nodes',
      message:
        `${labelGapCount} ${labelGapCount === 1 ? 'box' : 'boxes'} on the diagram ` +
        `${labelGapCount === 1 ? 'has' : 'have'} nothing written in ${labelGapCount === 1 ? 'it' : 'them'}. ` +
        `An empty box is a shape, and a reader cannot tell it from a cause nobody wanted to name.`,
    })
  }

  // Detached nodes are completeness rather than structure: a node is legitimately
  // unattached for the seconds between being created and being wired up. It is only a
  // problem at the point somebody claims the analysis is done.
  const root = RCA_METHOD_SHAPES[diagram.method].rootKind
  const detached = diagram.nodes.filter(
    (n) =>
      n.kind !== root && outgoing(g, n.id).length === 0 && incoming(g, n.id).length === 0,
  )
  if (detached.length > 0) {
    blockers.push({
      code: 'rca_detached_nodes',
      message:
        `${detached.length} ${detached.length === 1 ? 'box is' : 'boxes are'} not connected to ` +
        `anything. Attach ${detached.length === 1 ? 'it' : 'them'} or delete ` +
        `${detached.length === 1 ? 'it' : 'them'}.`,
    })
  }

  // Method-independent and the most important one: an analysis that concluded nothing
  // needs changing has not concluded. Every method has some node kind that can be
  // marked, so there is no method for which this is unreasonable.
  if (!diagram.nodes.some((n) => n.carriedForward === true)) {
    blockers.push({
      code: 'rca_nothing_carried_forward',
      message:
        'Nothing on the diagram is marked as a cause being acted on. An investigation that ' +
        'explains what happened and identifies nothing to change has documented the incident ' +
        'rather than prevented the next one.',
    })
  }

  switch (diagram.method) {
    case 'five_why':
      blockers.push(...fiveWhyCompletion(diagram))
      break
    case 'fishbone':
      blockers.push(...fishboneCompletion(diagram, g))
      break
    case 'bow_tie':
      blockers.push(...bowTieCompletion(diagram))
      break
    case 'fault_tree':
      blockers.push(...faultTreeCompletion(diagram, g))
      break
    case 'event_tree':
      blockers.push(...eventTreeCompletion(diagram))
      break
  }

  return blockers
}

export const rcaComplete = (context: RcaCompletionContext): boolean =>
  rcaCompletionBlockers(context).length === 0

function fiveWhyCompletion(diagram: RcaDiagram): readonly ClosureBlocker[] {
  const blockers: ClosureBlocker[] = []
  const depth = whyDepth(diagram)

  if (depth === 0) {
    blockers.push({
      code: 'rca_no_whys',
      message: 'The problem is stated but nobody has asked why yet.',
    })
    return blockers
  }

  if (depth < MIN_WHY_DEPTH) {
    // A soft rule stated as a hard blocker, on purpose. Stopping at two or three whys
    // reliably lands on the immediate cause — "the guard was removed" — and an action
    // written against that changes one shift's behaviour and nothing about the system
    // that made removing it normal. Five is arbitrary but it is the arbitrary number
    // the method is named after, and a team that genuinely bottoms out sooner can say
    // so by carrying the shallow end forward, which satisfies this.
    blockers.push({
      code: 'rca_shallow_why_chain',
      message:
        `The chain is ${depth} ${depth === 1 ? 'why' : 'whys'} deep. Fewer than ` +
        `${MIN_WHY_DEPTH} usually means stopping at what happened rather than at what allowed ` +
        `it — keep asking, or mark the deepest answer as a cause being acted on to say the ` +
        `chain genuinely ends there.`,
    })
  }

  const open = openWhyEnds(diagram)
  if (open.length > 0) {
    blockers.push({
      code: 'rca_open_why_ends',
      message:
        `${open.length} ${open.length === 1 ? 'answer has' : 'answers have'} nothing explaining ` +
        `${open.length === 1 ? 'it' : 'them'} and ${open.length === 1 ? 'is' : 'are'} not marked ` +
        `as a cause being acted on. Each one is still an open question.`,
    })
  }

  return blockers
}

function fishboneCompletion(diagram: RcaDiagram, g: RcaGraph): readonly ClosureBlocker[] {
  const blockers: ClosureBlocker[] = []
  const categories = nodesOfKind(diagram, 'category')

  const missing = FISHBONE_CATEGORIES.filter(
    (c) => !categories.some((node) => node.category === c),
  )
  if (missing.length > 0) {
    blockers.push({
      code: 'rca_categories_missing',
      message:
        `${missing.map((c) => FISHBONE_CATEGORY_LABELS[c]).join(', ')} ` +
        `${missing.length === 1 ? 'is' : 'are'} not on the diagram at all. The method's value is ` +
        `that every category gets considered; a bone that was never drawn was never considered.`,
    })
  }

  // The rule that makes a fishbone worth drawing. A category with no causes is
  // ambiguous between "we looked and found nothing" and "we never looked", and those
  // are opposite statements to an auditor reading the investigation afterwards.
  const unexamined = categories.filter(
    (c) => c.ruledOut !== true && incoming(g, c.id).length === 0,
  )
  if (unexamined.length > 0) {
    const names = unexamined
      .map((c) => (c.category ? FISHBONE_CATEGORY_LABELS[c.category] : 'an unnamed bone'))
      .join(', ')
    blockers.push({
      code: 'rca_categories_unexamined',
      message:
        `${names} ${unexamined.length === 1 ? 'has' : 'have'} no causes and ` +
        `${unexamined.length === 1 ? 'has' : 'have'} not been ruled out. Add what you found, or ` +
        `mark ${unexamined.length === 1 ? 'it' : 'them'} ruled out with what you checked.`,
    })
  }

  return blockers
}

function bowTieCompletion(diagram: RcaDiagram): readonly ClosureBlocker[] {
  const blockers: ClosureBlocker[] = []

  if (nodesOfKind(diagram, 'threat').length === 0) {
    blockers.push({
      code: 'rca_no_threats',
      message: 'No threat is recorded, so the diagram does not say what led to the top event.',
    })
  }
  if (nodesOfKind(diagram, 'consequence').length === 0) {
    blockers.push({
      code: 'rca_no_consequences',
      message: 'No consequence is recorded, so the diagram does not say what the top event caused.',
    })
  }

  const bareThreats = unbarrieredThreats(diagram)
  if (bareThreats.length > 0) {
    blockers.push({
      code: 'rca_unbarriered_threats',
      message:
        `${bareThreats.length} ${bareThreats.length === 1 ? 'threat has' : 'threats have'} no ` +
        `preventive barrier on the pathway. If there genuinely was none, add it as a barrier ` +
        `recorded “not in place” — that absence is the finding, and leaving the pathway blank ` +
        `hides it.`,
    })
  }

  const bareConsequences = unbarrieredConsequences(diagram)
  if (bareConsequences.length > 0) {
    blockers.push({
      code: 'rca_unbarriered_consequences',
      message:
        `${bareConsequences.length} ` +
        `${bareConsequences.length === 1 ? 'consequence has' : 'consequences have'} no ` +
        `mitigative barrier on the pathway.`,
    })
  }

  if (diagram.nodes.some((n) => n.kind === 'barrier' && n.barrierState === undefined)) {
    blockers.push({
      code: 'rca_barrier_states_unrecorded',
      message:
        'Some barriers do not say how they performed. A bow-tie drawn after an event is the ' +
        'record of which defences held, so that field is the analysis rather than a detail.',
    })
  }

  const breaches = unactionedBarrierBreaches(diagram)
  if (breaches.length > 0) {
    blockers.push({
      code: 'rca_barrier_breaches_unactioned',
      message:
        `${breaches.length} ${breaches.length === 1 ? 'barrier' : 'barriers'} failed or was not ` +
        `in place and ${breaches.length === 1 ? 'is' : 'are'} not marked as being acted on. A ` +
        `defence that did not work is the most direct finding a bow-tie produces.`,
    })
  }

  return blockers
}

function faultTreeCompletion(diagram: RcaDiagram, g: RcaGraph): readonly ClosureBlocker[] {
  const blockers: ClosureBlocker[] = []

  // An intermediate event with no gate below it is an abandoned branch. It is not a
  // structural error — mid-edit it is normal — but the tree's cut sets omit whatever
  // was under it, so every conclusion drawn from them understates the failure.
  const undeveloped = diagram.nodes.filter(
    (n) => n.kind === 'intermediate_event' && incoming(g, n.id).length === 0,
  )
  if (undeveloped.length > 0) {
    blockers.push({
      code: 'rca_undeveloped_branches',
      message:
        `${undeveloped.length} intermediate ${undeveloped.length === 1 ? 'event has' : 'events have'} ` +
        `nothing below ${undeveloped.length === 1 ? 'it' : 'them'}. Decompose ` +
        `${undeveloped.length === 1 ? 'it' : 'them'}, or change ` +
        `${undeveloped.length === 1 ? 'it' : 'them'} to an undeveloped event with a reason — ` +
        `until then the cut sets leave out whatever is underneath.`,
    })
  }

  const cutSets = minimalCutSets(diagram)
  if (cutSets.sets.length === 0) {
    blockers.push({
      code: 'rca_no_cut_sets',
      message:
        'No cut set can be derived from this tree, so it does not yet say what combination of ' +
        'failures produces the top event.',
    })
    return blockers
  }
  if (cutSets.truncated) {
    blockers.push({
      code: 'rca_cut_sets_truncated',
      message:
        `The tree produces more than ${CUT_SET_LIMIT} cut sets, so the analysis below is ` +
        `incomplete. Split it into sub-trees against separate top events.`,
    })
  }

  // The finding a fault tree exists to surface. A single point of failure that nobody
  // is acting on means the same one failure would produce the same event tomorrow.
  const unactioned = singlePointFailures(diagram).filter((n) => n.carriedForward !== true)
  if (unactioned.length > 0) {
    blockers.push({
      code: 'rca_single_points_unactioned',
      message:
        `${unactioned.length} ${unactioned.length === 1 ? 'failure' : 'failures'} on this tree ` +
        `${unactioned.length === 1 ? 'causes' : 'cause'} the top event on ` +
        `${unactioned.length === 1 ? 'its' : 'their'} own, with nothing else needing to go ` +
        `wrong, and ${unactioned.length === 1 ? 'is' : 'are'} not marked as being acted on.`,
    })
  }

  return blockers
}

function eventTreeCompletion(diagram: RcaDiagram): readonly ClosureBlocker[] {
  const blockers: ClosureBlocker[] = []

  if (nodesOfKind(diagram, 'pivotal_event').length === 0) {
    blockers.push({
      code: 'rca_no_pivotal_events',
      message:
        'There are no branch points, so the tree does not say which defences were in play ' +
        'after the initiating event.',
    })
  }

  const sequences = eventTreeSequences(diagram)
  if (sequences.length === 0) {
    blockers.push({
      code: 'rca_no_sequences',
      message: 'No path runs from the initiating event to an outcome.',
    })
    return blockers
  }

  const withoutSeverity = nodesOfKind(diagram, 'outcome').filter(
    (n) => n.outcomeSeverity === undefined,
  )
  if (withoutSeverity.length > 0) {
    blockers.push({
      code: 'rca_outcome_severity_unrecorded',
      message:
        `${withoutSeverity.length} ${withoutSeverity.length === 1 ? 'outcome does' : 'outcomes do'} ` +
        `not say how bad ${withoutSeverity.length === 1 ? 'it is' : 'they are'}. Without that the ` +
        `tree ranks nothing.`,
    })
  }

  // The link between the diagram and the incident it belongs to. Every other sequence
  // is a hypothetical; one of them is what happened, and if the tree does not say which,
  // it is a study rather than an investigation.
  const actual = sequences.filter((s) => s.actual)
  if (actual.length === 0) {
    blockers.push({
      code: 'rca_actual_sequence_unmarked',
      message:
        'No outcome is marked as the one that actually happened, so the tree does not connect ' +
        'to this incident.',
    })
  } else if (actual.length > 1) {
    blockers.push({
      code: 'rca_several_actual_sequences',
      message:
        `${actual.length} outcomes are marked as what actually happened. One incident followed ` +
        `one sequence.`,
    })
  }

  return blockers
}

// ── Layout ───────────────────────────────────────────────────────────────────
//
// Positions are computed, never stored — see the file header. Coordinates are the
// CENTRE of a node box, in the same abstract units as RCA_NODE_WIDTH, so a renderer
// can draw an edge as a straight line between two centres without knowing anything
// about the notation.

export const RCA_NODE_WIDTH = 168
export const RCA_NODE_HEIGHT = 52
const COLUMN_GAP = 96
const ROW_GAP = 20
const COLUMN_PITCH = RCA_NODE_WIDTH + COLUMN_GAP
const ROW_PITCH = RCA_NODE_HEIGHT + ROW_GAP
const MARGIN = 40

export interface RcaNodePosition {
  readonly nodeId: string
  readonly x: number
  readonly y: number
}

export interface RcaLayout {
  readonly positions: readonly RcaNodePosition[]
  readonly width: number
  readonly height: number
}

export const positionMap = (layout: RcaLayout): ReadonlyMap<string, RcaNodePosition> =>
  new Map(layout.positions.map((p) => [p.nodeId, p]))

interface Slot {
  /** Distance along the axis of the method: depth for a tree, column for a bow-tie. */
  readonly depth: number
  /** Position across it, in rows. */
  readonly row: number
}

/**
 * Lay out a tree so parents sit centred over their children and leaves never overlap.
 *
 * `childrenOf` returns the nodes one step further from the root in the method's own
 * sense, already in the order they should appear — for an event tree that is success
 * before failure, because a reader assumes the upper branch is the one where the
 * defence worked and swapping them inverts the diagram's message.
 */
function tidyTree(
  rootId: string,
  childrenOf: (id: string) => readonly string[],
): Map<string, Slot> {
  const slots = new Map<string, Slot>()
  let nextRow = 0

  const place = (id: string, depth: number, seen: ReadonlySet<string>): number => {
    if (seen.has(id)) return nextRow
    const nextSeen = new Set(seen).add(id)
    const children = childrenOf(id).filter((c) => !nextSeen.has(c))

    if (children.length === 0) {
      const row = nextRow
      nextRow += 1
      slots.set(id, { depth, row })
      return row
    }

    const childRows = children.map((child) => place(child, depth + 1, nextSeen))
    const first = childRows[0] ?? nextRow
    const last = childRows[childRows.length - 1] ?? first
    const row = (first + last) / 2
    slots.set(id, { depth, row })
    return row
  }

  place(rootId, 0, new Set())
  return slots
}

/** Park nodes the traversal never reached, so a detached box is still fixable. */
function parkUnplaced(diagram: RcaDiagram, slots: Map<string, Slot>): void {
  let row = Math.max(-1, ...[...slots.values()].map((s) => s.row)) + 2
  for (const node of diagram.nodes) {
    if (slots.has(node.id)) continue
    slots.set(node.id, { depth: 0, row })
    row += 1
  }
}

function fromSlots(
  diagram: RcaDiagram,
  slots: Map<string, Slot>,
  orientation: 'right' | 'up',
): RcaLayout {
  parkUnplaced(diagram, slots)

  const positions: RcaNodePosition[] = []
  const depths = [...slots.values()].map((s) => s.depth)
  const maxDepth = Math.max(0, ...depths)

  for (const [nodeId, slot] of slots) {
    // Depth runs rightward for a chain and downward for a fault tree, where the top
    // event belongs at the top with its inputs beneath — the published form of the
    // notation, and the opposite of the reference implementation, whose fault-tree
    // arrows ran from the top event down to its own causes.
    const along = slot.depth
    const across = slot.row
    positions.push(
      orientation === 'right'
        ? {
            nodeId,
            x: MARGIN + RCA_NODE_WIDTH / 2 + along * COLUMN_PITCH,
            y: MARGIN + RCA_NODE_HEIGHT / 2 + across * ROW_PITCH,
          }
        : {
            nodeId,
            x: MARGIN + RCA_NODE_WIDTH / 2 + across * (RCA_NODE_WIDTH + 32),
            y: MARGIN + RCA_NODE_HEIGHT / 2 + along * (RCA_NODE_HEIGHT + 56),
          },
    )
  }

  const rows = [...slots.values()].map((s) => s.row)
  const maxRow = Math.max(0, ...rows)

  return orientation === 'right'
    ? {
        positions,
        width: MARGIN * 2 + RCA_NODE_WIDTH + maxDepth * COLUMN_PITCH,
        height: MARGIN * 2 + RCA_NODE_HEIGHT + maxRow * ROW_PITCH,
      }
    : {
        positions,
        width: MARGIN * 2 + RCA_NODE_WIDTH + maxRow * (RCA_NODE_WIDTH + 32),
        height: MARGIN * 2 + RCA_NODE_HEIGHT + maxDepth * (RCA_NODE_HEIGHT + 56),
      }
}

/**
 * Positions for every node, in the notation its method is read in.
 *
 * Total rather than best-effort: every node in the diagram gets a position, including
 * ones the traversal could not reach from the root. A detached node with no position
 * would be invisible, and the completeness rules ask the user to attach or delete it —
 * which is impossible if it cannot be seen.
 */
export function layoutRca(diagram: RcaDiagram): RcaLayout {
  const g = buildGraph(diagram)

  switch (diagram.method) {
    case 'five_why': {
      // Problem on the left, whys reading rightward — the order they are asked in, even
      // though the arrows point back the other way.
      const problem = nodesOfKind(diagram, 'problem')[0]
      if (!problem) return fromSlots(diagram, new Map(), 'right')
      const slots = tidyTree(problem.id, (id) => incoming(g, id).map((e) => e.from))
      return fromSlots(diagram, slots, 'right')
    }
    case 'fault_tree': {
      const topEvent = nodesOfKind(diagram, 'top_event')[0]
      if (!topEvent) return fromSlots(diagram, new Map(), 'up')
      const slots = tidyTree(topEvent.id, (id) => incoming(g, id).map((e) => e.from))
      return fromSlots(diagram, slots, 'up')
    }
    case 'event_tree': {
      const start = nodesOfKind(diagram, 'initiating_event')[0]
      if (!start) return fromSlots(diagram, new Map(), 'right')
      const slots = tidyTree(start.id, (id) => branchOrder(g, id))
      return fromSlots(diagram, slots, 'right')
    }
    case 'fishbone':
      return fishboneLayout(diagram, g)
    case 'bow_tie':
      return bowTieLayout(diagram, g)
  }
}

/** Success above failure, always. The convention carries meaning. */
function branchOrder(g: RcaGraph, id: string): readonly string[] {
  const out = outgoing(g, id)
  const rank: Readonly<Record<RcaEdgeKind, number>> = {
    causes: 0,
    success: 1,
    failure: 2,
    defeats: 3,
  }
  return [...out].sort((a, b) => rank[a.kind] - rank[b.kind]).map((e) => e.to)
}

/**
 * The fish.
 *
 * The effect sits at the right-hand end of a horizontal spine. Bones alternate above
 * and below it, and causes run outward from their bone away from the spine. The
 * alternation is not decoration: it is what keeps a six-category diagram readable at
 * the width of a screen, and it is why this layout is bespoke rather than a tree.
 */
function fishboneLayout(diagram: RcaDiagram, g: RcaGraph): RcaLayout {
  const SPINE_OFFSET = ROW_PITCH * 1.6
  const CAUSE_INDENT = 44

  const effect = nodesOfKind(diagram, 'effect')[0]
  const categories = nodesOfKind(diagram, 'category')

  const positions: RcaNodePosition[] = []
  const placed = new Set<string>()

  // Depth of the deepest cause chain decides how far each bone needs to reach, and
  // therefore how much vertical room a side takes.
  let maxAbove = 0
  let maxBelow = 0

  const bones = categories.map((category, index) => ({
    category,
    above: index % 2 === 0,
    column: Math.floor(index / 2),
  }))
  const columns = Math.max(1, ...bones.map((b) => b.column + 1))

  const spineY = 0 // adjusted to a positive canvas after all offsets are known
  const effectX = MARGIN + RCA_NODE_WIDTH / 2 + columns * COLUMN_PITCH

  const raw: Array<{ nodeId: string; x: number; y: number }> = []

  if (effect) {
    raw.push({ nodeId: effect.id, x: effectX, y: spineY })
    placed.add(effect.id)
  }

  for (const bone of bones) {
    const boneX = MARGIN + RCA_NODE_WIDTH / 2 + bone.column * COLUMN_PITCH
    const direction = bone.above ? -1 : 1
    const boneY = spineY + direction * SPINE_OFFSET
    raw.push({ nodeId: bone.category.id, x: boneX, y: boneY })
    placed.add(bone.category.id)

    // Causes stack outward from the bone, indenting per level of sub-cause so a
    // sub-cause reads as belonging to the cause above it.
    let slot = 0
    const walk = (parentId: string, depth: number): void => {
      for (const edge of incoming(g, parentId)) {
        const child = g.byId.get(edge.from)
        if (!child || placed.has(child.id)) continue
        slot += 1
        placed.add(child.id)
        raw.push({
          nodeId: child.id,
          x: boneX - depth * CAUSE_INDENT,
          y: boneY + direction * slot * ROW_PITCH,
        })
        walk(child.id, depth + 1)
      }
    }
    walk(bone.category.id, 1)

    const extent = SPINE_OFFSET + slot * ROW_PITCH
    if (bone.above) maxAbove = Math.max(maxAbove, extent)
    else maxBelow = Math.max(maxBelow, extent)
  }

  let parkY = maxBelow + ROW_PITCH * 2
  for (const node of diagram.nodes) {
    if (placed.has(node.id)) continue
    parkY += ROW_PITCH
    raw.push({ nodeId: node.id, x: MARGIN + RCA_NODE_WIDTH / 2, y: parkY })
  }
  const maxParked = Math.max(maxBelow, parkY)

  // Shift everything down so the topmost bone clears the canvas edge.
  const shift = MARGIN + RCA_NODE_HEIGHT / 2 + maxAbove
  for (const p of raw) positions.push({ nodeId: p.nodeId, x: p.x, y: p.y + shift })

  return {
    positions,
    width: effectX + RCA_NODE_WIDTH / 2 + MARGIN,
    height: shift + maxParked + RCA_NODE_HEIGHT / 2 + MARGIN,
  }
}

/**
 * The bow.
 *
 * The top event is the knot in the middle. Distance to it decides the column, and the
 * SIGN of that distance decides the side — which is the same quantity the validity
 * rules use to tell a preventive barrier from a mitigative one, so a barrier that
 * validates as being on the prevention side is drawn there and cannot look otherwise.
 * Escalation pathways hang below the body, because drawing them inline would push the
 * two wings apart and lose the shape the method is named for.
 */
function bowTieLayout(diagram: RcaDiagram, g: RcaGraph): RcaLayout {
  const topEvent = nodesOfKind(diagram, 'top_event')[0]
  if (!topEvent) return fromSlots(diagram, new Map(), 'right')

  // Longest path, not shortest: a barrier two steps from the top event must sit in a
  // column further out than one that is a single step away, or the arrow between them
  // would run backwards.
  const distance = new Map<string, number>([[topEvent.id, 0]])

  const measure = (
    id: string,
    step: number,
    edgesOf: (nodeId: string) => readonly RcaEdge[],
    nextOf: (edge: RcaEdge) => string,
    seen: ReadonlySet<string>,
  ): void => {
    if (seen.has(id)) return
    const nextSeen = new Set(seen).add(id)
    for (const edge of edgesOf(id)) {
      if (edge.kind !== 'causes') continue
      const next = nextOf(edge)
      const proposed = (distance.get(id) ?? 0) + step
      const current = distance.get(next)
      if (current === undefined || Math.abs(proposed) > Math.abs(current)) {
        distance.set(next, proposed)
      }
      measure(next, step, edgesOf, nextOf, nextSeen)
    }
  }

  measure(topEvent.id, -1, (id) => incoming(g, id), (e) => e.from, new Set())
  measure(topEvent.id, 1, (id) => outgoing(g, id), (e) => e.to, new Set())

  const byColumn = new Map<number, string[]>()
  for (const node of diagram.nodes) {
    // Escalation pathways are laid out separately, under the barrier they attack.
    if (node.kind === 'escalation_factor' || node.barrierKind === 'escalation_control') continue
    const column = distance.get(node.id)
    if (column === undefined) continue
    const list = byColumn.get(column)
    if (list) list.push(node.id)
    else byColumn.set(column, [node.id])
  }

  const columns = [...byColumn.keys()].sort((a, b) => a - b)
  const leftmost = Math.min(0, ...columns)
  const rightmost = Math.max(0, ...columns)
  const tallest = Math.max(1, ...[...byColumn.values()].map((l) => l.length))

  const positions: RcaNodePosition[] = []
  const placed = new Set<string>()
  const columnX = (column: number): number =>
    MARGIN + RCA_NODE_WIDTH / 2 + (column - leftmost) * COLUMN_PITCH
  const centreRow = (tallest - 1) / 2

  for (const column of columns) {
    const ids = byColumn.get(column) ?? []
    const offset = (ids.length - 1) / 2
    ids.forEach((id, index) => {
      positions.push({
        nodeId: id,
        x: columnX(column),
        y: MARGIN + RCA_NODE_HEIGHT / 2 + (centreRow - offset + index) * ROW_PITCH,
      })
      placed.add(id)
    })
  }

  // Escalation rows sit under the body, each factor and its controls in the column of
  // the barrier they end at, so the vertical alignment does the explaining.
  let escalationRow = tallest + 0.5
  for (const node of diagram.nodes) {
    if (placed.has(node.id)) continue
    const target = reachableFrom(g, node.id, ['defeats'])
    let column = leftmost
    for (const id of target) {
      const found = distance.get(id)
      if (found !== undefined) column = found
    }
    escalationRow += 1
    positions.push({
      nodeId: node.id,
      x: columnX(column),
      y: MARGIN + RCA_NODE_HEIGHT / 2 + escalationRow * ROW_PITCH,
    })
  }

  return {
    positions,
    width: MARGIN * 2 + RCA_NODE_WIDTH + (rightmost - leftmost) * COLUMN_PITCH,
    height: MARGIN * 2 + RCA_NODE_HEIGHT + escalationRow * ROW_PITCH,
  }
}
