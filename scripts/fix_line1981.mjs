import { readFileSync, writeFileSync } from 'fs'
const path = 'd:/AccessGraph/src/workers/parserWorker.ts'
const lines = readFileSync(path, 'utf8').split('\n')
// Line 1981 (0-indexed: 1980) is corrupted — replace it with correct template literal
if (lines[1980].includes('stableId = metaName')) {
  lines[1980] = '      const stableId = metaName ? `k8s-${nsName}-${metaName}` : id'
  writeFileSync(path, lines.join('\n'), 'utf8')
  console.log('Fixed line 1981:', lines[1980])
} else {
  console.error('Expected line not found:', lines[1980])
  process.exit(1)
}
