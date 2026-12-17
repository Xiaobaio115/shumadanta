// Offline R77 audit. Only --select writes. No run discovery.
// node scripts/select-r77-web-build.mjs --manifest=.run/r77-receipts.json --sha256=<digest> [--brush=<report>] [--check-only | --select]
// Manifest: {creative,group,first,hair,batch,brush}, each {file,sha256}.
// Alternatively pass --<name>=<report> --<name>-sha256=<digest> for each pair.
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
const INDEX='verification/R76-EVIDENCE.json', OUT='verification/R77-EVIDENCE.json';
const POINTER_HASH='d2367cf5ccaabcfbe12835ba55ab3a28b69968daefcce77913450a128ea1be94';
const INDEX_HASH='901bb65a23fd2f812ba11e5f594bb4b1bd224402aa8f0bfcb9c7694c7bdcd60a';
const CANVAS='frontend/src/components/PhotoCanvas.vue';
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
export const BUILD=Object.freeze({file:'.run/r43-reliability-fb602146-2476-44a5-89e6-fa1e76479042/report.json',
  sha256:'ecfe081f64f6eb7266e65d82ebb05a484103754e86a5bd434445d0c1632dbe3e'});
export const FOCUS=Object.freeze({file:'.run/r77-mask-focus-fb602146.json',
  sha256:'1111036f626b96d9cbb974c02dec03001e11753c1fbc358a63ebe4ce7c8be0e2'});
export const BRUSH=Object.freeze({file:'.run/r77-brush-live-8a7ad277-2ede-49a2-a358-be711d3f1f97/report.json',
  sha256:'52ccb5873bb88e8b40cfc82569748b5d22b5a510cbbe64097538f1959885d32f'});
const prefixes={creative:'r43-creative-workspace-live',group:'r74-group-live',first:'r75-first-use',
  hair:'r76-hair-repair-ui',batch:'r77-batch-recheck',brush:'r77-brush-live'};
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const digest=h=>typeof h==='string' && /^[0-9a-f]{64}$/.test(h);
function validate(name,entry) {
  const re=new RegExp(`^\\.run/${prefixes[name]}-${uuid}/report\\.json$`);
  check(entry && typeof entry.file==='string' && re.test(entry.file),'Expected '+name+' report in .run/'+prefixes[name]+'-<uuid>');
  same(keys(entry),['file','sha256'],name+' receipt fields');check(digest(entry.sha256),'Invalid '+name+' SHA-256');
}
export function options(args) {
  const o=Object.create(null);
  for(const arg of args) {
    if(['--check-only','--select'].includes(arg)) {check(!o.mode,'Duplicate mode');o.mode=arg.slice(2);continue;}
    const m=/^--([a-z0-9-]+)=(.+)$/.exec(arg), k=m?.[1];
    check(m && (['manifest','sha256','build','focus'].includes(k) || Object.hasOwn(prefixes,k.replace(/-sha256$/,''))),'Unknown option '+arg);
    check(!Object.hasOwn(o,k),'Duplicate option '+k);
    o[k]=k.endsWith('sha256')?m[2].toLowerCase():m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  if(o.build) same(o.build,BUILD.file,'Pinned R77 build');
  if(o.focus) same(o.focus,FOCUS.file,'Pinned R77 focus');
  if(o.brush) same(o.brush,BRUSH.file,'Pinned R77 brush');
  if(o['brush-sha256']) same(o['brush-sha256'],BRUSH.sha256,'Pinned R77 brush digest');
  if(!o.manifest && o.brush) o['brush-sha256']=BRUSH.sha256;
  if(o.manifest || o.sha256) {
    check(/^\.run\/r77-[a-zA-Z0-9_-]+\.json$/.test(o.manifest) && digest(o.sha256),'Expected --manifest=.run/r77-<name>.json and --sha256=<digest>');
  } else for(const k of keys(prefixes)) validate(k,{file:o[k],sha256:o[k+'-sha256']});
  return {mode:'check-only',...o};
}
export function receiptsFor(io,o) {
  const manifest=o.manifest?io.read(o.manifest,o.sha256):Object.fromEntries(keys(prefixes).map(k=>[k,{file:o[k],sha256:o[k+'-sha256']} ]));
  same(keys(manifest),keys(prefixes),'R77 manifest keys');
  for(const k of keys(prefixes)) {
    validate(k,manifest[k]);
    if(o[k]) same(o[k],manifest[k].file,k+' CLI path');
    if(o[k+'-sha256']) same(o[k+'-sha256'],manifest[k].sha256,k+' CLI digest');
  }
  same(manifest.brush,BRUSH,'Pinned R77 brush receipt');
  return {build:BUILD,focus:FOCUS,...manifest};
}

export function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'Selected R76 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),prior=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R76 receipt');same(prior.runDir+'/report.json',pointer.sourceReceipt,'R76 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r76-web/${pointer.sha256}/${JAR}`,'R76 pointer');
  for(const r of [index,prior]) {
    check(r.status==='passed' && r.selected===true && r.qualityComplete===false && r.visualAcceptance===quality.visualAcceptance,'R76 selection');
  }
  same(index.receipts,prior.receipts,'R76 receipts');same(index.inherited,prior.inherited,'R76 history');
  same(prior.webJar.sha256,pointer.sha256,'R76 JAR');
  // Check every frozen reference, including historical outputs and test sources.
  // PhotoCanvas is the only approved replacement and is pinned by BUILD below.
  for(const [file,hash] of Object.entries(prior.references)) if(file!==CANVAS) io.ref(file,hash);
  for(const e of [...Object.values(index.receipts),prior.webJar,prior.inherited.backup,{file:pointer.jar,sha256:pointer.sha256}])
    same(prior.references[e.file],e.sha256,'R76 reference '+e.file);
  const history=r76.baseline(io,io.bytes(prior.inherited.backup.file,prior.inherited.backup.sha256),cur);
  same(prior.workerBinding,history.workerBinding,'Worker history');same(index.receipts.worker,history.old.receipts.worker,'Worker origin');
  const latest=io.read(index.receipts.build.file,index.receipts.build.sha256);
  same(latest.webJar,{path:prior.webJar.file,sha256:pointer.sha256},'R76 isolated JAR');
  same(latest.frontendInputs[CANVAS],prior.references[CANVAS],'Previous canvas');
  return {prior,latest,history,workerBinding:history.workerBinding,
    inherited:{pointer,pointerSha256:POINTER_HASH,index:{file:INDEX,sha256:INDEX_HASH},receipt:index.report,rerun:false}};
}
export function scope(latest,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');
  const before=latest.frontendInputs, after=cur.frontend;
  same(keys(after),keys(before),'R77 frontend inventory');
  const changed=keys(after).filter(k=>before[k]!==after[k]);
  same(changed,[CANVAS],'R77 frontend scope');return changed;
}
export function build(io,b,cur,{prior,latest,history,inherited}) {
  same(b.runDir+'/report.json',BUILD.file,'R77 build path');passed(b,inherited.pointer.selectedAt);
  const changed=scope(latest,b,cur);
  check(b.webJar.sha256!==latest.webJar.sha256,'Reused R76 JAR');
  const entry=x=>x.inputs[x.runDir+'/source/'+STATIC+'index.html'];
  check(entry(b)!==entry(latest),'Unchanged R76 web entry');
  // The cumulative R75 -> R77 file set still equals R75 -> R76. Keep the actual
  // R75 history for the shared JAR, Maven, backend and frontend checks.
  const checked=r76.build(io,b,cur,history);
  const prev=prior.checks.find(c=>c.name==='fullweb' && c.passed).result;
  check(checked.frontendTests>=prev.frontendTests,'Reduced R77 frontend regression');
  return {...checked,changed};
}
export function focus(io,b) {
  const r=io.read(FOCUS.file,FOCUS.sha256);passed(r,b.finishedAt);
  same(r.script.path,'scripts/verify-r77-mask-focus.mjs','Focus runner');io.ref(r.script.path,r.script.sha256);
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

// R76's creative and batch functions hardcode their original report hash or
// release name. Check R77 directly, using the pinned R76 results as controls.
function live(io,r,b,cur,runner,cycles,expectedNames) {
  passed(r,b.finishedAt);io.snapshot('scripts/'+runner+'.mjs',r.runDir+'/runner.mjs');
  if(runner!=='r77-batch-recheck') same(r.build,{report:BUILD.file,sha256:BUILD.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Live build');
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
  const [raw,imported,partial,retry,cancel,crash,restart,both,repeat]=live(io,r,b,cur,'r77-batch-recheck',3,names(prior));
  same(r.build,{candidate:'R77',sourceReceipt:BUILD.file,jar:b.webJar.path,sha256:b.webJar.sha256,
    actualJarSha256:b.webJar.sha256,selectorSha256:POINTER_HASH,defaultAtStart:pointer},'Batch build');
  same(r.frontendSources,subset(cur.frontend,'frontend/src/'),'Batch frontend');
  same(r.dependencies[BUILD.file],BUILD.sha256,'Batch build receipt');
  check(digest(r.dependencies['scripts/r77-batch-recheck.mjs']),'Batch runner digest');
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

function review(io,previous,receipts) {
  const docs={};
  for(const [k,e] of Object.entries(receipts)) {
    if(k==='focus') continue;
    const r=docs[k]=io.read(e.file,e.sha256);same(r.runDir+'/report.json',e.file,k+' path');
  }
  const cur=current(io),history=baseline(io,previous,cur),{workerBinding,prior,inherited}=history;
  const old=k=>io.read(prior.receipts[k].file,prior.receipts[k].sha256);
  const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
  const checks={fullweb:build(io,b,cur,history),worker:{tests:workerBinding.tests,rerun:false,
    fullInventoryFrozenDuringSuite:workerBinding.fullInventoryFrozenDuringSuite,inheritedFixtures:workerBinding.inheritedFixtures},
    focus:focus(io,b),brush:brush(io,docs.brush,b,cur),creative:creative(io,docs.creative,b,cur,old('creative')),
    group:group(io,docs.group,b,cur,BUILD),hair:r76.hair(io,docs.hair,b,cur,BUILD),
    first:r76.first(io,docs.first,b,cur,BUILD),batch:batch(io,docs.batch,b,cur,inherited.pointer,old('batch'))};
  same(checks.first.rgbaSha256,prior.checks.find(c=>c.name==='first' && c.passed).result.rgbaSha256,'First use RGBA against R76');
  checks.first.identicalToR76=true;
  return {checks,webJar,workerBinding,inherited,receipts:{...receipts,worker:prior.receipts.worker}};
}

// Reuse R76's compare-and-replace and rollback protocol. Only the evidence
// destination changes. No store operation can target the previous index.
export function commit(store,previous,pointer,evidence) {
  const target=p=>{same(p,INDEX,'Evidence destination');return OUT;};
  r76.commit({verify:v=>store.verify(v),read:p=>store.read(target(p)),
    replace:(p,...args)=>store.replace(p===POINTER?p:target(p),...args),
    remove:(p,v)=>store.remove(target(p),v)},previous,pointer,evidence);
}
function audit(o) {
  const select=o.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73,74,75,76,77].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r77-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for(const p of locks) if(select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R77 evidence already exists');
    for(const p of locks) {
      if(!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r77-web-build.mjs');
    const previous=raw(POINTER),pins=receiptsFor(io,o);
    const {checks,webJar,receipts,workerBinding,inherited:history}=review(io,previous,pins);
    const dest=`releases/r77-web/${webJar.sha256}/${JAR}`;
    if(exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R77 evidence');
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
export function checkOnly(args) {const o=options(args);check(o.mode==='check-only','Read-only API');return audit(o);}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {console.log(JSON.stringify(audit(options(process.argv.slice(2))),null,2));}
  catch(e) {console.error(e.message);process.exitCode=1;}
}
