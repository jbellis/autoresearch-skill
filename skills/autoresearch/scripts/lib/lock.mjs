import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { execGit } from './git.mjs';
const REF = 'refs/worktree/autoresearch/lock', ZERO = '0'.repeat(40), exec = promisify(execFile);
export async function getProcessStartToken(pid) {
  try {
    if (process.platform === 'linux') {
      const self = await fs.promises.readFile('/proc/self/stat', 'utf8');
      if (Number(self.slice(0, self.indexOf(' '))) !== process.pid)
        return null;
      const s = await fs.promises.readFile(`/proc/${ pid }/stat`, 'utf8');
      return s.slice(s.lastIndexOf(')') + 2).split(' ')[19] || null;
    }
    const {stdout} = await exec('ps', [
      '-o',
      'lstart=',
      '-p',
      String(pid)
    ], {
      env: {
        ...process.env,
        LC_ALL: 'C',
        TZ: 'UTC'
      }
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
async function stale(holder) {
  if (!Number.isInteger(holder?.pid) || holder.pid <= 0)
    return false;
  try {
    process.kill(holder.pid, 0);
  } catch (e) {
    if (e.code === 'ESRCH')
      return true;
    if (e.code !== 'EPERM')
      return false;
  }
  const token = await getProcessStartToken(holder.pid);
  return !!(token && holder.startTimeToken && token !== holder.startTimeToken);
}
async function readGit(ctx) {
  const r = await execGit([
    'rev-parse',
    '--verify',
    REF
  ], { cwd: ctx.repoRoot });
  if (r.code !== 0)
    return null;
  const oid = r.stdout.trim();
  const b = await execGit([
    'cat-file',
    'blob',
    oid
  ], { cwd: ctx.repoRoot });
  let holder = null;
  try {
    holder = JSON.parse(b.stdout);
  } catch {
  }
  return {
    oid,
    holder
  };
}
async function blob(ctx, data) {
  const r = await execGit([
    'hash-object',
    '-w',
    '--stdin'
  ], {
    cwd: ctx.repoRoot,
    input: JSON.stringify(data)
  });
  if (r.code !== 0)
    throw Error(r.stderr);
  return r.stdout.trim();
}
export async function inspectLock(ctx, sessionRoot) {
  const lockPathOrRef = ctx?.inRepo ? REF : path.join(sessionRoot, '.auto', '.run.lock');
  if (ctx?.inRepo) {
    const item = await readGit(ctx);
    return {
      locked: !!item,
      stale: item ? await stale(item.holder) : false,
      holder: item?.holder ?? null,
      lockPathOrRef
    };
  }
  try {
    const holder = JSON.parse(await fs.promises.readFile(lockPathOrRef, 'utf8'));
    return {
      locked: true,
      stale: await stale(holder),
      holder,
      lockPathOrRef
    };
  } catch (e) {
    if (e.code === 'ENOENT')
      return {
        locked: false,
        stale: false,
        holder: null,
        lockPathOrRef
      };
    return {
      locked: true,
      stale: false,
      holder: null,
      lockPathOrRef
    };
  }
}
export async function acquireLock(ctx, sessionRoot, details = {}) {
  const holder = {
    ...details,
    pid: process.pid,
    startTimeToken: await getProcessStartToken(process.pid),
    nonce: crypto.randomBytes(16).toString('hex'),
    sessionRoot,
    startedAt: details.startedAt ?? Date.now()
  };
  if (ctx?.inRepo) {
    const oid = await blob(ctx, holder);
    let r = await execGit([
      'update-ref',
      '-m',
      'autoresearch lock',
      REF,
      oid,
      ZERO
    ], { cwd: ctx.repoRoot });
    if (r.code === 0)
      return {
        ok: true,
        handle: {
          ctx,
          sessionRoot,
          holder,
          oid
        }
      };
    const old = await readGit(ctx);
    if (old && await stale(old.holder)) {
      r = await execGit([
        'update-ref',
        '-m',
        'autoresearch lock steal',
        REF,
        oid,
        old.oid
      ], { cwd: ctx.repoRoot });
      if (r.code === 0)
        return {
          ok: true,
          handle: {
            ctx,
            sessionRoot,
            holder,
            oid
          }
        };
    }
    return {
      ok: false,
      reason: 'contended',
      holder: (await readGit(ctx))?.holder ?? old?.holder ?? null
    };
  }
  const file = path.join(sessionRoot, '.auto', '.run.lock');
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  try {
    const fd = await fs.promises.open(file, 'wx');
    try {
      await fd.writeFile(JSON.stringify(holder));
    } finally {
      await fd.close();
    }
    return {
      ok: true,
      handle: {
        ctx,
        sessionRoot,
        holder,
        file
      }
    };
  } catch (e) {
    if (e.code !== 'EEXIST')
      throw e;
    const info = await inspectLock(ctx, sessionRoot);
    return {
      ok: false,
      reason: 'contended',
      holder: info.holder,
      manualUnlockCommand: `rm '${ file.replaceAll('\'', '\'\\\'\'') }'`
    };
  }
}
export async function updateLock(handle, patch) {
  const holder = {
    ...handle.holder,
    ...patch
  };
  if (handle.oid) {
    const oid = await blob(handle.ctx, holder);
    const r = await execGit([
      'update-ref',
      '-m',
      'autoresearch lock update',
      REF,
      oid,
      handle.oid
    ], { cwd: handle.ctx.repoRoot });
    if (r.code !== 0)
      return {
        ok: false,
        message: r.stderr.trim()
      };
    handle.oid = oid;
  } else {
    const current = JSON.parse(await fs.promises.readFile(handle.file, 'utf8'));
    if (current.nonce !== handle.holder.nonce)
      return {
        ok: false,
        message: 'lock ownership changed'
      };
    await fs.promises.writeFile(handle.file, JSON.stringify(holder));
  }
  handle.holder = holder;
  return { ok: true };
}
export async function releaseLock(handle) {
  if (handle.oid) {
    const r = await execGit([
      'update-ref',
      '-d',
      '-m',
      'autoresearch unlock',
      REF,
      handle.oid
    ], { cwd: handle.ctx.repoRoot });
    return r.code === 0 ? { ok: true } : {
      ok: false,
      message: r.stderr.trim()
    };
  }
  try {
    const current = JSON.parse(await fs.promises.readFile(handle.file, 'utf8'));
    if (current.nonce !== handle.holder.nonce)
      return {
        ok: false,
        message: 'lock ownership changed'
      };
    await fs.promises.unlink(handle.file);
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: e.message
    };
  }
}
