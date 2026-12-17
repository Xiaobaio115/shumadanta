// Offline R72 selection. No search for runs. Only --select can create files.
// node scripts/select-r72-web-build.mjs --build=<report> --group=<report> --creative=<report> [--check-only | --select]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,staticFiles,passed,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys} from './select-r63-web-build.mjs';

import {backendEvidence} from './select-r66-web-build.mjs';
import {frontend} from './select-r68-web-build.mjs';

import {baseline as original} from './select-r71-web-build.mjs';


const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R71-EVIDENCE.json', OUT='verification/R72-EVIDENCE.json';
const POINTER_HASH='ed971a29622ecfa66107e873ac8ea3ca6358c5633dbf5122f6a9a010bee4fff5';
const INDEX_HASH='f3a87171fb99425eecb391079f616a9d9dc949e9a9fd730c8a14136251fb3701';
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const reportPath=prefix=>new RegExp(`^\\.run/${prefix}-${uuid}/report\\.json$`);
const paths={group:reportPath('r72-group-live'),build:reportPath('r43-reliability'),creative:reportPath('r43-creative-workspace-live')};

export function options(args) {
  const opt={};
  for (const arg of args) {
    if (arg==='--select'||arg==='--check-only') {check(!opt.mode,'Duplicate mode');opt.mode=arg.slice(2);continue;}
    const m=/^--(build|creative|group)=(.+)$/.exec(arg);
    check(m,'Unknown option '+arg);
    const key=m[1];
    check(!opt[key],'Duplicate option '+arg);opt[key]=m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  for (const [key,re] of Object.entries(paths)) check(re.test(opt[key]),'Expected --'+key+'=<project-relative report path>');
  check(new Set(keys(paths).map(k=>opt[k].toLowerCase())).size===3,'Three distinct receipts required');
  return {mode:'check-only',...opt};
}

// The previous release was a UI-only delta too. Verify the original full
// regression from the preserved R68 pointer, and the actual R71 UI separately.
export function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'Selected R71 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),prior=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R71 receipt');same(prior.runDir+'/report.json',pointer.sourceReceipt,'R71 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r71-web/${pointer.sha256}/${JAR}`,'R71 pointer');
  for (const r of [index,prior]) check(r.status==='passed' && r.selected===true && r.qualityComplete===false,'R71 selection');
  same(index.receipts,prior.receipts,'R71 receipts');same(index.inherited,prior.inherited,'R71 history');
  same(prior.webJar.sha256,pointer.sha256,'R71 JAR');io.ref(pointer.jar,pointer.sha256);
  const historic=({file,sha256})=>{same(prior.references[file],sha256,'R71 reference '+file);return io.bytes(file,sha256);};
  for(const entry of Object.values(prior.receipts)) historic(entry);
  historic(prior.webJar);
  io.ref('scripts/select-r71-web-build.mjs',prior.references['scripts/select-r71-web-build.mjs']);
  const history=original(io,historic(prior.inherited.backup),cur);
  same(prior.workerBinding,history.workerBinding,'Inherited Worker');
  same(prior.receipts.worker,history.old.receipts.worker,'Worker origin');
  const latest=io.read(prior.receipts.build.file);
  same(latest.webJar,{path:prior.webJar.file,sha256:pointer.sha256},'R71 web build');
  return {...history,latest,prior,inherited:{pointer,pointerSha256:POINTER_HASH,index:io.ref(INDEX),receipt:index.report,rerun:false}};
}

function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
const FRONTEND_CHANGES=['components/SharedFaceProtection.vue','domain/face-protection.ts','stores/face-detection.ts'].map(p=>'frontend/src/'+p);
export function scope(base,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend and fixtures');
  const changed=keys({...base.frontendInputs,...cur.frontend}).filter(p=>base.frontendInputs[p]!==cur.frontend[p]);
  same(changed,FRONTEND_CHANGES,'R72 frontend scope');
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
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==latest.webJar.sha256,'Reused R71 JAR');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256),assets=subset(b.inputs,src+STATIC,true);
  staticFiles(jar,assets);
  check(assets['index.html']!==latest.inputs[latest.runDir+'/source/'+STATIC+'index.html'],'Unchanged R71 web entry');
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
  check(skinTests>=13,'Missing R71 skin-region tests');
  const selectionTests=t.testResults.find(x=>path.basename(x.name)==='r71-visible-selection.test.ts')?.assertionResults.length;
  check(selectionTests>=8,'Missing R72 visible selection tests');
  const faceTests=t.testResults.find(x=>path.basename(x.name)==='r59-face-shared-protection.test.ts')?.assertionResults.length;
  check(faceTests>=16,'Missing R72 incremental face tests');
  check(frontendTests>=previous.frontendTests+8 && t.startTime>=Date.parse(b.startedAt) && t.startTime<=Date.parse(b.finishedAt),'Reduced or stale frontend run');
  return {frontendTests,eyeTests,skinTests,selectionTests,faceTests,backendTests:b.totals.tests,backendRerun:false,backendEvidence:old.receipts.build,
    identicalBackendEntries:keys(entries).length,changed};
}

// Pin the supplemental workflow and its outputs. This older runner has no
// embedded snapshot hash. Compare its copy to the verified local runner.
export function creative(io,r,b,cur,buildRef) {
  const d=r.runDir;
  io.ref(d+'/report.json','fef09244ff8b53763be013f4d4b9d17e77f196c257b71ecb42f44a27ca784865');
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
export function group(io,r,b,cur,buildRef) {
  io.ref(r.runDir+'/report.json','e468d50a5bebc2f1fd23a594a7d4538bfeef4422981f9d61e928fac458a5942e');
  same(r.build,{report:buildRef.file,sha256:buildRef.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Group JAR');
  const [detected,incremental,mutual,saved,fresh]=service(io,r,b,cur,'verify-r72-group-live','G01 G02 G03 G04 G05');
  for(const entry of [...r.inputs,saved.beforeExport,fresh.replay]) io.ref(entry.file,entry.sha256);
  same(detected.faces,6,'Detected faces');flags(incremental,'preserved');flags(mutual,'undo redo');
  same(incremental.flags,[false,true],'New receiver');same(mutual.flags,[true,true],'Mutual protection');
  same([saved.beforeExport.revisionId,fresh.replay.revisionId],[saved.savedRevision,saved.savedRevision],'Saved group');
  same([fresh.emptyDraft,saved.changedPixels,fresh.changedPixels],[true,0,0],'Group output');
  io.ref('verification/r72-group/comparisons.csv','bd42a6cdc6bd905d00f0a96517c3d4225fb033294809f0395f61741b308970e9');
  return {checks:r.checks.length,incremental,mutual,changedPixels:saved.changedPixels,replayChangedPixels:fresh.changedPixels};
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
  const locks=[59,60,61,63,66,67,68,69,70,71,72].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r72-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for (const p of locks) if (select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R72 evidence already exists');
    for (const p of locks) {
      if (!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r72-web-build.mjs');
    const browser=io.read('.run/r72-faces-fixture.json','0ec8633d6d6c8ebe25cc1c0b87b1b8c4fd2e6967298d488605cdca85593e66c9');
    same([browser.stats.expected,browser.stats.skipped,browser.stats.unexpected,browser.stats.flaky],[8,0,0,0],'Group HTTP fixture');
    for (const p of ['r59-face-shared-protection','r72-incremental-faces']) ref('frontend/tests/browser/'+p+'.spec.ts');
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
      group:group(io,docs.group,b,cur,receipts.build)};
    const dest=`releases/r72-web/${webJar.sha256}/${JAR}`;
    if (exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R72 evidence');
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
