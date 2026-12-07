function validSamples(values, minimum = 0) {
  return Array.isArray(values) && values.length > 0
    && Array.from(values).every(n => Number.isFinite(n) && n >= minimum)
}

export function percentile(values, fraction) {
  if (!validSamples(values)) throw new Error('Invalid samples.')
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) throw new Error('Invalid percentile rank.')
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]
}

export function median(values) {
  if (!validSamples(values)) throw new Error('Invalid samples.')
  const ordered = [...values].sort((a, b) => a - b)
  const half = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[half] : (ordered[half - 1] + ordered[half]) / 2
}

export function compareRuns(baseline, candidate) {
  const failures = []
  const fields = ['fixtureHash', 'browserVersion', 'playwrightVersion', 'harnessHash', 'runtime', 'machine', 'scale']
  for (const report of [baseline, candidate]) {
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
      failures.push('Missing or invalid report.')
      continue
    }
    if (report.schemaVersion !== 1 || report.functionalPassed !== true || report.blockedRequestCount !== 0 || report.identityFileCount !== 0) failures.push('Functional or isolation failure.')
    if (fields.some(field => typeof report[field] !== 'string' || !report[field].trim())
      || !['small', 'medium', 'large'].includes(report.scale)
      || !['width', 'height'].every(field => Number.isSafeInteger(report.viewport?.[field]) && report.viewport[field] > 0)) {
      failures.push('Missing or invalid measurement metadata.')
    }
    if (!Array.isArray(report.runs) || report.runs.length !== 5 || Array.from(report.runs).some(r => !r
      || !Number.isFinite(r.settledHeapBytes) || r.settledHeapBytes <= 0
      || r.switchMs?.length !== 30 || !validSamples(r.switchMs, Number.MIN_VALUE)
      || r.functionalPassed !== true || r.blockedRequestCount !== 0
      || r.browserVersion !== report.browserVersion || r.playwrightVersion !== report.playwrightVersion)) {
      failures.push('Missing, inconsistent, or failed run evidence.')
    }
  }
  if (failures.length) return { passed: false, failures, metrics: null }
  for (const field of fields) {
    if (baseline[field] !== candidate[field]) failures.push(`Incompatible ${field}.`)
  }
  if (['width', 'height'].some(field => baseline.viewport[field] !== candidate.viewport[field])) failures.push('Incompatible viewport.')
  if (failures.length) return { passed: false, failures, metrics: null }
  const heap = report => median(report.runs.map(r => r.settledHeapBytes))
  const latency = report => median(report.runs.map(r => percentile(r.switchMs, 0.95)))
  const baselineMedianHeap = heap(baseline), candidateMedianHeap = heap(candidate)
  const baselineP95 = latency(baseline), candidateP95 = latency(candidate)
  const heapGrowth = (candidateMedianHeap - baselineMedianHeap) / baselineMedianHeap
  const latencyDeltaMs = candidateP95 - baselineP95
  const latencyGrowth = latencyDeltaMs / baselineP95
  if (candidateMedianHeap > baselineMedianHeap * 1.10) failures.push('Median settled heap grew above 10%.')
  if (candidateP95 > baselineP95 * 1.10 && latencyDeltaMs > 5) failures.push('Median p95 warm-switch latency grew above 10% and 5ms.')
  return { passed: failures.length === 0, failures, metrics: {
    baselineMedianHeap, candidateMedianHeap, baselineP95, candidateP95, heapGrowth, latencyGrowth, latencyDeltaMs,
  } }
}
