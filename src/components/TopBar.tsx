// ============================================================
// AccessGraph — TopBar Component
// ============================================================
import React from 'react'
import { useGraphStore } from '../store/useGraphStore'

interface TopBarProps {
  onOpenUpload: () => void
  onReset: () => void
  onExportPNG: () => void
  onExportJSON: () => void
}

const ShieldIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
  </svg>
)

const UploadIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
  </svg>
)

const RefreshIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-5.9"/>
  </svg>
)

const DownloadIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
  </svg>
)

const MenuIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/>
  </svg>
)

export const TopBar: React.FC<TopBarProps> = ({ onOpenUpload, onReset, onExportPNG, onExportJSON }) => {
  const { stats, ingestion, isSidebarOpen, toggleSidebar, resetGraph } = useGraphStore()
  const hasData = stats.totalNodes > 0

  return (
    <header id="topbar" style={{
      height: 'var(--topbar-height)',
      background: 'rgba(8, 13, 26, 0.95)',
      backdropFilter: 'blur(20px)',
      WebkitBackdropFilter: 'blur(20px)',
      borderBottom: '1px solid var(--border-subtle)',
      display: 'flex',
      alignItems: 'center',
      padding: '0 16px',
      gap: '16px',
      flexShrink: 0,
      zIndex: 100,
    }}>
      {/* Sidebar toggle */}
      <button id="topbar-sidebar-toggle" className="btn btn-ghost btn-icon" onClick={toggleSidebar} data-tooltip={isSidebarOpen ? 'Hide sidebar' : 'Show sidebar'}>
        <MenuIcon />
      </button>

      {/* Logo */}
      <div className="flex items-center gap-2" style={{ userSelect: 'none' }}>
        <div style={{
          color: 'var(--cyan)',
          display: 'flex',
          alignItems: 'center',
          filter: 'drop-shadow(0 0 6px rgba(34,211,238,0.5))',
        }}>
          <ShieldIcon />
        </div>
        <button
          className="flex items-center gap-1 cursor-pointer"
          onClick={resetGraph}
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            font: 'inherit',
            textAlign: 'left',
          }}
        >
          <span style={{ fontWeight: 800, fontSize: 15, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
            Access
          </span>
          <span style={{ fontWeight: 800, fontSize: 15, letterSpacing: '-0.02em', color: 'var(--cyan)' }}>
            Graph
          </span>
        </button>
        <div className="badge badge-cyan" style={{ marginLeft: 4 }}>v1.0</div>
      </div>

      <div className="divider-v" style={{ margin: '8px 0' }} />

      {/* Live stats */}
      {hasData && (
        <div className="flex items-center gap-4 fade-in">
          <Stat label="Nodes" value={stats.totalNodes.toLocaleString()} />
          <Stat label="Edges" value={stats.totalEdges.toLocaleString()} />
          {stats.riskBreakdown['critical'] ? (
            <Stat label="Critical" value={stats.riskBreakdown['critical'].toString()} color="var(--rose)" />
          ) : null}
          {stats.riskBreakdown['high'] ? (
            <Stat label="High Risk" value={stats.riskBreakdown['high'].toString()} color="var(--amber)" />
          ) : null}
        </div>
      )}

      {/* Ingestion progress mini-bar */}
      {(ingestion.status === 'parsing' || ingestion.status === 'validating' || ingestion.status === 'building') && (
        <div className="flex items-center gap-2 fade-in">
          <div className="spinner" />
          <span className="text-secondary text-xs">{ingestion.message}</span>
          <div className="progress-bar" style={{ width: 80 }}>
            <div className="progress-fill" style={{ width: `${ingestion.progress}%` }} />
          </div>
        </div>
      )}

      <div style={{ flex: 1 }} />

      {/* Actions */}
      <div className="flex items-center gap-2">
        {hasData && (
          <>
            <div style={{ position: 'relative' }}>
              <ExportDropdown onPNG={onExportPNG} onJSON={onExportJSON} />
            </div>
            <button id="topbar-reset" className="btn btn-ghost btn-sm" onClick={() => {
              resetGraph()
              onReset()
            }}>
              <RefreshIcon /> Reset
            </button>
          </>
        )}
        <button id="topbar-upload" className="btn btn-primary btn-sm" onClick={onOpenUpload}>
          <UploadIcon /> Load IAM Data
        </button>
      </div>

      {/* Zero-hosting badge */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: 8, borderLeft: '1px solid var(--border-subtle)' }}>
        <div className="pulse-dot" />
        <span style={{ fontSize: 10, color: 'var(--text-muted)', letterSpacing: '0.05em' }}>CLIENT-SIDE ONLY</span>
      </div>
    </header>
  )
}

const Stat: React.FC<{ label: string; value: string; color?: string }> = ({ label, value, color }) => (
  <div className="flex items-center gap-1" style={{ flexDirection: 'column', gap: 1 }}>
    <span style={{ fontSize: 14, fontWeight: 700, color: color ?? 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{label}</span>
  </div>
)

const ExportDropdown: React.FC<{ onPNG: () => void; onJSON: () => void }> = ({ onPNG, onJSON }) => {
  const [open, setOpen] = React.useState(false)
  return (
    <div style={{ position: 'relative' }}>
      <button id="topbar-export" className="btn btn-ghost btn-sm" onClick={() => setOpen(o => !o)}>
        <DownloadIcon /> Export ▾
      </button>
      {open && (
        <div className="glass-elevated fade-in" style={{
          position: 'absolute', top: 'calc(100% + 6px)', right: 0,
          borderRadius: 'var(--radius-md)', minWidth: 140, zIndex: 200,
          overflow: 'hidden',
        }} onMouseLeave={() => setOpen(false)}>
          <ExportItem id="export-png" label="PNG Snapshot" onClick={() => { onPNG(); setOpen(false) }} />
          <ExportItem id="export-json" label="JSON Graph" onClick={() => { onJSON(); setOpen(false) }} />
        </div>
      )}
    </div>
  )
}

const ExportItem: React.FC<{ id: string; label: string; onClick: () => void }> = ({ id, label, onClick }) => (
  <button id={id} onClick={onClick} style={{
    width: '100%', padding: '8px 14px', background: 'transparent',
    border: 'none', color: 'var(--text-secondary)', fontSize: 12,
    cursor: 'pointer', textAlign: 'left', transition: 'all 150ms',
    fontFamily: 'var(--font-sans)',
  }}
    onMouseEnter={e => { (e.target as HTMLElement).style.background = 'var(--bg-hover)'; (e.target as HTMLElement).style.color = 'var(--text-primary)' }}
    onMouseLeave={e => { (e.target as HTMLElement).style.background = 'transparent'; (e.target as HTMLElement).style.color = 'var(--text-secondary)' }}
  >
    {label}
  </button>
)
