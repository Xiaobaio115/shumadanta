// Offline R63 selector. R61's delta branch reads previous.worker.receipt (R60),
// whereas the selected R61 report stores workerBinding. Never invoke R61 --select
// or synthesize a previous pointer to make that branch work.
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash, randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {inflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {atomicReplace, junit, REQUIRED_CHECKS} from './select-r61-web-build.mjs';

const POINTER = 'releases/current-web-build.json';
const INDEX = 'verification/R61-EVIDENCE.json';
const EVIDENCE = 'verification/R63-EVIDENCE.json';
const JAR = 'studio-backend-0.1.0.jar';
const PLAN = 'verification/r63-hair/strokes.json';
const PROTOCOL = 'verification/r43-hair-guides/protocol.json';
const ORIGINAL = 'verification/r34-edge/original-decoded.png';
const STATIC = 'backend/src/main/resources/static/';
const WORKER = 'verification/r61-clarity-worker-integration/';
const ANCHORS = {
  plan:'7c7a67a834655c6a70f7825b2375400c1a16fec69181446e6633c46524e5c1d6',
  index:'e3d40e71918aa4014d056d4d405880c770971ca5d8fc09e9d9c3e47f7dc5bbdb',
  protocol:'2732bab1c12c162a522d0140d6da3ce02833e3d31bc469a475ade3aea9f0ec3a',
  original:'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6',
};
const sha = b => createHash('sha256').update(b).digest('hex');
const json = v => Buffer.from(JSON.stringify(v,null,2)+'\n');
const now = () => new Date().toISOString();
function check(ok,label) { if (!ok) throw new Error(label); }
const same = (a,b,label) => check(equal(a,b),label+' mismatch');
const positive = n => Number.isSafeInteger(n) && n>0;
const list = (v,label) => { check(Array.isArray(v) && v.length,label); return v; };
const keys = x => Object.keys(x).sort();
const subset = (m,prefix,strip=false) => Object.fromEntries(Object.entries(m).filter(([p])=>p.startsWith(prefix)).map(([p,h])=>[strip?p.slice(prefix.length):p,h]));
const flags = (o,names) => { for (const k of names.split(' ')) check(o[k]===true,'Missing/false '+k); };
function clean(r) {
  for (const k of ['error','errors','pageErrors','serviceError','cleanupError','browserCleanupError','protectionError'])
    check(r[k]==null || equal(r[k],[]),'Unexpected '+k);
  check(r.qualityComplete!==true && r.hairQualityAccepted!==true,'Quality acceptance is out of scope');
}
function passed(r,after) {
  clean(r);
  check(r.status==='passed' && Date.parse(after)<=Date.parse(r.startedAt) && Date.parse(r.startedAt)<=Date.parse(r.finishedAt),'Incomplete or stale receipt');
}
function results(r,names) {
  same(r.pageErrors,[],'Page errors');
  same(r.checks.map(c=>c.name),names,'Required ordered checks');
  let last=Date.parse(r.startedAt);
  return r.checks.map(c=>{
    clean(c);
    check(c.passed===true && c.result && Date.parse(c.at)>=last && Date.parse(c.at)<=Date.parse(r.finishedAt),c.name);
    last=Date.parse(c.at);
    return c.result;
  });
}
function options(args) {
  const opt={};
  for (const arg of args) {
    if (['--select','--check-only'].includes(arg)) {
      check(!opt.mode,'Duplicate mode'); opt.mode=arg.slice(2); continue;
    }
    const m=/^--(build|workflow|hair)=(.+)$/.exec(arg);
    check(m && !opt[m[1]],'Unknown/duplicate argument '+arg);
    opt[m[1]]=m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  for (const [key,prefix] of Object.entries({build:'.run/r43-reliability-',workflow:'verification/r61-clarity-runtime/run-',hair:'.run/r63-hair-repair-ui-'})) {
    check(opt[key]?.startsWith(prefix) && /^[a-zA-Z0-9-]+\/report\.json$/.test(opt[key].slice(prefix.length)),'Expected --'+key+'='+prefix+'<id>/report.json');
  }
  return opt;
}

// Paths inside receipts are canonical project-relative names, never lookup hints.
function files(root,refs) {
  function local(p) {
    check(typeof p==='string' && p && !/[\\:\0]/.test(p),'Unsafe path '+p);
    let f=root;
    for (const part of p.split('/')) {
      check(part && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),'Unsafe path '+p);
      f=path.join(f,part);
      const s=fs.lstatSync(f,{throwIfNoEntry:false});
      check(!s || (!s.isSymbolicLink() && (s.isDirectory() || s.isFile())),'Linked/special path '+p);
    }
    return f;
  }
  const raw=p=>fs.readFileSync(local(p));
  function bytes(p,...expected) {
    const data=raw(p), h=sha(data);
    if (expected.length) same(h,expected[0],'Hash '+p);
    if (Object.hasOwn(refs,p)) same(h,refs[p],'Changed input '+p);
    refs[p]=h;
    return data;
  }
  const ref=(p,...expected)=>{bytes(p,...expected);return {file:p,sha256:refs[p]};};
  const read=(p,...expected)=>JSON.parse(bytes(p,...expected));
  const snapshot=(src,dest)=>ref(dest,ref(src).sha256);
  const trees=[];
  function inventory(dir,accept=()=>true,recursive=true) {
    const collect=()=>{
      const out=[];
      function walk(d) {
        check(d.toLowerCase()!=='.run','No run discovery');
        for (const e of fs.readdirSync(local(d),{withFileTypes:true})) {
          if (!recursive && e.isDirectory()) continue;
          const p=d+'/'+e.name;
          check(!e.isSymbolicLink() && e.name.toLowerCase()!=='.run','Linked/nested run '+p);
          if (e.isDirectory()) { if (recursive) walk(p); }
          else if (accept(p)) { check(e.isFile(),'Special file '+p);out.push(p); }
        }
      }
      if (!fs.existsSync(local(dir))) return null;
      walk(dir);return out.sort();
    };
    const paths=collect();
    trees.push(()=>same(collect(),paths,'File set '+dir));
    return Object.fromEntries((paths??[]).map(p=>[p,ref(p).sha256]));
  }
  function unchanged() {
    for (const verify of trees) verify();
    for (const [p,h] of Object.entries(refs)) same(sha(raw(p)),h,'Changed input '+p);
  }
  return {root,local,raw,bytes,ref,read,snapshot,inventory,unchanged};
}

function current({inventory,ref}) {
  const src=inventory('frontend/src'),backend=inventory('backend/src');
  const frontend={...src,...inventory('frontend/public'),...inventory('frontend/config'),...inventory('frontend/configs'),
    ...inventory('frontend',p=>/^frontend\/(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:pnpm-lock|yarn\.lock|bun\.lockb?)(?:\.yaml)?|index\.html|tsconfig.*\.json|.*\.config\.[^.]+|\.env(?:\..*)?|\.npmrc)$/.test(p),false)};
  check(keys(src).length && frontend['frontend/package.json'] && frontend['frontend/index.html'] && frontend['frontend/tsconfig.json'] && keys(frontend).some(p=>p.startsWith('frontend/vite.config.')),'Incomplete frontend');
  const cache=p=>p.includes('/__pycache__/') || /\.py[co]$/.test(p);
  const worker=inventory('worker/studio_worker',p=>!cache(p)),models=inventory('worker/models');
  return {frontend,backend,product:{...src,...backend},worker,models,bytecode:inventory('worker/studio_worker',cache),
    runtime:{...worker,...models,...inventory('worker',p=>/^worker\/requirements.*\.txt$/.test(p),false)},
    tests:inventory('worker/tests',p=>!cache(p)&&!p.includes('/.pytest_cache/')),
    frozen:{...backend,...inventory('database/migrations'),...inventory('contracts/fixtures'),'backend/pom.original.xml':ref('backend/pom.xml').sha256},
    protected:Object.fromEntries(['backend/target','frontend/dist','data'].map(d=>[d,inventory(d)]))};
}

function inherit(io,report,previousBytes,cur,anchors) {
  const {read,ref,bytes}=io, previous=JSON.parse(previousBytes);
  const index=read(INDEX,anchors.index), old=read(index.report.file,index.report.sha256);
  for (const r of [index,old]) check(r.selected===true && r.status==='passed' && r.qualityComplete===false,'R61 selection');
  same(index.receipts,old.receipts,'R61 receipts');
  check(previous.version===1 && previous.databaseVersion===4 && previous.sourceReceipt===index.report.file &&
    old.runDir+'/report.json'===previous.sourceReceipt && previous.sha256===old.webJar.sha256 &&
    previous.jar===`releases/r61-web/${previous.sha256}/${JAR}`,'Expected current R61 pointer');
  ref(previous.jar,previous.sha256);
  const historical=({file,sha256})=>{same(sha256,old.references[file],'R61 reference '+file);return read(file,sha256);};
  const build=historical(index.receipts.build), w=historical(index.receipts.worker), binding=old.workerBinding;
  same(build.webJar,{path:old.webJar.file,sha256:previous.sha256},'R61 build');
  same(index.receipts.worker.file,WORKER+'worker-full-result.json','Worker report');
  clean(w);same(w.sourceChangesDuringSuite,[],'Worker changes');
  check(w.exitCode===0 && w.sourceManifest==='source-manifest.json' && w.command.includes('pytest') && w.command.includes('worker/tests') &&
    Date.parse(w.startedAt)<=Date.parse(w.finishedAt) && Date.parse(w.finishedAt)<=Date.parse(old.finishedAt),'Worker completion');
  for (const k of ['gaps','missing','changed']) same(binding[k],[],'R61 Worker '+k);
  same(binding.runtimeFileHashes,cur.runtime,'R61 Worker runtime');same(binding.testFileHashes,cur.tests,'R61 Worker tests');
  const baseline=historical(binding.baseline),delta=historical(binding.delta),fixture=binding.historicalFixture;
  check(baseline.status==='passed' && binding.delta.file===WORKER+w.sourceManifest && Date.parse(delta.capturedAt)<=Date.parse(w.startedAt),'Worker baseline/delta');
  const merged={...baseline.runtimeFileHashes,...baseline.testFileHashes};
  for (const e of list(delta.files,'Worker delta')) merged[e.path]=e.sha256;
  if (fixture) {
    const matches=historical(fixture.index).files.filter(e=>e.path===fixture.file);
    check(matches.length===1 && matches[0].sha256===fixture.sha256,'Historical Worker fixture');
    merged[fixture.file]=fixture.sha256;
  }
  same(merged,{...cur.runtime,...cur.tests},'R61 merged Worker inputs');
  const output=ext=>bytes(WORKER+'worker-full.'+ext,old.references[WORKER+'worker-full.'+ext]).toString();
  const totals=junit(output('xml'));
  same(totals,old.checks.find(c=>c.name==='worker-full-suite'&&c.passed===true)?.result,'Worker totals');
  check(totals.tests===binding.tests && output('log').includes(totals.tests+' passed'),'Worker log');
  report.inherited={pointer:previous,pointerSha256:sha(previousBytes),receipt:index.report,index:ref(INDEX),rerun:false};
  report.workerBinding={...binding,rerun:false,receipt:index.receipts.worker};
  report.receipts.worker=index.receipts.worker;
  return {old,build};
}

// Spring Boot's ordinary, single-disk JAR. Read only the static entries, in memory.
function staticFiles(jar,expected) {
  const end=jar.lastIndexOf(Buffer.from('504b0506','hex')), prefix='BOOT-INF/classes/static/';
  check(end>=0 && end+22===jar.length,'Invalid JAR directory');
  let at=jar.readUInt32LE(end+16);
  const found={};
  for (let i=0;i<jar.readUInt16LE(end+10);i++) {
    check(jar.readUInt32LE(at)===0x02014b50,'Invalid JAR entry');
    const n=jar.readUInt16LE(at+28), name=jar.toString('utf8',at+46,at+46+n);
    const offset=jar.readUInt32LE(at+42),method=jar.readUInt16LE(at+10),size=jar.readUInt32LE(at+20);
    at+=46+n+jar.readUInt16LE(at+30)+jar.readUInt16LE(at+32);
    if (!name.startsWith(prefix) || name.endsWith('/')) continue;
    const key=name.slice(prefix.length);
    check(Object.hasOwn(expected,key) && !Object.hasOwn(found,key) && [0,8].includes(method) && jar.readUInt32LE(offset)===0x04034b50,'Unexpected JAR static '+name);
    const start=offset+30+jar.readUInt16LE(offset+26)+jar.readUInt16LE(offset+28);
    same(jar.toString('utf8',offset+30,offset+30+jar.readUInt16LE(offset+26)),name,'JAR local name');
    const data=jar.subarray(start,start+size);
    found[key]=sha(method===8?inflateRawSync(data,{maxOutputLength:64*1024*1024}):data);
  }
  check(at===end && found['index.html'],'Missing web resources');same(found,expected,'JAR static assets');
}

function fullweb(io,b,cur,{old,build:base},report) {
  const {inventory,read,ref,bytes,snapshot,local}=io, d=b.runDir, source=d+'/source/';
  passed(b,old.finishedAt);
  flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  same(b.inheritedTests,[],'Inherited tests');
  check(!b.backendTestEvidence && b.exitStatus===0 && b.command.executable==='java','Fresh backend regression');
  flags(b.command,'windowsHide offline');
  same(b.command.cwd,local(source+'backend'),'Maven cwd');
  same(b.command.args.slice(8),['-o','-f',local(source+'backend/pom.xml'),'-Dstyle.color=never','package'],'Full Maven package');
  check(!b.command.args.some(a=>/skipTests|maven\.test\.skip|^-Dtest=|surefire\./i.test(a)),'Filtered backend tests');
  snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.frontendInputs,cur.frontend,'Frontend inventory');
  same(b.inputs,inventory(d+'/source'),'Frozen inventory');
  const normalize=r=>{
    const frozen=subset(r.inputs,r.runDir+'/source/',true);
    delete frozen['backend/pom.xml'];
    return Object.fromEntries(Object.entries(frozen).filter(([p])=>!p.startsWith(STATIC)));
  };
  same(normalize(b),cur.frozen,'Current backend, migrations and fixtures');
  same(normalize(base),cur.frozen,'Frontend-only scope vs R61');
  const oldPom=base.runDir+'/source/backend/pom.xml';
  const expectedPom=bytes(oldPom,base.inputs[oldPom]).toString().replaceAll(base.runDir,d);
  same(bytes(source+'backend/pom.xml').toString(),expectedPom,'Isolated POM');
  check(!equal(base.frontendInputs,b.frontendInputs) && b.webJar.sha256!==base.webJar.sha256,'Unchanged R61 build');
  same(b.webJar.path,d+'/build/'+JAR,'Build JAR location');
  staticFiles(bytes(b.webJar.path,b.webJar.sha256),subset(b.inputs,source+STATIC,true));
  report.webJar={file:b.webJar.path,sha256:b.webJar.sha256};
  same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Build protected baseline');
  const suites=inventory(d+'/reports',p=>/\/TEST-[^/]+\.xml$/.test(p));
  const summary=r=>r.suites.map(s=>[s.name,s.tests]).sort();
  same(summary(b),summary(base),'R61 backend suite coverage');
  same(b.suites.map(s=>s.file).sort(),keys(suites),'JUnit files');
  const totals={tests:0,failures:0,errors:0,skipped:0};
  for (const s of b.suites) {
    same(s.file,d+'/reports/TEST-'+s.name+'.xml','Backend suite path');
    const xml=bytes(s.file,s.sha256).toString(), t=junit(xml);
    same(xml.match(/<testsuite\b[^>]*?\bname="([^"]+)"/)?.[1],s.name,'Suite name');
    for (const k of keys(t)) { same(t[k],s[k],'JUnit count');totals[k]+=t[k]; }
  }
  same(b.totals,totals,'Backend totals');
  check(b.suites.some(s=>s.name.endsWith('.ProtectedClarityTest')),'Missing ProtectedClarityTest');
  const log=bytes(d+'/maven.log').toString();
  check(log.includes('BUILD SUCCESS') && log.includes(`Tests run: ${totals.tests}, Failures: 0, Errors: 0, Skipped: 0`),'Maven totals');
  const evidence=inventory(d+'/evidence');
  same(list(b.evidence,'Build evidence').map(e=>e.file).sort(),keys(evidence),'Build evidence set');
  for (const e of b.evidence) same(e.sha256,evidence[e.file],'Build evidence hash');
  for (const name of ['frontend-build','typecheck','frontend-tests']) ref(d+'/'+name+'.log');
  const tests=read(d+'/frontend-tests.json');
  check(tests.success===true && positive(tests.numTotalTests) && tests.numTotalTests===tests.numPassedTests &&
    ['numFailedTests','numPendingTests','numTodoTests','numFailedTestSuites','numPendingTestSuites'].every(k=>tests[k]===0),'Frontend totals');
  let count=0;
  for (const s of list(tests.testResults,'Frontend suites')) {
    check(s.status==='passed','Frontend suite');
    for (const a of list(s.assertionResults,'Frontend cases')) { check(a.status==='passed','Frontend case');count++; }
  }
  same(count,tests.numTotalTests,'Frontend count');
  return {frontendTests:count,backendTests:totals.tests,backendRerun:true,jarSha256:b.webJar.sha256};
}

const identity=i=>positive(i.pid) && Number.isFinite(i.created) && i.created>0 && Number.isSafeInteger(i.parent) && Array.isArray(i.command) && i.command.length;
function cleanup(known,stops) {
  const done=stops.flatMap(s=>{
    same(s.remaining,[],'Processes remaining');
    check(Array.isArray(s.stopped) && Array.isArray(s.alreadyExited),'Missing process cleanup');
    return [...s.stopped,...s.alreadyExited];
  });
  check(done.every(identity) && list(known,'No identities').every(i=>identity(i) && done.some(d=>equal(i,d))),'Incomplete identity cleanup');
}
function services(io,r,hair) {
  const events=[...r.lifecycle],stops=[],pids=new Set();
  check(list(r.identities,'Service identities').every(identity),'Process identity');
  let last=Date.parse(r.startedAt);
  function event(generation,type) {
    const e=events.shift();
    check(e?.generation===generation && e.event===type && Date.parse(e.at)>=last && Date.parse(e.at)<=Date.parse(r.finishedAt),'Service lifecycle '+type);
    last=Date.parse(e.at);return e;
  }
  for (const gen of [1,2]) {
    const pair=['backend','worker'].map(role=>{
      const start=event(gen,'started'),i=r.identities.find(i=>i.pid===start.pid);
      check(start.role===role && i && !pids.has(i.pid),'Unknown/reused service pid');pids.add(i.pid);
      const cmd=i.command;
      if (role==='backend') {
        check(cmd.includes('-jar') && cmd[cmd.indexOf('-jar')+1]===io.local(r.build.jar) && cmd.includes('--server.address=127.0.0.1') &&
          cmd.includes('--studio.data-dir='+io.local(r.runDir+'/data')),'Isolated backend command');
      } else check(cmd[0]===io.local('.venv/Scripts/python.exe') && cmd.includes('-B') && cmd.includes('-m') && cmd.at(-1)==='studio_worker','Worker command');
      return i;
    });
    if (!hair) {
      const ready=event(gen,'ready');
      flags(ready,'workerOnline workerConfigured');same(ready.jarSha256,r.build.jarSha256,'Ready JAR');same(ready.backendPid,pair[0].pid,'Ready pid');
    }
    const stop=event(gen,'stopped');stops.push(stop);
    if (hair) {
      same(stop.remaining,[],'Hair remaining');
      check(Array.isArray(stop.stopped) && pair.every(i=>stop.stopped.includes(i.pid)),'Hair service cleanup');
      for (const role of ['backend','worker']) io.ref(`${r.runDir}/${role}-${gen}.log`);
    } else cleanup(pair,[stop]);
  }
  same(events,[],'Extra service events');
  if (hair) same(stops.flatMap(e=>e.stopped).sort(),r.identities.map(i=>i.pid).sort(),'Hair identity coverage');
  else { cleanup(r.identities,stops);cleanup(r.browserIdentities,[r.browserCleanup]); }
}
function screenshots(io,r,files) {
  same(r.screenshots.map(e=>e.file).sort(),files.map(n=>r.runDir+'/'+n+'.png').sort(),'Screenshots');
  for (const e of r.screenshots) io.ref(e.file,e.sha256);
}
function workflow(io,f,b,cur,old) {
  const {read,ref,snapshot,local}=io;
  same(f.schemaVersion,1,'Workflow schema');same(f.requiredChecks,REQUIRED_CHECKS,'Workflow contract');
  const [frozen,ingest,studio,creative,restart,scope,stop]=results(f,REQUIRED_CHECKS);
  const prior=read(old.receipts.workflow.file,old.receipts.workflow.sha256);
  check(f.runDir!==prior.runDir,'Reused workflow');
  same(f.runner.file,'scripts/verify-r61-clarity-ui.mjs','Workflow producer');
  same(f.runner,prior.runner,'R61 workflow producer');ref(f.runner.file,f.runner.sha256);snapshot(f.runner.file,f.runDir+'/runner.mjs');
  same(f.buildInputs,b.inputs,'Workflow build inputs');same(f.sourceInputs,{...cur.frontend,...cur.backend},'Workflow sources');
  same(f.backendSourceBindings.map(e=>[e.current,e.frozen,e.sha256]).sort(),Object.entries(cur.backend).map(([p,h])=>[p,b.runDir+'/source/'+p,h]).sort(),'Backend bindings');
  same(f.workerInputs,cur.runtime,'Worker inputs');same(f.modelHashes,subset(cur.models,'worker/models/',true),'Models');
  same(f.workerRuntime,prior.workerRuntime,'R61 Python runtime');
  check(f.workerRuntime.python==='.venv/Scripts/python.exe' && f.workerRuntime.bytecodeDisabled===true && f.workerRuntime.module==='studio_worker' && f.workerRuntime.cwd==='worker','Worker environment');
  ref(f.workerRuntime.python,f.workerRuntime.pythonSha256);
  flags(f,'sourceInputsUnchanged buildInputsUnchanged workerInputsUnchanged modelHashesUnchanged workerRuntimeUnchanged inputSampleUnchanged jarUnchanged buildReportUnchanged runnerUnchanged');
  same(f.protectedBefore,cur.protected,'Workflow protected baseline');
  flags(f.isolation,'headless windowsHide noRecursiveRunDiscovery');flags(f.browser,'headless windowsHide');same(f.isolation.data,f.runDir+'/data','Workflow isolation');
  same(f.sources,prior.sources,'Licensed workflow sample');
  const sample=list(f.sources,'Sample')[0];ref(sample.file,sample.sha256);ref(sample.manifest,sample.manifestSha256);
  same(frozen,{jarSha256:b.webJar.sha256,sourceFiles:keys(f.sourceInputs).length,workerFiles:keys(f.workerSources).length,inputSha256:sample.sha256},'Frozen check');
  const original=f.originalBefore;
  check(original.file===f.runDir+'/data/'+original.storage_key && original.storage_key.startsWith('originals/') &&
    original.sha256===sample.sha256 && io.bytes(original.file,sample.sha256).length===original.byte_size,'Workflow original');
  const cpu=(attempts,id)=>list(attempts,'Missing attempts').some(a=>a.job_id===id && a.state==='SUCCEEDED' && a.worker_id?.startsWith('cpu-'));
  check(ingest.photoId && ingest.projectId && ingest.source.originalSha256===sample.sha256 && list(ingest.ingestJobs,'Ingest jobs').every((id,i)=>cpu(ingest.attempts[i],id)),'CPU import');
  same(scope,{modes:2,saves:6,uiExports:6,restarts:1,applyCount:0,records:f.records.length,noHttpMocks:true,originalUnchanged:true},'Workflow scope');
  same(stop,{serviceGenerations:2,serviceRemaining:0,browserRemaining:0,protectedUnchanged:f.protectedUnchanged,sourceAndWorkerUnchanged:true},'Workflow cleanup');
  screenshots(io,f,['studio-protected-saved','creative-protected-saved','same-jar-restart']);
  const records=new Map(),used=new Set();
  for (const a of list(f.records,'Workflow records')) {
    check(a.file.startsWith(f.runDir+'/') && !records.has(a.file) && a.jobId && a.photoId===ingest.photoId && cpu(a.attempts,a.jobId) &&
      a.request.recipe.source.originalSha256===sample.sha256 && a.artifact.sha256===a.sha256,'CPU artifact');
    ref(a.file,a.sha256);same(fs.statSync(local(a.file)).size,a.artifact.size,'Artifact size');records.set(a.file,a);
  }
  function output(a,generation,role) {
    if (role==='PREVIEW') same(a.request.previewQuality,'EXACT','Preview quality');
    same(a,records.get(a.file),'Workflow output');same(a.generation,generation,'Output generation');same(a.artifact.role,role,'Artifact role');used.add(a.file);
  }
  function compare(p,a,b,exact=true) {
    check(a && b && a.file!==b.file,'Comparison files');
    same([p.candidateFile,p.appliedFile,p.fileSha256],[a.file,b.file,[a.sha256,b.sha256]],'Compared artifacts');
    check(p.alphaEqual===true && p.pixelsEqual===exact && (exact?p.differentChannels===0 && p.differentPixels===0:positive(p.differentPixels)),'RGBA comparison');
  }
  same(f.modes.map(m=>m.mode),['studio','creative'],'Workflow modes');
  same(restart,{sameJarSha256:b.webJar.sha256,restarts:1,replayedRevisions:6,decodedRgbaEqual:true},'Restart check');
  flags(f.restart,'formalUnchanged cleanDraft');same(f.restart.sameJarSha256,b.webJar.sha256,'Restart JAR');same(f.restart.restarts,1,'Restart count');
  same(f.restart.replays.length,6,'Replay count');
  const revisions=new Set();
  for (const [i,m] of f.modes.entries()) {
    const result=[studio,creative][i];
    for (const item of [result,m]) same([item.mode,item.applyCount,item.undoCount,item.redoCount],[m.mode,0,1,1],'Live edits');
    same([result.saveCount,result.exportCount,result.previewQuality],[3,3,'EXACT'],'Save/export count');
    same(m.sourcePreservation.original,original,'Original after edits');flags(m.sourcePreservation,'alphaEqual');
    const labels=['legacy-strength','enable-protection','zero-strength','undo-zero','redo-zero','protected-strength'];
    if (m.mode==='creative') labels.unshift('disable-protection');
    same(m.liveDrafts.map(d=>d.label),labels.map(l=>m.mode+'-'+l),'Live draft sequence');
    const drafts={};
    for (const [j,d] of m.liveDrafts.entries()) {
      same(d.artifact.file,f.runDir+'/'+d.label+'.jpg','Draft artifact');
      same(d.request.recipe,d.artifact.request.recipe,'Draft recipe');drafts[labels[j]]=d.artifact;
      check(d.formalUnchanged===true && d.request.previewQuality==='EXACT','Live draft');output(d.artifact,1,'PREVIEW');
    }
    compare(m.pixelComparisons.undo,drafts['enable-protection'],drafts['undo-zero']);
    compare(m.pixelComparisons.redo,drafts['zero-strength'],drafts['redo-zero']);
    compare(m.pixelComparisons.restoredStrength,drafts['enable-protection'],drafts['protected-strength']);
    for (const variant of ['legacy','zero','protected']) {
      const saved=m.saved[variant].after.currentRevision, exp=m.exports[variant],preview=m.preview[variant];
      check(saved.id && saved.recipe && !revisions.has(saved.id) && exp.revisionId===saved.id,'Saved revision');revisions.add(saved.id);
      same(preview.file,drafts[variant==='zero'?'redo-zero':variant+'-strength'].file,'Saved preview');
      const prefix=f.runDir+'/'+m.mode+'-'+variant;
      same(exp.file,prefix+'-export.png','Saved export');
      output(exp,1,'EXPORT');output(preview,1,'PREVIEW');
      if (variant!=='protected') compare(m.pixelComparisons[variant],exp,m.exports.protected,false);
      else same(saved.id,result.protectedRevisionId,'Protected revision');
      const r=f.restart.replays.find(r=>r.mode===m.mode && r.variant===variant);
      check(r && r.revisionId===saved.id && r.export.revisionId===saved.id && r.preview.revisionId===saved.id,'Missing restart revision');
      same([r.preview.file,r.export.file],[prefix+'-restart-preview.jpg',prefix+'-restart-export.png'],'Restart outputs');
      for (const a of [preview,exp,r.preview,r.export]) same(a.request.recipe,saved.recipe,'Output recipe');
      same(r.recipe,saved.recipe,'Replayed recipe');output(r.preview,2,'PREVIEW');output(r.export,2,'EXPORT');
      compare(r.previewPixelComparison,preview,r.preview);compare(r.exportPixelComparison,exp,r.export);
    }
  }
  same(used.size,records.size,'Unbound workflow records');
  return {modes:2,replays:6,artifacts:used.size};
}

export const HAIR_CHECKS=[
  'H01 native portrait model baseline is saved and exported through web UI',
  'H02 head-only pointer gestures repair the same model with exact source-pixel brush settings',
  'H03 undo/redo, cancelled gesture and simplified mode preserve the repaired draft',
  'H04 real native PNG changes alpha only within brush support and keeps original RGB',
  'H05 restarting actual services restores the repair and identical exported RGBA pixels',
];
function probes(q,protocol) {
  check(q.hairQualityAccepted===false && q.visualAcceptance==='REQUIRES_REVIEW' && q.qualityComplete!==true,'Hair quality must remain open');
  same(keys(q.probes),keys(protocol.referenceDisks),'Probe groups');
  const disks=list(q.disks,'Disk probes');same(disks.length,22,'Disk count');
  let i=0;
  for (const [name,group] of Object.entries(protocol.referenceDisks)) {
    const bg=name.includes('Background'),limit=protocol.limits[bg?'eachBackgroundP95Max':'eachForegroundP05Min'];
    function measure(p) {
      check(p.percentile===(bg?95:5) && [p.before,p.after].every(v=>Number.isFinite(v) && v>=0 && v<=255),'Probe values');
      same(p.passed,bg?p.after<=limit:p.after>=limit,'Probe outcome');
    }
    for (const [x,y,r] of group) {
      const disk=disks[i++];
      same([disk.group,disk.center,disk.radius,disk.limit],[name,[x,y],r,limit],'Disk protocol');measure(disk);
    }
    check(positive(q.probes[name].pixels),'Empty group');measure(q.probes[name]);
  }
  same(i,22,'Protocol disk count');
  same(q.allDisksPassed,disks.every(d=>d.passed),'Disk summary');
  same(q.allProbeGroupsPassed,Object.values(q.probes).every(p=>p.passed),'Group summary');
}
function strokes(io,d,plan,baseline,gestures) {
  const before=io.read(d+'/baseline-recipe.json'),after=io.read(d+'/repaired-recipe.json');
  check(before.source.photoId===baseline.photoId && before.source.originalSha256===baseline.original,'Portrait source');
  const i=before.localAdjustments.findIndex(l=>l.mask.kind==='ALPHA');
  const mask=after.localAdjustments[i].mask;
  check(!before.localAdjustments[i].mask.strokes?.length && mask.kind==='ALPHA' && [2,3,4].includes(mask.version) && mask.feather===0 && mask.inverted===false,'Model mask');
  after.localAdjustments[i].mask=before.localAdjustments[i].mask;
  same(after,before,'Non-mask recipe');
  same([plan.operations.length,gestures.length,mask.strokes.length],[21,21,21],'R63 stroke count');
  for (const [index,op] of plan.operations.entries()) {
    const g=gestures[index],s=mask.strokes[index];
    same([g.index,g.mode,g.opacity,s.mode,s.opacity,s.hardness],[index,op.mode,op.opacity,op.mode,op.opacity,op.hardness],'Gesture settings');
    check([s.radius,g.radiusPixels].every(Number.isFinite) && Math.abs(s.radius*4024-op.radiusPixels)<.001 &&
      Math.abs(g.radiusPixels-s.radius*4024)<.001 && positive(g.points) && g.points===s.points.length,'Gesture radius/points');
    check(s.points.every(p=>Array.isArray(p) && p.length===2 && p.every(v=>Number.isFinite(v) && v>=0 && v<=1)),'Stroke geometry');
    // Pointer sampling may simplify a path. Check endpoints in native coordinates as the runner does.
    for (const k of [0,-1]) {
      const [x,y]=s.points.at(k),[u,v]=op.points.at(k);
      check(Math.hypot(x*4024-1370-u,y*6024-2080-v)<1.5,'Stroke endpoint '+index);
    }
  }
}
function hair(io,h,anchors) {
  const {ref,read,snapshot}=io,d=h.runDir;
  const [a,g,undo,edit,restart]=results(h,HAIR_CHECKS);
  same(h.fineControls,{presets:[1,3,6,12],keyboard:true,focusGuard:true,dragGuard:true,settingsNeutral:true},'Fine controls');
  flags(g,'draftOnly inspectionNeutral');flags(undo,'undoOneGesture redoExact escapeCancelled creativeSimplified');
  snapshot('scripts/verify-r59-hair-repair-ui.mjs',d+'/runner.mjs');
  snapshot('scripts/verify-r58-hair-pixels.py',d+'/pixel-checker.py');
  same(h.inputs.map(e=>e.file),[ORIGINAL,PLAN,PROTOCOL],'Portrait inputs');
  for (const e of h.inputs) ref(e.file,e.sha256);
  const plan=read(PLAN,anchors.plan), protocol=read(PROTOCOL,anchors.protocol);
  ref(ORIGINAL,anchors.original);same(protocol.rgbSha256,anchors.original,'Protocol source');
  snapshot(PLAN,d+'/stroke-plan.json');snapshot(PROTOCOL,d+'/probe-protocol.json');
  check(a.photoId && a.projectId && a.savedRevision && edit.revision && a.savedRevision!==edit.revision,'Portrait revisions');
  strokes(io,d,plan,{photoId:a.photoId,original:anchors.original},g.gestures);
  const shots=['fine-brush','creative-remains-simple','repaired-on-white','repaired-on-gray','repaired-on-black'];
  screenshots(io,h,shots);
  const m=edit.metrics;
  same(read(d+'/pixel-report.json'),m,'Pixel report');same(m.quality,h.quality,'Probe report');probes(h.quality,protocol);
  same(a.size,[4024,6024],'Native portrait');same(m.size,a.size,'Native dimensions');
  check(m.framePixels===4024*6024 && m.strokes===21 && positive(m.changedAlphaPixels) && m.changedAlphaPixels<m.framePixels &&
    m.changedRgbaPixels===m.changedAlphaPixels,'Native alpha change');
  for (const key of ['rgbChangedPixels','outsideBrushChangedPixels','baselineSourceRgbChanged','repairedSourceRgbChanged',
    'alphaOracleComponentsBeyondOne','outsideRepairRegionChangedPixels','shoulderChangedPixels']) same(m[key],0,key);
  const sheets=['full','head','crown','ear','legs','shoulder'].flatMap(k=>[0,128,255].map(v=>k+'-'+v));
  same(m.files.map(e=>e.file).sort(),[...shots,...sheets,'baseline','repaired'].map(n=>n+'.png').sort(),'Pixel output set');
  for (const e of m.files) ref(d+'/'+e.file,e.sha256);
  for (const [e,name,id] of [[a.beforeExport,'baseline',a.savedRevision],[edit.repairExport,'repaired',edit.revision],[restart.after,'after-restart',edit.revision]]) {
    same([e.file,e.revisionId],[d+'/'+name+'.png',id],'Export revision');
    const data=io.bytes(e.file,e.sha256);
    check(data.subarray(0,8).toString('hex')==='89504e470d0a1a0a' && data.readUInt32BE(16)===4024 && data.readUInt32BE(20)===6024,'Native PNG header');
  }
  check(a.beforeExport.sha256!==edit.repairExport.sha256 && restart.changedPixels===0 && restart.savedStrokeCount===21 &&
    positive(restart.transparentPixels) && positive(restart.partialPixels),'Hair replay');
  return {gestures:21,disks:22,changedAlphaPixels:m.changedAlphaPixels,allProbeGroupsPassed:h.quality.allProbeGroupsPassed,
    allDisksPassed:h.quality.allDisksPassed,hairQualityAccepted:false,visualAcceptance:'REQUIRES_REVIEW'};
}

export function auditR63({root,args,hooks={},anchors=ANCHORS}) {
  if (anchors!==ANCHORS) {
    const fixture=fs.realpathSync(root);
    check(path.dirname(fixture)===fs.realpathSync(tmpdir()) && /^r63-test-[a-zA-Z0-9]{6}$/.test(path.basename(fixture)),
      'Fixture anchors require an isolated temporary root');
  }
  const opt=options(args),run='.run/r63-delivery-audit-'+randomUUID(),output=run+'/report.json';
  const report={schemaVersion:1,mode:opt.mode??'check-only',runDir:run,startedAt:now(),status:'running',selected:false,
    qualityComplete:false,hairQualityAccepted:false,visualAcceptance:'REQUIRES_REVIEW',checks:[],references:{},receipts:{},
    limits:['Offline receipt audit only. R61 Worker suite inherited at identical inputs, not rerun.',
      'One manual portrait replay. Probe outcomes do not establish visual or general image quality.',
      'The hair runner reports service PIDs and browser close errors, not independent browser process identities.',
      'Cooperative selector locks and byte comparisons cannot exclude arbitrary external writers.']};
  const io=files(fs.realpathSync(root),report.references),{local,ref,raw,read}=io;
  const locks=[];
  let previous,ownPointer,committed=false,reportBytes,ownEvidence;
  fs.mkdirSync(local(run));
  const record=(name,result)=>report.checks.push({name,passed:true,result});
  function verify() {
    io.unchanged();
    check(raw(POINTER).equals(committed?ownPointer:previous),'Concurrent pointer change');
    if (reportBytes) check(raw(output).equals(reportBytes),'Concurrent report change');
  }
  try {
    for (const n of [59,60,61,63]) {
      const p=`.run/r${n}-selector.lock`,fd=fs.openSync(local(p),'wx');
      locks.push({p,fd});fs.writeFileSync(fd,json({pid:process.pid,run}));
    }
    previous=raw(POINTER);
    const cur=current(io), inherited=inherit(io,report,previous,cur,anchors);
    record('inherited-worker',{tests:report.workerBinding.tests,rerun:false});
    for (const key of ['build','workflow','hair']) report.receipts[key]=ref(opt[key]);
    const b=read(opt.build);same(b.runDir+'/report.json',opt.build,'Build path');
    record('fullweb',fullweb(io,b,cur,inherited,report));
    for (const key of ['workflow','hair']) {
      const r=read(opt[key]);same(r.runDir+'/report.json',opt[key],'Receipt path');passed(r,b.finishedAt);
      same(r.build,{report:opt.build,sha256:report.receipts.build.sha256,jar:report.webJar.file,jarSha256:report.webJar.sha256},key+' build binding');
      same(r.productInputs,cur.product,key+' product');same(r.workerSources,cur.worker,key+' Worker');
      same(r.workerBytecodeBefore,cur.bytecode,key+' bytecode before');same(r.workerBytecodeAfter,cur.bytecode,key+' bytecode after');
      flags(r,'productSourcesUnchanged workerSourcesUnchanged workerBytecodeUnchanged');flags(r.protectedUnchanged,'data backend/target frontend/dist');
      services(io,r,key==='hair');
      record(key,key==='hair'?hair(io,r,anchors):workflow(io,r,b,cur,inherited.old));
    }
    hooks.beforePublish?.({root,report});verify();
    if (report.mode==='select') {
      check(!fs.existsSync(local(EVIDENCE)),'R63 evidence already exists');
      const dest=`releases/r63-web/${report.webJar.sha256}/${JAR}`;
      fs.mkdirSync(path.dirname(local(dest)),{recursive:true});
      if (!fs.existsSync(local(dest))) atomicReplace(local(dest),io.bytes(report.webJar.file),{expected:null});
      ref(dest,report.webJar.sha256);
      const backup=run+'/previous-web-build.json';atomicReplace(local(backup),previous,{expected:null});
      report.inherited.backup=ref(backup,sha(previous));
      ownPointer=json({version:1,databaseVersion:4,jar:dest,sha256:report.webJar.sha256,selectedAt:now(),sourceReceipt:output});
      hooks.beforeCommit?.({root,report});verify();
      atomicReplace(local(POINTER),ownPointer,{expected:previous});committed=true;report.selected=true;
      hooks.afterCommit?.({root,report});
    }
    report.finishedAt=now();report.status='passed';reportBytes=json(report);
    atomicReplace(local(output),reportBytes,{expected:null});
    const evidence=json({schemaVersion:1,status:'passed',selected:report.selected,qualityComplete:false,hairQualityAccepted:false,
      visualAcceptance:'REQUIRES_REVIEW',report:{file:output,sha256:sha(reportBytes)},receipts:report.receipts,inherited:report.inherited,limits:report.limits});
    hooks.beforeEvidence?.({root,report});verify();
    const target=committed?EVIDENCE:run+'/evidence.json';
    atomicReplace(local(target),evidence,{expected:null});ownEvidence=evidence;
    if (committed) { hooks.afterEvidence?.({root,report});verify();check(raw(target).equals(evidence),'Concurrent evidence change'); }
  } catch (e) {
    report.status='failed';report.error=e.message;report.finishedAt=now();
    if (committed) {
      try { atomicReplace(local(POINTER),previous,{expected:ownPointer});report.selected=false;report.rollback='restored previous pointer'; }
      catch (err) { report.selected=null;report.rollbackError=err.message; }
      if (ownEvidence) try {
        check(raw(EVIDENCE).equals(ownEvidence),'Concurrent evidence change');fs.unlinkSync(local(EVIDENCE));
      } catch (err) { report.evidenceRollbackError=err.message; }
    }
    try { atomicReplace(local(output),json(report),{expected:reportBytes??null}); } catch (err) { report.reportWriteError=err.message; }
  } finally {
    for (const {p,fd} of locks.reverse()) { fs.closeSync(fd);fs.unlinkSync(local(p)); }
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--help')) console.log('node scripts/select-r63-web-build.mjs --build=<report.json> --workflow=<report.json> --hair=<report.json> [--check-only | --select] (project-relative, default check-only; Worker from R61)');
  else try {
    const r=auditR63({root:path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),args:process.argv.slice(2)});
    console.log(JSON.stringify({status:r.status,selected:r.selected,qualityComplete:false,report:r.runDir+'/report.json',error:r.error,rollbackError:r.rollbackError}));
    process.exitCode=r.status==='passed'?0:1;
  } catch (e) { console.error(e.message);process.exitCode=2; }
}

export {files,current,inherit,fullweb,staticFiles,services,workflow,hair,screenshots,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,list};
