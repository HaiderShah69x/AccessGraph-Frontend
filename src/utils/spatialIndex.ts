// ============================================================
// AccessGraph — Flat Quadtree Viewport Spatial Index
// Sprint 5 | View Culling & WebGL2 rendering optimizations
// ============================================================

// Static pre-allocated size thresholds to prevent runtime GC overhead
const MAX_ENTITIES = 2_000_000
const MAX_CELLS = 1_000_000

export class Quadtree {
  // Pre-allocated flat array structures representing the quadtree cells:
  // Each cell has 4 children. For cell c, children are at indices c * 4 + [0..3]
  private cellChild = new Int32Array(MAX_CELLS * 4)
  // For cell c, bounds are stored as [minX, minY, maxX, maxY] at indices c * 4 + [0..3]
  private cellBounds = new Float32Array(MAX_CELLS * 4)
  // For cell c, stores the head index in the points linked list, or -1
  private cellNodeHead = new Int32Array(MAX_CELLS)

  // Points arrays containing node position mappings:
  private pointX = new Float32Array(MAX_ENTITIES)
  private pointY = new Float32Array(MAX_ENTITIES)
  private pointNodeIdx = new Uint32Array(MAX_ENTITIES)
  private nextPoint = new Int32Array(MAX_ENTITIES)

  private cellCount = 0
  private activePointsCount = 0

  // Pre-allocated query result arrays to guarantee zero-allocation queries
  private queryResult = new Uint32Array(MAX_ENTITIES)
  private queryCount = 0

  /**
   * Rebuild the flat Quadtree with the current coordinates of the nodes.
   *
   * @param nodes       - Raw nodes list from the force-graph layout.
   * @param nodeIndices - Map mapping node ID to its 32-bit index.
   */
  public build(
    nodes: readonly { id: string; x?: number; y?: number }[],
    nodeIndices: Map<string, number>
  ): void {
    this.cellCount = 0
    this.activePointsCount = 0

    const count = nodes.length
    if (count === 0) return

    // Limit elements to pre-allocated buffers
    const pointLimit = Math.min(count, MAX_ENTITIES)

    // Compute bounding box
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (let i = 0; i < pointLimit; i++) {
      const n = nodes[i]
      const x = n.x ?? 0
      const y = n.y ?? 0
      const idx = nodeIndices.get(n.id) ?? i

      this.pointX[i] = x
      this.pointY[i] = y
      this.pointNodeIdx[i] = idx
      this.nextPoint[i] = -1

      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }

    this.activePointsCount = pointLimit

    // If limits are coincident, add fallback padding to allow division
    if (minX === maxX) { minX -= 1; maxX += 1 }
    if (minY === maxY) { minY -= 1; maxY += 1 }

    // Initialise root cell
    this.cellCount = 1
    this.cellNodeHead[0] = -1
    this.cellChild[0] = -1
    this.cellChild[1] = -1
    this.cellChild[2] = -1
    this.cellChild[3] = -1

    this.cellBounds[0] = minX
    this.cellBounds[1] = minY
    this.cellBounds[2] = maxX
    this.cellBounds[3] = maxY

    // Recursively insert points
    for (let i = 0; i < pointLimit; i++) {
      this.insert(0, i)
    }
  }

  /**
   * Query the Quadtree for nodes located within the 2D bounding viewport.
   * Returns a pre-allocated subarray view containing the visible node indices.
   */
  public queryViewport(minX: number, minY: number, maxX: number, maxY: number): Uint32Array {
    this.queryCount = 0
    if (this.cellCount === 0) {
      return this.queryResult.subarray(0, 0)
    }

    this.queryCell(0, minX, minY, maxX, maxY)
    return this.queryResult.subarray(0, this.queryCount)
  }

  private insert(cellIdx: number, pointIdx: number): void {
    const minX = this.cellBounds[cellIdx * 4]
    const minY = this.cellBounds[cellIdx * 4 + 1]
    const maxX = this.cellBounds[cellIdx * 4 + 2]
    const maxY = this.cellBounds[cellIdx * 4 + 3]

    // If cell is not a leaf, pass to child
    if (this.cellChild[cellIdx * 4] !== -1) {
      const child = this.getChildIndex(cellIdx, pointIdx)
      this.insert(child, pointIdx)
      return
    }

    // Leaf cell - evaluate points count
    let count = 0
    let curr = this.cellNodeHead[cellIdx]
    while (curr !== -1) {
      count++
      curr = this.nextPoint[curr]
    }

    const MAX_POINTS_PER_CELL = 8
    // Subdivision safety check: do not subdivide tiny geometry cells
    if (count < MAX_POINTS_PER_CELL || (maxX - minX) < 0.1) {
      this.nextPoint[pointIdx] = this.cellNodeHead[cellIdx]
      this.cellNodeHead[cellIdx] = pointIdx
      return
    }

    // Split cell and relocate nodes
    this.split(cellIdx)

    let p = this.cellNodeHead[cellIdx]
    this.cellNodeHead[cellIdx] = -1
    while (p !== -1) {
      const next = this.nextPoint[p]
      const child = this.getChildIndex(cellIdx, p)
      this.insert(child, p)
      p = next
    }

    const child = this.getChildIndex(cellIdx, pointIdx)
    this.insert(child, pointIdx)
  }

  private split(cellIdx: number): void {
    // If we exceed MAX_CELLS, fail-safe block to avoid array out of bounds
    if (this.cellCount + 4 > MAX_CELLS) return

    const minX = this.cellBounds[cellIdx * 4]
    const minY = this.cellBounds[cellIdx * 4 + 1]
    const maxX = this.cellBounds[cellIdx * 4 + 2]
    const maxY = this.cellBounds[cellIdx * 4 + 3]

    const midX = (minX + maxX) * 0.5
    const midY = (minY + maxY) * 0.5

    const c1 = this.cellCount++
    const c2 = this.cellCount++
    const c3 = this.cellCount++
    const c4 = this.cellCount++

    // Set bounds for children:
    // Child 0: top-left
    this.cellBounds[c1 * 4] = minX
    this.cellBounds[c1 * 4 + 1] = minY
    this.cellBounds[c1 * 4 + 2] = midX
    this.cellBounds[c1 * 4 + 3] = midY

    // Child 1: top-right
    this.cellBounds[c2 * 4] = midX
    this.cellBounds[c2 * 4 + 1] = minY
    this.cellBounds[c2 * 4 + 2] = maxX
    this.cellBounds[c2 * 4 + 3] = midY

    // Child 2: bottom-left
    this.cellBounds[c3 * 4] = minX
    this.cellBounds[c3 * 4 + 1] = midY
    this.cellBounds[c3 * 4 + 2] = midX
    this.cellBounds[c3 * 4 + 3] = maxY

    // Child 3: bottom-right
    this.cellBounds[c4 * 4] = midX
    this.cellBounds[c4 * 4 + 1] = midY
    this.cellBounds[c4 * 4 + 2] = maxX
    this.cellBounds[c4 * 4 + 3] = maxY

    // Reset children heads and children pointers
    for (const c of [c1, c2, c3, c4]) {
      this.cellNodeHead[c] = -1
      this.cellChild[c * 4] = -1
      this.cellChild[c * 4 + 1] = -1
      this.cellChild[c * 4 + 2] = -1
      this.cellChild[c * 4 + 3] = -1
    }

    this.cellChild[cellIdx * 4] = c1
    this.cellChild[cellIdx * 4 + 1] = c2
    this.cellChild[cellIdx * 4 + 2] = c3
    this.cellChild[cellIdx * 4 + 3] = c4
  }

  private getChildIndex(cellIdx: number, pointIdx: number): number {
    const minX = this.cellBounds[cellIdx * 4]
    const minY = this.cellBounds[cellIdx * 4 + 1]
    const maxX = this.cellBounds[cellIdx * 4 + 2]
    const maxY = this.cellBounds[cellIdx * 4 + 3]

    const midX = (minX + maxX) * 0.5
    const midY = (minY + maxY) * 0.5

    const px = this.pointX[pointIdx]
    const py = this.pointY[pointIdx]

    const c1 = this.cellChild[cellIdx * 4]
    const c2 = this.cellChild[cellIdx * 4 + 1]
    const c3 = this.cellChild[cellIdx * 4 + 2]
    const c4 = this.cellChild[cellIdx * 4 + 3]

    if (px <= midX) {
      return py <= midY ? c1 : c3
    } else {
      return py <= midY ? c2 : c4
    }
  }

  private queryCell(
    cellIdx: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number
  ): void {
    const cMinX = this.cellBounds[cellIdx * 4]
    const cMinY = this.cellBounds[cellIdx * 4 + 1]
    const cMaxX = this.cellBounds[cellIdx * 4 + 2]
    const cMaxY = this.cellBounds[cellIdx * 4 + 3]

    // Fast reject of non-overlapping cells
    if (cMinX > maxX || cMaxX < minX || cMinY > maxY || cMaxY < minY) {
      return
    }

    // Leaf node: extract points
    if (this.cellChild[cellIdx * 4] === -1) {
      let curr = this.cellNodeHead[cellIdx]
      while (curr !== -1) {
        const px = this.pointX[curr]
        const py = this.pointY[curr]
        if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
          if (this.queryCount < MAX_ENTITIES) {
            this.queryResult[this.queryCount++] = this.pointNodeIdx[curr]
          }
        }
        curr = this.nextPoint[curr]
      }
      return
    }

    // Internal node: query child subquads
    this.queryCell(this.cellChild[cellIdx * 4], minX, minY, maxX, maxY)
    this.queryCell(this.cellChild[cellIdx * 4 + 1], minX, minY, maxX, maxY)
    this.queryCell(this.cellChild[cellIdx * 4 + 2], minX, minY, maxX, maxY)
    this.queryCell(this.cellChild[cellIdx * 4 + 3], minX, minY, maxX, maxY)
  }
}
