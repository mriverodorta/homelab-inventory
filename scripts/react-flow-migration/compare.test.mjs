import { describe, expect, it } from 'vitest'
import { compareRuns, percentile, median } from './compare.mjs'

const report = (heap = 100, latency = 50) => ({
  schemaVersion: 1, fixtureHash: 'fixture', lockfileHash: 'different-between-versions',
  viewport: { width: 1440, height: 900 }, browserVersion: 'browser', machine: 'machine',
  blockedRequestCount: 0, identityFileCount: 0, functionalPassed: true,
  runs: Array.from({ length: 5 }, () => ({ settledHeapBytes: heap, switchMs: Array(30).fill(latency) })),
})

describe('migration comparison gates', () => {
  it('uses nearest-rank p95 and independent-run medians', () => {
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95)).toBe(95)
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })
  it('accepts thresholds but rejects values above both latency limits', () => {
    expect(compareRuns(report(), report(110, 55)).passed).toBe(true)
    expect(compareRuns(report(), report(110.1, 55)).passed).toBe(false)
    expect(compareRuns(report(), report(100, 55.1)).passed).toBe(false)
    expect(compareRuns(report(100, 10), report(100, 14)).passed).toBe(true)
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
