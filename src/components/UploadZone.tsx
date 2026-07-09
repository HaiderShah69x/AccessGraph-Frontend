// ============================================================
// AccessGraph — UploadZone Component
// Drag & drop + file picker with pre-flight validation UI
// ============================================================
import React, { useCallback, useRef, useState } from 'react'
import { useGraphStore } from '../store/useGraphStore'

interface UploadZoneProps {
  onClose: () => void
  onFilesReady: (files: File[]) => void
}

const MAX_FILE_SIZE_MB = 100
const MAX_FILES = 20

const CloudIcon = () => (
  <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>
  </svg>
)

const CheckIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12"/>
  </svg>
)

const XIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
  </svg>
)

const FileIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/>
  </svg>
)

interface FileInfo {
  name: string
  size: number
  valid: boolean
  error?: string
  /** The raw File object — stored instead of a full content string to avoid
   *  the main-thread heap allocation. Streaming is handled by App.tsx. */
  file: File
}

export const UploadZone: React.FC<UploadZoneProps> = ({ onClose, onFilesReady }) => {
  const [isDragging, setIsDragging] = useState(false)
  const [files, setFiles] = useState<FileInfo[]>([])
  const [isReading, setIsReading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const readFiles = useCallback(async (fileList: File[]) => {
    setIsReading(true)
    const results: FileInfo[] = []

    for (const file of fileList.slice(0, MAX_FILES)) {
      const sizeMB = file.size / 1024 / 1024
      if (sizeMB > MAX_FILE_SIZE_MB) {
        results.push({ name: file.name, size: file.size, valid: false, error: `File too large (${sizeMB.toFixed(1)} MB > ${MAX_FILE_SIZE_MB} MB limit)`, file })
        continue
      }
      if (!file.name.match(/\.(json|tfstate)$/i)) {
        results.push({ name: file.name, size: file.size, valid: false, error: 'Only .json and .tfstate files supported', file })
        continue
      }
      // Valid — store the File reference; content will be streamed by App.tsx.
      results.push({ name: file.name, size: file.size, valid: true, file })
    }

    setFiles(results)
    setIsReading(false)
  }, [])

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const dropped = Array.from(e.dataTransfer.files)
    readFiles(dropped)
  }, [readFiles])

  const onInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files ?? [])
    readFiles(selected)
  }, [readFiles])

  const validFiles = files.filter(f => f.valid)
  const canAnalyze = validFiles.length > 0

  const handleAnalyze = () => {
    // Pass the raw File objects — App.tsx will stream them as transferable
    // ArrayBuffer chunks to avoid a full-string main-thread allocation.
    onFilesReady(validFiles.map(f => f.file))
    onClose()
  }

  return (
    <div id="upload-overlay" style={{
      position: 'fixed', inset: 0, zIndex: 500,
      background: 'rgba(5, 8, 17, 0.85)',
      backdropFilter: 'blur(8px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      animation: 'fadeIn 200ms ease',
    }} onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="glass-elevated" style={{
        borderRadius: 'var(--radius-xl)',
        width: 560,
        maxHeight: '80vh',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 24px 80px rgba(0,0,0,0.7), 0 0 0 1px var(--border-default)',
        animation: 'slideRight 250ms ease',
      }}>
        {/* Header */}
        <div className="flex items-center justify-between" style={{ padding: '20px 24px', borderBottom: '1px solid var(--border-subtle)' }}>
          <div>
            <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Load IAM Data</h2>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              All processing happens locally in your browser — no data leaves your machine.
            </p>
          </div>
          <button id="upload-close" className="btn btn-ghost btn-icon" onClick={onClose}><XIcon /></button>
        </div>

        {/* Drop zone */}
        <div style={{ padding: '20px 24px', flex: 1, overflowY: 'auto' }}>
          <div
            id="upload-dropzone"
            onDrop={onDrop}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
            onDragLeave={() => setIsDragging(false)}
            onClick={() => inputRef.current?.click()}
            style={{
              border: `2px dashed ${isDragging ? 'var(--cyan)' : 'var(--border-default)'}`,
              borderRadius: 'var(--radius-lg)',
              padding: '32px 24px',
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'all 200ms ease',
              background: isDragging ? 'rgba(34,211,238,0.05)' : 'transparent',
              boxShadow: isDragging ? '0 0 24px rgba(34,211,238,0.12) inset' : 'none',
            }}
          >
            <div style={{ color: isDragging ? 'var(--cyan)' : 'var(--text-muted)', marginBottom: 12 }}>
              <CloudIcon />
            </div>
            <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
              Drop files here or click to browse
            </p>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              .json — IAM auth details, policy docs&nbsp;&nbsp;·&nbsp;&nbsp;.tfstate — Terraform state
            </p>
            <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
              Up to {MAX_FILES} files · {MAX_FILE_SIZE_MB} MB each
            </p>
            <input
              ref={inputRef}
              type="file"
              id="upload-file-input"
              multiple
              accept=".json,.tfstate"
              style={{ display: 'none' }}
              onChange={onInputChange}
            />
          </div>

          {/* Supported formats info */}
          <div className="flex gap-2" style={{ marginTop: 12, flexWrap: 'wrap' }}>
            {['IAM Auth Details', 'IAM Policy Doc', 'Terraform .tfstate'].map(f => (
              <span key={f} className="badge badge-cyan">{f}</span>
            ))}
          </div>

          {/* File list */}
          {isReading && (
            <div className="flex items-center gap-2" style={{ marginTop: 16 }}>
              <div className="spinner" />
              <span className="text-secondary text-sm">Reading files…</span>
            </div>
          )}

          {files.length > 0 && !isReading && (
            <div style={{ marginTop: 16 }}>
              <div className="section-label" style={{ marginBottom: 8 }}>
                {validFiles.length}/{files.length} files ready
              </div>
              <div className="flex flex-col gap-2">
                {files.map((f, i) => (
                  <div key={i} className="flex items-center gap-3" style={{
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-md)',
                    background: f.valid ? 'rgba(16,185,129,0.05)' : 'rgba(244,63,94,0.05)',
                    border: `1px solid ${f.valid ? 'rgba(16,185,129,0.15)' : 'rgba(244,63,94,0.15)'}`,
                  }}>
                    <div style={{ color: f.valid ? 'var(--emerald)' : 'var(--rose)' }}>
                      {f.valid ? <CheckIcon /> : <XIcon />}
                    </div>
                    <div style={{ color: 'var(--text-muted)' }}><FileIcon /></div>
                    <div className="flex-1 truncate">
                      <span style={{ fontSize: 12, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{f.name}</span>
                      {f.error && <span style={{ fontSize: 11, color: 'var(--rose)', marginLeft: 8 }}>{f.error}</span>}
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                      {(f.size / 1024).toFixed(0)} KB
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Security notice */}
          <div style={{
            marginTop: 16, padding: '10px 14px',
            background: 'rgba(34,211,238,0.04)',
            border: '1px solid rgba(34,211,238,0.1)',
            borderRadius: 'var(--radius-md)',
          }}>
            <p style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              🔒 <strong style={{ color: 'var(--text-secondary)' }}>Zero-exfiltration guarantee:</strong> All parsing and analysis runs inside your browser using Web Workers.
              No network requests are made. Your IAM data never touches a server.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between" style={{ padding: '16px 24px', borderTop: '1px solid var(--border-subtle)' }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {canAnalyze ? `${validFiles.length} file${validFiles.length > 1 ? 's' : ''} ready to analyze` : 'No valid files selected'}
          </span>
          <div className="flex gap-2">
            <button id="upload-cancel" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
            <button
              id="upload-analyze"
              className="btn btn-primary btn-sm"
              disabled={!canAnalyze}
              onClick={handleAnalyze}
              style={{ opacity: canAnalyze ? 1 : 0.4, cursor: canAnalyze ? 'pointer' : 'not-allowed' }}
            >
              Analyze Graph →
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
