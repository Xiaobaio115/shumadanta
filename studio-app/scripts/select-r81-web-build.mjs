// R81 uses the existing atomic, rollback-capable web selector and full-suite readers.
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
import {commit as previousCommit} from './select-r80-web-build.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R80-EVIDENCE.json',OUT='verification/R81-EVIDENCE.json';
const POINTER_HASH='3f3189d2cf0729ab1e175ab0d72b0561ada978e6322ebcd3c87722269f3ee8b6';
const INDEX_HASH='db443c1756dc540d7162d132ffe9d80dcaaf820cf8b4573c231228ca5441c2e7';
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
const pins={
  "build": {
    "file": ".run/r43-reliability-fff8b646-639e-4a13-b00e-70ed454e2ee0/report.json",
    "sha256": "7efd26a48af49c76e504851afc58840c486f4601ac2027574b7d434355be7c7a"
  },
  "first": {
    "file": ".run/r75-first-use-59a81803-569f-4325-951f-a0c6a606cb14/report.json",
    "sha256": "c3c78e6ba7fd4806b1339760125d0b346d1f4f419efa0522dce1835e29e788bb"
  },
  "coffee": {
    "file": ".run/r81-coffee-background-afcf204a-c2bc-451b-aba4-83d15e00408c/report.json",
    "sha256": "fca4084d4efc6c5c8031e25e1281ca3e53f5e82483f984a43133c211183d1786"
  },
  "pixels": {
    "file": ".run/r81-coffee-background-afcf204a-c2bc-451b-aba4-83d15e00408c/pixels.json",
    "sha256": "caf06648c161339faaab5f6faece14dc0322130791d4fa994428faf94175654c"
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
  same(r.build,{report:pins.build.file,sha256:pins.build.sha256,jar:build.webJar.path,jarSha256:build.webJar.sha256},'R81 web build');
  flags(r,'workerSourcesUnchanged workerBytecodeUnchanged selectedBuildUnchanged portReleased');
  flags(r.protectedUnchanged,'data backend/target frontend/dist');
  same(r.lifecycle.filter(e=>e.event==='stopped').map(e=>e.remaining),[[],[]],'Isolated services');
  same(r.checks.map(c=>c.name.slice(0,3)),['C01','C02','C03','C04','B01','B02','B03','B04','B05'],'Ordered checks');
  const rows=results(r,r.checks.map(c=>c.name));
  flags(rows[1],'pendingStrokeCancelled sharedDraft easyProfessionalControlsHidden');
  same(rows[3].mask.holes.length,4,'Hole count');same(rows[7].results,[0,2,1],'Radius shortcuts');
  for(const i of [5,6,7,8]) same(rows[i].comparison.changedPixels,0,'Replay');
  same(rows[7].restored.revisionId,rows[8].after.revisionId,'Restart revision');
  same([pixels.status,pixels.report,pixels.qualityComplete,pixels.independentRatings],['passed',pins.coffee.sha256,false,0],'Pixel report');
  same(keys(pixels.files).length,11,'Export count');
  for (const k of ['transparent','sharp','soft','restore','one-pixel','one-restored','restart']) same(pixels.files[k].alphaMismatch,0,'Alpha');
  for (const k of ['white','black','one-white','one-black']) check(pixels.files[k].maxDifference<=1,'Composite');
  same([pixels.files.transparent.partial,pixels.files['one-pixel'].partial,pixels.files.sharp.partial],[44017,7290,810],'Partial coverage');
  same(keys(pixels.holes).length,4,'Hole checks');
  return {checks:9,images:11,holes:4,restartChanges:0};
}
function review(io,previous,receipts) {
  same(sha(previous),POINTER_HASH,'R80 pointer');
  const idx=io.read(INDEX,INDEX_HASH),old=io.read(idx.report.file,idx.report.sha256),pointer=JSON.parse(previous);
  same(pointer.sourceReceipt,idx.report.file,'R80 audit');io.ref(pointer.jar,pointer.sha256);
  const read=e=>io.read(e.file,e.sha256),base=read(idx.receipts.build),b=read(receipts.build),cur=current(io),d=b.runDir,src=d+'/source/';
  same(base.webJar.sha256,pointer.sha256,'Baseline build');same(idx.receipts,old.receipts,'R80 receipts');
  passed(b,old.finishedAt);flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  backendEvidence(b,base,idx.receipts.build);same(base.totals.tests,1510,'Backend suite');
  io.snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen build');same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  same(frozen(b),cur.frozen,'Backend inputs');same(frozen(base),cur.frozen,'R80 backend');same(b.frontendInputs,cur.frontend,'Frontend inputs');
  same(keys(cur.frontend),keys(base.frontendInputs),'Frontend inventory');
  const changed=keys(cur.frontend).filter(k=>cur.frontend[k]!==base.frontendInputs[k]);
  same(changed,['frontend/src/components/MaskControls.vue','frontend/src/stores/masks.ts','frontend/src/style.css'],'Frontend changes');
  const pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR path');const jar=io.bytes(b.webJar.path,b.webJar.sha256);
  staticFiles(jar,subset(b.inputs,src+STATIC,true));
  same(backendEntries(jar,b.inputs[src+'backend/pom.xml']),backendEntries(io.bytes(base.webJar.path,base.webJar.sha256),base.inputs[pom]),'Backend JAR entries');
  const log=io.bytes(d+'/maven.log').toString();check(log.includes('BUILD SUCCESS')&&log.includes('Tests are skipped.'),'Package log');
  for(const name of ['frontend-tests','frontend-build','typecheck'])io.ref(d+'/'+name+'.log');
  const t=io.read(d+'/frontend-tests.json'),frontendTests=frontend(io,t);
  same(t.testResults.find(s=>path.basename(s.name)==='r81-lasso-radius.test.ts')?.assertionResults.length,8,'Radius tests');
  same(frontendTests,2564,'Frontend tests');
  same(cur.runtime,old.workerBinding.runtimeFileHashes,'Worker runtime');same(cur.tests,old.workerBinding.testFileHashes,'Worker tests');
  const workerBinding={...old.workerBinding,rerun:false,fullInventoryFrozenDuringSuite:false};read(workerBinding.receipt);same(workerBinding.tests,3041,'Worker count');
  const r=read(receipts.coffee),pixels=read(receipts.pixels),coffee=validateCoffee(r,pixels,b);
  same(cur.worker,r.workerSources,'Live Worker');same(cur.bytecode,r.workerBytecodeAfter,'Worker cache');
  for(const f of ['scripts/verify-r81-coffee-background.mjs','scripts/verify-r81-coffee-pixels.py','scripts/verify-r80-coffee-background.py','scripts/verify-r52-coffee-stroke-ui.mjs',r.runDir+'/runner.mjs'])io.ref(f);
  io.ref('verification/R81-COFFEE.png',pixels.sheet);io.ref(r.reference.file,r.reference.sha256);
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
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r81-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for(const p of locks) if(select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R81 evidence already exists');
    for(const p of locks) {
      if(!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r81-web-build.mjs');
    const previous=raw(POINTER);
    const {checks,webJar,receipts,workerBinding,inherited:history}=review(io,previous,pins);
    const dest=`releases/r81-web/${webJar.sha256}/${JAR}`;
    if(exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R81 evidence');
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

