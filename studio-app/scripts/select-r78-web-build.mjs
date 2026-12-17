// Offline R78 selection. Only --select writes.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys} from './select-r63-web-build.mjs';
import {group} from './select-r74-web-build.mjs';
import * as r76 from './select-r76-web-build.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
import {inflateRawSync} from 'node:zlib';
import {junit} from './select-r61-web-build.mjs';
import {staticFiles} from './select-r63-web-build.mjs';
import {backendEvidence} from './select-r66-web-build.mjs';
import {frontend} from './select-r68-web-build.mjs';
import {commit as previousCommit} from './select-r77-web-build.mjs';
const INDEX='verification/R77-EVIDENCE.json',OUT='verification/R78-EVIDENCE.json';
const POINTER_HASH='1869b3f08daf2930bfbc61e9cda3beb57128dec611d72bb58d974dcb9f0e06bd';
const INDEX_HASH='e137b0c3a341bb8c9ed5c0642cc8dfc03bf2f5a7b8445fa49c17da4d410d1ec8';
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
const pins={
  "creative": {
    "file": ".run/r43-creative-workspace-live-6600f0fb-6a85-411e-a60d-f6a6937757dd/report.json",
    "sha256": "db1a3fe1c137b253dd9d502feda6695d895601749692479aa9a893bab24ef1a4"
  },
  "group": {
    "file": ".run/r74-group-live-5683d4e4-c3be-48c8-8000-60e0c5a1b338/report.json",
    "sha256": "bc0fd52e799f97ea262305f7a3905548a114a6b1446cd8166ae61c35d385ba65"
  },
  "first": {
    "file": ".run/r75-first-use-96ef813e-9698-41ef-97c3-0073f93dd92c/report.json",
    "sha256": "c5b431947b324be8c4236e9548a3d3640fd88f80054b9af10626f0454eeb7da3"
  },
  "hair": {
    "file": ".run/r76-hair-repair-ui-f84d98e0-ad81-46ff-84f3-2417522b543e/report.json",
    "sha256": "937fb8e48385f494d0568334001ad9270b72f05dee534913ec8285db124e2973"
  },
  "brush": {
    "file": ".run/r77-brush-live-6d75eb87-7e53-4114-a217-49b350c26d31/report.json",
    "sha256": "a685265c4a009beffc11200a208b78d0ae5da0f7e939783783bf0e64c685ec4b"
  },
  "conflict": {
    "file": ".run/r77-conflict-live-a83f9e65-a5d7-43ad-94a5-c09e97242666/report.json",
    "sha256": "1772e57ce7d3505052b02b34d8a8df565269c4b96c94221348d27e750dffce83"
  },
  "build": {
    "file": ".run/r43-reliability-7ea3378d-d771-4803-9a51-92b008778f14/report.json",
    "sha256": "515c902a966a7c331cfe31398e55de90b6d78bffe02a61964bf07405ed3ea6ee"
  },
  "focus": {
    "file": ".run/r78-mask-focus-7ea3378d.json",
    "sha256": "2f2be136ab1f60b4b146893a281038d41d58ec5dd23f2dc9e91a68010b691b1f"
  },
  "sr": {
    "file": ".run/r78-sr-live-8d008961-fc4d-42e7-91fe-40b9f3b4c03c/report.json",
    "sha256": "66575839d64870e1059a07874da541d6f4ca7f67a482c38d6db06cf061b8114c"
  },
  "batch": {
    "file": ".run/r78-batch-recheck-8c7bd929-b15f-444a-adb5-20faa003f0c2/report.json",
    "sha256": "bc80e7c7fc4fafdfbc83757d4c6ab10ccb262bfab9dea0dc71a3575e86ad50b0"
  },
  "worker": {
    "file": ".run/r78-worker-full-82f1616d-bfd3-42d3-a552-ac28d51eff85/pytest.log",
    "sha256": "0dfec912c52c79023ac3406a2d1547531f3fbbb5516ebb1e8fe26810e6dee9b6"
  },
  "loupe": {
    "file": ".run/r78-orientation-8febcb3e-eeb4-4be8-8d56-ac3873cba801/results.log",
    "sha256": "7f404d4bc1eadd31acd0aa52c86a2915b7a02ddb604fd887c459e2033521cef7"
  },
  "raw": {
    "file": ".run/r78-targeted-db159d2e-53f8-492e-8d92-7ba8ab6b90d5/results.log",
    "sha256": "89ad74d467757b2b036ece3bc85016e727c6e722875f6ca2bea668510c58fa79"
  }
};
const {build:BUILD,focus:FOCUS}=pins;
const digest=h=>typeof h==='string' && /^[0-9a-f]{64}$/.test(h);
const allowed=['components/MaskControls.vue','components/SuperResolutionControls.vue','domain/reshape.ts','domain/super-resolution.ts','stores/editor.ts'].map(p=>'frontend/src/'+p);
const tests=['detail-region','r69-eye-region','r70-skin-region','r75-caption-position','reshape','super-resolution'].map(n=>'frontend/tests/'+n+'.test.ts');
const workerTest='worker/tests/test_r28_super_resolution.py';
export function scope(latest,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend');
  same(keys(latest.frontendInputs),keys(cur.frontend),'Frontend inventory');
  const changed=keys(cur.frontend).filter(k=>latest.frontendInputs[k]!==cur.frontend[k]);same(changed,allowed,'R78 changes');return changed;
}
function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'R77 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),prior=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'Previous audit');same(prior.receipts,index.receipts,'Previous receipts');
  same(pointer.jar,`releases/r77-web/${pointer.sha256}/${JAR}`,'Previous JAR');io.ref(pointer.jar,pointer.sha256);
  for(const r of [index,prior]) {flags(r,'selected');same(r.status,'passed','Previous status');same(r.qualityComplete,false,'Review required');}
  const latest=io.read(index.receipts.build.file,index.receipts.build.sha256);
  same(latest.webJar.sha256,pointer.sha256,'Current build');same(cur.runtime,prior.workerBinding.runtimeFileHashes,'Worker runtime');
  same(keys(cur.tests),keys(prior.workerBinding.testFileHashes),'Worker test inventory');
  same(keys(cur.tests).filter(k=>cur.tests[k]!==prior.workerBinding.testFileHashes[k]),[workerTest],'Worker test changes');
  const exceptions=new Set([...allowed,...tests,workerTest]);
  for(const [p,h] of Object.entries(prior.references)) if(!exceptions.has(p) && !p.includes('/__pycache__/'))io.ref(p,h);
  const origin=prior.checks.find(c=>c.name==='fullweb' && c.passed).result.backendEvidence;
  const base=io.read(origin.file,origin.sha256),totals={tests:0,failures:0,errors:0,skipped:0};
  same(base.suites.map(s=>s.file).sort(),keys(io.inventory(base.runDir+'/reports',p=>/[/]TEST-.*[.]xml$/.test(p))),'Backend suite list');
  for(const s of base.suites){const count=junit(io.bytes(s.file,s.sha256).toString());for(const k of keys(totals))totals[k]+=count[k];}
  same(totals,base.totals,'JUnit totals');same(totals.tests,1508,'Backend tests');
  return {prior,latest,base,origin,inherited:{pointer,pointerSha256:POINTER_HASH,index:{file:INDEX,sha256:INDEX_HASH},receipt:index.report,rerun:false}};
}
function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
function backendEntries(jar,pomHash) {
  const end=jar.lastIndexOf(Buffer.from('504b0506','hex')), entries=Object.create(null);
  check(end>=0 && end+22===jar.length,'JAR end');
  let at=jar.readUInt32LE(end+16);
  for (let i=0;i<jar.readUInt16LE(end+10);i++) {
    check(jar.readUInt32LE(at)===0x02014b50,'JAR directory');
    const n=jar.readUInt16LE(at+28),name=jar.toString('utf8',at+46,at+46+n);
    const pos=jar.readUInt32LE(at+42),len=jar.readUInt32LE(at+20),method=jar.readUInt16LE(at+10);
    at+=46+n+jar.readUInt16LE(at+30)+jar.readUInt16LE(at+32);
    if (name.endsWith('/') || name.startsWith('BOOT-INF/classes/static/')) continue;
    check(!Object.hasOwn(entries,name) && [0,8].includes(method) && jar.readUInt32LE(pos)===0x04034b50,'JAR entry '+name);
    const start=pos+30+jar.readUInt16LE(pos+26)+jar.readUInt16LE(pos+28);
    same(jar.toString('utf8',pos+30,pos+30+jar.readUInt16LE(pos+26)),name,'JAR local name');
    const data=jar.subarray(start,start+len);
    entries[name]=sha(method===8?inflateRawSync(data,{maxOutputLength:64*1024*1024}):data);
  }
  const pom='META-INF/maven/cn.digitaltart/studio-backend/pom.xml';
  same(at,end,'JAR directory size');same(entries[pom],pomHash,'Embedded POM');delete entries[pom];
  return entries;
}

export function build(io,b,cur,{base,origin,latest,prior}) {
  const d=b.runDir,src=d+'/source/';passed(b,prior.finishedAt);
  flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  let child=b;
  for(const expected of [null,prior.receipts.build,origin]) {
    const e=child.backendTestEvidence,ref={file:e.report,sha256:e.sha256};
    if(expected) same(ref,expected,'Backend receipt chain');
    const parent=io.read(ref.file,ref.sha256);same(parent.runDir+'/report.json',ref.file,'Parent build');
    passed(child,parent.finishedAt);same(parent.status,'passed','Parent status');same(frozen(parent),cur.frozen,'Parent inputs');
    backendEvidence(child,base,ref);child=parent;
  }
  same(b.scope,'Frontend regression + fresh isolated web JAR; backend tests inherited with exact source/test/migration/POM hashes','Build scope');
  io.snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen inputs');
  same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  const changed=scope(latest,b,cur),pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'Isolated POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==latest.webJar.sha256,'Reused R77 JAR');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256),assets=subset(b.inputs,src+STATIC,true);
  staticFiles(jar,assets);
  check(assets['index.html']!==latest.inputs[latest.runDir+'/source/'+STATIC+'index.html'],'Unchanged R77 web entry');
  const entries=backendEntries(jar,b.inputs[src+'backend/pom.xml']);
  same(entries,backendEntries(io.bytes(base.webJar.path,base.webJar.sha256),base.inputs[pom]),'R68 packaged backend');
  const log=io.bytes(d+'/maven.log').toString();
  check(log.includes('BUILD SUCCESS') && log.includes('Tests are skipped.'),'Maven package log');
  for (const name of ['frontend-build','typecheck','frontend-tests']) io.ref(d+'/'+name+'.log');
  const t=io.read(d+'/frontend-tests.json'),frontendTests=frontend(io,t);
  const previous=prior.checks.find(c=>c.name==='fullweb' && c.passed).result;
  const eyeTests=t.testResults.find(x=>path.basename(x.name)==='r69-eye-region.test.ts')?.assertionResults.length;
  check(eyeTests>=14,'Missing R69 eye-region tests');
  const skinTests=t.testResults.find(x=>path.basename(x.name)==='r70-skin-region.test.ts')?.assertionResults.length;
  check(skinTests>=13,'Missing R70 skin-region tests');
  const selectionTests=t.testResults.find(x=>path.basename(x.name)==='r71-visible-selection.test.ts')?.assertionResults.length;
  check(selectionTests>=8,'Missing R71 visible selection tests');
  const faceTests=t.testResults.find(x=>path.basename(x.name)==='r59-face-shared-protection.test.ts')?.assertionResults.length;
  check(faceTests>=21,'Missing R74 incremental face tests');
  const captionTests=t.testResults.find(x=>path.basename(x.name)==='r75-caption-position.test.ts')?.assertionResults.length;
  check(captionTests>=9,'Missing R75 caption tests');
  const focusTests=t.testResults.find(x=>path.basename(x.name)==='r76-mask-focus.test.ts')?.assertionResults.length;
  check(focusTests>=10,'Missing mask positioning tests');
  check(frontendTests>=2546 && frontendTests>=previous.frontendTests && t.startTime>=Date.parse(b.startedAt) && t.startTime<=Date.parse(b.finishedAt),'Reduced or stale frontend run');
  return {frontendTests,eyeTests,skinTests,selectionTests,faceTests,captionTests,focusTests,backendTests:b.totals.tests,backendRerun:false,backendEvidence:origin,
    identicalBackendEntries:keys(entries).length,changed};
}

export function focus(io,b) {
  const r=io.read(FOCUS.file,FOCUS.sha256);passed(r,b.finishedAt);
  same(r.script.path,'scripts/verify-r78-mask-focus.mjs','Focus runner');io.ref(r.script.path,r.script.sha256);
  same(r.mode,'studio','Editor');same(r.api,'mockBackend','Focus fixture');flags(r,'headless');same(r.errors,[],'Focus errors');
  const assets=subset(b.inputs,b.runDir+'/source/'+STATIC,true);
  same(r.dist,Object.fromEntries(Object.entries(assets).filter(([p])=>p==='index.html'||/^assets\/.+\.(js|css)$/.test(p))),'Focus packaged assets');
  check(keys(r.dist).length===3 && r.dist[r.entry] && r.entry.endsWith('.js') && keys(r.dist).some(p=>p.endsWith('.css')),'Focus bundle');
  same(r.cases.map(c=>c.kind),['RADIAL','BRUSH','POLYGON'],'Focus cases');
  for(const c of r.cases) {
    same(c.status,'passed','Focus '+c.kind);flags(c,'overlayRestored fitButton fitKey draftUnchanged');same(c.viewWrites,[],'View writes');
    check(c.magnification>2 && c.beforeErrorPx>80 && c.centerErrorPx>=0 && c.centerErrorPx<(c.kind==='BRUSH'?10:2),'Mask position');
  }
  return {api:r.api,cases:r.cases.map(({kind,magnification,centerErrorPx})=>({kind,magnification,centerErrorPx}))};
}

function live(io,r,b,cur,runner,cycles,expectedNames) {
  passed(r,b.finishedAt);io.snapshot('scripts/'+runner+'.mjs',r.runDir+'/runner.mjs');
  if(runner!=='r78-batch-recheck') same(r.build,{report:BUILD.file,sha256:BUILD.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Live build');
  flags(r.protectedUnchanged,'data backend/target frontend/dist');flags(r,'workerSourcesUnchanged workerBytecodeUnchanged');
  same(r.workerSources,cur.worker,'Worker sources');same(r.workerBytecodeAfter,cur.bytecode,'Worker cache');
  same(r.lifecycle.filter(e=>e.event==='stopped').map(e=>e.remaining),Array.from({length:cycles},()=>[]),'Service cleanup');
  for(const e of [...r.screenshots,...(r.sources??r.inputs)]) io.ref(e.file,e.sha256);
  return results(r,expectedNames);
}
const names=r=>r.checks.map(c=>c.name);
export function creative(io,r,b,cur,prior) {
  const [,layout,ui,filter,repair,text,save,legacy]=live(io,r,b,cur,'verify-r43-creative-workspace-live',2,names(prior));
  same(r.scenario,'portrait-cheek','Creative scenario');same(r.repairMethods,prior.repairMethods,'Creative repair methods');
  same(repair.layer.params.method,'BOUNDARY_V2','Creative portrait repair');
  same(layout.cases,r.layoutCases,'Creative layouts');flags(layout,'noDraftFromNavigation');flags(ui,'keyboard longPanel focus');
  const sizes=x=>x.layoutCases.map(({width,height,tool,passed})=>[width,height,tool,passed]);
  same(sizes(r),sizes(prior),'R76 layout coverage');flags(filter.draft,'dirty');flags(text,'exactUndoRedo noImplicitSave sharedLocalAdjustments');
  same(repair.pixels,prior.checks[4].result.pixels,'Creative repair pixels');
  same(save.edited.revisionId,save.replay.revisionId,'Creative revision');same(save.changedRgbaComponents,0,'Creative replay');
  same(legacy.cases.map(c=>c.method),['TEXTURE_V1','BOUNDARY_V1'],'Legacy methods');
  for(const c of legacy.cases) flags(c,'unchangedOnOpen sharedDraft upgradeUndoRedo noImplicitSave');
  for(const e of [filter.filtered,repair.repaired,save.edited,save.replay]) io.ref(e.file,e.sha256);
  return {jarSha256:b.webJar.sha256,checks:r.checks.length,layouts:r.layoutCases.length,repair:repair.pixels,changedRgbaComponents:0};
}
export function batch(io,r,b,cur,pointer,prior) {
  const [raw,imported,partial,retry,cancel,crash,restart,both,repeat]=live(io,r,b,cur,'r78-batch-recheck',3,names(prior));
  same(r.build,{candidate:'R78',sourceReceipt:BUILD.file,jar:b.webJar.path,sha256:b.webJar.sha256,
    actualJarSha256:b.webJar.sha256,selectorSha256:POINTER_HASH,defaultAtStart:pointer},'Batch build');
  same(r.frontendSources,subset(cur.frontend,'frontend/src/'),'Batch frontend');
  same(r.dependencies[BUILD.file],BUILD.sha256,'Batch build receipt');
  check(digest(r.dependencies['scripts/r78-batch-recheck.mjs']),'Batch runner digest');
  for(const [p,h] of Object.entries(r.dependencies)) io.ref(p,h);
  flags(r,'gatewayPortReleased frontendSourcesUnchanged defaultUnchanged candidateUnchanged inputsUnchanged');
  same(r.inputCounts,prior.inputCounts,'Batch input mix');same(r.inputs.length,20,'Input count');
  same(raw.errorCode,'RAW_DECODE_FAILED','Broken RAW');same(imported.ready,20,'Ready');same(imported.invalidImportRequests,0,'Invalid submissions');
  same(retry.unchangedSuccesses,19,'Preserved exports');same(both.unchangedSuccesses,18,'Preserved after cancellation');
  same(cancel.queuedResponse,'CANCELLED','Queued');same(cancel.runningResponse,'CANCEL_REQUESTED','Running');
  same(cancel.lateCompletion,409,'Late completion');same(crash.stale,409,'Stale worker');same(crash.code,'STALE_ATTEMPT','Attempt code');
  same(crash.crashed.remaining,[],'Worker cleanup');same(crash.comparison.changedPixels,0,'Recovered output');
  for(const [e,n] of [[partial.partial,19],[retry.archive,20],[restart.archive,18],[both.stable,20],[repeat.restored,20]]) {
    io.ref(e.file,e.sha256);same(e.archive.archived.length,n,'ZIP count');
  }
  flags(repeat,'identicalZip');same(repeat.persistedPhotos,20,'Persisted photos');same(repeat.restored.sha256,both.stable.sha256,'Restored ZIP');
  return {checks:9,inputs:r.inputCounts,identicalZip:true};
}

export function brush(io,r,b,cur,decodePixels=brushPixels) {
  const ordered=names(r);same(ordered.map(n=>n.split(' ')[0]),['K01','K02','K03','K04','K05'],'Brush order');
  const [start,keyboard,motion,saved,cold]=live(io,r,b,cur,'verify-r77-brush-live',2,ordered);
  same(r.lifecycle.map(e=>[e.event,e.role,e.generation]),[1,2].flatMap(g=>[
    ['started','backend',g],['started','worker',g],['stopped',undefined,g]]),'Brush restart');
  same(r.humanReceipts,0,'Automated brush run');
  same(r.sources[0].sha256,'11f010028ce22fefad6f957161b656cdfd0937aba0658d7f6b406c34441c3b36','Brush portrait');
  check(r.screenshots.some(e=>e.file===r.runDir+'/keyboard.png'),'Keyboard screenshot');
  same(keyboard,{step:1,accelerated:10,undoRedo:true,guarded:true},'Keyboard movement');
  same(motion,{drag:true,modePreserved:true},'Brush drag and mode switch');
  const {baseline,edited,changedPixels,outsideChanges}=saved,{replay,changedRgbaComponents}=cold;
  check(Number.isSafeInteger(changedPixels) && changedPixels>0,'Brush changed pixels');
  same(outsideChanges,0,'Brush outside changes');same(changedRgbaComponents,0,'Brush replay');
  for(const [e,name] of [[baseline,'baseline'],[edited,'moved'],[replay,'reopened']]) {
    same(e.file,`${r.runDir}/${name}.png`,'Brush PNG');check(typeof e.revisionId==='string' && e.revisionId.length,'Missing revision');
    io.ref(e.file,e.sha256);
  }
  same(baseline.revisionId,start.initialRevision,'Initial revision');check(edited.revisionId!==baseline.revisionId,'Unsaved brush');
  same(replay.revisionId,edited.revisionId,'Brush replay revision');
  same(decodePixels(io,[baseline,edited,replay]),[changedPixels,0],'Brush decoded pixels');
  return {checks:5,automated:true,...keyboard,...motion,changedPixels,outsideChanges,changedRgbaComponents};
}
function brushPixels(io,images) {
  // Compare decoded samples. PNG metadata can change when the same revision is re-exported.
  const decode=`import sys, json, numpy as np
from PIL import Image
def read(p):
 with Image.open(p) as im:
  if im.format!='PNG' or im.size!=(2000,1336): raise ValueError('Brush PNG format or size')
  return np.asarray(im.convert('RGBA'))
a,b,c=map(read,sys.argv[1:])
print(json.dumps([int(np.any(a!=b,axis=2).sum()),int((b!=c).sum())]))`;
  const counts=execFileSync(io.local('.venv/Scripts/python.exe'),['-B','-c',decode,...images.map(e=>io.local(e.file))],
    {windowsHide:true,timeout:30000});
  return JSON.parse(counts);
}

// Reuse the tested pointer rollback protocol with a dedicated R78 index.
export function commit(store,previous,pointer,evidence) {
  const target=p=>{same(p,INDEX,'Evidence destination');return OUT;};
  previousCommit({verify:v=>store.verify(v),read:p=>store.read(target(p)),
    replace:(p,...args)=>store.replace(p===POINTER?p:target(p),...args),
    remove:(p,v)=>store.remove(target(p),v)},previous,pointer,evidence);
}
function audit(o) {
  const select=o.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73,74,75,76,77,78].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r78-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for(const p of locks) if(select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R78 evidence already exists');
    for(const p of locks) {
      if(!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r78-web-build.mjs');
    const previous=raw(POINTER);
    const {checks,webJar,receipts,workerBinding,inherited:history}=review(io,previous,pins);
    const dest=`releases/r78-web/${webJar.sha256}/${JAR}`;
    if(exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R78 evidence');
    const summary={status:'passed',mode:o.mode,selected:select,...quality,webJar,checks,receipts};
    if(!select) return summary;
    fs.mkdirSync(local(run));fs.mkdirSync(path.dirname(local(dest)),{recursive:true});
    if(!exists(dest)) replace(dest,io.bytes(webJar.file,webJar.sha256),null);
    ref(dest,webJar.sha256);
    const backup=run+'/previous-web-build.json',output=run+'/report.json';replace(backup,previous,null);
    const inherited={...history,backup:ref(backup,POINTER_HASH)};
    const report=json({...summary,schemaVersion:1,runDir:run,startedAt,finishedAt:now(),references:refs,inherited,workerBinding,
      checks:Object.entries(checks).map(([name,result])=>({name,passed:true,result}))});
    replace(output,report,null);
    const evidence=json({schemaVersion:1,status:'passed',selected:true,...quality,report:ref(output,sha(report)),receipts,inherited});
    const pointer=json({version:1,databaseVersion:4,jar:dest,sha256:webJar.sha256,selectedAt:now(),sourceReceipt:output});
    try {commit({verify,replace,remove,read:raw},previous,pointer,evidence);}
    catch(e) {
      replace(output,json({...JSON.parse(report),status:'failed',selected:null,error:e.message}),report);throw e;
    }
    return {...summary,report:output};
  } finally {
    for(const [p,fd] of held.reverse()) try {fs.closeSync(fd);remove(p,token);}
    catch(e) {console.error('Check selector lock '+p,e.message);process.exitCode=1;}
  }
}
export function sr(io,r,b,cur) {
  passed(r,b.finishedAt);
  same(r.build,{report:BUILD.file,sha256:BUILD.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'SR build');
  same(r.workerSources,cur.worker,'SR Worker');same(r.modelHashes,subset(cur.models,'worker/models/',true),'SR models');
  for(const e of [r.runner,r.helpers,r.export,...r.screenshots]) io.ref(e.file,e.sha256);
  io.ref(r.sources[0].localPath,r.sources[0].sha256);io.ref(r.sources[0].file,r.sources[0].sha256);flags(r.isolation,'headless randomPort windowsHide');
  const [input,warn,fit,undo,cross,save,original,cleanup]=results(r,['isolated-import-and-live-worker','pre-crop-budget-warning-in-both-modes','fit-only-crop-and-preserve-other-detail-settings','fit-crop-undo-redo','toggle-undo-redo-and-cross-mode-draft','save-and-real-png-export-dimensions','no-page-errors-and-original-preserved','cleanup-and-preservation']);
  same(input.dimensions,[3088,2316],'Source');same(warn.modes,['studio','creative'],'Both modes');same(warn.maxPixels,25000000,'SR budget');
  same(r.modes.map(m=>[m.mode,m.toggleDisabled,m.fitAvailable]),[['studio',true,true],['creative',true,false]],'Mode-specific controls');
  same(warn.suggested,fit.source,'SR suggestion');flags(r.crossMode,'enabledShared creativeOffOn');
  flags(fit,'otherDetailSettingsPreserved srStillDisabled');flags(undo,'undoRestoredOriginalCropAndWarning redoRestoredFitOnlyCrop');
  flags(cross,'toggleUndoRedo creativeModeSharedDraftAndSettings');flags(save,'savedRecipeMatchesDraft');
  same(cross.finalRecipe.detail.superResolution,{enabled:true,scale:2,modelId:'fsrcnn-x2-v1'},'SR enabled');
  same(fit.source,{width:2886,height:2164},'Fit');same(save.exportedPng,r.export.decoded,'PNG');
  same(save.revisionId,r.export.revisionId,'Export revision');same(r.export.decoded.size,[5772,4328],'2x export');
  flags(original,'originalPhotoUnchanged isolatedStoredOriginalUnchanged buildIdentityUnchanged');
  flags(cleanup,'randomPortReleased protectedInputsUnchanged');same([cleanup.browserRemaining,cleanup.serviceRemaining],[0,0],'SR cleanup');
  return {checks:8,input:input.dimensions,crop:fit.source,output:r.export.decoded.size};
}
function review(io,previous,receipts) {
  const docs={};
  for(const [k,e] of Object.entries(receipts)) {
    if(['worker','loupe','raw','focus'].includes(k))continue;
    const r=docs[k]=io.read(e.file,e.sha256);same(r.runDir+'/report.json',e.file,k+' path');
  }
  for(const [k,n] of [['worker',3027],['loupe',13],['raw',46]]) {
    const e=receipts[k],s=io.bytes(e.file,e.sha256).toString().trim().split('\n').at(-1).trim();
    check(s.startsWith(n+' passed ')&&!/failed|skipped|error/i.test(s),k+' result');
  }
  const cur=current(io),history=baseline(io,previous,cur),{prior,inherited}=history;
  const old=k=>io.read(prior.receipts[k].file,prior.receipts[k].sha256);
  const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
  const workerBinding={receipt:receipts.worker,tests:3027,rerun:true,fullInventoryFrozenDuringSuite:false,
    runtimeFileHashes:cur.runtime,testFileHashes:cur.tests,inventoryCapturedAt:'release-audit'};
  const checks={fullweb:build(io,b,cur,history),worker:{tests:3027,rerun:true,fullInventoryFrozenDuringSuite:false},
    focus:focus(io,b),brush:brush(io,docs.brush,b,cur),creative:creative(io,docs.creative,b,cur,old('creative')),
    group:group(io,docs.group,b,cur,BUILD),hair:r76.hair(io,docs.hair,b,cur,BUILD),
    first:r76.first(io,docs.first,b,cur,BUILD),batch:batch(io,docs.batch,b,cur,inherited.pointer,old('batch')),
    sr:sr(io,docs.sr,b,cur),loupe:{tests:13},rawAndSr:{tests:46}};
  same(checks.first.rgbaSha256,prior.checks.find(c=>c.name==='first' && c.passed).result.rgbaSha256,'First use RGBA against R77');
  const r=docs.conflict,order=names(r);
  same(order.map(n=>n.slice(0,3)),['C01','C02','C03','C04'],'Conflict sequence');
  const [,cancel,keep,remote]=live(io,r,b,cur,'verify-r77-conflict-live',1,order);
  same(r.expectedHttpConflicts,Array(2).fill({status:409,code:'VERSION_CONFLICT'}),'Conflicts');
  same([cancel.localExposure,cancel.remoteExposure,keep.reopenedExposure,remote.reopenedExposure],[.75,.2,.75,.4],'Conflict recovery');
  same([keep.implicitWrites,remote.implicitWrites,remote.draftRemoved],[0,0,true],'Conflict writes');
  checks.conflict={checks:4,conflicts:2,implicitWrites:0};
  return {checks,webJar,workerBinding,inherited,receipts};
}
export function options(args) {
  check(args.length<=1&&['--select','--check-only'].includes(args[0]??'--check-only'),'Expected --check-only or --select');
  return {mode:args[0]==='--select'?'select':'check-only'};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {const result=audit(options(process.argv.slice(2)));console.log(JSON.stringify({status:result.status,selected:result.selected,report:result.report,checks:keys(result.checks),webJar:result.webJar}));}
  catch(e) {console.error(e.stack);process.exitCode=1;}
}
