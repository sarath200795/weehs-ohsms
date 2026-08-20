'use client'

import {
  FISHBONE_CATEGORY_LABELS,
  RCA_NODE_HEIGHT,
  RCA_NODE_WIDTH,
  positionMap,
  type RcaDiagram,
  type RcaEdge,
  type RcaLayout,
  type RcaNode,
  type RcaNodePosition,
} from '@weehs/domain'

// ─────────────────────────────────────────────────────────────────────────────
// The canvas, drawn as plain SVG.
//
// ── Why the shapes are not interchangeable ───────────────────────────────────
//
// Every one of these notations is read by people who already know it, and the shape
// is half the sentence. A fault-tree gate that is not drawn as an AND dome or an OR
// shield forces the reader to go and check the label of every gate before they can
// read the tree at all; a bow-tie barrier drawn as an ordinary box stops looking
// like something standing in a pathway. So shapes are per node kind, and the two
// pieces of notation with no node of their own — the fishbone's spine, the
// bow-tie's centre line — are drawn as chrome underneath.
//
// This component holds no state and decides nothing. Positions come from
// `layoutRca` in the domain package, which is where the geometry is tested.
// ─────────────────────────────────────────────────────────────────────────────

export interface RcaDiagramProps {
  readonly diagram: RcaDiagram
  readonly layout: RcaLayout
  readonly selectedId: string | null
  readonly linkingFrom: string | null
  /** Ids the validator complained about, so a problem is visible on the drawing. */
  readonly flagged: ReadonlySet<string>
  readonly onSelect: (nodeId: string) => void
}

export function RcaDiagramView({
  diagram,
  layout,
  selectedId,
  linkingFrom,
  flagged,
  onSelect,
}: RcaDiagramProps) {
  const at = positionMap(layout)
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]))

  return (
    <div className="overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)]">
      <svg
        role="img"
        aria-label={`${diagram.method} diagram with ${diagram.nodes.length} nodes`}
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        style={{ minWidth: '100%', display: 'block' }}
      >
        <defs>
          <Arrowhead id="rca-arrow" fill="var(--color-ink-muted)" />
          <Arrowhead id="rca-arrow-defeats" fill="var(--color-severity-critical)" />
          <Arrowhead id="rca-arrow-success" fill="var(--color-severity-low)" />
          <Arrowhead id="rca-arrow-failure" fill="var(--color-severity-critical)" />
        </defs>

        <Chrome diagram={diagram} at={at} layout={layout} />

        {diagram.edges.map((edge) => (
          <EdgeLine key={edge.id} edge={edge} at={at} />
        ))}

        {diagram.nodes.map((node) => {
          const position = at.get(node.id)
          if (!position) return null
          return (
            <NodeShape
              key={node.id}
              node={node}
              position={position}
              selected={node.id === selectedId}
              linking={node.id === linkingFrom}
              flagged={flagged.has(node.id)}
              onSelect={onSelect}
            />
          )
        })}

        {/* Rendered last so a label is never hidden under a later node's fill. */}
        {diagram.nodes.map((node) => {
          const position = at.get(node.id)
          if (!position) return null
          return <NodeLabel key={`${node.id}-label`} node={node} position={position} />
        })}

        {diagram.edges.map((edge) => (
          <EdgeLabel key={`${edge.id}-label`} edge={edge} at={at} byId={byId} />
        ))}
      </svg>
    </div>
  )
}

function Arrowhead({ id, fill }: { readonly id: string; readonly fill: string }) {
  return (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX="9"
      refY="5"
      markerWidth="6"
      markerHeight="6"
      orient="auto-start-reverse"
    >
      <path d="M 0 0 L 10 5 L 0 10 z" fill={fill} />
    </marker>
  )
}

// ── Notation that belongs to no node ─────────────────────────────────────────

/**
 * The spine and the centre line.
 *
 * A fishbone without its spine is six labelled boxes and an arrow, and a bow-tie
 * without a line through the top event does not read as having two sides. Both are
 * drawn from node positions rather than stored, so they cannot drift out of place.
 */
function Chrome({
  diagram,
  at,
  layout,
}: {
  readonly diagram: RcaDiagram
  readonly at: ReadonlyMap<string, RcaNodePosition>
  readonly layout: RcaLayout
}) {
  if (diagram.method === 'fishbone') {
    const effect = diagram.nodes.find((n) => n.kind === 'effect')
    const head = effect ? at.get(effect.id) : undefined
    if (!head) return null
    return (
      <>
        <line
          x1={16}
          y1={head.y}
          x2={head.x - RCA_NODE_WIDTH / 2}
          y2={head.y}
          stroke="var(--color-ink-muted)"
          strokeWidth={2}
          markerEnd="url(#rca-arrow)"
        />
        {diagram.nodes
          .filter((n) => n.kind === 'category')
          .map((category) => {
            const bone = at.get(category.id)
            if (!bone) return null
            // The diagonal is what makes it a bone rather than a box floating above a
            // line, and it is what tells the reader which way the spine runs.
            return (
              <line
                key={`bone-${category.id}`}
                x1={bone.x}
                y1={bone.y + (bone.y < head.y ? RCA_NODE_HEIGHT / 2 : -RCA_NODE_HEIGHT / 2)}
                x2={bone.x + 64}
                y2={head.y}
                stroke="var(--color-border)"
                strokeWidth={2}
              />
            )
          })}
      </>
    )
  }

  if (diagram.method === 'bow_tie') {
    const topEvent = diagram.nodes.find((n) => n.kind === 'top_event')
    const knot = topEvent ? at.get(topEvent.id) : undefined
    if (!knot) return null
    return (
      <>
        <line
          x1={0}
          y1={knot.y}
          x2={layout.width}
          y2={knot.y}
          stroke="var(--color-border)"
          strokeWidth={1}
          strokeDasharray="2 6"
        />
        <text
          x={12}
          y={knot.y - RCA_NODE_HEIGHT}
          fontSize={10}
          fill="var(--color-ink-muted)"
          style={{ textTransform: 'uppercase', letterSpacing: '0.08em' }}
        >
          Prevention
        </text>
        <text
          x={layout.width - 12}
          y={knot.y - RCA_NODE_HEIGHT}
          fontSize={10}
          textAnchor="end"
          fill="var(--color-ink-muted)"
          style={{ textTransform: 'uppercase', letterSpacing: '0.08em' }}
        >
          Mitigation
        </text>
      </>
    )
  }

  return null
}

// ── Edges ────────────────────────────────────────────────────────────────────

const EDGE_STYLE: Readonly<
  Record<RcaEdge['kind'], { stroke: string; marker: string; dash?: string }>
> = {
  causes: { stroke: 'var(--color-ink-muted)', marker: 'url(#rca-arrow)' },
  // An escalation pathway is drawn dashed and red because it is the one link on a
  // bow-tie that attacks rather than connects.
  defeats: { stroke: 'var(--color-severity-critical)', marker: 'url(#rca-arrow-defeats)', dash: '5 4' },
  success: { stroke: 'var(--color-severity-low)', marker: 'url(#rca-arrow-success)' },
  failure: { stroke: 'var(--color-severity-critical)', marker: 'url(#rca-arrow-failure)' },
}

function EdgeLine({
  edge,
  at,
}: {
  readonly edge: RcaEdge
  readonly at: ReadonlyMap<string, RcaNodePosition>
}) {
  const from = at.get(edge.from)
  const to = at.get(edge.to)
  if (!from || !to) return null

  const style = EDGE_STYLE[edge.kind]
  const start = edgePoint(from, to)
  const end = edgePoint(to, from)

  return (
    <line
      x1={start.x}
      y1={start.y}
      x2={end.x}
      y2={end.y}
      stroke={style.stroke}
      strokeWidth={1.5}
      markerEnd={style.marker}
      {...(style.dash ? { strokeDasharray: style.dash } : {})}
    />
  )
}

function EdgeLabel({
  edge,
  at,
  byId,
}: {
  readonly edge: RcaEdge
  readonly at: ReadonlyMap<string, RcaNodePosition>
  readonly byId: ReadonlyMap<string, RcaNode>
}) {
  const from = at.get(edge.from)
  const to = at.get(edge.to)
  if (!from || !to) return null

  // Only the branch polarity and a probability are worth the ink. Labelling every
  // ordinary causal arrow "leads to" would triple the text on the canvas and say
  // nothing the arrow does not.
  const parts: string[] = []
  if (edge.kind === 'success') parts.push('worked')
  if (edge.kind === 'failure') parts.push('failed')
  if (edge.kind === 'defeats' && byId.get(edge.to)?.kind === 'barrier') parts.push('defeats')
  if (edge.probability !== undefined) parts.push(edge.probability.toFixed(2))
  if (parts.length === 0) return null

  return (
    <text
      x={(from.x + to.x) / 2}
      y={(from.y + to.y) / 2 - 5}
      fontSize={10}
      textAnchor="middle"
      fill={EDGE_STYLE[edge.kind].stroke}
      style={{ pointerEvents: 'none' }}
    >
      {parts.join(' · ')}
    </text>
  )
}

/** Where a line touches a node's box, so arrowheads land on the edge and not the middle. */
function edgePoint(from: RcaNodePosition, to: RcaNodePosition): { x: number; y: number } {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (dx === 0 && dy === 0) return { x: from.x, y: from.y }

  const halfW = RCA_NODE_WIDTH / 2 + 4
  const halfH = RCA_NODE_HEIGHT / 2 + 4
  const scale = Math.min(
    dx === 0 ? Number.POSITIVE_INFINITY : halfW / Math.abs(dx),
    dy === 0 ? Number.POSITIVE_INFINITY : halfH / Math.abs(dy),
  )
  return { x: from.x + dx * scale, y: from.y + dy * scale }
}

// ── Nodes ────────────────────────────────────────────────────────────────────

/**
 * A barrier is coloured by how it PERFORMED, not by which side it is on.
 *
 * The side is already unmissable — it is which half of the canvas the box is in. What
 * a reader is actually looking for on an incident bow-tie is which defences failed,
 * and colouring by kind would spend the strongest visual signal on the thing they can
 * already see.
 */
const BARRIER_STATE_FILL: Readonly<Record<string, string>> = {
  effective: 'var(--color-severity-low)',
  degraded: 'var(--color-severity-medium)',
  failed: 'var(--color-severity-high)',
  absent: 'var(--color-severity-critical)',
}

function accentFor(node: RcaNode): string {
  if (node.kind === 'barrier') {
    return node.barrierState === undefined
      ? 'var(--color-ink-muted)'
      : BARRIER_STATE_FILL[node.barrierState] ?? 'var(--color-ink-muted)'
  }
  switch (node.kind) {
    case 'problem':
    case 'effect':
    case 'top_event':
    case 'initiating_event':
      return 'var(--color-severity-critical)'
    case 'threat':
    case 'escalation_factor':
      return 'var(--color-severity-medium)'
    case 'consequence':
      return 'var(--color-severity-high)'
    case 'outcome':
      return node.outcomeSeverity === 'none' || node.outcomeSeverity === 'minor'
        ? 'var(--color-severity-low)'
        : 'var(--color-severity-high)'
    case 'category':
      return 'var(--color-ink)'
    default:
      return 'var(--color-ink-muted)'
  }
}

function NodeShape({
  node,
  position,
  selected,
  linking,
  flagged,
  onSelect,
}: {
  readonly node: RcaNode
  readonly position: RcaNodePosition
  readonly selected: boolean
  readonly linking: boolean
  readonly flagged: boolean
  readonly onSelect: (nodeId: string) => void
}) {
  const accent = accentFor(node)
  const stroke = flagged ? 'var(--color-severity-critical)' : accent
  // A ring, not a colour: "we are acting on this" has to survive being drawn on top of
  // whatever the node's own colour already says.
  const strokeWidth = selected || linking ? 3 : node.carriedForward === true ? 2.5 : 1.5

  const common = {
    fill: 'var(--color-surface)',
    stroke,
    strokeWidth,
    ...(node.carriedForward === true && !selected ? { strokeDasharray: '1 0' } : {}),
    ...(node.ruledOut === true ? { opacity: 0.55 } : {}),
  }

  const w = RCA_NODE_WIDTH
  const h = RCA_NODE_HEIGHT

  const body = (() => {
    switch (node.kind) {
      case 'top_event':
      case 'pivotal_event': {
        // A diamond says "this is the pivot" in both notations that use one.
        const half = h * 0.9
        return (
          <polygon
            points={`${position.x},${position.y - half} ${position.x + w / 2},${position.y} ${position.x},${position.y + half} ${position.x - w / 2},${position.y}`}
            {...common}
          />
        )
      }
      case 'basic_event':
        // The circle is the fault tree's way of saying "this is where the analysis stops".
        return <circle cx={position.x} cy={position.y} r={h * 0.72} {...common} />
      case 'undeveloped_event': {
        const half = h * 0.7
        return (
          <polygon
            points={`${position.x - w / 2.6},${position.y - half} ${position.x + w / 2.6},${position.y - half} ${position.x + w / 2.2},${position.y + half} ${position.x - w / 2.2},${position.y + half}`}
            {...common}
            strokeDasharray="4 3"
          />
        )
      }
      case 'gate':
        return <GateShape node={node} position={position} common={common} />
      case 'barrier':
        // Narrow and upright: a barrier stands across a pathway.
        return (
          <rect
            x={position.x - w / 2.4}
            y={position.y - h / 2}
            width={w / 1.2}
            height={h}
            rx={3}
            {...common}
            fill={
              node.barrierState === undefined
                ? 'var(--color-surface)'
                : 'var(--color-surface-muted)'
            }
          />
        )
      default:
        return (
          <rect
            x={position.x - w / 2}
            y={position.y - h / 2}
            width={w}
            height={h}
            rx={node.kind === 'category' ? 3 : 8}
            {...common}
          />
        )
    }
  })()

  return (
    <g
      onClick={() => onSelect(node.id)}
      style={{ cursor: 'pointer' }}
      role="button"
      tabIndex={0}
      aria-label={node.label || node.kind}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(node.id)
        }
      }}
    >
      {body}
      {selected && (
        <rect
          x={position.x - RCA_NODE_WIDTH / 2 - 8}
          y={position.y - RCA_NODE_HEIGHT / 2 - 10}
          width={RCA_NODE_WIDTH + 16}
          height={RCA_NODE_HEIGHT + 20}
          rx={10}
          fill="none"
          stroke="var(--color-ink)"
          strokeWidth={1}
          strokeDasharray="3 3"
        />
      )}
    </g>
  )
}

/**
 * AND is flat-bottomed, OR is curved. That is the notation, and it is the only thing
 * on a fault tree a reader cannot infer from anything else.
 */
function GateShape({
  node,
  position,
  common,
}: {
  readonly node: RcaNode
  readonly position: RcaNodePosition
  readonly common: Record<string, unknown>
}) {
  const w = 76
  const h = 44
  const left = position.x - w / 2
  const right = position.x + w / 2
  const top = position.y - h / 2
  const bottom = position.y + h / 2

  if (node.gateType === 'and') {
    return (
      <path
        d={`M ${left} ${bottom} L ${left} ${position.y} A ${w / 2} ${h / 2} 0 0 1 ${right} ${position.y} L ${right} ${bottom} Z`}
        {...common}
      />
    )
  }
  if (node.gateType === 'or') {
    return (
      <path
        d={`M ${left} ${bottom} Q ${position.x} ${bottom - h / 2.5} ${right} ${bottom} L ${right} ${position.y} A ${w / 2} ${h / 2} 0 0 0 ${left} ${position.y} Z`}
        {...common}
      />
    )
  }
  // Undecided: drawn as an empty outline rather than guessed at, because a gate drawn
  // as AND when nobody chose AND is a claim about the failure that nobody made.
  return (
    <rect
      x={left}
      y={top}
      width={w}
      height={h}
      rx={4}
      {...common}
      strokeDasharray="4 3"
      stroke="var(--color-severity-critical)"
    />
  )
}

const KIND_BADGE: Readonly<Record<string, string>> = {
  preventive: 'P',
  mitigative: 'M',
  escalation_control: 'E',
}

function NodeLabel({
  node,
  position,
}: {
  readonly node: RcaNode
  readonly position: RcaNodePosition
}) {
  const caption = captionFor(node)
  const lines = wrap(node.label || '—', node.kind === 'gate' ? 12 : 24, 3)
  const lineHeight = 12
  const start = position.y - ((lines.length - 1) * lineHeight) / 2 + (caption ? 4 : 0)

  return (
    <g style={{ pointerEvents: 'none' }}>
      {caption && (
        <text
          x={position.x}
          y={position.y - RCA_NODE_HEIGHT / 2 - 6}
          fontSize={9}
          textAnchor="middle"
          fill="var(--color-ink-muted)"
          style={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}
        >
          {caption}
        </text>
      )}
      {lines.map((line, index) => (
        <text
          key={line + String(index)}
          x={position.x}
          y={start + index * lineHeight}
          fontSize={11}
          textAnchor="middle"
          fill="var(--color-ink)"
          fontFamily="Arial, Helvetica, sans-serif"
        >
          {line}
        </text>
      ))}
      {node.kind === 'barrier' && node.barrierKind && (
        <text
          x={position.x + RCA_NODE_WIDTH / 2.4 - 8}
          y={position.y - RCA_NODE_HEIGHT / 2 + 12}
          fontSize={10}
          textAnchor="middle"
          fill={accentFor(node)}
          fontWeight={700}
        >
          {KIND_BADGE[node.barrierKind] ?? ''}
        </text>
      )}
      {node.actual === true && (
        <text
          x={position.x}
          y={position.y + RCA_NODE_HEIGHT / 2 + 12}
          fontSize={9}
          textAnchor="middle"
          fill="var(--color-severity-critical)"
          fontWeight={700}
        >
          WHAT HAPPENED
        </text>
      )}
    </g>
  )
}

/** The one piece of a node's meaning that its shape cannot carry. */
function captionFor(node: RcaNode): string {
  if (node.kind === 'gate') return node.gateType === undefined ? 'no logic' : node.gateType
  if (node.kind === 'category') {
    const label = node.category ? FISHBONE_CATEGORY_LABELS[node.category] : 'uncategorised'
    return node.ruledOut === true ? `${label} · ruled out` : label
  }
  if (node.kind === 'barrier') return node.barrierState ?? 'performance not recorded'
  if (node.kind === 'outcome') return node.outcomeSeverity ?? 'severity not set'
  if (node.kind === 'undeveloped_event') return 'undeveloped'
  return ''
}

/** Break a label onto at most `maxLines`, eliding the rest. */
function wrap(text: string, width: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter((w) => w !== '')
  const lines: string[] = []
  let current = ''

  for (const word of words) {
    const candidate = current === '' ? word : `${current} ${word}`
    if (candidate.length <= width) {
      current = candidate
      continue
    }
    if (current !== '') lines.push(current)
    current = word
    if (lines.length === maxLines) break
  }
  if (current !== '' && lines.length < maxLines) lines.push(current)

  if (lines.length === maxLines) {
    const last = lines[maxLines - 1] ?? ''
    const consumed = lines.join(' ').length
    if (consumed < text.length) {
      lines[maxLines - 1] = `${last.slice(0, Math.max(0, width - 1))}…`
    }
  }
  return lines.length === 0 ? ['—'] : lines
}
