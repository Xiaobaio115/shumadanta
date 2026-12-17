import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {commit,options,sr,scope} from './select-r78-web-build.mjs';
import {POINTER,files,current} from './select-r63-web-build.mjs';
const OUT='verification/R78-EVIDENCE.json';
const io=files(process.cwd(),{}),cur=current(io);
const report=io.read('.run/r78-sr-live-8d008961-fc4d-42e7-91fe-40b9f3b4c03c/report.json');
const b=io.read(report.build.report);
const old=io.read(io.read('verification/R77-EVIDENCE.json').receipts.build.file);
test('read only by default, reject ambiguous requests',()=>{
  assert.equal(options([]).mode,'check-only');assert.equal(options(['--select']).mode,'select');
  for(const bad of [['--select','--check-only'],['select'],['--force']])assert.throws(()=>options(bad));
});
test('only expected files changed',()=>{
  assert.equal(scope(old,b,cur).length,5);
  const modified=structuredClone(b);modified.frontendInputs['frontend/index.html']='changed';
  assert.throws(()=>scope(old,modified,{...cur,frontend:modified.frontendInputs}),/R78 changes/);
});
for(const fail of ['none','before index','after index','concurrent change'])test('atomic selection '+fail,()=>{
  let count=0;const map=new Map([[POINTER,'prior']]);const store={
    verify(v){count++;if(fail==='concurrent change'&&count===1)map.set(POINTER,'external');assert.equal(map.get(POINTER),v);
      if((fail==='before index'&&count===2)||(fail==='after index'&&count===3))throw Error('simulated');},
    replace(p,v,old){assert.ok([OUT,POINTER].includes(p));assert.equal(map.get(p)??null,old);map.set(p,v);},
    read:p=>map.get(p),remove(p,v){assert.equal(map.get(p),v);map.delete(p);}
  };
  const publish=()=>commit(store,'prior','next','receipt');
  if(fail==='none')publish();else assert.throws(publish);
  assert.equal(map.get(POINTER),fail==='none'?'next':fail==='concurrent change'?'external':'prior');assert.equal(map.has(OUT),fail==='none');
});
test('real receipt',()=>assert.equal(sr(io,report,b,cur).checks,8));
for(const [label,mutate] of Object.entries({
  'wrong model':r=>r.modelHashes['FSRCNN_x2.pb']='other',
  'unverified code':r=>r.runner.sha256='changed',
  'wrong build':r=>r.build.jarSha256='changed',
  'easy action exposed':r=>r.modes[1].fitAvailable=true,
  'early enable':r=>r.checks[2].result.srStillDisabled=false,
  'wrong size':r=>r.export.decoded.size[0]=1,
  'unclean shutdown':r=>r.checks[7].result.serviceRemaining=1,
  'missing step':r=>r.checks.splice(2,1),
}))test('reject '+label,()=>{const copy=structuredClone(report);mutate(copy);assert.throws(()=>sr(io,copy,b,cur));});
