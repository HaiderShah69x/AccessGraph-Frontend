// ============================================================
// AccessGraph — Flat-Heap Dijkstra Pathfinder
// Sprint 4 | Zero-allocation Dijkstra Pathfinder
// ============================================================

import type { IntraDomainCSR, CrossDomainCSR } from '../types/simulation'
import type { InternalNode } from '../types/simulation'

// Pre-allocation sizes matching the backing store capacity
const MAX_ENTITIES = 2_000_000

// Pre-allocated arrays for Dijkstra state to eliminate GC overhead
const distance = new Uint32Array(MAX_ENTITIES)
const parent = new Int32Array(MAX_ENTITIES)
const visited = new Uint8Array(MAX_ENTITIES)

// Pre-allocated flat Binary Min-Heap operating directly over the Uint32Array structure.
// heap[pos] stores the nodeIndex
const heap = new Uint32Array(MAX_ENTITIES)
// nodeToHeapPos[nodeIdx] stores the position of a node in the heap, or -1 if not in heap
const nodeToHeapPos = new Int32Array(MAX_ENTITIES)
let heapSize = 0

// References to the active graph state
let registeredNodes: InternalNode[] = []
let registeredCsrAWS: IntraDomainCSR | null = null
let registeredCsrAzure: IntraDomainCSR | null = null
let registeredCsrK8s: IntraDomainCSR | null = null
let registeredCsrCross: CrossDomainCSR | null = null
let registeredStateBuffer: Uint32Array | null = null

/**
 * Register the current worker-side graph and simulation state.
 * This is called whenever the graph topology or simulation state buffer changes.
 */
export function registerGraphState(
  nodes: InternalNode[],
  aws: IntraDomainCSR,
  azure: IntraDomainCSR,
  k8s: IntraDomainCSR,
  cross: CrossDomainCSR,
  stateBuffer: Uint32Array
): void {
  registeredNodes = nodes
  registeredCsrAWS = aws
  registeredCsrAzure = azure
  registeredCsrK8s = k8s
  registeredCsrCross = cross
  registeredStateBuffer = stateBuffer
}

/**
 * Sift-up heap helper to restore min-heap property.
 */
function siftUp(pos: number): void {
  const nodeIdx = heap[pos]
  const dist = distance[nodeIdx]

  while (pos > 0) {
    const parentPos = (pos - 1) >> 1
    const parentNode = heap[parentPos]

    if (distance[parentNode] <= dist) break

    heap[pos] = parentNode
    nodeToHeapPos[parentNode] = pos
    pos = parentPos
  }

  heap[pos] = nodeIdx
  nodeToHeapPos[nodeIdx] = pos
}

/**
 * Sift-down heap helper to restore min-heap property.
 */
function siftDown(pos: number): void {
  const nodeIdx = heap[pos]
  const dist = distance[nodeIdx]
  const halfSize = heapSize >> 1

  while (pos < halfSize) {
    let leftChildPos = (pos << 1) + 1
    const rightChildPos = leftChildPos + 1
    let bestChildNode = heap[leftChildPos]

    if (rightChildPos < heapSize) {
      const rightChildNode = heap[rightChildPos]
      if (distance[rightChildNode] < distance[bestChildNode]) {
        leftChildPos = rightChildPos
        bestChildNode = rightChildNode
      }
    }

    if (dist <= distance[bestChildNode]) break

    heap[pos] = bestChildNode
    nodeToHeapPos[bestChildNode] = pos
    pos = leftChildPos
  }

  heap[pos] = nodeIdx
  nodeToHeapPos[nodeIdx] = pos
}

/**
 * Insert a node index into the min-heap.
 */
function heapInsert(nodeIdx: number): void {
  const pos = heapSize
  heap[pos] = nodeIdx
  nodeToHeapPos[nodeIdx] = pos
  heapSize++
  siftUp(pos)
}

/**
 * Extract and return the node with the minimum distance.
 */
function heapPop(): number {
  if (heapSize === 0) return -1
  const minNode = heap[0]
  nodeToHeapPos[minNode] = -1

  heapSize--
  if (heapSize > 0) {
    const lastNode = heap[heapSize]
    heap[0] = lastNode
    nodeToHeapPos[lastNode] = 0
    siftDown(0)
  }
  return minNode
}

/**
 * Relaxes the edge u -> v and updates the pathfinder distance and heap representation.
 */
function relax(u: number, v: number, isCross: boolean, jumpType: number): void {
  let baseWeight = 100
  if (isCross) {
    if (jumpType === 255) {
      baseWeight = 5000
    } else {
      baseWeight = 1000 + jumpType
    }
  }

  let weight = baseWeight
  if (registeredStateBuffer) {
    const mask = registeredStateBuffer[v]
    if (mask !== 0) {
      let bits = 0
      let temp = mask
      while (temp > 0) {
        if (temp & 1) bits++
        temp >>>= 1
      }
      weight -= bits * 20
    }
  }
  if (weight < 1) {
    weight = 1
  }

  const newDist = distance[u] + weight
  if (newDist < distance[v]) {
    distance[v] = newDist
    parent[v] = u

    const heapPos = nodeToHeapPos[v]
    if (heapPos !== -1) {
      siftUp(heapPos)
    } else {
      heapInsert(v)
    }
  }
}

/**
 * Compute the weighted shortest path between sourceIdx and targetIdx using Dijkstra's algorithm.
 * Operates purely over pre-allocated Uint32Array structures to guarantee zero-GC executions.
 */
export function computeWeightedShortestPath(sourceIdx: number, targetIdx: number): Uint32Array {
  if (registeredNodes.length === 0) {
    return new Uint32Array(0)
  }

  const nodeCount = registeredNodes.length
  if (sourceIdx < 0 || sourceIdx >= nodeCount || targetIdx < 0 || targetIdx >= nodeCount) {
    return new Uint32Array(0)
  }

  // 1. Reset state arrays only up to active nodeCount (fast path)
  for (let i = 0; i < nodeCount; i++) {
    distance[i] = 0xFFFFFFFF
    parent[i] = -1
    visited[i] = 0
    nodeToHeapPos[i] = -1
  }
  heapSize = 0

  // 2. Initialise source
  distance[sourceIdx] = 0
  heapInsert(sourceIdx)

  let found = false

  // 3. Dijkstra loop
  while (heapSize > 0) {
    const u = heapPop()
    if (u === -1) break

    if (u === targetIdx) {
      found = true
      break
    }

    visited[u] = 1
    const uDist = distance[u]
    if (uDist === 0xFFFFFFFF) break

    const node = registeredNodes[u]
    const provider = node.provider

    // Traverse: A. Same-cloud intra-domain edges
    if (provider === 'aws' && registeredCsrAWS) {
      const ro = registeredCsrAWS.rowPtr
      const ci = registeredCsrAWS.colIdx
      const start = ro[u]
      const end = ro[u + 1]
      for (let j = start; j < end; j++) {
        const v = ci[j]
        if (visited[v] === 0) {
          relax(u, v, false, 0)
        }
      }
    } else if (provider === 'azure' && registeredCsrAzure) {
      const ro = registeredCsrAzure.rowPtr
      const ci = registeredCsrAzure.colIdx
      const start = ro[u]
      const end = ro[u + 1]
      for (let j = start; j < end; j++) {
        const v = ci[j]
        if (visited[v] === 0) {
          relax(u, v, false, 0)
        }
      }
    } else if (provider === 'k8s' && registeredCsrK8s) {
      const ro = registeredCsrK8s.rowPtr
      const ci = registeredCsrK8s.colIdx
      const start = ro[u]
      const end = ro[u + 1]
      for (let j = start; j < end; j++) {
        const v = ci[j]
        if (visited[v] === 0) {
          relax(u, v, false, 0)
        }
      }
    }

    // Traverse: B. Cross-cloud federation edges
    if (registeredCsrCross) {
      const ro = registeredCsrCross.rowPtr
      const ci = registeredCsrCross.colIdx
      const dj = registeredCsrCross.domainJump
      const start = ro[u]
      const end = ro[u + 1]
      for (let j = start; j < end; j++) {
        const v = ci[j]
        if (visited[v] === 0) {
          const jumpType = dj[j]
          relax(u, v, true, jumpType)
        }
      }
    }
  }

  if (!found || distance[targetIdx] === 0xFFFFFFFF) {
    return new Uint32Array(0)
  }

  // 4. Reconstruct path without allocating temporary pointer objects
  let pathSize = 0
  let curr = targetIdx
  while (curr !== -1) {
    pathSize++
    curr = parent[curr]
  }

  const path = new Uint32Array(pathSize)
  curr = targetIdx
  for (let i = pathSize - 1; i >= 0; i--) {
    path[i] = curr
    curr = parent[curr]
  }

  return path
}
