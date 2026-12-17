// Offline R68 selection. No search for runs. Only --select can create files.
// node scripts/select-r68-web-build.mjs --build=<report> --worker=<report> --live=<report> [--check-only | --select]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {atomicReplace,junit} from './select-r61-web-build.mjs';
import {files,current,staticFiles,services,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,list} from './select-r63-web-build.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R67-EVIDENCE.json', OUT='verification/R68-EVIDENCE.json';
const POINTER_HASH='378696d407c97a2191bf5901f3071f407e2d7d21e850a1403d13143b3682dcc7';
const INDEX_HASH='743c0433dc35caa63aab310901e7d34f9bcde790f9d3735676c438224342223b';
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const paths={
  build:new RegExp(`^\\.run/r43-reliability-${uuid}/report\\.json$`),
  worker:/^(?:\.run|verification)\/(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_-]+\.json$/,
  live:new RegExp(`^\\.run/r68-detail-live-${uuid}/report\\.json$`)
};
export const REQUIRED_CHECKS=['frozen-inputs','actual-worker-import','studio-detail','creative-simple',
  'same-jar-restart-replay','bounded-real-worker-scope','cleanup-and-preservation'];

export function options(args) {
  const opt={};
  for (const arg of args) {
    if (arg==='--select'||arg==='--check-only') {check(!opt.mode,'Duplicate mode');opt.mode=arg.slice(2);continue;}
    const m=/^--(build|worker|live|workflow)=(.+)$/.exec(arg);
    check(m,'Unknown option '+arg);
    const key=m[1]==='workflow'?'live':m[1];
    check(!opt[key],'Duplicate option '+arg);opt[key]=m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  for (const [key,re] of Object.entries(paths)) check(re.test(opt[key]),'Expected --'+key+'=<project-relative report path>');
  check(new Set(keys(paths).map(k=>opt[k].toLowerCase())).size===3,'Three distinct receipts required');
  return {mode:'check-only',...opt};
}

export function baseline(io,previous) {
  same(sha(previous),POINTER_HASH,'Selected R67 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),old=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R67 receipt');same(old.runDir+'/report.json',pointer.sourceReceipt,'R67 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r67-web/${pointer.sha256}/${JAR}`,'R67 pointer');
  for (const r of [index,old]) check(r.status==='passed' && r.selected===true && r.qualityComplete===false,'R67 selection');
  same(index.receipts,old.receipts,'R67 receipts');same(old.webJar.sha256,pointer.sha256,'R67 JAR');io.ref(pointer.jar,pointer.sha256);
  const historical=({file,sha256})=>{same(old.references[file],sha256,'R67 reference '+file);return io.ref(file,sha256);};
  for (const entry of Object.values(old.receipts)) historical(entry);
  historical(old.inherited.backup);
  const base=io.read(old.receipts.build.file);
  same(base.webJar,{path:old.webJar.file,sha256:pointer.sha256},'R67 original JAR');historical(old.webJar);
  return {old,base,inherited:{pointer,pointerSha256:POINTER_HASH,index:io.ref(INDEX),receipt:index.report,rerun:false}};
}

function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
export function scope(base,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend and fixtures');
  const old={...base.frontendInputs,...frozen(base)},next={...cur.frontend,...cur.frozen};
  const changed=[...new Set([...keys(old),...keys(next)])].filter(k=>old[k]!==next[k]).sort();
  for (const name of ['Catalog','Jobs']) check(changed.includes('backend/src/main/java/cn/digitaltart/studio/'+name+'.java'),'Missing R68 '+name);
  check(changed.some(k=>k.startsWith('frontend/src/')),'No frontend change from R67');
  return changed;
}

export function regression(io,b,full) {
  const d=b.runDir;
  check(!b.backendTestEvidence && b.exitStatus===0,'Fresh backend required');same(b.inheritedTests,[],'Inherited tests');
  const command=JSON.parse(JSON.stringify(full.command).replaceAll(path.basename(full.runDir),path.basename(d)));
  same(b.command,command,'Unfiltered offline Maven package');
  const suites=io.inventory(d+'/reports',p=>/\/TEST-[^/]+\.xml$/.test(p));
  same(b.suites.map(s=>s.file).sort(),keys(suites),'JUnit set');
  const totals={tests:0,failures:0,errors:0,skipped:0},counts=new Map();
  for (const s of b.suites) {
    same(s.file,d+'/reports/TEST-'+s.name+'.xml','Suite path');
    const text=io.bytes(s.file,s.sha256).toString(),t=junit(text);
    same(text.match(/<testsuite\b[^>]*?\bname="([^"]+)"/)?.[1],s.name,'Suite name');counts.set(s.name,t.tests);
    for (const k of keys(t)) {same(s[k],t[k],'JUnit '+k);totals[k]+=t[k];}
  }
  for (const s of full.suites) check(counts.get(s.name)>=s.tests,'Reduced suite '+s.name);
  check(counts.get('cn.digitaltart.studio.R68DetailRegionTest')>=10,'Missing R68 detail tests');
  same(b.totals,totals,'Backend totals');
  const log=io.bytes(d+'/maven.log').toString();
  check(log.includes('BUILD SUCCESS') && log.includes(`Tests run: ${totals.tests}, Failures: 0, Errors: 0, Skipped: 0`) && !log.includes('Tests are skipped.'),'Maven log');
  const evidence=io.inventory(d+'/evidence');same(list(b.evidence,'Build evidence').map(e=>e.file).sort(),keys(evidence),'Build evidence set');
  for (const e of b.evidence) same(e.sha256,evidence[e.file],'Build evidence');
  for (const name of ['frontend-build','typecheck','frontend-tests']) io.ref(d+'/'+name+'.log');
  return {frontendTests:frontend(io,io.read(d+'/frontend-tests.json')),backendTests:totals.tests,backendRerun:true};
}

export function frontend(io,t) {
  const tests=io.inventory('frontend/tests',p=>p.endsWith('.test.ts'));
  check(Object.hasOwn(tests,'frontend/tests/detail-region.test.ts'),'Missing detail-region tests');
  same(t.testResults.map(s=>path.relative(io.local('frontend/tests'),s.name).replaceAll('\\','/')).sort(),keys(subset(tests,'frontend/tests/',true)),'Frontend test files');
  check(t.success===true && t.numTotalTests>=2431 && t.numTotalTests===t.numPassedTests &&
    ['numFailedTests','numPendingTests','numTodoTests','numFailedTestSuites','numPendingTestSuites'].every(k=>t[k]===0),'Frontend totals');
  const expected={'parametric-geometry':61,'r35-face-guard':22,'r37-geometry-order-store':12,'r41-face-provenance':17,
    'r43-face-calibration':18,'r49-neighbor-mesh-guard':13,'r67-face-landmarks':11,'detail-region':6};
  for (const [name,n] of Object.entries(expected)) check(t.testResults.find(s=>path.basename(s.name)===name+'.test.ts')?.assertionResults.length>=n,'Reduced frontend suite '+name);
  let count=0;
  for (const s of list(t.testResults,'Frontend suites')) {
    same(s.status,'passed','Frontend suite');
    for (const a of list(s.assertionResults,'Frontend assertions')) {same(a.status,'passed','Frontend case');count++;}
  }
  same(count,t.numTotalTests,'Frontend count');return count;
}

export function build(io,b,cur,{base,old}) {
  passed(b,old.finishedAt);flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  const d=b.runDir,src=d+'/source/',runner='scripts/verify-r43-reliability.mjs';
  io.ref(runner,old.references[runner]);io.snapshot(runner,d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen inputs');same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  const changed=scope(base,b,cur),pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'Isolated POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==base.webJar.sha256,'Reused R67 JAR');
  staticFiles(io.bytes(b.webJar.path,b.webJar.sha256),subset(b.inputs,src+STATIC,true));
  return {...regression(io,b,base),changed};
}


// Direct suite receipts bind log and XML. R61-style manifests bind the pre-suite
// changes against the archived R67 inventory, with the coverage recorded explicitly.
export function worker(io,w,cur,receipt,old) {
  const dir=path.posix.dirname(receipt.file),prior=old.workerBinding;
  const direct=Object.hasOwn(w,'runtimeFileHashes');
  const {errors,...status}=w;
  if (errors!==undefined) same(errors,0,'Worker errors');
  if (!direct && !Object.hasOwn(status,'status')) status.status='passed';
  passed(status,old.finishedAt);same(w.exitCode,0,'Worker exit');
  if (w.runDir!==undefined) same(w.runDir,dir,'Worker directory');
  const binding={receipt,rerun:true,runtimeFileHashes:cur.runtime,testFileHashes:cur.tests,
    gaps:[],missing:[],changed:[],fullInventoryFrozenDuringSuite:direct};
  let xml=dir+'/worker-full.xml',log=dir+'/worker-full.log';
  if (direct) {
    flags(w,'runtimeFilesUnchanged testFilesUnchanged');
    same(w.runtimeFileHashes,cur.runtime,'Worker runtime, models and requirements');
    const tests={...w.testFileHashes};
    // R44 inventories only *.py. Only these two immutable R67 fixtures can be supplied separately.
    if (/^\.run\/r44-worker-/.test(dir)) {
      for (const name of ['r43-chroma-replay','r61-clarity-replay']) {
        const file='worker/tests/fixtures/'+name+'.json';
        if (Object.hasOwn(tests,file)) continue;
        tests[file]=prior.testFileHashes[file];
        (binding.inheritedFixtures??={})[file]=tests[file];binding.fullInventoryFrozenDuringSuite=false;
      }
    }
    same(tests,cur.tests,'Worker tests and fixtures');
    const evidence=keys(w.evidenceHashes);
    for (const p of evidence) {
      same(path.posix.dirname(p),dir,'Worker evidence directory');io.ref(p,w.evidenceHashes[p]);
    }
    const xmls=evidence.filter(p=>p.endsWith('.xml')),logs=evidence.filter(p=>p.endsWith('.log'));
    check(xmls.length===1 && logs.length===1,'Missing or ambiguous Worker XML/log');
    [xml]=xmls;[log]=logs;
  } else {
    same(w.sourceManifest,'source-manifest.json','Worker manifest');same(w.sourceChangesDuringSuite,[],'Worker changes');
    const manifest=dir+'/'+w.sourceManifest,delta=io.read(manifest),changed={};
    check(Date.parse(old.finishedAt)<=Date.parse(delta.capturedAt) && Date.parse(delta.capturedAt)<=Date.parse(w.startedAt),'Worker capture time');
    for (const e of list(delta.files,'Worker manifest files')) {
      check(!Object.hasOwn(changed,e.path) && (Object.hasOwn(cur.runtime,e.path)||Object.hasOwn(cur.tests,e.path)),'Unexpected Worker file '+e.path);
      changed[e.path]=e.sha256;
    }
    same({...prior.runtimeFileHashes,...prior.testFileHashes,...changed},{...cur.runtime,...cur.tests},'R67 + Worker manifest');
    binding.delta=io.ref(manifest);binding.baseline=prior.receipt;
  }
  if (!direct || w.command!==undefined) {
    const cmd=list(w.command,'Worker command');
    check(cmd.includes('pytest') && cmd.some(a=>/^(?:worker[\\/])?tests[\\/]?$/.test(a)) &&
      !cmd.some((a,i)=>a.includes('::') || (/^(?:-k|-m|--ignore|--deselect|--collect-only|--last-failed|--lf|--stepwise)/.test(a) &&
        !(a==='-m' && cmd[i+1]==='pytest'))),'Unfiltered Worker suite required');
  }
  const text=io.bytes(xml).toString(),totals=junit(text);
  for (const [key,value] of Object.entries(totals)) if (direct || Object.hasOwn(w,key)) same(w[key],value,'Worker '+key);
  check(totals.tests>prior.tests && Object.hasOwn(cur.tests,'worker/tests/test_r68_detail_region.py'),'Missing R68 Worker coverage');
  const classes=[...text.matchAll(/<testcase\b[^>]*?\bclassname="([^"]+)"/g)].map(m=>m[1].replace(/^(?:worker\.)?tests\./,''));
  same(classes.length,totals.tests,'Worker class names');
  for (const file of keys(cur.tests).filter(p=>/\/(test_[^/]+|[^/]+_test)\.py$/.test(p))) {
    const module=file.slice('worker/tests/'.length,-3).replaceAll('/','.');
    check(classes.some(c=>c===module || c.startsWith(module+'.')),'Worker XML omits '+file);
  }
  const last=io.bytes(log).toString().replace(/\u001b\[[0-9;]*m/g,'').trim().split(/\r?\n/).at(-1).replace(/^=+\s*|\s*=+$/g,'');
  check(new RegExp(`^${totals.tests} passed(?:, \\d+ warnings?)? in \\d+(?:\\.\\d+)?s(?: \\([^\\r\\n]*\\))?$`).test(last),'Worker pytest summary');
  return {...binding,tests:totals.tests,xml:io.ref(xml),log:io.ref(log)};
}

export function live(io,r,b,cur,receipt) {
  passed(r,b.finishedAt);
  same(r.build,{report:receipt.file,sha256:receipt.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Live build and JAR');
  same(r.schemaVersion,1,'Live schema');same(r.requiredChecks,REQUIRED_CHECKS,'Live contract');
  const [frozen,ingest,,,restart,scope,stop]=results(r,REQUIRED_CHECKS),d=r.runDir;
  check(Array.isArray(r.comparisons) && r.comparisons.length>=4 && r.comparisons.every(c=>c?.differentPixels===0),'Expected at least four comparisons, all pixel-identical');
  same(r.runner.file,'scripts/verify-r68-detail-ui.mjs','Live runner');
  io.ref(r.runner.file,r.runner.sha256);io.ref(d+'/runner.mjs',r.runner.sha256);
  same(r.buildInputs,b.inputs,'Live build inputs');same(r.sourceInputs,{...cur.frontend,...cur.backend},'Live sources');
  same(r.productInputs,cur.product,'Live product inputs');
  same(r.backendSourceBindings.map(e=>[e.current,e.frozen,e.sha256]).sort(),
    Object.entries(cur.backend).map(([p,h])=>[p,b.runDir+'/source/'+p,h]).sort(),'Backend source bindings');
  same(r.workerInputs,cur.runtime,'Live Worker runtime');same(r.workerSources,cur.worker,'Live Worker sources');
  same(r.workerBytecodeBefore,cur.bytecode,'Worker bytecode before');same(r.workerBytecodeAfter,cur.bytecode,'Worker bytecode after');
  same(r.modelHashes,subset(cur.models,'worker/models/',true),'Live models');
  const env=r.workerRuntime;
  check(env.python==='.venv/Scripts/python.exe' && env.cwd==='worker' && env.module==='studio_worker' && env.bytecodeDisabled===true,'Worker environment');
  io.ref(env.python,env.pythonSha256);
  flags(r,'sourceInputsUnchanged productSourcesUnchanged buildInputsUnchanged workerSourcesUnchanged workerInputsUnchanged workerBytecodeUnchanged modelHashesUnchanged workerRuntimeUnchanged inputSampleUnchanged jarUnchanged buildReportUnchanged runnerUnchanged');
  same(r.protectedBefore,cur.protected,'Live protected baseline');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  flags(r.isolation,'headless windowsHide noRecursiveRunDiscovery');flags(r.browser,'headless windowsHide');same(r.isolation.data,d+'/data','Live isolation');
  services(io,r,false);
  same(stop,{serviceGenerations:2,serviceRemaining:0,browserRemaining:0,protectedUnchanged:r.protectedUnchanged,sourceAndWorkerUnchanged:true},'Live cleanup');
  same(restart.sameJarSha256,b.webJar.sha256,'Restart JAR');same(restart.restarts,1,'Restarts');flags(restart,'decodedRgbaEqual');
  flags(scope,'noHttpMocks originalUnchanged');same(scope.modes,2,'Live modes');same(scope.restarts,1,'Live restart count');same(scope.records,r.records.length,'Live record count');
  same(r.sources.length,1,'Live sample count');const sample=r.sources[0];
  same(sample.manifest,'verification/r25-samples/manifest.json','Sample manifest');
  const item=io.read(sample.manifest,sample.manifestSha256).samples.find(s=>s.filename==='closed-eyes-event.jpg' && s.status==='downloaded');
  check(item && item.localPath===sample.file && item.sha256===sample.sha256,'Licensed live sample');io.ref(sample.file,sample.sha256);
  same(frozen,{jarSha256:b.webJar.sha256,sourceFiles:keys(r.sourceInputs).length,workerFiles:keys(r.workerSources).length,inputSha256:sample.sha256},'Live frozen inputs');
  const original=r.originalBefore;
  check(original.file===d+'/data/'+original.storage_key && original.storage_key.startsWith('originals/') &&
    original.sha256===sample.sha256 && io.bytes(original.file,sample.sha256).length===original.byte_size,'Live original');
  const cpu=(attempts,id)=>list(attempts,'Missing attempts').some(a=>a.job_id===id && a.state==='SUCCEEDED' && a.worker_id?.startsWith('cpu-'));
  check(ingest.photoId && ingest.projectId && ingest.source.originalSha256===sample.sha256 &&
    list(ingest.ingestJobs,'Ingest jobs').every((id,i)=>cpu(ingest.attempts[i],id)),'CPU import');
  const files=new Set(),generations=new Set();
  for (const a of list(r.records,'Live records')) {
    check(a.jobId && a.photoId===ingest.photoId && cpu(a.attempts,a.jobId) && a.request.recipe.source.originalSha256===sample.sha256 &&
      a.artifact.sha256===a.sha256,'CPU artifact');generations.add(a.generation);
  }
  same(generations,new Set([1,2]),'Live artifacts before and after restart');
  for (const a of [...r.records,...list(r.screenshots,'Live screenshots')]) {
    check(path.posix.dirname(a.file)===d && !files.has(a.file) && /\.(png|jpg)$/.test(a.file),'Live image '+a.file);
    files.add(a.file);io.ref(a.file,a.sha256);
  }
  return {jarSha256:b.webJar.sha256,checks:REQUIRED_CHECKS.length,comparisons:r.comparisons.length,differentPixels:0,records:r.records.length};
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
  const locks=[59,60,61,63,66,67,68].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r68-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for (const p of locks) if (select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R68 evidence already exists');
    for (const p of locks) {
      if (!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    for (const n of [61,63,68]) ref(`scripts/select-r${n}-web-build.mjs`);
    const previous=raw(POINTER),history=baseline(io,previous),cur=current(io);
    const receipts={},docs={};
    for (const k of keys(paths)) {
      const r=docs[k]=io.read(opt[k]);receipts[k]={file:opt[k],sha256:refs[opt[k]]};
      if (k!=='worker') same(r.runDir+'/report.json',opt[k],k+' path');
    }
    const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
    const fullweb=build(io,b,cur,history),workerBinding=worker(io,docs.worker,cur,receipts.worker,history.old);
    const checks={fullweb,worker:{tests:workerBinding.tests,rerun:true,
      fullInventoryFrozenDuringSuite:workerBinding.fullInventoryFrozenDuringSuite,inheritedFixtures:workerBinding.inheritedFixtures},
      live:live(io,docs.live,b,cur,receipts.build)};
    const dest=`releases/r68-web/${webJar.sha256}/${JAR}`;
    if (exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R68 evidence');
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
