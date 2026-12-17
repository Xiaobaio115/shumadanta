// Offline R79 selection. Only --select writes.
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
import {commit as previousCommit} from './select-r78-web-build.mjs';
const INDEX='verification/R78-EVIDENCE.json',OUT='verification/R79-EVIDENCE.json';
const POINTER_HASH='db4cd0245a9b192ace5772530902b7014f25fb11e05f487240e197794e98df2c';
const INDEX_HASH='a4966a6005faa99ed959efd1e3c77be84d1f0a8bff8236c0a67a7e47acaa9885';
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
const pins={
  "build": {
    "file": ".run/r43-reliability-1ebbe264-cdf1-433b-8a2a-6d4d0019414a/report.json",
    "sha256": "98f36ea3ca5be50d9eab2119ee26b84a5b3b47224008456059dbcf38e9ce0a11"
  },
  "creative": {
    "file": ".run/r43-creative-workspace-live-f9fc24af-d65e-41be-99ad-41c40904dd3c/report.json",
    "sha256": "57ad0777d769147875a476e9ac8e85dedc80767e0af5a78ea59948cfef6f8bab"
  },
  "group": {
    "file": ".run/r74-group-live-b0c0b5df-be64-401c-8325-a586175e3c95/report.json",
    "sha256": "888f79118ec44f83259e7cd6b6e8e7ee9c5f690c33c577fc2fef0779a55c0e65"
  },
  "first": {
    "file": ".run/r75-first-use-9795eb03-2427-4230-8384-b5bdd5d6f949/report.json",
    "sha256": "6f0f47a44e624627b968f2b233836e6aac96f2204a65a2c8f52d7983bbf289f9"
  },
  "hair": {
    "file": ".run/r79-edge-ui-00e3fa4f-04a9-4815-b7bb-05875eb980ed/report.json",
    "sha256": "8e12bdd2dbfd030ed5eeaa3547f61faf5ab18783f0d00e9c47809359cc8071e8"
  },
  "brush": {
    "file": ".run/r77-brush-live-b8b480d5-0733-4b23-8282-3bb3b4285072/report.json",
    "sha256": "04c6831a2d570f2e806b75ed4a97ecf09cd1a5c77e8eedbd35b041a31273f2c8"
  },
  "conflict": {
    "file": ".run/r77-conflict-live-73091f26-3a68-4e93-83a8-3908e823acc5/report.json",
    "sha256": "4eff01ce1c35b528f2d36b18824966705a3f2d2e73655a71258ed5c6308633f1"
  },
  "batch": {
    "file": ".run/r79-batch-recheck-f2756c92-3a2a-4064-a06e-1889d28fe85a/report.json",
    "sha256": "3f00830e911c0098d7131962b9509523a66325e23fced77d309bcba1b688e2e3"
  },
  "sr": {
    "file": ".run/r78-sr-live-e6e002a4-85a7-4371-91f3-dde780d70aa7/report.json",
    "sha256": "8796c05205c65abc355149911c59f32a59a4ca13d06ca8f3004f11a11877580c"
  },
  "focus": {
    "file": ".run/r79-mask-focus-1ebbe264.json",
    "sha256": "adcfc375e1fc87ff4a8af8b881f7751d662d08b4e355da5b01a44fd5708b510e"
  }
};
const {build:BUILD,focus:FOCUS}=pins;
const digest=h=>typeof h==='string' && /^[0-9a-f]{64}$/.test(h);
const allowed=['components/AlphaMaskOverlay.vue','components/PhotoCanvas.vue','domain/alpha-inspection.ts','stores/canvas-view.ts'].map(p=>'frontend/src/'+p);
export function scope(latest,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend');
  same(keys(latest.frontendInputs),keys(cur.frontend),'Frontend inventory');
  const changed=keys(cur.frontend).filter(k=>latest.frontendInputs[k]!==cur.frontend[k]);same(changed,allowed,'R79 changes');return changed;
}
function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'R78 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),prior=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'Previous audit');same(prior.receipts,index.receipts,'Previous receipts');
  same(pointer.jar,`releases/r78-web/${pointer.sha256}/${JAR}`,'Previous JAR');io.ref(pointer.jar,pointer.sha256);
  for(const r of [index,prior]) {flags(r,'selected');same(r.status,'passed','Previous status');same(r.qualityComplete,false,'Review required');}
  const latest=io.read(index.receipts.build.file,index.receipts.build.sha256);
  same(latest.webJar.sha256,pointer.sha256,'Current build');same(cur.runtime,prior.workerBinding.runtimeFileHashes,'Worker runtime');
  same(cur.tests,prior.workerBinding.testFileHashes,'Worker tests');
  const exceptions=new Set([...allowed,'frontend/tests/r43-canvas-internal-focus.test.ts']);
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
  for(const expected of [null,null,origin]) {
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
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==latest.webJar.sha256,'Reused R78 JAR');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256),assets=subset(b.inputs,src+STATIC,true);
  staticFiles(jar,assets);
  check(assets['index.html']!==latest.inputs[latest.runDir+'/source/'+STATIC+'index.html'],'Unchanged R78 web entry');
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
  const edgeTests=t.testResults.find(x=>path.basename(x.name)==='r79-alpha-region.test.ts')?.assertionResults.length;
  same(edgeTests,10,'Edge coverage');
  check(frontendTests===2556 && frontendTests>=previous.frontendTests && t.startTime>=Date.parse(b.startedAt) && t.startTime<=Date.parse(b.finishedAt),'Reduced or stale frontend run');
  return {frontendTests,edgeTests,eyeTests,skinTests,selectionTests,faceTests,captionTests,focusTests,backendTests:b.totals.tests,backendRerun:false,backendEvidence:origin,
    identicalBackendEntries:keys(entries).length,changed};
}

export function focus(io,b) {
  const r=io.read(FOCUS.file,FOCUS.sha256);passed(r,b.finishedAt);
  same(r.script.path,'scripts/verify-r79-mask-focus.mjs','Focus runner');io.ref(r.script.path,r.script.sha256);
  same(r.mode,'studio','Editor');same(r.api,'mockBackend','Focus fixture');flags(r,'headless');same(r.errors,[],'Focus errors');
  const assets=subset(b.inputs,b.runDir+'/source/'+STATIC,true);
  same(r.dist,Object.fromEntries(Object.entries(assets).filter(([p])=>p==='index.html'||/^assets\/.+\.(js|css)$/.test(p))),'Focus packaged assets');
  check(keys(r.dist).length===3 && r.dist[r.entry] && r.entry.endsWith('.js') && keys(r.dist).some(p=>p.endsWith('.css')),'Focus bundle');
  same(r.cases.map(c=>c.kind),['RADIAL','BRUSH','POLYGON','PROBE_SMALL','PROBE_LARGE'],'Focus cases');
  same(r.cases.slice(3).map(c=>[c.viewport.width,c.viewport.height]),[[1152,720],[1600,1000]],'Probe viewports');
  for(const c of r.cases.slice(3)) {
    same(c.status,'passed',c.kind);flags(c,'spacePan middlePan stableSelection toolExit photoExit draftUnchanged');same(c.viewWrites,[],'Probe writes');
  }
  for(const c of r.cases.slice(0,3)) {
    same(c.status,'passed','Focus '+c.kind);flags(c,'overlayRestored fitButton fitKey draftUnchanged');same(c.viewWrites,[],'View writes');
    check(c.magnification>2 && c.beforeErrorPx>80 && c.centerErrorPx>=0 && c.centerErrorPx<(c.kind==='BRUSH'?10:2),'Mask position');
  }
  return {api:r.api,cases:r.cases};
}

function live(io,r,b,cur,runner,cycles,expectedNames) {
  passed(r,b.finishedAt);
  const snap=r.runDir+'/runner.mjs';
  if(runner==='verify-r79-edge-ui') {
    same(r.edgeRunner.file,'scripts/'+runner+'.mjs','Edge wrapper');io.ref(r.edgeRunner.file,r.edgeRunner.sha256);
    io.ref(snap,r.edgeRunner.generatedSha256);same(r.edgeRunner.pointerSha256,POINTER_HASH,'Edge baseline');
    for(const [p,h] of Object.entries(r.edgeRunner.frozen))io.ref(p,h);
    flags(r,'edgeInputsUnchanged defaultReleaseUnchanged');
  } else if(runner==='r79-batch-recheck') io.ref(snap,r.dependencies[snap]);
  else io.snapshot('scripts/'+runner+'.mjs',snap);
  if(runner!=='r79-batch-recheck') same(r.build,{report:BUILD.file,sha256:BUILD.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Live build');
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
export function hair(io,r,b,cur) {
  const order=names(r);same(order.map(n=>n.slice(0,3)),['H01','E01','H02','H03','H04','H05'],'Edge sequence');
  const [base,probe,strokes,undo,saved,restart]=live(io,r,b,cur,'verify-r79-edge-ui',2,order);
  same(probe.inspection,'partial','Edge mode');same(probe.savedRevision,base.savedRevision,'Probe revision');
  same(probe.expected,{samples:81534,nonzero:33083,partial:6517},'Independent preview oracle');
  for(const k of ['forward','reverse','afterCancel'])same(probe[k],probe.expected,'Probe '+k);
  flags(probe,'escapeCancelledDrag escapeExitedProbe overlayRestored draftUnchanged');
  same(probe.readings,[{x:1083,y:1869,alpha:0},{x:2655,y:3857,alpha:0}],'Source coordinates');
  check(r.screenshots.some(s=>s.file===r.runDir+'/r79-partial-reverse.png'),'Missing probe image');
  flags(r,'productSourcesUnchanged');same(r.productInputs,cur.product,'Hair product sources');
  flags(r.modelFocus,'overlayRestored recipeUnchanged');const {width,height,dx,dy}=r.modelFocus.bounds;
  check(width>0 && height>0 && Math.max(Math.abs(dx),Math.abs(dy))<8,'Subject position');
  check(r.screenshots.some(s=>s.file===r.runDir+'/subject-focused.png'),'Subject screenshot');
  flags(r.fineControls,'keyboard focusGuard dragGuard settingsNeutral');
  flags(strokes,'draftOnly inspectionNeutral');same(strokes.gestures.length,8,'Gestures');
  flags(undo,'undoOneGesture redoExact escapeCancelled creativeSimplified');
  io.snapshot('scripts/verify-r58-hair-pixels.py',r.runDir+'/pixel-checker.py');
  const m=io.read(r.runDir+'/pixel-report.json');same(m,saved.metrics,'Repair metrics');
  same(m.size,[4024,6024],'Source size');same(m.strokes,8,'Strokes');same(m.changedAlphaPixels,181494,'Alpha changes');
  for(const k of ['rgbChangedPixels','outsideBrushChangedPixels','outsideRepairRegionChangedPixels','repairedSourceRgbChanged']) same(m[k],0,k);
  flags(m.quality,'allDisksPassed allProbeGroupsPassed');same(m.quality.disks.length,22,'Repair samples');
  same(m.quality.hairQualityAccepted,false,'No subjective signoff');
  same(restart.changedPixels,0,'Restart RGBA');same(restart.savedStrokeCount,8,'Restart strokes');
  same(restart.after.revisionId,saved.revision,'Restart revision');
  for(const e of [base.beforeExport,saved.repairExport,restart.after]) io.ref(e.file,e.sha256);
  for(const e of m.files) io.ref(r.runDir+'/'+e.file,e.sha256);
  return {checks:6,probe,modelFocus:r.modelFocus,changedAlpha:m.changedAlphaPixels,disks:22,restartChanges:0};
}
export function batch(io,r,b,cur,pointer,prior) {
  const [raw,imported,partial,retry,cancel,crash,restart,both,repeat]=live(io,r,b,cur,'r79-batch-recheck',3,names(prior));
  same(r.build,{candidate:'R79',sourceReceipt:BUILD.file,jar:b.webJar.path,sha256:b.webJar.sha256,
    actualJarSha256:b.webJar.sha256,selectorSha256:POINTER_HASH,defaultAtStart:pointer},'Batch build');
  same(r.frontendSources,subset(cur.frontend,'frontend/src/'),'Batch frontend');
  same(r.dependencies[BUILD.file],BUILD.sha256,'Batch build receipt');
  check(digest(r.dependencies['scripts/r79-batch-recheck.mjs']),'Batch runner digest');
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

// Reuse the tested pointer rollback protocol with a dedicated R79 index.
export function commit(store,previous,pointer,evidence) {
  const target=p=>{same(p,INDEX,'Evidence destination');return OUT;};
  previousCommit({verify:v=>store.verify(v),read:p=>store.read(target(p)),
    replace:(p,...args)=>store.replace(p===POINTER?p:target(p),...args),
    remove:(p,v)=>store.remove(target(p),v)},previous,pointer,evidence);
}
function audit(o) {
  const select=o.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73,74,75,76,77,78,79].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r79-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for(const p of locks) if(select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R79 evidence already exists');
    for(const p of locks) {
      if(!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r79-web-build.mjs');
    const previous=raw(POINTER);
    const {checks,webJar,receipts,workerBinding,inherited:history}=review(io,previous,pins);
    const dest=`releases/r79-web/${webJar.sha256}/${JAR}`;
    if(exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R79 evidence');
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
    if(k==='focus')continue;
    const r=docs[k]=io.read(e.file,e.sha256);same(r.runDir+'/report.json',e.file,k+' path');
  }
  const cur=current(io),history=baseline(io,previous,cur),{prior,inherited}=history;
  const old=k=>io.read(prior.receipts[k].file,prior.receipts[k].sha256);
  const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
  const receipt=prior.workerBinding.receipt;
  io.ref(receipt.file,receipt.sha256);same(prior.workerBinding.tests,3027,'Prior Worker count');
  const workerBinding={receipt,tests:3027,rerun:false,fullInventoryFrozenDuringSuite:false,
    runtimeFileHashes:cur.runtime,testFileHashes:cur.tests,inventoryCapturedAt:'release-audit'};
  const checks={fullweb:build(io,b,cur,history),worker:{tests:3027,rerun:false,fullInventoryFrozenDuringSuite:false},
    focus:focus(io,b),brush:brush(io,docs.brush,b,cur),creative:creative(io,docs.creative,b,cur,old('creative')),
    group:group(io,docs.group,b,cur,BUILD),hair:hair(io,docs.hair,b,cur),
    first:r76.first(io,docs.first,b,cur,BUILD),batch:batch(io,docs.batch,b,cur,inherited.pointer,old('batch')),
    sr:sr(io,docs.sr,b,cur)};
  same(checks.first.rgbaSha256,prior.checks.find(c=>c.name==='first' && c.passed).result.rgbaSha256,'First use RGBA against R78');
  const r=docs.conflict,order=names(r);
  same(order.map(n=>n.slice(0,3)),['C01','C02','C03','C04'],'Conflict sequence');
  const [,cancel,keep,remote]=live(io,r,b,cur,'verify-r77-conflict-live',1,order);
  same(r.expectedHttpConflicts,Array(2).fill({status:409,code:'VERSION_CONFLICT'}),'Conflicts');
  same([cancel.localExposure,cancel.remoteExposure,keep.reopenedExposure,remote.reopenedExposure],[.75,.2,.75,.4],'Conflict recovery');
  same([keep.implicitWrites,remote.implicitWrites,remote.draftRemoved],[0,0,true],'Conflict writes');
  checks.conflict={checks:4,conflicts:2,implicitWrites:0};
  same(['creative','group','first','hair','brush','conflict','batch','sr'].map(k=>docs[k].checks.length),[8,9,5,6,5,4,9,8],'Web coverage');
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

