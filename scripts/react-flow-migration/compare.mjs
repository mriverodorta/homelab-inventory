export function percentile(values, fraction) {
  if (!values.length || values.some(n => !Number.isFinite(n) || n < 0)) throw new Error('Invalid samples.')
  return [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)]
}

export function median(values) {
  const ordered = [...values].sort((a, b) => a - b)
  const half = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[half] : (ordered[half - 1] + ordered[half]) / 2
}

export function compareRuns(baseline, candidate) {
  const failures = []
  for (const field of ['schemaVersion', 'fixtureHash', 'viewport', 'browserVersion', 'machine']) {
    if (JSON.stringify(baseline[field]) !== JSON.stringify(candidate[field])) failures.push(`Incompatible ${field}.`)
  }
  for (const report of [baseline, candidate]) {
    if (report.schemaVersion !== 1 || !report.functionalPassed || report.blockedRequestCount !== 0 || report.identityFileCount !== 0) failures.push('Functional or isolation failure.')
    if (report.runs?.length !== 5 || report.runs.some(r => !Number.isFinite(r.settledHeapBytes) || r.settledHeapBytes <= 0
      || r.switchMs?.length !== 30 || r.switchMs.some(n => !Number.isFinite(n) || n <= 0))) failures.push('Missing or invalid samples.')
  }
  if (failures.length) return { passed: false, failures, metrics: null }
  const heap = report => median(report.runs.map(r => r.settledHeapBytes))
  const latency = report => median(report.runs.map(r => percentile(r.switchMs, 0.95)))
  const heapGrowth = (heap(candidate) - heap(baseline)) / heap(baseline)
  const latencyDeltaMs = latency(candidate) - latency(baseline)
  const latencyGrowth = latencyDeltaMs / latency(baseline)
  if (heapGrowth > 0.1 + Number.EPSILON) failures.push('Median settled heap grew above 10%.')
  if (latencyGrowth > 0.1 + Number.EPSILON && latencyDeltaMs > 5) failures.push('Median p95 warm-switch latency grew above 10% and 5ms.')
  return { passed: failures.length === 0, failures, metrics: { heapGrowth, latencyGrowth, latencyDeltaMs } }
}
