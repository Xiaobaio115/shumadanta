// R82 uses the existing atomic, rollback-capable web selector and full-suite readers.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,staticFiles,services} from './select-r63-web-build.mjs';
import {frontend} from './select-r68-web-build.mjs';
import {backendEvidence} from './select-r66-web-build.mjs';
import {first} from './select-r76-web-build.mjs';
import {options} from './select-r79-web-build.mjs';
import {inflateRawSync} from 'node:zlib';
import {commit as previousCommit} from './select-r81-web-build.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R81-EVIDENCE.json',OUT='verification/R82-EVIDENCE.json';
const POINTER_HASH='4208f765a7ef8041dc5553f88a5217de795e8b36738c5a05ab3005912a33cd57';
const INDEX_HASH='15addb29ca6eef8c0c991c2b81631a6ff6fee6fe3c07c105f9a29d5ec7a0b0c5';
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
const pins={
  "build": {
    "file": ".run/r43-reliability-807335f3-7c75-4e0a-be03-9b4b34078c11/report.json",
    "sha256": "024996a8a141cf163aef828b7b0da4c874d2bf98456677de2b94c0ce20547bc0"
  },
  "first": {
    "file": ".run/r75-first-use-d01f64ed-0a97-46d9-99fc-72356b049bbc/report.json",
    "sha256": "447fa5d35a25d56dc2c2151bebfcfbf4edfa05e052af8b2b3bd3b52ff641195e"
  },
  "coffee": {
    "file": ".run/r82-rim-0b9b4df6-de11-4d4b-a5ef-5bee79ee158d/report.json",
    "sha256": "9a738a5b2a3378f7ef50871ca53686d1a29bba2f90e5a800336b4aaf8a4ff0c1"
  },
  "pixels": {
    "file": ".run/r82-rim-0b9b4df6-de11-4d4b-a5ef-5bee79ee158d/pixels.json",
    "sha256": "6b4ba35d1cc251f15a5be9bccb6a2ea01816864fa74bb89d6c23a0dca9f3fea8"
  }
};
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


export function validateCoffee(r,pixels,build) {
  passed(r,build.finishedAt);
  same(r.build,{report:pins.build.file,sha256:pins.build.sha256,jar:build.webJar.path,jarSha256:build.webJar.sha256},'R82 web build');
  flags(r,'workerSourcesUnchanged workerBytecodeUnchanged selectedBuildUnchanged portReleased');
  flags(r.protectedUnchanged,'data backend/target frontend/dist');
  same(r.lifecycle.filter(e=>e.event==='stopped').map(e=>e.remaining),[[],[]],'Isolated services');
  same(r.checks.map(c=>c.name.slice(0,3)),['C01','C02','C03','C04','R01','R02','R03'],'Ordered checks');
  const rows=results(r,r.checks.map(c=>c.name));
  flags(rows[1],'pendingStrokeCancelled sharedDraft easyProfessionalControlsHidden');
  same(rows[3].mask.holes.length,4,'Hole count');
  const {initial,corrected,indices}=rows[4];flags(rows[4],'escape keyboardReplay oneUndo');
  same(indices,[5,6,7],'Adjusted points');same(initial,{...rows[3].mask,feather:.0025},'Original geometry');
  same(initial,{...corrected,points:initial.points},'Preserve holes and feather');
  same(initial.points.length,corrected.points.length,'Ring length');
  same(initial.points.flatMap((p,i)=>JSON.stringify(p)===JSON.stringify(corrected.points[i])?[]:[i]),indices,'Only local edits');
  for(const i of [5,6]) same(rows[i].comparison.changedPixels,0,'Replay');
  same(rows[5].restored.revisionId,rows[6].after.revisionId,'Restart revision');
  same([pixels.status,pixels.report,pixels.qualityComplete,pixels.independentRatings],['passed',pins.coffee.sha256,false,0],'Pixel report');
  same([pixels.holesPreserved,pixels.otherRgbChanges,pixels.changedOutsideArea],[4,0,0],'Local edits');
  same(pixels.insideMinAlpha,[255,255],'Interior sample');same(pixels.probe,[73,215,76,236],'Wood sample');
  check(pixels.meanAlpha[1]<pixels.meanAlpha[0] && pixels.meanAlpha[0]===162.25,'Background coverage');
  for(const k of ['black','white'])check(pixels.composites[k].maxReferenceError<=1,'Composites');
  return {checks:7,images:5,holes:4,restartChanges:0,meanAlpha:pixels.meanAlpha};
}
function review(io,previous,receipts) {
  same(sha(previous),POINTER_HASH,'R81 pointer');
  const idx=io.read(INDEX,INDEX_HASH),old=io.read(idx.report.file,idx.report.sha256),pointer=JSON.parse(previous);
  same(pointer.sourceReceipt,idx.report.file,'R81 audit');io.ref(pointer.jar,pointer.sha256);
  const read=e=>io.read(e.file,e.sha256),base=read(idx.receipts.build),b=read(receipts.build),cur=current(io),d=b.runDir,src=d+'/source/';
  same(base.webJar.sha256,pointer.sha256,'Baseline build');same(idx.receipts,old.receipts,'R81 receipts');
  passed(b,old.finishedAt);flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  const full=io.read(base.backendTestEvidence.report,base.backendTestEvidence.sha256);
  const fullRef={file:base.backendTestEvidence.report,sha256:base.backendTestEvidence.sha256};
  backendEvidence(base,full,fullRef);backendEvidence(b,full,fullRef);same(frozen(full),cur.frozen,'R80 full backend');same(base.totals.tests,1510,'Backend suite');
  io.snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen build');same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  same(frozen(b),cur.frozen,'Backend inputs');same(frozen(base),cur.frozen,'R81 backend');same(b.frontendInputs,cur.frontend,'Frontend inputs');
  same(keys(cur.frontend),[...keys(base.frontendInputs),'frontend/src/domain/local-edge.ts'].sort(),'Frontend inventory');
  const changed=keys(cur.frontend).filter(k=>cur.frontend[k]!==base.frontendInputs[k]);
  same(changed,['frontend/src/components/PhotoCanvas.vue','frontend/src/components/PolygonSelectionOverlay.vue','frontend/src/domain/local-edge.ts','frontend/src/domain/smart-selection.ts'],'Frontend changes');
  const pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR path');const jar=io.bytes(b.webJar.path,b.webJar.sha256);
  staticFiles(jar,subset(b.inputs,src+STATIC,true));
  same(backendEntries(jar,b.inputs[src+'backend/pom.xml']),backendEntries(io.bytes(base.webJar.path,base.webJar.sha256),base.inputs[pom]),'Backend JAR entries');
  const log=io.bytes(d+'/maven.log').toString();check(log.includes('BUILD SUCCESS')&&log.includes('Tests are skipped.'),'Package log');
  for(const name of ['frontend-tests','frontend-build','typecheck'])io.ref(d+'/'+name+'.log');
  const t=io.read(d+'/frontend-tests.json'),frontendTests=frontend(io,t);
  same(t.testResults.find(s=>path.basename(s.name)==='r81-lasso-radius.test.ts')?.assertionResults.length,8,'Radius tests');
  same(t.testResults.find(s=>path.basename(s.name)==='r82-local-edge.test.ts')?.assertionResults.length,11,'Edge tests');
  same(frontendTests,2575,'Frontend tests');
  same(cur.runtime,old.workerBinding.runtimeFileHashes,'Worker runtime');same(cur.tests,old.workerBinding.testFileHashes,'Worker tests');
  const workerBinding={...old.workerBinding,rerun:false,fullInventoryFrozenDuringSuite:false};read(workerBinding.receipt);same(workerBinding.tests,3041,'Worker count');
  const r=read(receipts.coffee),pixels=read(receipts.pixels),coffee=validateCoffee(r,pixels,b);
  same(cur.worker,r.workerSources,'Live Worker');same(cur.bytecode,r.workerBytecodeAfter,'Worker cache');
  for(const f of ['scripts/verify-r82-rim.mjs','scripts/verify-r82-rim-pixels.py','scripts/verify-r80-coffee-background.py',path.posix.dirname(idx.receipts.coffee.file)+'/runner.mjs',r.runDir+'/runner.mjs'])io.ref(f);
  same(r.reference,idx.receipts.coffee,'R81 reference');io.ref('verification/R82-RIM.png',pixels.sheet);io.ref(r.reference.file,r.reference.sha256);
  for(const e of [r.fixture,r.fixture.frozen,...r.screenshots]) io.ref(e.file,e.sha256);
  const fix=r.checks[3].result;io.ref(fix.requestFile,fix.requestSha256);
  for(const c of r.checks.slice(4))for(const e of c.result.file?[c.result]:Object.values(c.result).filter(v=>v?.file)){
    io.ref(e.file,e.sha256);if(e.recipe)io.ref(e.recipe,e.recipeSha256);
  }
  const checks={fullweb:{frontendTests,changed,backendTests:1510,backendRerun:false},worker:{tests:3041,rerun:false},coffee,first:first(io,read(receipts.first),b,cur,receipts.build)};
  return {checks,webJar:io.ref(b.webJar.path,b.webJar.sha256),receipts,workerBinding,inherited:{index:io.ref(INDEX,INDEX_HASH),report:idx.report}};
}
export function commit(store,previous,pointer,evidence) {
  const target=p=>{same(p,INDEX,'Evidence destination');return OUT;};
  previousCommit({verify:v=>store.verify(v),read:p=>store.read(target(p)),
    replace:(p,...args)=>store.replace(p===POINTER?p:target(p),...args),
    remove:(p,v)=>store.remove(target(p),v)},previous,pointer,evidence);
}
function audit(o) {
  const select=o.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r82-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for(const p of locks) if(select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R82 evidence already exists');
    for(const p of locks) {
      if(!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r82-web-build.mjs');
    const previous=raw(POINTER);
    const {checks,webJar,receipts,workerBinding,inherited:history}=review(io,previous,pins);
    const dest=`releases/r82-web/${webJar.sha256}/${JAR}`;
    if(exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R82 evidence');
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

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {const result=audit(options(process.argv.slice(2)));console.log(JSON.stringify({status:result.status,selected:result.selected,report:result.report,checks:keys(result.checks),webJar:result.webJar}));}
  catch(e) {console.error(e.stack);process.exitCode=1;}
}

