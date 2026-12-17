// Offline R61 receipt gate. No builds, services, browsers or tests are launched.
// --build=report --worker=report --workflow=report [--browser=completion.json] [--select]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';

export const REQUIRED_CHECKS = ['frozen-inputs','actual-worker-import','studio-live-clarity','creative-live-clarity','same-jar-restart-replay','bounded-real-worker-scope','cleanup-and-preservation'];
const sha = b => createHash('sha256').update(b).digest('hex');
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const array = (v, label, nonempty = true) => { assert(Array.isArray(v) && (!nonempty || v.length), label); return v; };
const same = (a,b,label) => assert(equal(a,b), label + ': set/value mismatch');
const subset = (m,p) => Object.fromEntries(Object.entries(m).filter(([k])=>p(k)));
const bytecode = p => /(?:^|\/)__pycache__(?:\/|$)|\.py[co]$/.test(p);
const json = v => Buffer.from(JSON.stringify(v,null,2)+'\n');
const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
function clean(r,label) { for (const k of ['error','errors','pageErrors','serviceError','cleanupError','browserCleanupError','protectionError']) assert(!r[k] || (Array.isArray(r[k]) && !r[k].length), label+': '+k); }
function passed(r,label) { assert(r.status==='passed' && date(r.startedAt) && date(r.finishedAt) && Date.parse(r.finishedAt)>=Date.parse(r.startedAt),label+': not completed/passed'); clean(r,label); }

// Cooperating selectors hold the same locks throughout validation/publishing. The final
// byte comparison also rejects external edits observed before rename; this is not an OS CAS.
export function atomicReplace(target,data,{expected,io=fs}={}) {
  const tmp=target+'.'+randomUUID()+'.tmp'; let fd;
  try {
    fd=io.openSync(tmp,'wx'); io.writeFileSync(fd,data); io.fsyncSync(fd); io.closeSync(fd); fd=undefined;
    const current=io.existsSync(target)?io.readFileSync(target):null;
    if(expected!==undefined) assert(expected===null?current===null:current?.equals(expected),'Concurrent target change: '+target);
    io.renameSync(tmp,target);
  } finally { if(fd!==undefined)io.closeSync(fd); if(io.existsSync(tmp))io.unlinkSync(tmp); }
}

// Parse only the JUnit subset emitted by Maven/pytest; no external entities are accepted.
export function junit(text) {
  assert(!/<!DOCTYPE|<!ENTITY/i.test(text),'JUnit entities rejected');
  const attrs = tag => Object.fromEntries([...tag.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs)].map(m=>[m[1],m[3]]));
  const suites=[...text.matchAll(/<testsuite\b[^>]*>/g)].map(m=>attrs(m[0]));
  assert(suites.length>0,'No JUnit suites');
  const totals={tests:0,failures:0,errors:0,skipped:0};
  for(const s of suites)for(const k of Object.keys(totals)) { assert(/^\d+$/.test(s[k]??'0'),'Invalid JUnit '+k); totals[k]+=Number(s[k]??0); }
  assert(totals.tests>0 && ['failures','errors','skipped'].every(k=>totals[k]===0),'JUnit not all passed');
  assert(!/<(?:failure|error|skipped)\b/.test(text),'JUnit failed/skipped case');
  assert([...text.matchAll(/<testcase\b/g)].length===totals.tests,'JUnit testcase count mismatch');
  return totals;
}

export function auditR61({root,args,hooks={}}) {
  root=fs.realpathSync(root);
  const opt={}; for(const arg of args) {
    if(arg==='--select'||arg==='--check-only') { assert(!opt.mode,'Duplicate mode');opt.mode=arg.slice(2);continue; }
    const m=/^--(build|worker|workflow|browser)=(.+)$/.exec(arg);assert(m&&!opt[m[1]],'Unknown/duplicate argument: '+arg);opt[m[1]]=m[2];
  }
  for(const key of ['build','worker','workflow'])assert(opt[key],'Missing --'+key+'=');
  function local(p) {
    assert(typeof p==='string'&&p&&!p.includes('\0'),'Invalid path');
    const f=path.resolve(root,p),r=path.relative(root,f);assert(r&&!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r),'Outside project: '+p);
    let c=root; for(const part of r.split(path.sep)) {assert(!part.includes(':'),'Invalid path component');c=path.join(c,part);if(fs.existsSync(c)){const s=fs.lstatSync(c);assert(!s.isSymbolicLink()&&(s.isFile()||s.isDirectory()),'Linked/special path: '+p);}}
    return f;
  }
  const rel=p=>path.relative(root,local(p)).replaceAll('\\','/');
  const bytes=p=>fs.readFileSync(local(p));
  const hash=p=>sha(bytes(p));
  const refs={};
  function remember(p,expected) { const key=rel(p),h=hash(key);if(arguments.length>1)assert(typeof expected==='string'&&/^[a-f0-9]{64}$/.test(expected)&&h===expected,'Hash mismatch: '+key);if(refs[key])assert(refs[key]===h,'Input changed: '+key);refs[key]=h;return {file:key,sha256:h}; }
  function read(p) {remember(p);return JSON.parse(bytes(p));}
  function bind(map,label,nonempty=true) { assert(object(map)&&(!nonempty||Object.keys(map).length),label+': missing hashes');const out={};for(const [p,h] of Object.entries(map)){const ref=remember(p,h);assert(!Object.hasOwn(out,ref.file),label+': duplicate path');out[ref.file]=h;}return out; }
  // Explicit run/source and run/reports are allowed. Never discover runs beneath .run.
  function tree(p,accept=()=>true) {
    const key=rel(p);assert(key!=='.run','No .run discovery');const out={};if(!fs.existsSync(local(p)))return out;
    function walk(d) {for(const e of fs.readdirSync(local(d),{withFileTypes:true})){const n=d+'/'+e.name;local(n);assert(e.name!=='.run','No nested .run discovery');if(e.isDirectory()){if(e.name!=='__pycache__'||accept(n+'/x.pyc'))walk(n);}else {assert(e.isFile(),'Non-file '+n);if(accept(n))out[rel(n)]=hash(n);}}}walk(key);return out;
  }
  function frontend() {
    const out={...tree('frontend/src'),...tree('frontend/public')};
    for(const e of fs.readdirSync(local('frontend'),{withFileTypes:true})) {
      if(e.isDirectory()&&['config','configs'].includes(e.name))Object.assign(out,tree('frontend/'+e.name));
      else if(/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:pnpm-lock|yarn\.lock|bun\.lockb?)(?:\.yaml)?|index\.html|tsconfig.*\.json|.*\.config\.[^.]+|\.env(?:\..*)?|\.npmrc)$/.test(e.name))out['frontend/'+e.name]=hash('frontend/'+e.name);
    }
    for(const p of ['frontend/package.json','frontend/index.html','frontend/tsconfig.json'])assert(out[p],'Missing '+p);
    assert(Object.keys(out).some(p=>p.startsWith('frontend/src/'))&&Object.keys(out).some(p=>/^frontend\/vite\.config\./.test(p)),'Incomplete frontend inputs');return out;
  }
  function worker() {
    const runtime={...tree('worker/studio_worker',p=>!bytecode(p)),...tree('worker/models')};
    for(const e of fs.readdirSync(local('worker'),{withFileTypes:true}))if(e.isFile()&&/^requirements.*\.txt$/.test(e.name))runtime['worker/'+e.name]=hash('worker/'+e.name);
    const tests=tree('worker/tests',p=>!bytecode(p)&&!p.includes('/.pytest_cache/'));
    return {runtime,tests};
  }
  function inventory() {return {frontend:frontend(),backend:tree('backend/src'),worker:worker(),migrations:tree('database/migrations'),fixtures:tree('contracts/fixtures'),pom:hash('backend/pom.xml')};}
  function protectedState() {return Object.fromEntries(['data','backend/target','frontend/dist'].map(p=>[p,{exists:fs.existsSync(local(p)),files:tree(p)}]));}
  const run='.run/r61-delivery-audit-'+randomUUID(),output=run+'/report.json',pointer='releases/current-web-build.json',evidence='verification/R61-EVIDENCE.json';
  fs.mkdirSync(local(run),{recursive:true});
  const report={schemaVersion:1,status:'running',mode:opt.mode??'check-only',runDir:run,startedAt:new Date().toISOString(),selected:false,checks:[],references:refs,
    qualityComplete:false,limits:['Offline receipt validation only; no build, test, model, service or browser launched.','Historical evidence is inherited, not rerun.','Local clarity coverage is bounded; A08/hair/general image quality remain open.','Pointer locks coordinate R59/R60/R61 selectors; arbitrary non-cooperating writers are not an OS-level CAS.']};
  const locks=[];let previousBytes,ownPointer,oldEvidence,ownEvidence,baseline,initial,frozenTree,suiteTree,buildDir,committed=false;
  const write=(p,v,expected)=>{fs.mkdirSync(path.dirname(local(p)),{recursive:true});atomicReplace(local(p),json(v),{expected});};
  const record=(name,fn)=>{const result=fn();report.checks.push({name,passed:true,result});return result;};
  function unchanged() {for(const [p,h] of Object.entries(refs))assert(hash(p)===h,'Referenced input changed: '+p);same(inventory(),initial,'Current input inventory');same(protectedState(),baseline,'Protected directories');if(buildDir){same(tree(buildDir+'/source'),frozenTree,'Frozen input inventory at publish');same(tree(buildDir+'/reports',p=>/\/TEST-[^/]+\.xml$/.test(p)),suiteTree,'Suite inventory at publish');}}
  try {
    for(const p of ['.run/r59-selector.lock','.run/r60-selector.lock','.run/r61-selector.lock']) {const fd=fs.openSync(local(p),'wx');locks.push({p,fd});fs.writeFileSync(fd,JSON.stringify({pid:process.pid,run}));}
    previousBytes=bytes(pointer);const previous=JSON.parse(previousBytes);assert(previous.version===1&&previous.databaseVersion===4,'Unsupported pointer');remember(previous.jar,previous.sha256);
    oldEvidence=fs.existsSync(local(evidence))?bytes(evidence):null;
    report.inherited={pointer:previous,pointerSha256:sha(previousBytes),rerun:false};
    if(previous.sourceReceipt)report.inherited.receipt=remember(previous.sourceReceipt);
    baseline=protectedState();initial=inventory();
    const b=read(opt.build),w=read(opt.worker),f=read(opt.workflow);
    report.receipts={build:remember(opt.build),worker:remember(opt.worker),workflow:remember(opt.workflow)};
    record('fullweb',()=>{
      passed(b,'build');for(const k of ['frontendInputsUnchanged','sourceCopyUnchanged','protectedBuildsUnchanged','officialDataUnchanged'])assert(b[k]===true,'Build '+k);
      assert(b.exitStatus===0&&b.command?.args?.includes('package')&&b.command.offline===true&&b.command.windowsHide===true,'Build command/exit');
      assert(!b.backendTestEvidence?.kind?.startsWith('inherited')&&!(b.inheritedTests?.length)&&!b.command.args.some(a=>/skipTests|maven.test.skip|^-Dtest=/.test(a)),'Fresh complete backend tests required');
      same(bind(b.frontendInputs,'frontend'),initial.frontend,'Frontend input inventory');
      const prefix=rel(b.runDir)+'/source/';assert(/^\.run\/[^/]+\/source\/$/.test(prefix),'Isolated build run required');
      same(bind(b.inputs,'build inputs'),tree(prefix.slice(0,-1)),'Frozen complete build input inventory');
      const normalized=Object.fromEntries(Object.entries(b.inputs).map(([p,h])=>{assert(p.startsWith(prefix),'Frozen input outside run');return [p.slice(prefix.length),h];}));
      same(subset(normalized,p=>p.startsWith('backend/src/')&&!p.startsWith('backend/src/main/resources/static/')),initial.backend,'Backend current source inventory');
      same(subset(normalized,p=>p.startsWith('database/migrations/')),initial.migrations,'Migration inventory');same(subset(normalized,p=>p.startsWith('contracts/fixtures/')),initial.fixtures,'Fixture inventory');
      assert(normalized['backend/pom.original.xml']===initial.pom&&normalized['backend/pom.xml'],'POM identity');assert(Object.keys(normalized).some(p=>p.startsWith('backend/src/main/resources/static/')),'Missing generated fullweb static');
      report.webJar=remember(b.webJar?.path,b.webJar?.sha256);assert(report.webJar.file===rel(b.runDir)+'/build/studio-backend-0.1.0.jar','Unexpected JAR location');
      const sums={tests:0,failures:0,errors:0,skipped:0},suiteMap={};
      for(const s of array(b.suites,'backend suites')) {assert(!suiteMap[s.file],'Duplicate backend suite');suiteMap[s.file]=s.sha256;remember(s.file,s.sha256);const t=junit(bytes(s.file).toString());for(const k of Object.keys(sums)){assert(s[k]===t[k],'Backend suite totals');sums[k]+=t[k];}}
      same(suiteMap,tree(rel(b.runDir)+'/reports',p=>/\/TEST-[^/]+\.xml$/.test(p)),'Backend suite file set');same(sums,b.totals,'Backend totals');assert(b.suites.some(s=>s.name.endsWith('.ProtectedClarityTest')),'Missing ProtectedClarityTest');
      for(const p of ['typecheck.log','frontend-tests.log','frontend-build.log','maven.log'])remember(rel(b.runDir)+'/'+p);
      assert(/BUILD SUCCESS/.test(bytes(rel(b.runDir)+'/maven.log').toString()),'Maven BUILD SUCCESS missing');
      const ft=read(rel(b.runDir)+'/frontend-tests.json');assert(ft.success===true&&ft.numTotalTests>0&&ft.numPassedTests===ft.numTotalTests&&['numFailedTests','numPendingTests','numTodoTests','numFailedTestSuites','numPendingTestSuites'].every(k=>ft[k]===0),'Frontend tests not all passed');
      let count=0;for(const s of array(ft.testResults,'frontend suites')){assert(s.status==='passed','Frontend suite failed');for(const a of array(s.assertionResults,'frontend assertions')){assert(a.status==='passed','Frontend assertion failed');count++;}}assert(count===ft.numTotalTests,'Frontend count mismatch');
      for(const e of array(b.evidence,'build evidence'))remember(e.file,e.sha256);buildDir=rel(b.runDir);frozenTree=tree(buildDir+'/source');suiteTree=tree(buildDir+'/reports',p=>/\/TEST-[^/]+\.xml$/.test(p));
      return {frontendTests:count,backendTests:sums.tests,jarSha256:report.webJar.sha256};
    });
    record('worker-full-suite',()=>{
      assert(w.exitCode===0&&date(w.startedAt)&&date(w.finishedAt)&&Date.parse(w.finishedAt)>=Date.parse(w.startedAt),'Worker completion');clean(w,'worker');
      const dir=path.posix.dirname(rel(opt.worker));let totals;
      if(w.runtimeFileHashes) {
        passed(w,'worker');assert(w.runtimeFilesUnchanged===true&&w.testFilesUnchanged===true,'Worker unchanged');
        same(bind(w.runtimeFileHashes,'worker runtime'),initial.worker.runtime,'Worker complete runtime inventory');same(bind(w.testFileHashes,'worker tests'),initial.worker.tests,'Worker complete tests/resources inventory');
        const ev=bind(w.evidenceHashes,'worker evidence'),xmls=Object.keys(ev).filter(p=>p.endsWith('.xml'));assert(xmls.length===1&&Object.keys(ev).some(p=>p.endsWith('.log')),'Worker XML/log required');totals=junit(bytes(xmls[0]).toString());for(const [k,v] of Object.entries(totals))assert(w[k]===v,'Worker '+k+' mismatch');
      } else {
        // R61 froze changed inputs only. This is a current baseline+delta comparison,
        // never a claim that a complete inventory was frozen around the new suite.
        assert(w.sourceManifest==='source-manifest.json','Worker source manifest path');same(w.sourceChangesDuringSuite,[],'Worker changed during suite');
        const delta=read(dir+'/source-manifest.json');assert(date(delta.capturedAt)&&Date.parse(delta.capturedAt)<=Date.parse(w.startedAt),'Delta was not captured before suite');
        const oldSelection=read(previous.sourceReceipt),baseRef=oldSelection.worker?.receipt;
        assert(baseRef?.file&&baseRef.sha256,'Previous selection has no complete Worker receipt');remember(baseRef.file,baseRef.sha256);const old=read(baseRef.file);passed(old,'inherited worker baseline');
        const inherited={...old.runtimeFileHashes,...old.testFileHashes};assert(Object.keys(old.runtimeFileHashes??{}).length&&Object.keys(old.testFileHashes??{}).length,'Missing complete baseline');
        const changed={};for(const e of array(delta.files,'Worker delta files')){assert(!Object.hasOwn(changed,e.path),'Duplicate delta path');changed[e.path]=e.sha256;}
        bind(changed,'changed Worker inputs');const expected={...inherited,...changed},current={...initial.worker.runtime,...initial.worker.tests};
        const oldFixture='worker/tests/fixtures/r43-chroma-replay.json';let fixtureEvidence;
        if(current[oldFixture]&&!Object.hasOwn(expected,oldFixture)) {
          const index=read('verification/R43-EVIDENCE.json'),matches=array(index.files,'R43 frozen files').filter(e=>e.path===oldFixture);
          assert(matches.length===1,'Missing/duplicate historical chroma fixture binding');remember(oldFixture,matches[0].sha256);expected[oldFixture]=matches[0].sha256;
          fixtureEvidence={index:remember('verification/R43-EVIDENCE.json'),file:oldFixture,sha256:matches[0].sha256,rerun:false};
        }
        report.workerBinding={kind:'selection-time baseline plus pre-suite changed-file manifest',baseline:baseRef,delta:remember(dir+'/source-manifest.json'),fullInventoryFrozenDuringSuite:false,historicalFixture:fixtureEvidence,
          gaps:Object.keys(current).filter(p=>!Object.hasOwn(expected,p)),missing:Object.keys(expected).filter(p=>!Object.hasOwn(current,p)),changed:Object.keys(current).filter(p=>Object.hasOwn(expected,p)&&expected[p]!==current[p])};
        assert(!report.workerBinding.gaps.length,'Worker baseline coverage gap: '+report.workerBinding.gaps.join(', '));same(bind(expected,'merged Worker binding'),current,'Worker selection-time complete inventory');
        remember(dir+'/worker-full.xml');remember(dir+'/worker-full.log');totals=junit(bytes(dir+'/worker-full.xml').toString());
        report.workerBinding.tests=totals.tests;report.workerBinding.runtimeFileHashes=initial.worker.runtime;report.workerBinding.testFileHashes=initial.worker.tests;
      }
      const command=array(w.command,'Worker full command');assert(command.includes('pytest')&&(command.includes('tests')||command.includes('worker/tests'))&&!command.some(a=>a==='-k'||a==='-m'&&command[command.indexOf(a)+1]!=='pytest'||/::/.test(a)),'Worker full-suite command required');
      return totals;
    });
    record('actual-workflow',()=>{
      passed(f,'workflow');assert(f.schemaVersion===1,'Workflow schema');same([...array(f.requiredChecks,'required checks')].sort(),[...REQUIRED_CHECKS].sort(),'Required workflow checks');
      same(array(f.checks,'workflow checks').map(c=>c.name).sort(),[...REQUIRED_CHECKS].sort(),'Workflow check set');for(const c of f.checks)assert(c.passed===true&&date(c.at)&&object(c.result)&&!c.error,'Workflow check not passed');
      assert(f.build?.report===rel(opt.build)&&f.build.sha256===refs[rel(opt.build)]&&f.build.jar===report.webJar.file&&f.build.jarSha256===report.webJar.sha256,'Workflow/build/JAR binding');
      assert(/^verification\/r61-clarity-runtime\/run-[^/]+$/.test(f.runDir),'Workflow isolated run');assert(f.runner?.file==='scripts/verify-r61-clarity-ui.mjs','Workflow producer');remember(f.runner.file,f.runner.sha256);remember(f.runDir+'/runner.mjs',f.runner.sha256);
      same(bind(f.buildInputs,'workflow build'),b.inputs,'Workflow frozen inputs');same(bind(f.sourceInputs,'workflow source'),{...initial.frontend,...initial.backend},'Workflow complete source set');same(bind(f.productInputs,'workflow product'),{...tree('frontend/src'),...initial.backend},'Workflow complete product set');
      same(array(f.backendSourceBindings,'backend bindings').map(x=>[x.current,x.frozen,x.sha256]).sort(),Object.entries(initial.backend).map(([p,h])=>[p,rel(b.runDir)+'/source/'+p,h]).sort(),'Backend source bindings');
      same(bind(f.workerSources,'workflow worker source'),tree('worker/studio_worker',p=>!bytecode(p)),'Workflow worker source set');same(bind(f.workerInputs,'workflow worker inputs'),initial.worker.runtime,'Workflow worker input set');same(f.modelHashes,Object.fromEntries(Object.entries(tree('worker/models')).map(([p,h])=>[p.slice('worker/models/'.length),h])),'Model set');
      assert(f.workerRuntime?.cwd==='worker'&&f.workerRuntime.module==='studio_worker'&&f.workerRuntime.bytecodeDisabled===true,'Worker runtime');remember(f.workerRuntime.python,f.workerRuntime.pythonSha256);
      same(f.workerBytecodeBefore,f.workerBytecodeAfter,'Bytecode changed');same(bind(f.workerBytecodeAfter,'bytecode',false),tree('worker/studio_worker',bytecode),'Current bytecode');
      for(const k of ['sourceInputsUnchanged','productSourcesUnchanged','buildInputsUnchanged','workerSourcesUnchanged','workerInputsUnchanged','workerBytecodeUnchanged','modelHashesUnchanged','workerRuntimeUnchanged','inputSampleUnchanged','jarUnchanged','buildReportUnchanged','runnerUnchanged'])assert(f[k]===true,'Workflow '+k);
      for(const p of Object.keys(baseline)){assert(f.protectedUnchanged?.[p]===true,'Protected flag '+p);same(f.protectedBefore?.[p],baseline[p].files,'Workflow protected '+p);}
      assert(f.isolation?.data===f.runDir+'/data'&&f.isolation.headless===true&&f.isolation.windowsHide===true&&f.isolation.noRecursiveRunDiscovery===true,'Workflow isolation');
      const identity=i=>i&&Number.isSafeInteger(i.pid)&&i.pid>0&&Number.isFinite(i.created)&&i.created>0&&Number.isSafeInteger(i.parent)&&Array.isArray(i.command)&&i.command.length>0;
      function cleanup(known,c,label){assert(array(c?.remaining,label+' remaining',false).length===0,label+' remaining processes');const done=[...array(c.stopped,label+' stopped',false),...array(c.alreadyExited,label+' exited',false)];assert(done.every(identity)&&known.every(identity),label+' incomplete identity');for(const i of known)assert(done.some(d=>equal(d,i)),label+' uncovered identity');}
      const events=array(f.lifecycle,'lifecycle'),stops=events.filter(e=>e.event==='stopped'),ready=events.filter(e=>e.event==='ready');assert(stops.length===2&&ready.length===2,'Two service generations required');
      for(const g of [1,2]){const started=events.filter(e=>e.event==='started'&&e.generation===g);same(started.map(e=>e.role).sort(),['backend','worker'],'Started roles');for(const e of started)assert(f.identities.some(i=>i.pid===e.pid),'Unknown service pid');const r=ready.find(e=>e.generation===g);assert(r?.jarSha256===report.webJar.sha256&&r.workerOnline===true&&r.workerConfigured===true,'Ready JAR/worker');const stop=stops.find(e=>e.generation===g);assert(stop,'Missing stop generation');cleanup([],stop,'service');}
      cleanup(array(f.identities,'service identities'),{remaining:[],stopped:stops.flatMap(s=>s.stopped),alreadyExited:stops.flatMap(s=>s.alreadyExited)},'services');cleanup(array(f.browserIdentities,'browser identities'),f.browserCleanup,'browser');
      for(const s of array(f.sources,'licensed sources')){assert(s.license&&s.author&&s.sourceUrl,'Source license');remember(s.file,s.sha256);remember(s.manifest,s.manifestSha256);}
      for(const e of [...array(f.records,'artifacts'),...array(f.screenshots,'screenshots')]){assert(e.file.startsWith(f.runDir+'/'),'Artifact outside run');remember(e.file,e.sha256);}
      for(const e of f.records)assert(e.jobId&&e.photoId&&e.request&&array(e.attempts,'real worker attempts').some(a=>a.job_id===e.jobId&&a.state==='SUCCEEDED'&&a.worker_id?.startsWith('cpu-')),'Missing actual CPU attempt');
      const pixelEqual=p=>assert(p?.pixelsEqual===true&&p.differentChannels===0,'Decoded RGBA replay mismatch');
      same(array(f.modes,'modes').map(m=>m.mode).sort(),['creative','studio'],'Mode set');
      for(const m of f.modes){assert(m.applyCount===0&&m.undoCount===1&&m.redoCount===1,'Mode edit semantics');for(const d of array(m.liveDrafts,'live drafts'))assert(d.formalUnchanged===true&&d.request?.previewQuality==='EXACT','Real EXACT draft');for(const k of ['legacy','zero','protected'])assert(m.saved?.[k]?.after?.currentRevision?.recipe&&m.exports?.[k]?.sha256&&m.preview?.[k]?.sha256,'Missing saved variant');for(const k of ['undo','redo','restoredStrength'])pixelEqual(m.pixelComparisons?.[k]);for(const k of ['legacy','zero'])assert(m.pixelComparisons?.[k]?.differentPixels>0&&m.pixelComparisons[k].alphaEqual===true,'No real operator difference/alpha preservation');}
      assert(f.restart?.sameJarSha256===report.webJar.sha256&&f.restart.restarts===1&&f.restart.formalUnchanged===true&&f.restart.cleanDraft===true,'Restart semantics');same(array(f.restart.replays,'replays').map(r=>r.mode+'/'+r.variant).sort(),['creative','studio'].flatMap(m=>['legacy','protected','zero'].map(v=>m+'/'+v)),'Replay set');for(const r of f.restart.replays){pixelEqual(r.previewPixelComparison);pixelEqual(r.exportPixelComparison);}
      return {checks:f.checks.length,modes:2,replayedRevisions:6,qualityComplete:false};
    });
    if(opt.browser)record('independent-http-mock',()=>{
      const c=read(opt.browser),r=read(path.join(path.dirname(opt.browser),'results.json'));assert(path.basename(opt.browser)==='completion.json','Browser expects completion.json');assert(c.exitCode===0&&c.serverExited===true&&c.portClosed===true&&c.headless===true&&c.windowsHide===true&&c.reuseExistingServer===false,'Mock cleanup/exit');clean(r,'mock');assert(r.stats?.expected>0&&['skipped','unexpected','flaky'].every(k=>r.stats[k]===0),'Mock stats');let n=0;
      function walk(suites){for(const s of array(suites,'mock suites',false)){for(const spec of array(s.specs,'mock specs',false)){assert(spec.ok===true,'Mock spec');for(const t of array(spec.tests,'mock tests')){assert(t.status==='expected'&&t.expectedStatus==='passed','Mock test');for(const a of array(t.results,'mock attempts')){assert(a.status==='passed','Mock failed attempt');clean(a,'mock attempt');}n++;}}if(s.suites)walk(s.suites);}}walk(r.suites);assert(n===r.stats.expected,'Mock count');return {tests:n,kind:'independent HTTP mock',sameJar:false,sourceBound:false,realWorker:false};
    });
    hooks.beforePublish?.({root,report});unchanged();assert(bytes(pointer).equals(previousBytes),'Pointer changed before publish');
    if(opt.mode==='select') {
      const dest='releases/r61-web/'+report.webJar.sha256+'/studio-backend-0.1.0.jar';fs.mkdirSync(path.dirname(local(dest)),{recursive:true});
      if(fs.existsSync(local(dest)))assert(hash(dest)===report.webJar.sha256,'Existing release hash mismatch');else {const tmp=local(dest)+'.'+randomUUID()+'.tmp';try{fs.copyFileSync(local(report.webJar.file),tmp,fs.constants.COPYFILE_EXCL);assert(sha(fs.readFileSync(tmp))===report.webJar.sha256,'Copied JAR mismatch');fs.renameSync(tmp,local(dest));}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
      unchanged();ownPointer=json({version:1,databaseVersion:4,jar:dest,sha256:report.webJar.sha256,selectedAt:new Date().toISOString(),sourceReceipt:output});
      hooks.beforeCommit?.({root,report});atomicReplace(local(pointer),ownPointer,{expected:previousBytes});committed=true;report.selected=true;
      hooks.afterCommit?.({root,report});unchanged();assert(bytes(pointer).equals(ownPointer),'Pointer changed after commit');
    }
    report.status='passed';report.finishedAt=new Date().toISOString();write(output,report);
    const ev={schemaVersion:1,status:'passed',selected:report.selected,qualityComplete:false,report:{file:output,sha256:hash(output)},receipts:report.receipts,inherited:report.inherited,limits:report.limits};
    hooks.beforeEvidence?.({root,report});unchanged();
    if(report.selected){assert(bytes(pointer).equals(ownPointer),'Pointer changed before evidence');ownEvidence=json(ev);atomicReplace(local(evidence),ownEvidence,{expected:oldEvidence});}
    else write(run+'/evidence.json',ev,null);
    return report;
  } catch(error) {
    report.status='failed';report.error=String(error.message);report.finishedAt=new Date().toISOString();
    if(committed)try{atomicReplace(local(pointer),previousBytes,{expected:ownPointer});report.selected=false;report.rollback='restored previous pointer';}catch(e){report.rollbackError=e.message;report.selected=null;}
    if(ownEvidence&&fs.existsSync(local(evidence))&&bytes(evidence).equals(ownEvidence)){try{if(oldEvidence)atomicReplace(local(evidence),oldEvidence,{expected:ownEvidence});else fs.unlinkSync(local(evidence));}catch(e){report.evidenceRollbackError=e.message;}}
    try{write(output,report);}catch(e){report.reportWriteError=e.message;}return report;
  } finally {for(const {p,fd} of locks.reverse()){fs.closeSync(fd);fs.unlinkSync(local(p));}}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv.includes('--help'))console.log('node scripts/select-r61-web-build.mjs --build=<fullweb report> --worker=<full worker report> --workflow=<actual workflow report> [--browser=<completion.json>] [--select] (default check-only)');
  else try {const r=auditR61({root:path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),args:process.argv.slice(2)});console.log(JSON.stringify({status:r.status,selected:r.selected,report:r.runDir+'/report.json',error:r.error}));process.exitCode=r.status==='passed'?0:1;}catch(e){console.error(e.message);process.exitCode=2;}
}
