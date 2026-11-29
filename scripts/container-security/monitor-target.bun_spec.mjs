import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectMonitorDigest } from './monitor-target.mjs'
import { scoutArguments } from './monitor-scout.mjs'

const amd64 = { digest: `sha256:${'a'.repeat(64)}`, platform: { os: 'linux', architecture: 'amd64' } }
const arm64 = { digest: `sha256:${'b'.repeat(64)}`, platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } }
const index = { manifests: [amd64, arm64, { digest: `sha256:${'c'.repeat(64)}`, platform: { os: 'unknown', architecture: 'unknown' } }] }
describe('scheduled image monitor', () => {
  test('resolver CLI output reaches Scout for every workflow matrix target', async () => {
    const workflow = Bun.YAML.parse(readFileSync(new URL('../../.github/workflows/docker-security-monitor.yml', import.meta.url), 'utf8'))
    const directory = await mkdtemp(path.join(os.tmpdir(), 'hli-monitor-contract-'))
    try {
      // Replace Docker so this contract test cannot contact any image registry.
      await writeFile(path.join(directory, 'docker'), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(index)}'\n`, { mode: 0o700 })
      for (const channel of workflow.jobs.scan.strategy.matrix.channel) {
        for (const architecture of workflow.jobs.scan.strategy.matrix.platform) {
          const output = path.join(directory, `${channel}-${architecture}.out`)
          const reference = execFileSync('node', [fileURLToPath(new URL('./monitor-target.mjs', import.meta.url)), channel, architecture], {
            encoding: 'utf8',
            env: { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}`, GITHUB_OUTPUT: output },
          }).trim()
          expect(reference).toBe(`docker.io/mriverodorta/homelab-inventory@${selectMonitorDigest(index, architecture)}`)
          expect(await readFile(output, 'utf8')).toBe(`image-ref=${reference}\n`)
          expect(scoutArguments(reference, `linux/${architecture}`)).toEqual([
            'cves', '--exit-code', '--only-severity', 'critical,high,medium,low,unspecified',
            '--platform', `linux/${architecture}`, `registry://${reference}`,
          ])
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  test('selects exact runtime manifests, not multi-platform indexes or attestations', () => {
    expect(selectMonitorDigest(index, 'amd64')).toBe(amd64.digest)
    expect(selectMonitorDigest(index, 'arm64')).toBe(arm64.digest)
  })
  test('rejects missing, ambiguous, malformed or unsupported platform targets', () => {
    for (const value of [{}, { manifests: [] }, { manifests: [arm64, arm64] }, { manifests: [{ ...arm64, digest: 'invalid' }] }]) {
      expect(() => selectMonitorDigest(value, 'arm64')).toThrow()
    }
    expect(() => selectMonitorDigest(index, 's390x')).toThrow()
  })
  test('both scanners bypass the Docker export path and retain all-severity gates', () => {
    const action = Bun.YAML.parse(readFileSync(new URL('../../.github/actions/scan-runtime/action.yml', import.meta.url), 'utf8'))
    const [trivy, scout] = action.runs.steps
    expect(trivy.env.TRIVY_IMAGE_SRC).toBe('remote')
    expect(trivy.env.TRIVY_PLATFORM).toBe('${{ inputs.platform }}')
    expect(trivy.with['ignore-unfixed']).toBe(false)
    expect(trivy.with.severity).toBe('UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL')
    expect(trivy.with['exit-code']).toBe('1')
    expect(scout.env.SCOUT_IMAGE_REF).toBe('${{ inputs.image-ref }}')
    expect(scout.env.SCOUT_PLATFORM).toBe('${{ inputs.platform }}')
    expect(scout.env.SCOUT_DOCKERHUB_TOKEN).toBe('${{ inputs.dockerhub-token }}')
    expect(scout.run).toBe('node scripts/container-security/monitor-scout.mjs')
    expect(scout['continue-on-error']).toBeUndefined()
    expect(scout.if).toBe('${{ !cancelled() }}')
    const workflow = readFileSync(new URL('../../.github/workflows/docker-security-monitor.yml', import.meta.url), 'utf8')
    expect(workflow).toContain('steps.target.outputs.image-ref')
    expect(workflow).not.toContain('docker pull')
  })
})
