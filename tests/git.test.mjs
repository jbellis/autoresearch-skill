import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as g from '../skills/autoresearch/scripts/lib/git.mjs';
async function repo(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'git-test-'));
  t.after(() => fs.rmSync(d, {
    recursive: true,
    force: true
  }));
  for (const a of [
      [
        'init',
        '-b',
        'main'
      ],
      [
        'config',
        'user.name',
        'Test'
      ],
      [
        'config',
        'user.email',
        'test@example.com'
      ]
    ])
    assert.equal((await g.execGit(a, { cwd: d })).code, 0);
  fs.mkdirSync(path.join(d, 'scripts'));
  fs.writeFileSync(path.join(d, 'scripts/autoresearch.mjs'), 'old');
  await g.execGit([
    'add',
    '.'
  ], { cwd: d });
  await g.execGit([
    'commit',
    '-m',
    'initial'
  ], { cwd: d });
  return d;
}
test('context, excludes, untracked and ignore checks', async t => {
  const d = await repo(t), ctx = await g.getGitContext(d);
  assert.equal(ctx.repoRoot, d);
  fs.mkdirSync(path.join(d, 'sub/.auto'), { recursive: true });
  fs.writeFileSync(path.join(d, 'sub/.auto/x'), 'x');
  fs.writeFileSync(path.join(d, 'other'), 'x');
  assert.deepEqual(await g.listUntrackedFiles(d, path.join(d, 'sub')), ['other']);
  await g.ensureAutoGitExcluded(ctx, path.join(d, 'sub'));
  await g.ensureAutoGitExcluded(ctx, path.join(d, 'sub'));
  assert.equal((fs.readFileSync(ctx.excludePath, 'utf8').match(/\/sub\/\.auto\//g) || []).length, 1);
  assert.equal(await g.isPathInsideWorktreeAndUnignored(d, path.join(d, 'other')), true);
  assert.equal(await g.isPathInsideWorktreeAndUnignored(d, path.join(d, 'sub/.auto/x')), false);
  await g.ensureAutoGitExcluded(ctx, d);
  assert.match(fs.readFileSync(ctx.excludePath, 'utf8'), /\/\.auto\//);
});
test('keep, attempts and discard preserve source and session', async t => {
  const d = await repo(t), ctx = await g.getGitContext(d), head = await g.getHeadSha(d);
  fs.mkdirSync(path.join(d, '.auto'));
  fs.writeFileSync(path.join(d, '.auto/x'), 'session');
  assert.equal((await g.saveAttemptPlumbing(d, d, ctx.gitDir, 'abc', 1, 'discard', head)).kind, 'clean');
  fs.writeFileSync(path.join(d, 'scripts/autoresearch.mjs'), 'new');
  const attempt = await g.saveAttemptPlumbing(d, d, ctx.gitDir, 'abc', 1, 'discard', head);
  assert.equal(attempt.kind, 'saved');
  assert.equal((await g.saveAttemptPlumbing(d, d, ctx.gitDir, 'abc', 2, 'discard', 'invalid')).kind, 'error');
  const keep = await g.prepareKeepCommit(d, d, head, 'keep');
  assert.equal(keep.kind, 'prepared');
  assert.deepEqual(await g.finalizeKeepCommitRef(d, head, keep.sha, 'keep'), { ok: true });
  fs.writeFileSync(path.join(d, 'scripts/autoresearch.mjs'), 'bad');
  assert.deepEqual(await g.discardUncommittedCode(d, d), { ok: true });
  assert.equal(fs.readFileSync(path.join(d, 'scripts/autoresearch.mjs'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(d, '.auto/x'), 'utf8'), 'session');
});
test('frontier branch pruning preserves earlier segments and detaches', async t => {
  const d = await repo(t), head = await g.getHeadSha(d);
  await g.execGit([
    'branch',
    'autoresearch/frontier/s/run-1'
  ], { cwd: d });
  await g.execGit([
    'branch',
    'autoresearch/frontier/s/run-2'
  ], { cwd: d });
  await g.execGit([
    'checkout',
    'autoresearch/frontier/s/run-2'
  ], { cwd: d });
  const r = await g.reconcileFrontierBranches(d, 's', [
    2,
    3
  ], [{
      run: 3,
      commit: head
    }], head);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await g.getSymbolicHeadRef(d), null);
  assert.equal((await g.execGit([
    'rev-parse',
    '--verify',
    'refs/heads/autoresearch/frontier/s/run-1'
  ], { cwd: d })).code, 0);
  await g.execGit([
    'checkout',
    'autoresearch/frontier/s/run-3'
  ], { cwd: d });
  await g.detachIfOnFrontierBranch(d, 's');
  assert.equal(await g.getSymbolicHeadRef(d), null);
});
test('linked worktree context and exclusion', async t => {
  const d = await repo(t), w = d + '-work';
  t.after(() => fs.rmSync(w, {
    recursive: true,
    force: true
  }));
  assert.equal((await g.execGit([
    'worktree',
    'add',
    '-b',
    'linked',
    w
  ], { cwd: d })).code, 0);
  const c = await g.getGitContext(w);
  assert.equal(c.repoRoot, w);
  await g.ensureAutoGitExcluded(c, w);
  assert.match(fs.readFileSync(c.excludePath, 'utf8'), /\/\.auto\//);
});
test('staging succeeds with session explicitly excluded in info exclude', async t => {
  const d = await repo(t), ctx = await g.getGitContext(d), head = await g.getHeadSha(d);
  fs.mkdirSync(path.join(d, '.auto'));
  fs.writeFileSync(path.join(d, '.auto/log.jsonl'), 'private');
  await g.ensureAutoGitExcluded(ctx, d);
  fs.writeFileSync(path.join(d, 'scripts/autoresearch.mjs'), 'changed');
  const keep = await g.prepareKeepCommit(d, d, head, 'keep');
  assert.equal(keep.kind, 'prepared', keep.message);
  const files = await g.execGit(['diff-tree','--no-commit-id','--name-only','-r',keep.sha], {cwd:d});
  assert.equal(files.stdout.trim(), 'scripts/autoresearch.mjs');
});
