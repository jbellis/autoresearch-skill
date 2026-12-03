import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";
import { appendHookLogEntryIfConfigured } from "../skills/autoresearch/scripts/lib/hooks.mjs";
import { extractAutoresearchSessionName, hasAutoresearchConfigHeader, isAutoresearchConfigEntry, isAutoresearchRunEntry, parseJsonlEntry, reconstructJsonlState } from "../skills/autoresearch/scripts/lib/jsonl.mjs";
test("hook entries are skipped when identifying run entries", () => {
  const hookEntry = parseJsonlEntry('{"type":"hook","stage":"before","exit_code":0}');
  const runEntry = parseJsonlEntry('{"run":1,"metric":42}');
  assert.equal(isAutoresearchConfigEntry(hookEntry), false);
  assert.equal(isAutoresearchRunEntry(hookEntry), false);
  assert.equal(isAutoresearchRunEntry(runEntry), true);
});
test("hook-only jsonl does not count as having a config header", () => {
  const jsonl = '{"type":"hook","stage":"before","exit_code":0}\n';
  assert.equal(hasAutoresearchConfigHeader(jsonl), false);
});
test("session name comes from the first config entry, not the first line", () => {
  const jsonl = ['{"type":"hook","stage":"before","exit_code":0}', '{"type":"config","name":"Hook-safe session","metricName":"total_ms","metricUnit":"ms","bestDirection":"lower"}', '{"run":1,"commit":"abc1234","metric":10,"status":"keep","description":"baseline","timestamp":1,"metrics":{}}'].join("\n");
  assert.equal(hasAutoresearchConfigHeader(jsonl), true);
  assert.equal(extractAutoresearchSessionName(jsonl), "Hook-safe session");
});
test("reconstructJsonlState ignores hooks and preserves run segments", () => {
  const jsonl = ['{"type":"config","name":"Segmented session","metricName":"total_ms","metricUnit":"ms","bestDirection":"lower"}', '{"type":"hook","stage":"before","exit_code":0}', '{"run":1,"commit":"aaa1111","metric":10,"status":"keep","description":"baseline","timestamp":1,"metrics":{"compile_ms":4}}', '{"type":"hook","stage":"after","exit_code":0}', '{"type":"config","name":"Segmented session","metricName":"total_ms","metricUnit":"ms","bestDirection":"lower"}', '{"type":"hook","stage":"before","exit_code":0}', '{"run":2,"commit":"bbb2222","metric":7,"status":"keep","description":"new baseline","timestamp":2,"metrics":{"render_ms":2}}'].join("\n");
  const state = reconstructJsonlState(jsonl);
  assert.equal(state.results.length, 2);
  assert.deepEqual(state.results.map(result => result.metric), [10, 7]);
  assert.deepEqual(state.results.map(result => result.segment), [0, 1]);
  assert.equal(state.currentSegment, 1);
  assert.deepEqual(state.secondaryMetrics.map(metric => metric.name), ["render_ms"]);
});
test("hook observability does not create jsonl before config exists", () => {
  const tempDir = fs.mkdtempSync(path.join(tmpdir(), "pi-autoresearch-hooks-"));
  const jsonlPath = path.join(tempDir, "autoresearch.jsonl");
  const result = {
    fired: true,
    stdout: "",
    stderr: "",
    exitCode: 0,
    timedOut: false,
    durationMs: 5
  };
  try {
    assert.equal(appendHookLogEntryIfConfigured(jsonlPath, "before", result), false);
    assert.equal(fs.existsSync(jsonlPath), false);
    fs.writeFileSync(jsonlPath, '{"type":"hook","stage":"before","exit_code":0}\n');
    assert.equal(appendHookLogEntryIfConfigured(jsonlPath, "after", result), false);
    assert.equal(fs.readFileSync(jsonlPath, "utf-8"), '{"type":"hook","stage":"before","exit_code":0}\n');
  } finally {
    fs.rmSync(tempDir, {
      recursive: true,
      force: true
    });
  }
});
test('torn append and atomic learning update preserve records', async () => {
  const {
    appendJsonlLine,
    appendPrevLearningToLog
  } = await import('../skills/autoresearch/scripts/lib/jsonl.mjs');
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'jsonl-'));
  try {
    const file = path.join(dir, '.auto/log.jsonl');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, '{"run":1,"asi":{"finding":"yes"}}');
    appendJsonlLine(file, {
      run: 2
    });
    appendPrevLearningToLog(dir, 1, 'lesson');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(lines.length, 2);
    assert.deepEqual(lines[0].asi, {
      finding: 'yes',
      learning: 'lesson'
    });
    assert.equal(lines[1].run, 2);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['log.jsonl']);
  } finally {
    fs.rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('early exit hook tolerates closed stdin', async () => {
  const {
    runHook
  } = await import('../skills/autoresearch/scripts/lib/hooks.mjs');
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'hook-'));
  try {
    const script = path.join(dir, '.auto/hooks/before.sh');
    fs.mkdirSync(path.dirname(script), {
      recursive: true
    });
    fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', {
      mode: 0o755
    });
    const result = await runHook({
      cwd: dir,
      event: 'before',
      data: 'x'.repeat(1000000)
    });
    assert.equal(result.exitCode, 0);
  } finally {
    fs.rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('timed out hook terminates its process group', {
  timeout: 38000
}, async () => {
  const {
    runHook
  } = await import('../skills/autoresearch/scripts/lib/hooks.mjs');
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'hook-timeout-'));
  try {
    const script = path.join(dir, '.auto/hooks/before.sh');
    fs.mkdirSync(path.dirname(script), {
      recursive: true
    });
    fs.writeFileSync(script, "#!/bin/bash\ntrap '' TERM\nsleep 100 &\nwait\n", {
      mode: 0o755
    });
    const result = await runHook({
      cwd: dir,
      event: 'before'
    });
    assert.equal(result.timedOut, true);
    assert.ok(result.durationMs >= 30000 && result.durationMs < 37000);
  } finally {
    fs.rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('objective weights and noise margins survive reconstruction', () => {
  const state = reconstructJsonlState(JSON.stringify({type:'config', objectives:[
    {name:'a', direction:'lower', weight:3, minDeltaPercent:0.2},
    {name:'b', direction:'higher', weight:2, min_delta_percent:1.5}
  ]}));
  assert.deepEqual(state.objectives.map(({weight,minDeltaPercent}) => ({weight,minDeltaPercent})), [
    {weight:3,minDeltaPercent:0.2}, {weight:2,minDeltaPercent:1.5}
  ]);
});

test('hook log append repairs missing trailing newline', () => {
  const dir=fs.mkdtempSync(path.join(tmpdir(),'hook-torn-'));
  try {
    const file=path.join(dir,'log.jsonl');
    fs.writeFileSync(file, JSON.stringify({type:'config',name:'test'}));
    assert.equal(appendHookLogEntryIfConfigured(file,'before',{fired:true,stdout:'',exitCode:0,durationMs:1,timedOut:false}),true);
    assert.deepEqual(fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse).map(x=>x.type), ['config','hook']);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
