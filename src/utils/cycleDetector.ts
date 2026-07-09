// ============================================================
// AccessGraph — Circular Trust & Cycle Detection Engine
// ============================================================

export interface CycleNode {
  id: string
  label: string
  type: string
  provider: string
  x?: number
  y?: number
  z?: number
}

export interface CycleEdge {
  source: string
  target: string
  type: string
  constraintBitmask?: number
}

export const FEDERATION_CYCLE_MASK = 1 << 4 // 16

/**
 * Detects circular OIDC/IRSA cross-cloud trust federation cycles
 * using Tarjan's Strongly Connected Components (SCC) algorithm.
 * Identifies cycle components, generates warnings, and applies constraint bitmasks.
 */
export function detectFederationCycles(nodes: CycleNode[], edges: CycleEdge[]): {
  hasCycles: boolean
  cycles: string[][]
  warnings: string[]
} {
  const warnings: string[] = []
  const cycles: string[][] = []

  // Map to build graph adjacency list
  const adj = new Map<string, string[]>()
  for (const n of nodes) {
    adj.set(n.id, [])
  }
  for (const e of edges) {
    const list = adj.get(e.source)
    if (list) {
      list.push(e.target)
    }
  }

  // Tarjan's SCC variables
  let index = 0
  const indices = new Map<string, number>()
  const lowlinks = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()

  function strongConnect(u: string) {
    indices.set(u, index)
    lowlinks.set(u, index)
    index++
    stack.push(u)
    onStack.add(u)

    const neighbors = adj.get(u) || []
    for (const v of neighbors) {
      if (!indices.has(v)) {
        strongConnect(v)
        lowlinks.set(u, Math.min(lowlinks.get(u)!, lowlinks.get(v)!))
      } else if (onStack.has(v)) {
        lowlinks.set(u, Math.min(lowlinks.get(u)!, indices.get(v)!))
      }
    }

    if (lowlinks.get(u) === indices.get(u)) {
      const scc: string[] = []
      let w: string
      do {
        w = stack.pop()!
        onStack.delete(w)
        scc.push(w)
      } while (w !== u)

      // Cycle found if component size is greater than 1
      if (scc.length > 1) {
        cycles.push(scc)
      }
    }
  }

  for (const n of nodes) {
    if (!indices.has(n.id)) {
      strongConnect(n.id)
    }
  }

  let hasCycles = false
  if (cycles.length > 0) {
    hasCycles = true
    for (const cycle of cycles) {
      // Reverse the array to get original traversal order representation
      const orderedCycle = [...cycle].reverse()
      const cycleStr = orderedCycle.join(' -> ') + ' -> ' + orderedCycle[0]
      warnings.push(`[FEDERATION_CYCLE] Circular trust relationship detected: ${cycleStr}`)

      // Mark cycle edges in the graph with a constraint bitmask to isolate
      const cycleSet = new Set(cycle)
      for (const e of edges) {
        if (cycleSet.has(e.source) && cycleSet.has(e.target)) {
          e.constraintBitmask = (e.constraintBitmask || 0) | FEDERATION_CYCLE_MASK
        }
      }
    }
  }

  return { hasCycles, cycles, warnings }
}

/**
 * Force-directed layout physics simulation stepper with cycle mitigation.
 * Prevents infinite force accumulation and coordinates corruption (NaN)
 * on cyclic nodes by damping spring forces.
 */
export function runLayoutSimulation(
  nodes: CycleNode[],
  edges: CycleEdge[],
  maxIters = 3000
): { itersRun: number; isStable: boolean } {
  // Step 1: Detect cycles and set the constraint bitmask on cyclic edges
  detectFederationCycles(nodes, edges)

  // Step 2: Initialize node coordinates
  for (const n of nodes) {
    if (n.x === undefined || isNaN(n.x)) n.x = Math.random() * 100
    if (n.y === undefined || isNaN(n.y)) n.y = Math.random() * 100
    if (n.z === undefined || isNaN(n.z)) n.z = Math.random() * 100
  }

  let isStable = false
  let itersRun = 0

  // Physics simulation loop
  for (let iter = 0; iter < maxIters; iter++) {
    itersRun++
    let maxForce = 0

    // Pre-allocate force accumulators
    const fx = new Map<string, number>()
    const fy = new Map<string, number>()
    const fz = new Map<string, number>()
    for (const n of nodes) {
      fx.set(n.id, 0)
      fy.set(n.id, 0)
      fz.set(n.id, 0)
    }

    // 1. Repulsion forces between all node pairs
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const u = nodes[i]
        const v = nodes[j]
        const dx = u.x! - v.x!
        const dy = u.y! - v.y!
        const dz = u.z! - v.z!
        const distSq = dx * dx + dy * dy + dz * dz + 0.1
        const dist = Math.sqrt(distSq)
        const force = 5.0 / distSq // Coulomb-like repulsion force

        fx.set(u.id, fx.get(u.id)! + (dx / dist) * force)
        fy.set(u.id, fy.get(u.id)! + (dy / dist) * force)
        fz.set(u.id, fz.get(u.id)! + (dz / dist) * force)

        fx.set(v.id, fx.get(v.id)! - (dx / dist) * force)
        fy.set(v.id, fy.get(v.id)! - (dy / dist) * force)
        fz.set(v.id, fz.get(v.id)! - (dz / dist) * force)
      }
    }

    // 2. Attraction spring forces along edges
    for (const e of edges) {
      const u = nodes.find(n => n.id === e.source)
      const v = nodes.find(n => n.id === e.target)
      if (!u || !v) continue

      const dx = u.x! - v.x!
      const dy = u.y! - v.y!
      const dz = u.z! - v.z!
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.1

      // If it is a cyclic edge, damp the force to prevent infinite accumulation
      const isCyclic = (e.constraintBitmask ?? 0) & FEDERATION_CYCLE_MASK
      const forceFactor = isCyclic ? 0.02 : 0.4
      const force = dist * forceFactor // Hooke's law spring attraction force

      fx.set(u.id, fx.get(u.id)! - (dx / dist) * force)
      fy.set(u.id, fy.get(u.id)! - (dy / dist) * force)
      fz.set(u.id, fz.get(u.id)! - (dz / dist) * force)

      fx.set(v.id, fx.get(v.id)! + (dx / dist) * force)
      fy.set(v.id, fy.get(v.id)! + (dy / dist) * force)
      fz.set(v.id, fz.get(v.id)! + (dz / dist) * force)
    }

    // 3. Apply forces to update node coordinates
    for (const n of nodes) {
      const forceX = fx.get(n.id)!
      const forceY = fy.get(n.id)!
      const forceZ = fz.get(n.id)!
      const fDist = Math.sqrt(forceX * forceX + forceY * forceY + forceZ * forceZ)
      maxForce = Math.max(maxForce, fDist)

      // Move nodes
      n.x! += forceX * 0.05
      n.y! += forceY * 0.05
      n.z! += forceZ * 0.05

      // Security validation check: prevent NaN values or infinite accumulations
      if (isNaN(n.x!) || !isFinite(n.x!)) n.x = Math.random() * 10
      if (isNaN(n.y!) || !isFinite(n.y!)) n.y = Math.random() * 10
      if (isNaN(n.z!) || !isFinite(n.z!)) n.z = Math.random() * 10
    }

    // Stopping criteria: equilibrium reached
    if (maxForce < 0.02) {
      isStable = true
      break
    }
  }

  return { itersRun, isStable }
}
