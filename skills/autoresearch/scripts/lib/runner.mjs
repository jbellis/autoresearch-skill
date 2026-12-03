import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverSessionRoot, sessionFilePath, hookScriptPath } from './paths.mjs';
import { getGitContext, getHeadSha, checkCommitterIdentity, listUntrackedFiles, ensureAutoGitExcluded, isPathInsideWorktreeAndUnignored, execGit, commitExists, getTreeSha, buildCurrentCodeTree, resetIndexToHead, prepareKeepCommit, finalizeKeepCommitRef, saveAttemptPlumbing, saveRecoveryRef, ensureAttemptRef, discardUncommittedCode, detachIfOnFrontierBranch, reconcileFrontierBranches } from './git.mjs';
import { acquireLock, releaseLock, updateLock, inspectLock } from './lock.mjs';
import { readLogState, appendConfigEntry, appendRunEntry, appendPrevLearningToLog, writeFileAtomic, firstComparableBaseline } from './jsonl.mjs';
import { readConfig, writeConfigPatch, refreshConfigLimits } from './config.mjs';
import { runSupervisedCommand } from './supervisor.mjs';
import { MetricCollector, isAutoresearchShCommand } from './metrics.mjs';
import { TimingCollector, summarizeTiming, timingSummary } from './timing.mjs';
import { computeConfidence, computeNoiseFloor, isWithinNoiseBand, sortedMedian, findBaselineMetric, isBetter } from './confidence.mjs';
import { buildParetoCandidates, classifyCandidate, classifyGeoMeanCandidate, computeParetoFrontier, frontierBranchName, findCrossoverPair } from './pareto.mjs';
import { findBaselineSecondary, resolveSecondaryDirection } from './projection.mjs';
import { selectExperimentTips } from './tips.mjs';
import { fireHook, buildSessionSnapshot } from './hooks.mjs';
import { buildDeterministicSummary } from './compaction.mjs';
const entrypoint = fileURLToPath(new URL('../autoresearch.mjs', import.meta.url));
const fail = (message, code = 1) => {
  console.error(message);
  return {
    exitCode: code
  };
};
const ok = () => ({
  exitCode: 0
});
const readJson = text => {
  try {
    return JSON.parse(text);
  } catch (e) {
    const err = Error(`Invalid JSON: ${e.message}`);
    err.exitCode = 2;
    throw err;
  }
};
const object = x => x && typeof x === 'object' && !Array.isArray(x);
async function inputParams(flags) {
  if (flags.input && flags.stdin) {
    const e = Error('Use only one of --input and --stdin');
    e.exitCode = 2;
    throw e;
  }
  let data = {};
  if (flags.input) data = readJson(fs.readFileSync(flags.input, 'utf8'));
  if (flags.stdin) {
    let s = '';
    for await (const c of process.stdin) s += c;
    data = readJson(s);
  }
  if (!object(data)) {
    const e = Error('Input must be a JSON object');
    e.exitCode = 2;
    throw e;
  }
  for (const [k, v] of Object.entries(flags)) if (!['input', 'stdin'].includes(k)) data[k.replaceAll('-', '_')] = v;
  return data;
}
async function context(cwd) {
  const dir = path.resolve(cwd || process.cwd());
  const git = await getGitContext(dir);
  return {
    dir,
    git,
    root: discoverSessionRoot(dir, git.repoRoot || path.parse(dir).root)
  };
}
function noSession() {
  return fail('No autoresearch session found; run autoresearch init first', 5);
}
function checked(result) {
  if (!result.ok) throw Error(result.message || result.error || 'Git operation failed');
}
async function frontier(git, root) {
  const s = readLogState(root);
  refreshConfigLimits(root, s);
  if (!git.inRepo || s.selectionStrategy !== 'pareto' || s.objectives.length < 2) return;
  const candidates = buildParetoCandidates(s.results, s.currentSegment, s.metricName);
  const live = computeParetoFrontier(candidates, s.objectives).frontier;
  const result = await reconcileFrontierBranches(git.repoRoot, s.sessionId, s.results.filter(r => r.segment === s.currentSegment).map(r => r.run), live, await getHeadSha(git.repoRoot));
  if (result.errors?.length) throw Error(result.errors.join('; '));
}
async function recover(git, root, state) {
  const file = sessionFilePath(root, 'pending');
  if (!fs.existsSync(file)) return false;
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  const e = p.entry;
  if (!object(e) || !['keep', 'non_keep'].includes(p.action)) throw Object.assign(Error('Invalid pending journal'), {
    exitCode: 5
  });
  const logged = state.results.some(r => r.run === e.run && r.timestamp === e.timestamp);
  let notice = `Recovered run #${e.run}${logged ? ' (already logged)' : ''}.`;
  if (!logged && p.action === 'keep' && git.inRepo) {
    const head = await getHeadSha(git.repoRoot);
    if (head !== p.commit_sha) {
      if (head !== p.head_before || !(await commitExists(git.repoRoot, p.commit_sha))) throw Object.assign(Error(`Cannot recover keep: HEAD=${head}, head_before=${p.head_before}, commit_sha=${p.commit_sha}`), {
        exitCode: 5
      });
      checked(await finalizeKeepCommitRef(git.repoRoot, p.head_before, p.commit_sha, `autoresearch #${e.run}: ${e.description}`));
    }
    checked(await resetIndexToHead(git.repoRoot));
  }
  if (!logged && p.action === 'non_keep' && git.inRepo && p.attempt_sha !== 'clean') {
    if (!(await commitExists(git.repoRoot, p.attempt_sha))) throw Object.assign(Error(`Missing attempt commit ${p.attempt_sha}; pending recovery retained`), {
      exitCode: 5
    });
    checked(await ensureAttemptRef(git.repoRoot, state.sessionId, e.run, p.attempt_sha));
    const tree = await buildCurrentCodeTree(git.repoRoot, root, git.gitDir);
    checked(tree);
    const headTree = await getTreeSha(git.repoRoot, 'HEAD'),
      attemptTree = await getTreeSha(git.repoRoot, p.attempt_sha);
    if (tree.treeSha !== headTree) {
      if (tree.treeSha !== attemptTree) {
        const saved = await saveRecoveryRef(git.repoRoot, root, git.gitDir, state.sessionId, e.run, await getHeadSha(git.repoRoot));
        if (saved.kind !== 'saved') throw Error(`Recovery save failed: ${saved.message || saved.kind}`);
        notice += `\ngit cherry-pick -n ${saved.sha}`;
      }
      checked(await discardUncommittedCode(git.repoRoot, root));
      notice += `\ngit cherry-pick -n ${p.attempt_sha}`;
    }
  }
  if (!logged) {
    if (p.prev_learning && p.prev_run) appendPrevLearningToLog(root, p.prev_run, p.prev_learning);
    appendRunEntry(root, e);
  }
  if (p.action === 'keep') await frontier(git, root);
  fs.unlinkSync(file);
  writeFileAtomic(sessionFilePath(root, 'lastResult'), notice + '\n');
  console.log(notice);
  return true;
}
export async function runInit(flags) {
  const p = await inputParams(flags),
    {
      dir,
      git,
      root
    } = await context(p.cwd);
  let objectives = p.objectives_file ? readJson(fs.readFileSync(p.objectives_file, 'utf8')) : typeof p.objectives === 'string' ? readJson(p.objectives) : p.objectives;
  if (objectives && (!Array.isArray(objectives) || objectives.length < 2 || objectives.some(o => !object(o) || !o.name || !['lower', 'higher'].includes(o.direction)))) return fail('Invalid objectives', 2);
  if (objectives) objectives = objectives.map(o => ({
    ...o,
    minDeltaPercent: o.min_delta_percent ?? o.minDeltaPercent
  }));
  if (typeof p.name !== 'string' || !p.name.trim() || !objectives && (typeof p.metric_name !== 'string' || !p.metric_name.trim()) || p.direction && !['lower', 'higher'].includes(p.direction) || p.strategy && !['geomean', 'pareto'].includes(p.strategy)) return fail('init requires --name and --metric-name (or --objectives), with valid direction and strategy', 2);
  let head = null;
  if (git.inRepo) {
    head = await getHeadSha(git.repoRoot);
    if (!head) return fail('Unborn HEAD; create a commit with git commit before init', 5);
    if (!(await checkCommitterIdentity(git.repoRoot)).ok) return fail('Configure committer identity with git config user.name and git config user.email', 5);
    if (root && root !== dir) return fail(`Session already exists at ${root}; use a separate git worktree`, 5);
    const search = await execGit(['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', '**/.auto/log.jsonl', '.auto/log.jsonl'], {
      cwd: git.repoRoot
    });
    const sessions = search.stdout.split('\0').filter(Boolean).map(x => path.dirname(path.dirname(path.join(git.repoRoot, x))));
    if (sessions.some(x => x !== dir)) return fail(`Session already exists at ${sessions.find(x => x !== dir)}; use a separate git worktree`, 5);
    const files = await listUntrackedFiles(git.repoRoot, dir);
    if (files.length && !p.adopt_untracked) return fail(`Untracked files:\n${files.join('\n')}\nCommit or ignore them, or rerun init --adopt-untracked`, 5);
  }
  const lock = await acquireLock(git, dir);
  if (!lock.ok) return fail('Another run holds the worktree lock', 4);
  try {
    if (git.inRepo) await ensureAutoGitExcluded(git, dir);
    const old = readLogState(dir);
    const id = old.sessionId || randomBytes(4).toString('hex');
    appendConfigEntry(dir, {
      name: p.name,
      metricName: objectives?.[0].name || p.metric_name,
      metricUnit: objectives?.[0].unit || p.metric_unit || '',
      bestDirection: objectives?.[0].direction || p.direction || 'lower',
      ...(objectives ? {
        objectives
      } : {}),
      session_id: id,
      initial_head: head,
      timestamp: Date.now()
    });
    if (p.strategy) writeConfigPatch(dir, {
      selectionStrategy: p.strategy
    });
    console.log(`Initialized autoresearch session ${p.name}`);
    const state = readLogState(dir);
    const steer = await fireHook({
      event: 'before',
      cwd: dir,
      next_run: state.results.length + 1,
      last_run: state.results.at(-1) ?? null,
      session: buildSessionSnapshot(state)
    });
    if (steer) console.log(steer);
    return ok();
  } finally {
    await releaseLock(lock.handle);
  }
}
export async function runExperiment(flags) {
  const p = await inputParams(flags);
  if (typeof p.description !== 'string' || !p.description.trim()) return fail('run requires --description', 2);
  if (typeof p.asi === 'string') p.asi = readJson(p.asi);
  if (p.asi !== undefined && !object(p.asi)) return fail('--asi must be a JSON object', 2);
  for (const k of ['command', 'hypothesis', 'prev_learning']) if (p[k] !== undefined && typeof p[k] !== 'string') return fail(`Invalid ${k}`, 2);
  if (p.keep_on_tie !== undefined && typeof p.keep_on_tie !== 'boolean') return fail('Invalid keep_on_tie', 2);
  for (const k of ['timeout', 'checks_timeout']) if (p[k] !== undefined && !(Number(p[k]) > 0)) return fail(`Invalid ${k}`, 2);
  const {
    git,
    root
  } = await context(p.cwd);
  if (!root) return noSession();
  const lock = await acquireLock(git, root);
  if (!lock.ok) return fail('Another run holds the worktree lock', 4);
  let deferred = null,
    holding = false;
  const abort = new AbortController();
  const signals = {
    SIGHUP: 129,
    SIGINT: 130,
    SIGTERM: 143
  };
  const listeners = Object.fromEntries(Object.keys(signals).map(sig => [sig, () => {
    deferred ||= sig;
    if (!holding) abort.abort();
  }]));
  for (const [sig, fn] of Object.entries(listeners)) process.on(sig, fn);
  try {
    if (git.inRepo) await ensureAutoGitExcluded(git, root);
    let state = readLogState(root);
    if (await recover(git, root, state)) return ok();
    const head = git.inRepo ? await getHeadSha(git.repoRoot) : null;
    const known = [...state.initialHeads, ...state.results.filter(r => r.status === 'keep').map(r => r.commit)].filter(Boolean);
    if (git.inRepo && !known.some(x => head === x || head.startsWith(x))) return fail(`Unexpected HEAD ${head}; last kept ${known.at(-1)}. Restore with git reset --soft ${known.at(-1)} or run autoresearch init`, 5);
    refreshConfigLimits(root, state);
    const segment = state.results.filter(r => r.segment === state.currentSegment);
    if (state.maxExperiments !== null && segment.length >= state.maxExperiments) {
      const msg = '🛑 Maximum experiments reached';
      writeFileAtomic(sessionFilePath(root, 'lastResult'), msg + '\n');
      console.log(msg);
      return ok();
    }
    const measure = fs.existsSync(sessionFilePath(root, 'measure'));
    const command = p.command || (measure ? './.auto/measure.sh' : null);
    if (!command || measure && !isAutoresearchShCommand(command)) return fail('Use ./.auto/measure.sh as the benchmark command', 2);
    checked(await updateLock(lock.handle, {
      description: p.description,
      command,
      startedAt: Date.now(),
      logPath: '.auto/last-run.log'
    }));
    const started = Date.now();
    let ended = started, tail = '';
    const spans = [], timingWarnings = [];
    const measureOnce = async (sampleNum = 1) => {
      const start = Date.now(), timing = new TimingCollector(start), metrics = new MetricCollector();
      const logHeader = sampleNum > 1 ? `\n--- confirmation run ${sampleNum} ---\n` : '';
      if (logHeader) tail = (tail + logHeader).slice(-8192);
      const feed = stream => chunk => {
        metrics.feed(chunk, stream);
        timing.feed(chunk, stream);
        tail = (tail + chunk.toString()).slice(-8192);
      };
      const run = await runSupervisedCommand({
        supervisorEntryPath: entrypoint, supervisorPrefixArgs: ['_supervise'], cwd: root,
        shellCmd: command, timeoutMs: 1000 * (Number(p.timeout ?? p.timeout_seconds) || state.timeoutSeconds),
        logPath: sessionFilePath(root, 'lastRunLog'), appendLog: sampleNum > 1, logHeader, signal: abort.signal,
        onStdoutChunk: feed('stdout'), onStderrChunk: feed('stderr')
      });
      ended = Date.now();
      spans.push(...timing.finish(ended), { name: 'experiment_run', startedAt: start, endedAt: ended, source: 'automatic' });
      timingWarnings.push(...timing.warnings);
      return { run, values: metrics.finish() };
    };
    let { run, values } = await measureOnce(1);
    if (deferred) return { exitCode: signals[deferred] };
    if (run.supervisorFailed || run.error) return fail(`Benchmark supervisor failed: ${run.error || 'unknown error'}`);
    let passed = run.exitCode === 0 && !run.timedOut;
    const kept = segment.filter(r => r.status === 'keep'),
      best = kept.length ? kept.map(r => r.metric).reduce((a, b) => isBetter(b, a, state.bestDirection) ? b : a) : null;
    const multi = state.objectives.length >= 2, pareto = multi && state.selectionStrategy === 'pareto';
    const active = multi ? state.objectives : [{ name: state.metricName, direction: state.bestDirection }];
    const valid = v => active.every(o => Number.isFinite(v[o.name]) && (o.direction !== 'higher' || v[o.name] > 0));
    let metric = passed ? values[state.metricName] ?? 0 : 0;
    const confirmSamples = [], sampleValues = [];
    let confirmMethod = null, confirmationFailure = null, invalidMetrics = passed && !valid(values);
    if (!multi && passed && !invalidMetrics && best !== null && state.noisePercent !== null && isWithinNoiseBand(metric, best, state.noisePercent)) {
      confirmSamples.push(metric); sampleValues.push(values);
      const passesGate = m => isBetter(m, best, state.bestDirection) || p.keep_on_tie && (m === best || isWithinNoiseBand(m, best, state.noisePercent));
      for (let n = 2; n <= 3; n++) {
        const result = await measureOnce(n);
        run = result.run;
        if (deferred) return { exitCode: signals[deferred] };
        if (run.supervisorFailed || run.error) return fail(`Benchmark supervisor failed: ${run.error || 'unknown error'}`);
        if (run.exitCode !== 0 || run.timedOut) {
          passed = false;
          metric = 0;
          confirmationFailure = run.timedOut ? `confirmation run ${n} timeout` : `confirmation run ${n} failed (exit ${run.exitCode})`;
          break;
        }
        if (!valid(result.values)) {
          invalidMetrics = true;
          values = result.values;
          metric = 0;
          break;
        }
        sampleValues.push(result.values); confirmSamples.push(result.values[state.metricName]);
        if (n === 2 && passesGate(confirmSamples[0]) !== passesGate(confirmSamples[1])) continue;
        confirmMethod = n === 2 ? 'mean' : 'median';
        const aggregate = nums => n === 2 ? nums.reduce((a, b) => a + b, 0) / nums.length : sortedMedian(nums);
        values = {};
        for (const key of new Set(sampleValues.flatMap(v => Object.keys(v)))) {
          const nums = sampleValues.map(v => v[key]).filter(Number.isFinite);
          if (nums.length) values[key] = aggregate(nums);
        }
        metric = values[state.metricName];
        break;
      }
    }
    let checks = null,
      checksTail = '';
    const checksFeed = chunk => {
      checksTail = (checksTail + chunk.toString()).slice(-65536);
    };
    if (passed && fs.existsSync(sessionFilePath(root, 'checks'))) {
      const t = Date.now();
      checks = await runSupervisedCommand({
        supervisorEntryPath: entrypoint,
        supervisorPrefixArgs: ['_supervise'],
        cwd: root,
        bashFile: sessionFilePath(root, 'checks'),
        timeoutMs: 1000 * (Number(p.checks_timeout ?? p.checks_timeout_seconds) || state.checksTimeoutSeconds),
        logPath: sessionFilePath(root, 'lastChecksLog'),
        signal: abort.signal,
        onStdoutChunk: checksFeed,
        onStderrChunk: checksFeed
      });
      spans.push({
        name: 'checks',
        startedAt: t,
        endedAt: Date.now(),
        source: 'automatic'
      });
      if (deferred) return {
        exitCode: signals[deferred]
      };
      if (checks.supervisorFailed || checks.error) return fail(`Checks supervisor failed: ${checks.error || 'unknown error'}`);
    }
    const checksPassed = !checks || checks.exitCode === 0 && !checks.timedOut;
    if (passed && checksPassed && (invalidMetrics || !valid(values))) return fail('Invalid benchmark output: required METRIC values are missing or invalid', 3);
    holding = true;
    const candidates = buildParetoCandidates(state.results, state.currentSegment, state.metricName);
    let verdict = null;
    if (passed && checksPassed && multi) {
      verdict = pareto ? classifyCandidate(values, computeParetoFrontier(candidates, state.objectives).frontier, state.objectives, p.keep_on_tie) : classifyGeoMeanCandidate(values, candidates, state.objectives, state.maxRegressionPercent, p.keep_on_tie);
    }
    const status = !passed ? 'crash' : !checksPassed ? 'checks_failed' : verdict ? verdict.status : best === null || isBetter(metric, best, state.bestDirection) || p.keep_on_tie && (metric === best || isWithinNoiseBand(metric, best, state.noisePercent)) ? 'keep' : 'discard';
    const number = state.results.length + 1,
      now = Date.now(),
      secondary = {
        ...values
      };
    delete secondary[state.metricName];
    const asi = {
      ...(p.asi || {})
    };
    if (confirmSamples.length) asi.confirm_samples = confirmSamples;
    if (confirmationFailure) asi.rollback_reason = confirmationFailure;
    if (p.hypothesis && !asi.hypothesis) asi.hypothesis = p.hypothesis;
    const revisit = flags['revisits-run'] !== undefined && /^[1-9]\d*$/.test(flags['revisits-run']) ? Number(flags['revisits-run']) : p.revisits_run;
    if (typeof revisit === 'number' && Number.isSafeInteger(revisit) && revisit > 0) asi.revisits_run = revisit;
    if (pareto && status === 'keep') {
      asi.frontier_branch = frontierBranchName(state.sessionId, number);
      if (verdict.dominatedRuns?.length) asi.dominated_runs = verdict.dominatedRuns;
    } else if (pareto && status === 'discard' && verdict.dominatedBy?.length) asi.dominated_by = verdict.dominatedBy;
    if (!asi.rollback_reason && status === 'crash') asi.rollback_reason = run.timedOut ? 'benchmark timeout' : `benchmark failed (exit ${run.exitCode})`;
    if (!asi.rollback_reason && status === 'checks_failed') asi.rollback_reason = checks.timedOut ? 'checks timeout' : 'checks.sh failed';
    const fullTiming = {
      ...summarizeTiming(spans, segment.at(-1)?.timestamp ?? state.currentSegmentStartedAt ?? started, now),
      warnings: timingWarnings.slice(0, 8)
    };
    const entry = {
      type: 'run',
      run: number,
      commit: head || '',
      metric,
      metrics: status === 'crash' ? {} : secondary,
      status,
      description: p.description,
      timestamp: now,
      ...(Object.keys(asi).length ? {
        asi
      } : {}),
      timing: fullTiming
    };
    entry.confidence = computeConfidence([...state.results, {
      ...entry,
      segment: state.currentSegment
    }], state.currentSegment, state.bestDirection);
    const learning = p.prev_learning && state.results.length ? {
      prev_learning: p.prev_learning,
      prev_run: state.results.at(-1).run
    } : {};
    const applyLearning = () => {
      if (learning.prev_learning) appendPrevLearningToLog(root, learning.prev_run, learning.prev_learning);
    };
    const pendingFile = sessionFilePath(root, 'pending');
    let attempt = 'clean';
    if (status === 'keep') {
      let prepared = {
        kind: 'clean',
        sha: head
      };
      if (git.inRepo) {
        await detachIfOnFrontierBranch(git.repoRoot, state.sessionId);
        prepared = await prepareKeepCommit(git.repoRoot, root, head, `autoresearch #${number}: ${p.description}`);
        if (prepared.kind === 'error') return fail(`Keep commit failed: ${prepared.message}`);
        entry.commit = prepared.sha;
      }
      writeFileAtomic(pendingFile, JSON.stringify({
        action: 'keep',
        head_before: head,
        commit_sha: entry.commit,
        entry,
        ...learning
      }));
      if (git.inRepo && prepared.kind === 'prepared') {
        const result = await finalizeKeepCommitRef(git.repoRoot, head, prepared.sha, `autoresearch #${number}: ${p.description}`);
        if (!result.ok) {
          if ((await getHeadSha(git.repoRoot)) === head) fs.unlinkSync(pendingFile);
          await resetIndexToHead(git.repoRoot);
          return fail(`Keep finalize failed: ${result.message}`);
        }
      }
      applyLearning();
      appendRunEntry(root, entry);
      if (pareto) await frontier(git, root);
      fs.unlinkSync(pendingFile);
    } else {
      if (git.inRepo) {
        const saved = await saveAttemptPlumbing(git.repoRoot, root, git.gitDir, state.sessionId, number, status, head);
        if (saved.kind === 'error') return fail(`Attempt save failed: ${saved.message}`);
        if (saved.kind === 'saved') {
          attempt = saved.sha;
          asi.attempt_commit = attempt;
          entry.asi = asi;
        }
      }
      writeFileAtomic(pendingFile, JSON.stringify({
        action: 'non_keep',
        head_before: head,
        attempt_sha: attempt,
        entry,
        ...learning
      }));
      if (git.inRepo) {
        const result = await discardUncommittedCode(git.repoRoot, root);
        if (!result.ok) return fail(`Revert failed; attempt ${attempt}: ${result.message}`);
      }
      applyLearning();
      appendRunEntry(root, entry);
      fs.unlinkSync(pendingFile);
    }
    holding = false;
    state = readLogState(root);
    refreshConfigLimits(root, state);
    const runs = state.results.filter(r => r.segment === state.currentSegment);
    const baseline = findBaselineMetric(state.results, state.currentSegment);
    const limitReached = state.maxExperiments !== null && runs.length >= state.maxExperiments;
    let report = `${{
      keep: '✅ KEEP',
      discard: '– DISCARD',
      crash: '💥 CRASH',
      checks_failed: '⚠️ CHECKS FAILED'
    }[status]} #${number}: ${p.description}\n`;
    if (baseline !== null) {
      report += `Baseline ${state.metricName}: ${baseline}`;
      if (best !== null) report += ` | best: ${best}`;
      if (status === 'keep' && best === null) report += ' (new baseline)';
      if ((status === 'keep' || status === 'discard') && Number.isFinite(metric)) {
        if (best !== null && best !== 0 && metric !== best) report += ` | this: ${metric} (${((metric - best) / Math.abs(best) * 100).toFixed(1)}% vs best)`;
        if (baseline !== 0 && metric !== baseline) report += ` (${((metric - baseline) / Math.abs(baseline) * 100).toFixed(1)}% vs baseline)`;
      }
      report += '\n';
    }
    if (confirmSamples.length > 1 && confirmMethod) report += `🔁 Confirmed (${confirmSamples.length} runs, ${confirmMethod}): ${Number(metric.toPrecision(12))} [${confirmSamples.join(', ')}]\n`;
    if (status === 'keep' && !multi && best !== null && !isBetter(metric, best, state.bestDirection) && p.keep_on_tie && metric !== best) report += `(kept on tie within ±${state.noisePercent}% noise band)\n`;
    if (status === 'discard' && !multi && best !== null && Number.isFinite(metric)) {
      const floor = computeNoiseFloor(state.results, state.currentSegment);
      if (floor !== null && Math.abs(metric - best) <= floor) report += `📊 Borderline discard: ${(Math.abs(metric - best) / floor).toFixed(1)}× noise floor${state.noisePercent === null ? ' (set noisePercent in .auto/config.json to auto-confirm)' : ''}\n`;
    }
    const original = firstComparableBaseline(state.results, state.metricName, state.metricUnit, state.bestDirection);
    if (status === 'keep' && original && original.segment !== state.currentSegment && original.metric) report += `Overall: ${((metric - original.metric) / Math.abs(original.metric) * 100).toFixed(1)}% from first baseline\n`;
    report += `TIMING start experiment_run ${started}\nTIMING end experiment_run ${ended}\n⏱ ${timingSummary(fullTiming)}\n`;
    if (timingWarnings.length) report += `Timing notes: ${timingWarnings.join('; ')}\n`;
    if (Object.keys(secondary).length) report += `Secondary: ${Object.entries(secondary).map(([k, v]) => `${k}: ${v}`).join('  ')}\n`;
    if (Number.isSafeInteger(asi.revisits_run) && asi.revisits_run > 0) report += `↻ Revisiting #${asi.revisits_run}\n`;
    if (status === 'keep' && entry.confidence !== null) report += `📊 Marginal confidence: ${entry.confidence.toFixed(1)}× noise floor\n`;
    report += `(${runs.length} experiments${state.maxExperiments !== null ? ` / ${state.maxExperiments} max` : ''})`;
    if (status === 'keep' && git.inRepo) report += `\nGit commit: ${entry.commit}`;
    if (attempt !== 'clean') report += `\nRestore attempt: git cherry-pick -n ${attempt}`;
    report += '\n📄 Full run log: .auto/last-run.log';
    if (checks) report += '\n📄 Full checks log: .auto/last-checks.log';
    const live = pareto ? computeParetoFrontier(buildParetoCandidates(state.results, state.currentSegment, state.metricName), state.objectives) : null;
    if (verdict?.score && !pareto) {
      const parts = state.objectives.map(o => {
        const pct = verdict.score.perObjectiveRawPct[o.name];
        return `${o.name} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
      });
      const pct = verdict.score.deltaPct;
      report += `\n🎯 Knee (geomean): ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% vs baseline (${parts.join(', ')})`;
    }
    if (live?.frontier.length) report += `\n🧬 Pareto frontier (${live.frontier.length}): ${live.frontier.map(x => `#${x.run} (${frontierBranchName(state.sessionId, x.run)})`).join(', ')}`;
    let nonKeep = 0,
      crashes = 0;
    for (const r of [...runs].reverse()) {
      if (r.status === 'keep') break;
      nonKeep++;
    }
    for (const r of [...runs].reverse()) {
      if (!['crash', 'checks_failed'].includes(r.status)) break;
      crashes++;
    }
    const baseSec = findBaselineSecondary(state.results, state.currentSegment, state.secondaryMetrics);
    const regressions = [], secondaryImprovements = [];
    const infoSet = new Set(state.informationalMetrics || []), activeNames = new Set(active.map(o => o.name));
    if (status === 'keep') for (const [name, value] of Object.entries(secondary)) {
      if (infoSet.has(name)) continue;
      const base = baseSec[name],
        def = state.secondaryMetrics.find(x => x.name === name) || {
          name
        };
      if (base && !isBetter(value, base, resolveSecondaryDirection(def, state.bestDirection))) {
        const pct = (value - base) / Math.abs(base) * 100;
        if (Math.abs(pct) >= 5) regressions.push({
          name,
          deltaPct: pct
        });
      }
    }
    const lastKeep = [...runs].reverse().find(r => r.status === 'keep');
    if (status === 'discard' && lastKeep) for (const [name, value] of Object.entries(secondary)) {
      if (infoSet.has(name) || activeNames.has(name) || !Number.isFinite(value)) continue;
      const ref = lastKeep.metrics?.[name];
      const def = state.secondaryMetrics.find(x => x.name === name) || { name };
      if (Number.isFinite(ref) && ref !== 0 && isBetter(value, ref, resolveSecondaryDirection(def, state.bestDirection))) {
        const pct = (value - ref) / Math.abs(ref) * 100;
        if (Math.abs(pct) >= 5) secondaryImprovements.push({ name, deltaPct: pct });
      }
    }
    for (const tip of selectExperimentTips({
      status,
      segmentCount: runs.length,
      durationSeconds: (ended - started) / 1000,
      timeGoalSeconds: state.experimentTimeGoalSeconds,
      slowRunCount: runs.filter(r => r.timing?.runSeconds > state.experimentTimeGoalSeconds).length,
      consecutiveNonKeep: nonKeep,
      consecutiveCrashes: crashes,
      hasCustomTimingSpans: spans.some(s => s.source === 'custom'),
      hasIdeas: fs.existsSync(sessionFilePath(root, 'ideas')),
      hasPriorDiscards: runs.slice(0, -1).some(r => r.status === 'discard'),
      limitReached,
      fullOutputPath: '.auto/last-run.log',
      checksLogPath: checks ? '.auto/last-checks.log' : null,
      secondaryRegressions: regressions,
      secondaryImprovements,
      crossover: live ? findCrossoverPair(live) : null,
      sessionId: state.sessionId,
      missingParams: [!asi.hypothesis && 'hypothesis', state.results.length > 1 && !p.prev_learning && 'prev_learning'].filter(Boolean)
    })) report += `\n${tip}`;
    if (state.compactEvery && runs.length % state.compactEvery === 0) report += "\nUpdate ## What's Been Tried in .auto/prompt.md.";
    if (!checksPassed) report += `\n── Checks output (last 80 lines) ──\n${checksTail.split('\n').slice(-80).join('\n')}\n`;
    report += `\n\n${tail.split('\n').slice(-10).join('\n').slice(-4096)}\n`;
    writeFileAtomic(sessionFilePath(root, 'lastResult'), report);
    if (!deferred) for (const event of limitReached ? ['after'] : ['after', 'before']) {
      const session = buildSessionSnapshot(state);
      const payload = event === 'after' ? {
        event,
        cwd: root,
        run_entry: entry,
        session
      } : {
        event,
        cwd: root,
        next_run: number + 1,
        last_run: entry,
        session
      };
      const steer = await fireHook(payload);
      if (steer) report += `\n--- ${event} hook ---\n${steer}\n--- end ${event} hook ---\n`;
    }
    writeFileAtomic(sessionFilePath(root, 'lastResult'), report);
    process.stdout.write(report);
    return {
      exitCode: deferred ? signals[deferred] : 0
    };
  } finally {
    for (const [sig, fn] of Object.entries(listeners)) process.removeListener(sig, fn);
    await releaseLock(lock.handle);
  }
}
export async function runStatus(flags) {
  const {
    git,
    root
  } = await context(flags.cwd);
  const lock = await inspectLock(git, root || path.resolve(flags.cwd || '.'));
  if (!root) return noSession();
  const state = readLogState(root);
  refreshConfigLimits(root, state);
  const runs = state.results.filter(r => r.segment === state.currentSegment);
  const kept = runs.filter(r => r.status === 'keep');
  const info = {
    root,
    lock,
    runs: runs.length,
    baseline: findBaselineMetric(state.results, state.currentSegment),
    best: kept.length ? kept.map(r => r.metric).reduce((a, b) => isBetter(b, a, state.bestDirection) ? b : a) : null,
    latest: runs.at(-1) || null,
    remaining: state.maxExperiments === null ? null : Math.max(0, state.maxExperiments - runs.length),
    pending: fs.existsSync(sessionFilePath(root, 'pending')),
    lastResult: fs.existsSync(sessionFilePath(root, 'lastResult'))
  };
  if (git.inRepo) info.frontierBranches = (await execGit(['for-each-ref', '--format=%(refname:short)', `refs/heads/autoresearch/frontier/${state.sessionId}`], {
    cwd: git.repoRoot
  })).stdout.trim().split('\n').filter(Boolean);
  console.log(flags.json ? JSON.stringify(info, null, 2) : `Session: ${root}\nRuns: ${info.runs}\nBaseline: ${info.baseline}\nBest: ${info.best}\nLock: ${lock.locked ? JSON.stringify(lock.holder) : 'unlocked'}\nPending: ${info.pending}\nLast result: ${info.lastResult}\nFrontier: ${(info.frontierBranches || []).join(', ')}`);
  return ok();
}
export async function runSummary(flags) {
  const {
    root
  } = await context(flags.cwd);
  if (!root) return noSession();
  const n = Number(flags.runs ?? 50);
  if (!Number.isInteger(n) || n < 1) return fail('Invalid --runs', 2);
  console.log(buildDeterministicSummary(root, {
    runs: n, report: Boolean(flags.report)
  }));
  return ok();
}
export async function runConfig(flags) {
  const {
    root
  } = await context(flags.cwd);
  if (!root) return noSession();
  let patch = flags.patch ? readJson(flags.patch) : {};
  if (!object(patch)) return fail('Patch must be an object', 2);
  for (const item of flags.set || []) {
    const i = item.indexOf('=');
    if (i < 1) return fail('--set requires key=value', 2);
    const val = item.slice(i + 1);
    try {
      patch[item.slice(0, i)] = JSON.parse(val);
    } catch {
      patch[item.slice(0, i)] = val;
    }
  }
  const valid = new Set(['maxIterations', 'compactEvery', 'experimentTimeGoalSeconds', 'timeoutSeconds', 'checksTimeoutSeconds', 'selectionStrategy', 'objectiveWeights', 'objectiveDirections', 'maxRegressionPercent', 'informationalMetrics', 'noisePercent']);
  for (const [k, v] of Object.entries(patch)) {
    if (!valid.has(k) || k === 'informationalMetrics' && !(Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim().length > 0)) || k === 'noisePercent' && !(v === null || typeof v === 'number' && Number.isFinite(v) && v > 0) || ['maxIterations', 'compactEvery', 'experimentTimeGoalSeconds', 'timeoutSeconds', 'checksTimeoutSeconds'].includes(k) && !(typeof v === 'number' && Number.isFinite(v) && v > 0) || k === 'selectionStrategy' && !['pareto', 'geomean'].includes(v) || k === 'maxRegressionPercent' && v !== null && !(typeof v === 'number' && v > 0) || ['objectiveWeights', 'objectiveDirections'].includes(k) && !object(v)) return fail(`Invalid config ${k}`, 2);
  }
  console.log(JSON.stringify(Object.keys(patch).length ? writeConfigPatch(root, patch) : readConfig(root), null, 2));
  return ok();
}
export async function runDoctor(flags) {
  const {
    git,
    root,
    dir
  } = await context(flags.cwd);
  let bad = false;
  for (const [name, good] of [['POSIX', process.platform !== 'win32'], ['Node >= 20', Number(process.versions.node.split('.')[0]) >= 20], ['git', spawnSync('git', ['--version']).status === 0], ['bash', spawnSync('bash', ['--version']).status === 0]]) {
    console.log(`${good ? 'OK' : 'FAIL'} ${name}`);
    if (!good) bad = true;
  }
  if (git.inRepo) {
    const head = await getHeadSha(git.repoRoot),
      ident = await checkCommitterIdentity(git.repoRoot);
    console.log(`${head ? 'OK' : 'FAIL'} born HEAD\n${ident.ok ? 'OK' : 'FAIL'} committer identity`);
    if (!head || !ident.ok) bad = true;
    if (await isPathInsideWorktreeAndUnignored(git.repoRoot, path.resolve(path.dirname(entrypoint), '..'))) console.log('WARNING skill directory is inside the worktree and unignored');
  } else console.log('Non-git mode: no commits or automatic discard reverts');
  const hookRoot = root || dir;
  if (['before', 'after'].some(stage => {
    try {
      fs.accessSync(hookScriptPath(hookRoot, stage), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }) && spawnSync('jq', ['--version']).status !== 0) console.log('WARNING executable hooks exist but jq is unavailable');
  const lock = await inspectLock(git, hookRoot);
  console.log(`Session: ${root || 'none'}\nLock: ${lock.locked ? lock.stale ? 'stale' : 'held' : 'unlocked'}`);
  return {
    exitCode: bad ? 1 : 0
  };
}
