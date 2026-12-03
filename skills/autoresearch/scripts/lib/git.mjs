import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
export const AUTO_DIR = '.auto';
export function execGit(args, {cwd, env = {}, input} = {}) {
  return new Promise(resolve => {
    const p = spawn('git', args, {
      cwd,
      env: {
        ...process.env,
        ...env,
        GIT_TERMINAL_PROMPT: '0'
      }
    });
    const out = [], err = [];
    p.stdout.on('data', x => out.push(x));
    p.stderr.on('data', x => err.push(x));
    p.stdin.on('error', () => {
    });
    p.on('error', e => resolve({
      code: -1,
      stdout: '',
      stderr: e.message
    }));
    p.on('close', code => resolve({
      code,
      stdout: Buffer.concat(out).toString(),
      stderr: Buffer.concat(err).toString()
    }));
    p.stdin.end(input);
  });
}
const msg = r => r.stderr.trim() || r.stdout.trim() || 'git command failed';
async function must(args, opts) {
  const r = await execGit(args, opts);
  if (r.code !== 0)
    throw Error(msg(r));
  return r.stdout.trim();
}
export async function getGitContext(dir) {
  const r = await execGit([
    'rev-parse',
    '--show-toplevel'
  ], { cwd: dir });
  if (r.code !== 0)
    return {
      inRepo: false,
      repoRoot: null,
      gitDir: null,
      excludePath: null
    };
  const repoRoot = r.stdout.trim();
  const gitDir = await must([
    'rev-parse',
    '--absolute-git-dir'
  ], { cwd: dir });
  const ex = await must([
    'rev-parse',
    '--git-path',
    'info/exclude'
  ], { cwd: dir });
  return {
    inRepo: true,
    repoRoot,
    gitDir,
    excludePath: path.resolve(dir, ex)
  };
}
export function computeRelAuto(repoRoot, sessionRoot) {
  const relAuto = path.relative(repoRoot, path.join(sessionRoot, AUTO_DIR)).split(path.sep).join('/');
  const globAuto = relAuto.replace(/[\\*?[\]]/g, '\\$&').replace(/\.auto$/, '[.]auto');
  return {
    relAuto,
    pathspecs: [
      `:(exclude,top,glob)${ globAuto }`,
      `:(exclude,top,glob)${ globAuto }/**`
    ],
    cleanExcludes: [
      '-e',
      `/${ relAuto }`,
      '-e',
      `/${ relAuto }/**`
    ]
  };
}
export async function ensureAutoGitExcluded(ctx, sessionRoot) {
  const {relAuto} = computeRelAuto(ctx.repoRoot, sessionRoot);
  const entry = `/${ relAuto }/`;
  await fs.promises.mkdir(path.dirname(ctx.excludePath), { recursive: true });
  let s = '';
  try {
    s = await fs.promises.readFile(ctx.excludePath, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT')
      throw e;
  }
  if (!s.split(/\r?\n/).some(x => x === entry || relAuto === '.auto' && x === `${ relAuto }/`))
    await fs.promises.appendFile(ctx.excludePath, `${ s && !s.endsWith('\n') ? '\n' : '' }${ entry }\n`);
}
export async function checkCommitterIdentity(repoRoot) {
  const r = await execGit([
    'var',
    'GIT_COMMITTER_IDENT'
  ], { cwd: repoRoot });
  return {
    ok: r.code === 0,
    ident: r.code === 0 ? r.stdout.trim() : null,
    error: r.code === 0 ? null : msg(r)
  };
}
export async function listUntrackedFiles(repoRoot, sessionRoot) {
  const s = await must([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all'
  ], { cwd: repoRoot });
  const prefix = computeRelAuto(repoRoot, sessionRoot).relAuto + '/';
  return s.split('\0').filter(x => x.startsWith('?? ')).map(x => x.slice(3)).filter(x => !x.startsWith(prefix));
}
export async function isPathInsideWorktreeAndUnignored(repoRoot, targetPath) {
  try {
    const root = await fs.promises.realpath(repoRoot), target = await fs.promises.realpath(targetPath), rel = path.relative(root, target);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
      return false;
    return (await execGit([
      'check-ignore',
      '-q',
      '--',
      rel || '.'
    ], { cwd: root })).code !== 0;
  } catch {
    return false;
  }
}
export async function getHeadSha(repoRoot) {
  const r = await execGit([
    'rev-parse',
    '--verify',
    'HEAD'
  ], { cwd: repoRoot });
  return r.code === 0 ? r.stdout.trim() : null;
}
export async function getSymbolicHeadRef(repoRoot) {
  const r = await execGit([
    'symbolic-ref',
    '-q',
    'HEAD'
  ], { cwd: repoRoot });
  return r.code === 0 ? r.stdout.trim() : null;
}
export async function getTreeSha(repoRoot, rev) {
  const r = await execGit([
    'rev-parse',
    '--verify',
    `${ rev }^{tree}`
  ], { cwd: repoRoot });
  return r.code === 0 ? r.stdout.trim() : null;
}
export async function commitExists(repoRoot, sha) {
  return (await execGit([
    'cat-file',
    '-e',
    `${ sha }^{commit}`
  ], { cwd: repoRoot })).code === 0;
}
export async function detachIfOnFrontierBranch(repoRoot, sessionId) {
  if ((await getSymbolicHeadRef(repoRoot))?.startsWith(`refs/heads/autoresearch/frontier/${ sessionId }/`))
    await must([
      'update-ref',
      '--no-deref',
      '-m',
      'autoresearch detach frontier',
      'HEAD',
      await getHeadSha(repoRoot)
    ], { cwd: repoRoot });
}
async function tempIndex(repoRoot, gitDir, fn) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'autoresearch-index-'));
  const file = path.join(dir, 'index'), opts = {
      cwd: repoRoot,
      env: { GIT_INDEX_FILE: file }
    };
  try {
    try {
      const original = path.join(gitDir, 'index');
      const st = await fs.promises.stat(original);
      await fs.promises.copyFile(original, file);
      await fs.promises.utimes(file, st.atime, st.mtime);
    } catch (e) {
      if (e.code !== 'ENOENT')
        throw e;
      await must([
        'read-tree',
        'HEAD'
      ], opts);
    }
    return await fn(opts);
  } finally {
    await fs.promises.rm(dir, {
      recursive: true,
      force: true
    });
  }
}
const addArgs = (root, session) => [
  'add',
  '-A',
  '--',
  ':/',
  ...computeRelAuto(root, session).pathspecs
];
export async function buildCurrentCodeTree(root, session, gitDir) {
  try {
    return await tempIndex(root, gitDir, async o => {
      await must(addArgs(root, session), o);
      return {
        ok: true,
        treeSha: await must(['write-tree'], o)
      };
    });
  } catch (e) {
    return {
      ok: false,
      message: e.message
    };
  }
}
export async function resetIndexToHead(root) {
  const r = await execGit([
    'reset',
    '--mixed',
    '-q',
    'HEAD'
  ], { cwd: root });
  return r.code === 0 ? { ok: true } : {
    ok: false,
    message: msg(r)
  };
}
export async function prepareKeepCommit(root, session, headBefore, commitMessage) {
  try {
    const o = { cwd: root };
    await must(addArgs(root, session), o);
    const d = await execGit([
      'diff',
      '--cached',
      '--quiet'
    ], o);
    if (d.code === 0)
      return {
        kind: 'clean',
        sha: headBefore
      };
    if (d.code !== 1)
      throw Error(msg(d));
    const tree = await must(['write-tree'], o);
    return {
      kind: 'prepared',
      sha: await must([
        'commit-tree',
        tree,
        '-p',
        headBefore,
        '-m',
        commitMessage
      ], o)
    };
  } catch (e) {
    await resetIndexToHead(root);
    return {
      kind: 'error',
      message: e.message
    };
  }
}
export async function finalizeKeepCommitRef(root, before, sha, message) {
  const r = await execGit([
    'update-ref',
    '-m',
    message,
    'HEAD',
    sha,
    before
  ], { cwd: root });
  return r.code === 0 ? { ok: true } : {
    ok: false,
    message: msg(r)
  };
}
async function save(root, session, gitDir, head, ref, message) {
  try {
    return await tempIndex(root, gitDir, async o => {
      await must(addArgs(root, session), o);
      const d = await execGit([
        'diff',
        '--cached',
        '--quiet'
      ], o);
      if (d.code === 0)
        return { kind: 'clean' };
      if (d.code !== 1)
        throw Error(msg(d));
      const treeSha = await must(['write-tree'], o), sha = await must([
          'commit-tree',
          treeSha,
          '-p',
          head,
          '-m',
          message
        ], o);
      await must([
        'update-ref',
        '-m',
        message,
        ref,
        sha
      ], { cwd: root });
      return {
        kind: 'saved',
        sha,
        treeSha,
        ref
      };
    });
  } catch (e) {
    return {
      kind: 'error',
      message: e.message
    };
  }
}
export function saveAttemptPlumbing(root, session, gitDir, id, run, status, head) {
  return save(root, session, gitDir, head, `refs/autoresearch/${ id }/attempts/${ run }`, `autoresearch ${ status } run ${ run }`);
}
export function saveRecoveryRef(root, session, gitDir, id, run, head) {
  return save(root, session, gitDir, head, `refs/autoresearch/${ id }/recovery/${ run }-${ Date.now() }`, `autoresearch recovery run ${ run }`);
}
export async function ensureAttemptRef(root, id, run, sha) {
  const r = await execGit([
    'update-ref',
    '-m',
    'autoresearch attempt',
    `refs/autoresearch/${ id }/attempts/${ run }`,
    sha
  ], { cwd: root });
  return r.code === 0 ? { ok: true } : {
    ok: false,
    message: msg(r)
  };
}
export function restoreAttemptCommand(sha) {
  return `git cherry-pick -n ${ sha }`;
}
export async function discardUncommittedCode(root, session) {
  try {
    const x = computeRelAuto(root, session), o = { cwd: root };
    await must([
      'reset',
      '-q',
      'HEAD',
      '--',
      ':/',
      ...x.pathspecs
    ], o);
    await must([
      'checkout',
      '--',
      ':/',
      ...x.pathspecs
    ], o);
    await must([
      'clean',
      '-fdq',
      ...x.cleanExcludes
    ], o);
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: e.message
    };
  }
}
export async function reconcileFrontierBranches(root, id, runs, live, head) {
  const prefix = `refs/heads/autoresearch/frontier/${ id }/run-`, errors = [], createdOrUpdated = [], deleted = [];
  const keep = new Set(live.map(r => Number(r.run))), scope = new Set([...runs].map(Number));
  for (const r of live) {
    const ref = prefix + r.run;
    const x = await execGit([
      'update-ref',
      '-m',
      'autoresearch frontier',
      ref,
      r.commit
    ], { cwd: root });
    if (x.code === 0)
      createdOrUpdated.push(ref);
    else
      errors.push(msg(x));
  }
  const refs = await execGit([
    'for-each-ref',
    '--format=%(refname)',
    `refs/heads/autoresearch/frontier/${ id }`
  ], { cwd: root });
  if (refs.code !== 0)
    errors.push(msg(refs));
  for (const ref of refs.stdout.trim().split('\n').filter(Boolean)) {
    const suffix = ref.slice(prefix.length);
    if (!/^\d+$/.test(suffix) || !scope.has(Number(suffix)) || keep.has(Number(suffix)))
      continue;
    if (await getSymbolicHeadRef(root) === ref) {
      const x = await execGit([
        'update-ref',
        '--no-deref',
        '-m',
        'autoresearch detach frontier',
        'HEAD',
        head
      ], { cwd: root });
      if (x.code !== 0) {
        errors.push(msg(x));
        continue;
      }
    }
    const x = await execGit([
      'update-ref',
      '-d',
      '-m',
      'autoresearch frontier prune',
      ref
    ], { cwd: root });
    if (x.code === 0)
      deleted.push(ref);
    else
      errors.push(msg(x));
  }
  return {
    ok: !errors.length,
    createdOrUpdated,
    deleted,
    errors
  };
}
