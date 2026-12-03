import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { appendJsonlLine, hasAutoresearchConfigHeader } from "./jsonl.mjs";
import { hookScriptPath, sessionFilePath } from "./paths.mjs";
import { findBaselineMetric } from "./confidence.mjs";
const TIMEOUT_MS = 30_000;
const STDOUT_MAX_BYTES = 8 * 1024;
const TRUNCATION_MARKER = "\n…[truncated: hook stdout exceeded 8KB]";
const NEWLINE = 0x0a;
const UTF8_CONT_MASK = 0xc0;
const UTF8_CONT = 0x80; // continuation byte: 10xxxxxx
const UTF8_LEAD = 0xc0; // multi-byte leader: 11xxxxxx

/** Trim at the last newline, falling back to the last complete UTF-8 character. */
function truncateAtBoundary(buf) {
  const newlineEnd = buf.lastIndexOf(NEWLINE);
  if (newlineEnd >= 0) return buf.subarray(0, newlineEnd + 1);
  let end = buf.length;
  while (end > 0 && (buf[end - 1] & UTF8_CONT_MASK) === UTF8_CONT) end--;
  if (end > 0 && (buf[end - 1] & UTF8_CONT_MASK) === UTF8_LEAD) end--;
  return buf.subarray(0, end);
}
function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
const notFired = {
  fired: false,
  stdout: "",
  stderr: "",
  exitCode: null,
  timedOut: false,
  durationMs: 0
};
export async function runHook(payload) {
  const script = hookScriptPath(payload.cwd, payload.event);
  if (!isExecutableFile(script)) return notFired;
  const t0 = Date.now();
  return new Promise(resolve => {
    const child = spawn("bash", [script], {
      cwd: payload.cwd,
      detached: true
    });
    let timedOut = false;
    let killTimer;
    const timeout = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      killTimer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 2000);
    }, TIMEOUT_MS);
    let stdout = "";
    let stdoutBytes = 0;
    let stdoutFull = false;
    let stderr = "";
    child.stdout.on("data", chunk => {
      if (stdoutFull) return;
      const remaining = STDOUT_MAX_BYTES - stdoutBytes;
      if (chunk.length <= remaining) {
        stdout += chunk.toString("utf8");
        stdoutBytes += chunk.length;
        return;
      }
      const kept = truncateAtBoundary(chunk.subarray(0, remaining));
      stdout += kept.toString("utf8") + TRUNCATION_MARKER;
      stdoutFull = true;
    });
    child.stderr.on("data", chunk => {
      stderr += chunk.toString("utf8");
    });
    const finish = (exitCode, extraErr = "") => {
      const combinedStderr = extraErr ? stderr ? `${stderr}\n${extraErr}` : extraErr : stderr;
      resolve({
        fired: true,
        stdout,
        stderr: combinedStderr,
        exitCode,
        timedOut,
        durationMs: Date.now() - t0
      });
    };
    child.on("error", err => finish(null, err.message));
    child.on("close", code => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      finish(code);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}
export function steerMessageFor(stage, result) {
  if (!result.fired) return null;
  if (result.timedOut) return `[${stage} hook timed out after ${TIMEOUT_MS / 1000}s]`;
  if (result.exitCode !== 0) {
    const parts = [`[${stage} hook exited ${result.exitCode}]`];
    const err = result.stderr.trim();
    const out = result.stdout.trim();
    if (err) parts.push(err);
    if (out) parts.push(out);
    return parts.join("\n");
  }
  return result.stdout.trim() || null;
}
export function hookLogEntry(stage, result) {
  return {
    type: "hook",
    stage,
    exit_code: result.exitCode,
    duration_ms: result.durationMs,
    stdout_bytes: Buffer.byteLength(result.stdout, "utf8"),
    timed_out: result.timedOut
  };
}
function hasConfigHeader(jsonlPath) {
  if (!fs.existsSync(jsonlPath)) return false;
  try {
    return hasAutoresearchConfigHeader(fs.readFileSync(jsonlPath, "utf-8"));
  } catch {
    return false;
  }
}
export function appendHookLogEntryIfConfigured(jsonlPath, stage, result) {
  if (!result.fired) return false;
  if (!hasConfigHeader(jsonlPath)) return false;
  try {
    appendJsonlLine(jsonlPath, hookLogEntry(stage, result));
    return true;
  } catch {
    return false;
  }
}
export function buildSessionSnapshot(state) {
  const kept = state.results.filter(r => r.segment === state.currentSegment && r.status === 'keep');
  return {
    metric_name: state.metricName,
    metric_unit: state.metricUnit,
    direction: state.bestDirection,
    baseline_metric: findBaselineMetric(state.results, state.currentSegment),
    best_metric: kept.length ? state.bestDirection === 'lower' ? Math.min(...kept.map(r => r.metric)) : Math.max(...kept.map(r => r.metric)) : null,
    run_count: state.results.length,
    goal: state.name ?? ''
  };
}
export async function fireHook(payload) {
  const result = await runHook(payload);
  appendHookLogEntryIfConfigured(sessionFilePath(payload.cwd, 'log'), payload.event, result);
  return steerMessageFor(payload.event, result);
}
