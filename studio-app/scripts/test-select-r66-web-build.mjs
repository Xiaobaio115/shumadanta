// Run before selection. Real inputs are read-only, all transaction tests use a Map.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkOnly,mode,previousPointer,backendEvidence,glassChecks,glassRecipe,commitSelection} from './select-r66-web-build.mjs';
import {sha,json,POINTER,JAR,files,services} from './select-r63-web-build.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read=p=>fs.readFileSync(path.resolve(root,p));
const doc=p=>JSON.parse(read(p));
const evidence='verification/R66-EVIDENCE.json';
const build=doc('.run/r43-reliability-14656624-c025-4fe8-bcec-4036ff82ed36/report.json');
const prior=doc(build.backendTestEvidence.report),ref=doc('verification/R63-EVIDENCE.json').receipts.build;
const pixels=doc('verification/r66-glass/results.json'),glass=doc(pixels.webReport);
const clone=structuredClone;

test('explicit selection only, no duplicate or alternate arguments',()=>{
  assert.equal(mode([]),'check-only');assert.equal(mode(['--check-only']),'check-only');assert.equal(mode(['--select']),'select');
  for (const args of [['--select','--check-only'],['--select','--select'],['--select=true'],['--build=other'],['--root=.'],['--select','--force']])
    assert.throws(()=>mode(args),/Expected/);
});

test('R63 pointer is bound byte for byte, including its source receipt',()=>{
  const old=read(POINTER),p=previousPointer(old);
  assert.equal(p.sourceReceipt,doc('verification/R63-EVIDENCE.json').report.file);
  for (const v of [Buffer.concat([old,Buffer.from(' ')]),json({...p,databaseVersion:5}),json({...p,sourceReceipt:'other'}),json({...p,jar:'other'})])
    assert.throws(()=>previousPointer(v),/Expected R63 pointer/);
});

test('real audit is write-free, verifies old chain, 7/5/4 receipts, brush and pixels',t=>{
  const before=read(POINTER);
  for (const op of ['writeFileSync','mkdirSync','renameSync','unlinkSync','copyFileSync','appendFileSync','rmSync'])
    t.mock.method(fs,op,()=>assert.fail('Unexpected '+op));
  const open=fs.openSync;
  t.mock.method(fs,'openSync',(p,flags,...rest)=>{assert.ok(flags==='r' || flags===0,'Write open '+p);return open(p,flags,...rest);});
  const r=checkOnly(),checks=Object.fromEntries(r.checks.map(c=>[c.name,c.result]));
  assert.equal(r.status,'passed');assert.equal(r.selected,false);assert.equal(r.runDir,undefined);
  assert.equal(r.qualityComplete,false);assert.equal(r.glassQualityAccepted,false);assert.equal(r.hairQualityAccepted,false);
  assert.equal(r.visualAcceptance,'REQUIRES_REVIEW');assert.deepEqual(read(POINTER),before);
  assert.equal(r.inherited.pointerSha256,sha(before));assert.equal(r.webJar.sha256,pixels.jar);
  assert.deepEqual(r.workerBinding,doc(JSON.parse(before).sourceReceipt).workerBinding);
  assert.deepEqual(checks['inherited-worker'],{tests:2952,rerun:false});
  const b=checks.fullweb;
  assert.deepEqual([b.frontendTests,b.brushTests,b.backendTests,b.backendRerun,b.backendEntries],[2420,7,1479,false,181]);
  assert.deepEqual([checks.workflow.steps,checks.hair.steps,checks.glass.steps,checks.glass.probes],[7,5,4,5]);
  assert.equal(checks.glass.partial,380027);assert.equal(r.receipts.glass.sha256,pixels.webReportSHA256);
  assert.equal(r.receipts.pixels.sha256,sha(read('verification/r66-glass/results.json')));
  assert.equal(fs.existsSync(path.join(root,evidence)),false);
});

test('read-only audit honors an existing selector lock',t=>{
  const exists=fs.existsSync;
  t.mock.method(fs,'existsSync',p=>path.basename(p)==='r63-selector.lock' || exists(p));
  assert.throws(checkOnly,/Selector busy/);
});

test('re-serialized pixel receipt is rejected before inventory',t=>{
  const raw=fs.readFileSync;
  t.mock.method(fs,'readFileSync',(p,...args)=>p===path.resolve(root,'verification/r66-glass/results.json')?Buffer.from(JSON.stringify(pixels)):raw(p,...args));
  assert.throws(checkOnly,/Hash verification\/r66-glass\/results.json/);
});

test('rejects false backend inheritance, hidden extra tests, changed invocation and totals',()=>{
  backendEvidence(build,prior,ref);
  for (const mutate of [b=>b.backendTestEvidence.report='other',b=>b.backendTestEvidence.sha256='other',b=>b.totals.tests--,
    b=>b.backendTestEvidence.totals.skipped++,b=>b.suites.push({}),b=>b.command.args.splice(-2,1),b=>b.command.offline=false,b=>b.exitStatus=1]) {
    const b=clone(build);mutate(b);assert.throws(()=>backendEvidence(b,prior,ref));
  }
});

test('glass recipe rejects inversion, erasure and source replacement',()=>{
  const recipe=doc(glass.runDir+'/glass.json');glassRecipe(recipe,glass.source);
  for (const mutate of [r=>r.localAdjustments[0].mask.inverted=true,r=>r.localAdjustments[0].mask.strokes[0].mode='ERASE',
    r=>r.source.originalSha256='other',r=>r.background.mode='SOLID']) {
    const r=clone(recipe);mutate(r);assert.throws(()=>glassRecipe(r,glass.source));
  }
});

test('both service generations must stop',()=>{
  const io=files(root,{}),g=clone(glass);services(io,g,true);
  g.lifecycle.at(-1).remaining.push(42);assert.throws(()=>services(io,g,true),/remaining/);
});

for (const [label,mutate] of [
  ['missing step',g=>g.checks.pop()],['reordered checks',g=>g.checks.reverse()],['failed step',g=>g.checks[1].passed=false],
  ['stale restart revision',g=>g.checks[3].result.after.revisionId=g.checks[1].result.beforeExport.revisionId],
  ['incorrect transparent count',g=>g.checks[1].result.transparentPixels--],['lost draft',g=>g.inspection.draftPreserved=false],
  ['incorrect matte',g=>g.inspection.colors.matte.inside[0]++],['incorrect probe',g=>g.inspection.probes[0].percent++],
  ['different source',(_,p)=>p.source.sha256='other'],['different JAR',(_,p)=>p.jar='other'],['different report',(_,p)=>p.webReportSHA256='other'],
  ['restart pixel drift',(_,p)=>p.restartDiff++],['solid mismatch',(_,p)=>p.solids[255].pixelsBeyondOne++],
  ['wrong pixel center',(_,p)=>p.probes[0].pixel[0]++],['alpha drift',(_,p)=>p.probes[0].alphaByte+=2],
  ['replay drift',(_,p)=>p.probes[0].replayedPercent+=0.06],['R64 RGB drift',(_,p)=>p.r64Comparison.rgbChanged++],
  ['false acceptance',(_,p)=>p.qualityAccepted=true],
]) test('rejects '+label,()=>{
  const g=clone(glass),p=clone(pixels);mutate(g,p);assert.throws(()=>glassChecks(g,p));
});

function simulation() {
  const previous=Buffer.from('old'),candidate=Buffer.from('new'),run='.run/mock',output=run+'/report.json';
  const report={runDir:run,webJar:{file:'candidate',sha256:sha(candidate)},selected:false,inherited:{},receipts:{},limits:[]};
  const data=new Map([[POINTER,previous],['candidate',candidate]]);
  const store={read:p=>data.get(p),exists:p=>data.has(p),prepare(){},
    bind(file,sha256){assert.equal(sha(data.get(file)),sha256);return {file,sha256};},
    replace(p,value,expected){
      if (expected===null?data.has(p):!data.get(p)?.equals(expected)) throw new Error('Concurrent change '+p);
      data.set(p,value);
    },
    verify(expected){if (!data.get(POINTER).equals(expected)) throw new Error('Pointer changed');},
    remove(p,expected){if (!data.get(p)?.equals(expected)) throw new Error('Evidence changed');data.delete(p);},
  };
  return {store,data,previous,report,output,commit:()=>commitSelection(store,report,previous)};
}

test('memory only: backup, published bytes, content address and evidence',()=>{
  const s=simulation();s.commit();const p=JSON.parse(s.data.get(POINTER)),e=JSON.parse(s.data.get(evidence));
  assert.equal(p.jar,`releases/r66-web/${p.sha256}/${JAR}`);assert.equal(sha(s.data.get(p.jar)),p.sha256);
  assert.deepEqual(s.data.get(e.inherited.backup.file),s.previous);assert.equal(p.sourceReceipt,s.output);
  assert.equal(e.report.sha256,sha(s.data.get(s.output)));assert.equal(e.qualityComplete,false);assert.equal(e.selected,true);
});

test('memory only: never replace existing evidence',()=>{
  const s=simulation();s.data.set(evidence,Buffer.from('existing'));assert.throws(s.commit,/already exists/);
  assert.equal(s.data.get(evidence).toString(),'existing');assert.equal(s.data.get(POINTER),s.previous);
});

test('memory only: pre-commit concurrent pointer is preserved',()=>{
  const s=simulation(),foreign=Buffer.from('foreign');s.data.set(POINTER,foreign);
  assert.throws(s.commit,/Pointer changed/);assert.equal(s.data.get(POINTER),foreign);assert.ok(!s.data.has(evidence));
});

test('memory only: failure writing evidence restores R63',()=>{
  const s=simulation(),replace=s.store.replace;
  s.store.replace=(p,...args)=>{if (p===evidence) throw new Error('write failure');replace(p,...args);};
  assert.throws(s.commit,/write failure/);assert.equal(s.data.get(POINTER),s.previous);assert.equal(s.report.selected,false);
  assert.equal(JSON.parse(s.data.get(s.output)).status,'failed');assert.ok(!s.data.has(evidence));
});

test('memory only: final verification failure removes own evidence',()=>{
  const s=simulation();s.store.verify=()=>{if (s.data.has(evidence)) throw new Error('drift');};
  assert.throws(s.commit,/drift/);assert.equal(s.data.get(POINTER),s.previous);assert.ok(!s.data.has(evidence));
});

test('memory only: rollback preserves a concurrent pointer and evidence',()=>{
  const s=simulation(),other=Buffer.from('foreign');
  s.store.verify=()=>{if (s.data.has(evidence)) {s.data.set(POINTER,other);s.data.set(evidence,other);throw new Error('drift');}};
  assert.throws(s.commit,/rollbackError/);assert.equal(s.report.selected,null);assert.match(s.report.evidenceRollbackError,/changed/);
  assert.equal(s.data.get(POINTER),other);assert.equal(s.data.get(evidence),other);
});
