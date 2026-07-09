import { readFileSync, writeFileSync } from 'fs'

const path = 'd:/AccessGraph/src/components/GraphCanvas.tsx'
let txt = readFileSync(path, 'utf8')

// Locate the exact block to replace
const startMarker = '// \u2500\u2500 Ingestion progress overlay \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500'
const endMarker   = '\n// \u2500\u2500 Empty state'

const startIdx = txt.indexOf(startMarker)
const endIdx   = txt.indexOf(endMarker)

if (startIdx === -1 || endIdx === -1) {
  console.error('ERROR: Could not locate IngestionOverlay block markers')
  console.error('startIdx:', startIdx, 'endIdx:', endIdx)
  process.exit(1)
}

const OLD = txt.slice(startIdx, endIdx)
console.log(`Replacing ${OLD.length} chars (lines ${txt.slice(0, startIdx).split('\n').length}–${txt.slice(0, endIdx).split('\n').length})`)

const NEW = `// \u2500\u2500 Ingestion progress overlay \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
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
          height: '100%', width: \`\${progress}%\`,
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
`

txt = txt.slice(0, startIdx) + NEW + txt.slice(endIdx)
writeFileSync(path, txt, 'utf8')
console.log('OK \u2014 IngestionOverlay patched. Total lines:', txt.split('\n').length)
