// ============================================================
// AccessGraph — Root App
// ============================================================
import React, { useCallback, useRef, useState, useEffect } from 'react'
import { SpeedInsights } from '@vercel/speed-insights/react'
import { TopBar } from './components/TopBar'
import { Sidebar } from './components/Sidebar'
import { GraphCanvas } from './components/GraphCanvas'
import { NodeInspector } from './components/NodeInspector'
import { StatusBar } from './components/StatusBar'
import { UploadZone } from './components/UploadZone'
import { useGraphStore } from './store/useGraphStore'
import { SimulationControlMatrix } from './components/SimulationControlMatrix'
import { ComplianceMatrixDashboard } from './components/ComplianceMatrixDashboard.tsx'
import { WorkerAction } from './types/workerMessages'
import type { WorkerResponseMessage } from './types/workerMessages'
import type { NodeType, CloudProvider } from './store/useGraphStore'

// Lazy import worker
const createParserWorker = () =>
  new Worker(new URL('./workers/parserWorker.ts', import.meta.url), { type: 'module' })

export default function App() {
  const [isUploadOpen, setIsUploadOpen] = useState(false)
  const [activeView, setActiveView] = useState<'graph' | 'compliance'>('graph')
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const { setGraphData, setIngestion, resetGraph, setRawFileCount, setPathfinderPath, setFindPathFn, setPostMessageFn, setSimStepResult, setComplianceFindings, setParseWarnings, registerWorker, forceTerminateEngine, addToast } = useGraphStore()

  // Initialize worker once
  useEffect(() => {
    const worker = createParserWorker()
    workerRef.current = worker

    // Mount handle into store immediately so forceTerminateEngine() can kill it
    registerWorker(worker)

    setFindPathFn((srcId, tgtId) => {
      worker.postMessage({ type: 'FIND_PATH', sourceId: srcId, targetId: tgtId })
    })

    setPostMessageFn((msg) => {
      worker.postMessage(msg)
    })

    worker.onmessage = (event: MessageEvent<any>) => {
      const msg = event.data

      // Headless Ingest Broker Interceptor
      if (msg && typeof msg === 'object' && 'action' in msg) {
        const response = msg as WorkerResponseMessage
        if (response.action === WorkerAction.INGEST_SUCCESS) {
          const { result, complianceFindings } = response
          const mappedNodes = result.nodes.map(n => ({
            id: n.id,
            label: n.name || n.id,
            type: n.type as NodeType,
            provider: (n.cloud?.toLowerCase() || 'aws') as CloudProvider,
            metadata: { name: n.name, type: n.type, cloud: n.cloud }
          }))
          const mappedLinks = result.links.map(l => ({
            source: l.source,
            target: l.target,
            label: l.type,
            type: (l.type as any) || 'allow'
          }))

          setIngestion({ status: 'building', progress: 90, message: 'Rendering graph…' })
          setTimeout(() => {
            setGraphData({ nodes: mappedNodes, links: mappedLinks })
            setComplianceFindings(complianceFindings || [])
            setIngestion({
              status: 'done',
              progress: 100,
              message: 'Headless Ingest complete',
              nodeCount: mappedNodes.length,
              edgeCount: mappedLinks.length
            })
          }, 150)
        } else if (response.action === WorkerAction.INGEST_ERROR) {
          setIngestion({ status: 'error', progress: 0, message: '', errorDetail: response.error })
        }
        return
      }

      if (msg.type === 'PARSE_PROGRESS') {
        setIngestion({ status: 'parsing', progress: msg.progress, message: msg.message })
      } else if (msg.type === 'PARSE_DONE') {
        setIngestion({ status: 'building', progress: 90, message: 'Rendering graph…' })
        // Small timeout to let the browser paint the progress before heavy Three.js init
        setTimeout(() => {
          setGraphData({
            nodes: msg.nodes as Parameters<typeof setGraphData>[0]['nodes'],
            links: msg.links as Parameters<typeof setGraphData>[0]['links'],
          })
          setComplianceFindings(msg.complianceFindings || [])
          setParseWarnings(msg.warnings || [])
          setIngestion({
            status: 'done', progress: 100, message: 'Graph ready',
            nodeCount: msg.nodes.length, edgeCount: msg.links.length,
          })
          if (msg.warnings.length > 0) {
            console.warn('[AccessGraph] Parse warnings:', msg.warnings)
          }
        }, 150)
      } else if (msg.type === 'PARSE_ERROR') {
        setIngestion({ status: 'error', progress: 0, message: '', errorDetail: msg.message })
      } else if (msg.type === 'PATH_FOUND') {
        setPathfinderPath(msg.path)
      } else if (msg.type === 'SIM_STEP_COMPLETED') {
        setSimStepResult(msg.updatedStates)
      }
    }

    return () => {
      worker.terminate()
      workerRef.current = null
    }
  }, [setGraphData, setIngestion, setPathfinderPath, setFindPathFn, setPostMessageFn, setSimStepResult, registerWorker])

  // ── 10-second watchdog circuit breaker ─────────────────────────────────────
  // If the ingestion progress counter does not increment within 10,000ms during
  // an active parsing session, we assume the worker has hung on a malformed or
  // truncated JSON payload. The watchdog fires forceTerminateEngine() to kill
  // the thread, reclaim shared memory, and surface an actionable warning toast.
  const ingestion = useGraphStore((s) => s.ingestion)
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastProgressRef = useRef<number>(0)

  useEffect(() => {
    const isActive = ingestion.status === 'parsing' || ingestion.status === 'validating'

    // Clear any existing watchdog on every progress change or status change
    if (watchdogRef.current !== null) {
      clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }

    if (!isActive) {
      lastProgressRef.current = 0
      return
    }

    const currentProgress = ingestion.progress

    // If progress actually advanced since the last effect run, update the ref
    if (currentProgress !== lastProgressRef.current) {
      lastProgressRef.current = currentProgress
    }

    const progressAtArmTime = currentProgress

    // Arm the watchdog: 10 000ms window with no progress increment = hung worker
    watchdogRef.current = setTimeout(() => {
      const latest = useGraphStore.getState().ingestion
      const latestActive = latest.status === 'parsing' || latest.status === 'validating'
      if (latestActive && latest.progress === progressAtArmTime) {
        console.warn(
          `[Watchdog] Stream timeout — progress stalled at ${progressAtArmTime}% for >10s. Terminating worker.`
        )
        forceTerminateEngine()
        addToast('Stream timeout: parser worker terminated. File may be truncated or malformed.')
      }
    }, 10_000)

    return () => {
      if (watchdogRef.current !== null) {
        clearTimeout(watchdogRef.current)
        watchdogRef.current = null
      }
    }
  }, [ingestion.status, ingestion.progress, forceTerminateEngine, addToast])

  // ── Streaming constants ────────────────────────────────────────
  // 256 KB slices — matches V8 young-generation heap boundary and
  // keeps individual postMessage payloads well under the structured-
  // clone overhead threshold while allowing frequent progress ticks.
  const STREAM_CHUNK_BYTES = 256 * 1024

  /**
   * Stream a File to the parser worker as transferable ArrayBuffer chunks.
   *
   * Each 256 KB Blob slice is read with .arrayBuffer() (zero copy from
   * the underlying OS buffer), then transferred — not cloned — via the
   * postMessage transferables list.  After the last slice a PARSE_CHUNK_END
   * sentinel is sent to trigger entity compilation inside the worker.
   *
   * @param file       The File (or Blob) to stream.
   * @param fileIndex  Position of this file in the overall batch (0-based).
   * @param totalFiles Total number of files in the batch.
   */
  const streamFileToWorker = useCallback(async (
    file: File,
    fileIndex: number,
    totalFiles: number,
    worker: Worker,
  ): Promise<void> => {
    const totalBytes = file.size
    const totalChunks = Math.max(1, Math.ceil(totalBytes / STREAM_CHUNK_BYTES))

    for (let i = 0; i < totalChunks; i++) {
      const start  = i * STREAM_CHUNK_BYTES
      const end    = Math.min(start + STREAM_CHUNK_BYTES, totalBytes)
      const buffer = await file.slice(start, end).arrayBuffer()

      // Transfer ownership — zero-copy across thread boundary.
      worker.postMessage(
        {
          type:       'PARSE_CHUNK' as const,
          buffer,
          fileName:   file.name,
          fileIndex,
          totalFiles,
          chunkIndex: i,
          totalBytes,
        },
        [buffer],   // transferables list — buffer is neutered in main thread
      )

      // Yield to the browser event loop between chunks so the UI remains
      // responsive and progress messages from the worker can be rendered.
      await new Promise<void>(r => setTimeout(r, 0))
    }

    // Signal end-of-file — worker will compile entities and post PARSE_DONE.
    worker.postMessage({
      type:       'PARSE_CHUNK_END' as const,
      fileName:   file.name,
      fileIndex,
      totalFiles,
      totalBytes,
    })
  }, [])

  /**
   * Primary ingestion entry point for File-based input (drag-drop, picker).
   *
   * Accepts either raw File objects (streaming path) or legacy
   * { name, content } records (headless / programmatic path).
   */
  const handleFilesReady = useCallback((files: File[] | { name: string; content: string }[]) => {
    if (!workerRef.current) return
    const worker = workerRef.current

    // Discriminate: if the first element is a real File, use the streaming path.
    if (files.length > 0 && files[0] instanceof File) {
      const fileList = files as File[]
      setRawFileCount(fileList.length)
      setIngestion({ status: 'parsing', progress: 5, message: 'Opening chunk-stream pipeline…', nodeCount: 0, edgeCount: 0 })

      // Stream each file sequentially so the single-session worker state
      // machine is not concurrently overwritten.
      ;(async () => {
        for (let i = 0; i < fileList.length; i++) {
          await streamFileToWorker(fileList[i], i, fileList.length, worker)
        }
      })().catch(err => {
        setIngestion({ status: 'error', progress: 0, message: '', errorDetail: err instanceof Error ? err.message : String(err) })
      })
    } else {
      // Legacy / headless path: content is already a string in memory.
      const legacyFiles = files as { name: string; content: string }[]
      setRawFileCount(legacyFiles.length)
      setIngestion({ status: 'validating', progress: 5, message: 'Validating files…', nodeCount: 0, edgeCount: 0 })
      worker.postMessage({ type: 'PARSE_FILES', files: legacyFiles })
    }
  }, [setIngestion, setRawFileCount, streamFileToWorker])

  useEffect(() => {
    (window as any).accessGraphIngest = (payload: string) => {
      // Headless / programmatic path — payload is already a full string.
      // Delegates to the legacy PARSE_FILES protocol to avoid requiring
      // a File object wrapper.
      handleFilesReady([{ name: 'headless_ingest.json', content: payload }])
    }
    return () => {
      delete (window as any).accessGraphIngest
    }
  }, [handleFilesReady])

  const handleLoadDemo = useCallback(async () => {
    if (!workerRef.current) return
    const worker = workerRef.current
    try {
      setIngestion({ status: 'parsing', progress: 5, message: 'Fetching mock data…', nodeCount: 0, edgeCount: 0 })
      const res = await fetch('/mock_iam_data.json')
      if (!res.ok) throw new Error(`Failed to fetch mock data: ${res.statusText}`)

      if (res.body) {
        // ── ReadableStream path — stream response body in 256 KB chunks ──
        // Avoids buffering the entire response before handing off to the worker.
        const reader    = res.body.getReader()
        const chunkSize = STREAM_CHUNK_BYTES
        let   chunkIdx  = 0
        let   carry     = new Uint8Array(0)   // leftover bytes from previous read
        let   totalBytes = 0

        // First pass: determine content-length for progress reporting (best-effort).
        const contentLength = parseInt(res.headers.get('content-length') ?? '0', 10) || 0

        setRawFileCount(1)

        while (true) {
          const { done, value } = await reader.read()
          if (done) break

          // Concatenate carry from previous iteration with new bytes.
          const merged = new Uint8Array(carry.length + value.length)
          merged.set(carry)
          merged.set(value, carry.length)

          // Emit as many full STREAM_CHUNK_BYTES slices as possible.
          let offset = 0
          while (offset + chunkSize <= merged.length) {
            const slice  = merged.slice(offset, offset + chunkSize)
            const buffer = slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer
            totalBytes  += buffer.byteLength

            worker.postMessage(
              {
                type:       'PARSE_CHUNK' as const,
                buffer,
                fileName:   'mock_iam_data.json',
                fileIndex:  0,
                totalFiles: 1,
                chunkIndex: chunkIdx++,
                totalBytes: contentLength || totalBytes,
              },
              [buffer],
            )

            offset += chunkSize
            await new Promise<void>(r => setTimeout(r, 0))
          }

          carry = merged.slice(offset)   // hold remaining bytes for next iteration
        }

        // Flush any trailing carry bytes as a final chunk.
        if (carry.length > 0) {
          const buffer = carry.buffer.slice(carry.byteOffset, carry.byteOffset + carry.byteLength) as ArrayBuffer
          worker.postMessage(
            {
              type:       'PARSE_CHUNK' as const,
              buffer,
              fileName:   'mock_iam_data.json',
              fileIndex:  0,
              totalFiles: 1,
              chunkIndex: chunkIdx++,
              totalBytes: contentLength || (totalBytes + carry.length),
            },
            [buffer],
          )
        }

        // Signal end-of-file.
        worker.postMessage({
          type:       'PARSE_CHUNK_END' as const,
          fileName:   'mock_iam_data.json',
          fileIndex:  0,
          totalFiles: 1,
          totalBytes: contentLength || totalBytes,
        })
      } else {
        // Fallback for environments where ReadableStream is not available.
        const text = await res.text()
        handleFilesReady([{ name: 'mock_iam_data.json', content: text }])
      }
    } catch (err) {
      setIngestion({
        status: 'error',
        progress: 0,
        message: '',
        errorDetail: err instanceof Error ? err.message : String(err),
      })
    }
  }, [handleFilesReady, setIngestion, setRawFileCount, streamFileToWorker])

  const handleReset = useCallback(() => {
    resetGraph()
  }, [resetGraph])

  // ---------------------------------------------------------------------------
  // Export handlers
  // Phase 6, Sprint 4: routes through Tauri IPC `save_file` command when
  // running inside the desktop shell; falls back to standard web Blob
  // download in browser mode.
  // ---------------------------------------------------------------------------

  const handleExportPNG = useCallback(async () => {
    const canvas = canvasRef.current?.querySelector('canvas')
    if (!canvas) return

    const dataUrl = canvas.toDataURL('image/png')

    if (window.__ACCESSGRAPH_DESKTOP__ && window.__TAURI__) {
      // ── Desktop path: Tauri native file picker ──────────────────
      // Converts the data URL to a plain base64 string and hands it to
      // the Rust `save_file` command which opens the OS save dialog.
      try {
        const base64 = dataUrl.split(',')[1] ?? ''
        const result = await window.__TAURI__.invoke<TauriSaveFileResult>('save_file', {
          payload: base64,
          filename: `accessgraph-${Date.now()}.png`,
          mime: 'image/png',
        })
        if (result.success) {
          console.info(`[ExportPNG] Saved to: ${result.savedPath}`)
        } else {
          console.warn('[ExportPNG] Save cancelled or failed:', result.error)
        }
      } catch (err) {
        console.error('[ExportPNG] Tauri IPC error:', err)
      }
    } else {
      // ── Web path: standard anchor download ──────────────────────
      const link = document.createElement('a')
      link.download = `accessgraph-${Date.now()}.png`
      link.href = dataUrl
      link.click()
    }
  }, [])

  const handleExportJSON = useCallback(async () => {
    const { graphData } = useGraphStore.getState()
    const jsonString = JSON.stringify(graphData, null, 2)

    if (window.__ACCESSGRAPH_DESKTOP__ && window.__TAURI__) {
      // ── Desktop path: Tauri native file picker ──────────────────
      try {
        const result = await window.__TAURI__.invoke<TauriSaveFileResult>('save_file', {
          payload: jsonString,
          filename: `accessgraph-${Date.now()}.json`,
          mime: 'application/json',
        })
        if (result.success) {
          console.info(`[ExportJSON] Saved to: ${result.savedPath}`)
        } else {
          console.warn('[ExportJSON] Save cancelled or failed:', result.error)
        }
      } catch (err) {
        console.error('[ExportJSON] Tauri IPC error:', err)
      }
    } else {
      // ── Web path: standard Blob download ────────────────────────
      const blob = new Blob([jsonString], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.download = `accessgraph-${Date.now()}.json`
      link.href = url
      link.click()
      URL.revokeObjectURL(url)
    }
  }, [])

  // ── Picker-specific adapter ──────────────────────────────────────────
  // GraphCanvas and UploadZone pass File[] (the streaming path).
  // This adapter has the exact `(files: File[]) => void` signature
  // required by those components, satisfying TypeScript's strict
  // function parameter contravariance without widening the prop types.
  const handleFilesFromPicker = useCallback((files: File[]) => {
    handleFilesReady(files)
  }, [handleFilesReady])

  return (
    <div className="app-layout">
      <TopBar
        onOpenUpload={() => setIsUploadOpen(true)}
        onReset={handleReset}
        onExportPNG={handleExportPNG}
        onExportJSON={handleExportJSON}
      />

      <div className="app-body">
        <Sidebar onOpenUpload={() => setIsUploadOpen(true)} />
        <div className="app-canvas-area relative flex flex-col h-full overflow-hidden">
          {/* Obsidian Void Switcher Tabs */}
          <div style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 10,
            display: 'flex',
            gap: 8,
            padding: 4,
            background: 'rgba(10, 15, 28, 0.75)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            border: '1px solid var(--border-default)',
            borderRadius: 'var(--radius-xl)',
            boxShadow: 'var(--shadow-md), 0 0 10px rgba(139, 92, 246, 0.1)',
          }}>
            <button
              id="view-tab-graph"
              onClick={() => setActiveView('graph')}
              className={`btn btn-sm ${activeView === 'graph' ? 'btn-violet' : 'btn-ghost'}`}
              style={{ borderRadius: 'var(--radius-lg)' }}
            >
              📊 Graph Topology
            </button>
            <button
              id="view-tab-compliance"
              onClick={() => setActiveView('compliance')}
              className={`btn btn-sm ${activeView === 'compliance' ? 'btn-violet' : 'btn-ghost'}`}
              style={{ borderRadius: 'var(--radius-lg)' }}
            >
              🛡️ Compliance Matrix
            </button>
          </div>

          {/* 3D Force Graph wrapper - must remain mounted to keep WebGL context and simulation state alive */}
          <div style={{ display: activeView === 'graph' ? 'block' : 'none', width: '100%', height: '100%', position: 'relative' }}>
            <GraphCanvas
              onOpenUpload={() => setIsUploadOpen(true)}
              onLoadDemo={handleLoadDemo}
              onFilesReady={handleFilesFromPicker}
              canvasRef={canvasRef}
            />
            <SimulationControlMatrix />
          </div>

          {/* Compliance Matrix Dashboard */}
          {activeView === 'compliance' && (
            <div className="flex-1 h-full overflow-hidden" style={{ zIndex: 1 }}>
              <ComplianceMatrixDashboard />
            </div>
          )}
        </div>
        <NodeInspector />
      </div>

      <StatusBar />

      {isUploadOpen && (
        <UploadZone
          onClose={() => setIsUploadOpen(false)}
          onFilesReady={handleFilesFromPicker}
        />
      )}
      <SpeedInsights />
    </div>
  )
}
