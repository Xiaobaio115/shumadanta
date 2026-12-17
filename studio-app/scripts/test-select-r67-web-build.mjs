// The supplied receipts and all on-disk inputs are read-only. Only commit() sees a writable in-memory store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {files,current,POINTER} from './select-r63-web-build.mjs';
import {options,checkOnly,baseline,scope,regression,frontend,writes,live,easy,commit} from './select-r67-web-build.mjs';

const args=['--build=.run/r43-reliability-577d487e-5299-4931-a433-0d014fbf9fd5/report.json',
  '--live=.run/r67-face-guard-live-18ec826f-e50c-42c7-9065-51398531d51c/report.json',
  '--easy=.run/r67-easy-candidate-ba51a1a1-4ed1-406b-bfa6-a7046499b129/report.json'];
const io=files(fs.realpathSync(fileURLToPath(new URL('..',import.meta.url))),{}),opt=options(args);
const prev=io.raw(POINTER),cur=current(io),history=baseline(io,prev,cur),receipt=io.ref(opt.build);
const b=io.read(opt.build),l=io.read(opt.live),e=io.read(opt.easy),out='verification/R67-EVIDENCE.json';
const portrait=r=>live(io,r,b,cur,receipt),simple=r=>easy(io,r,b,cur,receipt,history.inherited.pointer);
function reject(original,run,mutate,pattern) {
  const copy=structuredClone(original);mutate(copy);assert.throws(()=>run(copy),pattern);
}

test('requires three explicit UUID paths, rejects traversal, old receipts, extra modes and duplicates',()=>{
  assert.equal(opt.mode,'check-only');assert.deepEqual(options(args.map(x=>x.replace('=','=./').replaceAll('/','\\'))),opt);
  for (const bad of [args.slice(0,2),[...args,args[2]],[...args,'--bad'],[...args,'--check-only','--check-only'],
    args.map(s=>s.replace('r67-easy-candidate','r66-easy-candidate')),args.map(s=>s.replace('r67-easy-candidate','r67-easy-ui')),
    args.map(s=>s.replace('report.json','../report.json')),args.map(s=>s.replace('ba51a1a1','*'))]) assert.throws(()=>options(bad));
  assert.throws(()=>checkOnly([...args,'--select']),/Read-only API/);
});
test('real offline audit leaves the R66 pointer and evidence untouched',()=>{
  const a=checkOnly([...args,'--check-only']);
  assert.deepEqual([a.status,a.selected,a.qualityComplete,a.checks.fullweb.changed.length],['passed',false,false,11]);
  assert.deepEqual([a.checks.fullweb.frontendTests,a.checks.fullweb.backendTests,a.checks.worker.tests,a.checks.worker.rerun],[2431,1498,2952,false]);
  assert.deepEqual(a.checks.easy,{steps:7,replays:3,artifacts:40});
  assert.deepEqual([a.checks.live.steps,a.checks.live.unchangedBoxes,a.checks.live.ownerChangedPixels],[8,11,2594]);
  assert.deepEqual(io.raw(POINTER),prev);assert.equal(fs.existsSync(io.local(out)),false);
});
test('R66 pointer, runtime/models and Worker tests cannot drift',()=>{
  assert.throws(()=>baseline(io,Buffer.concat([prev,Buffer.from(' ')]),cur),/pointer/);
  for(const k of ['runtime','tests']) assert.throws(()=>baseline(io,prev,{...cur,[k]:{...cur[k],extra:'changed'}}),/Worker/);
});
test('rejects extra, deleted, missing or stale inputs even if the candidate matches the current tree',()=>{
  const key='frontend/src/api/client.ts',base=history.base;
  for (const change of [x=>x['frontend/src/stores/extra.ts']='added',x=>delete x[key],x=>x[key]=base.frontendInputs[key]]) {
    const frontend={...cur.frontend};change(frontend);
    assert.throws(()=>scope(base,{...b,frontendInputs:frontend},{...cur,frontend}),/scope|Deleted/);
  }
  assert.throws(()=>scope(base,b,{...cur,frozen:{}}),/Current backend/);
});
test('no inherited, filtered, missing, failed or undercounted backend suites',()=>{
  for (const mutate of [x=>x.backendTestEvidence={},x=>x.inheritedTests.push('backend'),x=>x.command.args.push('-DskipTests'),
    x=>x.suites.pop(),x=>x.suites[0].failures++,x=>x.totals.tests--]) reject(b,x=>regression(io,x,history.full),mutate,/Fresh|Inherited|Maven|JUnit|totals/);
});
test('Vitest must cover all files and assertions including seven guard-related suites',()=>{
  const t=io.read(b.runDir+'/frontend-tests.json');
  for(const mutate of [x=>x.testResults.pop(),x=>x.testResults[0].assertionResults[0].status='skipped',
    x=>x.testResults.find(s=>s.name.endsWith('r67-face-landmarks.test.ts')).assertionResults.pop()]) reject(t,x=>frontend(io,x),mutate,/Frontend|r67-face/);
});
test('live and easy must name this exact completed build and JAR',()=>{
  for(const [r,run] of [[l,portrait],[e,simple]]) {
    for(const k of ['jarSha256','report','sha256','jar']) reject(r,run,x=>x.build[k]='foreign',/Runtime build/);
    reject(r,run,x=>x.startedAt=b.startedAt,/stale/);
  }
});
test('two accepted requests and all four classes of FAST, EXACT and save rejection are required',()=>{
  for(const mutate of [g=>g.acceptedPreviews--,g=>g.versionUnchanged=false,g=>g.after[0]++,g=>g.after[1]++,g=>g.rejections.pop(),
    g=>g.rejections[0]=g.rejections[1],g=>g.rejections[1].status=200]) reject(l,writes,x=>mutate(x.guardWrites),/Guard|counts|rejection/);
});
test('web requests require preview and save from the same detection job with no embedded reference',()=>{
  for(const mutate of [w=>w.pop(),w=>w.splice(0,2),w=>w[0].jobId=l.checks[0].result.photoId,w=>w[1].status=400,
    w=>w[0].embedded=true,w=>w[0].quality='unknown',w=>w[0].route='other']) reject(l,writes,x=>mutate(x.webWrites),/Web|Landmark|save/);
  reject(l,portrait,x=>x.webWrites.forEach(w=>w.jobId=l.checks[0].result.photoId),/Audited detection/);
});
test('real runner and helper, cleanup, draft recovery and restart are mandatory',()=>{
  for (const mutate of [x=>x.helper.sha256='bad',x=>x.lifecycle[2].remaining.push(123),x=>x.checks[5].result.sameReference=false,
    x=>x.checks[5].result.sameDraft=false,x=>x.checks[5].result.baselineUnchanged=false,x=>x.checks[7].result.changedComponents++,
    x=>x.checks[7].result.undoPreserved=false]) reject(l,portrait,mutate,/helper|remaining|Missing|replay/);
  const fake={...io,ref:(p,h)=>{if(p===l.runDir+'/runner.mjs')throw Error('runner mismatch');return io.ref(p,h);}};
  assert.throws(()=>live(fake,l,b,cur,receipt),/runner mismatch/);
});
test('all native PNG hashes and revisions, nonzero effect and every unchanged box are checked',()=>{
  for(const [i,k] of [[0,'baseline'],[6,'edited'],[7,'replay']]) reject(l,portrait,x=>x.checks[i].result[k].sha256='bad',/Hash/);
  reject(l,portrait,x=>x.checks[7].result.replay.revisionId='other',/revision/);
  for(const change of [m=>m.unselected.pop(),m=>m.unselected[0].changedPixels++,m=>m.unselected[1].pixelBox[0]++,m=>m.ownerChangedPixels=0]) {
    const r=structuredClone(l);change(r.checks[6].result);const {edited,...metrics}=r.checks[6].result;
    const altered={...io,read:(p,...a)=>p.endsWith('/pixels.json')?metrics:io.read(p,...a)};
    assert.throws(()=>live(altered,r,b,cur,receipt),/pixel boxes|Owner effect/);
  }
});
test('R66 witnesses, easy runner, saved versions, exported bytes and three pixel replays are bound',()=>{
  for(const change of [x=>x.preservation.previousFiles={},x=>x.runner.file='scripts/other.mjs',x=>x.previousFilesUnchanged=false,
    x=>x.restart.replays.pop(),x=>x.restart.replays[1].pixels.differentPixels++,x=>x.cases[1].export.sha256='bad'])
    reject(e,simple,change,/preservation|runner|Missing|cases|pixel|export/);
});

function memory() {
  const data=new Map([[POINTER,'old']]);return {data,read:p=>data.get(p),verify:v=>assert.equal(data.get(POINTER),v),
    replace(p,v,old){if((data.get(p)??null)!==old)throw Error('concurrent change');data.set(p,v);},
    remove(p,v){assert.equal(data.get(p),v);data.delete(p);}};
}
const publish=s=>commit(s,'old','new','evidence');
test('atomic commit in memory and competing evidence rollback',()=>{
  const s=memory();publish(s);assert.equal(s.read(POINTER),'new');assert.equal(s.read(out),'evidence');
  const race=memory();race.data.set(out,'other');assert.throws(()=>publish(race),/concurrent/);
  assert.equal(race.read(POINTER),'old');assert.equal(race.read(out),'other');
});
test('late evidence failure restores prior pointer, leaves a concurrent pointer alone',()=>{
  for(const race of [false,true]) {
    const s=memory();s.read=()=>{if(race)s.data.set(POINTER,'other');return 'bad';};
    assert.throws(()=>publish(s),race?/Pointer rollback/:/Published evidence/);
    assert.equal(s.data.get(POINTER),race?'other':'old');assert.equal(s.data.has(out),false);
  }
});
