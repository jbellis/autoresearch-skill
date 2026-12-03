import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli = fileURLToPath(new URL('../skills/autoresearch/scripts/autoresearch.mjs', import.meta.url));
function cmd(cwd, exe, args, options={}) { const env={...process.env,...options.env}; delete env.NODE_TEST_CONTEXT; return spawnSync(exe,args,{cwd,encoding:'utf8',timeout:30000,...options,env}); }
function git(cwd,...args) { const r=cmd(cwd,'git',args); assert.equal(r.status,0,r.stderr); return r.stdout.trim(); }
function run(cwd,...args) { return cmd(cwd,process.execPath,[cli,...args]); }
function setup(t) {
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'ar-hardening-')); t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  git(d,'init','-q'); git(d,'config','user.name','Test'); git(d,'config','user.email','test@example.com');
  fs.writeFileSync(path.join(d,'code'),'base\n'); git(d,'add','code'); git(d,'commit','-qm','base');
  const r=run(d,'init','--name','Test','--metric-name','cost'); assert.equal(r.status,0,r.stderr); return d;
}
function write(d,p,s) { fs.writeFileSync(path.join(d,p),s); }
function entries(d) { return fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8').trim().split('\n').map(JSON.parse); }
function measure(d,script) { write(d,'.auto/measure.sh','#!/bin/bash\n'+script+'\n'); fs.chmodSync(path.join(d,'.auto/measure.sh'),0o755); }
function experiment(d,...args) { return run(d,'run','--description','test',...args); }
function entry(status,sha) { return {run:1,commit:sha,metric:10,metrics:{cost:10},status,description:'recovered',timestamp:123,segment:0}; }
for (const mode of ['keep-before','keep-after','nonkeep-logged','nonkeep-attempt','nonkeep-edited','nonkeep-clean']) {
 test(`pending recovery ${mode} ends invocation`, t=>{
  const d=setup(t), head=git(d,'rev-parse','HEAD');
  write(d,'code','attempt\n'); git(d,'add','code'); git(d,'commit','-qm','attempt'); const sha=git(d,'rev-parse','HEAD');
  if(mode!=='keep-after') git(d,'reset','--hard',head);
  const isKeep=mode.startsWith('keep'); const e=entry(isKeep?'keep':'discard',isKeep?sha:head);
  if(mode==='nonkeep-logged') { fs.appendFileSync(path.join(d,'.auto/log.jsonl'),JSON.stringify(e)+'\n'); write(d,'code','post crash\n'); }
  if(mode==='nonkeep-attempt') write(d,'code','attempt\n');
  if(mode==='nonkeep-edited') write(d,'code','post crash\n');
  if(mode==='nonkeep-clean') write(d,'code','post crash\n');
  write(d,'.auto/pending.json',JSON.stringify({action:isKeep?'keep':'non_keep',head_before:head,commit_sha:sha,attempt_sha:mode==='nonkeep-clean'?'clean':sha,entry:e}));
  const r=experiment(d,'--command','touch should-not-exist'); assert.equal(r.status,0,r.stderr); assert.equal(fs.existsSync(path.join(d,'should-not-exist')),false); assert.equal(fs.existsSync(path.join(d,'.auto/pending.json')),false);
  assert.equal(entries(d).filter(x=>x.run===1).length,1);
  if(isKeep) { assert.equal(git(d,'rev-parse','HEAD'),sha); assert.equal(git(d,'diff','--cached','--name-only'),''); }
  if(mode==='nonkeep-logged'||mode==='nonkeep-clean') assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'post crash\n');
  if(mode==='nonkeep-attempt'||mode==='nonkeep-edited') assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'base\n');
  if(mode==='nonkeep-edited') {
   const shas=[...r.stdout.matchAll(/git cherry-pick -n ([a-f0-9]{40})/g)].map(x=>x[1]); assert.equal(shas.length,2,JSON.stringify({stdout:r.stdout,stderr:r.stderr})); assert.ok(shas.includes(sha));
   for(const s of shas) { git(d,'cat-file','-e',s); git(d,'cherry-pick','-n',s); git(d,'reset','--hard',head); }
  }
 });
}
test('large benchmark output keeps early metric and complete log',t=>{
 const d=setup(t); measure(d,"echo METRIC cost=10\nhead -c 1100000 /dev/zero | tr '\\0' x\nhead -c 1100000 /dev/zero | tr '\\0' y >&2\necho END");
 const r=experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(entries(d).find(x=>x.run).metric,10); const raw=fs.readFileSync(path.join(d,'.auto/last-run.log'),'utf8'); assert.equal((raw.match(/x/g)||[]).length,1100000); assert.equal((raw.match(/y/g)||[]).length,1100000); assert.ok(r.stdout.length<100000);
});
test('background child holding stdout does not stall benchmark',t=>{
 const d=setup(t); measure(d,'sleep 60 & echo METRIC cost=10; exit 0'); const start=Date.now();
 const r=experiment(d,'--timeout','8'); assert.equal(r.status,0,r.stderr); assert.ok(Date.now()-start<6000); assert.equal(entries(d).find(x=>x.run).status,'keep');
});
test('failed keep preserves log and working file',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); assert.equal(experiment(d).status,0); measure(d,'echo METRIC cost=9'); write(d,'code','edited\n'); const before=fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8');
 const r=cmd(d,process.execPath,[cli,'run','-d','bad','--prev-learning','lesson'],{env:{...process.env,GIT_COMMITTER_NAME:''}});
 assert.equal(r.status,1,r.stderr); assert.equal(fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8'),before); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'edited\n');
});
test('torn log remains valid when a run appends',t=>{
 const d=setup(t); const p=path.join(d,'.auto/log.jsonl'); fs.writeFileSync(p,fs.readFileSync(p,'utf8').trimEnd()); measure(d,'echo METRIC cost=10'); const r=experiment(d); assert.equal(r.status,0,r.stderr); assert.equal(entries(d).filter(x=>x.run).length,1);
});
test('subdirectory session owns source files and discovery walks up',t=>{
 const d=setup(t); fs.rmSync(path.join(d,'.auto'),{recursive:true,force:true});
 fs.mkdirSync(path.join(d,'sub/deep'),{recursive:true}); fs.mkdirSync(path.join(d,'scripts')); write(d,'scripts/autoresearch.mjs','old\n'); git(d,'add','scripts'); git(d,'commit','-qm','source');
 let r=run(path.join(d,'sub'),'init','--name','Sub','--metric-name','cost'); assert.equal(r.status,0,r.stderr);
 assert.match(fs.readFileSync(path.join(d,'.git/info/exclude'),'utf8'),/\/sub\/\.auto\//);
 r=run(d,'init','--name','Other','--metric-name','cost'); assert.equal(r.status,5,r.stderr);
 write(d,'sub/.auto/measure.sh','#!/bin/bash\necho METRIC cost=10\n'); fs.chmodSync(path.join(d,'sub/.auto/measure.sh'),0o755);
 write(d,'scripts/autoresearch.mjs','kept\n'); r=experiment(path.join(d,'sub/deep')); assert.equal(r.status,0,r.stderr); assert.equal(git(d,'show','HEAD:scripts/autoresearch.mjs'),'kept');
 write(d,'sub/.auto/measure.sh','#!/bin/bash\necho METRIC cost=20\n'); write(d,'scripts/autoresearch.mjs','discarded\n'); r=experiment(path.join(d,'sub/deep')); assert.equal(r.status,0,r.stderr); assert.equal(fs.readFileSync(path.join(d,'scripts/autoresearch.mjs'),'utf8'),'kept\n');
});
test('hook can read last result and JSON descriptions are literal',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); fs.mkdirSync(path.join(d,'.auto/hooks'));
 write(d,'.auto/hooks/after.sh',"#!/bin/bash\ncat >/dev/null\ntest -s .auto/last-result.txt || exit 1\ngrep -q 'keep' .auto/last-result.txt || exit 2\necho hook-verified\n"); fs.chmodSync(path.join(d,'.auto/hooks/after.sh'),0o755);
 const r=cmd(d,process.execPath,[cli,'run','--stdin'],{input:JSON.stringify({description:'literal `touch injected`'})}); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/hook-verified/); assert.equal(fs.existsSync(path.join(d,'injected')),false); assert.equal(entries(d).find(x=>x.run).description,'literal `touch injected`');
});
test('crashes do not establish baseline; lifetime comparison survives re-init',t=>{
 const d=setup(t); measure(d,'exit 1'); let r=experiment(d); assert.equal(r.status,0,r.stderr);
 r=run(d,'status','--json'); assert.equal(JSON.parse(r.stdout).baseline,null);
 measure(d,'echo METRIC cost=100'); r=experiment(d); assert.match(r.stdout,/new baseline/);
 r=run(d,'init','--name','Test','--metric-name','cost'); assert.equal(r.status,0,r.stderr);
 measure(d,'echo METRIC cost=80'); r=experiment(d); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/Overall: -20\.0% from first baseline/);
 measure(d,'echo METRIC cost=70'); r=experiment(d); assert.equal(r.status,0,r.stderr); const one=run(d,'summary'), two=run(d,'summary'); assert.equal(one.status,0,one.stderr); assert.equal(one.stdout,two.stdout); assert.match(one.stdout,/Kept Milestones/); assert.match(one.stdout,/-30\.0% from first baseline/); assert.match(one.stdout,/80/); assert.match(one.stdout,/70/);
});
test('timing spans persist in JSONL and timeout is recorded',t=>{
 const d=setup(t); measure(d,'echo TIMING start compile; echo TIMING end compile; echo METRIC cost=10'); let r=experiment(d); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/TIMING start experiment_run/); assert.match(r.stdout,/TIMING end experiment_run/); assert.match(JSON.stringify(entries(d).find(x=>x.run).timing),/compile/);
 measure(d,'sleep 20'); r=experiment(d,'--timeout','1'); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/TIMING end experiment_run/); assert.equal(entries(d).filter(x=>x.run).at(-1).status,'crash');
});
test('unexpected HEAD is refused with recovery advice and an earlier keep is accepted',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); write(d,'code','kept\n'); let r=experiment(d); assert.equal(r.status,0,r.stderr); const kept=git(d,'rev-parse','HEAD');
 write(d,'code','external\n'); git(d,'add','code'); git(d,'commit','-qm','external'); r=experiment(d); assert.equal(r.status,5,r.stderr); assert.match(r.stderr,/Unexpected HEAD/); assert.match(r.stderr,/git reset --soft/);
 git(d,'switch','--detach',kept); measure(d,'echo METRIC cost=9'); r=experiment(d); assert.equal(r.status,0,r.stderr);
});
test('linked worktrees have distinct sessions and attempt refs',t=>{
 const d=setup(t), w=d+'-linked'; t.after(()=>fs.rmSync(w,{recursive:true,force:true})); git(d,'worktree','add','-qb','linked',w);
 let r=run(w,'init','--name','Other','--metric-name','cost'); assert.equal(r.status,0,r.stderr);
 for(const dir of [d,w]) { measure(dir,'echo METRIC cost=10'); r=experiment(dir); assert.equal(r.status,0,r.stderr); write(dir,'code','discard\n'); measure(dir,'echo METRIC cost=20'); r=experiment(dir); assert.equal(r.status,0,r.stderr); }
 const ids=[d,w].map(dir=>entries(dir).find(x=>x.type==='config').session_id); assert.notEqual(ids[0],ids[1]);
 for(const id of ids) assert.match(git(d,'for-each-ref','--format=%(refname)',`refs/autoresearch/${id}/attempts`),/attempts\/2/);
});
test('live maxIterations and checks affect the next run',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); let r=experiment(d); assert.equal(r.status,0,r.stderr);
 write(d,'.auto/config.json',JSON.stringify({maxIterations:1})); r=experiment(d); assert.match(r.stdout,/Maximum experiments reached/); assert.equal(entries(d).filter(x=>x.run).length,1);
 write(d,'.auto/config.json',JSON.stringify({maxIterations:3})); write(d,'.auto/checks.sh','#!/bin/bash\necho unique-check-failure\nexit 1\n'); fs.chmodSync(path.join(d,'.auto/checks.sh'),0o755); measure(d,'echo METRIC cost=5'); write(d,'code','blocked\n'); r=experiment(d); assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/unique-check-failure/); assert.equal(entries(d).filter(x=>x.run).at(-1).status,'checks_failed'); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'base\n');
});

const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
async function waitFor(f, timeout=7000) { const end=Date.now()+timeout; while(Date.now()<end) { const value=f(); if(value) return value; await sleep(20); } throw Error('timed out waiting for subprocess'); }
test('SIGINT during checks preserves edits, prior learning and log',async t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); assert.equal(experiment(d).status,0);
 write(d,'code','must survive\n'); measure(d,'echo METRIC cost=9'); write(d,'.auto/checks.sh','#!/bin/bash\ntouch .auto/checks-started\nexec sleep 30\n'); fs.chmodSync(path.join(d,'.auto/checks.sh'),0o755);
 const log=fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8');
 const p=spawn(process.execPath,[cli,'run','-d','interrupt','--prev-learning','must not be written'],{cwd:d,stdio:['ignore','pipe','pipe']}); p.stdout.resume(); p.stderr.resume();
 t.after(()=>{try{p.kill('SIGKILL');}catch{}});
 await waitFor(()=>fs.existsSync(path.join(d,'.auto/checks-started'))); const done=new Promise(resolve=>p.once('close',(code,signal)=>resolve({code,signal}))); p.kill('SIGINT');
 assert.deepEqual(await done,{code:130,signal:null}); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'must survive\n'); assert.equal(fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8'),log);
});
test('killing CLI process group leaves no benchmark grandchild',async t=>{
 const d=setup(t); measure(d,"sleep 60 & echo $! > .auto/grandchild; while :; do echo continuous-output; done");
 const p=spawn(process.execPath,[cli,'run','-d','killed'],{cwd:d,detached:true,stdio:['ignore','pipe','pipe']}); p.stdout.resume(); p.stderr.resume();
 let grandchild; t.after(()=>{try{process.kill(-p.pid,'SIGKILL');}catch{} if(grandchild) try{process.kill(grandchild,'SIGKILL');}catch{}});
 grandchild=await waitFor(()=>fs.existsSync(path.join(d,'.auto/grandchild')) && Number(fs.readFileSync(path.join(d,'.auto/grandchild'),'utf8')));
 const exited=new Promise(resolve=>p.once('exit',resolve)); process.kill(-p.pid,'SIGKILL'); await exited;
 await waitFor(()=>{try{process.kill(grandchild,0); return false;}catch(e){if(e.code==='ESRCH') return true; throw e;}},7000);
});
for (const [outcome, value] of [['keep','9'],['discard','12'],['crash',null]]) for (const limit of [false,true]) {
 test(`revisit ${outcome} ${limit?'at':'below'} iteration limit`,t=>{
  const d=setup(t); measure(d,'echo METRIC cost=10'); assert.equal(experiment(d).status,0); measure(d,'echo METRIC cost=12'); assert.equal(experiment(d).status,0);
  if(limit) write(d,'.auto/config.json',JSON.stringify({maxIterations:3})); measure(d,value===null?'exit 1':`echo METRIC cost=${value}`);
  const r=experiment(d,'--revisits-run','1'); assert.equal(r.status,0,r.stderr); assert.equal(entries(d).filter(x=>x.run).at(-1).status,outcome); assert.match(r.stdout,/Revisiting #1/);
  if(outcome==='keep'&&!limit) assert.match(r.stdout,/invalidates a prior discard's assumption/); else assert.doesNotMatch(r.stdout,/invalidates a prior discard's assumption/);
 });
}
test('malformed revisit JSON values are ignored',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10');
 for(const value of ['1',-1,1.5,true]) { const r=cmd(d,process.execPath,[cli,'run','--stdin'],{input:JSON.stringify({description:'test',revisits_run:value})}); assert.equal(r.status,0,r.stderr); assert.equal(entries(d).filter(x=>x.run).at(-1).asi?.revisits_run,undefined); assert.doesNotMatch(r.stdout,/Revisiting #/); }
 for(const value of ['-1','1.5','garbage']) { const r=experiment(d,`--revisits-run=${value}`); assert.equal(r.status,0,r.stderr); assert.equal(entries(d).filter(x=>x.run).at(-1).asi?.revisits_run,undefined); assert.doesNotMatch(r.stdout,/Revisiting #/); }
});
test('concurrent stale lock reclaimers allow only one CLI run',async t=>{
 const d=setup(t); measure(d,'sleep 1; echo METRIC cost=10');
 const blob=cmd(d,'git',['hash-object','-w','--stdin'],{input:JSON.stringify({pid:2147483647})}); assert.equal(blob.status,0,blob.stderr); git(d,'update-ref','refs/worktree/autoresearch/lock',blob.stdout.trim());
 const child=()=>{const p=spawn(process.execPath,[cli,'run','-d','race'],{cwd:d,stdio:['ignore','pipe','pipe']}); let err=''; p.stdout.resume(); p.stderr.on('data',b=>err+=b); return new Promise((resolve,reject)=>{p.on('error',reject);p.on('close',code=>resolve({code,err}));});};
 const results=await Promise.all([child(),child()]); assert.deepEqual(results.map(r=>r.code).sort(),[0,4],JSON.stringify(results)); assert.equal(entries(d).filter(x=>x.run).length,1);
});
test('attempt commit failure leaves edited working tree and log untouched',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); assert.equal(experiment(d).status,0); measure(d,'echo METRIC cost=20'); write(d,'code','preserve me\n'); const log=fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8');
 const r=cmd(d,process.execPath,[cli,'run','-d','save fails'],{env:{GIT_COMMITTER_NAME:''}}); assert.equal(r.status,1,r.stderr); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'preserve me\n'); assert.equal(fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8'),log);
});
test('geomean rejects a secondary cliff and honors live weights',t=>{
 const d=setup(t); let r=run(d,'init','--name','multi','--metric-name','cost','--objectives',JSON.stringify([{name:'cost',direction:'lower'},{name:'speed',direction:'higher'}])); assert.equal(r.status,0,r.stderr);
 const runMetrics=(a,b)=>{measure(d,`echo METRIC cost=${a}; echo METRIC speed=${b}`); const x=experiment(d); assert.equal(x.status,0,x.stderr); return entries(d).filter(e=>e.run).at(-1).status;};
 assert.equal(runMetrics(100,100),'keep'); write(d,'.auto/config.json',JSON.stringify({maxRegressionPercent:10})); assert.equal(runMetrics(50,70),'discard');
 write(d,'.auto/config.json',JSON.stringify({maxRegressionPercent:50,objectiveWeights:{cost:1,speed:10}})); assert.equal(runMetrics(80,90),'discard');
 write(d,'.auto/config.json',JSON.stringify({maxRegressionPercent:50,objectiveWeights:{cost:10,speed:1}})); assert.equal(runMetrics(80,90),'keep');
 measure(d,'echo METRIC cost=70; echo METRIC speed=0'); r=experiment(d); assert.equal(r.status,3,r.stderr); assert.equal(entries(d).filter(e=>e.run).length,4);
});
test('Pareto noise margin survives reload and prunes dominated frontier branches',t=>{
 const d=setup(t); let r=run(d,'init','--name','pareto','--metric-name','cost','--objectives',JSON.stringify([{name:'cost',direction:'lower',minDeltaPercent:5},{name:'speed',direction:'higher',minDeltaPercent:5}]),'--strategy','pareto'); assert.equal(r.status,0,r.stderr);
 let output=''; const runMetrics=(a,b)=>{write(d,'code',`${a},${b}\n`); measure(d,`echo METRIC cost=${a}; echo METRIC speed=${b}`); const x=experiment(d); assert.equal(x.status,0,x.stderr); output=x.stdout; return entries(d).filter(e=>e.run).at(-1).status;};
 assert.equal(runMetrics(100,100),'keep'); assert.equal(runMetrics(99,101),'discard'); assert.equal(runMetrics(110,120),'keep'); assert.match(output,/Pareto frontier specialists/); assert.match(output,/git diff/); const branches=git(d,'branch','--list','autoresearch/frontier/*'); assert.equal(branches.split('\n').length,2); assert.equal(runMetrics(90,130),'keep'); const now=git(d,'branch','--list','autoresearch/frontier/*'); assert.equal(now.split('\n').length,1); assert.match(now,/run-4/);
});
test('frontier attached keep detaches and re-init preserves prior segment branches',t=>{
 const d=setup(t), obj=JSON.stringify([{name:'cost',direction:'lower'},{name:'speed',direction:'higher'}]); let r=run(d,'init','--name','p','--metric-name','cost','--objectives',obj,'--strategy','pareto'); assert.equal(r.status,0,r.stderr);
 const doRun=(a,b)=>{write(d,'code',`${a},${b}\n`); measure(d,`echo METRIC cost=${a}; echo METRIC speed=${b}`); const x=experiment(d); assert.equal(x.status,0,x.stderr);};
 doRun(100,100); doRun(110,120); const branch=git(d,'branch','--list','autoresearch/frontier/*run-1').trim(); const old=git(d,'rev-parse',branch); git(d,'switch',branch); doRun(95,95); assert.equal(cmd(d,'git',['symbolic-ref','-q','HEAD']).status,1); assert.equal(git(d,'rev-parse',branch),old);
 const prior=git(d,'for-each-ref','--format=%(refname)','refs/heads/autoresearch/frontier/').split('\n').filter(Boolean);
 r=run(d,'init','--name','p','--metric-name','cost','--objectives',obj,'--strategy','pareto'); assert.equal(r.status,0,r.stderr); doRun(80,130);
 for(const ref of prior) assert.equal(cmd(d,'git',['show-ref','--verify','--quiet',ref]).status,0,ref);
 const first=git(d,'for-each-ref','--format=%(refname)','refs/heads/autoresearch/frontier/').split('\n')[0]; const log=fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8'); git(d,'switch','--detach',first); assert.equal(fs.readFileSync(path.join(d,'.auto/log.jsonl'),'utf8'),log);
});
test('hook payloads and early result are available during a slow after hook',async t=>{
 const d=setup(t); fs.mkdirSync(path.join(d,'.auto/hooks'));
 write(d,'.auto/hooks/before.sh','#!/bin/bash\ncat > .auto/before.json\n'); write(d,'.auto/hooks/after.sh','#!/bin/bash\ncat > .auto/after.json\ntest -s .auto/last-result.txt || exit 5\ncp .auto/last-result.txt .auto/result-during-hook\ntouch .auto/hook-started\nsleep 1\n');
 for(const stage of ['before','after']) fs.chmodSync(path.join(d,`.auto/hooks/${stage}.sh`),0o755);
 let r=run(d,'init','--name','Test','--metric-name','cost'); assert.equal(r.status,0,r.stderr); const first=JSON.parse(fs.readFileSync(path.join(d,'.auto/before.json'))); assert.deepEqual(Object.keys(first).sort(),['cwd','event','last_run','next_run','session']); assert.equal(first.event,'before'); assert.equal(first.cwd,d); assert.equal(first.next_run,1); assert.equal(first.last_run,null); assert.equal(first.session.baseline_metric,null);
 measure(d,'echo METRIC cost=10'); const p=spawn(process.execPath,[cli,'run','-d','hook'],{cwd:d,stdio:['ignore','pipe','pipe']}); p.stdout.resume(); p.stderr.resume(); const done=new Promise(resolve=>p.on('close',resolve));
 await waitFor(()=>fs.existsSync(path.join(d,'.auto/hook-started'))); assert.equal(p.exitCode,null); assert.match(fs.readFileSync(path.join(d,'.auto/result-during-hook'),'utf8'),/KEEP/); const after=JSON.parse(fs.readFileSync(path.join(d,'.auto/after.json'))); assert.deepEqual(Object.keys(after).sort(),['cwd','event','run_entry','session']); assert.equal(after.event,'after'); assert.equal(after.cwd,d); assert.equal(after.run_entry.run,1); assert.equal(after.session.baseline_metric,10); assert.equal(after.session.best_metric,10); assert.equal(await done,0);
 const next=JSON.parse(fs.readFileSync(path.join(d,'.auto/before.json'))); assert.equal(next.event,'before'); assert.equal(next.next_run,2); assert.equal(next.last_run.run,1);
});
test('untracked skill installation is listed and doctor warns',t=>{
 const d=setup(t); fs.rmSync(path.join(d,'.auto'),{recursive:true,force:true}); fs.mkdirSync(path.join(d,'local-skill'),{recursive:true}); fs.cpSync(path.dirname(path.dirname(cli)),path.join(d,'local-skill'),{recursive:true});
 const local=path.join(d,'local-skill/scripts/autoresearch.mjs'); let r=cmd(d,process.execPath,[local,'doctor']); assert.match(r.stdout,/WARNING skill directory is inside the worktree and unignored/);
 r=cmd(d,process.execPath,[local,'init','--name','test','--metric-name','cost']); assert.equal(r.status,5,r.stderr); assert.match(r.stderr,/local-skill/); r=cmd(d,process.execPath,[local,'init','--name','test','--metric-name','cost','--adopt-untracked']); assert.equal(r.status,0,r.stderr);
});
test('linked worktrees run simultaneously under distinct locks',async t=>{
 const d=setup(t), w=d+'-linked'; t.after(()=>fs.rmSync(w,{recursive:true,force:true})); git(d,'worktree','add','-qb','parallel',w); const obj=JSON.stringify([{name:'cost',direction:'lower'},{name:'speed',direction:'higher'}]);
 for(const dir of [d,w]) { const init=run(dir,'init','--name','parallel','--metric-name','cost','--objectives',obj,'--strategy','pareto'); assert.equal(init.status,0,init.stderr); measure(dir,'touch .auto/running; sleep 2; echo METRIC cost=10; echo METRIC speed=10'); }
 const start=dir=>{const p=spawn(process.execPath,[cli,'run','-d','parallel'],{cwd:dir,stdio:['ignore','pipe','pipe']});p.stdout.resume();p.stderr.resume();return new Promise(resolve=>p.on('close',resolve));};
 const a=start(d), b=start(w); await waitFor(()=>[d,w].every(dir=>fs.existsSync(path.join(dir,'.auto/running')))); const first=git(d,'rev-parse','refs/worktree/autoresearch/lock'),second=git(w,'rev-parse','refs/worktree/autoresearch/lock'); assert.notEqual(first,second); assert.deepEqual(await Promise.all([a,b]),[0,0]);
 for(const dir of [d,w]) { const id=entries(dir).find(x=>x.type==='config').session_id; assert.match(git(d,'for-each-ref','--format=%(refname)',`refs/heads/autoresearch/frontier/${id}`),/run-1/); }
});
test('marginal confidence and deltas distinguish keep discard and crash',t=>{
 const d=setup(t); const go=script=>{measure(d,script); const r=experiment(d); assert.equal(r.status,0,r.stderr); return r.stdout;};
 go('echo METRIC cost=100'); go('echo METRIC cost=80'); go('echo METRIC cost=60'); const tiny=go('echo METRIC cost=59.9'); const confidence=Number(tiny.match(/Marginal confidence: ([0-9.]+)×/)?.[1]); assert.ok(confidence<1,tiny); assert.match(tiny,/vs best/); assert.match(tiny,/vs baseline/);
 const discard=go('echo METRIC cost=70'); assert.match(discard,/vs best/); assert.match(discard,/vs baseline/); assert.doesNotMatch(discard,/Marginal confidence/);
 const crash=go('exit 1'); assert.doesNotMatch(crash,/-100\.0%|vs best|vs baseline/);
});
test('custom timing span survives output truncation',t=>{
 const d=setup(t); measure(d,"for i in $(seq 1 20); do echo TIMING start custom$i; echo TIMING end custom$i; done; head -c 1100000 /dev/zero | tr '\\0' x; echo; echo METRIC cost=10");
 const r=experiment(d); assert.equal(r.status,0,r.stderr); const entry=entries(d).find(x=>x.run); assert.equal(entry.timing.spans.filter(s=>s.source==='custom').length,20); assert.ok(entry.timing.spans.some(s=>s.name==='custom20')); assert.ok(fs.statSync(path.join(d,'.auto/last-run.log')).size>1100000);
});
test('saved discard is exactly restorable and session data stays out of keep',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); write(d,'code','kept\n'); let r=experiment(d); assert.equal(r.status,0,r.stderr); assert.doesNotMatch(git(d,'show','--pretty=','--name-only','HEAD'),/\.auto/);
 measure(d,'echo METRIC cost=20'); write(d,'code','attempt\n'); r=experiment(d); assert.equal(r.status,0,r.stderr); const sha=r.stdout.match(/git cherry-pick -n ([a-f0-9]{40})/)?.[1]; assert.ok(sha,r.stdout); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'kept\n'); git(d,'cherry-pick','-n',sha); assert.equal(fs.readFileSync(path.join(d,'code'),'utf8'),'attempt\n');
});
test('input file with backticks and hook closing stdin are safe',t=>{
 const d=setup(t); measure(d,'echo METRIC cost=10'); fs.mkdirSync(path.join(d,'.auto/hooks')); write(d,'.auto/hooks/after.sh','#!/bin/sh\nexit 0\n'); fs.chmodSync(path.join(d,'.auto/hooks/after.sh'),0o755);
 write(d,'.auto/input.json',JSON.stringify({description:'`touch injected` '+ 'x'.repeat(250000)})); const r=run(d,'run','--input','.auto/input.json'); assert.equal(r.status,0,r.stderr); assert.equal(fs.existsSync(path.join(d,'injected')),false); assert.equal(entries(d).find(x=>x.run).description,'`touch injected` '+ 'x'.repeat(250000));
});
