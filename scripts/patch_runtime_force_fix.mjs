/**
 * patch_runtime_force_fix.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Applies runtime exception fix for d3Force charge and collision setup in GraphCanvas.tsx:
 *
 *  1. Safe ManyBody instantiation with distanceMax guard.
 *  2. Standard numeric primitive d3.forceCollide(25) for collision force.
 */

import { readFileSync, writeFileSync } from 'fs'

const CANVAS = 'd:/AccessGraph/src/components/GraphCanvas.tsx'

let content = readFileSync(CANVAS, 'utf8')

// Add helper function or replace force blocks cleanly
const oldBuilderSetup = `      .d3Force('charge', d3.forceManyBody().strength(-150).distanceMax(600))
      .d3Force('link',   (d3 as any).forceLink ? undefined : undefined)   // preserved by 3d-force-graph internally
      .d3Force('collision', d3.forceCollide().radius((node: any) => (node.val || 5) * 2.5))
      .d3Force('center', d3.forceCenter(0, 0, 0).strength(0.08))`

const newBuilderSetup = `      .d3Force('charge', (() => {
        const manyBody = d3.forceManyBody().strength(-150);
        if (typeof (manyBody as any).distanceMax === 'function') {
          (manyBody as any).distanceMax(600);
        }
        return manyBody;
      })())
      .d3Force('link',   (d3 as any).forceLink ? undefined : undefined)
      .d3Force('collision', d3.forceCollide(25))
      .d3Force('center', d3.forceCenter(0, 0, 0).strength(0.08))`

if (content.includes(oldBuilderSetup)) {
  content = content.replace(oldBuilderSetup, newBuilderSetup)
  console.log('[OK] Patched builder chain setup')
} else {
  console.error('[WARN] oldBuilderSetup match failed')
}

const oldPostBuilderSetup = `    graph.d3Force('charge',    d3.forceManyBody().strength(-150).distanceMax(600))
    graph.d3Force('collision', d3.forceCollide().radius((node: any) => (node.val || 5) * 2.5))
    graph.d3Force('center',    d3.forceCenter(0, 0, 0).strength(0.08))`

const newPostBuilderSetup = `    const initManyBody = d3.forceManyBody().strength(-150);
    if (typeof (initManyBody as any).distanceMax === 'function') {
      (initManyBody as any).distanceMax(600);
    }
    graph.d3Force('charge',    initManyBody)
    graph.d3Force('collision', d3.forceCollide(25))
    graph.d3Force('center',    d3.forceCenter(0, 0, 0).strength(0.08))`

if (content.includes(oldPostBuilderSetup)) {
  content = content.replace(oldPostBuilderSetup, newPostBuilderSetup)
  console.log('[OK] Patched post-builder setup')
} else {
  console.error('[WARN] oldPostBuilderSetup match failed')
}

const oldEffectSetup = `    const density       = nodeCount > 1 ? edgeCount / nodeCount : 0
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
    )`

const newEffectSetup = `    const density       = nodeCount > 1 ? edgeCount / nodeCount : 0
    const chargeStrength = edgeCount === 0
      ? -150 * Math.max(nodeCount, 1)            // edge-free: amplify repulsion
      : density < 1   ? -150                      // sparse:    full baseline
      : density < 4   ? -120                      // moderate:  slight ease
                      : -80                        // dense:     avoid orbital distortion

    const updateManyBody = d3.forceManyBody().strength(chargeStrength);
    if (typeof (updateManyBody as any).distanceMax === 'function') {
      (updateManyBody as any).distanceMax(600);
    }
    graphRef.current.d3Force('charge', updateManyBody)

    // Link distance: 120-unit padding keeps cross-cloud bridge edges readable
    const linkForceUpdated = graphRef.current.d3Force('link')
    if (linkForceUpdated) {
      (linkForceUpdated as any).distance(120).id((d: any) => d.id)
    }

    // Collision radius using standard numeric primitive
    graphRef.current.d3Force('collision', d3.forceCollide(25))`

if (content.includes(oldEffectSetup)) {
  content = content.replace(oldEffectSetup, newEffectSetup)
  console.log('[OK] Patched effect setup')
} else {
  console.error('[WARN] oldEffectSetup match failed')
}

writeFileSync(CANVAS, content, 'utf8')
console.log('Done patching runtime force fix.')
