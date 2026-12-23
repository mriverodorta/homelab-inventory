import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ISOLATED_RUNTIME_ENVIRONMENT } from '../../server/external-access-policy.mjs'
import { assertFreePort, assertLoopbackOrigin, assertNoIdentities, repositoryRoot, reserveTaskRoot, runtimeEnvironment, sandboxCommand, taskParent } from './local-runtime.mjs'

const roots = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

describe('migration runtime isolation', () => {
  test('overrides unsafe inherited integration settings', () => {
    const env = runtimeEnvironment('/private/tmp/hli-rf13-test/data', 8891, {
      APP_MODE: 'production', LABGD_ENABLED: 'true', REGISTRY_IDENTITY_ENABLED: 'true',
    })
    expect(env).toMatchObject(ISOLATED_RUNTIME_ENVIRONMENT)
    expect(env.DATA_DIR).toBe('/private/tmp/hli-rf13-test/data')
    expect(env.PORT).toBe('8891')
  })

  test('rejects non-loopback origins without resolving them', () => {
    for (const origin of ['https://lab.gd', 'https://app.lab.gd', 'http://localhost:8891', 'http://192.0.2.1', 'http://127.0.0.1.evil.test', 'http://user@127.0.0.1:8891']) {
      expect(() => assertLoopbackOrigin(origin)).toThrow()
    }
    expect(assertLoopbackOrigin('http://127.0.0.1:8891')).toBe('http://127.0.0.1:8891')
  })

  test('requires an OS sandbox and refuses missing isolation flags', () => {
    const env = runtimeEnvironment('/private/tmp/hli-rf13-test/data', 8891, {})
    expect(sandboxCommand(['bun', 'server/index.mjs'], env, 'darwin')[0]).toBe('/usr/bin/sandbox-exec')
    expect(() => sandboxCommand(['bun'], env, 'linux')).toThrow()
    for (const name of Object.keys(ISOLATED_RUNTIME_ENVIRONMENT)) {
      const missing = { ...env }
      delete missing[name]
      expect(() => sandboxCommand(['bun'], missing, 'darwin')).toThrow(name)
    }
  })

  test('rejects occupied ports and existing or non-task paths', async () => {
    const root = join(taskParent, `hli-rf13-policy-${randomUUID()}`)
    roots.push(root)
    await reserveTaskRoot(root)
    await expect(reserveTaskRoot(root)).rejects.toThrow()
    await expect(reserveTaskRoot(join(root, 'hli-rf13-nested'))).rejects.toThrow()
    await expect(reserveTaskRoot(join(taskParent, 'other-task'))).rejects.toThrow()
    await expect(reserveTaskRoot(join(repositoryRoot, 'data'))).rejects.toThrow()
    const server = createServer()
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try { await expect(assertFreePort(server.address().port)).rejects.toThrow() }
    finally { await new Promise(resolve => server.close(resolve)) }
  })

  test('detects external identities before runtime launch', async () => {
    const root = join(taskParent, `hli-rf13-identity-${randomUUID()}`)
    roots.push(root)
    await reserveTaskRoot(root)
    await mkdir(join(root, 'data/sharing'), { recursive: true })
    await writeFile(join(root, 'data/sharing/installation-instance.json'), '{}')
    await expect(assertNoIdentities(join(root, 'data'))).rejects.toThrow('external identity')
  })

  test.skipIf(process.platform !== 'darwin')('blocks fetch and DNS before dispatch and raw outbound sockets at the OS boundary', async () => {
    const root = join(taskParent, `hli-rf13-network-${randomUUID()}`)
    roots.push(root)
    await reserveTaskRoot(root)
    const env = runtimeEnvironment(join(root, 'data'), 8891)
    const guard = join(repositoryRoot, 'scripts/react-flow-migration/network-guard.mjs')
    const command = sandboxCommand([process.execPath, '--preload', guard, '-e', `
      import dns from 'node:dns';
      let denied = 0;
      try { await fetch('https://lab.gd'); } catch { denied++; }
      try { dns.lookup('app.lab.gd', () => process.exit(3)); } catch { denied++; }
      process.exit(denied === 2 ? 0 : 2);
    `], env)
    expect(spawnSync(command[0], command.slice(1), { env, timeout: 5000 }).status).toBe(0)
    expect((await readFile(join(root, 'network-denials.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line).kind)).toEqual(['fetch', 'dns'])
    const raw = sandboxCommand(['node', '-e', `
      import net from 'node:net';
      const socket = net.connect({host:'192.0.2.1',port:443});
      socket.on('error', error => process.exit(error.code === 'EPERM' ? 0 : 1));
      setTimeout(() => process.exit(2), 2000);
    `], env)
    expect(spawnSync(raw[0], raw.slice(1), { env, timeout: 4000 }).status).toBe(0)
  })

  test.skipIf(process.platform !== 'darwin')('binds Bun HTTP listeners to literal loopback, not all interfaces', async () => {
    const root = join(taskParent, `hli-rf13-bind-${randomUUID()}`)
    roots.push(root)
    await reserveTaskRoot(root)
    const env = runtimeEnvironment(join(root, 'data'), 8891)
    const command = sandboxCommand([process.execPath, '--preload', join(repositoryRoot, 'scripts/react-flow-migration/network-guard.mjs'), '-e', `
      import http from 'node:http';
      const server = http.createServer((req,res) => res.end('ok'));
      server.listen(0, () => {
        const loopback = server.address().address === '127.0.0.1';
        server.close(() => process.exit(loopback ? 0 : 2));
      });
    `], env)
    expect(spawnSync(command[0], command.slice(1), { env, timeout: 5000 }).status).toBe(0)
  })
})
