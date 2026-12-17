import test from 'node:test';
import assert from 'node:assert/strict';
import {commit,validateCoffee} from './select-r82-web-build.mjs';
import {POINTER,files} from './select-r63-web-build.mjs';
const OUT='verification/R82-EVIDENCE.json';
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

const io=files(process.cwd(),{}),dir='.run/r82-rim-0b9b4df6-de11-4d4b-a5ef-5bee79ee158d/';
const check=mutate=>{
 const r=io.read(dir+'report.json'),p=io.read(dir+'pixels.json'),b=io.read(r.build.report);
 mutate(r,p);return validateCoffee(r,p,b);
};
test('coffee replay',()=>assert.equal(check(()=>{}).images,5));
for (const [name,mutate] of Object.entries({
 build:r=>r.build.jarSha256='bad', order:r=>r.checks.reverse(), partial:r=>r.checks.pop(),
 undo:r=>r.checks[4].result.oneUndo=false, replay:r=>r.checks[6].result.comparison.changedPixels=1,
 port:r=>r.portReleased=false, original:r=>r.protectedUnchanged.data=false,
 transparency:(_,p)=>p.insideMinAlpha[1]=225, color:(_,p)=>p.composites.black.maxReferenceError=2,
 holes:r=>r.checks[4].result.corrected.holes.pop(), quality:(_,p)=>p.qualityComplete=true,
 keyboard:r=>r.checks[4].result.keyboardReplay=false, geometry:r=>r.checks[4].result.corrected.points[0][1]=.1,
 patch:(_,p)=>p.meanAlpha[1]=255, escape:r=>r.checks[4].result.escape=false,
}))test('reject '+name,()=>assert.throws(()=>check(mutate)));
