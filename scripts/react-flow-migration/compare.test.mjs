import { describe, expect, it } from 'vitest'
import { compareRuns, percentile, median } from './compare.mjs'

const report = (heap = 100, latency = 50) => ({
  schemaVersion: 1, fixtureHash: 'fixture', lockfileHash: 'different-between-versions',
  viewport: { width: 1440, height: 900 }, browserVersion: 'browser', machine: 'machine',
  playwrightVersion: 'playwright', harnessHash: 'same-harness', runtime: 'isolated production build', scale: 'small',
  blockedRequestCount: 0, identityFileCount: 0, functionalPassed: true,
  runs: Array.from({ length: 5 }, () => ({ settledHeapBytes: heap, switchMs: Array(30).fill(latency),
    functionalPassed: true, blockedRequestCount: 0, browserVersion: 'browser', playwrightVersion: 'playwright' })),
})

describe('migration comparison gates', () => {
  it('uses nearest-rank p95 and independent-run medians', () => {
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95)).toBe(95)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(percentile(Array.from({ length: 30 }, (_, i) => i + 1), 0.95)).toBe(29)
    const candidate = report()
    candidate.runs[0].settledHeapBytes = 1000
    candidate.runs[0].switchMs = Array(30).fill(1000)
    expect(compareRuns(report(), candidate).passed).toBe(true)
  })
  it.each([[], [NaN], [Infinity], [-1], null, {}, Array(2)].map(value => [value]))('rejects invalid statistics input %#', values => {
    expect(() => median(values)).toThrow()
    expect(() => percentile(values, 0.95)).toThrow()
  })
  it.each([0, -1, 1.1, NaN, Infinity, undefined])('rejects invalid percentile rank %s', rank => {
    expect(() => percentile([1], rank)).toThrow()
  })
  it('accepts thresholds but rejects values above both latency limits', () => {
    expect(compareRuns(report(), report(110, 55)).passed).toBe(true)
    expect(compareRuns(report(), report(110.1, 55)).passed).toBe(false)
    expect(compareRuns(report(), report(100, 55.1)).passed).toBe(false)
    expect(compareRuns(report(100, 10), report(100, 14)).passed).toBe(true)
    expect(compareRuns(report(100, 100), report(100, 109)).passed).toBe(true)
    expect(compareRuns(report(100, 100), report(100, 110)).passed).toBe(true)
    expect(compareRuns(report(100, 100), report(100, 110.001)).passed).toBe(false)
    expect(compareRuns(report(100, 10), report(100, 15)).passed).toBe(true)
    expect(compareRuns(report(100, 10), report(100, 15.001)).passed).toBe(false)
  })
  it.each(['fixtureHash', 'browserVersion', 'playwrightVersion', 'harnessHash', 'runtime', 'machine', 'scale'])('requires compatible %s evidence', field => {
    expect(compareRuns(report(), { ...report(), [field]: 'other' }).passed).toBe(false)
    for (const value of [undefined, null, '']) {
      expect(compareRuns({ ...report(), [field]: value }, { ...report(), [field]: value }).passed).toBe(false)
    }
  })
  it.each([null, {}, undefined, { width: 390, height: 844 }, { width: 1440, height: 0 }])('rejects incompatible viewport %#', viewport => {
    expect(compareRuns(report(), { ...report(), viewport }).passed).toBe(false)
  })
  it.each([null, undefined, {}, [], 'invalid'].map(value => [value]))('fails closed on malformed reports %#', value => {
    expect(compareRuns(value, report()).passed).toBe(false)
    expect(compareRuns(report(), value).passed).toBe(false)
  })
  it('rejects partial, sparse, inconsistent, and failed runs without throwing', () => {
    for (const runs of [null, {}, Array(5), [null, ...report().runs.slice(1)], report().runs.slice(1)]) {
      expect(compareRuns(report(), { ...report(), runs }).passed).toBe(false)
    }
    for (const change of [
      { settledHeapBytes: 0 }, { settledHeapBytes: NaN }, { settledHeapBytes: Infinity },
      { switchMs: undefined }, { switchMs: Array(30) }, { switchMs: [1] },
      { switchMs: Array(30).fill(0) }, { switchMs: Array(30).fill(-1) },
      { switchMs: Array(30).fill(Infinity) }, { functionalPassed: false },
      { blockedRequestCount: 1 }, { browserVersion: 'other' }, { playwrightVersion: 'other' },
    ]) {
      const candidate = report(90, 40)
      candidate.runs[2] = { ...candidate.runs[2], ...change }
      expect(compareRuns(report(), candidate).passed).toBe(false)
    }
  })
  it('does not require renderer RSS and permits different application locks', () => {
    const candidate = { ...report(), lockfileHash: 'v13-lock', rendererRssBytes: null }
    expect(compareRuns(report(), candidate).passed).toBe(true)
  })
  it('fails closed on missing, invalid, incompatible, or unsafe evidence', () => {
    for (const change of [
      { schemaVersion: 2 }, { runs: [] }, { fixtureHash: 'other' },
      { functionalPassed: false }, { blockedRequestCount: 1 }, { identityFileCount: 1 },
      { browserVersion: 'other' }, { machine: 'other' },
    ]) expect(compareRuns(report(), { ...report(), ...change }).passed).toBe(false)
    expect(compareRuns(report(0), report()).passed).toBe(false)
    expect(compareRuns(report(), report(NaN)).passed).toBe(false)
    expect(compareRuns(report(), report(90, 40)).passed).toBe(true)
  })
})
