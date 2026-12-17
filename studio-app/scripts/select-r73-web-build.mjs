// Offline R73 selection. No search for runs. Only --select can create files.
// node scripts/select-r73-web-build.mjs --build=<report> --group=<report> --creative=<report> [--check-only | --select]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,staticFiles,passed,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys} from './select-r63-web-build.mjs';

import {backendEvidence} from './select-r66-web-build.mjs';
import {frontend} from './select-r68-web-build.mjs';

import {baseline as original} from './select-r72-web-build.mjs';


const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R72-EVIDENCE.json', OUT='verification/R73-EVIDENCE.json';
const POINTER_HASH='14d6c9a4fda9009140d68550cef4ab13651ebfe102cd37430865737a9ed33143';
const INDEX_HASH='476b8ab0e40cb5b691a548c551c20cffbae94a059553e8616ef954b8328d6b21';
// Refuse incomplete pins before opening any selector lock or staging any files.
const PINS=Object.freeze({
  supplement:'08bf53dfaaebfb136ad23ac743e692d5aca1a450d2a54eeff549eba514f6bb40',
  review:'bc3c49f1125a3cfc6618e3299971a171fdfb043a849fb54e10b99fcd1b068619',
  reviewRunner:'4f73ad7cd1a89422933afde17675ce8bc3ba0c898105c5988fd2b378315823c0',
  build:'509e55bdc91b62f7170e6db32268e714544f7a3a21c7bc0f72a156140791de94',
  creative:'94a0c46ea77306ac0277dbf5b139c18268af883db51ec04fb84ae461b29b1ddb',
  group:'ee6849b43550c0dc1354838463d9156fe3df5e35ebef4dba6a04c3b599907af8',
  browser:'15aadd36cd6105fb8fa2e34972dc9d53de68cd658379e42a725834002c05e1af',
  spec:'001f858321e30106ae607b9481b4116fcec86bf9c1360757939cb473dce7e561',
});
const FIXTURE='.run/r73-geometry-fixture.json';
const SPEC='frontend/tests/browser/r73-repair-geometry.spec.ts';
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
// regression from the preserved R68 pointer, and the actual R72 UI separately.
export function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'Selected R72 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),prior=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R72 receipt');same(prior.runDir+'/report.json',pointer.sourceReceipt,'R72 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r72-web/${pointer.sha256}/${JAR}`,'R72 pointer');
  for (const r of [index,prior]) check(r.status==='passed' && r.selected===true && r.qualityComplete===false,'R72 selection');
  same(index.receipts,prior.receipts,'R72 receipts');same(index.inherited,prior.inherited,'R72 history');
  same(prior.webJar.sha256,pointer.sha256,'R72 JAR');io.ref(pointer.jar,pointer.sha256);
  const historic=({file,sha256})=>{same(prior.references[file],sha256,'R72 reference '+file);return io.bytes(file,sha256);};
  for(const entry of Object.values(prior.receipts)) historic(entry);
  historic(prior.webJar);
  for (const name of ['select-r72-web-build','verify-r43-reliability','verify-r43-creative-workspace-live','verify-r72-group-live']) {
    const file=`scripts/${name}.mjs`;
    io.ref(file,prior.references[file]);
  }
  const history=original(io,historic(prior.inherited.backup),cur);
  same(prior.workerBinding,history.workerBinding,'Inherited Worker');
  same(prior.receipts.worker,history.old.receipts.worker,'Worker origin');
  const latest=io.read(prior.receipts.build.file);
  same(latest.webJar,{path:prior.webJar.file,sha256:pointer.sha256},'R72 web build');
  return {...history,latest,prior,inherited:{pointer,pointerSha256:POINTER_HASH,index:io.ref(INDEX),receipt:index.report,rerun:false}};
}

function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
const FRONTEND_CHANGES=['frontend/src/components/PhotoCanvas.vue'];
export function scope(base,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend and fixtures');
  const changed=keys({...base.frontendInputs,...cur.frontend}).filter(p=>base.frontendInputs[p]!==cur.frontend[p]);
  same(changed,FRONTEND_CHANGES,'R73 frontend scope');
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
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==latest.webJar.sha256,'Reused R72 JAR');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256),assets=subset(b.inputs,src+STATIC,true);
  staticFiles(jar,assets);
  check(assets['index.html']!==latest.inputs[latest.runDir+'/source/'+STATIC+'index.html'],'Unchanged R72 web entry');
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
  check(faceTests>=16,'Missing R72 incremental face tests');
  check(frontendTests>=2516 && frontendTests>=previous.frontendTests && t.startTime>=Date.parse(b.startedAt) && t.startTime<=Date.parse(b.finishedAt),'Reduced or stale frontend run');
  return {frontendTests,eyeTests,skinTests,selectionTests,faceTests,backendTests:b.totals.tests,backendRerun:false,backendEvidence:old.receipts.build,
    identicalBackendEntries:keys(entries).length,changed};
}

// Pin the supplemental workflow and its outputs. This older runner has no
// embedded snapshot hash. Compare its copy to the verified local runner.
export function creative(io,r,b,cur,buildRef) {
  const d=r.runDir;
  io.ref(d+'/report.json',PINS.creative);
  passed(r,b.finishedAt);
  same(r.build,{report:buildRef.file,sha256:buildRef.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Creative build');
  io.snapshot('scripts/verify-r43-creative-workspace-live.mjs',d+'/runner.mjs');
  same(r.workerSources,cur.worker,'Creative Worker');same(r.workerBytecodeAfter,cur.bytecode,'Creative bytecode');
  flags(r,'workerSourcesUnchanged workerBytecodeUnchanged');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  same(r.pageErrors,[],'Creative errors');same(r.lifecycle.filter(e=>e.event==='stopped').map(e=>e.remaining),[[],[]],'Creative cleanup');
  check(r.scenario==='portrait-cheek' && r.checks.length===8 && r.checks.every(c=>c.passed===true),'Creative checks');
  const [,layout,ui,filter,repair,text,save,legacy]=r.checks.map(c=>c.result);
  same(r.repairMethods,{boundary:'BOUNDARY_V2',texture:'TEXTURE_V2'},'Creative --portrait --repair-v2');
  same(repair.layer.params.method,'BOUNDARY_V2','Creative portrait repair');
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
  io.ref(r.runDir+'/report.json',PINS.group);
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
// Playwright's expected total can include expected failures. Check every attempt
// and bind the geometry cases even when the run also includes companion specs.
export function geometry(io) {
  const browser=io.read(FIXTURE,PINS.browser),spec=io.ref(SPEC,PINS.spec);
  const {expected,skipped,unexpected,flaky}=browser.stats;
  check(Number.isSafeInteger(expected) && expected>=28,'R73 geometry and companion fixtures need at least 28 passes');
  same([skipped,unexpected,flaky],[0,0,0],'R73 geometry skips/failures/flaky');
  same(browser.errors,[],'R73 geometry runner errors');
  let passedTests=0,geometryTests=0;
  const cases=new Set();
  function visit(suite) {
    for (const entry of suite.specs) {
      const file=entry.file.replaceAll('\\','/');
      const target=file===path.basename(SPEC) || file===SPEC;
      check(entry.ok===true && entry.tests.length>0,'Playwright spec '+entry.title);
      for (const test of entry.tests) {
        same([test.expectedStatus,test.status,test.results.length],['passed','expected',1],'Playwright test '+entry.title);
        const [attempt]=test.results;
        same([attempt.status,attempt.retry,attempt.errors],['passed',0,[]],'Playwright attempt '+entry.title);
        passedTests++;
        if (target) {geometryTests++;cases.add(entry.title);}
      }
    }
    for (const child of suite.suites??[]) visit(child);
  }
  for (const suite of browser.suites) visit(suite);
  same(passedTests,expected,'Playwright pass count');
  check(cases.size>=6,'Missing R73 geometry cases from '+SPEC);
  return {fixture:io.ref(FIXTURE,PINS.browser),spec,passedTests,geometryTests,skipped,unexpected,flaky};
}

// One index covers all live suites, including creative and group. Never sum
// these totals with the focused checks that inspect the same reports below.
function supplement(io,b,buildRef) {
  const file='verification/R73-CHECKS.json',index=io.read(file,PINS.supplement);
  same(index.build,buildRef,'Supplement build');same(index.jar,b.webJar,'Supplement JAR');
  same([index.qualityComplete,index.visualAcceptance,index.independentHumanReceipts],[false,'REQUIRES_REVIEW',0],'Review status');
  const expected='creative group reverse batch alpha inspection access sr raw culling eye hair fine glass skin'.split(' ');
  same(keys(index.receipts),expected.sort(),'Service suites');
  const reports=new Set();let serviceChecks=0,browserChecks=0;
  for (const [name,entry] of Object.entries(index.receipts)) {
    const r=io.read(entry.file,entry.sha256);passed(r,b.finishedAt);
    same(entry.file,r.runDir+'/report.json',name+' path');reports.add(entry.file);
    same(entry.runner.file,r.runDir+'/runner.mjs',name+' runner path');io.ref(entry.runner.file,entry.runner.sha256);
    same([r.build.report??r.build.sourceReceipt,r.build.jar,r.build.jarSha256??r.build.sha256],
      [buildRef.file,b.webJar.path,b.webJar.sha256],name+' build');
    same(r.pageErrors,[],name+' page errors');flags(r,'workerSourcesUnchanged');
    if (name!=='reverse') same(r.protectedUnchanged,{data:true,'backend/target':true,'frontend/dist':true},name+' isolation');
    check(r.checks.length===entry.checks && r.checks.length>0 && r.checks.every(c=>c.passed===true),name+' checks');
    check(r.lifecycle.at(-1)?.event==='stopped' && r.lifecycle.filter(e=>e.event==='stopped').every(e=>e.remaining.length===0),name+' shutdown');
    serviceChecks+=entry.checks;
  }
  same([reports.size,serviceChecks,index.serviceChecks],[15,106,106],'Live suite totals');
  for (const [name,entry] of Object.entries(index.browser)) {
    const {errors,stats}=io.read(name,entry.sha256);
    same([errors,stats.expected,stats.skipped,stats.unexpected,stats.flaky],[[],entry.tests,0,0,0],name+' browser results');
    browserChecks+=entry.tests;
  }
  same([keys(index.browser).length,browserChecks,keys(index.images).length],[2,41,20],'Browser and image totals');
  for (const files of [index.images,index.browserSources]) for (const [name,digest] of Object.entries(files)) io.ref(name,digest);
  return {index:io.ref(file,PINS.supplement),services:reports.size,serviceChecks,browserChecks,
    review:io.ref('verification/R73-REVIEW.html',PINS.review),reviewRunner:io.ref('scripts/verify-r73-review.mjs',PINS.reviewRunner)};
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
  const missing=keys(PINS).filter(k=>!/^[0-9a-f]{64}$/.test(PINS[k]));
  check(!missing.length,'Missing R73 SHA-256 pins: '+missing.join(', '));
  const select=opt.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r73-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for (const p of locks) if (select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R73 evidence already exists');
    for (const p of locks) {
      if (!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r73-web-build.mjs');
    const browser=geometry(io);
    const previous=raw(POINTER),cur=current(io),history=baseline(io,previous,cur);
    const receipts={worker:history.old.receipts.worker},docs={};
    for (const k of keys(paths)) {
      const r=docs[k]=io.read(opt[k],PINS[k]);receipts[k]={file:opt[k],sha256:refs[opt[k]]};
      same(r.runDir+'/report.json',opt[k],k+' path');
    }
    const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
    const fullweb=build(io,b,cur,history),{workerBinding}=history;
    const checks={fullweb,geometry:browser,supplement:supplement(io,b,receipts.build),worker:{tests:workerBinding.tests,rerun:false,
      fullInventoryFrozenDuringSuite:workerBinding.fullInventoryFrozenDuringSuite,inheritedFixtures:workerBinding.inheritedFixtures},
      creative:creative(io,docs.creative,b,cur,receipts.build),
      group:group(io,docs.group,b,cur,receipts.build)};
    const dest=`releases/r73-web/${webJar.sha256}/${JAR}`;
    if (exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R73 evidence');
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
    const evidence=json({schemaVersion:1,status:'passed',selected:true,...quality,report:ref(output,sha(report)),supplemental:checks.supplement.index,receipts,inherited});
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
