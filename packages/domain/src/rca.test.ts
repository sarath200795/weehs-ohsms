import { describe, expect, it } from 'vitest'
import {
  CUT_SET_LIMIT,
  FISHBONE_CATEGORIES,
  FISHBONE_CATEGORY_LABELS,
  MIN_GATE_INPUTS,
  MIN_WHY_DEPTH,
  RCA_BARRIER_KINDS,
  RCA_BARRIER_STATES,
  RCA_EDGE_KINDS,
  RCA_GATE_TYPES,
  RCA_METHOD_IDS,
  RCA_METHOD_LABELS,
  RCA_METHOD_SHAPES,
  RCA_NODE_KINDS,
  RCA_NODE_KIND_LABELS,
  RCA_SEALED_FIELDS,
  allowedEdgeKinds,
  allowedNodeKinds,
  emptyRcaDiagram,
  eventTreeSequences,
  isBarrierBreach,
  isFishboneCategory,
  isRcaMethod,
  layoutRca,
  minimalCutSets,
  newRcaEdge,
  newRcaNode,
  openWhyEnds,
  positionMap,
  rcaComplete,
  rcaCompletionBlockers,
  rcaLabelGaps,
  rcaMethodFromLabel,
  rcaStructureViolations,
  rcaSummary,
  singlePointFailures,
  unactionedBarrierBreaches,
  unbarrieredConsequences,
  unbarrieredThreats,
  whyDepth,
  type RcaDiagram,
  type RcaEdge,
  type RcaEdgeKind,
  type RcaMethod,
  type RcaNode,
  type RcaNodeKind,
} from './rca'
import { defaultSchemaFor } from './schema-defaults'

/** The `rcaMethod` options as the incident form actually offers them. */
const SCHEMA_METHOD_OPTIONS =
  defaultSchemaFor('incidents')?.fields.find((f) => f.key === 'rcaMethod')?.options ?? []

// ─────────────────────────────────────────────────────────────────────────────
// The five methods are five different claims about how an incident happened, and
// nearly every test here exists because the generic version of the rule would let
// a diagram assert something untrue: a gate with one input, a mitigative barrier
// on the prevention side, an event tree with only the branch where the defence
// failed. Structural rules and completeness rules are tested separately because
// they run in different places — the server can only run the first.
// ─────────────────────────────────────────────────────────────────────────────

// ── Fixtures ─────────────────────────────────────────────────────────────────

type NodeExtras = Partial<Omit<RcaNode, 'id' | 'kind'>>

/** Label defaults to the id so a fixture never trips `rcaLabelGaps` by accident. */
function n(id: string, kind: RcaNodeKind, extra: NodeExtras = {}): RcaNode {
  const { label, ...rest } = extra
  return { id, kind, label: label ?? id, ...rest }
}

function e(
  id: string,
  from: string,
  to: string,
  kind: RcaEdgeKind = 'causes',
  probability?: number,
): RcaEdge {
  return probability === undefined ? { id, from, to, kind } : { id, from, to, kind, probability }
}

const d = (method: RcaMethod, nodes: RcaNode[], edges: RcaEdge[]): RcaDiagram => ({
  incidentId: 'inc_1',
  method,
  nodes,
  edges,
})

const codes = (items: readonly { readonly code: string }[]): string[] => items.map((i) => i.code)

/** A counter-backed source so seeded ids differ. Math.random is never called. */
function seededRandom(): () => number {
  let seed = 1
  return () => {
    seed = (seed * 9301 + 49297) % 233280
    return seed / 233280
  }
}

const NOW = Date.UTC(2026, 7, 18, 9, 0, 0)

// A five-deep chain ending in something the organisation can act on.
const FIVE_WHY_COMPLETE = d(
  'five_why',
  [
    n('p', 'problem'),
    n('w1', 'why'),
    n('w2', 'why'),
    n('w3', 'why'),
    n('w4', 'why'),
    n('w5', 'why', { carriedForward: true }),
  ],
  [
    e('e1', 'w1', 'p'),
    e('e2', 'w2', 'w1'),
    e('e3', 'w3', 'w2'),
    e('e4', 'w4', 'w3'),
    e('e5', 'w5', 'w4'),
  ],
)

/** Every category present, one carrying a real cause, the rest ruled out with a note. */
function fishboneComplete(): RcaDiagram {
  const nodes: RcaNode[] = [n('effect', 'effect')]
  const edges: RcaEdge[] = []
  for (const category of FISHBONE_CATEGORIES) {
    const id = `cat_${category}`
    const ruledOut = category !== 'method'
    nodes.push(
      n(id, 'category', {
        category,
        label: FISHBONE_CATEGORY_LABELS[category],
        ...(ruledOut ? { ruledOut: true, note: 'Checked against the permit and the log.' } : {}),
      }),
    )
    edges.push(e(`sp_${category}`, id, 'effect'))
  }
  nodes.push(n('c1', 'cause', { carriedForward: true }))
  edges.push(e('b1', 'c1', 'cat_method'))
  return d('fishbone', nodes, edges)
}

// hazard → top; threat → preventive barrier → top; top → mitigative barrier → consequence.
function bowTieComplete(): RcaDiagram {
  return d(
    'bow_tie',
    [
      n('hz', 'hazard'),
      n('top', 'top_event'),
      n('th', 'threat'),
      n('bp', 'barrier', { barrierKind: 'preventive', barrierState: 'effective' }),
      n('bm', 'barrier', { barrierKind: 'mitigative', barrierState: 'effective' }),
      n('cq', 'consequence', { carriedForward: true }),
    ],
    [
      e('h1', 'hz', 'top'),
      e('t1', 'th', 'bp'),
      e('t2', 'bp', 'top'),
      e('m1', 'top', 'bm'),
      e('m2', 'bm', 'cq'),
    ],
  )
}

// top ← OR ← { intermediate ← AND ← {b1,b2}, b3 }.
// Cut sets: {b3} on its own, and {b1,b2} together.
function faultTreeComplete(): RcaDiagram {
  return d(
    'fault_tree',
    [
      n('top', 'top_event'),
      n('g1', 'gate', { gateType: 'or' }),
      n('i1', 'intermediate_event'),
      n('g2', 'gate', { gateType: 'and' }),
      n('b1', 'basic_event'),
      n('b2', 'basic_event'),
      n('b3', 'basic_event', { carriedForward: true }),
    ],
    [
      e('x1', 'g1', 'top'),
      e('x2', 'i1', 'g1'),
      e('x3', 'b3', 'g1'),
      e('x4', 'g2', 'i1'),
      e('x5', 'b1', 'g2'),
      e('x6', 'b2', 'g2'),
    ],
  )
}

// init → alarm; alarm succeeds → sprinkler; alarm fails → major outcome.
function eventTreeComplete(): RcaDiagram {
  return d(
    'event_tree',
    [
      n('init', 'initiating_event'),
      n('p1', 'pivotal_event', { carriedForward: true }),
      n('p2', 'pivotal_event'),
      n('o_none', 'outcome', { outcomeSeverity: 'none' }),
      n('o_serious', 'outcome', { outcomeSeverity: 'serious', actual: true }),
      n('o_major', 'outcome', { outcomeSeverity: 'major' }),
    ],
    [
      e('s0', 'init', 'p1'),
      e('s1', 'p1', 'p2', 'success', 0.9),
      e('f1', 'p1', 'o_major', 'failure', 0.1),
      e('s2', 'p2', 'o_none', 'success', 0.8),
      e('f2', 'p2', 'o_serious', 'failure', 0.2),
    ],
  )
}

const complete = (diagram: RcaDiagram) => rcaCompletionBlockers({ diagram, labelGapCount: 0 })

// ── Methods ──────────────────────────────────────────────────────────────────

describe('methods', () => {
  it('labels every method id', () => {
    for (const id of RCA_METHOD_IDS) expect(RCA_METHOD_LABELS[id]).toBeTruthy()
  })

  it('matches the option strings the incident schema actually offers', () => {
    // Pinned against the real schema rather than against a copy of the strings. If these
    // drift, an incident's rcaMethod resolves to null and the user is offered no canvas
    // at all — with nothing anywhere saying why.
    expect(SCHEMA_METHOD_OPTIONS.length).toBe(RCA_METHOD_IDS.length)
    expect([...SCHEMA_METHOD_OPTIONS].sort()).toEqual(Object.values(RCA_METHOD_LABELS).sort())
  })

  it('resolves every option the incident form can produce', () => {
    for (const option of SCHEMA_METHOD_OPTIONS) {
      expect(rcaMethodFromLabel(option)).not.toBe(null)
    }
  })

  it('resolves a stored label to a method id, forgiving case and padding', () => {
    // These strings have been hand-edited in org schemas, so an exact-match lookup would
    // orphan diagrams over a stray capital.
    expect(rcaMethodFromLabel('Fishbone (Ishikawa)')).toBe('fishbone')
    expect(rcaMethodFromLabel('  Fault Tree Analysis  ')).toBe('fault_tree')
    expect(rcaMethodFromLabel('  fault tree analysis  ')).toBe('fault_tree')
    expect(rcaMethodFromLabel('BOW-TIE ANALYSIS')).toBe('bow_tie')
  })

  it('accepts an id as well as a label, so a stored id round-trips', () => {
    expect(rcaMethodFromLabel('event_tree')).toBe('event_tree')
  })

  it('returns null rather than guessing at an unknown method', () => {
    // Defaulting to 5-Why would apply chain rules to a fault tree and report confident
    // nonsense, which is worse than reporting nothing.
    expect(rcaMethodFromLabel('Barrier Analysis')).toBe(null)
    expect(rcaMethodFromLabel('')).toBe(null)
    expect(rcaMethodFromLabel(null)).toBe(null)
    expect(rcaMethodFromLabel(42)).toBe(null)
  })

  it('recognises method ids', () => {
    expect(isRcaMethod('fishbone')).toBe(true)
    expect(isRcaMethod('Fishbone (Ishikawa)')).toBe(false)
  })

  it('gives every method a distinct shape', () => {
    for (const id of RCA_METHOD_IDS) {
      const shape = RCA_METHOD_SHAPES[id]
      expect(shape.method).toBe(id)
      expect(shape.nodeKinds.length).toBeGreaterThan(0)
      expect(shape.nodeKinds).toContain(shape.rootKind)
      expect(shape.guidance).not.toBe('')
      for (const kind of shape.nodeKinds) expect(RCA_NODE_KINDS).toContain(kind)
      for (const kind of shape.edgeKinds) expect(RCA_EDGE_KINDS).toContain(kind)
    }
  })

  it('confines success/failure to the event tree and defeats to the bow-tie', () => {
    // These two are the edge kinds that change meaning; leaking them into a method that
    // cannot read them would produce a diagram nothing validates.
    for (const id of RCA_METHOD_IDS) {
      const kinds = allowedEdgeKinds(id)
      expect(kinds.includes('success')).toBe(id === 'event_tree')
      expect(kinds.includes('failure')).toBe(id === 'event_tree')
      expect(kinds.includes('defeats')).toBe(id === 'bow_tie')
    }
  })

  it('labels every node kind', () => {
    for (const kind of RCA_NODE_KINDS) expect(RCA_NODE_KIND_LABELS[kind]).toBeTruthy()
  })

  it('seals the prose and nothing else', () => {
    // The split the whole design rests on: the server can check the analysis without
    // being able to read a word about a named person.
    expect(RCA_SEALED_FIELDS.map((f) => f.path)).toEqual(['nodes[].label', 'nodes[].note'])
    for (const field of RCA_SEALED_FIELDS) {
      expect(field.keyClass).toBe('general')
      // Never a concrete index — see packages/crypto/src/envelope.ts.
      expect(field.path).not.toMatch(/\[\d/)
    }
  })
})

// ── Construction ─────────────────────────────────────────────────────────────

describe('construction', () => {
  it('mints node ids without reading a clock', () => {
    const node = newRcaNode({ kind: 'why', label: 'because' }, NOW, seededRandom())
    expect(node.id.startsWith('rn_')).toBe(true)
    expect(node.kind).toBe('why')
  })

  it('mints edge ids under their own prefix', () => {
    const edge = newRcaEdge({ from: 'a', to: 'b', kind: 'causes' }, NOW, seededRandom())
    expect(edge.id.startsWith('re_')).toBe(true)
  })

  it('produces the same ids for the same inputs, so tests are reproducible', () => {
    const a = newRcaNode({ kind: 'why', label: 'x' }, NOW, seededRandom())
    const b = newRcaNode({ kind: 'why', label: 'x' }, NOW, seededRandom())
    expect(a.id).toBe(b.id)
  })

  it('seeds a 5-Why with the problem statement only', () => {
    const diagram = emptyRcaDiagram('inc_1', 'five_why', NOW, seededRandom())
    expect(diagram.nodes.map((x) => x.kind)).toEqual(['problem'])
    expect(diagram.edges).toEqual([])
  })

  it('seeds a fishbone with all six bones already on the spine', () => {
    // The discipline of the method is walking every category, so the categories are the
    // default state rather than something a facilitator has to remember to add.
    const diagram = emptyRcaDiagram('inc_1', 'fishbone', NOW, seededRandom())
    const categories = diagram.nodes.filter((x) => x.kind === 'category')
    expect(categories).toHaveLength(FISHBONE_CATEGORIES.length)
    expect(categories.map((c) => c.category).sort()).toEqual([...FISHBONE_CATEGORIES].sort())
    expect(diagram.edges).toHaveLength(FISHBONE_CATEGORIES.length)
  })

  it('gives every seeded node a distinct id', () => {
    const diagram = emptyRcaDiagram('inc_1', 'fishbone', NOW, seededRandom())
    const ids = new Set(diagram.nodes.map((x) => x.id))
    expect(ids.size).toBe(diagram.nodes.length)
    expect(new Set(diagram.edges.map((x) => x.id)).size).toBe(diagram.edges.length)
  })

  it('seeds a bow-tie with a hazard already attached to the top event', () => {
    const diagram = emptyRcaDiagram('inc_1', 'bow_tie', NOW, seededRandom())
    expect(diagram.nodes.map((x) => x.kind).sort()).toEqual(['hazard', 'top_event'])
    expect(diagram.edges).toHaveLength(1)
  })

  it('seeds a fault tree and an event tree with their single root', () => {
    expect(emptyRcaDiagram('inc_1', 'fault_tree', NOW, seededRandom()).nodes[0]?.kind).toBe(
      'top_event',
    )
    expect(emptyRcaDiagram('inc_1', 'event_tree', NOW, seededRandom()).nodes[0]?.kind).toBe(
      'initiating_event',
    )
  })

  it('seeds every method with a structurally valid diagram', () => {
    // A canvas that opens already complaining teaches people to ignore the complaints.
    for (const method of RCA_METHOD_IDS) {
      const diagram = emptyRcaDiagram('inc_1', method, NOW, seededRandom())
      expect(codes(rcaStructureViolations(diagram))).toEqual([])
    }
  })
})

// ── Identity ─────────────────────────────────────────────────────────────────

describe('identity', () => {
  it('refuses two nodes sharing an id', () => {
    // The whole reason ids are required — see the header of action.ts. Two nodes under
    // one handle means an edit lands on whichever the lookup happened to find.
    const diagram = d('five_why', [n('p', 'problem'), n('p', 'why')], [])
    expect(codes(rcaStructureViolations(diagram))).toContain('duplicate_node_id')
  })

  it('refuses two edges sharing an id', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w1', 'why'), n('w2', 'why')],
      [e('same', 'w1', 'p'), e('same', 'w2', 'w1')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('duplicate_edge_id')
  })

  it('refuses a blank id', () => {
    const diagram = d('five_why', [n('p', 'problem'), n('  ', 'why')], [])
    expect(codes(rcaStructureViolations(diagram))).toContain('blank_node_id')
  })

  it('reports a link to a node that is not on the diagram', () => {
    const diagram = d('five_why', [n('p', 'problem')], [e('e1', 'ghost', 'p')])
    expect(codes(rcaStructureViolations(diagram))).toContain('dangling_edge')
  })

  it('refuses a node that causes itself', () => {
    const diagram = d('five_why', [n('p', 'problem'), n('w', 'why')], [e('e1', 'w', 'w')])
    expect(codes(rcaStructureViolations(diagram))).toContain('self_link')
  })

  it('refuses the same link twice', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w', 'why')],
      [e('e1', 'w', 'p'), e('e2', 'w', 'p')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('duplicate_link')
  })

  it('refuses a probability outside 0–1', () => {
    const base = eventTreeComplete()
    const diagram = { ...base, edges: [...base.edges, e('bad', 'p1', 'o_none', 'success', 1.4)] }
    expect(codes(rcaStructureViolations(diagram))).toContain('probability_out_of_range')
  })

  it('names the offending node by id, never by position', () => {
    const diagram = d('five_why', [n('p', 'problem'), n('loose', 'why')], [])
    const violation = rcaStructureViolations(diagram).find((v) => v.code === 'why_explains_nothing')
    expect(violation?.nodeId).toBe('loose')
  })
})

// ── Rules common to every method ─────────────────────────────────────────────

describe('common structure', () => {
  it('refuses a node kind the method has no meaning for', () => {
    const diagram = d('five_why', [n('p', 'problem'), n('g', 'gate', { gateType: 'and' })], [])
    expect(codes(rcaStructureViolations(diagram))).toContain('node_kind_not_in_method')
  })

  it('refuses an edge kind the method has no meaning for', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w', 'why')],
      [e('e1', 'w', 'p', 'success')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('edge_kind_not_in_method')
  })

  it('refuses a loop', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('a', 'why'), n('b', 'why')],
      [e('e1', 'a', 'b'), e('e2', 'b', 'a')],
    )
    const found = rcaStructureViolations(diagram)
    expect(codes(found)).toContain('cycle')
    // Both members of the loop are named, so the user can see the whole loop at once.
    expect(found.filter((v) => v.code === 'cycle').map((v) => v.nodeId).sort()).toEqual(['a', 'b'])
  })

  it('stops after a loop rather than piling on consequences of it', () => {
    // A cyclic graph makes most per-method rules produce nonsense, and burying the one
    // real problem under twenty derived ones is how people learn to ignore the list.
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('a', 'why'), n('b', 'why')],
      [e('e1', 'a', 'b'), e('e2', 'b', 'a')],
    )
    expect(new Set(codes(rcaStructureViolations(diagram)))).toEqual(new Set(['cycle']))
  })

  it('accepts every complete fixture', () => {
    for (const diagram of [
      FIVE_WHY_COMPLETE,
      fishboneComplete(),
      bowTieComplete(),
      faultTreeComplete(),
      eventTreeComplete(),
    ]) {
      expect(codes(rcaStructureViolations(diagram))).toEqual([])
    }
  })

  it('reports every problem at once rather than the first', () => {
    const diagram = d('five_why', [n('a', 'why'), n('b', 'why')], [])
    const found = codes(rcaStructureViolations(diagram))
    expect(found).toContain('missing_problem')
    expect(found.filter((c) => c === 'why_explains_nothing')).toHaveLength(2)
  })
})

// ── 5-Why ────────────────────────────────────────────────────────────────────

describe('5-Why', () => {
  it('needs a problem statement', () => {
    expect(codes(rcaStructureViolations(d('five_why', [], [])))).toContain('missing_problem')
  })

  it('refuses a second problem statement', () => {
    const diagram = d('five_why', [n('p1', 'problem'), n('p2', 'problem')], [])
    expect(codes(rcaStructureViolations(diagram))).toContain('multiple_problem')
  })

  it('refuses anything leading out of the problem statement', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w', 'why')],
      [e('e1', 'p', 'w')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('problem_explains_something')
  })

  it('refuses an answer attached to nothing', () => {
    const diagram = d('five_why', [n('p', 'problem'), n('w', 'why')], [])
    expect(codes(rcaStructureViolations(diagram))).toContain('why_explains_nothing')
  })

  it('refuses one answer explaining two things', () => {
    // The honest boundary of the method: a shared cause is real, but a 5-Why cannot say
    // whether both effects were needed or either sufficed. That question is a gate.
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w1', 'why'), n('w2', 'why')],
      [e('e1', 'w1', 'p'), e('e2', 'w2', 'p'), e('e3', 'w1', 'w2')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('why_explains_several')
  })

  it('allows branching, because two independent causes is not the same as a merge', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('a', 'why'), n('b', 'why')],
      [e('e1', 'a', 'p'), e('e2', 'b', 'p')],
    )
    expect(codes(rcaStructureViolations(diagram))).toEqual([])
  })

  it('measures the depth of the longest chain', () => {
    expect(whyDepth(FIVE_WHY_COMPLETE)).toBe(5)
    expect(whyDepth(d('five_why', [n('p', 'problem')], []))).toBe(0)
  })

  it('measures depth, not node count', () => {
    // The reference implementation validated `nodes.length >= 4`, which four unconnected
    // boxes satisfy. Depth is the thing the method is named after.
    const flat = d(
      'five_why',
      [n('p', 'problem'), n('a', 'why'), n('b', 'why'), n('c', 'why'), n('d', 'why')],
      [e('e1', 'a', 'p'), e('e2', 'b', 'p'), e('e3', 'c', 'p'), e('e4', 'd', 'p')],
    )
    expect(flat.nodes).toHaveLength(5)
    expect(whyDepth(flat)).toBe(1)
  })

  it('reports depth as 0 for another method, so a caller cannot read it as meaningful', () => {
    expect(whyDepth(faultTreeComplete())).toBe(0)
  })

  it('lists open ends nobody has committed to acting on', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('a', 'why'), n('b', 'why', { carriedForward: true })],
      [e('e1', 'a', 'p'), e('e2', 'b', 'p')],
    )
    expect(openWhyEnds(diagram).map((x) => x.id)).toEqual(['a'])
  })

  it('is complete at five whys ending in something being acted on', () => {
    expect(complete(FIVE_WHY_COMPLETE)).toEqual([])
    expect(rcaComplete({ diagram: FIVE_WHY_COMPLETE, labelGapCount: 0 })).toBe(true)
  })

  it('blocks a chain nobody has started', () => {
    const diagram = d('five_why', [n('p', 'problem', { carriedForward: true })], [])
    expect(codes(complete(diagram))).toContain('rca_no_whys')
  })

  it('blocks a chain that stops at the immediate cause', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w1', 'why'), n('w2', 'why', { carriedForward: true })],
      [e('e1', 'w1', 'p'), e('e2', 'w2', 'w1')],
    )
    const found = codes(complete(diagram))
    expect(found).toContain('rca_shallow_why_chain')
    expect(MIN_WHY_DEPTH).toBe(5)
  })

  it('blocks an unanswered open end', () => {
    const base = FIVE_WHY_COMPLETE
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('w6', 'why')],
      edges: [...base.edges, e('e6', 'w6', 'w1')],
    }
    expect(codes(complete(diagram))).toContain('rca_open_why_ends')
  })
})

// ── Fishbone ─────────────────────────────────────────────────────────────────

describe('Fishbone', () => {
  it('needs an effect at the head', () => {
    expect(codes(rcaStructureViolations(d('fishbone', [], [])))).toContain('missing_effect')
  })

  it('refuses anything leading out of the effect', () => {
    const diagram = d(
      'fishbone',
      [n('effect', 'effect'), n('cat', 'category', { category: 'people' })],
      [e('e1', 'effect', 'cat')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('effect_leads_somewhere')
  })

  it('refuses a bone with no category chosen', () => {
    const diagram = d(
      'fishbone',
      [n('effect', 'effect'), n('cat', 'category')],
      [e('e1', 'cat', 'effect')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('category_unset')
  })

  it('refuses two bones for one category', () => {
    // Two bones split the causes for a category, so a reader checking whether Machine was
    // considered finds one of them and stops.
    const diagram = d(
      'fishbone',
      [
        n('effect', 'effect'),
        n('c1', 'category', { category: 'machine' }),
        n('c2', 'category', { category: 'machine' }),
      ],
      [e('e1', 'c1', 'effect'), e('e2', 'c2', 'effect')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('duplicate_category')
  })

  it('refuses a bone that is not on the spine', () => {
    const diagram = d(
      'fishbone',
      [n('effect', 'effect'), n('c1', 'category', { category: 'machine' })],
      [],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('category_not_on_spine')
  })

  it('refuses a cause wired straight to the effect', () => {
    // Skipping the categorisation reduces the method to a flat list of causes, which is
    // the one thing a fishbone does that a list does not.
    const diagram = d(
      'fishbone',
      [n('effect', 'effect'), n('cause', 'cause')],
      [e('e1', 'cause', 'effect')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('cause_bypasses_category')
  })

  it('refuses a floating cause', () => {
    const diagram = d('fishbone', [n('effect', 'effect'), n('cause', 'cause')], [])
    expect(codes(rcaStructureViolations(diagram))).toContain('cause_not_attached')
  })

  it('accepts a sub-cause hanging off a cause', () => {
    const base = fishboneComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('c2', 'cause')],
      edges: [...base.edges, e('b2', 'c2', 'c1')],
    }
    expect(codes(rcaStructureViolations(diagram))).toEqual([])
  })

  it('is complete when every bone has causes or an explicit ruling-out', () => {
    expect(complete(fishboneComplete())).toEqual([])
  })

  it('blocks when a category was never drawn', () => {
    const base = fishboneComplete()
    const dropped = base.nodes.filter((x) => x.category !== 'measurement')
    const diagram = {
      ...base,
      nodes: dropped,
      edges: base.edges.filter((x) => x.id !== 'sp_measurement'),
    }
    expect(codes(complete(diagram))).toContain('rca_categories_missing')
  })

  it('blocks a blank bone, because unexamined and clean look identical', () => {
    const base = fishboneComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.category === 'material' ? n(x.id, 'category', { category: 'material' }) : x,
      ),
    }
    const found = codes(complete(diagram))
    expect(found).toContain('rca_categories_unexamined')
  })

  it('names the unexamined bones so the user does not have to hunt', () => {
    const base = fishboneComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.category === 'material' ? n(x.id, 'category', { category: 'material' }) : x,
      ),
    }
    const blocker = complete(diagram).find((b) => b.code === 'rca_categories_unexamined')
    expect(blocker?.message).toContain('Material')
  })

  it('accepts a category ruled out with a reason as considered', () => {
    expect(rcaSummary(fishboneComplete()).categoriesConsidered).toBe(FISHBONE_CATEGORIES.length)
  })

  it('recognises its own category values', () => {
    expect(isFishboneCategory('people')).toBe(true)
    expect(isFishboneCategory('Man')).toBe(false)
    for (const category of FISHBONE_CATEGORIES) {
      expect(FISHBONE_CATEGORY_LABELS[category]).toBeTruthy()
    }
  })
})

// ── Bow-Tie ──────────────────────────────────────────────────────────────────

describe('Bow-Tie', () => {
  it('needs a top event', () => {
    expect(codes(rcaStructureViolations(d('bow_tie', [], [])))).toContain('missing_top_event')
  })

  it('refuses a second hazard', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('hz2', 'hazard')],
      edges: [...base.edges, e('h2', 'hz2', 'top')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('multiple_hazards')
  })

  it('refuses a mitigative barrier on the prevention side', () => {
    // The rule the method exists for. Drawn there, the diagram claims the emergency
    // response prevented the release — and a corrective action gets written against it.
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'bp'
          ? n('bp', 'barrier', { barrierKind: 'mitigative', barrierState: 'effective' })
          : x,
      ),
    }
    expect(codes(rcaStructureViolations(diagram))).toContain(
      'mitigative_barrier_on_prevention_side',
    )
  })

  it('refuses a preventive barrier on the mitigation side', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'bm'
          ? n('bm', 'barrier', { barrierKind: 'preventive', barrierState: 'effective' })
          : x,
      ),
    }
    expect(codes(rcaStructureViolations(diagram))).toContain(
      'preventive_barrier_on_mitigation_side',
    )
  })

  it('refuses a barrier that does not say what it was for', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) => (x.id === 'bp' ? n('bp', 'barrier') : x)),
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('barrier_kind_unset')
  })

  it('refuses a barrier floating off both pathways', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('bx', 'barrier', { barrierKind: 'preventive' })],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('barrier_not_on_a_pathway')
  })

  it('refuses a threat that does not reach the top event', () => {
    const base = bowTieComplete()
    const diagram = { ...base, nodes: [...base.nodes, n('th2', 'threat')] }
    expect(codes(rcaStructureViolations(diagram))).toContain('threat_not_on_prevention_side')
  })

  it('refuses a consequence that leads on to something else', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('cq2', 'consequence')],
      edges: [...base.edges, e('m3', 'cq', 'cq2')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('consequence_leads_on')
  })

  it('refuses an escalation factor that is not aimed at a barrier', () => {
    const base = bowTieComplete()
    const diagram = { ...base, nodes: [...base.nodes, n('ef', 'escalation_factor')] }
    expect(codes(rcaStructureViolations(diagram))).toContain(
      'escalation_factor_not_aimed_at_a_barrier',
    )
  })

  it('accepts an escalation factor defeating a barrier', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('ef', 'escalation_factor')],
      edges: [...base.edges, e('d1', 'ef', 'bp', 'defeats')],
    }
    expect(codes(rcaStructureViolations(diagram))).toEqual([])
  })

  it('accepts an escalation control sitting on the escalation pathway', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: [
        ...base.nodes,
        n('ef', 'escalation_factor'),
        n('ec', 'barrier', { barrierKind: 'escalation_control', barrierState: 'degraded' }),
      ],
      edges: [...base.edges, e('d1', 'ef', 'ec', 'defeats'), e('d2', 'ec', 'bp', 'defeats')],
    }
    expect(codes(rcaStructureViolations(diagram))).toEqual([])
  })

  it('refuses an escalation control that is not on a pathway', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('ec', 'barrier', { barrierKind: 'escalation_control' })],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('escalation_control_off_pathway')
  })

  it('finds threats with no preventive barrier in the way', () => {
    const diagram = d(
      'bow_tie',
      [n('top', 'top_event'), n('th', 'threat')],
      [e('t1', 'th', 'top')],
    )
    expect(unbarrieredThreats(diagram).map((x) => x.id)).toEqual(['th'])
    expect(unbarrieredThreats(bowTieComplete())).toEqual([])
  })

  it('finds consequences with no mitigative barrier in the way', () => {
    const diagram = d(
      'bow_tie',
      [n('top', 'top_event'), n('cq', 'consequence')],
      [e('m1', 'top', 'cq')],
    )
    expect(unbarrieredConsequences(diagram).map((x) => x.id)).toEqual(['cq'])
    expect(unbarrieredConsequences(bowTieComplete())).toEqual([])
  })

  it('treats a failed or absent barrier as a finding', () => {
    expect(isBarrierBreach('failed')).toBe(true)
    expect(isBarrierBreach('absent')).toBe(true)
    expect(isBarrierBreach('degraded')).toBe(false)
    expect(isBarrierBreach('effective')).toBe(false)
    expect(isBarrierBreach(undefined)).toBe(false)
  })

  it('finds breached barriers nobody is acting on', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'bp' ? n('bp', 'barrier', { barrierKind: 'preventive', barrierState: 'failed' }) : x,
      ),
    }
    expect(unactionedBarrierBreaches(diagram).map((x) => x.id)).toEqual(['bp'])
  })

  it('is complete with barriers on both wings and their states recorded', () => {
    expect(complete(bowTieComplete())).toEqual([])
  })

  it('blocks an undefended threat rather than letting the gap stay invisible', () => {
    const diagram = d(
      'bow_tie',
      [
        n('top', 'top_event'),
        n('th', 'threat', { carriedForward: true }),
        n('bm', 'barrier', { barrierKind: 'mitigative', barrierState: 'effective' }),
        n('cq', 'consequence'),
      ],
      [e('t1', 'th', 'top'), e('m1', 'top', 'bm'), e('m2', 'bm', 'cq')],
    )
    expect(codes(complete(diagram))).toContain('rca_unbarriered_threats')
  })

  it('blocks a barrier whose performance was never recorded', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'bm' ? n('bm', 'barrier', { barrierKind: 'mitigative' }) : x,
      ),
    }
    expect(codes(complete(diagram))).toContain('rca_barrier_states_unrecorded')
  })

  it('blocks a failed barrier nobody committed to fixing', () => {
    const base = bowTieComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'bp' ? n('bp', 'barrier', { barrierKind: 'preventive', barrierState: 'failed' }) : x,
      ),
    }
    expect(codes(complete(diagram))).toContain('rca_barrier_breaches_unactioned')
  })

  it('blocks a bow-tie with no threats or no consequences', () => {
    const diagram = d(
      'bow_tie',
      [n('top', 'top_event', { carriedForward: true })],
      [],
    )
    const found = codes(complete(diagram))
    expect(found).toContain('rca_no_threats')
    expect(found).toContain('rca_no_consequences')
  })

  it('names all three barrier kinds and all four states', () => {
    expect(RCA_BARRIER_KINDS).toEqual(['preventive', 'mitigative', 'escalation_control'])
    expect(RCA_BARRIER_STATES).toEqual(['effective', 'degraded', 'failed', 'absent'])
  })
})

// ── Fault Tree ───────────────────────────────────────────────────────────────

describe('Fault Tree', () => {
  it('needs a top event', () => {
    expect(codes(rcaStructureViolations(d('fault_tree', [], [])))).toContain('missing_top_event')
  })

  it('refuses a gate with fewer than two inputs', () => {
    // A one-input gate restates its input under a new name, and the logic means nothing.
    const diagram = d(
      'fault_tree',
      [n('top', 'top_event'), n('g', 'gate', { gateType: 'or' }), n('b', 'basic_event')],
      [e('x1', 'g', 'top'), e('x2', 'b', 'g')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('gate_with_too_few_inputs')
    expect(MIN_GATE_INPUTS).toBe(2)
  })

  it('refuses a gate that has not decided between AND and OR', () => {
    // Without it the tree cannot say whether both inputs were needed or either sufficed,
    // which is the only question a fault tree answers.
    const base = faultTreeComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) => (x.id === 'g1' ? n('g1', 'gate') : x)),
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('gate_type_unset')
  })

  it('refuses causes wired onto an event with no gate between them', () => {
    const diagram = d(
      'fault_tree',
      [n('top', 'top_event'), n('b1', 'basic_event'), n('b2', 'basic_event')],
      [e('x1', 'b1', 'top'), e('x2', 'b2', 'top')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('event_decomposed_without_a_gate')
  })

  it('does not also claim a second gate when the real problem is no gate', () => {
    // Two causes wired straight onto an event is one mistake. Reporting "several gates"
    // as well sends the user hunting for a gate that does not exist.
    const diagram = d(
      'fault_tree',
      [n('top', 'top_event'), n('b1', 'basic_event'), n('b2', 'basic_event')],
      [e('x1', 'b1', 'top'), e('x2', 'b2', 'top')],
    )
    expect(codes(rcaStructureViolations(diagram))).not.toContain('event_with_several_gates')
  })

  it('accepts an event tree still being wired up', () => {
    // Zero branch points is every event tree between being created and having its first
    // one added. Completeness catches it; structure must not.
    const diagram = d('event_tree', [n('init', 'initiating_event')], [])
    expect(codes(rcaStructureViolations(diagram))).toEqual([])
    expect(codes(complete(diagram))).toContain('rca_no_pivotal_events')
  })

  it('refuses an initiating event with two trunks', () => {
    const diagram = d(
      'event_tree',
      [n('init', 'initiating_event'), n('p1', 'pivotal_event'), n('p2', 'pivotal_event')],
      [e('a', 'init', 'p1'), e('b', 'init', 'p2')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('initiating_event_not_wired')
  })

  it('refuses two gates under one event', () => {
    const base = faultTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('g3', 'gate', { gateType: 'or' }), n('b4', 'basic_event'), n('b5', 'basic_event')],
      edges: [...base.edges, e('y1', 'g3', 'top'), e('y2', 'b4', 'g3'), e('y3', 'b5', 'g3')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('event_with_several_gates')
  })

  it('refuses anything above the top event', () => {
    const base = faultTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('extra', 'intermediate_event')],
      edges: [...base.edges, e('y1', 'top', 'extra')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('top_event_has_a_parent')
  })

  it('refuses a decomposed basic event', () => {
    const base = faultTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('b4', 'basic_event')],
      edges: [...base.edges, e('y1', 'b4', 'b3')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('leaf_event_decomposed')
  })

  it('refuses a gate feeding another gate', () => {
    const base = faultTreeComplete()
    const diagram = {
      ...base,
      edges: base.edges.map((x) => (x.id === 'x4' ? e('x4', 'g2', 'g1') : x)),
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('gate_output_not_an_event')
  })

  it('derives the cut sets that make the tree an analysis', () => {
    // OR of {b3} and the AND beneath the intermediate event.
    const result = minimalCutSets(faultTreeComplete())
    expect(result.truncated).toBe(false)
    expect(result.sets.map((s) => [...s].sort().join('+')).sort()).toEqual(['b1+b2', 'b3'])
  })

  it('names the single points of failure, which is the finding', () => {
    expect(singlePointFailures(faultTreeComplete()).map((x) => x.id)).toEqual(['b3'])
  })

  it('treats an AND gate as needing every input', () => {
    const diagram = d(
      'fault_tree',
      [
        n('top', 'top_event'),
        n('g', 'gate', { gateType: 'and' }),
        n('b1', 'basic_event'),
        n('b2', 'basic_event'),
      ],
      [e('x1', 'g', 'top'), e('x2', 'b1', 'g'), e('x3', 'b2', 'g')],
    )
    expect(minimalCutSets(diagram).sets).toEqual([['b1', 'b2']])
    expect(singlePointFailures(diagram)).toEqual([])
  })

  it('treats an OR gate as needing any one input', () => {
    const diagram = d(
      'fault_tree',
      [
        n('top', 'top_event'),
        n('g', 'gate', { gateType: 'or' }),
        n('b1', 'basic_event'),
        n('b2', 'basic_event'),
      ],
      [e('x1', 'g', 'top'), e('x2', 'b1', 'g'), e('x3', 'b2', 'g')],
    )
    expect(minimalCutSets(diagram).sets.map((s) => s.join())).toEqual(['b1', 'b2'])
    expect(singlePointFailures(diagram).map((x) => x.id).sort()).toEqual(['b1', 'b2'])
  })

  it('drops a cut set that contains another, which is what makes it minimal', () => {
    // {b1} alone is enough, so {b1,b2} tells a reader nothing further.
    const diagram = d(
      'fault_tree',
      [
        n('top', 'top_event'),
        n('g1', 'gate', { gateType: 'or' }),
        n('i1', 'intermediate_event'),
        n('g2', 'gate', { gateType: 'and' }),
        n('b1', 'basic_event'),
        n('b2', 'basic_event'),
      ],
      [
        e('x1', 'g1', 'top'),
        e('x2', 'b1', 'g1'),
        e('x3', 'i1', 'g1'),
        e('x4', 'g2', 'i1'),
        e('x5', 'b1', 'g2'),
        e('x6', 'b2', 'g2'),
      ],
    )
    expect(minimalCutSets(diagram).sets).toEqual([['b1']])
  })

  it('counts an undeveloped event as a leaf, because it is a deliberate boundary', () => {
    const diagram = d(
      'fault_tree',
      [
        n('top', 'top_event'),
        n('g', 'gate', { gateType: 'or' }),
        n('b1', 'basic_event'),
        n('u1', 'undeveloped_event', { note: 'Supplier investigation still open.' }),
      ],
      [e('x1', 'g', 'top'), e('x2', 'b1', 'g'), e('x3', 'u1', 'g')],
    )
    expect(minimalCutSets(diagram).sets.map((s) => s.join()).sort()).toEqual(['b1', 'u1'])
  })

  it('refuses to derive cut sets from an intermediate event with no gate under it', () => {
    // Treating it as a leaf would name the intermediate event a single point of failure —
    // a claim the tree has not earned.
    const diagram = d(
      'fault_tree',
      [
        n('top', 'top_event'),
        n('g', 'gate', { gateType: 'or' }),
        n('b1', 'basic_event'),
        n('i1', 'intermediate_event'),
      ],
      [e('x1', 'g', 'top'), e('x2', 'b1', 'g'), e('x3', 'i1', 'g')],
    )
    expect(minimalCutSets(diagram).sets).toEqual([['b1']])
  })

  it('derives nothing from a cyclic tree rather than a confident wrong answer', () => {
    const diagram = d(
      'fault_tree',
      [
        n('top', 'top_event'),
        n('g', 'gate', { gateType: 'or' }),
        n('i1', 'intermediate_event'),
        n('g2', 'gate', { gateType: 'or' }),
      ],
      [e('x1', 'g', 'top'), e('x2', 'i1', 'g'), e('x3', 'g2', 'i1'), e('x4', 'i1', 'g2')],
    )
    expect(minimalCutSets(diagram).sets).toEqual([])
  })

  it('derives nothing for a diagram of another method', () => {
    expect(minimalCutSets(FIVE_WHY_COMPLETE).sets).toEqual([])
    expect(singlePointFailures(bowTieComplete())).toEqual([])
  })

  it('caps the derivation and says so, rather than locking the tab', () => {
    // Wide ANDs of ORs are combinatorial. A locked tab mid-investigation reads as data
    // loss, and a silently partial answer is worse than an admitted one.
    const nodes: RcaNode[] = [n('top', 'top_event'), n('gtop', 'gate', { gateType: 'and' })]
    const edges: RcaEdge[] = [e('etop', 'gtop', 'top')]
    for (let branch = 0; branch < 8; branch += 1) {
      const gateId = `g${branch}`
      const eventId = `i${branch}`
      nodes.push(n(eventId, 'intermediate_event'), n(gateId, 'gate', { gateType: 'or' }))
      edges.push(e(`ei${branch}`, eventId, 'gtop'), e(`eg${branch}`, gateId, eventId))
      for (let leaf = 0; leaf < 6; leaf += 1) {
        const leafId = `b${branch}_${leaf}`
        nodes.push(n(leafId, 'basic_event'))
        edges.push(e(`el${branch}_${leaf}`, leafId, gateId))
      }
    }
    const result = minimalCutSets(d('fault_tree', nodes, edges))
    expect(result.truncated).toBe(true)
    expect(result.sets.length).toBeLessThanOrEqual(CUT_SET_LIMIT)
  })

  it('is complete when every single point of failure is being acted on', () => {
    expect(complete(faultTreeComplete())).toEqual([])
  })

  it('blocks a single point of failure nobody is acting on', () => {
    const base = faultTreeComplete()
    const diagram = { ...base, nodes: base.nodes.map((x) => (x.id === 'b3' ? n('b3', 'basic_event', { carriedForward: false }) : n(x.id, x.kind, { ...x, carriedForward: x.id === 'b1' }))) }
    expect(codes(complete(diagram))).toContain('rca_single_points_unactioned')
  })

  it('blocks an abandoned branch, because the cut sets silently omit what is under it', () => {
    const base = faultTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('i2', 'intermediate_event')],
      edges: [...base.edges, e('y1', 'i2', 'g1')],
    }
    expect(codes(complete(diagram))).toContain('rca_undeveloped_branches')
  })

  it('blocks a tree that yields no cut sets at all', () => {
    const diagram = d('fault_tree', [n('top', 'top_event', { carriedForward: true })], [])
    expect(codes(complete(diagram))).toContain('rca_no_cut_sets')
  })

  it('offers exactly two gate types', () => {
    expect(RCA_GATE_TYPES).toEqual(['and', 'or'])
  })
})

// ── Event Tree ───────────────────────────────────────────────────────────────

describe('Event Tree', () => {
  it('needs an initiating event', () => {
    expect(codes(rcaStructureViolations(d('event_tree', [], [])))).toContain(
      'missing_initiating_event',
    )
  })

  it('refuses a branch point with only one branch', () => {
    // The rule the method exists for. One branch quietly deletes the case where the
    // defence worked, and the diagram then reads as inevitability.
    const diagram = d(
      'event_tree',
      [n('init', 'initiating_event'), n('p1', 'pivotal_event'), n('o', 'outcome')],
      [e('s0', 'init', 'p1'), e('f1', 'p1', 'o', 'failure')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('pivotal_event_missing_a_branch')
  })

  it('refuses two branches of the same polarity', () => {
    const diagram = d(
      'event_tree',
      [n('init', 'initiating_event'), n('p1', 'pivotal_event'), n('a', 'outcome'), n('b', 'outcome')],
      [e('s0', 'init', 'p1'), e('f1', 'p1', 'a', 'failure'), e('f2', 'p1', 'b', 'failure')],
    )
    expect(codes(rcaStructureViolations(diagram))).toContain('pivotal_event_missing_a_branch')
  })

  it('refuses a plain link out of a branch point', () => {
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('o_extra', 'outcome', { outcomeSeverity: 'minor' })],
      edges: [...base.edges, e('bad', 'p1', 'o_extra')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('pivotal_event_plain_link')
  })

  it('refuses anything preceding the initiating event', () => {
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('p0', 'pivotal_event')],
      edges: [...base.edges, e('bad', 'p0', 'init')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('initiating_event_has_a_cause')
  })

  it('refuses an outcome that leads on', () => {
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      nodes: [...base.nodes, n('p3', 'pivotal_event')],
      edges: [...base.edges, e('bad', 'o_none', 'p3')],
    }
    expect(codes(rcaStructureViolations(diagram))).toContain('outcome_leads_on')
  })

  it('refuses a branch point reached down two paths', () => {
    const base = eventTreeComplete()
    const diagram = { ...base, edges: [...base.edges, e('bad', 'p1', 'p2', 'failure')] }
    expect(codes(rcaStructureViolations(diagram))).toContain('pivotal_event_predecessor_wrong')
  })

  it('refuses branch probabilities that do not complement each other', () => {
    // Every sequence probability downstream is wrong until they do, and nothing else in
    // the diagram would reveal it.
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      edges: base.edges.map((x) => (x.id === 'f1' ? e('f1', 'p1', 'o_major', 'failure', 0.4) : x)),
    }
    expect(codes(rcaStructureViolations(diagram))).toContain(
      'branch_probabilities_not_complementary',
    )
  })

  it('leaves an unquantified tree alone, because most incident trees are qualitative', () => {
    const base = eventTreeComplete()
    const diagram = { ...base, edges: base.edges.map((x) => e(x.id, x.from, x.to, x.kind)) }
    expect(codes(rcaStructureViolations(diagram))).toEqual([])
  })

  it('enumerates every sequence to an outcome', () => {
    const sequences = eventTreeSequences(eventTreeComplete())
    expect(sequences).toHaveLength(3)
    expect(sequences.map((s) => s.outcomeId).sort()).toEqual(['o_major', 'o_none', 'o_serious'])
  })

  it('multiplies branch probabilities along a sequence', () => {
    const sequences = eventTreeSequences(eventTreeComplete())
    const none = sequences.find((s) => s.outcomeId === 'o_none')
    const major = sequences.find((s) => s.outcomeId === 'o_major')
    expect(none?.probability).toBeCloseTo(0.72, 10)
    expect(major?.probability).toBeCloseTo(0.1, 10)
  })

  it('records the branch taken at each point, in order', () => {
    const serious = eventTreeSequences(eventTreeComplete()).find(
      (s) => s.outcomeId === 'o_serious',
    )
    expect(serious?.branches).toEqual([
      { nodeId: 'p1', kind: 'success' },
      { nodeId: 'p2', kind: 'failure' },
    ])
  })

  it('reports an unknown probability rather than a partial product', () => {
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      edges: base.edges.map((x) => (x.id === 's2' ? e('s2', 'p2', 'o_none', 'success') : x)),
    }
    const none = eventTreeSequences(diagram).find((s) => s.outcomeId === 'o_none')
    expect(none?.probability).toBe(null)
  })

  it('marks which sequence actually ran', () => {
    const sequences = eventTreeSequences(eventTreeComplete())
    expect(sequences.filter((s) => s.actual).map((s) => s.outcomeId)).toEqual(['o_serious'])
  })

  it('enumerates nothing for a diagram of another method', () => {
    expect(eventTreeSequences(faultTreeComplete())).toEqual([])
  })

  it('is complete with severities recorded and one sequence marked as real', () => {
    expect(complete(eventTreeComplete())).toEqual([])
  })

  it('blocks a tree that does not say which sequence happened', () => {
    // Without it the diagram is a study rather than an investigation of this incident.
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'o_serious' ? n('o_serious', 'outcome', { outcomeSeverity: 'serious' }) : x,
      ),
    }
    expect(codes(complete(diagram))).toContain('rca_actual_sequence_unmarked')
  })

  it('blocks a tree claiming two sequences both happened', () => {
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) =>
        x.id === 'o_major'
          ? n('o_major', 'outcome', { outcomeSeverity: 'major', actual: true })
          : x,
      ),
    }
    expect(codes(complete(diagram))).toContain('rca_several_actual_sequences')
  })

  it('blocks an outcome with no severity', () => {
    const base = eventTreeComplete()
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) => (x.id === 'o_none' ? n('o_none', 'outcome') : x)),
    }
    expect(codes(complete(diagram))).toContain('rca_outcome_severity_unrecorded')
  })

  it('blocks a tree with no branch points', () => {
    const diagram = d(
      'event_tree',
      [n('init', 'initiating_event', { carriedForward: true }), n('o', 'outcome', { outcomeSeverity: 'minor', actual: true })],
      [e('s0', 'init', 'o')],
    )
    expect(codes(complete(diagram))).toContain('rca_no_pivotal_events')
  })
})

// ── Completeness rules shared by every method ────────────────────────────────

describe('completeness', () => {
  it('blocks an analysis that identified nothing to change', () => {
    // Method-independent and the most important: an investigation that explains what
    // happened and commits to nothing has documented the incident, not prevented one.
    const base = FIVE_WHY_COMPLETE
    const diagram = {
      ...base,
      nodes: base.nodes.map((x) => n(x.id, x.kind, { label: x.label })),
    }
    expect(codes(complete(diagram))).toContain('rca_nothing_carried_forward')
  })

  it('surfaces a structurally invalid diagram as a single blocker with the first reason', () => {
    const diagram = d('five_why', [n('w', 'why', { carriedForward: true })], [])
    const blocker = complete(diagram).find((b) => b.code === 'rca_invalid')
    expect(blocker).toBeDefined()
    expect(blocker?.message).toContain('problem statement')
  })

  it('blocks on blank text the caller found, since the server cannot see it', () => {
    const blockers = rcaCompletionBlockers({ diagram: FIVE_WHY_COMPLETE, labelGapCount: 2 })
    expect(codes(blockers)).toContain('rca_blank_nodes')
  })

  it('checks nothing about the prose when the caller could not read it', () => {
    // Pretending to have verified sealed text would be worse than admitting it was not.
    expect(codes(complete(FIVE_WHY_COMPLETE))).toEqual([])
  })

  it('blocks a node connected to nothing', () => {
    const base = FIVE_WHY_COMPLETE
    const diagram = { ...base, nodes: [...base.nodes, n('loose', 'why', { carriedForward: true })] }
    // Structurally it is also an unattached why; the point here is that the completeness
    // list names it too, so the user is told to attach or delete it.
    expect(codes(rcaCompletionBlockers({ diagram, labelGapCount: 0 }))).toContain(
      'rca_detached_nodes',
    )
  })

  it('does not call the method root detached', () => {
    const diagram = d('five_why', [n('p', 'problem', { carriedForward: true })], [])
    expect(codes(complete(diagram))).not.toContain('rca_detached_nodes')
  })

  it('reports completeness as a boolean too', () => {
    expect(rcaComplete({ diagram: bowTieComplete(), labelGapCount: 0 })).toBe(true)
    expect(rcaComplete({ diagram: bowTieComplete(), labelGapCount: 1 })).toBe(false)
  })

  it('returns blockers in the shape incidents already use', () => {
    for (const blocker of rcaCompletionBlockers({
      diagram: d('five_why', [], []),
      labelGapCount: 0,
    })) {
      expect(typeof blocker.code).toBe('string')
      expect(blocker.message.length).toBeGreaterThan(20)
    }
  })
})

// ── Prose gaps ───────────────────────────────────────────────────────────────

describe('label gaps', () => {
  it('finds a box with nothing written in it', () => {
    const diagram = d(
      'five_why',
      [n('p', 'problem'), n('w', 'why', { label: '   ' })],
      [e('e1', 'w', 'p')],
    )
    expect(rcaLabelGaps(diagram).map((g) => g.nodeId)).toEqual(['w'])
  })

  it('finds an undeveloped event with no reason given', () => {
    // The only thing separating a deliberate boundary from an abandoned branch.
    const diagram = d('fault_tree', [n('u', 'undeveloped_event')], [])
    expect(codes(rcaLabelGaps(diagram))).toContain('undeveloped_event_without_reason')
  })

  it('accepts an undeveloped event that says why', () => {
    const diagram = d('fault_tree', [n('u', 'undeveloped_event', { note: 'Supplier report due.' })], [])
    expect(codes(rcaLabelGaps(diagram))).toEqual([])
  })

  it('finds a category ruled out with nothing to show for it', () => {
    const diagram = d('fishbone', [n('c', 'category', { category: 'people', ruledOut: true })], [])
    expect(codes(rcaLabelGaps(diagram))).toContain('ruled_out_without_reason')
  })

  it('passes a fully written diagram', () => {
    expect(rcaLabelGaps(fishboneComplete())).toEqual([])
    expect(rcaLabelGaps(faultTreeComplete())).toEqual([])
  })

  it('never reports a structural problem, so the two lists do not double up', () => {
    const diagram = d('five_why', [n('w', 'why')], [])
    expect(codes(rcaLabelGaps(diagram))).toEqual([])
  })
})

// ── Summary ──────────────────────────────────────────────────────────────────

describe('summary', () => {
  it('counts what a header needs, derived so it cannot drift', () => {
    const summary = rcaSummary(faultTreeComplete())
    expect(summary.method).toBe('fault_tree')
    expect(summary.nodeCount).toBe(7)
    expect(summary.edgeCount).toBe(6)
    expect(summary.minimalCutSetCount).toBe(2)
    expect(summary.singlePointFailureCount).toBe(1)
    expect(summary.cutSetsTruncated).toBe(false)
    expect(summary.carriedForwardCount).toBe(1)
  })

  it('reports a 5-Why by its depth and an event tree by its sequences', () => {
    expect(rcaSummary(FIVE_WHY_COMPLETE).whyDepth).toBe(5)
    expect(rcaSummary(eventTreeComplete()).sequenceCount).toBe(3)
  })

  it('reports zero for the figures its method does not have', () => {
    const summary = rcaSummary(bowTieComplete())
    expect(summary.whyDepth).toBe(0)
    expect(summary.minimalCutSetCount).toBe(0)
    expect(summary.sequenceCount).toBe(0)
  })
})

// ── Layout ───────────────────────────────────────────────────────────────────

describe('layout', () => {
  it('positions every node of every method', () => {
    // Total rather than best-effort: a node without a position is invisible, and the
    // completeness rules ask the user to attach or delete it.
    for (const diagram of [
      FIVE_WHY_COMPLETE,
      fishboneComplete(),
      bowTieComplete(),
      faultTreeComplete(),
      eventTreeComplete(),
    ]) {
      const layout = layoutRca(diagram)
      expect(layout.positions).toHaveLength(diagram.nodes.length)
      expect(new Set(layout.positions.map((p) => p.nodeId)).size).toBe(diagram.nodes.length)
      expect(layout.width).toBeGreaterThan(0)
      expect(layout.height).toBeGreaterThan(0)
    }
  })

  it('positions a detached node so it can be found and fixed', () => {
    const base = FIVE_WHY_COMPLETE
    const diagram = { ...base, nodes: [...base.nodes, n('loose', 'why')] }
    expect(positionMap(layoutRca(diagram)).get('loose')).toBeDefined()
  })

  it('positions a diagram with no root at all', () => {
    const diagram = d('five_why', [n('a', 'why'), n('b', 'why')], [])
    expect(layoutRca(diagram).positions).toHaveLength(2)
  })

  it('reads a 5-Why left to right, the order the questions are asked in', () => {
    const at = positionMap(layoutRca(FIVE_WHY_COMPLETE))
    const xs = ['p', 'w1', 'w2', 'w3', 'w4', 'w5'].map((id) => at.get(id)?.x ?? 0)
    for (let i = 1; i < xs.length; i += 1) expect(xs[i] ?? 0).toBeGreaterThan(xs[i - 1] ?? 0)
  })

  it('puts a fault tree top event at the top with its inputs below', () => {
    const at = positionMap(layoutRca(faultTreeComplete()))
    const top = at.get('top')?.y ?? 0
    for (const id of ['g1', 'i1', 'g2', 'b1', 'b2', 'b3']) {
      expect(at.get(id)?.y ?? 0).toBeGreaterThan(top)
    }
  })

  it('draws the fishbone effect at the right-hand end of the spine', () => {
    const layout = layoutRca(fishboneComplete())
    const at = positionMap(layout)
    const effectX = at.get('effect')?.x ?? 0
    for (const category of FISHBONE_CATEGORIES) {
      expect(at.get(`cat_${category}`)?.x ?? 0).toBeLessThan(effectX)
    }
  })

  it('alternates fishbone bones above and below the spine', () => {
    // The alternation is what keeps six categories legible at screen width.
    const at = positionMap(layoutRca(fishboneComplete()))
    const spineY = at.get('effect')?.y ?? 0
    const above = FISHBONE_CATEGORIES.filter((c) => (at.get(`cat_${c}`)?.y ?? 0) < spineY)
    const below = FISHBONE_CATEGORIES.filter((c) => (at.get(`cat_${c}`)?.y ?? 0) > spineY)
    expect(above.length).toBe(3)
    expect(below.length).toBe(3)
  })

  it('puts bow-tie threats left of the top event and consequences right of it', () => {
    // The same quantity the validity rules use, so a barrier that validates as
    // preventive cannot be drawn looking mitigative.
    const at = positionMap(layoutRca(bowTieComplete()))
    const topX = at.get('top')?.x ?? 0
    expect(at.get('th')?.x ?? 0).toBeLessThan(topX)
    expect(at.get('bp')?.x ?? 0).toBeLessThan(topX)
    expect(at.get('bm')?.x ?? 0).toBeGreaterThan(topX)
    expect(at.get('cq')?.x ?? 0).toBeGreaterThan(topX)
  })

  it('puts a bow-tie barrier between the threat and the top event', () => {
    const at = positionMap(layoutRca(bowTieComplete()))
    const threat = at.get('th')?.x ?? 0
    const barrier = at.get('bp')?.x ?? 0
    const top = at.get('top')?.x ?? 0
    expect(barrier).toBeGreaterThan(threat)
    expect(barrier).toBeLessThan(top)
  })

  it('draws an event tree success branch above its failure branch', () => {
    // A reader assumes the upper branch is where the defence worked; swapping them
    // inverts the diagram's message.
    const at = positionMap(layoutRca(eventTreeComplete()))
    expect(at.get('p2')?.y ?? 0).toBeLessThan(at.get('o_major')?.y ?? 0)
    expect(at.get('o_none')?.y ?? 0).toBeLessThan(at.get('o_serious')?.y ?? 0)
  })

  it('reads an event tree left to right', () => {
    const at = positionMap(layoutRca(eventTreeComplete()))
    const init = at.get('init')?.x ?? 0
    expect(at.get('p1')?.x ?? 0).toBeGreaterThan(init)
    expect(at.get('p2')?.x ?? 0).toBeGreaterThan(at.get('p1')?.x ?? 0)
  })

  it('is deterministic, because nothing is stored to disagree with', () => {
    const a = layoutRca(fishboneComplete())
    const b = layoutRca(fishboneComplete())
    expect(a).toEqual(b)
  })

  it('leaves no node overlapping another', () => {
    const layout = layoutRca(faultTreeComplete())
    const seen = new Set<string>()
    for (const p of layout.positions) {
      const cell = `${Math.round(p.x)}:${Math.round(p.y)}`
      expect(seen.has(cell)).toBe(false)
      seen.add(cell)
    }
  })
})

// ── Method shapes as a table ─────────────────────────────────────────────────

describe('method shapes', () => {
  it('admits only the node kinds its method can read', () => {
    expect(allowedNodeKinds('five_why')).toEqual(['problem', 'why'])
    expect(allowedNodeKinds('fishbone')).toEqual(['effect', 'category', 'cause'])
    expect(allowedNodeKinds('fault_tree')).toContain('gate')
    expect(allowedNodeKinds('bow_tie')).toContain('barrier')
    expect(allowedNodeKinds('event_tree')).toContain('pivotal_event')
  })

  it('keeps gates out of every method but the fault tree', () => {
    for (const method of RCA_METHOD_IDS) {
      expect(allowedNodeKinds(method).includes('gate')).toBe(method === 'fault_tree')
      expect(allowedNodeKinds(method).includes('barrier')).toBe(method === 'bow_tie')
    }
  })

  it('shares the top event between the bow-tie and the fault tree and nowhere else', () => {
    const withTopEvent = RCA_METHOD_IDS.filter((m) => allowedNodeKinds(m).includes('top_event'))
    expect(withTopEvent.sort()).toEqual(['bow_tie', 'fault_tree'])
  })
})
