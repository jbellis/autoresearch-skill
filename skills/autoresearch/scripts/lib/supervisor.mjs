import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function killGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM' && signal === 0) return true;
    throw error;
  }
}

export async function runSupervisorProcess(argv) {
  let tearingDown = false;
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  const control = fs.createWriteStream(null, { fd: 3 });
  control.on('error', () => {});
  const args = {};
  for (let i = 0; i < argv.length; i += 2) args[argv[i]] = argv[i + 1];
  const expectedParentPid = Number(args['--parent-pid']);
  const child = spawn('bash', args['--bash-file'] ? [args['--bash-file']] : ['-c', args['--shell-cmd']], {
    cwd: args['--cwd'], detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exitCode = null, signal = null, exitedAt = null;
  let resolveExit;
  const exitPromise = new Promise(resolve => { resolveExit = resolve; });
  child.on('error', () => { exitedAt = Date.now(); resolveExit(); });
  child.on('exit', (code, sig) => {
    exitCode = code;
    signal = sig;
    exitedAt = Date.now();
    resolveExit();
  });
  const streamsClosed = Promise.all([child.stdout, child.stderr].map(stream => new Promise(resolve => {
    stream.on('end', resolve);
    stream.on('error', resolve);
  })));
  const out = process.stdout.constructor.name === 'Writable'
    ? fs.createWriteStream(null, { fd: 1, autoClose: false }) : process.stdout;
  const err = process.stderr.constructor.name === 'Writable'
    ? fs.createWriteStream(null, { fd: 2, autoClose: false }) : process.stderr;
  out.on('error', () => {}); err.on('error', () => {});
  for (const [src, dst] of [[child.stdout, out], [child.stderr, err]]) {
    src.on('data', chunk => {
      if (!tearingDown && !dst.destroyed && !dst.write(chunk)) {
        src.pause();
        const resume = () => {
          dst.removeListener('drain', resume);
          dst.removeListener('error', resume);
          src.resume();
        };
        dst.once('drain', resume);
        dst.once('error', resume);
      }
    });
  }
  control.write(JSON.stringify({ type: 'started', pgid: child.pid }) + '\n');
  let teardownPromise;
  const watchdog = setInterval(() => {
    if (expectedParentPid && process.ppid !== expectedParentPid) teardown();
  }, 50);
  function teardown() {
    if (teardownPromise) return teardownPromise;
    tearingDown = true;
    clearInterval(watchdog);
    teardownPromise = (async () => {
      if (!child.pid) return;
      killGroup(child.pid, 'SIGTERM');
      await Promise.race([exitPromise, delay(2000)]);
      killGroup(child.pid, 'SIGKILL');
    })();
    return teardownPromise;
  }
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, teardown);
  if (expectedParentPid && process.ppid !== expectedParentPid) teardown();
  await exitPromise;
  if (teardownPromise) await teardownPromise;
  else {
    const streamsEnded = await Promise.race([streamsClosed.then(() => true), delay(250).then(() => false)]);
    if (child.pid && (!streamsEnded || killGroup(child.pid, 0))) {
      tearingDown = true;
      killGroup(child.pid, 'SIGTERM');
      await delay(500);
      killGroup(child.pid, 'SIGKILL');
    }
  }
  clearInterval(watchdog);
  await Promise.all([out, err].map(stream => new Promise(resolve => { if (stream.destroyed) resolve(); else { stream.once('error', resolve); stream.end(resolve); } })));
  control.end(JSON.stringify({ type: 'exited', exitCode, signal, exitedAt }) + '\n');
  await new Promise(resolve => {
    if (control.destroyed) resolve();
    else { control.once('finish', resolve); control.once('error', resolve); }
  });
  process.exit(0);
}

export function runSupervisedCommand({
  supervisorEntryPath, supervisorPrefixArgs = [], cwd, shellCmd, bashFile, timeoutMs,
  logPath, appendLog = false, logHeader = '', onStdoutChunk, onStderrChunk, onStarted, signal,
}) {
  const args = [supervisorEntryPath, ...supervisorPrefixArgs, '--cwd', cwd,
    '--parent-pid', String(process.pid), ...(bashFile ? ['--bash-file', bashFile] : ['--shell-cmd', shellCmd])];
  const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  let pgid = null, result = null, timedOut = false, buffer = '';
  const log = logPath ? fs.createWriteStream(logPath, { flags: appendLog ? 'a' : 'w' }) : null;
  let logError = null;
  log?.on('error', error => { logError = error; });
  if (log && logHeader) log.write(logHeader);
  for (const [src, callback] of [[child.stdout, onStdoutChunk], [child.stderr, onStderrChunk]]) {
    src.on('data', chunk => { log?.write(chunk); callback?.(chunk); });
  }
  child.stdio[3].on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      try {
        const message = JSON.parse(line);
        if (message.type === 'started') { pgid = message.pgid; onStarted?.(pgid); }
        else if (message.type === 'exited') result = message;
      } catch {}
    }
  });
  const abort = () => { try { child.kill('SIGTERM'); } catch {} };
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; abort(); }, timeoutMs) : null;
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const promise = new Promise(resolve => {
    let error = null;
    child.on('error', err => { error = err; });
    child.on('close', async () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (!result && pgid) {
        killGroup(pgid, 'SIGTERM');
        await delay(2000);
        killGroup(pgid, 'SIGKILL');
      }
      if (log) await new Promise(done => log.end(done));
      resolve(result ? { ...result, pgid, timedOut, ...(logError ? { error: logError.message } : {}) }
        : { supervisorFailed: true, pgid, timedOut, ...(error ? { error: error.message } : {}) });
    });
  });
  promise.abort = abort;
  return promise;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSupervisorProcess(process.argv.slice(2));
}
