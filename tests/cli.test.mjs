import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../skills/autoresearch/scripts/autoresearch.mjs', import.meta.url));
function git(cwd, ...args) { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); }
function setup(born = true) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoresearch-cli-')); git(dir, 'init', '-q'); git(dir, 'config', 'user.name', 'Test'); git(dir, 'config', 'user.email', 'test@example.com'); if (born) { fs.writeFileSync(path.join(dir,'code'), 'base\n'); git(dir, 'add', 'code'); git(dir, 'commit', '-qm', 'initial'); } return dir; }
function cliRun(cwd, args, input) { return spawnSync(process.execPath, [cli, ...args], { cwd, input, encoding: 'utf8', timeout: 30000 }); }
function init(dir, ...args) { const r = cliRun(dir, ['init','--name','Test','--metric-name','cost',...args]); assert.equal(r.status,0,r.stderr); }
function measure(dir, content) { fs.writeFileSync(path.join(dir,'.auto','measure.sh'), `#!/bin/bash\n${content}\n`, { mode: 0o755 }); }
function experiment(dir, desc = 'test') { return cliRun(dir, ['run','-d',desc]); }
function log(dir) { return fs.readFileSync(path.join(dir,'.auto','log.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(x => x.run); }
function fixture(fn) { const dir = setup(); try { fn(dir); } finally { fs.rmSync(dir,{recursive:true,force:true}); } }
test('doctor and unborn HEAD', () => { const d = setup(false); try { assert.equal(cliRun(d,['init','--name','x','--metric-name','cost']).status,5); assert.match(cliRun(d,['doctor']).stdout,/born HEAD/); } finally { fs.rmSync(d,{recursive:true,force:true}); } });
test('untracked preflight and adoption', () => fixture(d => { fs.writeFileSync(path.join(d,'extra'),'x'); assert.equal(cliRun(d,['init','--name','x','--metric-name','cost']).status,5); init(d,'--adopt-untracked'); }));
test('keep and discard preserve attempt', () => fixture(d => { init(d); measure(d,'echo METRIC cost=10'); fs.writeFileSync(path.join(d,'code'),'kept\n'); let r = experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d)[0].status,'keep'); measure(d,'echo METRIC cost=20'); fs.writeFileSync(path.join(d,'code'),'discarded\n'); r = experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d)[1].status,'discard'); assert.match(r.stdout,/git cherry-pick -n [a-f0-9]{40}/); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'kept\n'); }));
test('crash and failed checks', () => fixture(d => { init(d); measure(d,'exit 1'); let r = experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d)[0].status,'crash'); measure(d,'echo METRIC cost=10'); fs.writeFileSync(path.join(d,'.auto','checks.sh'),'exit 1\n'); r=experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d)[1].status,'checks_failed'); }));
test('missing metric leaves edits and log untouched', () => fixture(d => { init(d); measure(d,'echo nope'); fs.writeFileSync(path.join(d,'code'),'dirty'); const r=experiment(d); assert.equal(r.status,3,r.stderr); assert.equal(log(d).length,0); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'dirty'); }));
test('stdin JSON and explicit overrides', () => fixture(d => { init(d); measure(d,'echo METRIC cost=10'); const r=cliRun(d,['run','--stdin','-d','literal `yes`'],JSON.stringify({description:'other'})); assert.equal(r.status,0,r.stderr); assert.equal(log(d)[0].description,'literal `yes`'); }));
test('Pareto keeps incomparable candidates and creates branches', () => fixture(d => { init(d,'--objectives',JSON.stringify([{name:'cost',direction:'lower'},{name:'speed',direction:'higher'}]),'--strategy','pareto'); measure(d,'echo METRIC cost=10; echo METRIC speed=10'); fs.writeFileSync(path.join(d,'code'),'first'); let r=experiment(d); assert.equal(r.status,0,r.stderr); measure(d,'echo METRIC cost=11; echo METRIC speed=12'); fs.writeFileSync(path.join(d,'code'),'second'); r=experiment(d); assert.equal(r.status,0,r.stderr); assert.deepEqual(log(d).map(x=>x.status),['keep','keep']); assert.equal(git(d,'branch','--list','autoresearch/frontier/*').split('\n').length,2); }));
test('status summary config', () => fixture(d => { init(d); measure(d,'echo METRIC cost=10'); assert.equal(experiment(d).status,0); let r=cliRun(d,['status','--json']); assert.equal(JSON.parse(r.stdout).runs,1); r=cliRun(d,['summary']); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/Test/); r=cliRun(d,['config','--set','maxIterations=3']); assert.equal(r.status,0,r.stderr); assert.equal(JSON.parse(r.stdout).maxIterations,3); }));
test('pending non-git recovery ends invocation without running command', () => { const d = fs.mkdtempSync(path.join(os.tmpdir(),'autoresearch-nongit-')); try { init(d); const entry = {type:'run',run:1,metric:0,metrics:{},status:'crash',description:'recovered',timestamp:123,commit:''}; fs.writeFileSync(path.join(d,'.auto','pending.json'),JSON.stringify({action:'non_keep',attempt_sha:'clean',entry})); const r=cliRun(d,['run','-d','new','--command','touch should-not-exist']); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/Recovered run #1/); assert.equal(fs.existsSync(path.join(d,'should-not-exist')),false); assert.equal(log(d).length,1); } finally { fs.rmSync(d,{recursive:true,force:true}); } });
test('hook payloads identify the next and last run', () => fixture(d => {
  fs.mkdirSync(path.join(d,'.auto','hooks'),{recursive:true});
  fs.writeFileSync(path.join(d,'.auto','hooks','before.sh'), 'cat > .auto/before.json\n', {mode:0o755});
  fs.writeFileSync(path.join(d,'.auto','hooks','after.sh'), 'cat > .auto/after.json\n', {mode:0o755});
  init(d);
  let before=JSON.parse(fs.readFileSync(path.join(d,'.auto','before.json')));
  assert.equal(before.next_run,1); assert.equal(before.last_run,null);
  measure(d,'echo METRIC cost=10'); const r=experiment(d); assert.equal(r.status,0,r.stderr);
  before=JSON.parse(fs.readFileSync(path.join(d,'.auto','before.json')));
  const after=JSON.parse(fs.readFileSync(path.join(d,'.auto','after.json')));
  assert.equal(before.next_run,2); assert.equal(before.last_run.run,1); assert.equal(before.run_entry,undefined);
  assert.equal(after.run_entry.run,1); assert.equal(after.next_run,undefined);
}));
test('crash reporting excludes deltas and checks output appears on failure', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=10'); let r=experiment(d); assert.match(r.stdout,/new baseline/);
  measure(d,'exit 1'); r=experiment(d); assert.doesNotMatch(r.stdout,/vs best|vs baseline/); assert.match(log(d)[1].asi.rollback_reason,/benchmark failed/);
  measure(d,'echo METRIC cost=10'); fs.writeFileSync(path.join(d,'.auto','checks.sh'),'echo broken-check; exit 1\n');
  r=experiment(d); assert.match(r.stdout,/Checks output \(last 80 lines\)/); assert.match(r.stdout,/broken-check/);
}));
test('pending recovery applies prior learning before logging the recovered run', () => {
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'autoresearch-learning-')); try {
    init(d); measure(d,'echo METRIC cost=10'); assert.equal(experiment(d).status,0);
    const entry={type:'run',run:2,metric:0,metrics:{},status:'crash',description:'recovered',timestamp:123,commit:''};
    fs.writeFileSync(path.join(d,'.auto','pending.json'),JSON.stringify({action:'non_keep',attempt_sha:'clean',entry,prev_run:1,prev_learning:'useful'}));
    const r=experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d)[0].asi.learning,'useful'); assert.equal(log(d).length,2);
  } finally {fs.rmSync(d,{recursive:true,force:true});}
});
test('noise confirmation uses mean or tiebreaker and runs checks once', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0);
  assert.equal(cliRun(d,['config','--patch',JSON.stringify({noisePercent:5})]).status,0);
  fs.writeFileSync(path.join(d,'.auto','checks.sh'),'echo check >> .auto/check-count\n');
  measure(d, 'n=$(cat .auto/count 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > .auto/count; case "$n" in 1) v=99;; 2) v=98;; esac; echo METRIC cost=$v');
  let r=experiment(d); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/Confirmed \(2 runs, mean\): 98.5/); assert.equal(log(d).at(-1).metric,98.5); assert.equal(fs.readFileSync(path.join(d,'.auto','check-count'),'utf8').trim(),'check');
  fs.rmSync(path.join(d,'.auto','count')); fs.rmSync(path.join(d,'.auto','check-count'));
  measure(d, 'n=$(cat .auto/count 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > .auto/count; case "$n" in 1) v=98;; 2) v=101;; 3) v=97;; esac; echo METRIC cost=$v');
  r=experiment(d); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/Confirmed \(3 runs, median\): 98/); assert.deepEqual(log(d).at(-1).asi.confirm_samples,[98,101,97]); assert.equal(fs.readFileSync(path.join(d,'.auto','check-count'),'utf8').trim(),'check');
}));
test('confirmation crash skips checks and retains samples', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0); cliRun(d,['config','--set','noisePercent=5']);
  fs.writeFileSync(path.join(d,'.auto','checks.sh'),'touch .auto/check-ran\n');
  measure(d,'if test -f .auto/seen; then exit 7; fi; touch .auto/seen; echo METRIC cost=99');
  const r=experiment(d); assert.equal(r.status,0,r.stderr); const entry=log(d).at(-1); assert.equal(entry.status,'crash'); assert.equal(entry.metric,0); assert.deepEqual(entry.asi.confirm_samples,[99]); assert.match(entry.asi.rollback_reason,/confirmation run 2 failed/); assert.equal(fs.existsSync(path.join(d,'.auto','check-ran')),false);
}));
test('confirmation tiebreaker rescues a noisy borderline negative first sample', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0); cliRun(d,['config','--set','noisePercent=5']);
  measure(d,'n=$(cat .auto/count 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > .auto/count; case "$n" in 1) v=104;; 2) v=98;; 3) v=98;; esac; echo METRIC cost=$v');
  const r=experiment(d); assert.equal(r.status,0,r.stderr); const entry=log(d).at(-1); assert.equal(entry.status,'keep'); assert.equal(entry.metric,98); assert.deepEqual(entry.asi.confirm_samples,[104,98,98]); assert.match(r.stdout,/Confirmed \(3 runs, median\): 98/);
}));
test('summary report and live config validation', () => fixture(d => {
  init(d); fs.writeFileSync(path.join(d,'.auto','prompt.md'),'SECRET_RULE\n'); fs.writeFileSync(path.join(d,'.auto','ideas.md'),'SECRET_IDEA\n');
  assert.equal(cliRun(d,['config','--patch',JSON.stringify({noisePercent:0})]).status,2); assert.equal(cliRun(d,['config','--patch',JSON.stringify({informationalMetrics:[' ']})]).status,2);
  assert.equal(cliRun(d,['config','--patch',JSON.stringify({maxIterations:1,noisePercent:null,informationalMetrics:['x']})]).status,0);
  measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0);
  const summary=cliRun(d,['summary']); assert.match(summary.stdout,/Iteration limit reached \(1 \/ 1 runs\)/); assert.doesNotMatch(summary.stdout,/Do not stop until interrupted|Continue the experiment loop/); assert.match(summary.stdout,/SECRET_RULE/);
  const report=cliRun(d,['summary','--report']); assert.match(report.stdout,/# Autoresearch Report/); assert.doesNotMatch(report.stdout,/Next Step|conversation history|SECRET_RULE|SECRET_IDEA/);
}));
test('noise ties are bounded by segment best', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0); cliRun(d,['config','--set','noisePercent=5']);
  measure(d,'echo METRIC cost=104'); let r=cliRun(d,['run','-d','tie','--keep-on-tie']); assert.equal(r.status,0,r.stderr); assert.equal(log(d).at(-1).status,'keep'); assert.match(r.stdout,/kept on tie within/);
  measure(d,'echo METRIC cost=108'); r=cliRun(d,['run','-d','drift','--keep-on-tie']); assert.equal(r.status,0,r.stderr); assert.equal(log(d).at(-1).status,'discard');
}));
test('discards advise only secondary gains against latest keep, respecting informational metrics', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100; echo METRIC memory=100'); assert.equal(experiment(d).status,0);
  measure(d,'echo METRIC cost=90; echo METRIC memory=80'); assert.equal(experiment(d).status,0);
  measure(d,'echo METRIC cost=95; echo METRIC memory=78'); let r=experiment(d); assert.doesNotMatch(r.stdout,/secondary metric improved/);
  measure(d,'echo METRIC cost=95; echo METRIC memory=70'); r=experiment(d); assert.match(r.stdout,/secondary metric improved/);
  cliRun(d,['config','--patch',JSON.stringify({informationalMetrics:['memory']})]); r=experiment(d); assert.doesNotMatch(r.stdout,/secondary metric improved/);
  measure(d,'echo METRIC cost=80; echo METRIC memory=120'); r=experiment(d); assert.doesNotMatch(r.stdout,/Secondary tradeoff/);
  cliRun(d,['config','--patch',JSON.stringify({informationalMetrics:[]})]);
  measure(d,'echo METRIC cost=70'); assert.equal(experiment(d).status,0);
  measure(d,'echo METRIC cost=75; echo METRIC memory=50'); r=experiment(d); assert.doesNotMatch(r.stdout,/secondary metric improved/);
}));
test('confirmation median rejects a lucky first sample and aggregates secondary values', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0); cliRun(d,['config','--set','noisePercent=5']);
  measure(d,'n=$(cat .auto/count 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > .auto/count; case "$n" in 1) v=99; m=10;; 2) v=102; m=30;; 3) v=103; m=20;; esac; echo METRIC cost=$v; echo METRIC memory=$m');
  const r=experiment(d); assert.equal(r.status,0,r.stderr); const entry=log(d).at(-1); assert.equal(entry.status,'discard'); assert.equal(entry.metric,102); assert.equal(entry.metrics.memory,20); assert.match(r.stdout,/Confirmed \(3 runs, median\)/);
}));
test('borderline discard displays noise floor and configuration hint', () => fixture(d => {
  init(d); for (const n of [100,104,102]) { measure(d,`echo METRIC cost=${n}`); assert.equal(experiment(d).status,0); }
  measure(d,'echo METRIC cost=101'); const r=experiment(d); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/Borderline discard: .*noise floor.*set noisePercent/);
}));
test('missing metric during confirmation leaves run unrecorded', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0); cliRun(d,['config','--set','noisePercent=5']);
  measure(d,'if test -f .auto/seen; then echo no-metric; else touch .auto/seen; echo METRIC cost=99; fi');
  const r=experiment(d); assert.equal(r.status,3); assert.equal(log(d).length,1);
}));
test('failing checks still record and revert when metrics are missing', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0);
  fs.writeFileSync(path.join(d,'.auto','checks.sh'),'exit 1\n');
  fs.writeFileSync(path.join(d,'code'),'broken\n');
  measure(d,'echo no-metric');
  let r=experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d).at(-1).status,'checks_failed'); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'base\n');
  cliRun(d,['config','--set','noisePercent=5']);
  fs.writeFileSync(path.join(d,'code'),'broken-confirm\n');
  measure(d,'if test -f .auto/seen; then echo no-metric; else touch .auto/seen; echo METRIC cost=99; fi');
  r=experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(log(d).at(-1).status,'checks_failed'); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'base\n');
}));
test('last-run.log preserves output from all confirmation samples', () => fixture(d => {
  init(d); measure(d,'echo METRIC cost=100'); assert.equal(experiment(d).status,0); cliRun(d,['config','--set','noisePercent=5']);
  measure(d,'n=$(cat .auto/count 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > .auto/count; echo "sample-$n-diag"; case "$n" in 1) v=104;; 2) v=98;; 3) v=98;; esac; echo METRIC cost=$v');
  const r=experiment(d); assert.equal(r.status,0,r.stderr);
  const runLog=fs.readFileSync(path.join(d,'.auto','last-run.log'),'utf8');
  assert.match(runLog,/sample-1-diag/); assert.match(runLog,/--- confirmation run 2 ---/); assert.match(runLog,/sample-2-diag/); assert.match(runLog,/--- confirmation run 3 ---/); assert.match(runLog,/sample-3-diag/);
}));
