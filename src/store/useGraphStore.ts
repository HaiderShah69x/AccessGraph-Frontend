// ============================================================
// AccessGraph — Zustand Store
// Central state for graph data, selection, UI panels, workers
// ============================================================

import { create } from 'zustand'
import type { SimulationSnapshot } from '../types/simulation'
import { WorkerAction } from '../types/workerMessages'
import type { WorkerRequestMessage, IngestCloudTarget } from '../types/workerMessages'
import type { IdentityFinding } from '../types/compliance'

// ── Types ──────────────────────────────────────────────────

export type NodeType =
  | 'user'
  | 'role'
  | 'group'
  | 'policy'
  | 'resource'
  | 'service'
  | 'account'
  | 'unknown'
  | 'AZURE_PRINCIPAL'
  | 'AZURE_ROLE_ASSIGNMENT'
  | 'AZURE_SUBSCRIPTION'
  | 'K8S_SERVICE_ACCOUNT'
  | 'K8S_CLUSTER_ROLE'
  | 'K8S_POD'

export type CloudProvider = 'aws' | 'azure' | 'k8s'

export interface GraphNode {
  id: string
  label: string
  type: NodeType
  provider: CloudProvider
  arn?: string
  metadata: Record<string, unknown>
  riskLevel?: 'critical' | 'high' | 'medium' | 'low' | 'none'
  /** True when this node has been flagged as a confirmed breach point. */
  isBreached?: boolean
  x?: number; y?: number; z?: number
  fx?: number; fy?: number; fz?: number
  index?: number
}

export interface GraphEdge {
  source: string
  target: string
  label: string
  type: 'allow' | 'deny' | 'assume' | 'attach' | 'member' | 'trust'
  actions?: string[]
  conditions?: Record<string, string>
}

export interface GraphData {
  nodes: GraphNode[]
  links: GraphEdge[]
}

export type IngestionStatus = 'idle' | 'validating' | 'parsing' | 'building' | 'done' | 'error'

export interface IngestionState {
  status: IngestionStatus
  progress: number
  message: string
  nodeCount: number
  edgeCount: number
  errorDetail?: string
}

export interface FilterState {
  providers: Set<CloudProvider>
  nodeTypes: Set<NodeType>
  riskLevels: Set<string>
  searchQuery: string
  showOnlyPaths: boolean
}

export interface AppSettings {
  renderQuality: 'high' | 'balanced' | 'performance'
  showEdgeLabels: boolean
  showNodeLabels: boolean
  dagMode: 'none' | 'td' | 'lr' | 'radialout'
  colorByRisk: boolean
}

// ── Kimi's Structure of Arrays (SoA) backing store ─────────

export const MAX_ENTITIES = 2_000_000
export const MAX_EDGES = 4_000_000

export const entityBuffer = new ArrayBuffer(MAX_ENTITIES * 24) // 24 bytes per node
export const edgeBuffer = new ArrayBuffer(MAX_EDGES * 8)       // 8 bytes per edge

export const nodeX = new Float32Array(entityBuffer, 0, MAX_ENTITIES)
export const nodeY = new Float32Array(entityBuffer, MAX_ENTITIES * 4, MAX_ENTITIES)
export const nodeZ = new Float32Array(entityBuffer, MAX_ENTITIES * 8, MAX_ENTITIES)
export const nodeIdIndex = new Uint32Array(entityBuffer, MAX_ENTITIES * 12, MAX_ENTITIES)
export const nodeType = new Uint8Array(entityBuffer, MAX_ENTITIES * 16, MAX_ENTITIES)
export const nodeRisk = new Uint8Array(entityBuffer, MAX_ENTITIES * 17, MAX_ENTITIES)
export const nodeProvider = new Uint8Array(entityBuffer, MAX_ENTITIES * 18, MAX_ENTITIES)

export const edgeSources = new Uint32Array(edgeBuffer, 0, MAX_EDGES)
export const edgeTargets = new Uint32Array(edgeBuffer, MAX_EDGES * 4, MAX_EDGES)

// Contiguous EdgePool Compressed Sparse Row (CSR)
export const rowOffsets = new Uint32Array(MAX_ENTITIES + 1)
export const colIndices = new Uint32Array(MAX_EDGES)

// Enums for compact typed representation
export const nodeTypeEnumMap: Record<NodeType, number> = {
  unknown: 0, user: 1, role: 2, group: 3, policy: 4, resource: 5, service: 6, account: 7,
  AZURE_PRINCIPAL: 8, AZURE_ROLE_ASSIGNMENT: 9, AZURE_SUBSCRIPTION: 10,
  K8S_SERVICE_ACCOUNT: 11, K8S_CLUSTER_ROLE: 12, K8S_POD: 13
}
export const nodeTypeEnumRev: NodeType[] = [
  'unknown', 'user', 'role', 'group', 'policy', 'resource', 'service', 'account',
  'AZURE_PRINCIPAL', 'AZURE_ROLE_ASSIGNMENT', 'AZURE_SUBSCRIPTION',
  'K8S_SERVICE_ACCOUNT', 'K8S_CLUSTER_ROLE', 'K8S_POD'
]

export const nodeRiskEnumMap: Record<'critical' | 'high' | 'medium' | 'low' | 'none', number> = {
  none: 0, low: 1, medium: 2, high: 3, critical: 4
}
export const nodeRiskEnumRev: Array<'critical' | 'high' | 'medium' | 'low' | 'none'> = [
  'none', 'low', 'medium', 'high', 'critical'
]

export const nodeProviderEnumMap: Record<CloudProvider, number> = {
  aws: 1, azure: 2, k8s: 3
}
export const nodeProviderEnumRev: (CloudProvider | 'unknown')[] = [
  'unknown', 'aws', 'azure', 'k8s'
]

interface GraphStore {
  // Graph data
  graphData: GraphData
  complianceFindings: IdentityFinding[]
  hasData: boolean
  selectedNodeId: string | null
  highlightedNodeIds: Set<string>
  highlightedEdgeIds: Set<string>

  // Pathfinder state
  pathfinderSourceId: string | null
  pathfinderTargetId: string | null
  pathfinderPath: string[] | null
  findPath: ((sourceId: string, targetId: string) => void) | null

  // Ingestion
  ingestion: IngestionState
  rawFileCount: number
  parseWarnings: string[]

  // UI panels
  isSidebarOpen: boolean
  isInspectorOpen: boolean

  // Filters
  filters: FilterState

  // Settings
  settings: AppSettings

  // Stats
  stats: {
    totalNodes: number
    totalEdges: number
    criticalPaths: number
    riskBreakdown: Record<string, number>
    providerBreakdown: Record<string, number>
  }

  // Actions
  setGraphData: (data: GraphData) => void
  selectNode: (id: string | null) => void
  setHighlights: (nodeIds: Set<string>, edgeIds: Set<string>) => void
  setIngestion: (state: Partial<IngestionState>) => void
  setRawFileCount: (n: number) => void
  setParseWarnings: (warnings: string[]) => void
  toggleSidebar: () => void
  toggleInspector: () => void
  updateFilter: (filter: Partial<FilterState>) => void
  updateSettings: (s: Partial<AppSettings>) => void
  resetGraph: () => void
  setComplianceFindings: (findings: IdentityFinding[]) => void

  // Pathfinder Actions
  setPathfinderSource: (id: string | null) => void
  setPathfinderTarget: (id: string | null) => void
  setPathfinderPath: (path: string[] | null) => void
  clearPathfinder: () => void
  setFindPathFn: (fn: (sourceId: string, targetId: string) => void) => void

  // Render mode & Toast Notifications
  renderMode: 'WebGL' | '2D' | 'CPU'
  toasts: string[]
  setRenderMode: (mode: 'WebGL' | '2D' | 'CPU') => void
  addToast: (msg: string) => void
  clearToasts: () => void

  // Simulation State & Actions
  isSimulating: boolean
  currentStep: number
  compromisedNodes: Map<number, number>
  /**
   * Pre-computed per-step telemetry counters derived from `compromisedNodes`.
   * Written atomically by `setSimStepResult` so the UI always reads current values
   * without re-iterating the Map during React render.
   */
  simStats: {
    breachedCount:      number
    assumeRoleCount:    number
    tokenStealCount:    number
    policyMutateCount:  number
    hostCompromiseCount: number
  }
  postMessageFn: ((msg: any) => void) | null
  setPostMessageFn: (fn: (msg: any) => void) => void
  simInitialize: (seedNodeIndices: number[]) => void
  simStepForward: () => void
  simReset: () => void
  setSimStepResult: (updatedStates: { nodeIndex: number; vectorMask: number; parentHopIndex: number }[]) => void
  setSimulationSeedNode: (nodeIndex: number) => void

  // Time-Travel Snapshot Ledger
  historicalSnapshots: SimulationSnapshot[]
  commitSnapshot: (label: string) => void
  loadSnapshot: (index: number) => void

  // Active worker lifecycle management
  /**
   * Live handle to the currently active parserWorker thread.
   * null when no ingestion is in progress or after forceTerminateEngine().
   */
  activeWorker: Worker | null

  /**
   * Mounts the active worker thread handle into Zustand state immediately
   * after instantiation so forceTerminateEngine() can kill it by reference.
   */
  registerWorker: (worker: Worker) => void

  /**
   * Fault-isolation kill switch.
   * Explicitly terminates the background execution loop, reclaims the worker
   * thread, clears the activeWorker reference, and resets all SoA tracking
   * arrays and uploadProgress to a clean baseline state.
   */
  forceTerminateEngine: () => void

  // Headless Ingestion Broker (Phase 6, Sprint 1)
  /**
   * Dispatch a raw JSON string payload to the background parser worker
   * via the typed WorkerAction protocol. The action is routed through
   * the existing `postMessageFn` broker registered by App on mount.
   *
   * @param rawJson  - Serialized JSON string to ingest.
   * @param cloud    - The cloud provider context for parser routing.
   */
  triggerHeadlessIngest: (rawJson: string, cloud: IngestCloudTarget) => void
}

// ── Default state ──────────────────────────────────────────

const defaultFilters: FilterState = {
  providers: new Set<CloudProvider>(['aws', 'azure', 'k8s']),
  nodeTypes: new Set<NodeType>([
    'user', 'role', 'group', 'policy', 'resource', 'service', 'account', 'unknown',
    'AZURE_PRINCIPAL', 'AZURE_ROLE_ASSIGNMENT', 'AZURE_SUBSCRIPTION',
    'K8S_SERVICE_ACCOUNT', 'K8S_CLUSTER_ROLE', 'K8S_POD'
  ]),
  riskLevels: new Set(['critical', 'high', 'medium', 'low', 'none']),
  searchQuery: '',
  showOnlyPaths: false,
}

const defaultIngestion: IngestionState = {
  status: 'idle',
  progress: 0,
  message: '',
  nodeCount: 0,
  edgeCount: 0,
}

const defaultSettings: AppSettings = {
  renderQuality: 'balanced',
  showEdgeLabels: false,
  showNodeLabels: true,
  dagMode: 'none',
  colorByRisk: true,
}

// Mapping pools
export const nodeIdTable: string[] = []
export const nodeIdMap = new Map<string, number>()

// ── Store ──────────────────────────────────────────────────

export const useGraphStore = create<GraphStore>((set, get) => ({
  graphData: { nodes: [], links: [] },
  complianceFindings: [],
  hasData: false,
  selectedNodeId: null,
  highlightedNodeIds: new Set(),
  highlightedEdgeIds: new Set(),

  pathfinderSourceId: null,
  pathfinderTargetId: null,
  pathfinderPath: null,
  findPath: null,

  isSimulating: false,
  currentStep: 0,
  compromisedNodes: new Map(),
  simStats: {
    breachedCount:       0,
    assumeRoleCount:     0,
    tokenStealCount:     0,
    policyMutateCount:   0,
    hostCompromiseCount: 0,
  },
  postMessageFn: null,
  historicalSnapshots: [],

  ingestion: defaultIngestion,
  rawFileCount: 0,
  parseWarnings: [],
  isSidebarOpen: true,
  isInspectorOpen: false,
  filters: defaultFilters,
  settings: defaultSettings,
  stats: {
    totalNodes: 0,
    totalEdges: 0,
    criticalPaths: 0,
    riskBreakdown: {},
    providerBreakdown: {},
  },

  activeWorker: null,

  renderMode: 'WebGL',
  toasts: [],
  setRenderMode: (mode) => set({ renderMode: mode }),
  addToast: (msg) => set((s) => ({ toasts: [...s.toasts, msg] })),
  clearToasts: () => set({ toasts: [] }),

  setGraphData: (data) => set((state) => {
    // Zero-GC ArrayBuffer mapping & building
    const nodeCount = Math.min(data.nodes.length, MAX_ENTITIES)
    const edgeCount = Math.min(data.links.length, MAX_EDGES)

    nodeIdMap.clear()
    nodeIdTable.length = 0

    // Populate SoA Nodes
    for (let i = 0; i < nodeCount; i++) {
      const node = data.nodes[i]
      nodeIdMap.set(node.id, i)
      nodeIdTable.push(node.id)

      nodeX[i] = node.x ?? 0
      nodeY[i] = node.y ?? 0
      nodeZ[i] = node.z ?? 0
      nodeIdIndex[i] = i
      nodeType[i] = nodeTypeEnumMap[node.type] ?? 0
      nodeRisk[i] = nodeRiskEnumMap[node.riskLevel ?? 'none'] ?? 0
      nodeProvider[i] = nodeProviderEnumMap[node.provider] ?? 0
    }

    // Populate Out-of-bounds Nodes if links reference unregistered IDs
    let virtualNodeCount = nodeCount
    const getOrAddVirtual = (id: string): number => {
      let idx = nodeIdMap.get(id)
      if (idx === undefined) {
        if (virtualNodeCount < MAX_ENTITIES) {
          idx = virtualNodeCount++
          nodeIdMap.set(id, idx)
          nodeIdTable.push(id)
          nodeX[idx] = 0; nodeY[idx] = 0; nodeZ[idx] = 0
          nodeIdIndex[idx] = idx
          nodeType[idx] = 0; nodeRisk[idx] = 0; nodeProvider[idx] = 0
        } else {
          idx = 0 // fail-safe fallback
        }
      }
      return idx
    }

    // Populate SoA Edges
    for (let i = 0; i < edgeCount; i++) {
      const edge = data.links[i]
      const srcId = typeof edge.source === 'string' ? edge.source : (edge.source as any).id
      const tgtId = typeof edge.target === 'string' ? edge.target : (edge.target as any).id

      edgeSources[i] = getOrAddVirtual(srcId)
      edgeTargets[i] = getOrAddVirtual(tgtId)
    }

    // ── Build CSR Index Adjacency (EdgePool) ─────────────────
    const degrees = new Uint32Array(virtualNodeCount)
    for (let i = 0; i < edgeCount; i++) {
      const src = edgeSources[i]
      if (src < virtualNodeCount) {
        degrees[src]++
      }
    }

    rowOffsets[0] = 0
    for (let i = 0; i < virtualNodeCount; i++) {
      rowOffsets[i + 1] = rowOffsets[i] + degrees[i]
    }
    rowOffsets.fill(rowOffsets[virtualNodeCount], virtualNodeCount)

    const currentOffset = new Uint32Array(rowOffsets)
    for (let i = 0; i < edgeCount; i++) {
      const src = edgeSources[i]
      const tgt = edgeTargets[i]
      if (src < virtualNodeCount) {
        const destIdx = currentOffset[src]++
        colIndices[destIdx] = tgt
      }
    }

    return {
      graphData: data,
      hasData: data.nodes.length > 0 || state.rawFileCount > 0,
      stats: {
        totalNodes: data.nodes.length,
        totalEdges: data.links.length,
        criticalPaths: data.nodes.filter(n => n.riskLevel === 'critical').length,
        riskBreakdown: data.nodes.reduce((acc, n) => {
          const r = n.riskLevel ?? 'none'
          acc[r] = (acc[r] ?? 0) + 1
          return acc
        }, {} as Record<string, number>),
        providerBreakdown: data.nodes.reduce((acc, n) => {
          acc[n.provider] = (acc[n.provider] ?? 0) + 1
          return acc
        }, {} as Record<string, number>),
      },
      isInspectorOpen: state.isInspectorOpen,
    }
  }),

  selectNode: (id) => set({ selectedNodeId: id, isInspectorOpen: id !== null }),

  setHighlights: (nodeIds, edgeIds) => set({
    highlightedNodeIds: nodeIds,
    highlightedEdgeIds: edgeIds,
  }),

  setIngestion: (partial) => set((s) => ({
    ingestion: { ...s.ingestion, ...partial },
  })),

  setRawFileCount: (n) => set({ rawFileCount: n }),
  setParseWarnings: (warnings) => set({ parseWarnings: warnings }),

  toggleSidebar: () => set((s) => ({ isSidebarOpen: !s.isSidebarOpen })),
  toggleInspector: () => set((s) => ({ isInspectorOpen: !s.isInspectorOpen })),

  updateFilter: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
  updateSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),
  setComplianceFindings: (findings) => set({ complianceFindings: findings }),

  registerWorker: (worker: Worker) => set({ activeWorker: worker }),

  forceTerminateEngine: () => {
    const { activeWorker } = get()
    if (activeWorker) {
      try {
        activeWorker.terminate()
        console.info('[ForceTerminate] Parser worker thread terminated.')
      } catch (err) {
        console.warn('[ForceTerminate] Worker terminate error:', err)
      }
    }

    // Zero out all SoA tracking arrays to reclaim their memory slots
    nodeX.fill(0); nodeY.fill(0); nodeZ.fill(0)
    nodeIdIndex.fill(0); nodeType.fill(0); nodeRisk.fill(0); nodeProvider.fill(0)
    edgeSources.fill(0); edgeTargets.fill(0)
    rowOffsets.fill(0); colIndices.fill(0)
    nodeIdMap.clear()
    nodeIdTable.length = 0

    set({
      activeWorker: null,
      postMessageFn: null,
      ingestion: { ...defaultIngestion, status: 'idle', progress: 0 },
      rawFileCount: 0,
      parseWarnings: [],
    })
  },

  resetGraph: () => {
    // Clear typed backing arrays & map tables
    nodeX.fill(0); nodeY.fill(0); nodeZ.fill(0)
    nodeIdIndex.fill(0); nodeType.fill(0); nodeRisk.fill(0); nodeProvider.fill(0)
    edgeSources.fill(0); edgeTargets.fill(0)
    rowOffsets.fill(0); colIndices.fill(0)
    nodeIdMap.clear()
    nodeIdTable.length = 0

    set({
      graphData: { nodes: [], links: [] },
      hasData: false,
      selectedNodeId: null,
      highlightedNodeIds: new Set(),
      highlightedEdgeIds: new Set(),
      pathfinderSourceId: null,
      pathfinderTargetId: null,
      pathfinderPath: null,
      ingestion: defaultIngestion,
      rawFileCount: 0,
      parseWarnings: [],
      isInspectorOpen: false,
      stats: { totalNodes: 0, totalEdges: 0, criticalPaths: 0, riskBreakdown: {}, providerBreakdown: {} },
      isSimulating: false,
      currentStep: 0,
      compromisedNodes: new Map(),
      historicalSnapshots: [],
      complianceFindings: [],
      renderMode: 'WebGL',
      toasts: [],
      activeWorker: null,
      simStats: {
        breachedCount:       0,
        assumeRoleCount:     0,
        tokenStealCount:     0,
        policyMutateCount:   0,
        hostCompromiseCount: 0,
      },
    })
  },

  // Pathfinder Actions
  setPathfinderSource: (id) => set({ pathfinderSourceId: id, pathfinderPath: null }),
  setPathfinderTarget: (id) => set({ pathfinderTargetId: id, pathfinderPath: null }),
  setPathfinderPath: (path) => set({ pathfinderPath: path }),
  clearPathfinder: () => set({ pathfinderSourceId: null, pathfinderTargetId: null, pathfinderPath: null }),
  setFindPathFn: (fn) => set({ findPath: fn }),

  // Headless Ingestion Broker (Phase 6, Sprint 1)
  triggerHeadlessIngest: (rawJson: string, cloud: IngestCloudTarget): void => {
    const { postMessageFn } = get()

    if (!postMessageFn) {
      // Worker hasn't been registered yet (e.g. called before App mounts).
      // Emit a clear warning rather than silently dropping the payload.
      console.warn(
        '[HeadlessIngest] triggerHeadlessIngest called before the worker postMessageFn was registered. ' +
        'Ensure App has mounted and setPostMessageFn has been called.',
      )
      return
    }

    const request: WorkerRequestMessage = {
      action:      WorkerAction.INGEST_RAW_PAYLOAD,
      payload:     rawJson,
      targetCloud: cloud,
    }

    console.info(
      `[HeadlessIngest] Dispatching ${WorkerAction.INGEST_RAW_PAYLOAD} → worker (cloud: ${cloud}, ` +
      `payload: ${rawJson.length.toLocaleString()} chars)`,
    )

    postMessageFn(request)
  },

  // Simulation Actions
  setPostMessageFn: (fn) => set({ postMessageFn: fn }),
  simInitialize: (seedNodeIndices) => {
    const { postMessageFn } = get()
    if (postMessageFn) {
      postMessageFn({ type: 'SIM_INITIALIZE', seedNodeIndices })
      set({
        isSimulating: true,
        currentStep: 0,
        compromisedNodes: new Map(),
      })
    }
  },
  simStepForward: () => {
    const { postMessageFn } = get()
    if (postMessageFn) {
      postMessageFn({ type: 'SIM_STEP_FORWARD' })
    }
  },
  simReset: () => {
    const { postMessageFn } = get()
    if (postMessageFn) {
      postMessageFn({ type: 'SIM_RESET' })
    }
    set({
      isSimulating: false,
      currentStep: 0,
      compromisedNodes: new Map(),
      simStats: {
        breachedCount:       0,
        assumeRoleCount:     0,
        tokenStealCount:     0,
        policyMutateCount:   0,
        hostCompromiseCount: 0,
      },
    })
  },
  setSimStepResult: (updatedStates) => set((state) => {
    // Rebuild the compromised-node map from the worker's cumulative updatedStates
    const compromised = new Map<number, number>()
    for (let i = 0; i < updatedStates.length; i++) {
      const u = updatedStates[i]
      compromised.set(u.nodeIndex, u.vectorMask)
    }

    // Derive all telemetry counters in a single pass so the UI panel
    // reads pre-computed values instead of re-iterating during render.
    let assumeRoleCount    = 0
    let tokenStealCount    = 0
    let policyMutateCount  = 0
    let hostCompromiseCount = 0
    compromised.forEach((mask) => {
      if (mask & (1 << 0)) assumeRoleCount++
      if (mask & (1 << 1)) tokenStealCount++
      if (mask & (1 << 2)) policyMutateCount++
      if (mask & (1 << 3)) hostCompromiseCount++
    })

    return {
      compromisedNodes: compromised,
      currentStep: state.currentStep + 1,
      simStats: {
        breachedCount:       compromised.size,
        assumeRoleCount,
        tokenStealCount,
        policyMutateCount,
        hostCompromiseCount,
      },
    }
  }),
  setSimulationSeedNode: (nodeIndex) => {
    const { postMessageFn } = get()
    if (postMessageFn) {
      postMessageFn({ type: 'SIM_INITIALIZE', seedNodeIndices: [nodeIndex] })
      set({
        isSimulating: true,
        currentStep: 0,
        compromisedNodes: new Map(),
        simStats: {
          breachedCount:       0,
          assumeRoleCount:     0,
          tokenStealCount:     0,
          policyMutateCount:   0,
          hostCompromiseCount: 0,
        },
      })
    }
  },
  commitSnapshot: (label) => {
    const { graphData, compromisedNodes, currentStep, historicalSnapshots } = get()
    const nodesCopy = JSON.parse(JSON.stringify(graphData.nodes))
    const linksCopy = JSON.parse(JSON.stringify(graphData.links))
    const newSnapshot: SimulationSnapshot = {
      label,
      timestamp: new Date().toISOString(),
      nodes: nodesCopy,
      links: linksCopy,
      compromisedNodes: Array.from(compromisedNodes.entries()),
      currentStep
    }
    set({
      historicalSnapshots: [...historicalSnapshots, newSnapshot]
    })
  },
  loadSnapshot: (index) => {
    const { historicalSnapshots, setGraphData, postMessageFn } = get()
    const snapshot = historicalSnapshots[index]
    if (!snapshot) return

    const compromised = new Map<number, number>(snapshot.compromisedNodes)

    if (postMessageFn) {
      postMessageFn({ type: 'SIM_RESET' })
      const seedIndices = Array.from(compromised.keys())
      if (seedIndices.length > 0) {
        postMessageFn({ type: 'SIM_INITIALIZE', seedNodeIndices: seedIndices })
      }
    }

    setGraphData({
      nodes: snapshot.nodes,
      links: snapshot.links
    })

    set({
      compromisedNodes: compromised,
      currentStep: snapshot.currentStep,
      isSimulating: snapshot.currentStep > 0
    })
  },
}))
