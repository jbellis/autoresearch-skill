import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  execGit,
  getGitContext
} from '../skills/autoresearch/scripts/lib/git.mjs';
import {
  acquireLock,
  releaseLock,
  updateLock,
  inspectLock
} from '../skills/autoresearch/scripts/lib/lock.mjs';
async function repo(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-test-'));
  t.after(() => fs.rmSync(d, {
    recursive: true,
    force: true
  }));
  await execGit([
    'init',
    '-b',
    'main'
  ], { cwd: d });
  return [
    d,
    await getGitContext(d)
  ];
}
test('git CAS acquisition update and release', async t => {
  const [d, c] = await repo(t), a = await acquireLock(c, d, { sessionId: 'one' });
  assert.equal(a.ok, true);
  assert.equal((await acquireLock(c, d)).reason, 'contended');
  const old = { ...a.handle };
  assert.equal((await updateLock(a.handle, { description: 'new' })).ok, true);
  assert.equal((await releaseLock(old)).ok, false);
  assert.equal((await inspectLock(c, d)).holder.description, 'new');
  assert.equal((await releaseLock(a.handle)).ok, true);
});
test('two stale lock stealers have one winner', async t => {
  const [d, c] = await repo(t);
  const b = await execGit([
    'hash-object',
    '-w',
    '--stdin'
  ], {
    cwd: d,
    input: JSON.stringify({ pid: 2147483647 })
  });
  await execGit([
    'update-ref',
    'refs/worktree/autoresearch/lock',
    b.stdout.trim()
  ], { cwd: d });
  const a = await Promise.all([
    acquireLock(c, d),
    acquireLock(c, d)
  ]);
  assert.equal(a.filter(x => x.ok).length, 1);
  assert.equal(a.find(x => !x.ok).reason, 'contended');
  await releaseLock(a.find(x => x.ok).handle);
});
test('non-git locks are not reclaimed', async t => {
  const [d] = await repo(t), c = { inRepo: false };
  const a = await acquireLock(c, d);
  const b = await acquireLock(c, d);
  assert.equal(b.reason, 'contended');
  assert.match(b.manualUnlockCommand, /rm /);
  assert.equal((await releaseLock(a.handle)).ok, true);
});
test('linked worktrees hold independent locks and reject wrong owners', async t => {
  const [d, c] = await repo(t);
  await execGit([
    'config',
    'user.name',
    'Test'
  ], { cwd: d });
  await execGit([
    'config',
    'user.email',
    'test@example.com'
  ], { cwd: d });
  await execGit([
    'commit',
    '--allow-empty',
    '-m',
    'initial'
  ], { cwd: d });
  const worktree = d + '-linked';
  t.after(() => fs.rmSync(worktree, {
    recursive: true,
    force: true
  }));
  assert.equal((await execGit([
    'worktree',
    'add',
    '-b',
    'linked',
    worktree
  ], { cwd: d })).code, 0);
  const linked = await getGitContext(worktree);
  const [a, b] = await Promise.all([
    acquireLock(c, d),
    acquireLock(linked, worktree)
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal((await releaseLock({
    ...a.handle,
    ctx: linked
  })).ok, false);
  assert.equal((await inspectLock(linked, worktree)).locked, true);
  assert.equal((await releaseLock(a.handle)).ok, true);
  assert.equal((await releaseLock(b.handle)).ok, true);
});
