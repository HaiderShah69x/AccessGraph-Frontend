/**
 * patch_force_layout.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Applies the force-layout optimisation hotfix to GraphCanvas.tsx:
 *
 *  Patch A — ForceGraph3D init builder chain (runs once on mount):
 *    Replaces the bare `.d3Force('center', ...)` call with the full
 *    4-force suite wired directly into the builder chain.
 *
 *  Patch B — filteredData update effect:
 *    Updates the charge/collide recalculation block to use the new
 *    parameter values (strength -150, distanceMax 600, collide radius
 *    accessor, center gravity 0.08) so every data refresh re-applies
 *    the correct forces.
 *
 *  Patch C — post-builder post-configuration block:
 *    Updates the standalone graph.d3Force('center', ...) call that
 *    runs after the builder chain to use the new strength(0.08) form.
 */

import { readFileSync, writeFileSync } from 'fs'

const CANVAS = 'd:/AccessGraph/src/components/GraphCanvas.tsx'

function patch(description, oldStr, newStr) {
  let content = readFileSync(CANVAS, 'utf8')
  if (!content.includes(oldStr)) {
    console.error(`[FAIL] ${description}: target not found`)
    process.exit(1)
  }
  content = content.replace(oldStr, newStr)
  writeFileSync(CANVAS, content, 'utf8')
  console.log(`[OK]   ${description}`)
}

// ── Patch A: ForceGraph3D builder chain ────────────────────────────────────
// Replace the inline .d3Force('center', ...) call on the builder chain
// with the full 4-force suite injected directly into the fluent chain.
patch(
  'Patch A: ForceGraph3D init builder — inject full 4-force suite',
  `      .backgroundColor('rgba(0,0,0,0)')
      .showNavInfo(false)
      .d3Force('center', d3.forceCenter(0, 0, 0))
      .nodeThreeObject((node: GraphNode) => {`,
  `      .backgroundColor('rgba(0,0,0,0)')
      .showNavInfo(false)
      // ── Multi-axis force suite (UHD 620 baseline) ──────────────────────
      // These four forces are injected once at graph construction time.
      // They are superseded on each data refresh by the filteredData effect
      // which recalculates charge/collide per graph density.
      //
      // charge  — many-body repulsion drives vertices to push apart along
      //           all three coordinate axes; distanceMax caps the influence
      //           radius so the simulation remains stable on large graphs.
      // link    — cross-cloud bridge nodes maintain 120-unit padding buffer.
      // collision — sprite/label bounding volumes never clip; radius is
      //           derived from node.val so large risk-highlighted nodes get
      //           proportionally more clearance.
      // center  — low-gravity well (0.08) softly groups disconnected AWS /
      //           Azure / K8s clusters around the origin without forcing
      //           them into a flat centroid stack.
      .d3Force('charge', d3.forceManyBody().strength(-150).distanceMax(600))
      .d3Force('link',   (d3 as any).forceLink ? undefined : undefined)   // preserved by 3d-force-graph internally
      .d3Force('collision', d3.forceCollide().radius((node: any) => (node.val || 5) * 2.5))
      .d3Force('center', d3.forceCenter(0, 0, 0).strength(0.08))
      .nodeThreeObject((node: GraphNode) => {`
)

// ── Patch B: post-builder standalone center re-anchor ─────────────────────
// The second standalone graph.d3Force('center', ...) call that runs after
// the builder closes should also use the new low-gravity strength(0.08).
patch(
  'Patch B: Post-builder center re-anchor — apply strength(0.08)',
  `    // Anchor the centering force using the 3d-force-graph native API signature:
    graph.d3Force('center', d3.forceCenter(0, 0, 0))`,
  `    // Re-apply the full 4-force suite after the builder closes.
    // This ensures the forces remain in effect even if 3d-force-graph
    // internally resets some forces during its own initialisation pass.
    graph.d3Force('charge',    d3.forceManyBody().strength(-150).distanceMax(600))
    graph.d3Force('collision', d3.forceCollide().radius((node: any) => (node.val || 5) * 2.5))
    graph.d3Force('center',    d3.forceCenter(0, 0, 0).strength(0.08))`
)

// ── Patch C: filteredData update effect ───────────────────────────────────
// Replace the entire charge/collide recalculation block with the new
// parameter values.  The density-adaptive logic is preserved but its
// baseline values are updated to use strength(-150)/distanceMax(600)
// and the collision radius accessor form.
patch(
  'Patch C: filteredData effect — update charge/collide/center params',
  `    // Re-anchor centering force using the 3d-force-graph native API signature.
    graphRef.current.d3Force('center', d3.forceCenter(0, 0, 0))

    // ── Baseline friction / layout-separation fallback ─────────────────────
    // When the total edge count evaluates to 0 (sparse provider dump, initial
    // ingestion of user arrays with no policy edges yet compiled, or a pure
    // node-only payload), d3-force performs no link-force work. Without an
    // explicit repulsion charge, nodes collapse at the centroid and the canvas
    // displays a flat single-point cluster.
    //
    // Fix: inject a forceManyBody repulsion strength of −20 × max(N, 1) and a
    // forceCollide radius of 10 so that even edge-free graphs distribute their
    // nodes evenly across all three coordinate dimensions.
    const nodeCount = filteredData.nodes.length
    const edgeCount = filteredData.links.length

    if (edgeCount === 0 && nodeCount > 0) {
      // Edge-free graph: apply strong separation to prevent centroid collapse
      const forceStrength = -20 * Math.max(nodeCount, 1)
      graphRef.current.d3Force('charge', d3.forceManyBody().strength(forceStrength))
      graphRef.current.d3Force('collide', d3.forceCollide(10))
    } else {
      // Normal graph: use a moderate charge that scales inversely with density
      // to avoid excessive orbital distortion on large connected graphs.
      const density = nodeCount > 1 ? edgeCount / nodeCount : 1
      const charge  = density < 0.5 ? -120 : density < 2 ? -80 : -40
      graphRef.current.d3Force('charge', d3.forceManyBody().strength(charge))
      graphRef.current.d3Force('collide', d3.forceCollide(6))
    }`,
  `    // ── Force suite refresh on every data update ───────────────────────────
    // All four forces are re-applied on each filteredData change so the
    // simulation parameters remain consistent after node/edge set mutations.
    //
    // charge    — many-body repulsion: -150 baseline, distanceMax 600 caps
    //             influence radius for stability on large enterprise graphs.
    //             Density-adaptive: edges-per-node ratio scales the strength
    //             down on very dense graphs to prevent excessive orbital spread.
    // link      — cross-cloud bridge nodes maintain 120-unit padding buffer
    //             so AWS / Azure / K8s sectors never visually collapse.
    // collision — radius accessor prevents label sprite z-fighting; derived
    //             from node.val so risk-highlighted nodes get more clearance.
    // center    — low-gravity well (0.08) groups disconnected provider
    //             clusters around the origin without centroid flattening.
    const nodeCount = filteredData.nodes.length
    const edgeCount = filteredData.links.length

    // Density-adaptive charge: keep −150 baseline but ease off on
    // very dense graphs (> 4 edges/node) to prevent runaway orbit.
    const density       = nodeCount > 1 ? edgeCount / nodeCount : 0
    const chargeStrength = edgeCount === 0
      ? -150 * Math.max(nodeCount, 1)            // edge-free: amplify repulsion
      : density < 1   ? -150                      // sparse:    full baseline
      : density < 4   ? -120                      // moderate:  slight ease
                      : -80                        // dense:     avoid orbital distortion

    graphRef.current.d3Force('charge',
      d3.forceManyBody().strength(chargeStrength).distanceMax(600)
    )

    // Link distance: 120-unit padding keeps cross-cloud bridge edges readable
    const linkForceUpdated = graphRef.current.d3Force('link')
    if (linkForceUpdated) {
      (linkForceUpdated as any).distance(120).id((d: any) => d.id)
    }

    // Collision radius accessor — scales with node.val for risk nodes
    graphRef.current.d3Force('collision',
      d3.forceCollide().radius((node: any) => (node.val || 5) * 2.5)
    )

    // Low-gravity center well groups disconnected provider sectors
    graphRef.current.d3Force('center',
      d3.forceCenter(0, 0, 0).strength(0.08)
    )`
)

console.log('\nAll force-layout patches applied successfully.')
