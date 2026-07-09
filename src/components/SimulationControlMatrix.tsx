import React, { useEffect, useState, useRef } from 'react'
import { useGraphStore, nodeIdMap } from '../store/useGraphStore'
import { generateRemediationPlaybook } from '../utils/remediationEngine'
import { ExploitVector } from '../types/simulation'

export const SimulationControlMatrix: React.FC = () => {
  const {
    isSimulating,
    currentStep,
    compromisedNodes,
    simStats,
    simInitialize,
    simStepForward,
    simReset,
    graphData,
    selectedNodeId,
    isInspectorOpen,
    historicalSnapshots,
    commitSnapshot,
    loadSnapshot
  } = useGraphStore()

  const [isPlaying, setIsPlaying] = useState(false)
  const [activeTab, setActiveTab] = useState<'telemetry' | 'playbook'>('telemetry')
  const [intervalMs] = useState(1000)
  const timerRef = useRef<number | null>(null)

  const [isCollapsed, setIsCollapsed] = useState(false)
  const [snapshotLabel, setSnapshotLabel] = useState('')
  const [activeSnapshotIdx, setActiveSnapshotIdx] = useState<number>(-1)

  // Play / pause automated steps
  useEffect(() => {
    if (isPlaying && isSimulating) {
      timerRef.current = window.setInterval(() => {
        simStepForward()
      }, intervalMs)
    } else {
      if (timerRef.current) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
    }

    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current)
      }
    }
  }, [isPlaying, isSimulating, intervalMs, simStepForward])

  const handleStartOrStep = () => {
    if (!isSimulating) {
      // Find seed nodes
      const seedIndices: number[] = []
      
      if (selectedNodeId) {
        const idx = nodeIdMap.get(selectedNodeId)
        if (idx !== undefined) seedIndices.push(idx)
      } else {
        // Fallback: seed with first critical/high node or user/role node
        const firstUserIdx = graphData.nodes.findIndex(n => n.type === 'user' || n.type === 'role')
        if (firstUserIdx >= 0) {
          seedIndices.push(firstUserIdx)
        } else if (graphData.nodes.length > 0) {
          seedIndices.push(0)
        }
      }

      if (seedIndices.length > 0) {
        simInitialize(seedIndices)
      }
    } else {
      simStepForward()
    }
  }

  const handleReset = () => {
    setIsPlaying(false)
    simReset()
    setActiveSnapshotIdx(-1)
  }

  const handleTogglePlay = () => {
    if (!isSimulating) {
      handleStartOrStep()
    }
    setIsPlaying(p => !p)
  }

  const handleCommit = () => {
    const label = snapshotLabel.trim() || `Snapshot ${historicalSnapshots.length + 1}`
    commitSnapshot(label)
    setSnapshotLabel('')
    setActiveSnapshotIdx(historicalSnapshots.length)
  }

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const idx = parseInt(e.target.value, 10)
    setActiveSnapshotIdx(idx)
    if (idx >= 0) {
      loadSnapshot(idx)
    }
  }

  // Counters are pre-computed and stored atomically by setSimStepResult in the store.
  // Reading from simStats avoids re-iterating the Map on every React render, and
  // guarantees the panel always reflects the latest committed step result.
  const assumeRoleCount     = simStats.assumeRoleCount
  const tokenStealCount     = simStats.tokenStealCount
  const policyMutateCount   = simStats.policyMutateCount
  const compromisedHostCount = simStats.hostCompromiseCount

  // Generate remediation playbook recommendations based on targeted or compromised nodes
  let targetMask = 0
  let targetNodeType = ''

  if (selectedNodeId) {
    const idx = nodeIdMap.get(selectedNodeId)
    if (idx !== undefined) {
      targetMask = compromisedNodes.get(idx) ?? 0
      const nodeObj = graphData.nodes[idx]
      if (nodeObj) {
        targetNodeType = nodeObj.type
      }
    }
  } else {
    // Aggregate masks of all compromised nodes if no node is currently selected
    compromisedNodes.forEach((mask) => {
      targetMask |= mask
    })
  }

  const recommendations = generateRemediationPlaybook(targetMask, targetNodeType)

  const hasData = graphData.nodes.length > 0

  if (!hasData) return null

  return (
    <div
      className={`fixed bottom-[28px] left-[64px] ${
        isCollapsed ? 'h-[32px]' : 'h-[180px]'
      } bg-[#070A11] border-t border-[#8B5CF6]/30 flex flex-col z-50 text-white select-none transition-all duration-300 ease-in-out ${
        isInspectorOpen ? 'right-[400px]' : 'right-0'
      }`}
      style={{
        position: 'fixed',
        bottom: '28px', // Account for status bar (28px height)
        left: '64px',   // Account for rail (64px width)
        right: isInspectorOpen ? '400px' : '0px',
        backgroundColor: '#070A11',
        borderTop: '1px solid rgba(139, 92, 246, 0.3)',
        display: 'flex',
        flexDirection: 'column',
        padding: isCollapsed ? '6px 24px' : '16px 24px',
        zIndex: 50,
        boxShadow: '0 -8px 32px rgba(7, 10, 17, 0.95), 0 -2px 10px rgba(139, 92, 246, 0.15)',
        fontFamily: 'var(--font-sans)',
        overflow: 'hidden',
      }}
    >
      {/* Console Header */}
      <div className="flex items-center justify-between mb-3 w-full" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isCollapsed ? '0px' : '12px', width: '100%', flexShrink: 0 }}>
        <div className="flex items-center gap-2" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div
            className={`w-2 h-2 rounded-full ${isSimulating ? 'bg-[#EF4444] animate-pulse' : 'bg-gray-500'}`}
            style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: isSimulating ? '#EF4444' : '#4b5563',
              boxShadow: isSimulating ? '0 0 8px #EF4444' : 'none',
              animation: isSimulating ? 'pulse-anim 2s ease-in-out infinite' : 'none',
            }}
          />
          <span className="font-display text-xs font-bold tracking-wider text-gray-400 uppercase" style={{ fontFamily: 'var(--font-display)', fontSize: '11px', fontWeight: 700, letterSpacing: '0.12em', color: '#94a3b8', textTransform: 'uppercase' }}>
            EXPLOIT ENGINE SIMULATION CONTROL DECK
          </span>
        </div>

        <div className="flex items-center gap-4" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          {selectedNodeId && !isSimulating && !isCollapsed && (
            <div className="text-[10px] text-[#06B6D4] font-mono" style={{ fontSize: '10px', color: '#06B6D4', fontFamily: 'var(--font-mono)' }}>
              Target seed: {selectedNodeId.split('/').pop() || selectedNodeId}
            </div>
          )}
          <button
            onClick={() => setIsCollapsed(!isCollapsed)}
            className="text-xs font-semibold text-gray-400 hover:text-white transition-colors duration-200"
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              outline: 'none',
            }}
          >
            {isCollapsed ? '🔼 Expand' : '🔽 Collapse'}
          </button>
        </div>
      </div>

      {/* Console Grid */}
      <div 
        className="flex flex-1 gap-6 w-full items-stretch transition-opacity duration-200" 
        style={{ 
          opacity: isCollapsed ? 0 : 1,
          pointerEvents: isCollapsed ? 'none' : 'auto',
          display: 'flex', 
          flex: 1, 
          gap: '24px', 
          width: '100%', 
          alignItems: 'stretch' 
        }}
      >
        {/* Controls Column */}
        <div className="flex flex-col justify-center gap-2 pr-6 border-r border-[#8B5CF6]/10 w-[240px]" style={{ display: 'flex', flexDirection: 'column', justifyItems: 'center', gap: '8px', paddingRight: '24px', borderRight: '1px solid rgba(139, 92, 246, 0.1)', width: '240px' }}>
          <div className="flex gap-2" style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={handleStartOrStep}
              className="btn btn-primary flex-1 justify-center py-2"
              style={{
                flex: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                background: 'linear-gradient(135deg, #06B6D4, #8B5CF6)',
                color: '#fff',
                border: 'none',
                boxShadow: isSimulating ? 'none' : '0 0 16px rgba(139, 92, 246, 0.25)',
              }}
            >
              {!isSimulating ? (
                <>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polygon points="5 3 19 12 5 21 5 3"/>
                  </svg>
                  Init Sim
                </>
              ) : (
                <>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/>
                  </svg>
                  Step Forward
                </>
              )}
            </button>

            <button
              onClick={handleReset}
              disabled={!isSimulating}
              className="btn btn-ghost border border-gray-700 text-gray-400 py-2 hover:bg-gray-800 disabled:opacity-40"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '8px 12px',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 500,
                cursor: isSimulating ? 'pointer' : 'not-allowed',
                background: 'transparent',
                color: '#94a3b8',
                border: '1px solid #334155',
                opacity: isSimulating ? 1 : 0.4,
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                <path d="M3 3v5h5"/>
              </svg>
            </button>
          </div>

          <div className="flex items-center gap-2 justify-between" style={{ display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'space-between' }}>
            <span className="text-[10px] text-gray-500 font-mono" style={{ fontSize: '10px', color: '#64748b', fontFamily: 'var(--font-mono)' }}>Auto-Step:</span>
            <button
              onClick={handleTogglePlay}
              className={`flex-1 py-1.5 rounded text-xs font-semibold border transition-all duration-150 flex items-center justify-center gap-1.5 ${
                isPlaying ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]' : 'bg-transparent border-[#8B5CF6]/30 text-[#8B5CF6] hover:bg-[#8B5CF6]/10'
              }`}
              style={{
                flex: 1,
                padding: '6px 12px',
                borderRadius: '4px',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                border: isPlaying ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid rgba(139, 92, 246, 0.3)',
                backgroundColor: isPlaying ? 'rgba(239, 68, 68, 0.1)' : 'transparent',
                color: isPlaying ? '#EF4444' : '#8B5CF6',
              }}
            >
              {isPlaying ? (
                <>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>
                  </svg>
                  Pause
                </>
              ) : (
                <>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                    <polygon points="5 3 19 12 5 21 5 3"/>
                  </svg>
                  Auto Play
                </>
              )}
            </button>
          </div>

          <div className="flex gap-1.5 items-center w-full" style={{ display: 'flex', gap: '6px', width: '100%' }}>
            <input
              type="text"
              placeholder="Snapshot label..."
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              className="bg-[#111827] border border-gray-700 text-white rounded px-2 py-1 text-[10px] flex-1 font-mono"
              style={{
                backgroundColor: '#111827',
                border: '1px solid #374151',
                borderRadius: '4px',
                color: '#ffffff',
                padding: '4px 8px',
                fontSize: '10px',
                fontFamily: 'var(--font-mono)',
                flex: 1,
                minWidth: 0,
                outline: 'none',
              }}
            />
            <button
              onClick={handleCommit}
              className="text-[10px] font-semibold text-[#8B5CF6] border border-[#8B5CF6]/30 rounded hover:bg-[#8B5CF6]/10 px-2.5 py-1"
              style={{
                backgroundColor: 'transparent',
                border: '1px solid rgba(139, 92, 246, 0.3)',
                borderRadius: '4px',
                padding: '4px 10px',
                fontSize: '10px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Save
            </button>
          </div>

          {historicalSnapshots.length > 0 && (
            <div className="flex flex-col gap-1 w-full" style={{ display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' }}>
              <div className="flex justify-between items-center text-[9px] text-gray-500 font-mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '9px', color: '#64748b', fontFamily: 'var(--font-mono)' }}>
                <span>Time Travel ({historicalSnapshots.length}):</span>
                <span className="text-[#06B6D4] truncate max-w-[120px]">
                  {activeSnapshotIdx >= 0 && historicalSnapshots[activeSnapshotIdx]
                    ? historicalSnapshots[activeSnapshotIdx].label
                    : 'Live State'}
                </span>
              </div>
              <input
                type="range"
                min="0"
                max={historicalSnapshots.length - 1}
                value={activeSnapshotIdx >= 0 ? activeSnapshotIdx : historicalSnapshots.length - 1}
                onChange={handleSliderChange}
                className="w-full h-1 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-[#8B5CF6]"
                style={{
                  width: '100%',
                  height: '4px',
                  backgroundColor: '#374151',
                  borderRadius: '8px',
                  cursor: 'pointer',
                }}
              />
            </div>
          )}
        </div>

        {/* Telemetry/Playbook Panel */}
        <div className="flex flex-1 flex-col gap-2" style={{ display: 'flex', flex: 1, flexDirection: 'column', gap: '8px' }}>
          {/* Tabs */}
          <div style={{ display: 'flex', gap: '16px', borderBottom: '1px solid rgba(139, 92, 246, 0.1)', paddingBottom: '6px', flexShrink: 0 }}>
            <button
              onClick={() => setActiveTab('telemetry')}
              style={{
                background: 'transparent',
                border: 'none',
                color: activeTab === 'telemetry' ? '#06B6D4' : '#64748b',
                fontFamily: 'var(--font-display)',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
                borderBottom: activeTab === 'telemetry' ? '2px solid #06B6D4' : '2px solid transparent',
                paddingBottom: '4px',
                transition: 'all 150ms',
              }}
            >
              🔍 Simulation Telemetry
            </button>
            <button
              onClick={() => setActiveTab('playbook')}
              style={{
                background: 'transparent',
                border: 'none',
                color: activeTab === 'playbook' ? '#06B6D4' : '#64748b',
                fontFamily: 'var(--font-display)',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
                borderBottom: activeTab === 'playbook' ? '2px solid #06B6D4' : '2px solid transparent',
                paddingBottom: '4px',
                transition: 'all 150ms',
              }}
            >
              🛡️ Automated Remediation Playbook
            </button>
          </div>

          {/* Tab Contents */}
          {activeTab === 'telemetry' && (
            <div className="flex flex-1 gap-6 items-center justify-between" style={{ display: 'flex', flex: 1, gap: '24px', alignItems: 'center', justifyContent: 'space-between' }}>
              {/* Main Stat Indicators */}
              <div className="flex gap-4" style={{ display: 'flex', gap: '16px' }}>
                <div className="flex flex-col" style={{ display: 'flex', flexDirection: 'column' }}>
                  <span className="text-[9px] text-gray-500 font-mono tracking-wider" style={{ fontSize: '9px', color: '#64748b', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>STEP DEPTH</span>
                  <span className="text-3xl font-bold font-mono text-white mt-1" style={{ fontSize: '24px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: '#ffffff', marginTop: '4px' }}>
                    {currentStep}
                  </span>
                </div>

                <div className="flex flex-col" style={{ display: 'flex', flexDirection: 'column' }}>
                  <span className="text-[9px] text-[#EF4444] font-mono tracking-wider" style={{ fontSize: '9px', color: '#EF4444', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>BREACHED ENTITIES</span>
                  <span className="text-3xl font-bold font-mono text-[#EF4444] mt-1" style={{ fontSize: '24px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: '#EF4444', marginTop: '4px' }}>
                    {simStats.breachedCount}
                  </span>
                </div>
              </div>

              {/* Breakdown Vector Grid */}
              <div className="grid grid-cols-2 gap-x-6 gap-y-2 max-w-[360px]" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 24px', maxWidth: '360px' }}>
                <div className="flex items-center justify-between gap-4" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
                  <span className="text-[10px] text-gray-400 font-mono" style={{ fontSize: '10px', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>AssumeRole:</span>
                  <span className="text-xs font-bold font-mono text-[#8B5CF6]" style={{ fontSize: '12px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: '#8B5CF6' }}>{assumeRoleCount}</span>
                </div>
                <div className="flex items-center justify-between gap-4" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
                  <span className="text-[10px] text-gray-400 font-mono" style={{ fontSize: '10px', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>TokenSteal:</span>
                  <span className="text-xs font-bold font-mono text-[#06B6D4]" style={{ fontSize: '12px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: '#06B6D4' }}>{tokenStealCount}</span>
                </div>
                <div className="flex items-center justify-between gap-4" style={{ display: 'flex', alignItems: 'center', justifyItems: 'space-between', gap: '16px' }}>
                  <span className="text-[10px] text-gray-400 font-mono" style={{ fontSize: '10px', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>PolicyMutate:</span>
                  <span className="text-xs font-bold font-mono text-[#fbbf24]" style={{ fontSize: '12px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: '#fbbf24' }}>{policyMutateCount}</span>
                </div>
                <div className="flex items-center justify-between gap-4" style={{ display: 'flex', alignItems: 'center', justifyItems: 'space-between', gap: '16px' }}>
                  <span className="text-[10px] text-gray-400 font-mono" style={{ fontSize: '10px', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>HostCompromise:</span>
                  <span className="text-xs font-bold font-mono text-[#EF4444]" style={{ fontSize: '12px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: '#EF4444' }}>{compromisedHostCount}</span>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'playbook' && (
            <div style={{ flex: 1, overflowY: 'auto', maxHeight: '110px', display: 'flex', flexDirection: 'column', gap: '6px', paddingRight: '8px' }}>
              {recommendations.length > 0 ? (
                <ul style={{ listStyleType: 'none', padding: 0, margin: 0 }}>
                  {recommendations.map((rec, i) => (
                    <li
                      key={i}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '8px',
                        fontSize: '11px',
                        lineHeight: 1.4,
                        color: '#e2e8f0',
                        marginBottom: '6px',
                      }}
                    >
                      <span style={{ color: '#06B6D4', marginRight: '4px', fontSize: '14px', lineHeight: '1', fontWeight: 900 }}>•</span>
                      <span>{rec}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div style={{ color: '#64748b', fontSize: '11px', fontStyle: 'italic', display: 'flex', alignItems: 'center', height: '100%', minHeight: '60px' }}>
                  No active threats detected. Designate a Patient Zero node or step forward to generate remediation tasks.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
