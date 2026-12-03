/**
 * Deterministic compaction summary for autoresearch sessions.
 *
 * Replaces the default LLM-generated summary with a synthesized view of
 * persisted state — experiment rules, ideas backlog, and recent runs.
 * Everything that matters between iterations already lives on disk, so we
 * skip the LLM call entirely and keep the summary lossless on what counts.
 */

import { readConfig } from "./config.mjs";
import * as fs from "node:fs";
import * as path from "node:path";
import { reconstructJsonlState, firstSuccessfulRun, firstComparableBaseline } from "./jsonl.mjs";
import { sessionFilePath } from "./paths.mjs";
import { timingSummary } from "./timing.mjs";
const RECENT_RUN_LIMIT = 50;
export function autoresearchSummaryPathsFor(workDir) {
  return {
    workDir,
    jsonlPath: sessionFilePath(workDir, "log"),
    mdPath: sessionFilePath(workDir, "prompt"),
    ideasPath: sessionFilePath(workDir, "ideas")
  };
}

/**
 * Build the full compaction summary text from persisted autoresearch state.
 * Returns a markdown string that is itself the entire compaction summary.
 */
export function buildAutoresearchCompactionSummary(paths) {
  const state = loadState(paths.jsonlPath);
  const explicit = paths.maxIterations;
  const configured = paths.workDir ? readConfig(paths.workDir).maxIterations : null;
  const maxIterations = Number.isInteger(explicit) && explicit > 0 ? explicit : typeof configured === 'number' && Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : null;
  const count = currentSegmentRuns(state).length;
  const limit = maxIterations !== null && count >= maxIterations ? `Iteration limit reached (${count} / ${maxIterations} runs). Do not start another experiment unless maxIterations is raised in .auto/config.json.` : null;
  const recent = recentRunsSection(state, paths.workDir, paths.jsonlPath, paths.runs ?? paths.recentRuns ?? RECENT_RUN_LIMIT, { report: paths.report });
  const sections = paths.report ? ['# Autoresearch Report', sessionSection(state), milestonesSection(state), recent] : [headerSection(limit), sessionSection(state), milestonesSection(state), rulesSection(paths.workDir, paths.mdPath), ideasSection(paths.workDir, paths.ideasPath), recent, nextStepSection(limit)];
  return sections.filter(Boolean).join("\n\n");
}
function loadState(jsonlPath) {
  return reconstructJsonlState(readFileOrEmpty(jsonlPath));
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function headerSection(limit) {
  return ["# Autoresearch Compaction Summary", "", "The conversation history was discarded; the persisted autoresearch state below is the source of truth.", limit ? "The iteration limit for this segment has been reached; use the persisted state below to report or finalize." : "Continue the experiment loop using only what is included here plus the live tools."].join("\n");
}
function sessionSection(state) {
  const runs = currentSegmentRuns(state);
  const lines = ["## Session", "", `Goal: ${state.name ?? "—"}`, `Metric: ${state.metricName} — ${state.bestDirection} is better`, runCountLine(runs), ...baselineAndBestLines(runs, state)];
  return lines.join("\n");
}
function currentSegmentRuns(state) {
  return state.results.filter(run => run.segment === state.currentSegment);
}
function runCountLine(runs) {
  if (runs.length === 0) return "Runs so far: 0";
  const counts = countByStatus(runs);
  const parts = [`${counts.keep} keep`, counts.discard ? `${counts.discard} discard` : "", counts.crash ? `${counts.crash} crash` : "", counts.checks_failed ? `${counts.checks_failed} checks_failed` : ""].filter(Boolean);
  return `Runs so far: ${runs.length} (${parts.join(" · ")})`;
}
function countByStatus(runs) {
  const counts = {
    keep: 0,
    discard: 0,
    crash: 0,
    checks_failed: 0
  };
  for (const run of runs) counts[run.status]++;
  return counts;
}
function baselineAndBestLines(runs, state) {
  const unit = state.metricUnit;
  const baseline = runs.find(run => run.status === "keep" && Number.isFinite(run.metric));
  if (!baseline) return [];
  const lines = [`Baseline (#${baseline.run}): ${formatMetricWithUnit(baseline.metric, unit)}`];
  const best = bestRun(runs, state.bestDirection);
  if (best && best.run !== baseline.run) {
    let bestLine = `Best     (#${best.run}): ${formatMetricWithUnit(best.metric, unit)}${formatDelta(best.metric, baseline.metric)}`;
    const original = firstComparableBaseline(state.results, state.metricName, state.metricUnit, state.bestDirection);
    if (original && original.segment !== state.currentSegment && original.metric !== 0) {
      const pct = (best.metric - original.metric) / Math.abs(original.metric) * 100;
      bestLine += ` (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% from first baseline)`;
    }
    lines.push(bestLine);
  }
  return lines;
}

/** Synthesize kept milestones + findings so stale prompt.md prose never hides actual progress. */
function milestonesSection(state) {
  const kept = currentSegmentRuns(state).filter(run => run.status === "keep" && Number.isFinite(run.metric));
  if (kept.length <= 1) return "";
  const baseline = kept[0];
  const lines = kept.slice(-15).map(run => {
    const finding = typeof run.asi?.finding === "string" && run.asi.finding.trim() ? ` — ${run.asi.finding.trim().slice(0, 180)}` : "";
    return `- #${run.run} ${formatMetricWithUnit(run.metric, state.metricUnit)}${formatDelta(run.metric, baseline.metric)}: ${run.description || "(no description)"}${finding}`;
  });
  return `## Kept Milestones (current segment)\n\n${lines.join("\n")}`;
}
function formatMetricWithUnit(value, unit) {
  return `${formatMetric(value)}${unit}`;
}
function bestRun(runs, direction) {
  const kept = runs.filter(run => run.status === "keep" && Number.isFinite(run.metric));
  if (kept.length === 0) return null;
  return kept.reduce((best, run) => isBetter(run.metric, best.metric, direction) ? run : best);
}
function isBetter(value, current, direction) {
  return direction === "lower" ? value < current : value > current;
}
function readablePath(workDir, filePath) {
  const relative = path.relative(workDir, filePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return filePath;
  return relative;
}
function rulesSection(workDir, mdPath) {
  const content = readTrimmedFile(mdPath);
  if (!content) return "";
  return `## Experiment Rules (${readablePath(workDir, mdPath)})\n\n${content}`;
}
function ideasSection(workDir, ideasPath) {
  const content = readTrimmedFile(ideasPath);
  if (!content) return "";
  return `## Ideas Backlog (${readablePath(workDir, ideasPath)})\n\n${content}`;
}
function recentRunsSection(state, workDir, jsonlPath, limit = RECENT_RUN_LIMIT, opts = {}) {
  const runs = state.results.slice(-limit);
  if (runs.length === 0) {
    return opts.report ? "## Recent Runs\n\nNo runs yet." : "## Recent Runs\n\nNo runs yet — start with the first hypothesis.";
  }
  const lines = runs.map(run => formatRunLine(run, baselineFor(run, state.results)));
  return [`## Recent Runs (last ${runs.length})`, "", "Format: `#run status metric (delta) | desc | hyp: ... | next: ... | rollback: ...`", "", ...lines, "", `If you need more details, read additional lines from ${readablePath(workDir, jsonlPath)}.`].join("\n");
}
function nextStepSection(limit) {
  if (limit) return `## Next Step\n\n${limit}`;
  return ["## Next Step", "", "Pick the most promising hypothesis (from the ideas backlog or the latest `next:` hints in recent runs)", "and run the next experiment immediately. Do not stop until interrupted."].join("\n");
}

// ---------------------------------------------------------------------------
// Recent runs
// ---------------------------------------------------------------------------

/** Failed attempts never establish or compare against a baseline. */
function baselineFor(run, all) {
  if (run.status === "crash" || run.status === "checks_failed") return null;
  return firstSuccessfulRun(all, run.segment)?.metric ?? null;
}
function formatRunLine(run, baseline) {
  const head = `#${run.run} ${padStatus(run.status)} ${formatMetric(run.metric)}${formatDelta(run.metric, baseline)}`;
  const parts = [head, formatDescription(run), ...(run.timing ? [timingSummary(run.timing)] : []), ...formatAsiFields(run.asi)];
  return parts.filter(Boolean).join(" | ");
}
function padStatus(status) {
  return status.padEnd(STATUS_WIDTH);
}
const STATUS_WIDTH = "checks_failed".length;
function formatMetric(value) {
  if (!Number.isFinite(value)) return "—";
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2);
}
function formatDelta(value, baseline) {
  if (baseline === null || baseline === 0 || value === baseline) return "";
  const pct = (value - baseline) / baseline * 100;
  const sign = pct > 0 ? "+" : "";
  return ` (${sign}${pct.toFixed(1)}%)`;
}
function formatDescription(run) {
  return run.description ? `desc: ${run.description}` : "";
}
function formatAsiFields(asi) {
  if (!asi) return [];
  return [formatAsiField(asi, "hypothesis", "hyp"), formatAsiField(asi, "next_action_hint", "next"), formatAsiField(asi, "rollback_reason", "rollback")];
}
function formatAsiField(asi, key, label) {
  const value = asi[key];
  if (typeof value !== "string" || value.trim() === "") return "";
  return `${label}: ${value.trim()}`;
}

// ---------------------------------------------------------------------------
// File IO
// ---------------------------------------------------------------------------

function readTrimmedFile(filePath) {
  return readFileOrEmpty(filePath).trim();
}
function readFileOrEmpty(filePath) {
  if (!fs.existsSync(filePath)) return "";
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}
export function buildDeterministicSummary(root, opts = {}) {
  return buildAutoresearchCompactionSummary({
    ...autoresearchSummaryPathsFor(root),
    ...opts
  });
}
