import { expect, test } from 'bun:test'
import { createRequire } from 'node:module'
import { newEnforcer, newModel, StringAdapter } from 'casbin'

const require = createRequire(import.meta.url)
const casbinRequire = createRequire(require.resolve('casbin'))
const { Minimatch, escape, minimatch } = casbinRequire('minimatch')

test('Casbin minimatch rejects incomplete globstar-parent expansion', () => {
  const options = {
    optimizationLevel: 2,
    braceExpandMax: 64,
  }
  // A truncated expansion can change authorization decisions, including negation.
  const excessive = Array(8).fill('**/../a/b').join('/')
  for (const pattern of [excessive, `!${excessive}`]) {
    expect(() => new Minimatch(pattern, options)).toThrow(RangeError)
  }
  const supported = Array(6).fill('**/../a/b').join('/')
  const matcher = new Minimatch(supported, options)
  expect(matcher.set.length).toBeLessThanOrEqual(64)
  expect(matcher.match(Array(6).fill('../a/b').join('/'))).toBe(true)
})

test('Casbin resolves the reviewed minimatch security patch', () => {
  expect(casbinRequire('minimatch/package.json').version).toBe('11.0.31')
})

test('optimized pattern merging preserves project and resource boundaries', () => {
  const matcher = new Minimatch('/projects/{1,2}/{inventory,canvas}/**', { optimizationLevel: 2 })
  expect(matcher.match('/projects/1/inventory/servers/7')).toBe(true)
  expect(matcher.match('/projects/2/canvas/1')).toBe(true)
  expect(matcher.match('/projects/12/canvas/1')).toBe(false)
  expect(matcher.match('/projects/1/settings/roles')).toBe(false)
})

test('prototype keys cannot poison default matcher cache entries (CVE-2026-141514)', () => {
  const pattern = '/cache-isolation/inventory/*.json'
  const upperCasePath = '/CACHE-ISOLATION/INVENTORY/SERVER.JSON'
  const options = JSON.parse('{"__proto__":{"nocase":true}}')
  const originalPrototype = Object.getPrototypeOf(options)
  const originalNocase = Object.getOwnPropertyDescriptor(Object.prototype, 'nocase')

  // Seed the shared cache before any default-options call uses this pattern.
  minimatch(upperCasePath, pattern, options)
  expect(minimatch(upperCasePath, pattern)).toBe(false)
  expect(minimatch(upperCasePath, pattern, {})).toBe(false)
  expect(minimatch('/cache-isolation/inventory/server.json', pattern)).toBe(true)
  expect(minimatch(upperCasePath, pattern, { nocase: true })).toBe(true)
  expect(minimatch(upperCasePath, pattern)).toBe(false)
  expect(minimatch('/CONTROL/FILE.JSON', '/control/*.json')).toBe(false)
  expect(Object.getPrototypeOf(options)).toBe(originalPrototype)
  expect(Object.getOwnPropertyDescriptor(Object.prototype, 'nocase')).toEqual(originalNocase)
  expect(Object.hasOwn(options, '__proto__')).toBe(true)
})

test('escaped literals cannot become negated patterns or comments (CVE-2026-140006)', () => {
  for (const literal of ['!admin', '#inventory', '{first,second}', 'a*b', 'a?b']) {
    for (const windowsPathsNoEscape of [false, true]) {
      const options = { windowsPathsNoEscape, magicalBraces: true }
      const pattern = escape(literal, options)
      expect(minimatch(literal, pattern, options)).toBe(true)
      expect(minimatch('unrelated', pattern, options)).toBe(false)
    }
  }
})

test('long wildcard compilation remains bounded (CVE-2026-140008)', () => {
  const pattern = Array(16_000).fill('*').join('/')
  const start = performance.now()
  const matcher = new Minimatch(pattern)
  expect(performance.now() - start).toBeLessThan(2_000)
  expect(matcher.set.length).toBe(1)
  expect(matcher.globParts[0].length).toBe(16_000)
})

test('patched glob matching preserves Casbin authorization decisions', async () => {
  const model = newModel(`
[request_definition]
r = sub, obj, act
[policy_definition]
p = sub, obj, act
[policy_effect]
e = some(where (p.eft == allow))
[matchers]
m = r.sub == p.sub && globMatch(r.obj, p.obj) && r.act == p.act
`)
  const enforcer = await newEnforcer(model, new StringAdapter('p, reader, /projects/*/inventory/**, read'))
  expect(await enforcer.enforce('reader', '/projects/1/inventory/servers/2', 'read')).toBe(true)
  expect(await enforcer.enforce('reader', '/projects/1/inventory/servers/2', 'write')).toBe(false)
  expect(await enforcer.enforce('reader', '/projects/1/secrets/2', 'read')).toBe(false)
  expect(await enforcer.enforce('other', '/projects/1/inventory/servers/2', 'read')).toBe(false)
})
