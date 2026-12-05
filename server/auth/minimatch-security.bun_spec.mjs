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
  expect(casbinRequire('minimatch/package.json').version).toBe('11.0.8')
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
