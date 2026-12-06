import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { build } from 'vite'
import { seedFixture } from './seed'
import { repositoryRoot, startLocalRuntime } from './local-runtime.mjs'

const [playwrightModule, chromium, output] = process.argv.slice(2)
if (!playwrightModule || !chromium || !output) throw new Error('Provide Playwright module, Chromium executable, and task-scoped evidence directory.')
const root = `/private/tmp/hli-rf13-framing-${randomUUID()}`
const fixtureDist = join(repositoryRoot, 'dist/framing')
let runtime
try {
  await build({
    configFile: false, root: join(repositoryRoot, 'test/react-flow-migration/framing-browser'),
    base: '/framing/', build: { outDir: fixtureDist, emptyOutDir: true },
    resolve: { alias: {
      '@': join(repositoryRoot, 'src'),
      '@homelab-inventory/viewer-react/viewer.css': join(repositoryRoot, 'packages/viewer-react/src/viewer.css'),
      '@homelab-inventory/viewer-react': join(repositoryRoot, 'packages/viewer-react/src/index.ts'),
      '@homelab-inventory/viewer-model': join(repositoryRoot, 'packages/viewer-model/src/index.ts'),
      '@homelab-inventory/share-contract': join(repositoryRoot, 'packages/share-contract/src/index.ts'),
    } },
  })
  await mkdir(resolve(output), { recursive: true, mode: 0o700 })
  await seedFixture(root, 'small')
  runtime = await startLocalRuntime({ root, port: 8892 })
  await new Promise<void>((yes, no) => {
    const child = spawn('node', ['scripts/react-flow-migration/framing-check.mjs', runtime.origin,
      join(root, 'fixture-receipt.json'), resolve(playwrightModule), chromium, resolve(output)],
    { cwd: repositoryRoot, stdio: 'inherit' })
    child.once('error', no)
    child.once('exit', code => code === 0 ? yes() : no(new Error(`Framing browser failed (${code}).`)))
  })
} finally {
  try { await runtime?.stop() } finally {
    await rm(root, { recursive: true, force: true })
    await rm(fixtureDist, { recursive: true, force: true })
  }
}
