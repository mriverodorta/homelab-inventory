import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'

// Supply a disposable installation of the exact baseline package, never a production dependency.
const packageRoot = resolve(process.argv[2])
const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'))
assert.equal(manifest.name, '@xyflow/react')
assert.equal(manifest.version, '12.12.1')
const requireBaseline = createRequire(resolve(packageRoot, 'package.json'))
const systemRoot = resolve(requireBaseline.resolve('@xyflow/system'), '../../..')
const system = JSON.parse(await readFile(resolve(systemRoot, 'package.json'), 'utf8'))
assert.equal(system.version, '0.0.84')
const sourceSha256 = createHash('sha256').update(await readFile(resolve(systemRoot, 'dist/esm/index.mjs'))).digest('hex')
const { getViewportForBounds } = await import(pathToFileURL(resolve(packageRoot, 'dist/esm/index.mjs')))
const scenes = {
  square: { x: -40, y: 20, width: 800, height: 800 },
  wide: { x: 100, y: -60, width: 1800, height: 240 },
  tall: { x: -50, y: 80, width: 240, height: 1800 },
  empty: { x: 0, y: 0, width: 0, height: 0 },
  single: { x: 160, y: 120, width: 280, height: 180 },
  'zoom-clamped': { x: -200, y: -100, width: 24000, height: 18000 },
}
const modes = {
  initial: 0.1,
  all: { top: '12%', right: '6%', bottom: '12%', left: '30%' },
  viewer: 0.14,
}
const cases = []
for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const [scene, bounds] of Object.entries(scenes)) {
    for (const [mode, padding] of Object.entries(modes)) {
      // fitView returns without modifying the viewport when there are no nodes.
      const expected = scene === 'empty' ? { x: 0, y: 0, zoom: 1 }
        : getViewportForBounds(bounds, width, height, 0.1, 2, padding)
      cases.push({ scene, mode, bounds, width, height, minZoom: 0.1, maxZoom: 2, padding, expected })
    }
  }
}
await writeFile(new URL('../../test/react-flow-migration/framing-v12.json', import.meta.url),
  JSON.stringify({ package: '@xyflow/react', version: manifest.version, systemVersion: system.version, systemSourceSha256: sourceSha256, cases }, null, 2) + '\n')
