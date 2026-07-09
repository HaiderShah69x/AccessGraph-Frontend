// ============================================================
// AccessGraph — StatusBar Component
// Bottom status strip with live worker activity and tips
// ============================================================
import React from 'react'
import { useGraphStore } from '../store/useGraphStore'

export const StatusBar: React.FC = () => {
  const { ingestion, stats, rawFileCount, settings, updateSettings } = useGraphStore()

  return (
    <footer id="statusbar" style={{
      height: 'var(--statusbar-height)',
      background: 'rgba(5, 8, 17, 0.95)',
      borderTop: '1px solid var(--border-subtle)',
      display: 'flex',
      alignItems: 'center',
      padding: '0 12px',
      gap: 16,
      flexShrink: 0,
      userSelect: 'none',
    }}>
      {/* Status message */}
      <div className="flex items-center gap-2" style={{ flex: 1 }}>
        {ingestion.status === 'parsing' || ingestion.status === 'building' ? (
          <>
            <div className="spinner" style={{ width: 10, height: 10, borderWidth: 1.5 }} />
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{ingestion.message}</span>
          </>
        ) : ingestion.status === 'done' ? (
          <>
            <div className="pulse-dot" style={{ width: 5, height: 5 }} />
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Loaded {stats.totalNodes.toLocaleString()} nodes · {stats.totalEdges.toLocaleString()} edges
              {rawFileCount > 0 ? ` from ${rawFileCount} file${rawFileCount > 1 ? 's' : ''}` : ''}
            </span>
          </>
        ) : ingestion.status === 'error' ? (
          <span style={{ fontSize: 11, color: 'var(--rose)' }}>{ingestion.errorDetail ?? 'Parse error'}</span>
        ) : (
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Ready · drag to rotate · scroll to zoom · click nodes to inspect</span>
        )}
      </div>

      {/* Render quality toggle */}
      <div className="flex items-center gap-2">
        <span style={{ fontSize: 10, color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>Quality</span>
        {(['performance', 'balanced', 'high'] as const).map(q => (
          <button
            key={q}
            id={`statusbar-quality-${q}`}
            onClick={() => updateSettings({ renderQuality: q })}
            style={{
              padding: '1px 7px', fontSize: 10, borderRadius: 99,
              border: `1px solid ${settings.renderQuality === q ? 'var(--border-active)' : 'var(--border-subtle)'}`,
              background: settings.renderQuality === q ? 'rgba(34,211,238,0.1)' : 'transparent',
              color: settings.renderQuality === q ? 'var(--cyan)' : 'var(--text-muted)',
              cursor: 'pointer', transition: 'all 150ms', textTransform: 'capitalize',
              fontFamily: 'var(--font-sans)',
            }}
          >
            {q}
          </button>
        ))}
      </div>

      <div className="divider-v" style={{ height: 14 }} />

      {/* Worker badge */}
      <div className="flex items-center gap-1">
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>⚡ Web Workers · WebGL</span>
      </div>
    </footer>
  )
}
