// Entirely synthetic runs in a new OS temp directory per test. No service or CLI invocation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {auditR63, HAIR_CHECKS} from './select-r63-web-build.mjs';
import {REQUIRED_CHECKS} from './select-r61-web-build.mjs';

const B='.run/r43-reliability-new', F='verification/r61-clarity-runtime/run-test', H='.run/r63-hair-repair-ui-test';
const W='verification/r61-clarity-worker-integration/', J='studio-backend-0.1.0.jar';
const P='releases/current-web-build.json', OLD='verification/R61-EVIDENCE.json', NEW='verification/R63-EVIDENCE.json';
const args=[`--build=${B}/report.json`,`--workflow=${F}/report.json`,`--hair=${H}/report.json`];
const at='2025-01-01T00:00:00.000Z', passed={status:'passed',startedAt:at,finishedAt:at};
const hash=value=>createHash('sha256').update(value).digest('hex');
const yes=s=>Object.fromEntries(s.split(' ').map(k=>[k,true]));
const checks=(names,values)=>names.map((name,i)=>({name,at,passed:true,result:values[i]}));
const protectedBefore={'frontend/dist':{},'backend/target':{},data:{}};
const protectedUnchanged=yes('frontend/dist backend/target data');

// Minimal stored ZIP member for the in-memory static resource reader.
function jar(content) {
  const name=Buffer.from('BOOT-INF/classes/static/index.html'),data=Buffer.from(content);
  const entry=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
  entry.writeUInt32LE(0x04034b50);entry.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50);central.writeUInt16LE(name.length,28);
  for (const [b,i] of [[entry,18],[central,20]]) {b.writeUInt32LE(data.length,i);b.writeUInt32LE(data.length,i+4);}
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
  end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(entry.length+name.length+data.length,16);
  return Buffer.concat([entry,name,data,central,name,end]);
}
function fixture(t) {
  const parent=fs.realpathSync(tmpdir()),root=fs.mkdtempSync(path.join(parent,'r63-test-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(root)),parent);
    assert.match(path.basename(root),/^r63-test-[a-zA-Z0-9]{6}$/);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  const local=file=>path.join(root,file),read=file=>fs.readFileSync(local(file)),parse=file=>JSON.parse(read(file));
  function put(file,value=file) {
    const data=typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value);
    fs.mkdirSync(path.dirname(local(file)),{recursive:true});fs.writeFileSync(local(file),data);
    return {file,sha256:hash(data)};
  }
  const edit=(file,fn)=>{const v=parse(file);fn(v);return put(file,v);};
  const tree=(files,prefix='')=>Object.fromEntries(Object.entries(files).map(([p,v])=>[prefix+p,put(prefix+p,v).sha256]));
  const src=tree({'frontend/src/app.ts':'app'}),frontendInputs={...src,...tree({'frontend/package.json':'{}','frontend/index.html':'html','frontend/tsconfig.json':'{}','frontend/vite.config.ts':'vite'})};
  put('frontend/.run/a/.run/b');put('frontend/node_modules/ignored/.run/x');put('.run/unrelated/.run/not-a-receipt');
  const backend=tree({'backend/src/a':'java'});put('backend/pom.xml','pom');
  const worker=tree({'worker/studio_worker/a.py':'worker'}),tests=tree({'worker/tests/a.py':'test'});
  const name='demo.ProtectedClarityTest',totals={tests:1,errors:0,failures:0,skipped:0};
  const xml=`<testsuite name="${name}" tests="1"><testcase name="one"/></testsuite>`;
  const historical={},oldFile=(file,data)=>{const ref=put(file,data);historical[file]=ref.sha256;return ref;};
  const baseline=oldFile('verification/baseline.json',{status:'passed',runtimeFileHashes:{},testFileHashes:tests});
  const delta=oldFile(W+'source-manifest.json',{capturedAt:at,files:[{path:'worker/studio_worker/a.py',sha256:hash('worker')}]});
  const suite=oldFile(W+'worker-full-result.json',{...passed,exitCode:0,sourceChangesDuringSuite:[],sourceManifest:'source-manifest.json',command:['pytest','worker/tests']});
  oldFile(W+'worker-full.xml',xml);oldFile(W+'worker-full.log','1 passed');
  const common={'backend/src/a':'java','backend/pom.original.xml':'pom','backend/pom.xml':'pom'};
  const old='.run/r43-reliability-old',oldJar=put(old+'/build/'+J,'old');
  const oldBuild=oldFile(old+'/report.json',{runDir:old,inputs:tree(common,old+'/source/'),webJar:{path:oldJar.file,sha256:oldJar.sha256},suites:[{name,...totals}],frontendInputs:{}});
  const runner=put('scripts/verify-r61-clarity-ui.mjs'),python=put('.venv/Scripts/python.exe');
  const workerRuntime={python:python.file,pythonSha256:python.sha256,bytecodeDisabled:true,module:'studio_worker',cwd:'worker'};
  const sample=put('verification/sample.jpg','image'),manifest=put('verification/sample.json');
  const sources=[{...sample,manifest:manifest.file,manifestSha256:manifest.sha256}];
  const oldFlow=oldFile('verification/r61-clarity-runtime/run-old/report.json',{runner,workerRuntime,sources,runDir:'old'});
  const receipts={build:oldBuild,workflow:oldFlow,worker:suite},selection={...passed,selected:true,qualityComplete:false,receipts};
  const runDir='.run/r61-delivery-audit-old';
  const report=put(runDir+'/report.json',{...selection,runDir,webJar:oldJar,references:historical,
    checks:[{name:'worker-full-suite',passed:true,result:totals}],workerBinding:{baseline,delta,tests:1,runtimeFileHashes:worker,testFileHashes:tests,gaps:[],missing:[],changed:[]}});
  const index=put(OLD,{...selection,report}).sha256;
  const released=put(`releases/r61-web/${oldJar.sha256}/${J}`,'old');
  put(P,{version:1,databaseVersion:4,jar:released.file,sha256:released.sha256,sourceReceipt:report.file});
  const inputs=tree({...common,'backend/src/main/resources/static/index.html':'html'},B+'/source/');
  const pkg=put(B+'/build/'+J,jar('html')),webJar={path:pkg.file,sha256:pkg.sha256};
  const builder=put('scripts/verify-r43-reliability.mjs');put(B+'/verify-r43-reliability.snapshot.mjs',builder.file);
  put(B+'/maven.log','Tests run: 1, Failures: 0, Errors: 0, Skipped: 0\nBUILD SUCCESS');
  for (const log of ['frontend-build','typecheck','frontend-tests']) put(`${B}/${log}.log`);
  put(B+'/frontend-tests.json',{success:true,numTotalTests:1,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,numFailedTestSuites:0,numPendingTestSuites:0,
    testResults:[{status:'passed',assertionResults:[{status:'passed'}]}]});
  const cmd={executable:'java',windowsHide:true,offline:true,cwd:local(B+'/source/backend'),
    args:[...Array(8).fill('arg'),'-o','-f',local(B+'/source/backend/pom.xml'),'-Dstyle.color=never','package']};
  const receipt=put(B+'/report.json',{...passed,runDir:B,webJar,inputs,frontendInputs,exitStatus:0,inheritedTests:[],command:cmd,
    ...yes('nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged'),
    protectedBefore,officialDataBefore:{},suites:[{name,...totals,...put(`${B}/reports/TEST-${name}.xml`,xml)}],totals,evidence:[put(B+'/evidence/result.json')]});
  const build={report:receipt.file,sha256:receipt.sha256,jar:pkg.file,jarSha256:pkg.sha256};
  function ui(dir) {
    const identities=[],lifecycle=[];
    for(const generation of [1,2]) {
      const event=(event,info)=>lifecycle.push({generation,event,at,...info});
      const pair=['backend','worker'].map(role=>{
        const pid=identities.length+1,command=role==='backend'?['java','-jar',local(pkg.file),'--server.address=127.0.0.1','--studio.data-dir='+local(dir+'/data')]:[local(python.file),'-B','-m','studio_worker'];
        const proc={pid,created:pid,parent:0,command};identities.push(proc);event('started',{role,pid});
        if(dir===H) put(`${dir}/${role}-${generation}.log`);return proc;
      });
      if(dir===F) event('ready',{workerOnline:true,workerConfigured:true,backendPid:pair[0].pid,jarSha256:pkg.sha256});
      event('stopped',{stopped:dir===H?pair.map(i=>i.pid):pair,alreadyExited:[],remaining:[]});
    }
    return {...passed,runDir:dir,build,identities,lifecycle,productInputs:{...src,...backend},workerSources:worker,workerBytecodeBefore:{},workerBytecodeAfter:{},
      ...yes('productSourcesUnchanged workerSourcesUnchanged workerBytecodeUnchanged'),protectedUnchanged,pageErrors:[]};
  }
  clarity({put,ui,runner,sources,sample,workerRuntime,inputs,frontendInputs,backend,worker,pkg});
  const anchors={index,...hair({put,ui})};
  const audit=(hooks={},argv=args)=>auditR63({root,anchors,args:argv,hooks});
  return {local,read,parse,put,edit,audit};
}
function clarity({put,ui,runner,sources,sample,workerRuntime,inputs,frontendInputs,backend,worker,pkg}) {
  put(F+'/runner.mjs',runner.file);
  const originalBefore={...put(F+'/data/originals/sample.jpg','image'),storage_key:'originals/sample.jpg',byte_size:5};
  const records=[],replays=[],modes=[],results=[],sourceInputs={...frontendInputs,...backend};
  const cpu=job_id=>[{job_id,state:'SUCCEEDED',worker_id:'cpu-1'}];
  const compare=(a,b,equal=true)=>({candidateFile:a.file,appliedFile:b.file,fileSha256:[a.sha256,b.sha256],alphaEqual:true,
    pixelsEqual:equal,differentChannels:equal?0:1,differentPixels:equal?0:1});
  for(const mode of ['studio','creative']) {
    function output(label,role,generation,revisionId) {
      const ref=put(`${F}/${mode}-${label}.${role==='PREVIEW'?'jpg':'png'}`,'bytes');
      const jobId=mode+'-'+label;
      const a={...ref,jobId,photoId:'photo',revisionId,generation,attempts:cpu(jobId),artifact:{role,size:5,sha256:ref.sha256},
        request:{previewQuality:'EXACT',recipe:{source:{originalSha256:sample.sha256},revisionId}}};
      records.push(a);return a;
    }
    const labels=['legacy-strength','enable-protection','zero-strength','undo-zero','redo-zero','protected-strength'];
    if(mode==='creative') labels.unshift('disable-protection');
    const drafts={},liveDrafts=labels.map(label=>{
      const variant=label==='legacy-strength'?'legacy':label.includes('zero')?'zero':'protected';
      const artifact=output(label,'PREVIEW',1,mode+variant);drafts[label]=artifact;
      return {label:mode+'-'+label,formalUnchanged:true,request:artifact.request,artifact};
    });
    const preview={legacy:drafts['legacy-strength'],zero:drafts['redo-zero'],protected:drafts['protected-strength']};
    const saved={},exports={};
    for(const variant of ['legacy','zero','protected']) {
      const id=mode+variant,recipe=preview[variant].request.recipe;
      saved[variant]={after:{currentRevision:{id,recipe}}};
      exports[variant]=output(variant+'-export','EXPORT',1,id);
      const p=output(variant+'-restart-preview','PREVIEW',2,id),e=output(variant+'-restart-export','EXPORT',2,id);
      replays.push({mode,variant,recipe,revisionId:id,preview:p,export:e,previewPixelComparison:compare(preview[variant],p),exportPixelComparison:compare(exports[variant],e)});
    }
    const common={mode,applyCount:0,undoCount:1,redoCount:1};
    modes.push({...common,liveDrafts,saved,exports,preview,sourcePreservation:{original:originalBefore,alphaEqual:true},pixelComparisons:{
      undo:compare(drafts['enable-protection'],drafts['undo-zero']),redo:compare(drafts['zero-strength'],preview.zero),
      restoredStrength:compare(drafts['enable-protection'],preview.protected),legacy:compare(exports.legacy,exports.protected,false),zero:compare(exports.zero,exports.protected,false)}});
    results.push({...common,saveCount:3,exportCount:3,previewQuality:'EXACT',protectedRevisionId:mode+'protected'});
  }
  const browserIdentities=[{pid:10,parent:0,created:10,command:['chrome']}];
  const screens=['studio-protected-saved','creative-protected-saved','same-jar-restart'];
  const restart={sameJarSha256:pkg.sha256,restarts:1};
  put(F+'/report.json',{...ui(F),runner,sources,originalBefore,workerRuntime,schemaVersion:1,requiredChecks:REQUIRED_CHECKS,records,modes,
    browserIdentities,browserCleanup:{stopped:browserIdentities,alreadyExited:[],remaining:[]},browser:yes('headless windowsHide'),
    isolation:{...yes('headless windowsHide noRecursiveRunDiscovery'),data:F+'/data'},screenshots:screens.map(n=>put(`${F}/${n}.png`)),
    ...yes('sourceInputsUnchanged buildInputsUnchanged workerInputsUnchanged modelHashesUnchanged workerRuntimeUnchanged inputSampleUnchanged jarUnchanged buildReportUnchanged runnerUnchanged'),
    protectedBefore,sourceInputs,buildInputs:inputs,workerInputs:worker,modelHashes:{},restart:{...restart,replays,formalUnchanged:true,cleanDraft:true},
    backendSourceBindings:Object.entries(backend).map(([current,sha256])=>({current,sha256,frozen:B+'/source/'+current})),
    checks:checks(REQUIRED_CHECKS,[{jarSha256:pkg.sha256,sourceFiles:Object.keys(sourceInputs).length,workerFiles:1,inputSha256:sample.sha256},
      {photoId:'photo',projectId:'project',source:{originalSha256:sample.sha256},ingestJobs:['import'],attempts:[cpu('import')]},...results,
      {...restart,replayedRevisions:6,decodedRgbaEqual:true},{modes:2,saves:6,uiExports:6,restarts:1,applyCount:0,records:records.length,noHttpMocks:true,originalUnchanged:true},
      {serviceGenerations:2,serviceRemaining:0,browserRemaining:0,protectedUnchanged,sourceAndWorkerUnchanged:true}])});
}
function hair({put,ui}) {
  put(H+'/runner.mjs',put('scripts/verify-r59-hair-repair-ui.mjs').file);
  put(H+'/pixel-checker.py',put('scripts/verify-r58-hair-pixels.py').file);
  const original=put('verification/r34-edge/original-decoded.png');
  const operations=Array.from({length:21},(_,i)=>({mode:'ADD',opacity:0.5,radiusPixels:3,hardness:1,points:[[i,0]]}));
  const group=Array.from({length:22},(_,i)=>[i,5,3]);
  const protocol={rgbSha256:original.sha256,referenceDisks:{Background:group},limits:{eachBackgroundP95Max:26}};
  const plan=put('verification/r63-hair/strokes.json',{operations}),probe=put('verification/r43-hair-guides/protocol.json',protocol);
  put(H+'/stroke-plan.json',{operations});put(H+'/probe-protocol.json',protocol);
  const values={before:100,after:0,percentile:95,passed:true};
  const quality={hairQualityAccepted:false,visualAcceptance:'REQUIRES_REVIEW',allDisksPassed:true,allProbeGroupsPassed:true,
    probes:{Background:{...values,pixels:11}},disks:group.map(([x,y,radius])=>({...values,group:'Background',center:[x,y],radius,limit:26}))};
  const source={photoId:'id',originalSha256:original.sha256},mask={kind:'ALPHA',version:3,feather:0,inverted:false};
  const strokes=operations.map(({mode,opacity,hardness,radiusPixels},i)=>({mode,opacity,hardness,radius:radiusPixels/4024,points:[[(1370+i)/4024,2080/6024]]}));
  const gestures=operations.map(({mode,opacity,radiusPixels},index)=>({mode,opacity,radiusPixels,index,points:1}));
  put(H+'/baseline-recipe.json',{source,localAdjustments:[{mask}]});
  put(H+'/repaired-recipe.json',{source,localAdjustments:[{mask:{...mask,strokes}}]});
  const size=[4024,6024],png=Buffer.alloc(24);png.write('89504e470d0a1a0a','hex');png.writeUInt32BE(4024,16);png.writeUInt32BE(6024,20);
  const image=n=>put(`${H}/${n}.png`,Buffer.concat([png,Buffer.from(n)]));
  const screenshots=['fine-brush','creative-remains-simple','repaired-on-white','repaired-on-gray','repaired-on-black'].map(image);
  const sheets=['full','head','crown','ear','legs','shoulder'].flatMap(k=>[0,128,255].map(v=>image(k+'-'+v)));
  const beforeExport={...image('baseline'),revisionId:'a'},repairExport={...image('repaired'),revisionId:'b'},after={...image('after-restart'),revisionId:'b'};
  const files=[...screenshots,...sheets,beforeExport,repairExport].map(({file,sha256})=>({file:path.basename(file),sha256}));
  const metrics={size,quality,files,framePixels:4024*6024,strokes:21,changedAlphaPixels:12,changedRgbaPixels:12,rgbChangedPixels:0,outsideBrushChangedPixels:0,
    baselineSourceRgbChanged:0,repairedSourceRgbChanged:0,alphaOracleComponentsBeyondOne:0,outsideRepairRegionChangedPixels:0,shoulderChangedPixels:0};
  put(H+'/pixel-report.json',metrics);
  put(H+'/report.json',{...ui(H),inputs:[original,plan,probe],screenshots,quality,
    fineControls:{presets:[1,3,6,12],...yes('keyboard focusGuard dragGuard settingsNeutral')},checks:checks(HAIR_CHECKS,[
      {size,photoId:'id',projectId:'pid',savedRevision:'a',beforeExport},{gestures,draftOnly:true,inspectionNeutral:true},
      yes('undoOneGesture redoExact escapeCancelled creativeSimplified'),{revision:'b',repairExport,metrics},
      {after,changedPixels:0,transparentPixels:1,partialPixels:2,savedStrokeCount:21}])});
  return {plan:plan.sha256,protocol:probe.sha256,original:original.sha256};
}

function verifyOnly(x,hooks,argv) {
  const pointer=x.read(P),index=x.read(OLD),r=x.audit(hooks,argv);
  assert.equal(r.selected,false);assert.equal(r.qualityComplete,false);assert.equal(r.hairQualityAccepted,false);
  assert.deepEqual(x.read(P),pointer);assert.deepEqual(x.read(OLD),index);
  assert.equal(fs.existsSync(x.local(NEW)),false);assert.equal(fs.existsSync(x.local('releases/r63-web')),false);
  assert.deepEqual(x.parse(r.runDir+'/report.json'),r);
  return r;
}
test('default check-only ignores unrelated frontend directories and binds all receipt stages',t=>{
  const x=fixture(t),r=verifyOnly(x);
  assert.equal(r.status,'passed',r.error);
  assert.deepEqual(r.checks.map(c=>c.name),['inherited-worker','fullweb','workflow','hair']);
  assert.equal(r.checks[2].result.artifacts,31);assert.equal(r.checks[3].result.gestures,21);assert.equal(r.checks[3].result.disks,22);
  assert.equal(r.workerBinding.rerun,false);assert.equal(r.checks[1].result.backendRerun,true);
  assert.equal(x.parse(r.runDir+'/evidence.json').report.sha256,hash(x.read(r.runDir+'/report.json')));
  assert.ok(!Object.keys(r.references).some(p=>p.startsWith('frontend/.run/')||p.startsWith('.run/unrelated/')));
});
const change=(dir,mutate)=>x=>x.edit(dir+'/report.json',mutate);
const metric=mutate=>x=>x.edit(H+'/report.json',r=>{
  const m=r.checks[3].result.metrics;mutate(m);r.quality=m.quality;x.put(H+'/pixel-report.json',m);
});
for(const [description,mutate,expected] of [
  ['untrusted R61 evidence',x=>x.put(OLD,'{}'),/Hash verification\/R61/],
  ['wrong pointer',x=>x.edit(P,p=>p.sha256='wrong'),/R61 pointer/],
  ['changed worker runtime',x=>x.put('worker/studio_worker/a.py','different'),/Worker runtime/],
  ['extra worker test',x=>x.put('worker/tests/b.py'),/Worker tests/],
  ['changed worker suite proof',x=>x.put(W+'worker-full.xml','corrupt'),/Hash .*worker-full.xml/],
  ['untracked frontend config',x=>x.put('frontend/.env.local'),/Frontend inventory/],
  ['changed direct config',x=>x.put('frontend/vite.config.ts','changed'),/Frontend inventory/],
  ['new nested config',x=>x.put('frontend/config/sub/a'),/Frontend inventory/],
  ['changed backend source',x=>x.put('backend/src/a','changed'),/Current backend/],
  ['inherited backend tests',change(B,r=>r.inheritedTests.push('prior')), /Inherited tests/],
  ['filtered backend tests',change(B,r=>r.command.args[1]='-DskipTests=true'),/Filtered backend/],
  ['mismatched packaged static asset',x=>{
    const ref=x.put(B+'/build/'+J,jar('wrong'));x.edit(B+'/report.json',r=>r.webJar.sha256=ref.sha256);
  },/JAR static assets/],
  ['edited backend XML',x=>x.put(B+'/reports/TEST-demo.ProtectedClarityTest.xml','edited'),/Hash .*TEST-/],
  ['pending frontend test',x=>x.edit(B+'/frontend-tests.json',r=>r.numPendingTests=1),/Frontend totals/],
  ['changed builder',x=>x.put('scripts/verify-r43-reliability.mjs','edited'),/Hash .*snapshot/],
  ['missing service identity',change(F,r=>r.identities.shift()),/service pid/],
  ['browser left running',change(F,r=>r.browserCleanup.remaining.push(10)),/Processes remaining/],
  ['reused workflow receipt',change(F,r=>r.build.sha256='older'),/workflow build binding/],
  ['wrong live preview',change(F,r=>r.modes[0].preview.zero=r.modes[0].preview.legacy),/Saved preview/],
  ['modified replay',change(F,r=>r.restart.replays[2].recipe={}),/Replayed recipe/],
  ['missing screenshot',x=>fs.unlinkSync(x.local(F+'/same-jar-restart.png')),/ENOENT/],
  ['modified artifact',x=>x.put(F+'/studio-zero-export.png','changed'),/Hash .*studio-zero-export/],
  ['stale hair receipt',change(H,r=>r.startedAt='2024-01-01'),/stale receipt/],
  ['wrong hair JAR',change(H,r=>r.build.jarSha256='older'),/hair build binding/],
  ['hair service PID not stopped',change(H,r=>r.lifecycle[2].stopped.pop()),/Hair service cleanup/],
  ['hair browser close error',change(H,r=>r.browserCleanupError='failed'),/browserCleanupError/],
  ['changed pixel checker',x=>x.put('scripts/verify-r58-hair-pixels.py','edited'),/Hash .*pixel-checker/],
  ['changed runner snapshot',x=>x.put(H+'/runner.mjs','edited'),/Hash .*runner/],
  ['different plan snapshot',x=>x.put(H+'/stroke-plan.json','{}'),/Hash .*stroke-plan/],
  ['incomplete fine controls',change(H,r=>r.fineControls.keyboard=false),/Fine controls/],
  ['missing opacity',change(H,r=>delete r.checks[1].result.gestures[0].opacity),/Gesture settings/],
  ['wrong stroke count',change(H,r=>r.checks[1].result.gestures.pop()),/stroke count/],
  ['shifted mask',x=>x.edit(H+'/repaired-recipe.json',r=>r.localAdjustments[0].mask.strokes[0].points[0][0]=0),/Stroke endpoint/],
  ['unrelated recipe edit',x=>x.edit(H+'/repaired-recipe.json',r=>r.unrelated=true),/Non-mask recipe/],
  ['tampered replay export',x=>x.put(H+'/after-restart.png','changed'),/Hash .*after-restart/],
  ['replay pixels changed',change(H,r=>r.checks[4].result.changedPixels=1),/Hair replay/],
  ['changed RGB',metric(m=>m.rgbChangedPixels=1),/rgbChangedPixels/],
  ['missing probe',metric(m=>m.quality.disks.pop()),/Disk count/],
  ['misplaced probe',metric(m=>m.quality.disks[1].center=[8,9]),/Disk protocol/],
  ['dishonest disk verdict',metric(m=>m.quality.disks[0].after=255),/Probe outcome/],
  ['accepted quality',metric(m=>m.quality.hairQualityAccepted=true),/quality must remain open/],
  ['completed quality',change(H,r=>r.qualityComplete=true),/Quality acceptance/],
  ['protected data change',x=>x.put('data/new'),/Build protected baseline/],
]) test('rejects '+description,t=>{
  const x=fixture(t);
  mutate(x);
  const r=verifyOnly(x);assert.equal(r.status,'failed');assert.match(r.error,expected);
  assert.equal(fs.existsSync(x.local(r.runDir+'/evidence.json')),false);
});
test('invalid CLI inputs are rejected before creating an audit',t=>{
  const x=fixture(t);
  for (const argv of [[],[...args,args[0]],[...args,'--force'],[...args,'--check-only','--check-only'],
    [...args.slice(0,2),'--hair=.run/r63-hair-repair-ui-../other/report.json']]) assert.throws(()=>x.audit({},argv),/Expected|duplicate|Duplicate/);
});
test('a failed probe remains visible without making a visual acceptance decision',t=>{
  const x=fixture(t);
  metric(({quality:q})=>{q.disks[0].after=255;q.disks[0].passed=false;q.allDisksPassed=false;})(x);
  const r=verifyOnly(x,{},[...args,'--check-only']);assert.equal(r.status,'passed',r.error);
  assert.equal(r.checks.at(-1).result.allDisksPassed,false);assert.equal(r.visualAcceptance,'REQUIRES_REVIEW');
});
test('lock contention releases own locks and preserves the other writer',t=>{
  const x=fixture(t);x.put('.run/r61-selector.lock','busy');
  const r=verifyOnly(x);assert.match(r.error,/EEXIST/);assert.equal(x.read('.run/r61-selector.lock').toString(),'busy');
  for(const n of [59,60,63]) assert.equal(fs.existsSync(x.local(`.run/r${n}-selector.lock`)),false);
});
test('last-minute extra source invalidates the inventory',t=>{
  const x=fixture(t),r=verifyOnly(x,{beforePublish:()=>x.put('frontend/src/new.ts')});
  assert.match(r.error,/File set frontend\/src/);
});
test('late output drift invalidates the written report and leaves no success evidence',t=>{
  const x=fixture(t),r=verifyOnly(x,{beforeEvidence:()=>x.put(H+'/ear-128.png','changed')});
  assert.match(r.error,/Changed input .*ear-128/);assert.equal(r.status,'failed');
  assert.equal(fs.existsSync(x.local(r.runDir+'/evidence.json')),false);
});
test('concurrent pointer update is detected and preserved',t=>{
  const x=fixture(t),r=x.audit({beforePublish:()=>x.put(P,'concurrent')});
  assert.match(r.error,/Concurrent pointer/);assert.equal(x.read(P).toString(),'concurrent');
});
test('check-only never replaces a preexisting R63 index',t=>{
  const x=fixture(t);x.put(NEW,'prior evidence');const r=x.audit();
  assert.equal(r.status,'passed',r.error);assert.equal(x.read(NEW).toString(),'prior evidence');
});
