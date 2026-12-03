import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runSupervisedCommand } from '../skills/autoresearch/scripts/lib/supervisor.mjs';
const entry = fileURLToPath(new URL('../skills/autoresearch/scripts/lib/supervisor.mjs', import.meta.url));
function run(shellCmd, extra = {}) {
  return runSupervisedCommand({
    supervisorEntryPath: entry,
    cwd: process.cwd(),
    shellCmd,
    timeoutMs: 5000,
    ...extra
  });
}
test('normal exit and output', async () => {
  let out = '';
  const r = await run('echo hello; exit 7', { onStdoutChunk: x => out += x });
  assert.equal(r.exitCode, 7);
  assert.match(out, /hello/, JSON.stringify(r));
});
test('large stdout and stderr drain', async () => {
  let a = 0, b = 0;
  const r = await run('head -c 1200000 /dev/zero; head -c 1200000 /dev/zero >&2', {
    onStdoutChunk: x => a += x.length,
    onStderrChunk: x => b += x.length
  });
  assert.equal(r.exitCode, 0, JSON.stringify(r));
  assert.equal(a, 1200000);
  assert.equal(b, 1200000);
});
test('timeout and background output holder', async () => {
  let t = Date.now();
  let r = await run('sleep 60', { timeoutMs: 100 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t < 4000);
  t = Date.now();
  r = await run('sleep 60 & exit 0');
  assert.equal(r.exitCode, 0);
  assert.ok(Date.now() - t < 4000);
});
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = fn();
    if (value)
      return value;
    await wait(20);
  }
  throw new Error('timed out waiting for process state');
}
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH')
      return false;
    throw error;
  }
}
test('supervisor death makes parent kill the benchmark group', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supervisor-death-'));
  t.after(() => fs.rmSync(dir, {
    recursive: true,
    force: true
  }));
  const file = path.join(dir, 'pid');
  const promise = run(`echo $PPID > '${ file }'; exec sleep 60`, { timeoutMs: 10000 });
  const pid = await waitFor(() => fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')));
  process.kill(pid, 'SIGKILL');
  const result = await promise;
  assert.equal(result.supervisorFailed, true);
  assert.equal(isAlive(result.pgid), false);
});
test('wrapper group SIGKILL closes output and supervisor kills the grandchild', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supervisor-wrapper-'));
  t.after(() => fs.rmSync(dir, {
    recursive: true,
    force: true
  }));
  const file = path.join(dir, 'pid');
  const moduleUrl = new URL('../skills/autoresearch/scripts/lib/supervisor.mjs', import.meta.url).href;
  const command = `sleep 60 & echo $! > '${ file }'; while :; do printf 'continuous output\\n'; done`;
  const script = `import fs from 'node:fs'; import {runSupervisedCommand} from ${ JSON.stringify(moduleUrl) }; const out=fs.createWriteStream(null,{fd:1,autoClose:false}); out.on('error',()=>{}); await runSupervisedCommand({supervisorEntryPath:${ JSON.stringify(entry) },cwd:${ JSON.stringify(process.cwd()) },shellCmd:${ JSON.stringify(command) },timeoutMs:30000,onStdoutChunk:chunk=>out.write(chunk)});`;
  const wrapper = spawn(process.execPath, [
    '--input-type=module',
    '-e',
    script
  ], {
    detached: true,
    stdio: [
      'ignore',
      'pipe',
      'pipe'
    ]
  });
  wrapper.stdout.resume();
  wrapper.stderr.resume();
  t.after(() => {
    try {
      process.kill(-wrapper.pid, 'SIGKILL');
    } catch {
    }
  });
  const grandchild = await waitFor(() => fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')));
  process.kill(-wrapper.pid, 'SIGKILL');
  await new Promise(resolve => wrapper.once('exit', resolve));
  await waitFor(() => !isAlive(grandchild), 7000);
});
