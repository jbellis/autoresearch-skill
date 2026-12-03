export function isBetter(current, best, direction) {
  return direction === "lower" ? current < best : current > best;
}
export function sortedMedian(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
export function computeNoiseFloor(results, segment) {
  const cur = currentResults(results, segment).filter(r => (r.status === "keep" || r.status === "discard") && r.metric > 0);
  if (cur.length < 3) return null;
  const values = cur.map(r => r.metric);
  const median = sortedMedian(values);
  const deviations = values.map(v => Math.abs(v - median));
  const mad = sortedMedian(deviations);
  const stepDeltas = [];
  for (let i = 1; i < values.length; i++) {
    const d = Math.abs(values[i] - values[i - 1]);
    if (d > 0) stepDeltas.push(d);
  }
  const stepMedian = stepDeltas.length > 0 ? sortedMedian(stepDeltas) : 0;
  const noiseFloor = mad > 0 && stepMedian > 0 ? Math.min(mad, stepMedian) : mad || stepMedian;
  return noiseFloor === 0 ? null : noiseFloor;
}
export function isWithinNoiseBand(metric, best, noisePercent) {
  return best !== null && Number.isFinite(best) && Number.isFinite(metric) && typeof noisePercent === 'number' && Number.isFinite(noisePercent) && noisePercent > 0 && Math.abs(metric - best) * 100 <= Math.abs(best) * noisePercent;
}
export function computeConfidence(results, segment, direction) {
  const cur = currentResults(results, segment).filter(r => (r.status === "keep" || r.status === "discard") && r.metric > 0);
  const noiseFloor = computeNoiseFloor(results, segment);
  if (noiseFloor === null) return null;
  const baseline = findBaselineMetric(results, segment);
  if (baseline === null) return null;

  // Track best and previous-best kept improvements in chronological order.
  let bestKept = null;
  let prevBestKept = null;
  for (const r of cur) {
    if (r.status === "keep" && r.metric > 0) {
      if (bestKept === null) {
        bestKept = r.metric;
      } else if (isBetter(r.metric, bestKept, direction)) {
        prevBestKept = bestKept;
        bestKept = r.metric;
      }
    }
  }
  if (bestKept === null || bestKept === baseline) return null;
  const reference = prevBestKept ?? baseline;
  const marginalDelta = Math.abs(bestKept - reference);
  return marginalDelta / noiseFloor;
}
export function currentResults(results, segment) {
  return results.filter(r => r.segment === segment);
}
import { firstSuccessfulRun } from "./jsonl.mjs";
export function findBaselineMetric(results, segment) {
  return firstSuccessfulRun(results, segment)?.metric ?? null;
}
