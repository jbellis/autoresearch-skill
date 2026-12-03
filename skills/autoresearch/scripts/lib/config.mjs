import * as fs from 'node:fs';
import { sessionFilePath } from './paths.mjs';
import { writeFileAtomic } from './jsonl.mjs';
import { resolveSecondaryDirection } from './projection.mjs';
export function readConfig(root, warnings) {
  try {
    const c = JSON.parse(fs.readFileSync(sessionFilePath(root, 'config'), 'utf8'));
    if (!c || typeof c !== 'object' || Array.isArray(c)) return {};
    if ('workingDir' in c) {
      if (Array.isArray(warnings)) warnings.push('workingDir is ignored; use --cwd.');else if (typeof warnings === 'function') warnings('workingDir is ignored; use --cwd.');
    }
    const {
      workingDir,
      compactAtPercent,
      compactAtTokens,
      ...rest
    } = c;
    return rest;
  } catch {
    return {};
  }
}
export function writeConfigPatch(root, patch) {
  const {
    workingDir,
    compactAtPercent,
    compactAtTokens,
    ...safe
  } = patch;
  const next = {
    ...readConfig(root),
    ...safe
  };
  writeFileAtomic(sessionFilePath(root, 'config'), JSON.stringify(next, null, 2) + '\n');
  return next;
}
const positive = (x, fallback) => typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : fallback;
export function readExperimentTimeGoalSeconds(root) {
  return positive(readConfig(root).experimentTimeGoalSeconds, 300);
}
export function readTimeouts(root) {
  const c = readConfig(root);
  return {
    timeoutSeconds: positive(c.timeoutSeconds, 600),
    checksTimeoutSeconds: positive(c.checksTimeoutSeconds, 300)
  };
}
function readMaxExperiments(root) {
  const v = positive(readConfig(root).maxIterations, null);
  return v === null ? null : Math.floor(v);
}
function readCompactEvery(root) {
  const v = positive(readConfig(root).compactEvery, null);
  return v === null ? null : Math.floor(v);
}
export function refreshConfigLimits(cwd, state) {
  const cfg = readConfig(cwd);
  state.informationalMetrics = Array.isArray(cfg.informationalMetrics) ? [...new Set(cfg.informationalMetrics.filter(x => typeof x === 'string' && x.trim().length > 0).map(x => x.trim()))] : [];
  state.noisePercent = typeof cfg.noisePercent === 'number' && Number.isFinite(cfg.noisePercent) && cfg.noisePercent > 0 ? cfg.noisePercent : null;
  state.maxExperiments = readMaxExperiments(cwd);
  state.compactEvery = readCompactEvery(cwd);
  state.experimentTimeGoalSeconds = readExperimentTimeGoalSeconds(cwd);
  Object.assign(state, readTimeouts(cwd));
  if (cfg.selectionStrategy === "geomean" || cfg.selectionStrategy === "pareto") {
    state.selectionStrategy = cfg.selectionStrategy;
  }
  if (cfg.maxRegressionPercent === null) {
    state.maxRegressionPercent = null;
  } else if (typeof cfg.maxRegressionPercent === "number" && Number.isFinite(cfg.maxRegressionPercent) && cfg.maxRegressionPercent > 0) {
    state.maxRegressionPercent = cfg.maxRegressionPercent;
  }

  // Apply per-metric direction overrides to primary, objectives, and secondary metrics
  if (cfg.objectiveDirections && typeof cfg.objectiveDirections === "object") {
    const primaryDir = cfg.objectiveDirections[state.metricName];
    if (primaryDir === "lower" || primaryDir === "higher") state.bestDirection = primaryDir;
    for (const sm of state.secondaryMetrics) {
      const d = cfg.objectiveDirections[sm.name];
      if (d === "lower" || d === "higher") sm.direction = d;
    }
  }

  // Unified metric-weight model: any metric with weight > 0 becomes an active objective;
  // weight === 0 unselects it back to monitor-only.
  if (cfg.objectiveWeights && typeof cfg.objectiveWeights === "object") {
    const known = new Map();
    known.set(state.metricName, {
      name: state.metricName,
      unit: state.metricUnit,
      direction: state.bestDirection,
      weight: 1
    });
    for (const obj of state.objectives) {
      known.set(obj.name, {
        ...obj
      });
    }
    for (const sm of state.secondaryMetrics) {
      if (!known.has(sm.name)) {
        known.set(sm.name, {
          name: sm.name,
          unit: sm.unit,
          direction: resolveSecondaryDirection(sm, state.bestDirection),
          weight: 0
        });
      }
    }
    const nextActive = [];
    for (const [name, def] of known.entries()) {
      const overrideDir = cfg.objectiveDirections?.[name];
      const dir = overrideDir === "lower" || overrideDir === "higher" ? overrideDir : def.direction;
      const w = cfg.objectiveWeights[name];
      const effWeight = typeof w === "number" && Number.isFinite(w) ? w : state.objectives.find(o => o.name === name)?.weight ?? (name === state.metricName ? 1 : 0);
      if (effWeight > 0) {
        nextActive.push({
          ...def,
          direction: dir,
          weight: effWeight
        });
      }
    }
    if (nextActive.length >= 2) {
      state.objectives = nextActive;
    } else if (nextActive.length === 1) {
      // Single active objective -> collapse cleanly back to single-metric mode
      state.objectives = [];
      state.metricName = nextActive[0].name;
      state.metricUnit = nextActive[0].unit ?? "";
      state.bestDirection = nextActive[0].direction;
    }
  } else if (cfg.objectiveDirections && typeof cfg.objectiveDirections === "object") {
    for (const obj of state.objectives) {
      const d = cfg.objectiveDirections[obj.name];
      if (d === "lower" || d === "higher") obj.direction = d;
    }
  }
}
