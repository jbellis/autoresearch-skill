/**
 * Multi-objective optimization engine over `.auto/log.jsonl` / Pi session runs.
 *
 * Supports two live-switchable selection strategies:
 * - `"geomean"` (default): Weighted geometric-mean Pareto knee (scale-invariant
 *   Nash bargaining score). Naturally penalizes cliffs (e.g. -50% requires +100%
 *   elsewhere) and always selects a point on the true Pareto frontier.
 * - `"pareto"`: Full non-dominated Pareto frontier with convention-named
 *   `autoresearch/frontier/run-<N>` git branches and ε-dominance noise guards.
 */

export const FRONTIER_ROOT_PREFIX = "autoresearch/frontier/";
export const FRONTIER_BRANCH_PREFIX = FRONTIER_ROOT_PREFIX;
export function frontierBranchPrefix(sessionId) {
  return `${FRONTIER_ROOT_PREFIX}${sessionId}/`;
}
export function frontierBranchName(sessionId, run) {
  return `${frontierBranchPrefix(sessionId)}run-${run}`;
}
function isStrictlyBetter(a, b, dir) {
  return dir === "lower" ? a < b : a > b;
}
function isAtLeastAsGood(a, b, dir) {
  return dir === "lower" ? a <= b : a >= b;
}

/**
 * Validate that all objectives are finite — and strictly > 0 for `higher` objectives
 * (preventing broken harness zeros like `prefill_tps=0` from anchoring the frontier/baseline).
 */
export function hasValidObjectives(values, objectives) {
  return objectives.every(o => {
    const v = values[o.name];
    if (!Number.isFinite(v)) return false;
    if (o.direction === "higher" && v <= 0) return false;
    if (o.direction === "lower" && v < 0) return false;
    return true;
  });
}

/**
 * Compute scale-invariant weighted geometric-mean score vs baseline:
 *   ratio = exp(sum(w_i * ln(r_i)) / sum(w_i))
 * where r_i = val_i / base_i (higher) or base_i / val_i (lower).
 */
export function computeGeoMeanScore(candidate, baseline, objectives, maxRegressionPercent) {
  if (!hasValidObjectives(candidate, objectives) || !hasValidObjectives(baseline, objectives)) {
    return null;
  }
  let weightSum = 0;
  let logSum = 0;
  const perObjectiveGainPct = {};
  const perObjectiveRawPct = {};
  const violatedFloors = [];
  for (const obj of objectives) {
    const vc = candidate[obj.name];
    const vb = baseline[obj.name];
    if (vc <= 0 || vb <= 0) return null;
    const w = typeof obj.weight === "number" && Number.isFinite(obj.weight) && obj.weight > 0 ? obj.weight : 1;
    const r = obj.direction === "higher" ? vc / vb : vb / vc;
    weightSum += w;
    logSum += w * Math.log(r);
    const rawPct = (vc - vb) / Math.abs(vb) * 100;
    const gainPct = (r - 1) * 100;
    perObjectiveRawPct[obj.name] = rawPct;
    perObjectiveGainPct[obj.name] = gainPct;
    if (typeof maxRegressionPercent === "number" && maxRegressionPercent > 0) {
      const regressionPct = (1 - r) * 100;
      if (regressionPct > maxRegressionPercent) {
        violatedFloors.push({
          name: obj.name,
          regressionPct
        });
      }
    }
  }
  if (weightSum <= 0) return null;
  const ratio = Math.exp(logSum / weightSum);
  return {
    ratio,
    deltaPct: (ratio - 1) * 100,
    perObjectiveGainPct,
    perObjectiveRawPct,
    violatedFloors
  };
}
export function findValidBaseline(candidates, objectives) {
  return candidates.find(c => hasValidObjectives(c.values, objectives)) ?? null;
}
export function findGeoMeanBest(candidates, objectives, maxRegressionPercent) {
  const baseline = findValidBaseline(candidates, objectives);
  if (!baseline) return null;
  let best = baseline;
  let bestScore = computeGeoMeanScore(baseline.values, baseline.values, objectives, maxRegressionPercent);
  if (!bestScore) return null;
  for (const c of candidates) {
    const sc = computeGeoMeanScore(c.values, baseline.values, objectives, maxRegressionPercent);
    if (!sc || sc.violatedFloors.length > 0) continue;
    if (sc.ratio > bestScore.ratio) {
      best = c;
      bestScore = sc;
    }
  }
  return {
    baseline,
    best,
    score: bestScore
  };
}
export function classifyGeoMeanCandidate(candidate, existingKept, objectives, maxRegressionPercent, keepOnTie = false) {
  if (!hasValidObjectives(candidate, objectives)) {
    return {
      status: "discard",
      score: null,
      reason: "invalid or zero objective value"
    };
  }
  const bestSoFar = findGeoMeanBest(existingKept, objectives, maxRegressionPercent);
  if (!bestSoFar) {
    // First valid baseline!
    const selfScore = computeGeoMeanScore(candidate, candidate, objectives, null);
    return {
      status: "keep",
      score: selfScore
    };
  }
  const score = computeGeoMeanScore(candidate, bestSoFar.baseline.values, objectives, maxRegressionPercent);
  if (!score) {
    return {
      status: "discard",
      score: null,
      reason: "invalid objective ratio"
    };
  }
  if (score.violatedFloors.length > 0) {
    const desc = score.violatedFloors.map(f => `${f.name} (-${f.regressionPct.toFixed(1)}%)`).join(", ");
    return {
      status: "discard",
      score,
      reason: `exceeded max regression floor: ${desc}`
    };
  }
  const improvementPct = (score.ratio / bestSoFar.score.ratio - 1) * 100;
  const minDelta = objectives.reduce((m, o) => Math.max(m, o.minDeltaPercent ?? 0), 0);
  if (score.ratio > bestSoFar.score.ratio && (minDelta <= 0 || improvementPct >= minDelta)) {
    return {
      status: "keep",
      score
    };
  }
  if (keepOnTie && Math.abs(improvementPct) < 1e-6) {
    return {
      status: "keep",
      score
    };
  }
  return {
    status: "discard",
    score,
    reason: improvementPct > 0 ? `geo-mean gain +${improvementPct.toFixed(2)}% below min_delta_percent (${minDelta}%)` : `geo-mean ${score.deltaPct >= 0 ? "+" : ""}${score.deltaPct.toFixed(1)}% did not beat best (${bestSoFar.score.deltaPct >= 0 ? "+" : ""}${bestSoFar.score.deltaPct.toFixed(1)}%)`
  };
}

// ---------------------------------------------------------------------------
// Full Pareto frontier mode
// ---------------------------------------------------------------------------

export function dominates(a, b, objectives) {
  let strictlyBetterOnOne = false;
  for (const obj of objectives) {
    const va = a[obj.name];
    const vb = b[obj.name];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return false;
    if (!isAtLeastAsGood(va, vb, obj.direction)) return false;
    if (isStrictlyBetter(va, vb, obj.direction)) strictlyBetterOnOne = true;
  }
  return strictlyBetterOnOne;
}
function isExactTie(a, b, objectives) {
  return objectives.every(o => a[o.name] === b[o.name]);
}
function clearsNoiseMargin(candidate, existing, objectives) {
  for (const obj of objectives) {
    const vc = candidate[obj.name];
    const ve = existing[obj.name];
    if (!Number.isFinite(vc) || !Number.isFinite(ve)) continue;
    if (!isStrictlyBetter(vc, ve, obj.direction)) continue;
    const minPct = obj.minDeltaPercent ?? 0;
    if (minPct <= 0 || ve === 0) return true;
    const relPct = Math.abs(vc - ve) / Math.abs(ve) * 100;
    if (relPct >= minPct) return true;
  }
  return false;
}
export function classifyCandidate(candidate, currentFrontier, objectives, keepOnTie = false) {
  if (!hasValidObjectives(candidate, objectives)) {
    return {
      status: "discard",
      dominatedBy: [],
      isTie: false
    };
  }
  const dominatedBy = [];
  for (const existing of currentFrontier) {
    if (dominates(existing.values, candidate, objectives)) {
      dominatedBy.push(existing.run);
    }
  }
  if (dominatedBy.length > 0) {
    return {
      status: "discard",
      dominatedBy,
      isTie: false
    };
  }
  if (!keepOnTie) {
    const tied = currentFrontier.filter(e => isExactTie(e.values, candidate, objectives));
    if (tied.length > 0) {
      return {
        status: "discard",
        dominatedBy: tied.map(t => t.run),
        isTie: true
      };
    }
    const hasNoiseMargin = objectives.some(o => (o.minDeltaPercent ?? 0) > 0);
    if (hasNoiseMargin && currentFrontier.length > 0) {
      const withinNoiseOf = currentFrontier.filter(e => !clearsNoiseMargin(candidate, e.values, objectives));
      if (withinNoiseOf.length > 0) {
        return {
          status: "discard",
          dominatedBy: withinNoiseOf.map(w => w.run),
          isTie: true
        };
      }
    }
  }
  const dominatedRuns = currentFrontier.filter(existing => dominates(candidate, existing.values, objectives)).map(existing => existing.run);
  return {
    status: "keep",
    dominatedRuns
  };
}
export function computeParetoFrontier(candidates, objectives) {
  let frontier = [];
  for (const c of candidates) {
    if (!hasValidObjectives(c.values, objectives)) continue;
    const verdict = classifyCandidate(c.values, frontier, objectives, false);
    if (verdict.status === "keep") {
      const pruned = new Set(verdict.dominatedRuns);
      frontier = [...frontier.filter(f => !pruned.has(f.run)), c];
    }
  }
  const champions = {};
  for (const obj of objectives) {
    let best = null;
    for (const pt of frontier) {
      if (!best || isStrictlyBetter(pt.values[obj.name], best.values[obj.name], obj.direction)) {
        best = pt;
      }
    }
    if (best) champions[obj.name] = best;
  }
  return {
    objectives: [...objectives],
    frontier,
    champions
  };
}
export function findCrossoverPair(pf) {
  const entries = Object.entries(pf.champions);
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [objA, candA] = entries[i];
      const [objB, candB] = entries[j];
      if (candA.run !== candB.run) {
        return {
          left: candA,
          leftObjective: objA,
          right: candB,
          rightObjective: objB
        };
      }
    }
  }
  return null;
}
export function buildParetoCandidates(results, segment, primaryName) {
  return results.flatMap((r, i) => r.segment === segment && r.status === 'keep' ? [{
    run: i + 1,
    commit: r.commit,
    description: r.description,
    values: {
      [primaryName]: r.metric,
      ...(r.metrics ?? {})
    }
  }] : []);
}
export const evaluateGeoMeanKnee = classifyGeoMeanCandidate;
