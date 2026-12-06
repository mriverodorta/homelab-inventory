import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { seedFixture } from './seed'
import { repositoryRoot, startLocalRuntime } from './local-runtime.mjs'

const [playwrightModule, chromium, output, widthArgument] = process.argv.slice(2)
if (!playwrightModule || !chromium || !output) throw new Error('Provide Playwright module, Chromium executable, and task-scoped evidence directory.')
const widths = widthArgument ? [Number(widthArgument)] : [1440, 390]
if (widths.some(width => ![1440, 390].includes(width))) throw new Error('Interaction viewport must be 1440 or 390.')
const failures: unknown[] = []
await mkdir(resolve(output), { recursive: true, mode: 0o700 })
for (const width of widths) {
  const root = `/private/tmp/hli-rf13-interaction-${randomUUID()}`
  let runtime
  try {
    await seedFixture(root, 'interaction')
    runtime = await startLocalRuntime({ root, port: 8892 })
    await new Promise<void>((yes, no) => {
      const child = spawn('node', ['scripts/react-flow-migration/interaction-check.mjs', runtime.origin,
        join(root, 'fixture-receipt.json'), resolve(playwrightModule), chromium, resolve(output), String(width)],
      { cwd: repositoryRoot, stdio: 'inherit' })
      child.once('error', no)
      child.once('exit', code => code === 0 ? yes() : no(new Error(`Interaction browser failed (${code}).`)))
    })
  } catch (error) {
    console.error(runtime?.diagnostics())
    failures.push(error)
  } finally {
    try { await runtime?.stop() } finally { await rm(root, { recursive: true, force: true }) }
  }
}
if (failures.length) throw new AggregateError(failures, 'Canvas interaction verification failed.')
