import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { downloadScout, runScoutMonitor, scoutAsset, scoutArguments } from './monitor-scout.mjs'

const bytes = Buffer.from('synthetic scanner archive')
const asset = { url: 'https://example.test/scout.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex') }
const imageRef = `mriverodorta/homelab-inventory@sha256:${'a'.repeat(64)}`
const silent = () => {}

describe('verified Scout monitor download', () => {
  test('pins both runner architectures independently of the scanned image', () => {
    expect(scoutAsset('x64').url).toContain('1.24.0_linux_amd64.tar.gz')
    expect(scoutAsset('arm64').url).toContain('1.24.0_linux_arm64.tar.gz')
    for (const arch of ['x64', 'arm64']) expect(scoutAsset(arch).sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(() => scoutAsset('s390x')).toThrow()
    expect(scoutArguments(imageRef, 'linux/arm64')).toEqual([
      'cves', '--exit-code', '--only-severity', 'critical,high,medium,low,unspecified',
      '--platform', 'linux/arm64', `registry://${imageRef}`,
    ])
  })

  test('retries stale 403 redirects with fresh URLs and verifies bytes', async () => {
    const urls = []
    const waits = []
    const result = await downloadScout(asset, {
      fetchImpl: async (url) => {
        urls.push(url)
        return urls.length < 3 ? new Response(null, { status: 403 }) : new Response(bytes)
      },
      sleep: async (ms) => { waits.push(ms) }, log: silent,
    })
    expect(result).toEqual(bytes)
    expect(new Set(urls).size).toBe(3)
    expect(waits).toEqual([1000, 2000])
  })

  test.each([408, 429, 500, 502, 503, 504])('retries HTTP %s only within the budget', async (status) => {
    let calls = 0
    const waits = []
    await expect(downloadScout(asset, {
      fetchImpl: async () => { calls += 1; return new Response(null, { status }) },
      sleep: async (ms) => { waits.push(ms) }, log: silent,
    })).rejects.toThrow('5 attempts')
    expect(calls).toBe(5)
    expect(waits).toEqual([1000, 2000, 4000, 8000])
  })

  test('recovers from connection failure and interrupted response bodies', async () => {
    let calls = 0
    expect(await downloadScout(asset, {
      fetchImpl: async () => {
        calls += 1
        if (calls === 1) throw new TypeError('private transport details')
        if (calls === 2) return new Response(new ReadableStream({ start(controller) { controller.error(new Error('interrupted')) } }))
        return new Response(bytes)
      }, sleep: async () => {}, log: silent,
    })).toEqual(bytes)
    expect(calls).toBe(3)
  })

  test.each([401, 404, 410])('does not retry permanent HTTP %s errors', async (status) => {
    let calls = 0
    await expect(downloadScout(asset, {
      fetchImpl: async () => { calls += 1; return new Response(null, { status }) }, log: silent,
    })).rejects.toThrow(`HTTP ${status}`)
    expect(calls).toBe(1)
  })

  test('never retries or runs bytes with an incorrect checksum', async () => {
    let calls = 0
    await expect(downloadScout(asset, {
      fetchImpl: async () => { calls += 1; return new Response('tampered') }, log: silent,
    })).rejects.toThrow('checksum')
    expect(calls).toBe(1)
  })

  test('bounds response size and cancels oversized streams', async () => {
    let cancelled = false
    await expect(downloadScout(asset, {
      maxBytes: 4,
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(bytes) },
        cancel() { cancelled = true },
      })), log: silent,
    })).rejects.toThrow('size limit')
    expect(cancelled).toBe(true)
  })

  test.each(['success', 'download', 'login', 'scan'])('cleans temporary files after %s and never retries scans', async (failure) => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'hli-monitor-test-'))
    const commands = []
    try {
      const execution = runScoutMonitor({
        imageRef, platform: 'linux/arm64', user: 'test-user', token: 'synthetic-secret', tempRoot: parent,
        download: async () => {
          if (failure === 'download') throw new Error('download rejected')
          return bytes
        },
        run: async (command, args, options = {}) => {
          commands.push({ command, args, options })
          expect(args).not.toContain('synthetic-secret')
          expect(options.env?.SCOUT_DOCKERHUB_TOKEN).toBeUndefined()
          if ((failure === 'login' && args[0] === 'login') || (failure === 'scan' && args[0] === 'cves')) {
            throw new Error(`${failure} failed`)
          }
        },
      })
      if (failure === 'success') await execution
      else await expect(execution).rejects.toThrow()
      expect(await readdir(parent)).toEqual([])
      expect(commands.filter(({ args }) => args[0] === 'cves').length).toBe(failure === 'success' || failure === 'scan' ? 1 : 0)
      const login = commands.find(({ args }) => args[0] === 'login')
      if (login) expect(login.options.input).toBe('synthetic-secret\n')
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  test('rejects mutable images, unsupported targets, and missing credentials before downloading', async () => {
    for (const changes of [{ imageRef: 'image:latest' }, { platform: 'linux/s390x' }, { token: '' }, { user: '' }]) {
      await expect(runScoutMonitor({
        imageRef, platform: 'linux/amd64', user: 'user', token: 'secret', ...changes,
        download: async () => { throw new Error('must not download') },
      })).rejects.not.toThrow('must not download')
    }
  })

  test.each([
    `docker.io.evil.test/${imageRef}`,
    `evil.test/${imageRef}`,
    `docker.io/other/homelab-inventory@sha256:${'a'.repeat(64)}`,
    `https://docker.io/${imageRef}`,
    `docker.io/${imageRef}:latest`,
    `docker.io/${imageRef}?tag=latest`,
    'docker.io/mriverodorta/homelab-inventory:latest',
    'docker.io/mriverodorta/homelab-inventory@sha256:abc',
  ])('rejects non-allowlisted or mutable reference %s', (reference) => {
    expect(() => scoutArguments(reference, 'linux/amd64')).toThrow()
  })
})
