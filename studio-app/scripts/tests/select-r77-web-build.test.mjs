import test from 'node:test';
import assert from 'node:assert/strict';
import {POINTER,STATIC,sha} from '../select-r63-web-build.mjs';
import {BUILD,FOCUS,BRUSH,options,receiptsFor,checkOnly,baseline,scope,focus,brush,commit} from '../select-r77-web-build.mjs';

const oldBuild='.run/r43-reliability-6af3458b-a413-41ad-910b-e9812b8fa75e/report.json';
const oldFocus='.run/r77-mask-focus-6af3458b.json';
const oldBrush='.run/r77-brush-live-2b54b9f2-c122-420e-bebb-dac84511a7a4/report.json';
const prefixes={creative:'r43-creative-workspace-live',group:'r74-group-live',first:'r75-first-use',
  hair:'r76-hair-repair-ui',batch:'r77-batch-recheck'};
const manifest={brush:BRUSH};
for(const [k,prefix] of Object.entries(prefixes)) manifest[k]={
  file:`.run/${prefix}-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/report.json`,sha256:sha(k)};
const file='.run/r77-receipts.json',hash=sha(JSON.stringify(manifest));
const args=[`--manifest=${file}`,`--sha256=${hash}`];
const direct=Object.entries(manifest).flatMap(([k,v])=>[`--${k}=${v.file}`,`--${k}-sha256=${v.sha256}`]);
const readManifest=(m=manifest)=>({read(p,h){assert.equal(p,file); assert.equal(h,hash);return m;}});

test('pins match candidate B and manifest and explicit arguments yield the same receipts',()=>{
  assert.deepEqual(BUILD,{file:'.run/r43-reliability-fb602146-2476-44a5-89e6-fa1e76479042/report.json',
    sha256:'ecfe081f64f6eb7266e65d82ebb05a484103754e86a5bd434445d0c1632dbe3e'});
  assert.deepEqual(FOCUS,{file:'.run/r77-mask-focus-fb602146.json',sha256:'1111036f626b96d9cbb974c02dec03001e11753c1fbc358a63ebe4ce7c8be0e2'});
  assert.deepEqual(BRUSH,{file:'.run/r77-brush-live-8a7ad277-2ede-49a2-a358-be711d3f1f97/report.json',
    sha256:'52ccb5873bb88e8b40cfc82569748b5d22b5a510cbbe64097538f1959885d32f'});
  const o=options([...args,`--build=${BUILD.file}`,`--focus=${FOCUS.file}`,`--brush=${BRUSH.file.replaceAll('/','\\')}`]);
  assert.equal(o.mode,'check-only');
  const expected={build:BUILD,focus:FOCUS,...manifest};
  assert.deepEqual(receiptsFor(readManifest(),o),expected);
  assert.deepEqual(receiptsFor({},options(direct)),expected);
  assert.deepEqual(receiptsFor({},options(direct.filter(a=>!a.startsWith('--brush-sha256')))),expected);
});
test('candidate A cannot override B in CLI or manifest',()=>{
  for(const arg of [`--build=${oldBuild}`,`--focus=${oldFocus}`,`--brush=${oldBrush}`,`--brush-sha256=${sha('A')}`])
    assert.throws(()=>options([...args,arg]),/Pinned/);
  assert.throws(()=>receiptsFor(readManifest({...manifest,brush:{...BRUSH,file:oldBrush}}),options(args)),/Pinned/);
  assert.throws(()=>receiptsFor(readManifest({...manifest,build:BUILD}),options(args)),/manifest keys/);
});
test('no implicit receipt discovery, ambiguous mode, unsafe path, wrong prefix or incomplete digest',()=>{
  for(const input of [[],[args[0]],[args[1]],['--manifest=../r77-a.json',args[1]],[...args,args[0]],
    [...args,'--check-only','--select'],[...args,'--force'],[...args,'--brush-sha256-sha256=bad'],
    direct.map(a=>a.replace('r77-batch','r76-batch')),direct.map(a=>a.replace('r76-hair','r77-hair')),
    direct.map(a=>a.replace('r75-first','../r75-first')),direct.slice(0,-1)]) assert.throws(()=>options(input));
  assert.throws(()=>checkOnly([...args,'--select']),/Read-only API/);
  assert.throws(()=>receiptsFor(readManifest(),options([...args,`--hair-sha256=${sha('other')}`])),/CLI digest/);
  assert.throws(()=>receiptsFor(readManifest(),options([...args,'--group=other'])),/CLI path/);
  assert.throws(()=>receiptsFor(readManifest({...manifest,first:{...manifest.first,sha256:'123'}}),options(args)),/SHA-256/);
});
test('rejects a changed R76 pointer before reading history',()=>{
  assert.throws(()=>baseline({},Buffer.from('{}'),{}),/Selected R76 pointer/);
});
test('only PhotoCanvas can differ from R76 and must match the current source',()=>{
  const canvas='frontend/src/components/PhotoCanvas.vue',before={[canvas]:'R76',other:'same'},after={...before,[canvas]:'B'};
  const check=(frontend,frontendInputs=frontend)=>scope({frontendInputs:before},{frontendInputs},{frontend});
  assert.deepEqual(check(after),[canvas]);
  for(const bad of [before,{...after,other:'changed'},{...after,new:'added'},{[canvas]:'B'}]) assert.throws(()=>check(bad),/frontend/);
  assert.throws(()=>check(after,{...after,[canvas]:'A'}),/Current frontend/);
});

const build={runDir:BUILD.file.slice(0,-12),finishedAt:'2026-12-14T04:54:12Z',webJar:{path:'B.jar',sha256:sha('B.jar')}};
const times={status:'passed',startedAt:'2026-12-14T04:55:00Z',finishedAt:'2026-12-14T04:56:00Z'};
test('FOCUS requires all three packaged assets and non-mutating position checks',()=>{
  const dist={'index.html':sha('html'),'assets/B.js':sha('js'),'assets/B.css':sha('css')};
  const inputs=Object.fromEntries(Object.entries(dist).map(([p,h])=>[`${build.runDir}/source/${STATIC}${p}`,h]));
  const fixture={...times,mode:'studio',headless:true,api:'mockBackend',entry:'assets/B.js',dist,errors:[],
    script:{path:'scripts/verify-r77-mask-focus.mjs',sha256:sha('runner')},
    cases:['RADIAL','BRUSH','POLYGON'].map(kind=>({kind,status:'passed',overlayRestored:true,fitButton:true,
      fitKey:true,draftUnchanged:true,viewWrites:[],magnification:6,beforeErrorPx:110,centerErrorPx:1}))};
  const run=r=>focus({read(p,h){assert.deepEqual({file:p,sha256:h},FOCUS);return r;},
    ref(p,h){assert.deepEqual({path:p,sha256:h},fixture.script);}}, {...build,inputs});
  assert.equal(run(fixture).cases.length,3);
  for(const edit of [r=>r.dist['assets/B.js']=sha('A'),r=>r.script.path='old',r=>r.cases[1].centerErrorPx=10,
    r=>r.cases[0].viewWrites.push(1),r=>r.cases[2].draftUnchanged=false,r=>r.cases.pop()]) {
    const r=structuredClone(fixture);edit(r);assert.throws(()=>run(r));
  }
});

const runDir=BRUSH.file.slice(0,-12);
const image=(name,revisionId)=>({file:`${runDir}/${name}.png`,sha256:sha(name),revisionId});
const cur={worker:{source:sha('worker')},bytecode:{}};
function brushReport() {
  const results=[{initialRevision:'r0'},{step:1,accelerated:10,undoRedo:true,guarded:true},
    {drag:true,modePreserved:true},{baseline:image('baseline','r0'),edited:image('moved','r1'),changedPixels:50794,outsideChanges:0},
    {replay:image('reopened','r1'),changedRgbaComponents:0}];
  return {...times,runDir,humanReceipts:0,pageErrors:[],workerSources:cur.worker,workerBytecodeAfter:cur.bytecode,
    workerSourcesUnchanged:true,workerBytecodeUnchanged:true,protectedUnchanged:{data:true,'backend/target':true,'frontend/dist':true},
    build:{report:BUILD.file,sha256:BUILD.sha256,jar:build.webJar.path,jarSha256:build.webJar.sha256},
    lifecycle:[1,2].flatMap(generation=>[{event:'started',role:'backend',generation},{event:'started',role:'worker',generation},
      {event:'stopped',remaining:[],generation}]),screenshots:[image('keyboard')],
    sources:[{file:runDir+'/summer-portrait.jpg',sha256:'11f010028ce22fefad6f957161b656cdfd0937aba0658d7f6b406c34441c3b36'}],
    checks:results.map((result,i)=>({name:`K0${i+1} check`,at:times.startedAt,passed:true,result}))};
}
const io={snapshot(src,dst){assert.equal(src,'scripts/verify-r77-brush-live.mjs');assert.equal(dst,runDir+'/runner.mjs');},
  ref(file,hash){if(file.endsWith('.png'))assert.equal(hash,sha(file.slice(runDir.length+1,-4)),'PNG hash');}};
const decode=(_,images)=>{assert.deepEqual(images.map(e=>e.revisionId),['r0','r1','r1']);return [50794,0];};
test('brush checks both generations, keyboard guards, movement and decoded replay',()=>{
  assert.deepEqual(brush(io,brushReport(),build,cur,decode),{checks:5,automated:true,step:1,accelerated:10,undoRedo:true,
    guarded:true,drag:true,modePreserved:true,changedPixels:50794,outsideChanges:0,changedRgbaComponents:0});
  for(const counts of [[1,0],[50794,1]]) assert.throws(()=>brush(io,brushReport(),build,cur,()=>counts),/decoded pixels/);
});
for(const [label,edit,error] of [
  ['candidate A',r=>r.build.report=oldBuild,/Live build/],['wrong JAR',r=>r.build.jarSha256=sha('A'),/Live build/],
  ['stale run',r=>r.startedAt='2026-12-13T00:00:00Z',/stale/],['failed guard',r=>r.checks[1].result.guarded=false,/Keyboard/],
  ['acceleration',r=>r.checks[1].result.accelerated=5,/Keyboard/],['lost mode',r=>r.checks[2].result.modePreserved=false,/drag/],
  ['wrong order',r=>r.checks.reverse(),/order/],['incomplete restart',r=>r.lifecycle.splice(3,1),/restart/],
  ['residual process',r=>r.lifecycle[2].remaining.push(1),/cleanup/],['zero effect',r=>r.checks[3].result.changedPixels=0,/changed pixels/],
  ['outside change',r=>r.checks[3].result.outsideChanges=1,/outside/],['modified PNG',r=>r.checks[3].result.edited.sha256=sha('bad'),/PNG hash/],
  ['old revision',r=>r.checks[4].result.replay.revisionId='r0',/replay revision/],['replay drift',r=>r.checks[4].result.changedRgbaComponents=1,/replay/],
  ['changed data',r=>r.protectedUnchanged.data=false,/data/],['worker drift',r=>r.workerBytecodeUnchanged=false,/workerBytecode/]
]) test(`brush rejects ${label}`,()=>{
  const r=brushReport();edit(r);assert.throws(()=>brush(io,r,build,cur,decode),error);
});

// Exercise the inherited compare-and-replace protocol in memory only.
for(const fault of ['none','concurrent pointer','evidence write','final verification']) test(`in-memory commit: ${fault}`,()=>{
  const dest='verification/R77-EVIDENCE.json',prev='verification/R76-EVIDENCE.json';
  const data=new Map([[POINTER,'old'],[prev,'preserve']]);let checks=0;
  const store={read:p=>data.get(p),verify(expected){
    assert.equal(data.get(POINTER),expected);checks++;
    if((checks===1&&fault==='concurrent pointer')||(checks===3&&fault==='final verification'))throw Error(fault);
  },replace(p,v,expected){
    assert.ok(p===POINTER||p===dest);assert.equal(data.get(p)??null,expected);
    if(p===dest&&fault==='evidence write')throw Error(fault);data.set(p,v);
  },remove(p,v){assert.equal(p,dest);assert.equal(data.get(p),v);data.delete(p);}};
  const run=()=>commit(store,'old','new','evidence');
  if(fault==='none')run();else assert.throws(run,new RegExp(fault));
  assert.equal(data.get(prev),'preserve');assert.equal(data.get(POINTER),fault==='none'?'new':'old');
  assert.equal(data.get(dest),fault==='none'?'evidence':undefined);
});
