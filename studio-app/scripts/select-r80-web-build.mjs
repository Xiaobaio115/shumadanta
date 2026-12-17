// R80 uses the existing atomic, rollback-capable web selector and full-suite readers.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,staticFiles,services} from './select-r63-web-build.mjs';
import {regression,worker} from './select-r68-web-build.mjs';
import {commit as previousCommit,options} from './select-r79-web-build.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R79-EVIDENCE.json',OUT='verification/R80-EVIDENCE.json';
const POINTER_HASH='f99cd45ee87aced5504791289b3dc6859a5b8bec063ab1fc0b92c1a50676e974';
const INDEX_HASH='c64e524154bb4bac7a5b421d5cf61b453bddbac382e29cd59ca0f90b5e0d05f7';
const quality={qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW'};
const pins={
  build:{file:'.run/r43-reliability-a91db0a4-17a7-42da-bbf2-d48441c7abc0/report.json',sha256:'f3b1406625674a2ebd92e077633314219c21ce8ba43d3309da0701b0908ae060'},
  worker:{file:'.run/r44-worker-4014cb6a-a8ff-4f3e-92d0-dd313a75f0a8/report.json',sha256:'f9c2b481cd15efb26111fdb2dddb022f2bbb94e6f4fa85ac828bef8cedcc1daf'},
  live:{file:'.run/r68-detail-sr-def9917e-67cc-43e7-b8e8-79c6a1591b27/report.json',sha256:'8d82a3f0f84b002476aabd031818977866f169623cb3dda1876eb7b4367c937a'},
  portrait:{file:'verification/R80-SR-DETAIL.json',sha256:'e43bee27095f0499bf06a76e6d9d5ff0fe8def5925f11ca92aa0b05188a1e915'}
};

export function verifyPortrait(io, sample) {
  same(sample.model,'fsrcnn-x2-v1','Model');
  same([sample.qualityComplete,sample.visualAcceptance],[false,'REQUIRES_REVIEW'],'Review status');
  io.ref(sample.source,sample.sha256);
  for(const [file,hash] of Object.entries(sample.files)) io.ref(file,hash);
  io.ref('worker/models/FSRCNN_x2.pb',sample.modelSha256);
  same(sample.policy,'opaque-model-translucent-premultiplied-linear-light-v2','Alpha policy');
  same(sample.full.shape,[2050,2050,4],'Control PNG');
  same(sample.full.tiles,25,'Full grid');
  same(sample.samples.map(s=>s.label),['temple','collar','cheek'],'Subject checks');
  for (const s of sample.samples) {
    same([s.region.width,s.region.height,s.region.fullWidth,s.region.fullHeight],[256,256,2050,2050],'Sample grid');
    check(s.changedPixels===0 && s.translucent>0 && s.tiles>=1 && s.tiles<=4,'Detail mismatch');
    check(s.renderMs.length===3 && s.renderMs.every(v=>Number.isFinite(v)&&v>0),'Measurements');
    same(s.medianRenderMs,[...s.renderMs].sort((a,b)=>a-b)[1],'Median');
  }
  return {previews:9,changedPixels:0,fullTiles:25};
}

export function verifyWeb(io,r,b,cur,receipt) {
  passed(r,b.finishedAt);
  same(r.build,{report:receipt.file,sha256:receipt.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Web build');
  const names=['frozen-inputs','actual-worker-import','studio-detail','creative-simple','same-jar-restart-replay','bounded-real-worker-scope','cleanup-and-preservation'];
  const [,,studio,easy,restart,scope,stop]=results(r,names);
  same(r.requiredChecks,names,'Workflow contract');
  same(r.pageErrors,[],'Page errors');
  same(r.productInputs,cur.product,'Product sources');
  same(r.workerSources,cur.worker,'Worker files');
  same(r.modelHashes,subset(cur.models,'worker/models/',true),'Models');
  same(r.isolation.data,r.runDir+'/data','Isolated storage');
  same(r.sources.length,1,'Sample count');
  const sample=r.sources[0];
  io.ref(sample.sourceFile,sample.sourceSha256);io.ref(sample.manifest,sample.manifestSha256);
  io.ref(sample.file,sample.sha256);io.ref(r.originalBefore.file,sample.sha256);
  same(r.runner.file,'scripts/verify-r68-detail-sr.mjs','Web test');
  io.ref(r.runDir+'/runner.mjs',r.runner.sha256);
  for (const e of [r.runner,...r.records,...r.screenshots]) io.ref(e.file,e.sha256);
  same(r.sourceInputs,{...cur.frontend,...cur.backend},'Web sources');
  same(r.buildInputs,b.inputs,'Frozen web sources');
  same(r.workerInputs,cur.runtime,'Worker runtime');
  same(r.protectedBefore,cur.protected,'Protected files');
  flags(r,'sourceInputsUnchanged productSourcesUnchanged buildInputsUnchanged workerSourcesUnchanged workerInputsUnchanged workerBytecodeUnchanged modelHashesUnchanged workerRuntimeUnchanged inputSampleUnchanged jarUnchanged buildReportUnchanged runnerUnchanged');
  flags(r.protectedUnchanged,'data backend/target frontend/dist');
  flags(r.isolation,'headless windowsHide noRecursiveRunDiscovery');
  flags(r.browser,'headless windowsHide');
  services(io,r,false);
  const artifacts=new Set(r.records.map(a=>a.file));
  same([r.records.length,artifacts.size,scope.records,scope.saves],[13,13,13,2],'Artifacts');
  for(const a of r.records) {
    same(a.artifact.sha256,a.sha256,'Artifact hash');
    same(a.request.recipe.source.originalSha256,sample.sha256,'Artifact source');
    check(a.attempts.some(t=>t.job_id===a.jobId && t.state==='SUCCEEDED' && t.worker_id.startsWith('cpu-')),'CPU job');
  }
  same(r.comparisons.map(c=>c.part),['bypass','center','moved','corner','cheek','restart-center'].map(n=>`${r.runDir}/${n}.png`),'Compared regions');
  check(r.comparisons.every(c=>c.differentPixels===0 && c.pixels===65536 && artifacts.has(c.full) && artifacts.has(c.part)),'Full-frame vs detail');
  check(studio.compared===5 && studio.changed>0 && studio.cacheRestored,'Studio detail');
  flags(easy,'advancedToolsHidden sharedSettings');
  flags(restart,'decodedRgbaEqual');same(restart.sameJarSha256,b.webJar.sha256,'Restart');
  flags(scope,'noHttpMocks originalUnchanged');
  same([scope.modes,scope.restarts,scope.uiExports,stop.browserRemaining,stop.serviceRemaining],[2,1,2,0,0],'Workflow');
  return {checks:names.length,comparisons:r.comparisons.length,restarts:1};
}

function review(io,previous,receipts) {
  same(sha(previous),POINTER_HASH,'R79 pointer');
  const index=io.read(INDEX,INDEX_HASH),old=io.read(index.report.file,index.report.sha256);
  const prior=JSON.parse(previous);
  io.ref(prior.jar,prior.sha256);same(prior.sourceReceipt,index.report.file,'R79 audit');
  const read=e=>io.read(e.file,e.sha256);
  const b=read(receipts.build),cur=current(io),base=read(index.receipts.build);
  let full=base;
  while(full.backendTestEvidence) full=io.read(full.backendTestEvidence.report,full.backendTestEvidence.sha256);
  passed(b,old.finishedAt);flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  const src=b.runDir+'/source/';
  io.snapshot('scripts/verify-r43-reliability.mjs',b.runDir+'/verify-r43-reliability.snapshot.mjs');
  same(b.frontendInputs,cur.frontend,'Frontend');same(cur.frontend,base.frontendInputs,'R79 frontend');
  same(b.inputs,io.inventory(b.runDir+'/source'),'Build inputs');
  same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Build protected files');
  const frozen=subset(b.inputs,src,true);
  delete frozen['backend/pom.xml'];
  same(Object.fromEntries(Object.entries(frozen).filter(([p])=>!p.startsWith(STATIC))),cur.frozen,'Backend inputs');
  const pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,b.runDir),'POM');
  same(b.webJar.path,b.runDir+'/build/'+JAR,'JAR location');
  staticFiles(io.bytes(b.webJar.path,b.webJar.sha256),subset(b.inputs,src+STATIC,true));
  const fullweb=regression(io,b,full);
  check(b.suites.some(s=>s.name.endsWith('.R80SrPreviewTest') && s.tests===2),'Preview restoration coverage');
  const workerBinding=worker(io,read(receipts.worker),cur,receipts.worker,old);
  check(workerBinding.tests>=3041,'SR detail coverage');
  const checks={fullweb,worker:{rerun:true,tests:workerBinding.tests},portrait:verifyPortrait(io,read(receipts.portrait)),live:verifyWeb(io,read(receipts.live),b,cur,receipts.build)};
  return {checks,webJar:io.ref(b.webJar.path,b.webJar.sha256),receipts,workerBinding,inherited:{index:io.ref(INDEX,INDEX_HASH),report:index.report}};
}

export function commit(store,previous,pointer,evidence) {
  const target=p=>{same(p,INDEX,'Evidence destination');return OUT;};
  previousCommit({verify:v=>store.verify(v),read:p=>store.read(target(p)),
    replace:(p,...args)=>store.replace(p===POINTER?p:target(p),...args),
    remove:(p,v)=>store.remove(target(p),v)},previous,pointer,evidence);
}
function audit(o) {
  const select=o.mode==='select',refs={},io=files(fs.realpathSync(root),refs),{local,raw,ref}=io;
  const locks=[59,60,61,63,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r80-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for(const p of locks) if(select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R80 evidence already exists');
    for(const p of locks) {
      if(!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r80-web-build.mjs');
    const previous=raw(POINTER);
    const {checks,webJar,receipts,workerBinding,inherited:history}=review(io,previous,pins);
    const dest=`releases/r80-web/${webJar.sha256}/${JAR}`;
    if(exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R80 evidence');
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

