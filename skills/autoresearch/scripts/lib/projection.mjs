/**
 * Single pure projection over the durable `.auto/log.jsonl` event log.
 *
 * Every consumer (TUI dashboard, HTTP/HTML dashboard, compaction summary,
 * and `experiment_run`) can derive baseline, best, secondary directions/deltas,
 * counts, and learnings from this one reducer.
 */

import { firstComparableBaseline, firstSuccessfulRun, reconstructJsonlState } from "./jsonl.mjs";
export function isBetterMetric(current, best, direction) {
  return direction === "lower" ? current < best : current > best;
}
const HIGHER_IS_BETTER_RE = /(^|[\s_\-.])(tps|tok_?s|throughput|ops|qps|rps|fps|bw|bandwidth|gbps|gbs|tbs|hit_?rate|accept(ance)?|acc(uracy)?|score|f1|pass_?rate|speedup|util(ization)?)($|[\s_\-.])|tok\/s/i;
const LOWER_IS_BETTER_RE = /(^|[\s_\-.])(us|ms|sec|s|latency|lat|ttft|itl|tpot|time|duration|kb|mb|gb|mib|gib|bytes|mem|vram|hbm|rss|spill(s)?|stall(s)?|loss|err(or)?|ppl|perplexity|brier|kl)($|[\s_\-.])|µs/i;
export function resolveSecondaryDirection(sm, fallback) {
  if (sm.direction === "lower" || sm.direction === "higher") {
    return sm.direction;
  }
  const haystack = `${sm.name} ${sm.unit}`.trim();
  if (HIGHER_IS_BETTER_RE.test(haystack)) return "higher";
  if (LOWER_IS_BETTER_RE.test(haystack)) return "lower";
  return fallback;
}
function deltaPercent(val, base) {
  if (!Number.isFinite(val) || !Number.isFinite(base) || base === 0) return null;
  return (val - base) / Math.abs(base) * 100;
}
export function projectLog(jsonlText) {
  const st = reconstructJsonlState(jsonlText);
  const cur = st.results.filter(r => r.segment === st.currentSegment);
  const counts = {
    total: cur.length,
    keep: 0,
    discard: 0,
    crash: 0,
    checks_failed: 0
  };
  for (const r of cur) counts[r.status]++;
  const baseRun = firstSuccessfulRun(cur, st.currentSegment);
  const baseline = baseRun ? {
    run: baseRun.run,
    metric: baseRun.metric,
    metrics: {
      ...baseRun.metrics
    }
  } : null;
  const firstBaseRun = firstComparableBaseline(st.results, st.metricName, st.metricUnit, st.bestDirection);
  const firstBaseline = firstBaseRun ? {
    run: firstBaseRun.run,
    segment: firstBaseRun.segment,
    metric: firstBaseRun.metric
  } : null;
  let bestRun = null;
  for (const r of cur) {
    if (r.status === "keep" && Number.isFinite(r.metric) && r.metric > 0) {
      if (!bestRun || isBetterMetric(r.metric, bestRun.metric, st.bestDirection)) {
        bestRun = r;
      }
    }
  }
  const best = bestRun ? {
    run: bestRun.run,
    metric: bestRun.metric,
    metrics: {
      ...bestRun.metrics
    },
    deltaPct: baseline ? deltaPercent(bestRun.metric, baseline.metric) : null,
    overallDeltaPct: firstBaseline && firstBaseline.segment !== st.currentSegment ? deltaPercent(bestRun.metric, firstBaseline.metric) : null
  } : null;
  const secondary = st.secondaryMetrics.map(sm => {
    const direction = resolveSecondaryDirection(sm, st.bestDirection);
    const bv = baseline?.metrics[sm.name] ?? null;
    const val = best?.metrics[sm.name] ?? null;
    const dPct = bv !== null && val !== null ? deltaPercent(val, bv) : null;
    const better = bv !== null && val !== null && val !== bv ? isBetterMetric(val, bv, direction) : null;
    return {
      name: sm.name,
      unit: sm.unit,
      direction,
      baseline: bv,
      best: val,
      deltaPct: dPct,
      better
    };
  });
  const learnings = [];
  for (const r of cur) {
    const hyp = typeof r.asi?.hypothesis === "string" ? r.asi.hypothesis : undefined;
    const learn = typeof r.asi?.learning === "string" ? r.asi.learning : typeof r.asi?.prev_learning === "string" ? r.asi.prev_learning : undefined;
    if (hyp || learn || r.status === "keep") {
      learnings.push({
        run: r.run,
        status: r.status,
        description: r.description,
        ...(hyp ? {
          hypothesis: hyp
        } : {}),
        ...(learn ? {
          learning: learn
        } : {})
      });
    }
  }
  return {
    name: st.name,
    primary: {
      name: st.metricName,
      unit: st.metricUnit,
      direction: st.bestDirection
    },
    currentSegment: st.currentSegment,
    counts,
    baseline,
    firstBaseline,
    best,
    secondary,
    learnings,
    runs: st.results
  };
}
export function isBetter(current, best, direction) {
  return direction === "lower" ? current < best : current > best;
}
export function currentResults(results, segment) {
  return results.filter(r => r.segment === segment);
}
export function findBaselineMetric(results, segment) {
  return firstSuccessfulRun(results, segment)?.metric ?? null;
}
export function findBaselineSecondary(results, segment, knownMetrics) {
  const cur = currentResults(results, segment).filter(r => r.status === "keep" || r.status === "discard");
  const baseline = firstSuccessfulRun(cur, segment);
  const base = {
    ...baseline?.metrics
  };

  // Fill in any known metrics missing from baseline with their first occurrence
  if (knownMetrics) {
    for (const sm of knownMetrics) {
      if (base[sm.name] === undefined) {
        for (const r of cur) {
          const val = (r.metrics ?? {})[sm.name];
          if (val !== undefined) {
            base[sm.name] = val;
            break;
          }
        }
      }
    }
  }
  return base;
}
function commas(n) {
  const s = String(Math.round(n));
  const parts = [];
  for (let i = s.length; i > 0; i -= 3) parts.unshift(s.slice(Math.max(0, i - 3), i));
  return parts.join(",");
}
export function fmtNum(n, decimals = 0) {
  if (decimals > 0) {
    const int = Math.floor(Math.abs(n));
    const frac = (Math.abs(n) - int).toFixed(decimals).slice(1); // ".3"
    return (n < 0 ? "-" : "") + commas(int) + frac;
  }
  return commas(n);
}
export function formatNum(value, unit) {
  if (value === null) return "—";
  const u = unit || "";
  // Integers: no decimals
  if (value === Math.round(value)) return fmtNum(value) + u;
  // Fractional: 2 decimal places
  return fmtNum(value, 2) + u;
}
export { firstComparableBaseline } from "./jsonl.mjs";
