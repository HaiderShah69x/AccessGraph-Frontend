// ============================================================
// AccessGraph — Hardware Profiler & Adaptive Render Manager
// TC-SKIN-003 | Adaptive Render Tier System
// ============================================================

export const RENDER_FPS_TIER3 = 15
export const RENDER_FRAME_INTERVAL_TIER3 = 1000 / RENDER_FPS_TIER3 // ~66.67ms

export type RenderTier = 1 | 2 | 3

export interface HardwareProfile {
  deviceMemoryGB: number
  maxTextureSize: number
  hardwareConcurrency: number
  isWebGLAvailable: boolean
}

export interface RenderTierConfig {
  tier: RenderTier
  label: string
  maxFPS: number
  frameInterval: number
  useWebGL: boolean
  useCPUCanvas: boolean
  useDOMLabels: boolean
}

export const TIER_CONFIGS: Record<RenderTier, RenderTierConfig> = {
  1: {
    tier: 1,
    label: 'Tier 1 — Full WebGL (Three.js)',
    maxFPS: 60,
    frameInterval: 1000 / 60,
    useWebGL: true,
    useCPUCanvas: false,
    useDOMLabels: false,
  },
  2: {
    tier: 2,
    label: 'Tier 2 — Degraded WebGL (Instanced, 30 FPS)',
    maxFPS: 30,
    frameInterval: 1000 / 30,
    useWebGL: true,
    useCPUCanvas: false,
    useDOMLabels: true,
  },
  3: {
    tier: 3,
    label: 'Tier 3 — CPU Canvas Fallback (15 FPS)',
    maxFPS: RENDER_FPS_TIER3,
    frameInterval: RENDER_FRAME_INTERVAL_TIER3,
    useWebGL: false,
    useCPUCanvas: true,
    useDOMLabels: true,
  },
}

// ── Hardware Profiler ─────────────────────────────────────────

export class HardwareProfiler {
  private _profile: HardwareProfile

  constructor(overrides?: Partial<HardwareProfile>) {
    const nav = typeof navigator !== 'undefined' ? navigator : null

    const rawMemory = (nav as any)?.deviceMemory ?? 8
    const rawConcurrency = nav?.hardwareConcurrency ?? 4

    let maxTextureSize = 16384
    try {
      if (typeof document !== 'undefined') {
        const testCanvas = document.createElement('canvas')
        const testGl = testCanvas.getContext('webgl') || testCanvas.getContext('experimental-webgl')
        if (testGl) {
          maxTextureSize = (testGl as WebGLRenderingContext).getParameter(
            (testGl as WebGLRenderingContext).MAX_TEXTURE_SIZE
          )
        }
      }
    } catch {}

    this._profile = {
      deviceMemoryGB: rawMemory,
      maxTextureSize,
      hardwareConcurrency: rawConcurrency,
      isWebGLAvailable: maxTextureSize > 4096,
      ...overrides,
    }
  }

  public get profile(): Readonly<HardwareProfile> {
    return this._profile
  }

  /**
   * Evaluate and return the recommended RenderTier based on hardware constraints.
   *
   * Tier 3 (CPU Fallback) is activated when:
   *   - deviceMemory < 4 GB, OR
   *   - MAX_TEXTURE_SIZE <= 2048 (degraded or software-only WebGL), OR
   *   - WebGL is unavailable
   *
   * Tier 2 (Degraded WebGL) is activated when:
   *   - deviceMemory < 8 GB, OR
   *   - MAX_TEXTURE_SIZE <= 8192
   *
   * Tier 1 (Full WebGL) otherwise.
   */
  public evaluate(): RenderTier {
    const { deviceMemoryGB, maxTextureSize, isWebGLAvailable } = this._profile

    if (!isWebGLAvailable || deviceMemoryGB < 4 || maxTextureSize <= 2048) {
      return 3
    }

    if (deviceMemoryGB < 8 || maxTextureSize <= 8192) {
      return 2
    }

    return 1
  }
}

// ── Adaptive Render Manager ───────────────────────────────────

export interface NodeCoordinate {
  id: string
  x: number
  y: number
  visible: boolean
}

export interface DOMLabel {
  id: string
  text: string
  x: number
  y: number
  isVisible: boolean
}

export class AdaptiveRenderManager {
  private _tier: RenderTier
  private _config: RenderTierConfig
  private _domLabels: Map<string, DOMLabel> = new Map()
  private _lastFrameTime = 0
  private _framesRendered = 0
  private _frameTimings: number[] = []

  constructor(tier: RenderTier) {
    this._tier = tier
    this._config = TIER_CONFIGS[tier]
  }

  public get tier(): RenderTier { return this._tier }
  public get config(): RenderTierConfig { return this._config }
  public get framesRendered(): number { return this._framesRendered }
  public get frameTimings(): number[] { return this._frameTimings }

  /**
   * Returns true if enough time has elapsed since the last frame
   * to satisfy the tier's FPS throttle constraint.
   */
  public shouldRenderFrame(now: number): boolean {
    if (this._lastFrameTime === 0) return true
    const elapsed = now - this._lastFrameTime
    return elapsed >= (this._config.frameInterval - 0.1)
  }

  /**
   * Records a frame render event at the given timestamp.
   * Returns the actual frame interval since the previous frame.
   */
  public recordFrame(now: number): number {
    const interval = now - this._lastFrameTime
    this._frameTimings.push(interval)
    this._lastFrameTime = now
    this._framesRendered++
    return interval
  }

  /**
   * Tier 3 CPU Canvas frame render simulation over a set of node coordinates.
   * Processes the full node pool without invoking WebGL.
   * Frame calculation is throttled to the 15 FPS frame interval.
   *
   * @returns number of nodes processed in this frame
   */
  public renderTier3Frame(
    now: number,
    nodes: NodeCoordinate[],
    ctx: {
      clearRect: (x: number, y: number, w: number, h: number) => void
      arc: (x: number, y: number, r: number, sa: number, ea: number) => void
      beginPath: () => void
      fill: () => void
    },
    width: number,
    height: number
  ): number {
    if (!this.shouldRenderFrame(now)) return 0

    this.recordFrame(now)
    ctx.clearRect(0, 0, width, height)

    const cx = width / 2
    const cy = height / 2

    let drawnCount = 0
    for (const node of nodes) {
      ctx.beginPath()
      ctx.arc(node.x + cx, node.y + cy, 4, 0, 2 * Math.PI)
      ctx.fill()
      drawnCount++
    }

    return drawnCount
  }

  /**
   * DOM Label Overlay Management.
   * In Tier 3, all text labels are offloaded from the canvas text context
   * into hidden DOM visibility switches for maximum blitting efficiency.
   *
   * @returns number of DOM labels updated
   */
  public updateDOMLabels(nodes: NodeCoordinate[]): number {
    if (!this._config.useDOMLabels) return 0

    let updatedCount = 0
    for (const node of nodes) {
      const existing = this._domLabels.get(node.id)
      const label: DOMLabel = {
        id: node.id,
        text: node.id,
        x: node.x,
        y: node.y,
        isVisible: node.visible,
      }

      if (
        !existing ||
        existing.x !== label.x ||
        existing.y !== label.y ||
        existing.isVisible !== label.isVisible
      ) {
        this._domLabels.set(node.id, label)
        updatedCount++
      }
    }

    return updatedCount
  }

  public getDOMLabels(): DOMLabel[] {
    return Array.from(this._domLabels.values())
  }

  public getActiveDOMLabels(): DOMLabel[] {
    return Array.from(this._domLabels.values()).filter(l => l.isVisible)
  }
}
