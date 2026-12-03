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
