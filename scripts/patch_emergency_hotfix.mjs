/**
 * patch_emergency_hotfix.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Updates ManyBody force registration in GraphCanvas.tsx to use 'distanceMax' in manyBody check.
 */

import { readFileSync, writeFileSync } from 'fs'

const CANVAS = 'd:/AccessGraph/src/components/GraphCanvas.tsx'
let content = readFileSync(CANVAS, 'utf8')

const old1 = `      .d3Force('charge', (() => {
        const manyBody = d3.forceManyBody().strength(-150);
        if (typeof (manyBody as any).distanceMax === 'function') {
          (manyBody as any).distanceMax(600);
        }
        return manyBody;
      })())`

const new1 = `      .d3Force('charge', (() => {
        const manyBody = d3.forceManyBody().strength(-150);
        if ('distanceMax' in manyBody) {
          (manyBody as any).distanceMax(600);
        }
        return manyBody;
      })())`

const old2 = `    const initManyBody = d3.forceManyBody().strength(-150);
    if (typeof (initManyBody as any).distanceMax === 'function') {
      (initManyBody as any).distanceMax(600);
    }`

const new2 = `    const initManyBody = d3.forceManyBody().strength(-150);
    if ('distanceMax' in initManyBody) {
      (initManyBody as any).distanceMax(600);
    }`

const old3 = `    const updateManyBody = d3.forceManyBody().strength(chargeStrength);
    if (typeof (updateManyBody as any).distanceMax === 'function') {
      (updateManyBody as any).distanceMax(600);
    }`

const new3 = `    const updateManyBody = d3.forceManyBody().strength(chargeStrength);
    if ('distanceMax' in updateManyBody) {
      (updateManyBody as any).distanceMax(600);
    }`

if (content.includes(old1)) content = content.replace(old1, new1);
if (content.includes(old2)) content = content.replace(old2, new2);
if (content.includes(old3)) content = content.replace(old3, new3);

writeFileSync(CANVAS, content, 'utf8');
console.log('Successfully applied emergency hotfix patch.');
