// ============================================================
// AccessGraph — Telemetry Inspector (Sprint 3: AST Data Wiring)
// Binds Sprint 2 AST metadata directly into the 400px panel:
//   • Risk score from AST effective permissions (not heuristic)
//   • IAM policy block renderer in JetBrains Mono
//   • AST telemetry badges (fullAdmin, IAMWrite, wildcards)
//   • Sparklines seeded from real edge + AST counters
// ============================================================
import React, { useMemo, useState } from 'react'
import { useGraphStore, type GraphNode, type GraphEdge } from '../store/useGraphStore'

// ── Risk config ───────────────────────────────────────────────
const RISK_CONFIG = {
  critical: { color: '#EF4444', label: 'CRITICAL', glow: 'rgba(239,68,68,0.25)' },
  high:     { color: '#f97316', label: 'HIGH',     glow: 'rgba(249,115,22,0.22)' },
  medium:   { color: '#fbbf24', label: 'MEDIUM',   glow: 'rgba(251,191,36,0.2)'  },
  low:      { color: '#34d399', label: 'LOW',      glow: 'rgba(52,211,153,0.2)'  },
  none:     { color: '#4b5563', label: 'CLEAN',    glow: 'rgba(75,85,99,0.2)'    },
} as const

const TYPE_ICONS: Record<string, string> = {
  user: '👤', role: '🎭', group: '👥', policy: '📋',
  resource: '📦', service: '⚙️', account: '🏢', unknown: '❓',
  AZURE_PRINCIPAL: '👤',
  AZURE_ROLE_ASSIGNMENT: '🔑',
  AZURE_SUBSCRIPTION: '☁️',
  K8S_SERVICE_ACCOUNT: '🤖',
  K8S_CLUSTER_ROLE: '🛡️',
  K8S_POD: '⎈',
}

const EDGE_TYPE_COLORS: Record<string, string> = {
  allow: '#34d399', deny: '#EF4444', assume: '#8B5CF6',
  attach: '#fbbf24', member: '#06B6D4', trust: '#60a5fa',
}

// ── AST metadata keys emitted by Sprint 2 worker ─────────────
// These live in node.metadata after the worker's detectEntityRisk pass.
const AST_META_KEYS = [
  'hasFullAdmin', 'hasIAMWrite', 'wildcardedServices',
  'allowStatementCount', 'explicitDenyCount',
] as const

type ASTMeta = {
  hasFullAdmin:        boolean
  hasIAMWrite:         boolean
  wildcardedServices:  string      // comma-separated service list
  allowStatementCount: number
  explicitDenyCount:   number
}

function extractASTMeta(metadata: Record<string, unknown>): ASTMeta {
  return {
    hasFullAdmin:        Boolean(metadata['hasFullAdmin']),
    hasIAMWrite:         Boolean(metadata['hasIAMWrite']),
    wildcardedServices:  String(metadata['wildcardedServices'] ?? ''),
    allowStatementCount: Number(metadata['allowStatementCount'] ?? 0),
    explicitDenyCount:   Number(metadata['explicitDenyCount'] ?? 0),
  }
}

// ── Risk score derived from AST-level data ────────────────────
// Uses the real AST telemetry when present, falls back to the
// riskLevel label weight + connection bonus otherwise.
function deriveRiskScore(
  node: GraphNode,
  astMeta: ASTMeta,
  outgoingCount: number,
): number {
  if (astMeta.hasFullAdmin)  return 100
  if (astMeta.hasIAMWrite) {
    const base = 75
    const connBonus = Math.min(outgoingCount, 15)
    return Math.min(base + connBonus, 95)
  }
  const wildcardSvcs = astMeta.wildcardedServices
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  if (wildcardSvcs.length > 0) {
    return Math.min(55 + wildcardSvcs.length * 5 + Math.min(outgoingCount, 10), 90)
  }
  if (astMeta.allowStatementCount > 0) {
    const stmtScore = Math.min(astMeta.allowStatementCount * 4, 40)
    return Math.min(stmtScore + Math.min(outgoingCount * 2, 20), 60)
  }
  // Fallback to riskLevel label weight
  const riskWeight: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, none: 0 }
  const base = (riskWeight[node.riskLevel ?? 'none'] ?? 0) * 20
  return Math.min(base + Math.min(outgoingCount * 2, 20), 100)
}

// ── Icon components ───────────────────────────────────────────
const XIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
  </svg>
)

const ArrowRightIcon = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
  </svg>
)

const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
    style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 200ms ease' }}>
    <polyline points="9 18 15 12 9 6"/>
  </svg>
)

// ── Sparkline SVG ─────────────────────────────────────────────
interface SparklineProps { data: number[]; color: string; width?: number; height?: number }

const Sparkline: React.FC<SparklineProps> = ({ data, color, width = 60, height = 18 }) => {
  if (data.length < 2) return null
  const max = Math.max(...data, 1)
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * width},${height - (v / max) * height}`).join(' ')
  return (
    <svg className="sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.8"/>
    </svg>
  )
}

// ── Edge type histogram ───────────────────────────────────────
const EdgeHistogram: React.FC<{ outgoing: GraphEdge[]; incoming: GraphEdge[] }> = ({ outgoing, incoming }) => {
  const types = Object.keys(EDGE_TYPE_COLORS)
  const outCounts = types.map(t => outgoing.filter(e => e.type === t).length)
  const inCounts  = types.map(t => incoming.filter(e => e.type === t).length)
  const maxCount  = Math.max(...outCounts, ...inCounts, 1)

  return (
    <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-subtle)' }}>
      <div className="section-label" style={{ marginBottom: 8 }}>Edge Distribution</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {types.map((t, i) => {
          if (outCounts[i] === 0 && inCounts[i] === 0) return null
          const color = EDGE_TYPE_COLORS[t]
          return (
            <div key={t}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
                <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', minWidth: 48 }}>{t}</span>
                <div style={{ flex: 1, margin: '0 8px', display: 'flex', gap: 2 }}>
                  <div style={{ flex: 1, height: 4, background: 'var(--bg-elevated)', borderRadius: 2, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${(outCounts[i] / maxCount) * 100}%`, background: color, borderRadius: 2, transition: 'width 400ms ease' }} />
                  </div>
                  <div style={{ flex: 1, height: 4, background: 'var(--bg-elevated)', borderRadius: 2, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${(inCounts[i] / maxCount) * 100}%`, background: color, borderRadius: 2, opacity: 0.5, transition: 'width 400ms ease' }} />
                  </div>
                </div>
                <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color, minWidth: 28, textAlign: 'right' }}>
                  {outCounts[i] + inCounts[i]}
                </span>
              </div>
            </div>
          )
        })}
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 6 }}>
        <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>■ OUT</span>
        <span style={{ fontSize: 9, color: 'var(--text-muted)', opacity: 0.5 }}>■ IN</span>
      </div>
    </div>
  )
}

// ── AST Telemetry Badges ──────────────────────────────────────
// Render Sprint 2 AST effective-permissions flags as status chips.
const ASTTelemetryBadges: React.FC<{ astMeta: ASTMeta }> = ({ astMeta }) => {
  const wildcardSvcs = astMeta.wildcardedServices.split(',').map(s => s.trim()).filter(Boolean)

  // Only render when there is any AST data
  const hasASTData = astMeta.hasFullAdmin || astMeta.hasIAMWrite ||
    wildcardSvcs.length > 0 || astMeta.allowStatementCount > 0

  if (!hasASTData) return null

  return (
    <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)', background: 'rgba(7,10,17,0.4)' }}>
      <div className="section-label" style={{ marginBottom: 8 }}>AST Permission Surface</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>

        {astMeta.hasFullAdmin && (
          <div style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 8px', borderRadius: 99,
            background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)',
            boxShadow: '0 0 10px rgba(239,68,68,0.15)',
          }}>
            <span style={{ fontSize: 9, color: '#EF4444', fontWeight: 700, letterSpacing: '0.1em', fontFamily: 'var(--font-mono)' }}>
              ⚠ FULL ADMIN
            </span>
          </div>
        )}

        {astMeta.hasIAMWrite && !astMeta.hasFullAdmin && (
          <div style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 8px', borderRadius: 99,
            background: 'rgba(249,115,22,0.12)', border: '1px solid rgba(249,115,22,0.35)',
          }}>
            <span style={{ fontSize: 9, color: '#f97316', fontWeight: 700, letterSpacing: '0.1em', fontFamily: 'var(--font-mono)' }}>
              IAM WRITE
            </span>
          </div>
        )}

        {wildcardSvcs.filter(s => s !== '~broad-not-action~').map(svc => (
          <div key={svc} style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 8px', borderRadius: 99,
            background: 'rgba(139,92,246,0.1)', border: '1px solid rgba(139,92,246,0.3)',
          }}>
            <span style={{ fontSize: 9, color: '#8B5CF6', fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
              {svc === '*' ? 'ALL SERVICES' : `${svc.toUpperCase()}:*`}
            </span>
          </div>
        ))}

        {astMeta.allowStatementCount > 0 && (
          <div style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 8px', borderRadius: 99,
            background: 'rgba(52,211,153,0.08)', border: '1px solid rgba(52,211,153,0.25)',
          }}>
            <span style={{ fontSize: 9, color: '#34d399', fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
              {astMeta.allowStatementCount} ALLOW
            </span>
          </div>
        )}

        {astMeta.explicitDenyCount > 0 && (
          <div style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 8px', borderRadius: 99,
            background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)',
          }}>
            <span style={{ fontSize: 9, color: '#EF4444', fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
              {astMeta.explicitDenyCount} DENY
            </span>
          </div>
        )}
      </div>
    </div>
  )
}

// ── IAM Policy Block Renderer ─────────────────────────────────
// Renders raw IAM metadata fields with JetBrains Mono in a
// collapsible terminal-style block.
interface PolicyBlockProps {
  metadata: Record<string, unknown>
  astMeta:  ASTMeta
}

// Fields we surface-render as "policy data" (exclude AST internals shown above)
const POLICY_DISPLAY_FIELDS = new Set(AST_META_KEYS)

const PolicyBlock: React.FC<PolicyBlockProps> = ({ metadata, astMeta }) => {
  const [open, setOpen] = useState(false)

  // Build renderable policy-layer entries
  const entries = Object.entries(metadata).filter(([k]) => !POLICY_DISPLAY_FIELDS.has(k as typeof AST_META_KEYS[number]))

  if (entries.length === 0 && !astMeta.hasFullAdmin && !astMeta.hasIAMWrite) return null

  return (
    <div style={{ padding: '0 16px 12px', borderBottom: '1px solid var(--border-subtle)' }}>
      <button
        id="policy-block-toggle"
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '10px 0', background: 'none', border: 'none', cursor: 'pointer',
        }}
      >
        <span className="section-label">IAM Policy Data</span>
        <ChevronIcon open={open} />
      </button>

      {open && (
        <div style={{
          background: 'rgba(7,10,17,0.7)',
          border: '1px solid rgba(139,92,246,0.15)',
          borderRadius: 'var(--radius-md)',
          padding: '10px 12px',
          fontFamily: 'var(--font-mono)',
          fontSize: 10.5,
          lineHeight: 1.8,
          color: 'var(--text-code)',
          overflowX: 'auto',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all',
          animation: 'fadeIn 150ms ease',
        }}>
          {/* Synthetic policy summary line */}
          <span style={{ color: '#8B5CF6' }}>// Effective permission surface</span>{'\n'}
          {astMeta.hasFullAdmin && (
            <><span style={{ color: '#EF4444' }}>Action</span>
              <span style={{ color: 'var(--text-muted)' }}>: </span>
              <span style={{ color: '#fbbf24' }}>"*"</span>
              <span style={{ color: 'var(--text-muted)' }}>  // ⚠ Full administrator</span>{'\n'}</>
          )}
          {astMeta.hasIAMWrite && !astMeta.hasFullAdmin && (
            <><span style={{ color: '#f97316' }}>Action</span>
              <span style={{ color: 'var(--text-muted)' }}>: </span>
              <span style={{ color: '#fbbf24' }}>"iam:Write*"</span>
              <span style={{ color: 'var(--text-muted)' }}>  // privilege escalation risk</span>{'\n'}</>
          )}
          {astMeta.allowStatementCount > 0 && (
            <><span style={{ color: '#34d399' }}>Statements</span>
              <span style={{ color: 'var(--text-muted)' }}>: </span>
              <span style={{ color: '#06B6D4' }}>{astMeta.allowStatementCount} Allow</span>
              {astMeta.explicitDenyCount > 0 &&
                <><span style={{ color: 'var(--text-muted)' }}> · </span>
                  <span style={{ color: '#EF4444' }}>{astMeta.explicitDenyCount} Deny</span></>}
              {'\n'}</>
          )}

          {/* Entity-level metadata key/value pairs */}
          {entries.length > 0 && (
            <>{'\n'}<span style={{ color: '#8B5CF6' }}>// Entity metadata</span>{'\n'}</>
          )}
          {entries.map(([k, v]) => {
            const valStr = typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v)
            const isString = typeof v === 'string'
            const isNum = typeof v === 'number'
            const isBool = typeof v === 'boolean'
            return (
              <span key={k}>
                <span style={{ color: '#06B6D4' }}>{k}</span>
                <span style={{ color: 'var(--text-muted)' }}>: </span>
                <span style={{ color: isBool ? '#f97316' : isNum ? '#34d399' : isString ? '#fbbf24' : 'var(--text-secondary)' }}>
                  {isString ? `"${valStr}"` : valStr}
                </span>
                {'\n'}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── Main NodeInspector component ──────────────────────────────
export const NodeInspector: React.FC = () => {
  const {
    selectedNodeId, graphData, selectNode, isInspectorOpen,
    pathfinderSourceId, pathfinderTargetId, pathfinderPath, findPath,
    setPathfinderSource, setPathfinderTarget, clearPathfinder,
  } = useGraphStore()

  const node = useMemo(
    () => graphData.nodes.find(n => n.id === selectedNodeId) ?? null,
    [graphData.nodes, selectedNodeId],
  )

  const providerColor = useMemo(() => {
    if (!node) return '#8B5CF6'
    const colors: Record<string, string> = {
      aws: '#8B5CF6',     // Glow Violet
      azure: '#06B6D4',   // Cyan
      k8s: '#326ce5',     // K8S Blue
    }
    return colors[node.provider] ?? '#8B5CF6'
  }, [node])

  const connectedEdges = useMemo(() => {
    if (!node) return { outgoing: [] as GraphEdge[], incoming: [] as GraphEdge[] }
    const outgoing = graphData.links.filter(e =>
      e.source === node.id || (e.source as unknown as GraphNode)?.id === node.id,
    )
    const incoming = graphData.links.filter(e =>
      e.target === node.id || (e.target as unknown as GraphNode)?.id === node.id,
    )
    return { outgoing, incoming }
  }, [node, graphData.links])

  // ── AST metadata extraction ───────────────────────────────────
  const astMeta = useMemo(
    () => node ? extractASTMeta(node.metadata) : extractASTMeta({}),
    [node],
  )

  // ── Risk score: AST-driven when available ─────────────────────
  const riskScore = useMemo(
    () => node ? deriveRiskScore(node, astMeta, connectedEdges.outgoing.length) : 0,
    [node, astMeta, connectedEdges.outgoing.length],
  )

  // ── Sparklines seeded from real AST counters ──────────────────
  const sparkData = useMemo(() => {
    if (!node) return []
    const total = connectedEdges.outgoing.length + connectedEdges.incoming.length
    const stmts = astMeta.allowStatementCount
    // Generate 8-point series trending toward the real telemetry value
    return Array.from({ length: 8 }, (_, i) => {
      const t = i / 7
      const base = total * t + stmts * (1 - t) * 0.5
      const seed = node.id.charCodeAt(i % node.id.length) / 127
      return Math.max(0, base + seed * 2 - 1)
    })
  }, [node, connectedEdges, astMeta.allowStatementCount])

  const denySparkData = useMemo(() => {
    if (!node) return []
    const denies = astMeta.explicitDenyCount
    return Array.from({ length: 5 }, (_, i) => denies * (i / 4))
  }, [node, astMeta.explicitDenyCount])

  if (!isInspectorOpen || !node) return null

  const risk = RISK_CONFIG[node.riskLevel ?? 'none']

  const resolveLabel = (ref: string | GraphNode): string => {
    if (typeof ref !== 'string') return ref.label
    const found = graphData.nodes.find(n => n.id === ref)
    return found?.label ?? ref.split('/').pop() ?? ref
  }

  return (
    <aside id="node-inspector" className="telemetry-inspector">

      {/* ── Header ── */}
      <div style={{
        padding: '13px 16px',
        borderBottom: '1px solid rgba(139,92,246,0.15)',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        flexShrink: 0,
        background: 'linear-gradient(135deg, rgba(139,92,246,0.06), rgba(6,182,212,0.03))',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{
            width: 6, height: 6, borderRadius: '50%',
            background: risk.color, boxShadow: `0 0 8px ${risk.glow}`,
            animation: 'pulse-anim 2s ease-in-out infinite',
          }} />
          <span className="inspector-header">Telemetry Inspector</span>
          {/* Live data indicator when AST data present */}
          {astMeta.allowStatementCount > 0 && (
            <span style={{
              fontSize: 8, padding: '1px 5px', borderRadius: 99,
              background: 'rgba(52,211,153,0.12)', border: '1px solid rgba(52,211,153,0.3)',
              color: '#34d399', fontWeight: 700, letterSpacing: '0.08em', fontFamily: 'var(--font-mono)',
            }}>
              AST LIVE
            </span>
          )}
        </div>
        <button
          id="inspector-close"
          className="btn btn-ghost btn-icon btn-sm"
          onClick={() => selectNode(null)}
          style={{ cursor: 'pointer' }}
        >
          <XIcon />
        </button>
      </div>

      {/* ── Telemetry Strip — three cells wired to AST values ── */}
      <div className="telemetry-strip">
        {/* Cell 1: total connections (graph topology) */}
        <div className="telem-cell">
          <div className="telem-value" style={{ color: 'var(--cyan)' }}>
            {connectedEdges.outgoing.length + connectedEdges.incoming.length}
          </div>
          <div className="telem-label">Connections</div>
          <Sparkline data={sparkData} color="var(--cyan)" />
        </div>

        {/* Cell 2: risk score from AST effective permissions */}
        <div className="telem-cell">
          <div className="telem-value" style={{ color: risk.color }}>
            {riskScore}
          </div>
          <div className="telem-label">Risk Score</div>
          <Sparkline
            data={[0, riskScore * 0.3, riskScore * 0.6, riskScore * 0.8, riskScore]}
            color={risk.color}
          />
        </div>

        {/* Cell 3: AST Allow statement count (or outbound edges as fallback) */}
        <div className="telem-cell">
          <div className="telem-value" style={{ color: astMeta.explicitDenyCount > 0 ? '#EF4444' : 'var(--violet)' }}>
            {astMeta.allowStatementCount > 0 ? astMeta.allowStatementCount : connectedEdges.outgoing.length}
          </div>
          <div className="telem-label">
            {astMeta.allowStatementCount > 0 ? 'Allow Stmts' : 'Outbound'}
          </div>
          <Sparkline
            data={astMeta.allowStatementCount > 0
              ? [0, astMeta.allowStatementCount * 0.4, astMeta.allowStatementCount * 0.75, astMeta.allowStatementCount]
              : sparkData.map(v => v * 0.7)}
            color={astMeta.explicitDenyCount > 0 ? '#EF4444' : 'var(--violet)'}
          />
        </div>
      </div>

      {/* ── Scrollable body ── */}
      <div className="inspector-scroll">

        {/* ── Node identity card ── */}
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-subtle)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <div style={{
              width: 44, height: 44, borderRadius: 'var(--radius-md)',
              background: `${risk.color}14`, border: `1px solid ${risk.color}33`,
              boxShadow: `0 0 16px ${risk.glow}`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 22, flexShrink: 0,
            }}>
              {TYPE_ICONS[node.type] ?? '❓'}
            </div>
            <div style={{ flex: 1, overflow: 'hidden' }}>
              <div style={{
                fontFamily: 'var(--font-display)', fontWeight: 600, fontSize: 14,
                color: providerColor,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>
                {node.label}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'capitalize', marginTop: 3 }}>
                {node.type.replace(/_/g, ' ')} · <span style={{ color: providerColor, fontWeight: 700 }}>{node.provider.toUpperCase()}</span>
              </div>
            </div>
          </div>

          {/* Risk badge + progress bar */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '4px 12px', borderRadius: 99,
              background: `${risk.color}12`, border: `1px solid ${risk.color}30`,
              boxShadow: `0 0 12px ${risk.glow}`,
            }}>
              <div style={{ width: 5, height: 5, borderRadius: '50%', background: risk.color }} />
              <span style={{
                fontFamily: 'var(--font-display)', fontSize: 10, fontWeight: 700,
                letterSpacing: '0.1em', color: risk.color,
              }}>
                {risk.label} RISK
              </span>
            </div>
            <div style={{ flex: 1, height: 4, background: 'var(--bg-elevated)', borderRadius: 99, overflow: 'hidden' }}>
              <div style={{
                height: '100%', width: `${riskScore}%`,
                background: `linear-gradient(90deg, ${risk.color}88, ${risk.color})`,
                borderRadius: 99, transition: 'width 600ms ease',
              }} />
            </div>
          </div>
        </div>

        {/* ── Cross-Cloud Trust Parameters ── */}
        {(() => {
          const meta = node.metadata
          const hasOidc = meta.sub || meta.federatedArn
          const hasWorkload = meta.clientId || meta.awsRoleArn || (meta.annotations && ((meta.annotations as any)['azure.workload.identity/client-id'] || (meta.annotations as any)['eks.amazonaws.com/role-arn']))
          
          if (!hasOidc && !hasWorkload && node.type !== 'AZURE_PRINCIPAL' && node.type !== 'K8S_SERVICE_ACCOUNT') {
            return null
          }

          const oidcSub = meta.sub as string | undefined
          const fedArn = meta.federatedArn as string | undefined
          
          const annotations = (meta.annotations as Record<string, unknown> | undefined) ?? {}
          const azureClientId = (meta.clientId as string | undefined) ?? (annotations['azure.workload.identity/client-id'] as string | undefined)
          const awsRoleArn = (annotations['eks.amazonaws.com/role-arn'] as string | undefined)

          return (
            <div style={{
              padding: '12px 16px',
              borderBottom: '1px solid var(--border-subtle)',
              background: `${providerColor}05`
            }}>
              <div style={{
                fontFamily: 'var(--font-display)', fontSize: 10, fontWeight: 700,
                letterSpacing: '0.1em', color: providerColor, textTransform: 'uppercase', marginBottom: 8
              }}>
                Cross-Cloud Trust Parameters
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {oidcSub && (
                  <div style={{ fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>OIDC Subject:</span>{' '}
                    <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', fontSize: 10 }}>{oidcSub}</code>
                  </div>
                )}
                {fedArn && (
                  <div style={{ fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Federated Identity:</span>{' '}
                    <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', fontSize: 10, wordBreak: 'break-all' }}>{fedArn}</code>
                  </div>
                )}
                {azureClientId && (
                  <div style={{ fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Azure Client ID:</span>{' '}
                    <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', fontSize: 10 }}>{azureClientId}</code>
                  </div>
                )}
                {awsRoleArn && (
                  <div style={{ fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>AWS Role Mapping:</span>{' '}
                    <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', fontSize: 10, wordBreak: 'break-all' }}>{awsRoleArn}</code>
                  </div>
                )}
                {node.type === 'K8S_SERVICE_ACCOUNT' && (
                  <div style={{ fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>K8s Namespace:</span>{' '}
                    <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', fontSize: 10 }}>{(meta.namespace as string) ?? 'default'}</code>
                  </div>
                )}
              </div>
            </div>
          )
        })()}

        {/* ── AST Permission Surface badges ── */}
        <ASTTelemetryBadges astMeta={astMeta} />

        {/* ── Pathfinder control panel ── */}
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)', background: 'rgba(139,92,246,0.03)' }}>
          <div style={{
            fontFamily: 'var(--font-display)', fontSize: 10, fontWeight: 700,
            letterSpacing: '0.1em', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8,
          }}>
            Privilege Escalation Pathfinder
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button
              id="pathfinder-set-source"
              className="btn btn-sm btn-violet"
              style={{ flex: 1, fontSize: 10, cursor: 'pointer' }}
              onClick={() => setPathfinderSource(node.id)}
            >
              🏁 Set Start
            </button>
            <button
              id="pathfinder-set-target"
              className="btn btn-sm btn-cyan"
              style={{ flex: 1, fontSize: 10, cursor: 'pointer' }}
              onClick={() => setPathfinderTarget(node.id)}
            >
              🎯 Set Target
            </button>
          </div>

          {(pathfinderSourceId || pathfinderTargetId) && (
            <div style={{
              fontSize: 11, background: 'rgba(7,10,17,0.6)', padding: 10,
              borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)',
            }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div className="truncate">
                  🏁 <strong>Start:</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--violet)' }}>
                    {pathfinderSourceId ? pathfinderSourceId.split('/').pop() : 'Not set'}
                  </span>
                </div>
                <div className="truncate">
                  🎯 <strong>Target:</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--cyan)' }}>
                    {pathfinderTargetId ? pathfinderTargetId.split('/').pop() : 'Not set'}
                  </span>
                </div>
              </div>

              {pathfinderSourceId && pathfinderTargetId && (
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button
                    id="pathfinder-analyze"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1, cursor: 'pointer' }}
                    onClick={() => { if (findPath) findPath(pathfinderSourceId, pathfinderTargetId) }}
                  >
                    Analyze Path
                  </button>
                  <button
                    id="pathfinder-reset"
                    className="btn btn-ghost btn-sm"
                    style={{ fontSize: 10, cursor: 'pointer' }}
                    onClick={clearPathfinder}
                  >
                    Reset
                  </button>
                </div>
              )}

              {pathfinderPath !== null && (
                <div style={{ marginTop: 10, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                  {pathfinderPath.length > 0 ? (
                    <div>
                      <span style={{ color: 'var(--emerald)', fontWeight: 600 }}>Path found!</span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 11 }}> ({pathfinderPath.length - 1} hops)</span>
                    </div>
                  ) : (
                    <span style={{ color: 'var(--crimson)', fontWeight: 600 }}>No path exists</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── ARN ── */}
        {node.arn && (
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)' }}>
            <div className="section-label" style={{ marginBottom: 6 }}>ARN</div>
            <code style={{
              fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-code)',
              lineHeight: 1.7, wordBreak: 'break-all', display: 'block',
              background: 'rgba(6,182,212,0.04)', padding: '6px 8px',
              borderRadius: 'var(--radius-sm)', border: '1px solid rgba(6,182,212,0.12)',
            }}>
              {node.arn}
            </code>
          </div>
        )}

        {/* ── IAM Policy Block (collapsible JetBrains Mono renderer) ── */}
        <PolicyBlock metadata={node.metadata} astMeta={astMeta} />

        {/* ── Edge histogram ── */}
        {(connectedEdges.outgoing.length > 0 || connectedEdges.incoming.length > 0) && (
          <EdgeHistogram outgoing={connectedEdges.outgoing} incoming={connectedEdges.incoming} />
        )}

        {/* ── Connections list ── */}
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <div className="section-label">Connections</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <span className="badge badge-cyan">{connectedEdges.outgoing.length} out</span>
              <span className="badge badge-violet">{connectedEdges.incoming.length} in</span>
            </div>
          </div>

          {connectedEdges.outgoing.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Outgoing</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {connectedEdges.outgoing.slice(0, 10).map((e, i) => (
                  <EdgeRow key={i} label={resolveLabel(e.target)} edgeLabel={e.label} type={e.type} direction="out" />
                ))}
                {connectedEdges.outgoing.length > 10 && (
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 8 }}>+{connectedEdges.outgoing.length - 10} more…</span>
                )}
              </div>
            </div>
          )}

          {connectedEdges.incoming.length > 0 && (
            <div>
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Incoming</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {connectedEdges.incoming.slice(0, 10).map((e, i) => (
                  <EdgeRow key={i} label={resolveLabel(e.source)} edgeLabel={e.label} type={e.type} direction="in" />
                ))}
                {connectedEdges.incoming.length > 10 && (
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 8 }}>+{connectedEdges.incoming.length - 10} more…</span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ── Metadata rows (non-AST keys) ── */}
        {Object.entries(node.metadata).filter(([k]) => !POLICY_DISPLAY_FIELDS.has(k as typeof AST_META_KEYS[number])).length > 0 && (
          <div style={{ padding: '12px 16px' }}>
            <div className="section-label" style={{ marginBottom: 10 }}>Metadata</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {Object.entries(node.metadata)
                .filter(([k]) => !POLICY_DISPLAY_FIELDS.has(k as typeof AST_META_KEYS[number]))
                .slice(0, 16)
                .map(([k, v]) => (
                  <MetaRow key={k} label={k} value={String(v)} />
                ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}

// ── Sub-components ────────────────────────────────────────────
const EdgeRow: React.FC<{ label: string; edgeLabel: string; type: string; direction: 'in' | 'out' }> = ({ label, type, direction }) => (
  <div style={{
    display: 'flex', alignItems: 'center', gap: 6,
    padding: '5px 8px', borderRadius: 'var(--radius-sm)',
    background: `${EDGE_TYPE_COLORS[type] ?? '#555'}08`,
    border: `1px solid ${EDGE_TYPE_COLORS[type] ?? 'var(--border-subtle)'}22`,
  }}>
    <div style={{ color: EDGE_TYPE_COLORS[type] ?? 'var(--text-muted)', transform: direction === 'in' ? 'rotate(180deg)' : 'none', flexShrink: 0 }}>
      <ArrowRightIcon />
    </div>
    <span style={{ fontSize: 11, color: 'var(--text-secondary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      {label}
    </span>
    <span style={{
      fontSize: 9, padding: '1px 6px', borderRadius: 99,
      background: `${EDGE_TYPE_COLORS[type] ?? '#555'}18`,
      color: EDGE_TYPE_COLORS[type] ?? 'var(--text-muted)',
      fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em',
      whiteSpace: 'nowrap', flexShrink: 0,
    }}>{type}</span>
  </div>
)

const MetaRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
    <span style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.1em', fontWeight: 700 }}>{label}</span>
    <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', wordBreak: 'break-all', lineHeight: 1.5 }}>{value}</span>
  </div>
)
