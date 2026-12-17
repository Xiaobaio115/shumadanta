import test from 'node:test';
import assert from 'node:assert/strict';
import {commit,verifyPortrait,verifyWeb} from './select-r80-web-build.mjs';
import {POINTER,files,current,sha} from './select-r63-web-build.mjs';
const OUT='verification/R80-EVIDENCE.json';
const base=files(process.cwd(),{}),cur=current(base);
const sample=base.read('verification/R80-SR-DETAIL.json');
const r=base.read('.run/r68-detail-sr-def9917e-67cc-43e7-b8e8-79c6a1591b27/report.json');
const receipt={file:r.build.report,sha256:sha(base.raw(r.build.report))};
const build=base.read(receipt.file);
const web=value=>verifyWeb(files(process.cwd(),{}),value,build,cur,receipt);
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

test('all measured portrait samples and real web records',()=>{
  assert.equal(verifyPortrait(base,sample).previews,9);
  assert.equal(web(r).comparisons,6);
});
for(const [label,mutate] of Object.entries({
  model:p=>p.modelSha256='bad',pixels:p=>p.samples[0].changedPixels=1,
  policy:p=>p.policy='old',timing:p=>p.samples[1].medianRenderMs++,
  empty:p=>p.samples[2].translucent=0,missing:p=>p.samples.pop(),
  unsigned:p=>p.qualityComplete=true,tiles:p=>p.samples[0].tiles=25,
}))test('reject portrait '+label,()=>{
  const copy=structuredClone(sample);mutate(copy);assert.throws(()=>verifyPortrait(files(process.cwd(),{}),copy));
});
for(const [label,mutate] of Object.entries({
  pixels:p=>p.comparisons[0].differentPixels=1,model:p=>p.modelHashes['FSRCNN_x2.pb']='changed',
  mixed:p=>p.build.jarSha256='changed',wrongSource:p=>p.records[1].request.recipe.source.originalSha256='wrong',
  missing:p=>p.comparisons.pop(),error:p=>p.pageErrors.push('bad'),
  worker:p=>p.records[2].attempts[0].state='FAILED',studio:p=>p.checks[2].result.cacheRestored=false,
  easy:p=>p.checks[3].result.advancedToolsHidden=false,replay:p=>p.checks[4].result.decodedRgbaEqual=false,
  running:p=>p.checks[6].result.serviceRemaining=1,
}))test('reject workflow '+label,()=>{const copy=structuredClone(r);mutate(copy);assert.throws(()=>web(copy));});
