// Offline R71 selection. No search for runs. Only --select can create files.
// node scripts/select-r71-web-build.mjs --build=<report> --alpha=<report> --creative=<report> --batch=<report> --replay=<report> [--check-only | --select]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,staticFiles,passed,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys} from './select-r63-web-build.mjs';

import {backendEvidence} from './select-r66-web-build.mjs';
import {frontend} from './select-r68-web-build.mjs';

import {baseline as original} from './select-r70-web-build.mjs';


const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R70-EVIDENCE.json', OUT='verification/R71-EVIDENCE.json';
const POINTER_HASH='fff15bb9d6a4943ef071bfd551ad67037fba24f3835091e12fad5bdcfbaa2fac';
const INDEX_HASH='82b692c3a7cfceac56822c913fe6f164341a7b4f4e9ab0a3f91128c9bfbe55df';
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const reportPath=prefix=>new RegExp(`^\\.run/${prefix}-${uuid}/report\\.json$`);
const paths={replay:reportPath('r71-inverted-replay'),build:reportPath('r43-reliability'),creative:reportPath('r43-creative-workspace-live'),alpha:reportPath('r71-alpha-inspection-ui'),batch:reportPath('r71-batch-recheck')};

export function options(args) {
  const opt={};
  for (const arg of args) {
    if (arg==='--select'||arg==='--check-only') {check(!opt.mode,'Duplicate mode');opt.mode=arg.slice(2);continue;}
    const m=/^--(build|alpha|batch|creative|replay)=(.+)$/.exec(arg);
    check(m,'Unknown option '+arg);
    const key=m[1];
    check(!opt[key],'Duplicate option '+arg);opt[key]=m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  for (const [key,re] of Object.entries(paths)) check(re.test(opt[key]),'Expected --'+key+'=<project-relative report path>');
  check(new Set(keys(paths).map(k=>opt[k].toLowerCase())).size===5,'Five distinct receipts required');
  return {mode:'check-only',...opt};
}

// The previous release was a UI-only delta too. Verify the original full
// regression from the preserved R68 pointer, and the actual R70 UI separately.
export function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'Selected R70 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),prior=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R70 receipt');same(prior.runDir+'/report.json',pointer.sourceReceipt,'R70 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r70-web/${pointer.sha256}/${JAR}`,'R70 pointer');
  for (const r of [index,prior]) check(r.status==='passed' && r.selected===true && r.qualityComplete===false,'R70 selection');
  same(index.receipts,prior.receipts,'R70 receipts');same(index.inherited,prior.inherited,'R70 history');
  same(prior.webJar.sha256,pointer.sha256,'R70 JAR');io.ref(pointer.jar,pointer.sha256);
  const historic=({file,sha256})=>{same(prior.references[file],sha256,'R70 reference '+file);return io.bytes(file,sha256);};
  for(const entry of Object.values(prior.receipts)) historic(entry);
  historic(prior.webJar);
  io.ref('scripts/select-r70-web-build.mjs',prior.references['scripts/select-r70-web-build.mjs']);
  const history=original(io,historic(prior.inherited.backup),cur);
  same(prior.workerBinding,history.workerBinding,'Inherited Worker');
  same(prior.receipts.worker,history.old.receipts.worker,'Worker origin');
  const latest=io.read(prior.receipts.build.file);
  same(latest.webJar,{path:prior.webJar.file,sha256:pointer.sha256},'R70 web build');
  return {...history,latest,prior,inherited:{pointer,pointerSha256:POINTER_HASH,index:io.ref(INDEX),receipt:index.report,rerun:false}};
}

function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
const FRONTEND_CHANGES=['components/AlphaMaskOverlay.vue','components/PhotoCanvas.vue','domain/alpha-inspection.ts','domain/brush.ts'].map(p=>'frontend/src/'+p);
export function scope(base,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend and fixtures');
  const changed=keys({...base.frontendInputs,...cur.frontend}).filter(p=>base.frontendInputs[p]!==cur.frontend[p]);
  same(changed,FRONTEND_CHANGES,'R71 frontend scope');
  for (const p of changed) check(Object.hasOwn(cur.frontend,p),'Deleted '+p);
  return changed;
}

// Both archives are hash-pinned. Compare uncompressed non-web entries, including
// dependencies. Only the embedded isolated POM may differ, checked against source.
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

export function build(io,b,cur,{base,old,latest,prior}) {
  const d=b.runDir,src=d+'/source/';passed(b,prior.finishedAt);
  flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  backendEvidence(b,base,old.receipts.build);
  same(b.scope,'Frontend regression + fresh isolated web JAR; backend tests inherited with exact source/test/migration/POM hashes','Build scope');
  io.snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen inputs');
  same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  const changed=scope(latest,b,cur),pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'Isolated POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==latest.webJar.sha256,'Reused R70 JAR');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256),assets=subset(b.inputs,src+STATIC,true);
  staticFiles(jar,assets);
  check(assets['index.html']!==latest.inputs[latest.runDir+'/source/'+STATIC+'index.html'],'Unchanged R70 web entry');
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
  check(frontendTests>=previous.frontendTests+8 && t.startTime>=Date.parse(b.startedAt) && t.startTime<=Date.parse(b.finishedAt),'Reduced or stale frontend run');
  return {frontendTests,eyeTests,skinTests,selectionTests,backendTests:b.totals.tests,backendRerun:false,backendEvidence:old.receipts.build,
    identicalBackendEntries:keys(entries).length,changed};
}

// Pin the supplemental workflow and its outputs. This older runner has no
// embedded snapshot hash. Compare its copy to the verified local runner.
export function creative(io,r,b,cur,buildRef) {
  const d=r.runDir;
  io.ref(d+'/report.json','bf8177aae14c41cb8cb82b4a924f03fa4c81fca40d0fa45f94c1d9ac2093364d');
  passed(r,b.finishedAt);
  same(r.build,{report:buildRef.file,sha256:buildRef.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Creative build');
  io.snapshot('scripts/verify-r43-creative-workspace-live.mjs',d+'/runner.mjs');
  same(r.workerSources,cur.worker,'Creative Worker');same(r.workerBytecodeAfter,cur.bytecode,'Creative bytecode');
  flags(r,'workerSourcesUnchanged workerBytecodeUnchanged');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  same(r.pageErrors,[],'Creative errors');same(r.lifecycle.filter(e=>e.event==='stopped').map(e=>e.remaining),[[],[]],'Creative cleanup');
  check(r.scenario==='portrait-cheek' && r.checks.length===8 && r.checks.every(c=>c.passed===true),'Creative checks');
  const [,layout,ui,filter,repair,text,save,legacy]=r.checks.map(c=>c.result);
  same(layout.cases,r.layoutCases,'Creative layout');flags(layout,'noDraftFromNavigation');flags(ui,'keyboard longPanel focus');
  const sizes=new Map();
  for(const c of layout.cases) {
    flags(c,'passed');const key=`${c.width}x${c.height}`;
    if(!sizes.has(key)) sizes.set(key,new Set());sizes.get(key).add(c.tool);
  }
  check(sizes.size===5 && [...sizes.values()].every(s=>s.size===16),'Creative sizes');
  flags(filter.draft,'dirty');flags(text,'exactUndoRedo noImplicitSave sharedLocalAdjustments');
  same(repair.pixels,{dimensions:[3088,2316],changedPixels:2002,outsideChanges:0,otherVisibleFacesChanges:[0,0,0,0,0,0]},'Repair pixels');
  same(save.edited.revisionId,save.replay.revisionId,'Creative saved revision');same(save.changedRgbaComponents,0,'Creative replay');
  same(legacy.cases.map(c=>c.method),['TEXTURE_V1','BOUNDARY_V1'],'Creative legacy repair');
  for(const c of legacy.cases) flags(c,'unchangedOnOpen sharedDraft upgradeUndoRedo noImplicitSave');
  for(const e of [...r.sources,...r.screenshots,filter.filtered,repair.repaired,save.edited,save.replay]) io.ref(e.file,e.sha256);
  return {jarSha256:b.webJar.sha256,checks:r.checks.length,layouts:r.layoutCases.length,repair:repair.pixels,changedRgbaComponents:0};
}

function service(io,r,b,cur,runner,codes) {
  passed(r,b.finishedAt);
  io.snapshot('scripts/'+runner+'.mjs',r.runDir+'/runner.mjs');
  same(r.workerSources,cur.worker,'Worker sources');same(r.workerBytecodeAfter,cur.bytecode,'Worker bytecode');
  flags(r,'workerSourcesUnchanged workerBytecodeUnchanged');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  same(r.pageErrors,[],'Browser errors');
  const stops=r.lifecycle.filter(e=>e.event==='stopped');
  check(stops.length>=2 && stops.every(e=>e.remaining.length===0),'Service shutdown');
  same(r.checks.map(c=>c.name.split(' ')[0]),codes.split(' '),'Required checks');
  for (const c of r.checks) flags(c,'passed');
  for (const entry of r.screenshots) io.ref(entry.file,entry.sha256);
  return r.checks.map(c=>c.result);
}
export function alpha(io,r,b,cur,buildRef) {
  io.ref(r.runDir+'/report.json','22fa9f0feac5e105d586c88462094633342e2fa1f8645b222b47f33817f72c71');
  same(r.build,{report:buildRef.file,sha256:buildRef.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Alpha JAR');
  const [initial,neutral,fit,fine,undo,v,creative,layouts,replay]=service(io,r,b,cur,'verify-r71-alpha-inspection-ui','M01 M02 C01 C02 M03 V01 M04 M05 M06');
  flags(neutral,'noMutationRequests draftUnchanged');flags(undo,'restored savedRevisionUnchanged');
  flags(creative,'creativeSimple studioPreferenceRestored draftUnchanged');flags(v,'restored savedRevisionUnchanged');
  for(const t of [fit,fine]) {
    same(t.status,'passed','Alpha colours');flags(t,'draftUnchanged');
    same(t.views.map(x=>x.view),['on-white','on-gray','on-black'],'Alpha backgrounds');
    for(const x of t.views) check(x.partialPixels>0 && x.outsideWorkerIntervalComponents===0,'Alpha pixel mismatch');
    for(const [name,h] of Object.entries(t.inputs)) io.ref(r.runDir+'/'+name,h);
  }
  for(const x of [v.fitReading,fine.fineReading]) check(x.value>0 && x.value<255 && Math.abs(x.value*100/255-x.percent)<.26,'Coverage mismatch');
  same([v.initial,v.pending,v.added,v.erased],[0,'覆盖 50.0%',128,64],'Inverted editing');
  same([fine.pixelExact,layouts.states.length,replay.changedPixels,replay.restartChangedPixels],['true',6,0,0],'Viewport and replay');
  for(const entry of [replay.before,replay.after,replay.restarted]) {same(entry.revisionId,initial.savedRevision,'Saved version');io.ref(entry.file,entry.sha256);}
  for(const entry of r.inputs) io.ref(entry.file,entry.sha256);
  io.ref('scripts/verify-r57-inspection-pixels.py');
  return {checks:r.checks.length,visible:v,fine:fine.fineReading,restartChangedPixels:replay.restartChangedPixels};
}
export function replay(io,r,b,cur,buildRef) {
  io.ref(r.runDir+'/report.json','210ca74ba8936e2cc498c23d7dc1ef70b96d4c8173bbf87dbcb286fe0fb8de72');
  same(r.build,{report:buildRef.file,sha256:buildRef.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Replay JAR');
  const [initial,base,added,erased,pixels,fresh]=service(io,r,b,cur,'verify-r71-inverted-replay','M01 S01 S02 S03 S04 S05');
  for(const entry of [...r.inputs,initial.beforeExport,base,added,erased,fresh.replay]) io.ref(entry.file,entry.sha256);
  const ids=[initial.savedRevision,base.revisionId,added.revisionId,erased.revisionId];
  check(ids.every(Boolean) && new Set(ids).size===4,'Separate saved versions');
  same(base.strokes,[],'Inverted baseline');same(added.strokes,[erased.strokes[0]],'First stroke');
  same(erased.strokes.map(s=>[s.mode,s.opacity]),[['ERASE',.5],['ADD',.5]],'Stored brush direction');
  same(pixels.center,[0,128,64],'Exported alpha');
  const [up,down]=pixels.deltas;
  check(up.increased>0 && down.decreased>0,'Empty strokes');
  same([up.decreased,down.increased,up.outsideChanged,down.outsideChanged],[0,0,0,0],'Unexpected stroke changes');
  same([fresh.emptyDraft,fresh.replay.revisionId,fresh.center,fresh.changedPixels],[true,erased.revisionId,64,0],'Fresh browser replay');
  return {checks:r.checks.length,pixels,changedOnRestart:fresh.changedPixels};
}
export function batch(io,r,b,cur,buildRef) {
  io.ref(r.runDir+'/report.json','90dd84933dbe1bfef2f673f3c5d88999cc4b7ce7d2aa41ff3fad577f77061dfc');
  same([r.build.sourceReceipt,r.build.jar,r.build.sha256,r.build.actualJarSha256,r.build.selectorSha256],
    [buildRef.file,b.webJar.path,b.webJar.sha256,b.webJar.sha256,POINTER_HASH],'Batch JAR');
  same(r.dependencies[buildRef.file],buildRef.sha256,'Batch source');
  for(const [p,h] of Object.entries(r.dependencies)) io.ref(p,h);
  const [bad,group,missing,retry,cancel,recover,partial,again,final]=service(io,r,b,cur,'r71-batch-recheck','B01 B02 B03 B04 B05 B06 B07 B08 B09');
  flags(r,'gatewayPortReleased frontendSourcesUnchanged defaultUnchanged candidateUnchanged inputsUnchanged');
  same([bad.errorCode,group.ready,retry.unchangedSuccesses,again.unchangedSuccesses],['RAW_DECODE_FAILED',20,19,18],'Batch retry');
  same([cancel.lateCompletion,cancel.code,recover.stale,recover.code],[409,'CANCEL_REQUESTED',409,'STALE_ATTEMPT'],'Late results');
  same([recover.attempts.length,recover.published.length,partial.persistedPhotos,final.persistedPhotos,final.identicalZip],[2,1,20,20,true],'Batch recovery');
  same(r.inputs.length,20,'Batch inputs');
  for (const input of r.inputs) io.ref(input.file,input.sha256);
  for (const archive of [missing.partial,retry.archive,partial.archive,again.stable,final.restored]) io.ref(archive.file,archive.sha256);
  same(again.stable.sha256,final.restored.sha256,'Recovered ZIP hash');
  return {checks:r.checks.length,photos:group.ready,identicalZip:final.identicalZip,elapsedMs:recover.elapsedMs};
}
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
// The caller stages the JAR, backup and immutable receipt. The pointer is the commit point.
export function commit(store,previous,pointer,evidence) {
  store.verify(previous);
  store.replace(POINTER,pointer,previous);
  let created=false;
  try {
    store.verify(pointer);store.replace(OUT,evidence,null);created=true;
    store.verify(pointer);same(store.read(OUT),evidence,'Published evidence');
  } catch (error) {
    const errors=[error.message];
    try {store.replace(POINTER,previous,pointer);} catch (e) {errors.push('Pointer rollback: '+e.message);}
    if (created) try {store.remove(OUT,evidence);} catch (e) {errors.push('Evidence rollback: '+e.message);}
    throw new Error(errors.join('; '));
  }
}

function audit(opt) {
  const select=opt.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r71-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for (const p of locks) if (select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R71 evidence already exists');
    for (const p of locks) {
      if (!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r71-web-build.mjs');
    const browser=io.read('.run/r71-brush-results.json','50580f8aff59c4741d9f86a8adf90a4399d4017d2123a60d3e69e2770accb50f');
    same([browser.stats.expected,browser.stats.skipped,browser.stats.unexpected,browser.stats.flaky],[4,0,0,0],'Brush HTTP fixture');
    for (const p of ['r59-brush-path','r71-inverted-brush']) ref('frontend/tests/browser/'+p+'.spec.ts');
    const previous=raw(POINTER),cur=current(io),history=baseline(io,previous,cur);
    const receipts={worker:history.old.receipts.worker},docs={};
    for (const k of keys(paths)) {
      const r=docs[k]=io.read(opt[k]);receipts[k]={file:opt[k],sha256:refs[opt[k]]};
      same(r.runDir+'/report.json',opt[k],k+' path');
    }
    const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
    const fullweb=build(io,b,cur,history),{workerBinding}=history;
    const checks={fullweb,worker:{tests:workerBinding.tests,rerun:false,
      fullInventoryFrozenDuringSuite:workerBinding.fullInventoryFrozenDuringSuite,inheritedFixtures:workerBinding.inheritedFixtures},
      creative:creative(io,docs.creative,b,cur,receipts.build),
      replay:replay(io,docs.replay,b,cur,receipts.build),
      alpha:alpha(io,docs.alpha,b,cur,receipts.build),batch:batch(io,docs.batch,b,cur,receipts.build)};
    const dest=`releases/r71-web/${webJar.sha256}/${JAR}`;
    if (exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R71 evidence');
    const summary={status:'passed',mode:opt.mode,selected:select,...quality,webJar,checks,receipts};
    if (!select) return summary;
    fs.mkdirSync(local(run));fs.mkdirSync(path.dirname(local(dest)),{recursive:true});
    if (!exists(dest)) replace(dest,io.bytes(webJar.file,webJar.sha256),null);
    ref(dest,webJar.sha256);
    const backup=run+'/previous-web-build.json',output=run+'/report.json';replace(backup,previous,null);
    const inherited={...history.inherited,backup:ref(backup,POINTER_HASH)};
    const report=json({...summary,schemaVersion:1,runDir:run,startedAt,finishedAt:now(),references:refs,inherited,workerBinding,
      checks:Object.entries(checks).map(([name,result])=>({name,passed:true,result}))});
    replace(output,report,null);
    const evidence=json({schemaVersion:1,status:'passed',selected:true,...quality,report:ref(output,sha(report)),receipts,inherited});
    const pointer=json({version:1,databaseVersion:4,jar:dest,sha256:webJar.sha256,selectedAt:now(),sourceReceipt:output});
    try {commit({verify,replace,remove,read:raw},previous,pointer,evidence);}
    catch (e) {
      replace(output,json({...JSON.parse(report),status:'failed',selected:null,error:e.message}),report);throw e;
    }
    return {...summary,report:output};
  } finally {
    for (const [p,fd] of held.reverse()) try {fs.closeSync(fd);remove(p,token);}
    catch (e) {console.error('Check selector lock '+p,e.message);process.exitCode=1;}
  }
}
export function checkOnly(args) {const opt=options(args);check(opt.mode==='check-only','Read-only API');return audit(opt);}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {console.log(JSON.stringify(audit(options(process.argv.slice(2))),null,2));}
  catch (e) {console.error(e.message);process.exitCode=1;}
}
