// ============================================================
// AccessGraph — Sidebar Icon Rail (Sprint 1: Obsidian Void)
// 64px floating glassmorphic rail with violet border + flyout
// ============================================================
import React, { useMemo, useCallback } from 'react'
import { useGraphStore, type NodeType, type CloudProvider } from '../store/useGraphStore'

// ── Icon components ───────────────────────────────────────────
const IconHome = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
    <polyline points="9 22 9 12 15 12 15 22"/>
  </svg>
)

const IconUpload = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
    <polyline points="17 8 12 3 7 8"/>
    <line x1="12" y1="3" x2="12" y2="15"/>
  </svg>
)

const IconFilter = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
  </svg>
)

const IconGraph = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
  </svg>
)

const IconPath = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="4" cy="12" r="2"/><circle cx="20" cy="4" r="2"/><circle cx="20" cy="20" r="2"/>
    <path d="M6 12h5l3-5.5"/><path d="M14 16.5L11 12h9"/>
  </svg>
)

const IconSettings = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3"/>
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
  </svg>
)

const IconSearch = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
  </svg>
)

const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
    style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 200ms ease' }}>
    <polyline points="6 9 12 15 18 9"/>
  </svg>
)

// ── Flyout panel sub-components ───────────────────────────────
const NODE_TYPE_COLORS: Record<NodeType, string> = {
  user:     '#06B6D4',
  role:     '#8B5CF6',
  group:    '#34d399',
  policy:   '#fbbf24',
  resource: '#f87171',
  service:  '#60a5fa',
  account:  '#f472b6',
  unknown:  '#6b7280',
  AZURE_PRINCIPAL: '#00a4ef',
  AZURE_ROLE_ASSIGNMENT: '#2563eb',
  AZURE_SUBSCRIPTION: '#1d4ed8',
  K8S_SERVICE_ACCOUNT: '#326ce5',
  K8S_CLUSTER_ROLE: '#1e3a8a',
  K8S_POD: '#10b981',
}

const RISK_COLORS: Record<string, string> = {
  critical: '#EF4444',
  high:     '#f97316',
  medium:   '#fbbf24',
  low:      '#34d399',
  none:     '#4b5563',
}

interface SectionProps { title: string; children: React.ReactNode; defaultOpen?: boolean }
const Section: React.FC<SectionProps> = ({ title, children, defaultOpen = true }) => {
  const [open, setOpen] = React.useState(defaultOpen)
  return (
    <div style={{ borderBottom: '1px solid var(--border-subtle)' }}>
      <button onClick={() => setOpen(o => !o)} style={{
        width: '100%', padding: '10px 14px', display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', background: 'transparent', border: 'none',
        cursor: 'pointer', color: 'var(--text-muted)',
      }}>
        <span className="section-label">{title}</span>
        <ChevronIcon open={open} />
      </button>
      {open && <div style={{ padding: '0 14px 12px' }}>{children}</div>}
    </div>
  )
}

const MiniStatCard: React.FC<{ label: string; value: number; color: string }> = ({ label, value, color }) => (
  <div style={{
    padding: '8px 10px',
    borderRadius: 'var(--radius-md)',
    background: `${color}0d`,
    border: `1px solid ${color}22`,
  }}>
    <div style={{ fontSize: 18, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--font-mono)' }}>{value.toLocaleString()}</div>
    <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginTop: 2 }}>{label}</div>
  </div>
)

// ── Flyout panels ─────────────────────────────────────────────
type FlyoutPanel = 'filters' | 'graph' | 'settings' | null

const FilterFlyout: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { filters, updateFilter, stats, graphData } = useGraphStore()

  const nodeTypeCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const n of graphData.nodes) {
      counts[n.type] = (counts[n.type] ?? 0) + 1
    }
    return counts
  }, [graphData.nodes])

  const toggleNodeType = (type: NodeType) => {
    const next = new Set(filters.nodeTypes)
    if (next.has(type)) next.delete(type); else next.add(type)
    updateFilter({ nodeTypes: next })
  }

  const toggleProvider = (p: CloudProvider) => {
    const next = new Set(filters.providers)
    if (next.has(p)) next.delete(p); else next.add(p)
    updateFilter({ providers: next })
  }

  const toggleRisk = (r: string) => {
    const next = new Set(filters.riskLevels)
    if (next.has(r)) next.delete(r); else next.add(r)
    updateFilter({ riskLevels: next })
  }

  return (
    <div className="sidebar-flyout" style={{ overflowY: 'auto' }}>
      {/* Flyout header */}
      <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Filters</span>
        <button className="btn btn-ghost btn-sm btn-icon" onClick={onClose} style={{ cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16, lineHeight: 1 }}>×</button>
      </div>

      {/* Search */}
      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ position: 'relative' }}>
          <div style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}><IconSearch /></div>
          <input
            id="sidebar-search"
            className="input"
            style={{ paddingLeft: 30 }}
            placeholder="Search nodes…"
            value={filters.searchQuery}
            onChange={e => updateFilter({ searchQuery: e.target.value })}
          />
        </div>
      </div>

      {/* Search results */}
      {filters.searchQuery && (
        <div style={{ padding: '8px 14px 10px', borderBottom: '1px solid var(--border-subtle)', maxHeight: 180, overflowY: 'auto' }}>
          <div className="section-label" style={{ marginBottom: 6 }}>Results</div>
          <div className="flex flex-col gap-1">
            {graphData.nodes
              .filter(n => n.label.toLowerCase().includes(filters.searchQuery.toLowerCase()) || n.id.toLowerCase().includes(filters.searchQuery.toLowerCase()))
              .slice(0, 8)
              .map(n => (
                <button
                  id={`search-result-${n.label}`}
                  key={n.id}
                  onClick={() => useGraphStore.getState().selectNode(n.id)}
                  style={{
                    textAlign: 'left', padding: '5px 8px', borderRadius: 'var(--radius-sm)',
                    background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)', fontSize: 11, cursor: 'pointer',
                    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                  }}
                >
                  {n.type === 'user' ? '👤' : n.type === 'role' ? '🎭' : n.type === 'group' ? '👥' : '📋'} {n.label}
                </button>
              ))}
          </div>
        </div>
      )}

      {/* Stats */}
      {stats.totalNodes > 0 && (
        <Section title="Overview">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <MiniStatCard label="Nodes" value={stats.totalNodes} color="var(--cyan)" />
            <MiniStatCard label="Edges" value={stats.totalEdges} color="var(--violet)" />
            <MiniStatCard label="Critical" value={stats.riskBreakdown['critical'] ?? 0} color="var(--crimson)" />
            <MiniStatCard label="High Risk" value={stats.riskBreakdown['high'] ?? 0} color="var(--amber)" />
          </div>
        </Section>
      )}

      {/* Risk filter */}
      <Section title="Risk Level">
        <div className="flex flex-col gap-1">
          {(['critical', 'high', 'medium', 'low', 'none'] as const).map(r => {
            const count = stats.riskBreakdown[r] ?? 0
            const active = filters.riskLevels.has(r)
            return (
              <button id={`filter-risk-${r}`} key={r} onClick={() => toggleRisk(r)} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '5px 8px', borderRadius: 'var(--radius-sm)',
                background: active ? `${RISK_COLORS[r]}14` : 'transparent',
                border: `1px solid ${active ? RISK_COLORS[r] + '33' : 'transparent'}`,
                cursor: 'pointer', transition: 'all 150ms',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 8, height: 8, borderRadius: '50%', background: RISK_COLORS[r], opacity: active ? 1 : 0.3 }} />
                  <span style={{ fontSize: 12, color: active ? 'var(--text-primary)' : 'var(--text-muted)', textTransform: 'capitalize' }}>{r}</span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{count}</span>
              </button>
            )
          })}
        </div>
      </Section>

      {/* Node type filter */}
      <Section title="Node Types">
        <div className="flex flex-col gap-1">
          {(Object.keys(NODE_TYPE_COLORS) as NodeType[]).map(t => {
            const count = nodeTypeCounts[t] ?? 0
            const active = filters.nodeTypes.has(t)
            return (
              <button id={`filter-type-${t}`} key={t} onClick={() => toggleNodeType(t)} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '5px 8px', borderRadius: 'var(--radius-sm)',
                background: active ? `${NODE_TYPE_COLORS[t]}12` : 'transparent',
                border: `1px solid ${active ? NODE_TYPE_COLORS[t] + '30' : 'transparent'}`,
                cursor: 'pointer', transition: 'all 150ms',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 8, height: 8, borderRadius: 2, background: NODE_TYPE_COLORS[t], opacity: active ? 1 : 0.25 }} />
                  <span style={{ fontSize: 12, color: active ? 'var(--text-primary)' : 'var(--text-muted)', textTransform: 'capitalize' }}>{t}</span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{count}</span>
              </button>
            )
          })}
        </div>
      </Section>

      {/* Provider filter */}
      <Section title="Cloud Provider" defaultOpen={false}>
        <div className="flex flex-col gap-1">
          {(['aws', 'azure', 'k8s'] as CloudProvider[]).map(p => {
            const count = stats.providerBreakdown[p] ?? 0
            const active = filters.providers.has(p)
            const colors: Record<CloudProvider, string> = { aws: '#ff9900', azure: '#00a4ef', k8s: '#326ce5' }
            return (
              <button id={`filter-provider-${p}`} key={p} onClick={() => toggleProvider(p)} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '5px 8px', borderRadius: 'var(--radius-sm)',
                background: active ? `${colors[p]}12` : 'transparent',
                border: `1px solid ${active ? colors[p] + '30' : 'transparent'}`,
                cursor: 'pointer', transition: 'all 150ms',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 8, height: 8, borderRadius: '50%', background: colors[p], opacity: active ? 1 : 0.25 }} />
                  <span style={{ fontSize: 12, color: active ? 'var(--text-primary)' : 'var(--text-muted)', textTransform: 'uppercase' }}>{p}</span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{count}</span>
              </button>
            )
          })}
        </div>
      </Section>
    </div>
  )
}

const SettingsFlyout: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { settings, updateSettings } = useGraphStore()

  return (
    <div className="sidebar-flyout" style={{ overflowY: 'auto' }}>
      <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Settings</span>
        <button className="btn btn-ghost btn-sm btn-icon" onClick={onClose} style={{ cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16, lineHeight: 1 }}>×</button>
      </div>
      <div style={{ padding: '14px' }}>
        <div className="section-label" style={{ marginBottom: 10 }}>Render Quality</div>
        <div className="flex flex-col gap-2" style={{ marginBottom: 18 }}>
          {(['high', 'balanced', 'performance'] as const).map(q => (
            <button key={q} id={`setting-quality-${q}`} onClick={() => updateSettings({ renderQuality: q })} style={{
              padding: '6px 12px', borderRadius: 'var(--radius-md)',
              background: settings.renderQuality === q ? 'var(--violet-dim)' : 'transparent',
              border: `1px solid ${settings.renderQuality === q ? 'rgba(139,92,246,0.35)' : 'var(--border-subtle)'}`,
              color: settings.renderQuality === q ? 'var(--violet)' : 'var(--text-secondary)',
              fontSize: 12, cursor: 'pointer', textAlign: 'left', textTransform: 'capitalize', transition: 'all 150ms',
            }}>{q}</button>
          ))}
        </div>

        <div className="section-label" style={{ marginBottom: 10 }}>Layout Mode</div>
        <div className="flex flex-col gap-2" style={{ marginBottom: 18 }}>
          {([['none', 'Force-Directed'], ['td', 'Top → Down'], ['lr', 'Left → Right'], ['radialout', 'Radial']] as [typeof settings.dagMode, string][]).map(([m, label]) => (
            <button key={m} id={`setting-dag-${m}`} onClick={() => updateSettings({ dagMode: m })} style={{
              padding: '6px 12px', borderRadius: 'var(--radius-md)',
              background: settings.dagMode === m ? 'var(--violet-dim)' : 'transparent',
              border: `1px solid ${settings.dagMode === m ? 'rgba(139,92,246,0.35)' : 'var(--border-subtle)'}`,
              color: settings.dagMode === m ? 'var(--violet)' : 'var(--text-secondary)',
              fontSize: 12, cursor: 'pointer', textAlign: 'left', transition: 'all 150ms',
            }}>{label}</button>
          ))}
        </div>

        <div className="section-label" style={{ marginBottom: 10 }}>Display</div>
        <div className="flex flex-col gap-2">
          {([
            ['showEdgeLabels', 'Edge Labels'],
            ['showNodeLabels', 'Node Labels'],
            ['colorByRisk', 'Color by Risk'],
          ] as [keyof typeof settings, string][]).map(([key, label]) => (
            <button key={key} id={`setting-toggle-${key}`} onClick={() => updateSettings({ [key]: !settings[key] })} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '6px 12px', borderRadius: 'var(--radius-md)',
              background: 'transparent', border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)', fontSize: 12, cursor: 'pointer', transition: 'all 150ms',
            }}>
              <span>{label}</span>
              <div style={{
                width: 28, height: 16, borderRadius: 8,
                background: settings[key] ? 'var(--violet)' : 'var(--border-default)',
                position: 'relative', transition: 'background 150ms',
              }}>
                <div style={{
                  position: 'absolute', top: 2, left: settings[key] ? 14 : 2, width: 12, height: 12,
                  borderRadius: '50%', background: '#fff', transition: 'left 150ms',
                }} />
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Main Sidebar component (Icon Rail + Flyout) ───────────────
interface SidebarProps {
  onOpenUpload: () => void
}

export const Sidebar: React.FC<SidebarProps> = ({ onOpenUpload }) => {
  const { isSidebarOpen, resetGraph } = useGraphStore()
  const [activePanel, setActivePanel] = React.useState<FlyoutPanel>(null)

  const togglePanel = useCallback((panel: FlyoutPanel) => {
    setActivePanel(prev => prev === panel ? null : panel)
  }, [])

  const handleResetToHome = useCallback(() => {
    resetGraph()
    setActivePanel(null)
  }, [resetGraph])

  if (!isSidebarOpen) return null

  return (
    <div style={{ position: 'relative', display: 'flex', flexShrink: 0, zIndex: 100 }}>
      {/* ── 64px Icon Rail ── */}
      <aside id="sidebar" className="sidebar-rail">
        {/* Logo mark */}
        <div style={{
          width: 36, height: 36, borderRadius: 'var(--radius-md)',
          background: 'linear-gradient(135deg, rgba(139,92,246,0.3), rgba(6,182,212,0.2))',
          border: '1px solid rgba(139,92,246,0.35)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          marginBottom: 8, flexShrink: 0,
        }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--violet)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3"/>
            <circle cx="4" cy="6" r="2"/><circle cx="20" cy="6" r="2"/>
            <circle cx="4" cy="18" r="2"/><circle cx="20" cy="18" r="2"/>
            <line x1="6" y1="6" x2="10" y2="10"/><line x1="14" y1="10" x2="18" y2="6"/>
            <line x1="6" y1="18" x2="10" y2="14"/><line x1="14" y1="14" x2="18" y2="18"/>
          </svg>
        </div>

        <div className="rail-sep" />

        {/* Reset to Home */}
        <button
          id="rail-btn-home"
          className="rail-icon-btn"
          data-tooltip="Reset to Home"
          onClick={handleResetToHome}
        >
          <IconHome />
        </button>

        {/* Upload */}
        <button
          id="rail-btn-upload"
          className="rail-icon-btn"
          data-tooltip="Upload IAM Data"
          onClick={onOpenUpload}
        >
          <IconUpload />
        </button>

        {/* Filters */}
        <button
          id="rail-btn-filters"
          className={`rail-icon-btn${activePanel === 'filters' ? ' active' : ''}`}
          data-tooltip="Filters"
          onClick={() => togglePanel('filters')}
        >
          <IconFilter />
        </button>

        {/* Graph view */}
        <button
          id="rail-btn-graph"
          className={`rail-icon-btn${activePanel === 'graph' ? ' active' : ''}`}
          data-tooltip="Graph Stats"
          onClick={() => togglePanel('graph')}
        >
          <IconGraph />
        </button>

        {/* Pathfinder */}
        <button
          id="rail-btn-pathfinder"
          className="rail-icon-btn"
          data-tooltip="Pathfinder"
          onClick={() => {/* Pathfinder is in NodeInspector panel */}}
        >
          <IconPath />
        </button>

        <div className="rail-sep" />

        {/* Settings — pinned near bottom */}
        <div style={{ marginTop: 'auto' }}>
          <button
            id="rail-btn-settings"
            className={`rail-icon-btn${activePanel === 'settings' ? ' active' : ''}`}
            data-tooltip="Settings"
            onClick={() => togglePanel('settings')}
          >
            <IconSettings />
          </button>
        </div>
      </aside>

      {/* ── Flyout Panels ── */}
      {activePanel === 'filters' && (
        <FilterFlyout onClose={() => setActivePanel(null)} />
      )}
      {activePanel === 'graph' && (
        <GraphStatsFlyout onClose={() => setActivePanel(null)} />
      )}
      {activePanel === 'settings' && (
        <SettingsFlyout onClose={() => setActivePanel(null)} />
      )}
    </div>
  )
}

// ── Graph Stats flyout ────────────────────────────────────────
const GraphStatsFlyout: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { stats, graphData } = useGraphStore()

  const riskEntries = Object.entries(stats.riskBreakdown).sort((a, b) => {
    const order = ['critical', 'high', 'medium', 'low', 'none']
    return order.indexOf(a[0]) - order.indexOf(b[0])
  })

  const topRiskNodes = graphData.nodes
    .filter(n => n.riskLevel === 'critical' || n.riskLevel === 'high')
    .slice(0, 6)

  return (
    <div className="sidebar-flyout" style={{ overflowY: 'auto' }}>
      <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <span style={{ fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Graph Stats</span>
        <button className="btn btn-ghost btn-sm btn-icon" onClick={onClose} style={{ cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16, lineHeight: 1 }}>×</button>
      </div>

      <div style={{ padding: '14px' }}>
        {/* Main counters */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 16 }}>
          <MiniStatCard label="Total Nodes" value={stats.totalNodes} color="var(--cyan)" />
          <MiniStatCard label="Total Edges" value={stats.totalEdges} color="var(--violet)" />
          <MiniStatCard label="Critical Paths" value={stats.criticalPaths} color="var(--crimson)" />
          <MiniStatCard label="High Risk" value={stats.riskBreakdown['high'] ?? 0} color="var(--amber)" />
        </div>

        {/* Risk distribution */}
        {riskEntries.length > 0 && (
          <>
            <div className="section-label" style={{ marginBottom: 10 }}>Risk Distribution</div>
            <div className="flex flex-col gap-2" style={{ marginBottom: 16 }}>
              {riskEntries.map(([risk, count]) => {
                const total = stats.totalNodes || 1
                const pct = Math.round((count / total) * 100)
                const color = RISK_COLORS[risk] ?? '#6b7280'
                return (
                  <div key={risk}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                      <span style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'capitalize' }}>{risk}</span>
                      <span style={{ fontSize: 11, color, fontFamily: 'var(--font-mono)' }}>{count} · {pct}%</span>
                    </div>
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${pct}%`, background: color }} />
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {/* High-risk nodes list */}
        {topRiskNodes.length > 0 && (
          <>
            <div className="section-label" style={{ marginBottom: 10 }}>High-Risk Entities</div>
            <div className="flex flex-col gap-1">
              {topRiskNodes.map(n => (
                <button key={n.id} onClick={() => useGraphStore.getState().selectNode(n.id)} style={{
                  textAlign: 'left', padding: '6px 8px', borderRadius: 'var(--radius-sm)',
                  background: n.riskLevel === 'critical' ? 'rgba(239,68,68,0.07)' : 'rgba(249,115,22,0.07)',
                  border: `1px solid ${n.riskLevel === 'critical' ? 'rgba(239,68,68,0.25)' : 'rgba(249,115,22,0.25)'}`,
                  cursor: 'pointer',
                }}>
                  <div style={{ fontSize: 11, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.label}</div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2, textTransform: 'capitalize' }}>{n.type} · {n.riskLevel}</div>
                </button>
              ))}
            </div>
          </>
        )}

        {stats.totalNodes === 0 && (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12, padding: '24px 0' }}>
            No graph data loaded yet.<br/>Upload an IAM file to begin.
          </div>
        )}
      </div>
    </div>
  )
}
