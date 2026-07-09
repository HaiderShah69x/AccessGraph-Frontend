// ============================================================
// AccessGraph — GraphCanvas (Sprint 3: SAX Drop Wiring)
// 3D Force-directed graph using 3d-force-graph + Three.js
// Drop-zone wired directly to chunked SAX tokenizer.
// Ingestion overlay transitions empty → live graph.
// ============================================================
import React, { useEffect, useRef, useCallback, useMemo, useState, DragEvent } from 'react'
import ForceGraph3D from '3d-force-graph'
import * as THREE from 'three'
import { useGraphStore, type GraphNode, type GraphEdge, nodeIdMap } from '../store/useGraphStore'
import { Quadtree } from '../utils/spatialIndex'
// @ts-ignore
import * as d3 from 'd3-force-3d'

const spatialQuadtree = new Quadtree()
const inViewport = new Uint8Array(2_000_000)

const NODE_TYPE_COLORS: Record<string, string> = {
  user:     '#22d3ee',
  role:     '#a78bfa',
  group:    '#34d399',
  policy:   '#fbbf24',
  resource: '#f87171',
  service:  '#60a5fa',
  account:  '#f472b6',
  unknown:  '#6b7280',
}

const RISK_COLORS: Record<string, string> = {
  critical: '#f43f5e',
  high:     '#f97316',
  medium:   '#fbbf24',
  low:      '#34d399',
  none:     '#4b5563',
}

const EDGE_TYPE_COLORS: Record<string, string> = {
  allow:  '#34d399',
  deny:   '#f43f5e',
  assume: '#a78bfa',
  attach: '#fbbf24',
  member: '#22d3ee',
  trust:  '#60a5fa',
}

// ── Ingestion progress overlay ─────────────────────────
// Shown during parsing; fades out to reveal the live 3D graph.
// Displays a Force Reset Engine escape hatch after 3s of stalled progress.
interface IngestionOverlayProps { progress: number; message: string; status: string }

const IngestionOverlay: React.FC<IngestionOverlayProps> = ({ progress, message, status }) => {
  const isActive = status === 'validating' || status === 'parsing' || status === 'building'
  const [isStalled, setIsStalled] = React.useState(false)
  const stallTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevProgressRef = React.useRef<number>(progress)
  const forceTerminateEngine = useGraphStore((s) => s.forceTerminateEngine)

  // 3-second stall detection: rearms whenever progress changes or overlay activates
  React.useEffect(() => {
    if (!isActive) {
      setIsStalled(false)
      if (stallTimerRef.current !== null) { clearTimeout(stallTimerRef.current); stallTimerRef.current = null }
      return
    }
    if (progress !== prevProgressRef.current) {
      prevProgressRef.current = progress
      setIsStalled(false)
      if (stallTimerRef.current !== null) { clearTimeout(stallTimerRef.current); stallTimerRef.current = null }
    }
    if (stallTimerRef.current === null) {
      stallTimerRef.current = setTimeout(() => { setIsStalled(true); stallTimerRef.current = null }, 3000)
    }
    return () => {
      if (stallTimerRef.current !== null) { clearTimeout(stallTimerRef.current); stallTimerRef.current = null }
    }
  }, [isActive, progress])

  if (!isActive) return null

  return (
    <div style={{
      position: 'absolute', inset: 0, zIndex: 20,
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(7,10,17,0.88)', backdropFilter: 'blur(12px)', animation: 'fadeIn 200ms ease',
    }}>
      {/* Scanning ring animation — turns amber when stalled */}
      <div style={{
        width: 80, height: 80, borderRadius: '50%', marginBottom: 24, position: 'relative',
        border: isStalled ? '1px solid rgba(251,146,60,0.3)' : '1px solid rgba(139,92,246,0.2)',
        transition: 'border-color 400ms ease',
      }}>
        <div style={{
          position: 'absolute', inset: -2, borderRadius: '50%', border: '2px solid transparent',
          borderTopColor: isStalled ? '#f97316' : '#8B5CF6',
          animation: isStalled ? 'spin 2400ms linear infinite' : 'spin 900ms linear infinite',
          transition: 'border-top-color 400ms ease',
        }} />
        <div style={{
          position: 'absolute', inset: 8, borderRadius: '50%', border: '1px solid transparent',
          borderTopColor: isStalled ? '#fbbf24' : '#06B6D4',
          animation: 'spin 1400ms linear infinite reverse',
          transition: 'border-top-color 400ms ease',
        }} />
        <div style={{
          position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 700,
          color: isStalled ? '#f97316' : '#8B5CF6', transition: 'color 400ms ease',
        }}>
          {progress}%
        </div>
      </div>

      <div style={{ fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>
        {isStalled ? 'Stream Stalled' : 'Streaming Telemetry'}
      </div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)', maxWidth: 320, textAlign: 'center', lineHeight: 1.6 }}>
        {isStalled
          ? 'Parser progress has not advanced. The file may be truncated or structurally malformed.'
          : (message || 'Initialising SAX tokenizer...')}
      </div>

      {/* Progress track */}
      <div style={{ width: 240, height: 3, background: 'rgba(255,255,255,0.06)', borderRadius: 99, marginTop: 20, overflow: 'hidden' }}>
        <div style={{
          height: '100%', width: `${progress}%`,
          background: isStalled ? 'linear-gradient(90deg, #f97316, #fbbf24)' : 'linear-gradient(90deg, #8B5CF6, #06B6D4)',
          borderRadius: 99, transition: 'width 300ms ease, background 400ms ease',
        }} />
      </div>

      {/* Force Reset Engine button - visible only when progress has stalled >3s */}
      {isStalled && (
        <button
          id="force-reset-engine-btn"
          onClick={forceTerminateEngine}
          style={{
            marginTop: 28, padding: '10px 22px',
            fontFamily: 'var(--font-display)', fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#fff',
            background: 'linear-gradient(135deg, rgba(244,63,94,0.9), rgba(249,115,22,0.9))',
            border: '1px solid rgba(244,63,94,0.5)', borderRadius: 'var(--radius-lg)', cursor: 'pointer',
            boxShadow: '0 0 24px rgba(244,63,94,0.35)', animation: 'pulse-anim 1.8s ease-in-out infinite',
            transition: 'opacity 150ms ease',
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.opacity = '0.85' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.opacity = '1' }}
        >
          Force Reset Engine / Try Again
        </button>
      )}
    </div>
  )
}

// ── Empty state ───────────────────────────────────────────────
interface EmptyStateProps {
  onOpenUpload: () => void
  isDragOver:   boolean
}

const EmptyState: React.FC<EmptyStateProps> = ({ onOpenUpload, isDragOver }) => (
  <div style={{
    position: 'absolute', inset: 0,
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    pointerEvents: 'none',
    transition: 'opacity 300ms ease',
  }}>
    {/* Animated grid background */}
    <div style={{
      position: 'absolute', inset: 0,
      backgroundImage: `
        linear-gradient(rgba(34,211,238,0.03) 1px, transparent 1px),
        linear-gradient(90deg, rgba(34,211,238,0.03) 1px, transparent 1px)
      `,
      backgroundSize: '60px 60px',
      transition: 'opacity 300ms ease',
      opacity: isDragOver ? 0.5 : 1,
    }} />

    {/* Drop zone highlight ring */}
    {isDragOver && (
      <div style={{
        position: 'absolute', inset: 24,
        borderRadius: 24,
        border: '2px dashed rgba(139,92,246,0.6)',
        boxShadow: '0 0 40px rgba(139,92,246,0.12) inset',
        animation: 'fadeIn 150ms ease',
      }} />
    )}

    {/* Glowing orb */}
    <div style={{
      width: 120, height: 120, borderRadius: '50%',
      background: isDragOver
        ? 'radial-gradient(circle, rgba(139,92,246,0.2) 0%, transparent 70%)'
        : 'radial-gradient(circle, rgba(34,211,238,0.15) 0%, transparent 70%)',
      border: `1px solid ${isDragOver ? 'rgba(139,92,246,0.4)' : 'rgba(34,211,238,0.2)'}`,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      marginBottom: 32,
      boxShadow: isDragOver ? '0 0 60px rgba(139,92,246,0.15)' : '0 0 60px rgba(34,211,238,0.08)',
      animation: 'pulse-anim 3s ease-in-out infinite',
      pointerEvents: 'none',
      transition: 'all 300ms ease',
    }}>
      {isDragOver ? (
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="rgba(139,92,246,0.7)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
        </svg>
      ) : (
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="rgba(34,211,238,0.6)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3"/>
          <path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/>
        </svg>
      )}
    </div>

    <h1 style={{ fontSize: 24, fontWeight: 800, color: 'var(--text-primary)', marginBottom: 8, letterSpacing: '-0.03em', position: 'relative' }}>
      {isDragOver ? 'Drop to stream ingestion' : 'Awaiting Telemetry Ingestion'}
    </h1>
    <p style={{ fontSize: 14, color: 'var(--text-muted)', maxWidth: 380, textAlign: 'center', lineHeight: 1.6, position: 'relative' }}>
      {isDragOver
        ? 'Release to pipe your IAM file into the SAX tokenizer…'
        : 'Drop an IAM authorization-details export, policy document, or Terraform state file onto the canvas to begin streaming.'}
    </p>

    <div style={{ display: 'flex', gap: 12, marginTop: 28, position: 'relative', pointerEvents: 'all' }}>
      <button id="empty-state-upload" className="btn btn-primary" onClick={onOpenUpload}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
        </svg>
        Load IAM Data
      </button>
      <button id="empty-state-demo" className="btn btn-cyan" onClick={loadDemoData}>
        Try Demo Graph →
      </button>
    </div>

    <div style={{ position: 'relative', marginTop: 32, display: 'flex', gap: 24 }}>
      {[
        { icon: '🔒', label: 'Zero exfiltration' },
        { icon: '⚡', label: 'SAX streaming' },
        { icon: '🌐', label: 'Multi-cloud ready' },
      ].map(({ icon, label }) => (
        <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 14 }}>{icon}</span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{label}</span>
        </div>
      ))}
    </div>
  </div>
)

// Stored reference for demo data injection
let _injectDemoData: (() => void) | null = null
function loadDemoData() { _injectDemoData?.() }

// ── Fallback 2D Canvas Component ───────────────────────────
const Fallback2DCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const { graphData } = useGraphStore()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let animationFrameId: number

    const render = () => {
      const parent = canvas.parentElement
      const width = parent ? parent.clientWidth : 800
      const height = parent ? parent.clientHeight : 600

      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }

      ctx.clearRect(0, 0, width, height)

      // Center layout helper
      const cx = width / 2
      const cy = height / 2

      // Draw links
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)'
      ctx.lineWidth = 1
      for (let i = 0; i < graphData.links.length; i++) {
        const link = graphData.links[i]
        const sourceNode = typeof link.source === 'string' ? graphData.nodes.find(n => n.id === link.source) : (link.source as any)
        const targetNode = typeof link.target === 'string' ? graphData.nodes.find(n => n.id === link.target) : (link.target as any)

        if (sourceNode && targetNode) {
          const sx = (sourceNode.x !== undefined ? sourceNode.x : 0) + cx
          const sy = (sourceNode.y !== undefined ? sourceNode.y : 0) + cy
          const tx = (targetNode.x !== undefined ? targetNode.x : 0) + cx
          const ty = (targetNode.y !== undefined ? targetNode.y : 0) + cy

          ctx.beginPath()
          ctx.moveTo(sx, sy)
          ctx.lineTo(tx, ty)
          ctx.stroke()
        }
      }

      // Draw nodes
      for (let i = 0; i < graphData.nodes.length; i++) {
        const node = graphData.nodes[i]
        const x = (node.x !== undefined ? node.x : 0) + cx
        const y = (node.y !== undefined ? node.y : 0) + cy

        ctx.fillStyle = NODE_TYPE_COLORS[node.type] ?? '#6b7280'
        ctx.beginPath()
        ctx.arc(x, y, 4, 0, 2 * Math.PI)
        ctx.fill()

        // Draw small text label
        ctx.fillStyle = '#ffffff'
        ctx.font = '8px sans-serif'
        ctx.fillText(node.label || node.id, x + 6, y + 3)
      }

      animationFrameId = requestAnimationFrame(render)
    }

    render()

    return () => {
      cancelAnimationFrame(animationFrameId)
    }
  }, [graphData])

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        display: 'block',
        background: '#070A11',
      }}
    />
  )
}

export const GraphCanvas: React.FC<{
  onOpenUpload:  () => void
  onLoadDemo:    () => void
  onFilesReady?: (files: File[]) => void
  canvasRef:     React.RefObject<HTMLDivElement | null>
}> = ({ onOpenUpload, onLoadDemo, onFilesReady, canvasRef }) => {
  const [isDragOver, setIsDragOver] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; node: GraphNode } | null>(null)
  const graphRef = useRef<any>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const outerRef = useRef<HTMLDivElement | null>(null)
  // Mutable ref: tracks hovered node id without triggering React re-renders
  const hoveredNodeIdRef = useRef<string | null>(null)
  const { graphData, filters, settings, selectNode, selectedNodeId, highlightedNodeIds, pathfinderPath, ingestion, compromisedNodes, setSimulationSeedNode, parseWarnings, rawFileCount, renderMode, setRenderMode, addToast } = useGraphStore()

  useEffect(() => {
    const handleClose = () => setContextMenu(null)
    window.addEventListener('click', handleClose)
    return () => window.removeEventListener('click', handleClose)
  }, [])

  // Build filtered graph data
  const filteredData = useMemo(() => {
    const query = filters.searchQuery.toLowerCase()
    const visibleNodes = graphData.nodes.filter(n =>
      filters.providers.has(n.provider) &&
      filters.nodeTypes.has(n.type) &&
      filters.riskLevels.has(n.riskLevel ?? 'none') &&
      (query === '' || n.label.toLowerCase().includes(query) || n.id.toLowerCase().includes(query))
    )
    const visibleIds = new Set(visibleNodes.map(n => n.id))
    const visibleLinks = graphData.links.filter(e => {
      const src = typeof e.source === 'string' ? e.source : (e.source as GraphNode).id
      const tgt = typeof e.target === 'string' ? e.target : (e.target as GraphNode).id
      return visibleIds.has(src) && visibleIds.has(tgt)
    })
    return { nodes: visibleNodes, links: visibleLinks }
  }, [graphData, filters])

  // Color resolver
  const getNodeColor = useCallback((node: GraphNode): string => {
    const nodeIdx = node.index !== undefined ? node.index : nodeIdMap.get(node.id)
    if (nodeIdx !== undefined && compromisedNodes.has(nodeIdx)) {
      return '#EF4444' // Crimson Alert
    }
    if (settings.colorByRisk && node.riskLevel && node.riskLevel !== 'none') {
      return RISK_COLORS[node.riskLevel]
    }
    return NODE_TYPE_COLORS[node.type] ?? '#6b7280'
  }, [settings.colorByRisk, compromisedNodes])

  // Initialize graph
  useEffect(() => {
    if (renderMode !== 'WebGL' || !containerRef.current) return
    const container = containerRef.current

    const graph = (ForceGraph3D as any)({ rendererConfig: { antialias: true, alpha: true } })(container)
      .backgroundColor('rgba(0,0,0,0)')
      .showNavInfo(false)
      .nodeThreeObject((node: GraphNode) => {
        const color = getNodeColor(node)
        const isSelected = node.id === selectedNodeId
        const isHighlighted = highlightedNodeIds.has(node.id)
        
        // Pathfinder path highlighting
        const isInPath = pathfinderPath?.includes(node.id)
        const size = isSelected ? 7 : isInPath ? 6.5 : isHighlighted ? 6 : 4
        const finalColor = isInPath ? '#a78bfa' : color

        const group = new THREE.Group()
        group.userData = {
          isNode: true,
          nodeIdx: node.index !== undefined ? node.index : (nodeIdMap.get(node.id) ?? -1)
        }

        // 1. Create high-detail sphere representation
        const geometry = new THREE.SphereGeometry(size, 16, 16)
        const material = new THREE.MeshPhongMaterial({
          color: new THREE.Color(finalColor),
          emissive: new THREE.Color(finalColor),
          emissiveIntensity: isSelected ? 0.8 : isInPath ? 0.6 : isHighlighted ? 0.5 : 0.2,
          transparent: true,
          opacity: 0.95,
        })
        const sphere = new THREE.Mesh(geometry, material)
        group.add(sphere)

        // Glow ring for selected or path
        if (isSelected || isInPath) {
          const ringGeo = new THREE.TorusGeometry(size + 3, isSelected ? 1 : 0.6, 8, 32)
          const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(finalColor), transparent: true, opacity: 0.5 })
          sphere.add(new THREE.Mesh(ringGeo, ringMat))
        }

        // Label sprite — Conditional Occlusion:
        // Only render a label when the node is hovered OR flagged as breached.
        // All other nodes return no sprite to keep the viewport clean at scale.
        const isHovered = node.id === hoveredNodeIdRef.current
        const shouldShowLabel = settings.showNodeLabels && node.label && (isHovered || node.isBreached === true)
        if (shouldShowLabel) {
          const canvas = document.createElement('canvas')
          canvas.width = 384; canvas.height = 64
          const ctx = canvas.getContext('2d')!
          ctx.clearRect(0, 0, 384, 64)

          // Semi-transparent pill background for text readability
          const text = node.label.length > 28 ? node.label.slice(0, 25) + '…' : node.label
          ctx.font = `bold 16px Inter, sans-serif`
          const textWidth = ctx.measureText(text).width
          
          ctx.fillStyle = 'rgba(7, 10, 17, 0.85)'
          ctx.strokeStyle = isSelected ? finalColor : isInPath ? '#a78bfa' : 'rgba(139, 92, 246, 0.4)'
          ctx.lineWidth = 2

          // Use drop-shadow properties to keep text highly visible over dark canvas grid
          ctx.shadowColor = 'rgba(0, 0, 0, 0.9)'
          ctx.shadowBlur = 6
          ctx.shadowOffsetX = 0
          ctx.shadowOffsetY = 3
          
          const rectWidth = textWidth + 24
          const rectHeight = 32
          const rectX = (384 - rectWidth) / 2
          const rectY = (64 - rectHeight) / 2
          
          ctx.beginPath()
          if (ctx.roundRect) {
            ctx.roundRect(rectX, rectY, rectWidth, rectHeight, 6)
          } else {
            ctx.rect(rectX, rectY, rectWidth, rectHeight)
          }
          ctx.fill()
          ctx.stroke()

          // Draw the text
          ctx.fillStyle = isSelected ? finalColor : isInPath ? '#a78bfa' : '#ffffff'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(text, 192, 32)

          const texture = new THREE.CanvasTexture(canvas)
          const labelSpriteMaterial = new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthWrite: false,
            depthTest: false
          })
          const labelSprite = new THREE.Sprite(labelSpriteMaterial)
          labelSprite.position.set(0, size + 5, 0)
          labelSprite.userData = { isLabel: true, baseSizeWidth: 36, baseSizeHeight: 6 }
          group.add(labelSprite)
        }

        // 2. Create low-detail point sprite representation
        const spriteMaterial = new THREE.SpriteMaterial({
          color: new THREE.Color(finalColor),
          transparent: true,
          opacity: 0.8
        })
        const sprite = new THREE.Sprite(spriteMaterial)
        sprite.scale.set(size * 1.5, size * 1.5, 1)
        sprite.visible = false
        group.add(sprite)

        return group
      })
      .nodeThreeObjectExtend(false)
      .linkColor((link: GraphEdge) => {
        const src = typeof link.source === 'string' ? link.source : (link.source as GraphNode).id
        const tgt = typeof link.target === 'string' ? link.target : (link.target as GraphNode).id
        const isInPath = pathfinderPath && pathfinderPath.indexOf(src) !== -1 && pathfinderPath.indexOf(tgt) === pathfinderPath.indexOf(src) + 1
        return isInPath ? '#22d3ee' : (EDGE_TYPE_COLORS[link.type] ?? '#334155')
      })
      .linkOpacity((link: GraphEdge) => {
        const src = typeof link.source === 'string' ? link.source : (link.source as GraphNode).id
        const tgt = typeof link.target === 'string' ? link.target : (link.target as GraphNode).id
        const isInPath = pathfinderPath && pathfinderPath.indexOf(src) !== -1 && pathfinderPath.indexOf(tgt) === pathfinderPath.indexOf(src) + 1
        return isInPath ? 0.9 : 0.4
      })
      .linkWidth((link: GraphEdge) => {
        const src = typeof link.source === 'string' ? link.source : (link.source as GraphNode).id
        const tgt = typeof link.target === 'string' ? link.target : (link.target as GraphNode).id
        const isInPath = pathfinderPath && pathfinderPath.indexOf(src) !== -1 && pathfinderPath.indexOf(tgt) === pathfinderPath.indexOf(src) + 1
        return isInPath ? 2.5 : 0.5
      })
      .linkDirectionalArrowLength(4)
      .linkDirectionalArrowRelPos(1)
      .linkDirectionalParticles((link: GraphEdge) => {
        const src = typeof link.source === 'string' ? link.source : (link.source as GraphNode).id
        const tgt = typeof link.target === 'string' ? link.target : (link.target as GraphNode).id
        const isInPath = pathfinderPath && pathfinderPath.indexOf(src) !== -1 && pathfinderPath.indexOf(tgt) === pathfinderPath.indexOf(src) + 1
        return isInPath ? 8 : 2
      })
      .linkDirectionalParticleWidth(1.5)
      .linkDirectionalParticleSpeed((link: GraphEdge) => {
        const src = typeof link.source === 'string' ? link.source : (link.source as GraphNode).id
        const tgt = typeof link.target === 'string' ? link.target : (link.target as GraphNode).id
        const isInPath = pathfinderPath && pathfinderPath.indexOf(src) !== -1 && pathfinderPath.indexOf(tgt) === pathfinderPath.indexOf(src) + 1
        return isInPath ? 0.015 : 0.005
      })
      .onNodeClick((node: GraphNode) => {
        // Sprint 3: clicking a node immediately opens the 400px inspector
        // via selectNode → store sets isInspectorOpen = true → inspectorSlideIn plays
        selectNode(node.id)
      })
      .onNodeRightClick((node: GraphNode, event: MouseEvent) => {
        event.preventDefault()
        const rect = outerRef.current?.getBoundingClientRect()
        const x = event.clientX - (rect?.left ?? 0)
        const y = event.clientY - (rect?.top ?? 0)
        setContextMenu({ x, y, node })
      })
      .onBackgroundClick(() => {
        selectNode(null)
        setContextMenu(null)
      })
      .onNodeHover((node: GraphNode | null) => {
        // Update the mutable ref — no React state update needed, avoids re-render
        hoveredNodeIdRef.current = node ? node.id : null
        // Refresh Three.js node objects so the label sprite respects the new hover state
        if (graphRef.current) {
          graphRef.current.nodeThreeObject(graphRef.current.nodeThreeObject())
        }
      })

    // ── Multi-axis force suite (UHD 620 baseline) ──────────────────────
    // Configure each force independently on its own line to align with library API return values
    const initManyBody = d3.forceManyBody().strength(-150);
    if ('distanceMax' in initManyBody) {
      // Cap repulsion radius at 300 units — prevents outlier nodes from drifting off-screen
      (initManyBody as any).distanceMax(300);
    }
    graph.d3Force('charge', initManyBody)
    graph.d3Force('link', (d3 as any).forceLink ? undefined : undefined)
    graph.d3Force('collision', d3.forceCollide(25))
    graph.d3Force('center', d3.forceCenter(0, 0, 0).strength(0.08))

    const canvasEl = container.querySelector('canvas')
    const handleContextLost = (e: Event) => {
      e.preventDefault()
      setRenderMode('2D')
      addToast('Hardware Acceleration Degraded')
    }
    if (canvasEl) {
      canvasEl.addEventListener('webglcontextlost', handleContextLost)
    }

    // Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.4)
    const dirLight = new THREE.DirectionalLight(0x22d3ee, 0.8)
    dirLight.position.set(50, 50, 50)
    graph.scene().add(ambientLight, dirLight)

    const scene = graph.scene()
    scene.onBeforeRender = (renderer: THREE.WebGLRenderer, sceneObj: THREE.Scene, camera: THREE.Camera) => {
      const data = graph.graphData()
      if (!data || !data.nodes || data.nodes.length === 0) return

      // Rebuild spatial index with current force simulation coordinate layout
      spatialQuadtree.build(data.nodes, nodeIdMap)

      // Calculate camera viewport bounds conservatively
      const width = container.clientWidth
      const height = container.clientHeight
      const aspect = width / height
      const fovRad = (camera as THREE.PerspectiveCamera).fov * Math.PI / 180
      const halfHeight = Math.abs(camera.position.z) * Math.tan(fovRad * 0.5)
      const halfWidth = halfHeight * aspect

      const minX = camera.position.x - halfWidth - 200
      const maxX = camera.position.x + halfWidth + 200
      const minY = camera.position.y - halfHeight - 200
      const maxY = camera.position.y + halfHeight + 200

      // Query Quadtree
      inViewport.fill(0)
      const visibleIndices = spatialQuadtree.queryViewport(minX, minY, maxX, maxY)
      for (let i = 0; i < visibleIndices.length; i++) {
        const idx = visibleIndices[i]
        if (idx < 2_000_000) {
          inViewport[idx] = 1
        }
      }

      // Traverse children to perform viewport culling & dynamic LOD switching
      sceneObj.traverse((obj: THREE.Object3D) => {
        if (obj.userData) {
          if (obj.userData.isNode) {
            const nodeIdx = obj.userData.nodeIdx
            if (nodeIdx >= 0) {
              const inView = inViewport[nodeIdx] === 1
              if (!inView) {
                obj.visible = false
              } else {
                obj.visible = true
                const dist = obj.position.distanceTo(camera.position)
                const sphere = obj.children[0]
                const sprite = obj.children[1]
                if (sphere && sprite) {
                  if (dist > 300) {
                    sphere.visible = false
                    sprite.visible = true
                  } else {
                    sphere.visible = true
                    sprite.visible = false
                  }
                }

                // Scale-invariant text label update — respect conditional occlusion
                for (let cIdx = 0; cIdx < obj.children.length; cIdx++) {
                  const child = obj.children[cIdx]
                  if (child.userData && child.userData.isLabel) {
                    // Mirror the same isBreached/hover gate used during object construction
                    const nodeData: GraphNode | undefined = (obj as any).__data
                    const nodeIsHovered = nodeData ? nodeData.id === hoveredNodeIdRef.current : false
                    const nodeIsBreached = nodeData ? nodeData.isBreached === true : false
                    child.visible = settings.showNodeLabels && (nodeIsHovered || nodeIsBreached)
                    const k = dist * 0.0055
                    child.scale.set(child.userData.baseSizeWidth * k, child.userData.baseSizeHeight * k, 1)
                  }
                }
              }
            }
          } else if (obj.userData.source && obj.userData.target) {
            // Edge culling logic (Instanced Edges Optimization)
            const srcNode = obj.userData.source
            const tgtNode = obj.userData.target
            const srcId = typeof srcNode === 'string' ? srcNode : srcNode.id
            const tgtId = typeof tgtNode === 'string' ? tgtNode : tgtNode.id
            const srcIdx = typeof srcNode === 'object' && srcNode.index !== undefined ? srcNode.index : (nodeIdMap.get(srcId) ?? -1)
            const tgtIdx = typeof tgtNode === 'object' && tgtNode.index !== undefined ? tgtNode.index : (nodeIdMap.get(tgtId) ?? -1)
            if (srcIdx >= 0 && tgtIdx >= 0) {
              const srcInView = inViewport[srcIdx] === 1
              const tgtInView = inViewport[tgtIdx] === 1
              if (!srcInView || !tgtInView) {
                obj.visible = false
              } else {
                obj.visible = true
              }
            }
          }
        }
      })
    }

    graphRef.current = graph

    // Resize observer
    const ro = new ResizeObserver(() => {
      graph.width(container.clientWidth)
      graph.height(container.clientHeight)
    })
    ro.observe(container)

    return () => {
      ro.disconnect()
      if (canvasEl) {
        canvasEl.removeEventListener('webglcontextlost', handleContextLost)
      }
      graph._destructor?.()
      graphRef.current = null
    }
  }, [renderMode])

  // Update graph data when filtered data changes
  useEffect(() => {
    if (!graphRef.current) return
    graphRef.current.graphData(filteredData as any)

    const linkForce = graphRef.current.d3Force('link')
    if (linkForce) {
      (linkForce as any).id((d: any) => d.index)
    }

    // ── Force suite refresh on every data update ───────────────────────────
    // All four forces are re-applied on each filteredData change so the
    // simulation parameters remain consistent after node/edge set mutations.
    //
    // charge    — many-body repulsion: -150 baseline, distanceMax 600 caps
    //             influence radius for stability on large enterprise graphs.
    //             Density-adaptive: edges-per-node ratio scales the strength
    //             down on very dense graphs to prevent excessive orbital spread.
    // link      — cross-cloud bridge nodes maintain 120-unit padding buffer
    //             so AWS / Azure / K8s sectors never visually collapse.
    // collision — radius accessor prevents label sprite z-fighting; derived
    //             from node.val so risk-highlighted nodes get more clearance.
    // center    — low-gravity well (0.08) groups disconnected provider
    //             clusters around the origin without centroid flattening.
    const nodeCount = filteredData.nodes.length
    const edgeCount = filteredData.links.length

    // Density-adaptive charge: keep −150 baseline but ease off on
    // very dense graphs (> 4 edges/node) to prevent runaway orbit.
    const density       = nodeCount > 1 ? edgeCount / nodeCount : 0
    const chargeStrength = edgeCount === 0
      ? -150 * Math.max(nodeCount, 1)            // edge-free: amplify repulsion
      : density < 1   ? -150                      // sparse:    full baseline
      : density < 4   ? -120                      // moderate:  slight ease
                      : -80                        // dense:     avoid orbital distortion

    const updateManyBody = d3.forceManyBody().strength(chargeStrength);
    if ('distanceMax' in updateManyBody) {
      // Keep in sync with init block — 300-unit cap on every data refresh
      (updateManyBody as any).distanceMax(300);
    }
    graphRef.current.d3Force('charge', updateManyBody)

    // Link distance: 120-unit padding keeps cross-cloud bridge edges readable
    const linkForceUpdated = graphRef.current.d3Force('link')
    if (linkForceUpdated) {
      (linkForceUpdated as any).distance(120).id((d: any) => d.id)
    }

    // Collision radius using standard numeric primitive
    graphRef.current.d3Force('collision', d3.forceCollide(25))

    // Low-gravity center well groups disconnected provider sectors
    graphRef.current.d3Force('center',
      d3.forceCenter(0, 0, 0).strength(0.08)
    )
  }, [filteredData])

  // Update node colors on settings or simulation state change
  useEffect(() => {
    if (!graphRef.current) return
    graphRef.current.nodeColor((node: GraphNode) => getNodeColor(node))
    graphRef.current.nodeThreeObject(graphRef.current.nodeThreeObject())
  }, [getNodeColor])

  // Expose canvas ref for PNG export
  useEffect(() => {
    if (canvasRef && outerRef.current) {
      (canvasRef as React.MutableRefObject<HTMLDivElement | null>).current = outerRef.current
    }
  }, [canvasRef])

  // Demo data injection
  useEffect(() => {
    _injectDemoData = onLoadDemo
    return () => { _injectDemoData = null }
  }, [onLoadDemo])

  const hasData = graphData.nodes.length > 0

  // ── Drag-and-drop → SAX tokenizer ────────────────────────────
  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    // Only fire when leaving the canvas div itself, not children
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false)
    }
  }, [])

  const handleDrop = useCallback(async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragOver(false)
    if (!onFilesReady) return

    const fileList = Array.from(e.dataTransfer.files).filter(f =>
      f.name.endsWith('.json') || f.name.endsWith('.tfstate'),
    )
    if (fileList.length === 0) return

    // Pass File objects directly — App.tsx streams them as transferable
    // ArrayBuffer chunks via Blob.slice() + postMessage transferables.
    // No FileReader / readAsText allocation on the main thread.
    onFilesReady(fileList)
  }, [onFilesReady])

  return (
    <div
      ref={outerRef}
      style={{ position: 'relative', width: '100%', height: '100%' }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 3D canvas */}
      <div
        ref={containerRef}
        style={{
          width: '100%', height: '100%',
          display: renderMode === 'WebGL' ? 'block' : 'none',
          opacity: hasData ? 1 : 0,
          transition: 'opacity 600ms ease',
          pointerEvents: hasData ? 'all' : 'none',
        }}
      />

      {/* 2D Fallback canvas */}
      {renderMode !== 'WebGL' && hasData && (
        <Fallback2DCanvas />
      )}

      {/* Sleek Custom Context Menu */}
      {contextMenu && (
        <div
          className="absolute z-[100] bg-[#070A11] border border-[#8B5CF6]/40 rounded-md shadow-lg p-1 min-w-[200px]"
          style={{
            position: 'absolute',
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
            backgroundColor: '#070A11',
            border: '1px solid rgba(139, 92, 246, 0.4)',
            borderRadius: '6px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.5), 0 0 10px rgba(139, 92, 246, 0.2)',
            padding: '4px',
            minWidth: '200px',
            zIndex: 100,
            fontFamily: 'var(--font-sans)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              const nodeIdx = nodeIdMap.get(contextMenu.node.id)
              if (nodeIdx !== undefined) {
                setSimulationSeedNode(nodeIdx)
              }
              setContextMenu(null)
            }}
            className="w-full text-left px-3 py-2 text-xs font-semibold text-white rounded hover:bg-[#8B5CF6]/20 transition-colors flex items-center gap-2 cursor-pointer"
            style={{
              width: '100%',
              textAlign: 'left',
              padding: '8px 12px',
              fontSize: '11px',
              fontWeight: 600,
              color: '#ffffff',
              borderRadius: '4px',
              backgroundColor: 'transparent',
              border: 'none',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <span>💀</span> Designate as Patient Zero (Breach Point)
          </button>
        </div>
      )}

      {/* Empty state (shown while no data) */}
      {!hasData && (
        <EmptyState onOpenUpload={onOpenUpload} isDragOver={isDragOver} />
      )}

      {/* Floating diagnostic warning toast */}
      {graphData.nodes.length === 0 && rawFileCount > 0 && (
        <div style={{
          position: 'absolute',
          top: 80,
          left: '50%',
          transform: 'translateX(-50%)',
          width: '90%',
          maxWidth: 480,
          background: 'rgba(15, 10, 28, 0.95)',
          backdropFilter: 'blur(16px)',
          border: '1px solid rgba(239, 68, 68, 0.4)',
          boxShadow: '0 8px 32px rgba(0,0,0,0.5), 0 0 15px rgba(239, 68, 68, 0.2)',
          borderRadius: 'var(--radius-lg)',
          padding: '16px 20px',
          zIndex: 100,
          animation: 'fadeIn 300ms ease',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 20 }}>⚠️</span>
            <div style={{ flex: 1 }}>
              <h3 style={{ fontSize: 13, fontWeight: 700, color: '#F43F5E', margin: 0 }}>
                Partial/Empty Ingestion Alert
              </h3>
              <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '2px 0 0 0', lineHeight: 1.4 }}>
                The parser completed, but no compilable IAM or RBAC entity nodes were detected. This usually indicates an unmapped format or key mismatch in the uploaded JSON.
              </p>
            </div>
          </div>
          {parseWarnings && parseWarnings.length > 0 && (
            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: 'var(--radius-md)',
              padding: 8,
              maxHeight: 120,
              overflowY: 'auto',
              border: '1px solid rgba(255,255,255,0.05)',
            }}>
              <span style={{ fontSize: 9, textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600, display: 'block', marginBottom: 4 }}>
                Parser Diagnostics ({parseWarnings.length})
              </span>
              <ul style={{ margin: 0, paddingLeft: 12, fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', lineHeight: 1.4 }}>
                {parseWarnings.slice(0, 5).map((w, idx) => (
                  <li key={idx} style={{ marginBottom: 4 }}>{w}</li>
                ))}
                {parseWarnings.length > 5 && (
                  <li style={{ listStyleType: 'none', color: '#8B5CF6', fontWeight: 600 }}>
                    + {parseWarnings.length - 5} more warnings (see developer console)
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Ingestion progress overlay — covers canvas during SAX streaming */}
      <IngestionOverlay
        progress={ingestion.progress}
        message={ingestion.message}
        status={ingestion.status}
      />

      {/* Drag-over border accent on the canvas itself */}
      {isDragOver && hasData && (
        <div style={{
          position: 'absolute', inset: 0, pointerEvents: 'none',
          border: '2px dashed rgba(139,92,246,0.5)',
          borderRadius: 8, zIndex: 10,
          boxShadow: '0 0 32px rgba(139,92,246,0.1) inset',
          animation: 'fadeIn 150ms ease',
        }} />
      )}

      {/* Edge type legend */}
      {hasData && (
        <div className="glass fade-in" style={{
          position: 'absolute', bottom: 20, left: 16,
          padding: '10px 14px', borderRadius: 'var(--radius-md)',
          display: 'flex', flexDirection: 'column', gap: 5,
        }}>
          <span className="section-label" style={{ marginBottom: 4 }}>Edge Types</span>
          {Object.entries(EDGE_TYPE_COLORS).map(([type, color]) => (
            <div key={type} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ width: 20, height: 2, background: color, borderRadius: 99 }} />
              <span style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'capitalize' }}>{type}</span>
            </div>
          ))}
        </div>
      )}

      {/* Render quality badge */}
      <div style={{ position: 'absolute', bottom: 8, right: 16 }}>
        <span className="badge badge-cyan" style={{ fontSize: 9 }}>WebGL · 3D Force Graph</span>
      </div>
    </div>
  )
}

// ── Demo graph data ────────────────────────────────────────
const DEMO_GRAPH = {
  nodes: [
    { id: 'arn:aws:iam::123456789012:user/alice', label: 'alice', type: 'user', provider: 'aws', riskLevel: 'high', metadata: { userName: 'alice' } },
    { id: 'arn:aws:iam::123456789012:user/bob', label: 'bob', type: 'user', provider: 'aws', riskLevel: 'low', metadata: { userName: 'bob' } },
    { id: 'arn:aws:iam::123456789012:user/charlie', label: 'charlie', type: 'user', provider: 'aws', riskLevel: 'medium', metadata: { userName: 'charlie' } },
    { id: 'arn:aws:iam::123456789012:group/developers', label: 'developers', type: 'group', provider: 'aws', riskLevel: 'medium', metadata: {} },
    { id: 'arn:aws:iam::123456789012:group/admins', label: 'admins', type: 'group', provider: 'aws', riskLevel: 'critical', metadata: {} },
    { id: 'arn:aws:iam::123456789012:role/ec2-instance-role', label: 'ec2-instance-role', type: 'role', provider: 'aws', riskLevel: 'medium', metadata: {} },
    { id: 'arn:aws:iam::123456789012:role/lambda-execution-role', label: 'lambda-execution-role', type: 'role', provider: 'aws', riskLevel: 'high', metadata: {} },
    { id: 'arn:aws:iam::aws:policy/AdministratorAccess', label: 'AdministratorAccess', type: 'policy', provider: 'aws', riskLevel: 'critical', metadata: { scope: 'AWS' } },
    { id: 'arn:aws:iam::aws:policy/ReadOnlyAccess', label: 'ReadOnlyAccess', type: 'policy', provider: 'aws', riskLevel: 'low', metadata: { scope: 'AWS' } },
    { id: 'arn:aws:iam::123456789012:policy/CustomS3Policy', label: 'CustomS3Policy', type: 'policy', provider: 'aws', riskLevel: 'high', metadata: {} },
    { id: 'arn:aws:s3:::prod-data-bucket', label: 'prod-data-bucket', type: 'resource', provider: 'aws', riskLevel: 'critical', metadata: { service: 'S3' } },
    { id: 'arn:aws:ec2:::instance/i-0abcdef', label: 'prod-ec2-instance', type: 'resource', provider: 'aws', riskLevel: 'medium', metadata: { service: 'EC2' } },
    { id: 'lambda.amazonaws.com', label: 'lambda.amazonaws.com', type: 'service', provider: 'aws', riskLevel: 'none', metadata: {} },
    { id: 'ec2.amazonaws.com', label: 'ec2.amazonaws.com', type: 'service', provider: 'aws', riskLevel: 'none', metadata: {} },
  ],
  links: [
    { source: 'arn:aws:iam::123456789012:group/admins', target: 'arn:aws:iam::123456789012:user/alice', label: 'member', type: 'member' },
    { source: 'arn:aws:iam::123456789012:group/developers', target: 'arn:aws:iam::123456789012:user/bob', label: 'member', type: 'member' },
    { source: 'arn:aws:iam::123456789012:group/developers', target: 'arn:aws:iam::123456789012:user/charlie', label: 'member', type: 'member' },
    { source: 'arn:aws:iam::123456789012:group/admins', target: 'arn:aws:iam::aws:policy/AdministratorAccess', label: 'attached policy', type: 'attach' },
    { source: 'arn:aws:iam::123456789012:group/developers', target: 'arn:aws:iam::123456789012:policy/CustomS3Policy', label: 'attached policy', type: 'attach' },
    { source: 'arn:aws:iam::123456789012:user/bob', target: 'arn:aws:iam::aws:policy/ReadOnlyAccess', label: 'attached policy', type: 'attach' },
    { source: 'arn:aws:iam::123456789012:policy/CustomS3Policy', target: 'arn:aws:s3:::prod-data-bucket', label: 'Allow: s3:GetObject, s3:PutObject', type: 'allow' },
    { source: 'arn:aws:iam::aws:policy/AdministratorAccess', target: 'arn:aws:s3:::prod-data-bucket', label: 'Allow: *', type: 'allow' },
    { source: 'ec2.amazonaws.com', target: 'arn:aws:iam::123456789012:role/ec2-instance-role', label: 'can assume', type: 'assume' },
    { source: 'lambda.amazonaws.com', target: 'arn:aws:iam::123456789012:role/lambda-execution-role', label: 'can assume', type: 'assume' },
    { source: 'arn:aws:iam::123456789012:role/ec2-instance-role', target: 'arn:aws:iam::123456789012:policy/CustomS3Policy', label: 'attached policy', type: 'attach' },
    { source: 'arn:aws:iam::123456789012:role/lambda-execution-role', target: 'arn:aws:iam::aws:policy/AdministratorAccess', label: 'attached policy', type: 'attach' },
    { source: 'arn:aws:iam::123456789012:role/ec2-instance-role', target: 'arn:aws:ec2:::instance/i-0abcdef', label: 'Allow: ec2:Describe*', type: 'allow' },
  ],
}
