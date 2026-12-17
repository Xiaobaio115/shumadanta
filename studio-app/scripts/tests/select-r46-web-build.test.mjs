// Run: node --test scripts/tests/select-r46-web-build.test.mjs
// Every selector execution uses a disposable project under os.tmpdir(). No services,
// browser, desktop or real project selection; runtime functions only see fixture paths.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const selectorName = 'scripts/select-r46-web-build.mjs';
const selectorSource = fs.readFileSync(path.join(project, selectorName), 'utf8');
const runtimeSource = fs.readFileSync(path.join(project, 'scripts/runtime-build.mjs'), 'utf8');
const environmentSource = fs.readFileSync(path.join(project, 'scripts/environment.mjs'), 'utf8');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const withoutImports = source => source.replace(/^import .+;\r?\n/gm, '');
const keyboard = [
  {name:'K01 Tab reaches labelled whole-mask handle and one-pixel movement has one undo', result:{dx:1/800, displayPixelStep:1, allContoursAligned:true, oneUndo:true}},
  {name:'K02 focused interior vertex uses one-pixel arrows and ten-pixel Shift arrows', result:{vertex:0, pixelSteps:[1,10], exteriorUnchanged:true}},
  {name:'K03 invalid interior-vertex crossing is announced without a history entry', result:{acceptedBeforeRejection:4, repeatedInvalidUnchanged:true, invalidAddsNoHistory:true}},
  {name:'K04 whole-mask boundary clamp does not add no-op undo entries', result:{clampedAt:27, noOpAddsNoHistory:true}},
  {name:'K05 modified and composing arrows cannot move masks or switch photos', result:{guardedArrowVariants:4, inputIsolated:true}}
];
const expectedUiIds = [...Array.from({length:7}, (_, i) => 'U0' + (i + 1)), ...keyboard.map(c => c.name.slice(0,3))];
const hints = [
  {name:'U01 UI imports real image and closes a rough four-point selection',result:{photoId:'photo',projectId:'project',savedRevision:'initial'}},
  {name:'H01 visible foreground marker and radius align with source; Escape retains hints without draft writes',result:{geometry:{center:[620/1200,310/900],offset:[0,0],radius:9},noDraftWrite:true}},
  {name:'H02 conflicting real hints fail explicitly and retain markers and original draft',result:{jobId:'conflict',errorCode:'INVALID_OBJECT_HINTS',retainedHints:true}},
  {name:'H03 pointer drag and Space pan cannot create accidental hints',result:{noAccidentalHints:true,pan:[20,10]}},
  {name:'H04 real v3 applies a hole-preserving result once with undo and redo',result:{selectionRequest:{analysisVersion:'grabcut-object-v3',points:[[.1,.1],[.9,.1],[.9,.9],[.1,.9]],hints:[{kind:'foreground',x:.6,y:.3,radius:.01},{kind:'background',x:.5,y:.5,radius:.02}]},coverage:{hole:false,ring:true},oneUndo:true,transientHintsCleared:true}},
  {name:'H05 clear and mode switch discard transient hints while sharing the exact result draft',result:{sharedDraft:true,transientHintsCleared:true,creativeProfessionalControlsHidden:true}},
  {name:'U06 save and reload retain both contours and UI PNG export completes',result:{savedRevision:'saved',reloadedContours:true}},
  {name:'H06 backend restart preserves polygon v2 and produces pixel-identical export',result:{savedRevision:'saved',identicalPixels:true}},
  {name:'U07 professional canvas stays usable in three desktop sizes without page errors',result:{layouts:[[1024,768],[1440,900],[1920,1080]].map(([width,height])=>({width,height,scrollWidth:width,canvas:{width:500,height:500}}))}}
];
const expectedHintIds = hints.map(c=>c.name.slice(0,3));
const hintRow = (f,id) => f.hintsUi.checks.find(c=>c.name.startsWith(id+' '));
const protectedNames = ['data/official.txt','backend/target/old.jar','frontend/dist/old.js'];

function fixture(t, {previous = true} = {}) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'r46-selector-test-'));
  t.after(() => {
    const resolved = fs.realpathSync(root);
    assert.equal(path.dirname(resolved), temp);
    assert.ok(path.basename(resolved).startsWith('r46-selector-test-'));
    fs.rmSync(resolved, {recursive:true, force:true});
  });
  const file = name => path.join(root, name);
  const write = (name, bytes) => { fs.mkdirSync(path.dirname(file(name)), {recursive:true}); fs.writeFileSync(file(name), bytes); };
  const json = (name, value) => write(name, JSON.stringify(value, null, 2) + '\n');
  const digest = name => hash(fs.readFileSync(file(name)));
  const manifest = names => Object.fromEntries(names.map(name => [name,digest(name)]));
  const run = '.run/full-web';
  const fullPath = run + '/report.json';
  const httpPath = '.run/r44-selection-holes-api-fixture/report.json';
  const uiPath = '.run/r45-selection-keyboard-ui-fixture/report.json';
  const hintsPath = '.run/r46-object-hints-ui-fixture/report.json';
  const workerPath = '.run/r44-worker-fixture/report.json';
  write(selectorName, selectorSource);
  write('scripts/runtime-build.mjs', runtimeSource);
  write('scripts/environment.mjs', environmentSource);
  for (const name of protectedNames) write(name, 'protected:' + name);
  const backendNames = ['backend/src/main/App.java','backend/src/test/AppTest.java','database/migrations/001.sql','contracts/fixtures/recipe.json','backend/pom.xml'];
  for (const name of backendNames) write(name, 'source:' + name);
  write('backend/src/main/resources/static/legacy.js','live static excluded');
  const frontendNames = ['frontend/src/main.ts','frontend/public/icon.svg'];
  for (const name of frontendNames) write(name, 'frontend:' + name);
  const frozenNames = backendNames.map(name => {
    const target = run + '/source/' + (name === 'backend/pom.xml' ? 'backend/pom.original.xml' : name);
    write(target, fs.readFileSync(file(name)));
    return target;
  });
  for (const name of ['backend/pom.xml','backend/src/main/resources/static/bundle.js']) {
    const target = run + '/source/' + name;
    write(target, 'generated:' + name); frozenNames.push(target);
  }
  const workerSources = ['worker/studio_worker/main.py'];
  const workerBytecode = ['worker/studio_worker/__pycache__/main.pyc'];
  for (const name of [...workerSources, ...workerBytecode]) write(name, 'worker:' + name);
  const jar = run + '/build/studio-backend-0.1.0.jar';
  write(jar, 'fixture JAR: never executed');
  const jarHash = digest(jar);
  const destination = 'releases/r46-web/' + jarHash.slice(0,16) + '/studio-backend-0.1.0.jar';
  const suite = run + '/TEST-App.xml';
  write(suite, '<testsuite tests="2" failures="0" errors="0" skipped="0"></testsuite>');
  const totals = {tests:2, failures:0, errors:0, skipped:0};
  const build = {status:'passed', runDir:run, exitStatus:0, inputs:manifest(frozenNames), frontendInputs:manifest(frontendNames),
    sourceCopyUnchanged:true, frontendInputsUnchanged:true, protectedBuildsUnchanged:true, officialDataUnchanged:true,
    webJar:{path:jar,sha256:jarHash}, totals, suites:[{file:suite,sha256:digest(suite),...totals}],
    protectedBefore:{'backend/target':manifest(['backend/target/old.jar']), 'frontend/dist':manifest(['frontend/dist/old.js'])},
    officialDataBefore:manifest(['data/official.txt'])};
  json(run + '/frontend-tests.json', {success:true,numTotalTests:3,numPassedTests:3,numFailedTests:0,numPendingTests:0,numTodoTests:0});
  json(fullPath, build);
  const protection = {'data':true,'backend/target':true,'frontend/dist':true};
  const http = {status:'passed',runDir:path.posix.dirname(httpPath),scope:'R44 selection holes HTTP',
    build:{report:fullPath,reportSha256:digest(fullPath),jar,jarSha256:jarHash},
    checks:Array.from({length:8}, (_, i) => ({name:'H0' + (i+1) + ' HTTP fixture',passed:true})),
    portReleased:true, protectedUnchanged:{...protection, 'worker/studio_worker':true},
    protectedBefore:{'worker/studio_worker':manifest([...workerSources,...workerBytecode])}};
  const ui = {status:'passed',runDir:path.posix.dirname(uiPath),scope:'Real packaged UI: R45 polygon keyboard precision, plus R44 holes',
    limits:['Headless Edge; no visible browser or desktop application'],pageErrors:[],
    build:{report:fullPath,sha256:digest(fullPath),jar,jarSha256:jarHash},
    checks:[...Array.from({length:7}, (_, i) => ({name:'U0' + (i+1) + ' UI fixture',passed:true})),...keyboard.map(c => ({...clone(c),passed:true}))],
    portReleased:true,selectedBuildUnchanged:true,protectedUnchanged:protection,
    workerSources:manifest(workerSources),workerBytecodeBefore:manifest(workerBytecode),workerBytecodeAfter:manifest(workerBytecode),
    workerSourcesUnchanged:true,workerBytecodeUnchanged:true};
  const hintsUi = {...clone(ui),runDir:path.posix.dirname(hintsPath),
    scope:'Real packaged UI: explicit foreground/background hints, transient input, conflict recovery, shared drafts, restart and export',
    checks:hints.map(c=>({...clone(c),passed:true}))};
  const exports = ['saved.png','restarted.png'].map(name=>hintsUi.runDir+'/'+name);
  for(const [i,name] of exports.entries()) write(name,'fixture PNG with ICC creation second '+i);
  for(const [i,id] of ['U06','H06'].entries()) hintsUi.checks.find(c=>c.name.startsWith(id+' ')).result.exported={file:exports[i],sha256:digest(exports[i]),revisionId:'saved'};
  hintsUi.checks.find(c=>c.name.startsWith('H06 ')).result.comparison={
    beforeFileSha256:digest(exports[0]),afterFileSha256:digest(exports[1]),width:1200,height:900,changedPixels:0,maxChannelDifference:0,
    rgbaSha256Before:hash('same fixture RGBA'),rgbaSha256After:hash('same fixture RGBA'),
    iccBytesBefore:588,iccBytesAfter:588,iccDifferingOffsets:[35],iccEqualIgnoringCreationTime:true,nonIccMetadataEqual:true};
  const workerRuntime = [...workerSources,'worker/requirements.txt','worker/models/model.onnx'];
  const workerTests = ['worker/tests/test_object.py','worker/tests/test_hints.py','worker/tests/helper.py'];
  for(const name of [...workerRuntime.slice(1),...workerTests]) write(name,'worker fixture:'+name);
  const workerLog = path.posix.dirname(workerPath)+'/tests.log', workerXml = path.posix.dirname(workerPath)+'/tests.xml';
  write(workerLog,'.. [100%]\n2 passed in 0.02s\n');
  write(workerXml,'<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" tests="2" failures="0" errors="0" skipped="0"><testcase classname="tests.test_object" name="test_object" time="0.01"/><testcase classname="tests.test_hints" name="test_hints" time="0.01"/></testsuite></testsuites>');
  const workerFull = {status:'passed',runDir:path.posix.dirname(workerPath),exitCode:0,tests:2,failures:0,errors:0,skipped:0,
    runtimeFilesUnchanged:true,testFilesUnchanged:true,runtimeFileHashes:manifest(workerRuntime),testFileHashes:manifest(workerTests),evidenceHashes:manifest([workerLog,workerXml])};
  const rehashWorkerEvidence=()=>{workerFull.evidenceHashes=manifest([workerLog,workerXml]);};
  const pointer = 'releases/current-web-build.json', oldJar = 'releases/r44-web/previous/studio-backend-0.1.0.jar';
  write(oldJar,'old selected R44 fixture');
  if (previous) json(pointer, {version:1,databaseVersion:4,jar:oldJar,sha256:digest(oldJar),selectedAt:'old',sourceReceipt:'old fixture'});
  const originalPointer = previous ? fs.readFileSync(file(pointer)) : null;
  const protectedHashes = manifest([...protectedNames,oldJar]);
  const save = () => { json(fullPath,build); if(Object.hasOwn(http.build,'reportSha256')) http.build.reportSha256=digest(fullPath); if(Object.hasOwn(ui.build,'sha256')) ui.build.sha256=digest(fullPath); json(httpPath,http); json(uiPath,ui); if(Object.hasOwn(hintsUi.build,'sha256')) hintsUi.build.sha256=digest(fullPath); json(hintsPath,hintsUi); json(workerPath,workerFull); };
  save();
  const f = {root,file,write,json,digest,manifest,build,http,ui,fullPath,httpPath,uiPath,run,jar,jarHash,destination,suite,pointer,oldJar,originalPointer,save,
    hintsUi,hintsPath,workerFull,workerPath,workerRuntime,workerTests,workerLog,workerXml,rehashWorkerEvidence,exports,
    args:[fullPath,httpPath,uiPath,hintsPath,workerPath], selectCalls:0, resolveCalls:0, protectedHashes};
  f.assertPointer = () => {
    if (originalPointer === null) assert.equal(fs.existsSync(file(pointer)),false);
    else assert.deepEqual(fs.readFileSync(file(pointer)),originalPointer);
  };
  f.assertProtected = () => assert.deepEqual(manifest(Object.keys(protectedHashes)),protectedHashes);
  return f;
}

function execute(f, hooks = {}) {
  // Evaluate the real sources with an explicitly injected temporary project root.
  // No importing environment.mjs, spawning Node children or invoking project CLI.
  const runtime = vm.runInNewContext(withoutImports(runtimeSource).replace(/^export /gm,'') + '\n({resolveRuntimeBuild,selectWebBuild});',
    {fs,path,createHash,root:f.root}, {filename:'fixture/runtime-build.mjs'});
  const messages = [];
  const fakeProcess = {argv:['node',selectorName,...f.args],exitCode:0};
  const testFs = new Proxy(fs, {get(target, key) {
    if (key === 'copyFileSync' && hooks.afterCopy) return (...args) => { const result = target.copyFileSync(...args); hooks.afterCopy(f); return result; };
    return target[key];
  }});
  vm.runInNewContext(withoutImports(selectorSource), {
    fs:testFs,path,createHash,randomUUID,root:f.root,Buffer,process:fakeProcess,
    console:{log:message=>messages.push(message),error:message=>messages.push(message)},
    selectWebBuild:(jar, options) => {
      assert.equal(options.projectRoot,f.root);
      assert.equal(jar,f.file(f.destination));
      f.selectCalls++;
      const selected = runtime.selectWebBuild(jar,options);
      hooks.afterSelect?.(f,selected);
      return selected;
    },
    resolveRuntimeBuild:options => {
      assert.equal(options.projectRoot,f.root);
      f.resolveCalls++;
      if (f.selectCalls) hooks.afterResolve?.(f);
      return runtime.resolveRuntimeBuild(options);
    }
  }, {filename:selectorName, timeout:15000});
  const runs = fs.readdirSync(f.file('.run')).filter(name => name.startsWith('r46-web-release-'));
  assert.ok(runs.length <= 1);
  return {code:fakeProcess.exitCode, messages, report:runs.length ? JSON.parse(fs.readFileSync(f.file('.run/' + runs[0] + '/report.json'))) : null};
}
function reject(t, mutate, expected, hooks) {
  const f = fixture(t);
  mutate(f); f.save();
  const result = execute(f,hooks);
  assert.equal(result.code,1,result.report.error ?? 'Unexpected selector acceptance');
  assert.equal(result.report.status,'failed');
  assert.match(result.report.error,expected);
  assert.equal(f.selectCalls,0);
  assert.equal(result.report.selected,false);
  f.assertPointer(); f.assertProtected();
  return {f,...result};
}

test('valid R46 hints 9/9 + keyboard 12/12 + HTTP 8/8 + full Worker selects only a temporary R46 artifact', t => {
  const f = fixture(t);
  const {code,report} = execute(f);
  assert.equal(code,0,report.error);
  assert.equal(report.status,'passed'); assert.equal(f.selectCalls,1);
  assert.equal(report.target.path,f.destination); assert.equal(report.target.copied,true);
  assert.deepEqual(report.ui.checkIds,expectedUiIds); assert.equal(report.ui.checks,12);
  assert.deepEqual(report.http.checkIds,Array.from({length:8},(_,i)=>'H0'+(i+1)));
  assert.deepEqual(report.hintsUi.checkIds,expectedHintIds); assert.equal(report.hintsUi.checks,9);
  assert.notEqual(f.digest(f.exports[0]),f.digest(f.exports[1]));
  assert.deepEqual(report.hintsUi.exportComparison,hintRow(f,'H06').result.comparison);
  assert.equal(report.workerFull.tests,2); assert.equal(report.workerFull.testModules,2);
  assert.equal(report.workerFull.currentInputsMatched,true); assert.equal(Object.keys(report.inputReports).length,5);
  assert.equal(report.http.checks,8); assert.equal(report.sourceMatch.matched,true);
  assert.deepEqual(report.backendTests,f.build.totals); assert.equal(report.frontendTests.total,3);
  assert.deepEqual(report.revalidations.map(r=>[r.stage,r.passed]),[['before-copy',true],['before-select',true],['after-select',true]]);
  assert.equal(report.workerSourcesUnchanged,true); assert.equal(report.workerBytecodeUnchanged,true);
  assert.equal(f.digest(f.destination),f.jarHash); f.assertProtected();
  const pointer = JSON.parse(fs.readFileSync(f.file(f.pointer)));
  assert.equal(pointer.jar,f.destination); assert.equal(pointer.sourceReceipt,report.runDir+'/report.json');
  assert.deepEqual(fs.readFileSync(f.file(report.previousPointer.backup)),f.originalPointer);
});

test('matching explicit ids, shuffled check order, and sha256/reportSha256 aliases are accepted', t => {
  const f=fixture(t);
  for(const receipt of [f.http,f.ui]) for(const c of receipt.checks) c.id=c.name.slice(0,3);
  f.ui.checks.reverse(); f.http.build.sha256=f.http.build.reportSha256; f.save();
  const {code,report}=execute(f); assert.equal(code,0,report.error); f.assertProtected();
});

test('an identical existing temporary release JAR is reused without overwrite', t => {
  const f=fixture(t); f.write(f.destination,fs.readFileSync(f.file(f.jar)));
  const {code,report}=execute(f); assert.equal(code,0,report.error);
  assert.equal(report.target.reused,true); assert.equal(report.target.copied,false); f.assertProtected();
});

for (const key of ['K01','K02','K03','K04','K05']) {
  const row = f => f.ui.checks.find(c=>c.name.startsWith(key+' '));
  test('rejects missing '+key, t => reject(t,f=>{f.ui.checks=f.ui.checks.filter(c=>!c.name.startsWith(key+' '));},/requires exactly 12\/12/));
  test('rejects legacy U evidence disguised as '+key+' by id', t => reject(t,f=>Object.assign(row(f),{id:key,name:'U01 copied legacy check',result:{}}),/conflicting check identity/));
  test('rejects '+key+' prefix attached to a legacy name', t => reject(t,f=>{row(f).name=key+' UI imports image';},/not the R45 keyboard check/));
  test('rejects '+key+' without keyboard result', t => reject(t,f=>{delete row(f).result;},/keyboard result evidence/));
  test('rejects '+key+' with a copied legacy result', t => reject(t,f=>{row(f).result={savedRevision:'old',allContoursAligned:true};},/keyboard result evidence/));
  test('rejects '+key+' with only an id and no name', t => reject(t,f=>{const c=row(f);c.id=key;delete c.name;},/not the R45 keyboard check/));
  test('rejects failed '+key+' despite passed status', t => reject(t,f=>Object.assign(row(f),{passed:false,status:'passed'}),/did not pass/));
}

const badResults = [
  ['K01','dx',0],['K01','dx','0.01'],['K01','displayPixelStep',10],['K01','allContoursAligned',false],['K01','oneUndo',false],
  ['K02','vertex',-1],['K02','pixelSteps',[1,1]],['K02','pixelSteps',[1,10,100]],['K02','exteriorUnchanged',false],
  ['K03','acceptedBeforeRejection',0],['K03','acceptedBeforeRejection',50],['K03','repeatedInvalidUnchanged',false],['K03','invalidAddsNoHistory',false],
  ['K04','clampedAt',0],['K04','clampedAt',120],['K04','noOpAddsNoHistory',false],
  ['K05','guardedArrowVariants',3],['K05','inputIsolated',false]
];
for(const [key,field,value] of badResults) test('rejects invalid '+key+'.'+field+'='+JSON.stringify(value),t=>reject(t,f=>{f.ui.checks.find(c=>c.name.startsWith(key+' ')).result[field]=value;},/keyboard result evidence/));

const badCoverage = [
  ['R44 UI 7/7',f=>{f.ui.checks=f.ui.checks.slice(0,7);f.ui.runDir='.run/r44-selection-holes-ui-old';f.ui.scope='R44 UI';},/requires exactly 12\/12/],
  ['R44 identity even when padded to 12',f=>{f.ui.runDir='.run/r44-selection-holes-ui-old';f.ui.scope='R44 UI';},/R45 keyboard UI receipt/],
  ['R44 scope copied into an R45 folder',f=>{f.ui.scope='R44 selection holes UI';},/R45 keyboard UI receipt/],
  ['R45 scope added to an R44 folder',f=>{f.ui.runDir='.run/r44-selection-holes-ui-old';},/R45 keyboard UI receipt/],
  ['UI report outside its declared runDir',f=>{f.ui.runDir='.run/r45-selection-keyboard-ui-another';},/R45 keyboard UI receipt/],
  ['12 anonymous UI checks',f=>{f.ui.checks=f.ui.checks.map((c,i)=>({name:'check '+i,passed:true}));},/check identity/],
  ['12 U checks without K',f=>{f.ui.checks=f.ui.checks.map((c,i)=>({name:'U'+String(i+1).padStart(2,'0')+' legacy',passed:true}));},/check identity/],
  ['duplicate K replacing U',f=>{f.ui.checks[0]=clone(f.ui.checks[7]);},/duplicate check name/],
  ['duplicate U id with different description',f=>{f.ui.checks[0].name='U02 alternate';},/requires exactly U01/],
  ['noncanonical K1',f=>{f.ui.checks[7].name=f.ui.checks[7].name.replace('K01','K1');},/check identity/],
  ['K01evil',f=>{f.ui.checks[7].name=f.ui.checks[7].name.replace('K01 ','K01evil ');},/check identity/],
  ['hidden UI id conflict',f=>{f.ui.checks[7].id='K02';},/conflicting check identity/],
  ['extra UI check',f=>{f.ui.checks.push({name:'K06 extra',passed:true});},/requires exactly 12\/12/],
  ['HTTP 7/8',f=>{f.http.checks.pop();},/requires exactly 8\/8/],
  ['HTTP anonymous 8/8',f=>{f.http.checks=f.http.checks.map((c,i)=>({name:'HTTP '+i,passed:true}));},/check identity/],
  ['HTTP duplicate H id',f=>{f.http.checks[0].name='H02 duplicate';},/requires exactly H01/],
  ['HTTP H09 instead of H08',f=>{f.http.checks[7].name='H09 unexpected';},/check identity/],
  ['failed HTTP startup receipt',f=>{f.http.status='failed';f.http.error='backend startup failed';},/HTTP: status must be passed/],
  ['HTTP receipt with cleanup failure',f=>{f.http.cleanupErrors=['backend not stopped'];},/failure evidence/],
  ['UI skipped check',f=>{f.ui.checks[7].skipped=true;},/did not pass/],
  ['UI page errors',f=>{f.ui.pageErrors=['page error'];},/failure evidence/],
  ['unreleased HTTP port',f=>{f.http.portReleased=false;},/portReleased must be true/],
  ['unreleased UI port',f=>{f.ui.portReleased=false;},/portReleased must be true/],
  ['missing unchanged UI selection',f=>{delete f.ui.selectedBuildUnchanged;},/selectedBuildUnchanged must be true/],
  ['contradictory headless flag',f=>{f.ui.headless=false;},/headless execution/],
  ['contradictory browser headless flag',f=>{f.ui.browser={headless:false};},/headless execution/],
  ['missing headless declaration',f=>{f.ui.limits=[];},/headless execution/]
];
for(const [name,mutate,error] of badCoverage) test('rejects '+name,t=>reject(t,mutate,error));

const badBindings = [
  ['HTTP missing receipt hash',f=>{delete f.http.build.reportSha256;},/missing full-web receipt hash/],
  ['HTTP conflicting receipt hash aliases',f=>{f.http.build.sha256='0'.repeat(64);},/receipt hash mismatch/],
  ['UI conflicting receipt hash aliases',f=>{f.ui.build.reportSha256='0'.repeat(64);},/receipt hash mismatch/],
  ['HTTP different build receipt',f=>{f.http.build.report='.run/other/report.json';},/different full-web receipt/],
  ['UI different build receipt',f=>{f.ui.build.report='.run/other/report.json';},/different full-web receipt/],
  ['HTTP different JAR hash',f=>{f.http.build.jarSha256='0'.repeat(64);},/HTTP: JAR hash mismatch/],
  ['UI different JAR bytes',f=>{f.write('.run/other.jar','wrong');f.ui.build.jar='.run/other.jar';},/UI: JAR hash mismatch/],
  ['mutated candidate JAR',f=>{f.write(f.jar,'changed JAR');},/candidate JAR hash mismatch/],
  ['frozen source changed',f=>{f.write(f.run+'/source/backend/src/main/App.java','changed');},/frozen source copy/],
  ['live backend source changed',f=>{f.write('backend/src/main/App.java','changed');},/Current backend/],
  ['live backend test added',f=>{f.write('backend/src/test/NewTest.java','new');},/Current backend/],
  ['live POM changed',f=>{f.write('backend/pom.xml','changed');},/Current backend/],
  ['migration changed',f=>{f.write('database/migrations/001.sql','changed');},/Current backend/],
  ['contract fixture changed',f=>{f.write('contracts/fixtures/recipe.json','changed');},/Current backend/],
  ['frontend src changed',f=>{f.write('frontend/src/main.ts','changed');},/Current frontend/],
  ['frontend public removed',f=>{fs.unlinkSync(f.file('frontend/public/icon.svg'));},/Current frontend/],
  ['missing generated POM manifest',f=>{const p=f.run+'/source/backend/pom.xml';delete f.build.inputs[p];fs.unlinkSync(f.file(p));},/missing generated\/original POM/],
  ['backend suite hash mismatch',f=>{f.write(f.suite,'changed');},/backend suite: hash mismatch/],
  ['backend test totals mismatch',f=>{f.build.totals.tests++;},/backend totals/],
  ['backend tests skipped',f=>{f.build.totals.skipped=1;},/skipped must be zero/],
  ['frontend tests pending',f=>{f.json(f.run+'/frontend-tests.json',{success:true,numTotalTests:3,numPassedTests:2,numFailedTests:0,numPendingTests:1,numTodoTests:0});},/frontend tests are not all passed/],
  ['missing frontend result',f=>{fs.unlinkSync(f.file(f.run+'/frontend-tests.json'));},/ENOENT/],
  ['missing Worker hashes despite unchanged flags',f=>{delete f.ui.workerSources;},/missing recognizable Worker sources hashes/],
  ['missing bytecode hashes despite unchanged flags',f=>{delete f.ui.workerBytecodeBefore;delete f.ui.workerBytecodeAfter;},/missing recognizable Worker bytecode hashes/],
  ['Worker source changed',f=>{f.write('worker/studio_worker/main.py','changed');},/protected baseline worker/],
  ['Worker bytecode added',f=>{f.write('worker/studio_worker/new.pyc','new');},/protected baseline worker/],
  ['conflicting Worker snapshots',f=>{f.ui.workerSourcesAfter={'main.py':'0'.repeat(64)};},/workerSourcesAfter/],
  ['false Worker source unchanged',f=>{f.ui.workerSourcesUnchanged=false;},/workerSourcesUnchanged must be true/],
  ['false Worker bytecode unchanged',f=>{f.ui.workerBytecodeUnchanged=false;},/workerBytecodeUnchanged must be true/],
  ['missing protected directory evidence',f=>{delete f.http.protectedUnchanged.data;},/missing protectedUnchanged\[data\]/],
  ['false protected directory evidence',f=>{f.ui.protectedUnchanged.data=false;},/must be true/],
  ['historical official data mismatch',f=>{f.build.officialDataBefore['data/official.txt']='0'.repeat(64);},/official data baseline/],
  ['historical target mismatch',f=>{f.build.protectedBefore['backend/target']['backend/target/old.jar']='0'.repeat(64);},/protected baseline backend/],
  ['existing release prefix collision',f=>{f.write(f.destination,'collision');},/refusing overwrite/],
  ['temporary runtime pointer already present',f=>{f.write(f.pointer+'.tmp','unowned temporary pointer');},/temporary pointer already exists/],
  ['source path leaves project',f=>{f.build.webJar.path='../outside.jar';},/Path leaves project/],
  ['receipt path leaves project',f=>{f.args[1]='../outside.json';},/Path leaves project/],
  ['same HTTP and UI receipt',f=>{f.args[2]=f.args[1];},/Five distinct receipts/]
];
for(const [name,mutate,error] of badBindings) test('preserves R44 guard: '+name,t=>reject(t,mutate,error));

function inherit(f) {
  const parentRun='.run/inherited-backend';
  const inherited=clone(f.build); inherited.runDir=parentRun; inherited.inputs={};
  for(const [name,digest] of Object.entries(f.build.inputs)) {
    const destination=name.replace(f.run+'/source/',parentRun+'/source/');
    f.write(destination,fs.readFileSync(f.file(name))); inherited.inputs[destination]=digest;
  }
  const parent=parentRun+'/report.json'; f.json(parent,inherited);
  f.build.backendTestEvidence={kind:'inherited-exact-inputs',report:parent,sha256:f.digest(parent),totals:clone(inherited.totals)};
  f.build.suites=[];
  return {parent,inherited};
}
test('accepts inherited backend tests only for exact frozen backend inputs and totals',t=>{
  const f=fixture(t); inherit(f); f.save(); const {code,report}=execute(f); assert.equal(code,0,report.error); f.assertProtected();
});
test('rejects inherited backend source mismatch even with correct parent receipt hash',t=>reject(t,f=>{
  const {parent,inherited}=inherit(f); const p=inherited.runDir+'/source/backend/src/main/App.java';
  f.write(p,'different parent source'); inherited.inputs[p]=f.digest(p); f.json(parent,inherited); f.build.backendTestEvidence.sha256=f.digest(parent);
},/inherited backend inputs/));
test('rejects inherited backend receipt hash mismatch',t=>reject(t,f=>{inherit(f);f.build.backendTestEvidence.sha256='0'.repeat(64);},/inherited backend receipt: hash mismatch/));
test('rejects inherited backend test totals mismatch',t=>reject(t,f=>{inherit(f);f.build.backendTestEvidence.totals.tests++;},/inherited totals differ/));

for(const [name,mutate,error] of [
  ['frontend source',f=>f.write('frontend/src/main.ts','late change'),/Current frontend/],
  ['HTTP receipt',f=>f.write(f.httpPath,'{}'),/Referenced file changed/],
  ['UI receipt',f=>f.write(f.uiPath,'{}'),/Referenced file changed/],
  ['runtime implementation',f=>f.write('scripts/runtime-build.mjs','late change'),/Referenced file changed/],
  ['Worker source',f=>f.write('worker/studio_worker/main.py','late change'),/Worker|worker/],
  ['candidate JAR',f=>f.write(f.jar,'late change'),/candidate JAR changed/],
  ['release JAR',f=>f.write(f.destination,'late change'),/Release copy hash mismatch/]
]) test('revalidates '+name+' after copy before selection',t=>{
  const f=fixture(t); const {code,report}=execute(f,{afterCopy:mutate});
  assert.equal(code,1);assert.match(report.error,error);assert.equal(f.selectCalls,0);f.assertPointer();f.assertProtected();
});

for(const previous of [true,false]) test('rolls back owned pointer after final verification fails, previous='+previous,t=>{
  const f=fixture(t,{previous}); const {code,report}=execute(f,{afterSelect:f=>f.write('frontend/src/main.ts','late mutation')});
  assert.equal(code,1);assert.equal(f.selectCalls,1);assert.equal(report.selected,false);
  assert.equal(report.rollback.status,'passed');assert.equal(report.rollback.previousPointerRestored,true);
  assert.match(report.error,/Current frontend/);f.assertPointer();f.assertProtected();
});
test('restores owned pointer when runtime resolution fails after selecting',t=>{
  const f=fixture(t);const {code,report}=execute(f,{afterResolve:()=>{throw new Error('injected runtime resolution failure');}});
  assert.equal(code,1);assert.equal(report.rollback.status,'passed');f.assertPointer();f.assertProtected();
});
test('refuses rollback when a concurrent writer owns the pointer',t=>{
  const f=fixture(t);const other=Buffer.from('{"other":"owner"}\n');
  const {code,report}=execute(f,{afterSelect:f=>f.write(f.pointer,other)});
  assert.equal(code,1);assert.equal(report.rollback.status,'failed');assert.match(report.rollback.error,/pointer no longer belongs/);
  assert.deepEqual(fs.readFileSync(f.file(f.pointer)),other);f.assertProtected();
});
test('refuses to select over a concurrent pointer update',t=>{
  const f=fixture(t);const other=Buffer.from('{"other":"owner"}\n');
  const {code,report}=execute(f,{afterCopy:f=>f.write(f.pointer,other)});
  assert.equal(code,1);assert.equal(f.selectCalls,0);assert.match(report.error,/pointer changed concurrently/);
  assert.deepEqual(fs.readFileSync(f.file(f.pointer)),other);f.assertProtected();
});
for(const name of ['data/new-empty','backend/target/new-empty','frontend/dist/new-empty']) test('detects protected empty directory added during selection: '+name,t=>{
  const f=fixture(t);const {code,report}=execute(f,{afterSelect:f=>fs.mkdirSync(f.file(name))});
  assert.equal(code,1);assert.match(report.error,/changed during release/);assert.equal(report.rollback.status,'passed');f.assertPointer();f.assertProtected();
});
test('detects a previously selected JAR mutation and rolls back only the pointer',t=>{
  const f=fixture(t);const {code,report}=execute(f,{afterSelect:f=>f.write(f.oldJar,'external mutation')});
  assert.equal(code,1);assert.match(report.error,/Previously selected JAR changed/);assert.equal(report.rollback.status,'passed');f.assertPointer();
});

for(const [label,name] of [['receipt parent','.run/r45-selection-keyboard-ui-fixture'],['release parent','releases/r46-web'],['protected root','frontend/dist'],['Worker parent','worker/studio_worker']]) {
  test('rejects directory symlink/junction at '+label,t=>{
    const f=fixture(t);const original=f.file(name), target=f.file('link-target');
    if(fs.existsSync(original)) fs.renameSync(original,target); else fs.mkdirSync(target);
    fs.symlinkSync(target,original,process.platform==='win32'?'junction':'dir');
    const {code,report}=execute(f);assert.equal(code,1);assert.match(report.error,/Linked or special path rejected/);
    assert.equal(f.selectCalls,0);f.assertPointer();
  });
}
for(const arg of [['--help'],[],['--unexpected']]) test('CLI '+JSON.stringify(arg)+' never selects or creates a release receipt',t=>{
  const f=fixture(t);f.args=arg;const {code,report}=execute(f);
  assert.equal(code,arg[0]==='--help'?0:1);assert.equal(report,null);assert.equal(f.selectCalls,0);f.assertPointer();f.assertProtected();
});


// R46 additions exercise only local fixture receipts and disposable artifacts.
for (const id of expectedHintIds) {
  test('rejects missing hint UI '+id,t=>reject(t,f=>{f.hintsUi.checks=f.hintsUi.checks.filter(c=>!c.name.startsWith(id+' '));},/requires exactly 9\/9/));
  test('rejects hint UI '+id+' with legacy name',t=>reject(t,f=>{hintRow(f,id).name=id+' legacy copied check';},/not the R46 hints check/));
  test('rejects hint UI '+id+' without result',t=>reject(t,f=>{delete hintRow(f,id).result;},/hint result evidence/));
  test('rejects failed hint UI '+id,t=>reject(t,f=>{hintRow(f,id).passed=false;},/did not pass/));
}
const badHints = [
  ['U01 missing photo',f=>{delete hintRow(f,'U01').result.photoId;}],
  ['H01 marker center',f=>{hintRow(f,'H01').result.geometry.center=[.5,.5];}],
  ['H01 marker radius',f=>{hintRow(f,'H01').result.geometry.radius=10;}],
  ['H01 marker offset',f=>{hintRow(f,'H01').result.geometry.offset=[0,1];}],
  ['H01 draft mutation',f=>{hintRow(f,'H01').result.noDraftWrite=false;}],
  ['H02 generic error',f=>{hintRow(f,'H02').result.errorCode='BAD_REQUEST';}],
  ['H02 missing job',f=>{delete hintRow(f,'H02').result.jobId;}],
  ['H02 hints discarded',f=>{hintRow(f,'H02').result.retainedHints=false;}],
  ['H03 no pan',f=>{hintRow(f,'H03').result.pan=[0,0];}],
  ['H03 accidental hint',f=>{hintRow(f,'H03').result.noAccidentalHints=false;}],
  ['H04 wrong version',f=>{hintRow(f,'H04').result.selectionRequest.analysisVersion='grabcut-object-v2';}],
  ['H04 extra request field',f=>{hintRow(f,'H04').result.selectionRequest.extra=true;}],
  ['H04 invalid point',f=>{hintRow(f,'H04').result.selectionRequest.points[0]=[null,.5];}],
  ['H04 missing foreground',f=>{hintRow(f,'H04').result.selectionRequest.hints.shift();}],
  ['H04 reversed hint order',f=>{hintRow(f,'H04').result.selectionRequest.hints.reverse();}],
  ['H04 extra hint field',f=>{hintRow(f,'H04').result.selectionRequest.hints[0].stroke=[];}],
  ['H04 coordinate out of range',f=>{hintRow(f,'H04').result.selectionRequest.hints[0].x=1.01;}],
  ['H04 string coordinate',f=>{hintRow(f,'H04').result.selectionRequest.hints[0].y='0.3';}],
  ['H04 radius too small',f=>{hintRow(f,'H04').result.selectionRequest.hints[0].radius=.0009;}],
  ['H04 radius too large',f=>{hintRow(f,'H04').result.selectionRequest.hints[0].radius=.051;}],
  ['H04 filled hole',f=>{hintRow(f,'H04').result.coverage.hole=true;}],
  ['H04 multiple undo',f=>{hintRow(f,'H04').result.oneUndo=false;}],
  ['H04 hints persisted',f=>{hintRow(f,'H04').result.transientHintsCleared=false;}],
  ['H05 unshared draft',f=>{hintRow(f,'H05').result.sharedDraft=false;}],
  ['H05 exposed professional controls',f=>{hintRow(f,'H05').result.creativeProfessionalControlsHidden=false;}],
  ['U06 lost contours',f=>{hintRow(f,'U06').result.reloadedContours=false;}],
  ['U06 inconsistent export revision',f=>{hintRow(f,'U06').result.exported.revisionId='other';}],
  ['H06 changed pixels',f=>{hintRow(f,'H06').result.identicalPixels=false;}],
  ['H06 inconsistent export revision',f=>{hintRow(f,'H06').result.exported.revisionId='other';}],
  ['U07 missing viewport',f=>{hintRow(f,'U07').result.layouts.pop();}],
  ['U07 different viewport',f=>{hintRow(f,'U07').result.layouts[0].width=800;}],
  ['U07 horizontal overflow',f=>{hintRow(f,'U07').result.layouts[0].scrollWidth=1100;}],
  ['U07 unusable canvas',f=>{hintRow(f,'U07').result.layouts[0].canvas.height=0;}]
];
for(const [name,mutate] of badHints) test('rejects '+name,t=>reject(t,mutate,/hint result evidence/));
for(const [name,mutate,error] of [
  ['R45 hints identity',f=>{f.hintsUi.scope=f.ui.scope;},/R46 object hints UI receipt/],
  ['hints receipt runDir mismatch',f=>{f.hintsUi.runDir='.run/r46-object-hints-ui-other';},/R46 object hints UI receipt/],
  ['duplicate hint id',f=>{f.hintsUi.checks[0]=clone(f.hintsUi.checks[1]);},/duplicate check name/],
  ['hint id conflict',f=>{hintRow(f,'H01').id='H02';},/check identity/],
  ['extra H07',f=>{f.hintsUi.checks.push({name:'H07 extra',passed:true});},/requires exactly 9\/9/],
  ['hint page error',f=>{f.hintsUi.pageErrors=['pageerror'];},/failure evidence/],
  ['hint cleanup failure',f=>{f.hintsUi.cleanupErrors=['process survived'];},/failure evidence/],
  ['hint port busy',f=>{f.hintsUi.portReleased=false;},/portReleased/],
  ['hint pointer changed',f=>{f.hintsUi.selectedBuildUnchanged=false;},/selected build changed/],
  ['hint visible browser',f=>{f.hintsUi.headless=false;},/headless execution/],
  ['hint missing headless',f=>{f.hintsUi.limits=[];},/headless execution/],
  ['hint wrong full-web hash',f=>{f.hintsUi.build.reportSha256='0'.repeat(64);},/receipt hash mismatch/],
  ['hint missing full-web hash',f=>{delete f.hintsUi.build.sha256;},/missing full-web receipt hash/],
  ['hint different full-web',f=>{f.hintsUi.build.report='.run/other/report.json';},/different full-web receipt/],
  ['hint different JAR',f=>{f.hintsUi.build.jarSha256='0'.repeat(64);},/JAR hash mismatch/],
  ['hint protected data changed',f=>{f.hintsUi.protectedUnchanged.data=false;},/protected|unchanged/i],
  ['hint Worker sources changed',f=>{f.hintsUi.workerSourcesUnchanged=false;},/workerSourcesUnchanged/],
  ['hint Worker bytecode changed',f=>{f.hintsUi.workerBytecodeUnchanged=false;},/workerBytecodeUnchanged/],
  ['hint missing Worker source hashes',f=>{delete f.hintsUi.workerSources;},/missing recognizable Worker sources/],
  ['restart revision differs',f=>{const r=hintRow(f,'H06').result;r.savedRevision='other';r.exported.revisionId='other';},/restart revision differs/],
  ['restart export changed after pixel comparison',f=>{const e=hintRow(f,'H06').result.exported;f.write(e.file,'different');e.sha256=f.digest(e.file);},/pixel comparison file hashes/],
  ['shared export artifact',f=>{const r=hintRow(f,'H06').result;r.exported.file=f.exports[0];r.exported.sha256=f.digest(f.exports[0]);r.comparison.afterFileSha256=r.exported.sha256;},/own export artifact/],
  ['export bytes mismatch',f=>{f.write(f.exports[0],'changed');},/hash mismatch/],
  ['export outside run',f=>{hintRow(f,'U06').result.exported.file=f.jar;},/export outside/],
  ['Worker report failed',f=>{f.workerFull.status='failed';},/Worker full: status/],
  ['Worker nonzero exit',f=>{f.workerFull.exitCode=1;},/exitCode/],
  ['Worker runtime changed flag',f=>{f.workerFull.runtimeFilesUnchanged=false;},/runtimeFilesUnchanged/],
  ['Worker tests changed flag',f=>{f.workerFull.testFilesUnchanged=false;},/testFilesUnchanged/],
  ['Worker skipped test',f=>{f.workerFull.skipped=1;},/Worker full/],
  ['Worker failed test',f=>{f.workerFull.failures=1;},/Worker full/],
  ['Worker errored test',f=>{f.workerFull.errors=1;},/Worker full/],
  ['Worker zero tests',f=>{f.workerFull.tests=0;},/Worker full/],
  ['Worker fractional total',f=>{f.workerFull.tests=2.5;},/Worker full/],
  ['Worker omitted runtime',f=>{delete f.workerFull.runtimeFileHashes[f.workerRuntime[0]];},/Current Worker runtime/],
  ['Worker omitted test helper',f=>{delete f.workerFull.testFileHashes[f.workerTests[2]];},/Current Worker tests/],
  ['Worker omitted requirements',f=>{delete f.workerFull.runtimeFileHashes['worker/requirements.txt'];},/Current Worker runtime/],
  ['Worker omitted model',f=>{delete f.workerFull.runtimeFileHashes['worker/models/model.onnx'];},/Current Worker runtime/],
  ['Worker changed requirements',f=>{f.write('worker/requirements.txt','changed');},/Current Worker runtime/],
  ['Worker changed model',f=>{f.write('worker/models/model.onnx','changed');},/Current Worker runtime/],
  ['Worker changed tests',f=>{f.write(f.workerTests[0],'changed');},/Current Worker tests/],
  ['Worker added tests',f=>{f.write('worker/tests/test_new.py','new');},/Current Worker tests/],
  ['Worker deleted tests',f=>{fs.unlinkSync(f.file(f.workerTests[0]));},/Current Worker tests/],
  ['Worker added model',f=>{f.write('worker/models/new.onnx','new');},/Current Worker runtime/],
  ['Worker missing XML evidence hash',f=>{delete f.workerFull.evidenceHashes[f.workerXml];},/missing hashed tests/],
  ['Worker missing log evidence hash',f=>{delete f.workerFull.evidenceHashes[f.workerLog];},/missing hashed tests/],
  ['Worker changed XML evidence',f=>{f.write(f.workerXml,'changed');},/hash mismatch/],
  ['Worker changed log evidence',f=>{f.write(f.workerLog,'changed');},/hash mismatch/],
  ['Worker wrong runDir',f=>{f.workerFull.runDir='.run/worker-other';},/outside its runDir/],
  ['duplicate input receipts',f=>{f.args[4]=f.args[3];},/Five distinct/]
]) test('rejects '+name,t=>reject(t,mutate,error));

function editWorkerXml(f, transform) { f.write(f.workerXml,transform(fs.readFileSync(f.file(f.workerXml),'utf8')));f.rehashWorkerEvidence(); }
for(const [name,transform,error] of [
  ['XML/report totals differ',xml=>xml.replace('tests="2"','tests="3"').replace('</testsuite>','<testcase classname="tests.test_hints" name="test_more"/></testsuite>'),/XML totals/],
  ['XML cases/count differ',xml=>xml.replace('tests="2"','tests="3"'),/testcase count/],
  ['XML duplicate case',xml=>xml.replace('classname="tests.test_hints" name="test_hints"','classname="tests.test_object" name="test_object"'),/testcase count\/identity/],
  ['XML omitted current hints module',xml=>xml.replace('tests.test_hints','tests.test_object'),/omits current test modules/],
  ['XML skipped element despite zero counts',xml=>xml.replace('time="0.01"/>','time="0.01"><skipped/></testcase>'),/failed\/skipped/],
  ['XML failure element despite zero counts',xml=>xml.replace('time="0.01"/>','time="0.01"><failure/></testcase>'),/failed\/skipped/],
  ['XML DTD',xml=>'<!DOCTYPE testsuites SYSTEM "file:///etc/passwd">'+xml,/unsupported declarations/],
  ['XML duplicate attributes',xml=>xml.replace('tests="2"','tests="2" tests="2"'),/duplicate attribute/],
  ['XML malformed attributes',xml=>xml.replace('tests="2"','tests=2'),/invalid attributes/],
  ['XML incomplete document',xml=>xml.replace('</testsuites>',''),/complete pytest suite/],
  ['XML mismatched tags',xml=>xml.replace('</testsuite>','</testcase>'),/mismatched closing tag/]
]) test('rejects Worker '+name,t=>reject(t,f=>editWorkerXml(f,transform),error));
for(const summary of ['1 passed, 1 skipped in 0.1s','2 passed, 1 deselected in 0.1s','1 passed in 0.1s','2 passed in 0.1s\nERROR cleanup']) test('rejects Worker log '+JSON.stringify(summary),t=>reject(t,f=>{f.write(f.workerLog,summary+'\n');f.rehashWorkerEvidence();},/log does not confirm/));

test('accepts reordered exact hint IDs and full Worker class-based cases with warnings',t=>{
  const f=fixture(t); f.hintsUi.checks.reverse(); for(const c of f.hintsUi.checks)c.id=c.name.slice(0,3);
  editWorkerXml(f,xml=>xml.replace('tests.test_hints','tests.test_hints.TestHints'));
  f.write(f.workerLog,'2 passed, 1 warning in 0.12s (0:00:01)\n');f.rehashWorkerEvidence();f.save();
  const {code,report}=execute(f);assert.equal(code,0,report.error);f.assertProtected();
});
for(const [name,mutate] of [
  ['hint receipt',f=>f.write(f.hintsPath,'{}')],
  ['hint export',f=>f.write(f.exports[0],'late mutation')],
  ['Worker receipt',f=>f.write(f.workerPath,'{}')],
  ['Worker test',f=>f.write(f.workerTests[0],'late mutation')],
  ['Worker requirements',f=>f.write('worker/requirements.txt','late mutation')],
  ['Worker model',f=>f.write('worker/models/model.onnx','late mutation')],
  ['Worker XML',f=>f.write(f.workerXml,'late mutation')]
]) {
  test('revalidates R46 '+name+' after copy',t=>{
    const f=fixture(t);const {code,report}=execute(f,{afterCopy:mutate});
    assert.equal(code,1);assert.equal(f.selectCalls,0);assert.equal(report.selected,false);f.assertPointer();f.assertProtected();
  });
  test('rolls back R46 pointer after '+name+' changes',t=>{
    const f=fixture(t);const {code,report}=execute(f,{afterSelect:mutate});
    assert.equal(code,1);assert.equal(f.selectCalls,1);assert.equal(report.rollback.status,'passed');f.assertPointer();f.assertProtected();
  });
}


// H06 compares pixels and constrained ICC metadata; PNG file bytes may differ.
const comparison = f => hintRow(f,'H06').result.comparison;
const pixelFields = ['beforeFileSha256','afterFileSha256','width','height','changedPixels','maxChannelDifference',
  'rgbaSha256Before','rgbaSha256After','iccBytesBefore','iccBytesAfter','iccDifferingOffsets','iccEqualIgnoringCreationTime','nonIccMetadataEqual'];
for(const field of pixelFields) test('H06 rejects missing comparison.'+field,t=>reject(t,f=>{delete comparison(f)[field];},/hint result evidence/));
for(const field of ['beforeFileSha256','afterFileSha256','rgbaSha256Before','rgbaSha256After']) {
  for(const value of ['f'.repeat(63),'g'.repeat(64),64]) test('H06 rejects malformed '+field+'='+JSON.stringify(value),t=>reject(t,f=>{comparison(f)[field]=value;},/hint result evidence/));
}
for(const [field,value] of [
  ['width',1199],['height',901],['width','1200'],['changedPixels',1],['changedPixels','0'],['changedPixels',-1],
  ['maxChannelDifference',1],['maxChannelDifference','0'],['maxChannelDifference',-1],
  ['rgbaSha256After','0'.repeat(64)],['iccBytesBefore',36],['iccBytesBefore',588.5],['iccBytesBefore','588'],
  ['iccBytesAfter',589],['iccBytesAfter','588'],['iccDifferingOffsets',[23]],['iccDifferingOffsets',[36]],
  ['iccDifferingOffsets',[-1]],['iccDifferingOffsets',[24.5]],['iccDifferingOffsets',['35']],
  ['iccDifferingOffsets',[35,35]],['iccDifferingOffsets',null],['iccDifferingOffsets','35'],
  ['iccEqualIgnoringCreationTime',false],['iccEqualIgnoringCreationTime','true'],['nonIccMetadataEqual',false],['nonIccMetadataEqual','true']
]) test('H06 rejects invalid '+field+'='+JSON.stringify(value),t=>reject(t,f=>{comparison(f)[field]=value;},/hint result evidence/));
test('H06 rejects legacy identicalExport-only evidence',t=>reject(t,f=>{
  const r=hintRow(f,'H06').result;delete r.identicalPixels;delete r.comparison;r.identicalExport=true;
},/hint result evidence/));
test('H06 rejects the old byte-identical check name',t=>reject(t,f=>{
  hintRow(f,'H06').name='H06 backend restart preserves polygon v2 and produces identical export';
},/not the R46 hints check/));
test('H06 rejects comparison replaced by a boolean',t=>reject(t,f=>{hintRow(f,'H06').result.comparison=true;},/hint result evidence/));
for(const field of ['beforeFileSha256','afterFileSha256']) test('H06 binds '+field+' to its own exported file',t=>reject(t,f=>{comparison(f)[field]='0'.repeat(64);},/pixel comparison file hashes/));
test('H06 rejects swapped before/after file bindings',t=>reject(t,f=>{
  const c=comparison(f);[c.beforeFileSha256,c.afterFileSha256]=[c.afterFileSha256,c.beforeFileSha256];
},/pixel comparison file hashes/));
test('H06 rejects changed saved file despite refreshed export hash',t=>reject(t,f=>{
  const e=hintRow(f,'U06').result.exported;f.write(e.file,'changed after comparison');e.sha256=f.digest(e.file);
},/pixel comparison file hashes/));
for(const [id,field] of [['U06','beforeFileSha256'],['H06','afterFileSha256']]) test('H06 checks actual PNG bytes for '+id+' even when both declared hashes agree',t=>reject(t,f=>{
  hintRow(f,id).result.exported.sha256='0'.repeat(64);comparison(f)[field]='0'.repeat(64);
},/hash mismatch/));
test('H06 rejects both ICC buffers too short even when lengths agree',t=>reject(t,f=>{
  comparison(f).iccBytesBefore=36;comparison(f).iccBytesAfter=36;
},/hint result evidence/));
for(const offsets of [[24],[35],[24,25,26,27,28,29,30,31,32,33,34,35]]) test('H06 accepts allowed ICC creation-time offsets '+JSON.stringify(offsets),t=>{
  const f=fixture(t);comparison(f).iccDifferingOffsets=offsets;f.save();
  const {code,report}=execute(f);assert.equal(code,0,report.error);
  assert.deepEqual(report.hintsUi.exportComparison.iccDifferingOffsets,offsets);f.assertProtected();
});
test('H06 accepts equal PNG bytes with zero pixel/ICC changes and distinct artifact paths',t=>{
  const f=fixture(t);f.write(f.exports[1],fs.readFileSync(f.file(f.exports[0])));
  const r=hintRow(f,'H06').result;r.exported.sha256=f.digest(f.exports[1]);r.comparison.afterFileSha256=r.exported.sha256;r.comparison.iccDifferingOffsets=[];f.save();
  const {code,report}=execute(f);assert.equal(code,0,report.error);assert.equal(report.hintsUi.exportComparison.changedPixels,0);f.assertProtected();
});
test('H06 accepts the stated ICC length bound and case-insensitive hex comparison',t=>{
  const f=fixture(t);const c=comparison(f);c.iccBytesBefore=37;c.iccBytesAfter=37;
  c.beforeFileSha256=c.beforeFileSha256.toUpperCase();c.afterFileSha256=c.afterFileSha256.toUpperCase();c.rgbaSha256After=c.rgbaSha256After.toUpperCase();f.save();
  const {code,report}=execute(f);assert.equal(code,0,report.error);f.assertProtected();
});
