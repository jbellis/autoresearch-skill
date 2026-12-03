import * as fs from "node:fs";
import { randomBytes } from "node:crypto";
import { sessionFilePath, ensureParentDir } from "./paths.mjs";
import { parseTiming } from "./timing.mjs";

/** The first kept, finite measurement is the baseline; failures never are. */
export function firstSuccessfulRun(runs, segment) {
  return runs.find(run => run.segment === segment && run.status === "keep" && Number.isFinite(run.metric));
}

/** Compare resets only when metric identity, unit and direction still agree. */
export function firstComparableBaseline(runs, metricName, metricUnit, direction) {
  return runs.find(run => run.status === "keep" && Number.isFinite(run.metric) && run.metricName === metricName && run.metricUnit === metricUnit && run.direction === direction);
}
const DEFAULT_METRIC_NAME = "metric";
const DEFAULT_METRIC_UNIT = "";
const DEFAULT_DIRECTION = "lower";
function isObjectRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonEmptyLines(text) {
  return text.split("\n").filter(Boolean);
}
function inferMetricUnit(name) {
  if (name.endsWith("µs")) return "µs";
  if (name.endsWith("_ms")) return "ms";
  if (name.endsWith("_s") || name.endsWith("_sec")) return "s";
  if (name.endsWith("_kb")) return "kb";
  if (name.endsWith("_mb")) return "mb";
  return "";
}
function metricMapFrom(value) {
  if (!isObjectRecord(value)) return {};
  const metrics = {};
  for (const [name, metric] of Object.entries(value)) {
    if (typeof metric === "number") metrics[name] = metric;
  }
  return metrics;
}
function statusFrom(value) {
  if (value === "discard") return "discard";
  if (value === "crash") return "crash";
  if (value === "checks_failed") return "checks_failed";
  return "keep";
}
function directionFrom(value) {
  return value === "higher" ? "higher" : DEFAULT_DIRECTION;
}
function asiFrom(value) {
  return isObjectRecord(value) ? value : undefined;
}
function objectivesFrom(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (!isObjectRecord(item) || typeof item.name !== "string" || !item.name.trim()) continue;
    const obj = {
      name: item.name.trim(),
      unit: typeof item.unit === "string" ? item.unit : "",
      direction: item.direction === "higher" ? "higher" : "lower"
    };
    if (typeof item.weight === "number" && Number.isFinite(item.weight) && item.weight > 0) {
      obj.weight = item.weight;
    }
    const minDelta = typeof item.minDeltaPercent === "number" ? item.minDeltaPercent : item.min_delta_percent;
    if (typeof minDelta === "number" && Number.isFinite(minDelta) && minDelta > 0) {
      obj.minDeltaPercent = minDelta;
    }
    out.push(obj);
  }
  return out;
}
function reconstructedState() {
  return {
    sessionId: null,
    initialHeads: [],
    currentSegmentStartedAt: null,
    name: null,
    metricName: DEFAULT_METRIC_NAME,
    metricUnit: DEFAULT_METRIC_UNIT,
    bestDirection: DEFAULT_DIRECTION,
    objectives: [],
    currentSegment: 0,
    results: [],
    secondaryMetrics: []
  };
}
function updateConfig(state, entry) {
  if (typeof entry.session_id === "string") state.sessionId = entry.session_id;
  if (typeof entry.initial_head === "string" && !state.initialHeads.includes(entry.initial_head)) state.initialHeads.push(entry.initial_head);
  state.currentSegmentStartedAt = typeof entry.timestamp === "number" ? entry.timestamp : null;
  if (typeof entry.name === "string") state.name = entry.name;
  if (typeof entry.metricName === "string") state.metricName = entry.metricName;
  if (typeof entry.metricUnit === "string") state.metricUnit = entry.metricUnit;
  state.bestDirection = directionFrom(entry.bestDirection);
  state.objectives = objectivesFrom(entry.objectives);
}
function nextSegment(state, segment) {
  if (state.results.length === 0) return segment;
  state.secondaryMetrics = [];
  return segment + 1;
}
function runFrom(entry, segment) {
  return {
    run: typeof entry.run === "number" ? entry.run : 0,
    commit: typeof entry.commit === "string" ? entry.commit : "",
    metric: typeof entry.metric === "number" ? entry.metric : 0,
    metrics: metricMapFrom(entry.metrics),
    status: statusFrom(entry.status),
    description: typeof entry.description === "string" ? entry.description : "",
    timestamp: typeof entry.timestamp === "number" ? entry.timestamp : 0,
    segment,
    confidence: typeof entry.confidence === "number" ? entry.confidence : null,
    asi: asiFrom(entry.asi),
    timing: parseTiming(entry.timing)
  };
}
function registerSecondaryMetrics(state, metrics) {
  for (const name of Object.keys(metrics)) {
    if (state.secondaryMetrics.find(metric => metric.name === name)) continue;
    state.secondaryMetrics.push({
      name,
      unit: inferMetricUnit(name)
    });
  }
}
export function parseJsonlEntry(line) {
  try {
    const parsed = JSON.parse(line);
    return isObjectRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
export function isAutoresearchConfigEntry(entry) {
  return isObjectRecord(entry) && entry.type === "config";
}
export function isAutoresearchRunEntry(entry) {
  return isObjectRecord(entry) && (entry.type === undefined || entry.type === "run") && typeof entry.run === "number";
}
function firstConfigEntry(jsonlContent) {
  for (const line of nonEmptyLines(jsonlContent)) {
    const entry = parseJsonlEntry(line);
    if (isAutoresearchConfigEntry(entry)) return entry;
  }
  return null;
}
export function hasAutoresearchConfigHeader(jsonlContent) {
  return firstConfigEntry(jsonlContent) !== null;
}
export function extractAutoresearchSessionName(jsonlContent) {
  return firstConfigEntry(jsonlContent)?.name || "Autoresearch";
}
export function reconstructJsonlState(jsonlContent) {
  const state = reconstructedState();
  let segment = 0;
  for (const line of nonEmptyLines(jsonlContent)) {
    const entry = parseJsonlEntry(line);
    if (!entry) continue;
    if (isAutoresearchConfigEntry(entry)) {
      updateConfig(state, entry);
      segment = nextSegment(state, segment);
      state.currentSegment = segment;
      continue;
    }
    if (!isAutoresearchRunEntry(entry)) continue;
    const run = runFrom(entry, segment);
    run.metricName = state.metricName;
    run.metricUnit = state.metricUnit;
    run.direction = state.bestDirection;
    state.results.push(run);
    registerSecondaryMetrics(state, run.metrics);
  }
  return state;
}
export const reconstructFromJsonl = reconstructJsonlState;
export function readLogState(root) {
  try {
    return reconstructJsonlState(fs.readFileSync(sessionFilePath(root, 'log'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return reconstructJsonlState('');
    throw err;
  }
}
export function writeFileAtomic(file, content) {
  ensureParentDir(file);
  const tmp = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try {
      fs.unlinkSync(tmp);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}
export function appendJsonlLine(file, obj) {
  ensureParentDir(file);
  const fd = fs.openSync(file, 'a+');
  try {
    const size = fs.fstatSync(fd).size;
    const last = Buffer.alloc(1);
    if (size) fs.readSync(fd, last, 0, 1, size - 1);
    fs.writeSync(fd, (size && last[0] !== 10 ? '\n' : '') + JSON.stringify(obj) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function appendConfigEntry(root, payload) {
  appendJsonlLine(sessionFilePath(root, 'log'), {
    ...payload,
    type: 'config'
  });
}
export function appendRunEntry(root, entry) {
  appendJsonlLine(sessionFilePath(root, 'log'), entry);
}
export function appendPrevLearningToLog(root, runNumber, learning) {
  const file = sessionFilePath(root, 'log');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const e = parseJsonlEntry(lines[i]);
    if (e && e.run === runNumber) {
      e.asi = {
        ...(e.asi && typeof e.asi === 'object' && !Array.isArray(e.asi) ? e.asi : {}),
        learning
      };
      lines[i] = JSON.stringify(e);
      writeFileAtomic(file, lines.join('\n'));
      return;
    }
  }
}
