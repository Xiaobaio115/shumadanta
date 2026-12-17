import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { root, python } from './environment.mjs';
const rel=p=>path.relative(root,p).replaceAll('\\','/');
const digest=p=>{assert.ok(!fs.lstatSync(p).isSymbolicLink());return createHash('sha256').update(fs.readFileSync(p)).digest('hex');};
const record=p=>({path:rel(p),sha256:digest(p)});
const faceCalibrationMode=process.argv[2]==='--face-calibration';
const creativeWorkspaceMode=process.argv[2]==='--creative-workspace';
const canvasTransparencyMode=process.argv[2]==='--canvas-transparency';
const maskInspectionMode=process.argv[2]==='--mask-inspection';
const photoNavigationMode=process.argv[2]==='--photo-navigation';
const cullingSignalsMode=process.argv[2]==='--culling-signals';
const incrementalMode=faceCalibrationMode||creativeWorkspaceMode||canvasTransparencyMode||maskInspectionMode||photoNavigationMode||cullingSignalsMode;
const args=process.argv.slice(incrementalMode?3:2);assert.ok(incrementalMode?((cullingSignalsMode&&args.length===7)||(!cullingSignalsMode&&args.length===4)||((creativeWorkspaceMode||canvasTransparencyMode||maskInspectionMode||photoNavigationMode)&&args.length===5)||(creativeWorkspaceMode&&args.length===6)):args.length===4||args.length===5,'Pass full-web, UI, beauty batch, runtime and optional color batch reports; --face-calibration uses full-web, UI, face-calibration, runtime; --creative-workspace uses full-web, UI, creative-workspace, runtime, optional texture and portrait quality; --canvas-transparency uses full-web, UI, canvas, runtime, optional completed matting review; --mask-inspection uses full-web, UI, mask, runtime, optional edge review; --photo-navigation uses full-web, UI, navigation, runtime, optional baseline; --culling-signals uses full-web, UI, culling-live, runtime, initial evaluation, regression, development result');
const reports=((canvasTransparencyMode||maskInspectionMode||photoNavigationMode||cullingSignalsMode)?args.slice(0,4):args).map(p=>{const f=path.resolve(root,p);assert.ok(rel(f).startsWith('.run/r43-'));const r=JSON.parse(fs.readFileSync(f,'utf8'));assert.equal(r.status,'passed');return {file:f,data:r};});
const [build,ui,batch,runtime,extraReport,portrait]=reports.map(r=>r.data);
if(portrait){assert.ok(creativeWorkspaceMode);assert.ok(portrait.scope.startsWith('Three real portrait small spots'));assert.equal(portrait.checks.length,3);assert.ok(portrait.checks.every(c=>c.passed));assert.equal(portrait.workerSourcesUnchanged,true);}
const texture=creativeWorkspaceMode?extraReport:null;
const navigation=photoNavigationMode?batch:null;
const cullingSignals=cullingSignalsMode?batch:null;
const signalEvidence=cullingSignalsMode?args.slice(4).map(p=>{const file=path.resolve(root,p);assert.ok(rel(file).startsWith('.run/r43-culling-'));return {file,data:JSON.parse(fs.readFileSync(file,'utf8'))};}):[];
if(cullingSignals){
 assert.ok(cullingSignals.scope.startsWith('Real licensed portraits: culling'));
 assert.equal(cullingSignals.checks.length,6);assert.ok(cullingSignals.checks.every(c=>c.passed));
 assert.deepEqual(cullingSignals.pageErrors,[]);assert.ok(cullingSignals.workerSourcesUnchanged);
 assert.ok(Object.values(cullingSignals.protectedUnchanged).every(Boolean));
 const [before,after,development]=signalEvidence.map(x=>x.data);
 assert.equal(before.status,'evaluation-complete');assert.equal(after.status,'regression-complete');
 assert.equal(development.status,'passed-with-open-quality-boundaries');
 assert.equal(before.freshInference,true);assert.equal(after.freshInference,false);
 assert.equal(after.independentPostFixEvaluation,false);assert.equal(after.stageClosure,false);
 assert.equal(before.counts.falseClosedOnOpen,2);assert.equal(after.counts.falseClosedOnOpen,0);
 assert.equal(before.counts.closedOnUnknown,1);assert.equal(after.counts.closedOnUnknown,0);
 assert.equal(after.counts.closedFlagged,6);assert.equal(after.counts.closed,6);
 assert.equal(after.labels.sha256,before.labels.sha256);
 assert.equal(after.baselineReport.sha256,digest(signalEvidence[0].file));
 for(const [p,h] of Object.entries(after.inputHashes))if(p!=='releases/current-web-build.json')assert.equal(digest(path.resolve(root,p)),h,p);
 for(const [p,h] of Object.entries(development.runtimeHashes))assert.equal(digest(path.resolve(root,p)),h,p);
}
const baselineFile=photoNavigationMode&&args[4]?path.resolve(root,args[4]):null;
const baseline=baselineFile?JSON.parse(fs.readFileSync(baselineFile,'utf8')):null;
if(navigation){
 assert.ok(navigation.scope.startsWith('Photo keyboard navigation'));assert.equal(navigation.baseline,false);
 assert.equal(navigation.checks.length,8);assert.ok(navigation.checks.every(c=>c.passed));
 assert.ok(navigation.workerSourcesUnchanged&&navigation.workerBytecodeUnchanged);
 assert.ok(Object.values(navigation.protectedUnchanged).every(Boolean));assert.deepEqual(navigation.pageErrors,[]);
 assert.ok(navigation.checks[7].result.unchangedSavedRevisions&&navigation.checks[7].result.unchangedMetadata);
 for(const input of navigation.inputs)assert.equal(digest(path.resolve(root,input.file)),input.sha256);
}
if(baseline){assert.ok(rel(baselineFile).startsWith('.run/r43-photo-navigation-'));assert.equal(baseline.status,'passed');assert.equal(baseline.baseline,true);assert.equal(baseline.checks.length,2);assert.notEqual(baseline.build.jarSha256,build.webJar.sha256);}

const colorBatch=creativeWorkspaceMode?null:extraReport;
if(texture){assert.ok(texture.scope.startsWith('Explicit TEXTURE_V1 repair'));assert.equal(texture.checks.length,4);assert.ok(texture.checks.every(c=>c.passed));assert.equal(texture.workerTests.tests,portrait?346:320);if(portrait)assert.deepEqual(texture.workerTestCollection.actual,texture.workerTestCollection.expected);assert.equal(texture.workerTests.failures+texture.workerTests.errors+texture.workerTests.skipped,0);}
const calibration=faceCalibrationMode?batch:null;
const creative=creativeWorkspaceMode?batch:null;
const canvas=canvasTransparencyMode?batch:null;
const maskInspection=maskInspectionMode?batch:null;
const edgeFile=maskInspectionMode&&args[4]?path.resolve(root,args[4]):null;
const edge=edgeFile?JSON.parse(fs.readFileSync(edgeFile,'utf8')):null;
if(maskInspection){
 assert.ok(maskInspection.scope.startsWith('Professional monochrome alpha inspection'));assert.equal(maskInspection.checks.length,6);assert.ok(maskInspection.checks.every(c=>c.passed));
 assert.ok(maskInspection.checks[1].result.noMutationRequests&&maskInspection.checks[1].result.draftUnchanged);
 assert.ok(maskInspection.checks[2].result.restored&&maskInspection.checks[2].result.savedRevisionUnchanged);
 assert.ok(maskInspection.checks[3].result.creativeSimple&&maskInspection.checks[3].result.studioPreferenceRestored);
 assert.equal(maskInspection.checks[4].result.states.length,5);assert.equal(maskInspection.checks[5].result.changedPixels,0);assert.equal(maskInspection.checks[5].result.restartChangedPixels,0);
 assert.ok(maskInspection.workerSourcesUnchanged&&maskInspection.workerBytecodeUnchanged);
}
if(edge){assert.ok(rel(edgeFile).startsWith('.run/r43-edge-matting-'));assert.ok(['review-complete-not-accepted','review-complete-limited'].includes(edge.status));assert.equal(edge.productIntegration,false);assert.equal(edge.freshModelInference,false);assert.equal(edge.cases.length,10);assert.ok(edge.inputsUnchanged);assert.equal(edge.visualReview.inspected.length,10);assert.equal(typeof edge.syntheticGatePassed,'boolean'); }
const mattingFile=canvasTransparencyMode&&args[4]?path.resolve(root,args[4]):null;
const matting=mattingFile?JSON.parse(fs.readFileSync(mattingFile,'utf8')):null;
if(canvas){
 assert.ok(canvas.scope.startsWith('Transparent source PNG'));assert.equal(canvas.checks.length,6);assert.ok(canvas.checks.every(c=>c.passed));
 assert.ok(canvas.checks[1].result.noMutationRequests&&canvas.checks[1].result.draftUnchanged);
 assert.ok(canvas.checks[2].result.creativeSimple&&canvas.checks[2].result.studioPreferenceRestored);
 assert.equal(canvas.checks[3].result.states.length,5);
 for(const c of canvas.checks.slice(4)){assert.equal(c.result.changedPixels,0);assert.ok(c.result.transparentPixels>0&&c.result.partialPixels>0);}
 assert.ok(canvas.workerSourcesUnchanged&&canvas.workerBytecodeUnchanged);
}
if(matting){
 assert.ok(rel(mattingFile).startsWith('.run/r43-matting-review-'));assert.equal(matting.status,'review-complete-not-accepted');
 assert.equal(matting.productIntegration,false);assert.equal(matting.groundTruthAlpha,false);assert.ok(matting.inputsUnchanged);
 assert.equal(matting.visualReview.inspected.length,16);assert.equal(Object.keys(matting.regions).length,4);
 for(const candidate of Object.values(matting.candidates)){assert.equal(candidate.inferenceRerun,false);assert.equal(candidate.sourceRgbChangedPixels,0);assert.equal(candidate.cachedAlphaExportDifference,0);}
}
if(creative){assert.ok(creative.scope.startsWith("Unobstructed creative workspace"));assert.equal(creative.checks.length,7);assert.ok(creative.checks.every(c=>c.passed));assert.equal(creative.layoutCases.length,80);assert.ok(creative.layoutCases.every(c=>c.passed));}
if(calibration){assert.ok(calibration.scope.startsWith("Real multi-person anchor ownership"));assert.equal(calibration.checks.length,6);assert.ok(calibration.checks.every(c=>c.passed));const labels=calibration.personLabels;assert.ok(labels);assert.equal(labels.studio,labels.expected+' · 鼻翼宽度');assert.equal(labels.creative,'当前：'+labels.expected);assert.equal(labels.toolSwitchRetained,true);assert.equal(labels.editAfterModeSwitch,true);assert.ok(labels.restored.includes('待重新定位'));}
if(colorBatch)assert.equal(colorBatch.build.jarSha256,build.webJar.sha256);
assert.equal(ui.build.jarSha256,build.webJar.sha256);assert.equal(batch.build.jarSha256,build.webJar.sha256);assert.equal(runtime.build.sha256,build.webJar.sha256);
const manifestFile=path.join(root,'releases/current-web-build.json');const selected=JSON.parse(fs.readFileSync(manifestFile,'utf8'));assert.equal(selected.sha256,build.webJar.sha256);assert.equal(digest(path.join(root,selected.jar)),selected.sha256);
const indexFile=path.join(root,'verification/R43-EVIDENCE.json');const old=JSON.parse(fs.readFileSync(indexFile,'utf8'));
for(const r of [...old.reports,...old.artifacts,...old.protected])assert.equal(digest(path.join(root,r.path)),r.sha256,'Preserved evidence: '+r.path);
const preservedBuilds=new Map(old.protected.map(r=>[r.path,r]));
for(const r of old.files.filter(r=>r.path.startsWith('releases/r43-web/')&&r.path.endsWith('.jar')&&r.path!==selected.jar)){
 assert.equal(digest(path.join(root,r.path)),r.sha256,'Preserved prior web build: '+r.path);
 preservedBuilds.set(r.path,r);
}
let hashes=0;const verify=(p,h)=>{assert.equal(digest(path.join(root,p)),h,p);hashes++;};
for(const [p,h] of Object.entries(build.frontendInputs))verify(p,h);
for(const [p,h] of Object.entries(build.inputs)){
 verify(p,h);const source=p.split('/source/').slice(1).join('/source/');
 if(source==='backend/pom.original.xml')verify('backend/pom.xml',h);
 else if(source!=='backend/pom.xml'&&!source.startsWith('backend/src/main/resources/static/'))verify(source,h);
}
if(build.backendTestEvidence)verify(build.backendTestEvidence.report,build.backendTestEvidence.sha256);
else {assert.ok(build.suites.length);for(const s of build.suites)verify(s.file,s.sha256);}
for(const r of [ui,batch,...(colorBatch?[colorBatch]:[]),...(texture?[texture]:[]),...(portrait?[portrait]:[])])for(const [p,h] of Object.entries(r.workerSources))verify(p,h);
for(const [p,h] of Object.entries(runtime.sourceHashes))verify(p,h);
if(creative)for(const source of creative.sources)verify(source.file,source.sha256);
if(canvas){
 for(const source of canvas.inputs)verify(source.file,source.sha256);
 for(const exported of [canvas.checks[4].result.before,canvas.checks[4].result.after,canvas.checks[5].result.after])verify(exported.file,exported.sha256);
}
if(maskInspection){
 for(const source of maskInspection.inputs)verify(source.file,source.sha256);
 for(const exported of [maskInspection.checks[5].result.before,maskInspection.checks[5].result.after,maskInspection.checks[5].result.restarted])verify(exported.file,exported.sha256);
}
if(edge)for(const entries of [edge.inputs,edge.artifacts])for(const [p,h] of Object.entries(entries))verify(p,h);
if(matting)for(const entries of [matting.inputs,matting.artifacts])for(const [p,h] of Object.entries(entries))verify(p,h);
if(texture)for(const r of [ui,creative]){
 assert.equal(r.workerSourcesUnchanged,true);assert.equal(r.workerBytecodeUnchanged,true);
 assert.ok(Object.keys(r.workerSources).every(p=>!p.includes('/__pycache__/')));
}
if(texture){for(const s of texture.inputs)verify(s.path,s.sha256);for(const [p,h] of Object.entries(texture.testSources))verify(p,h);}
if(portrait){
 verify(portrait.frozen.path,portrait.frozen.sha256);
 for(const input of portrait.inputs)verify(input.path,input.sha256);
 for(const [p,h] of Object.entries(portrait.testSources))verify(p,h);
 for(const c of portrait.cases){
  for(const item of [c.input,c.output,c.comparison,...c.oldReplay.map(r=>r.expected)])verify(item.path,item.sha256);
  assert.equal(c.outsideSupportChangedPixels,0);assert.ok(c.neutral.every(n=>n.changedComponents===0));
 }
 assert.equal(creative.scenario,'portrait-cheek');
 verify(creative.frozenPortrait.file,creative.frozenPortrait.sha256);
 const review=JSON.parse(fs.readFileSync(path.join(root,portrait.runDir,'native-review.json'),'utf8'));
 assert.equal(review.reviewer,'agent-native-crop-review');assert.equal(review.findings.length,3);
}
const staticDir=path.join(root,build.runDir,'source/backend/src/main/resources/static');
const zipCheck=spawnSync(python,['-B','-X','utf8','-c',`import sys,json,zipfile,hashlib;from pathlib import Path
z=zipfile.ZipFile(sys.argv[1]);r=Path(sys.argv[2]);rows=[]
for p in sorted(r.rglob('*')):
 if p.is_file():
  n='BOOT-INF/classes/static/'+p.relative_to(r).as_posix();a=p.read_bytes();b=z.read(n);assert a==b,n;rows.append({'entry':n,'sha256':hashlib.sha256(b).hexdigest()})
print(json.dumps(rows))`,path.join(root,selected.jar),staticDir],{encoding:'utf8',windowsHide:true,timeout:30000});assert.equal(zipCheck.status,0,zipCheck.stderr);const embedded=JSON.parse(zipCheck.stdout);
const latest=new Set(reports.map(r=>rel(r.file)));const retained=new Set(['.run/r43-worker-color-bfd9eed0-7178-4758-8fa5-181410413e49/report.json','.run/r43-color-6bc1f162-d16c-4bb4-8520-35b0f288e0b8/report.json','.run/r43-library-live-478dd83e-f177-49d0-a12a-c4ca99662958/report.json','.run/r43-culling-live-69e142cf-80ff-47b2-93bd-4f8d4238cd08/report.json']);
const priorEvidence=incrementalMode?(old.retainedWorkflowEvidence??{buildSha256:old.currentBuild.sha256,reports:old.reports.filter(r=>r.role==='final').map(r=>({path:r.path,sha256:r.sha256})),reason:'Only the selected workflow and affected shared UI rerun; prior receipts retain their own build, not represented as current-build runs'}):null;
if(priorEvidence)for(const r of priorEvidence.reports.filter(r=>/r43-batch-(beauty|color)-live-/.test(r.path)))retained.add(r.path);
if(creative&&old.counts.faceCalibration?.report)retained.add(old.counts.faceCalibration.report);
if(calibration||canvas||maskInspection||navigation||cullingSignals)for(const key of ['faceCalibration','creativeWorkspace','portraitRepair','workerRepair','repairTexture','canvasTransparency','maskInspection','photoNavigation'])if(old.counts[key]?.report)retained.add(old.counts[key].report);
const reportMap=new Map(old.reports.map(r=>[r.path,{...r}]));const artifactMap=new Map(old.artifacts.map(r=>[r.path,r]));
const family=/^r43-(reliability|ui-states|batch-beauty-live|batch-color-live|creative-workspace-live|face-calibration(?:-live|-before|-after|-cleanup)|batch-unit|runtime|repair-texture|repair-blend|portrait-repair(?:-quality)?|person-label-tests|bytecode-diagnosis|canvas-transparency|matting-review|mask-inspection|edge-matting|photo-navigation|culling-live|culling-holdout-eval)-/;
for(const d of fs.readdirSync(path.join(root,'.run'),{withFileTypes:true}).filter(d=>d.isDirectory()&&family.test(d.name))){
 const dir=path.join(root,'.run',d.name);
 for(const f of fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile())){
  const absolute=path.join(dir,f.name),p=rel(absolute);
  if(f.name==='report.json'){
   const r=JSON.parse(fs.readFileSync(absolute,'utf8'));reportMap.set(p,{...record(absolute),status:r.status,checks:Array.isArray(r.checks)?r.checks.length:undefined});
  }else if(/\.(json|log|mjs|ts|py|png|xml)$/.test(f.name))artifactMap.set(p,record(absolute));
 }
}
// Evaluation and regression are completed evidence, not an accuracy/quality pass.
for(const item of signalEvidence){
 reportMap.set(rel(item.file),{...record(item.file),status:item.data.status});
 for(const a of item.data.artifacts??[]){assert.equal(digest(path.resolve(root,a.path)),a.sha256);artifactMap.set(a.path,a);}
}
if(cullingSignals){
 const after=signalEvidence[1].data;
 for(const [p,h] of Object.entries(after.inputHashes))if(p.startsWith('.run/')){assert.equal(digest(path.join(root,p)),h);if(!reportMap.has(p))artifactMap.set(p,{path:p,sha256:h});}
 const labels=JSON.parse(fs.readFileSync(path.join(root,after.labels.path),'utf8'));
 const beforeFix=path.join(root,path.dirname(after.labels.path),'before-fix');
 for(const p of ['frontend/src/domain/culling-expression.ts','frontend/src/domain/culling-faces.ts','releases/current-web-build.json']){
  const snapshot=path.join(beforeFix,p);assert.equal(digest(snapshot),signalEvidence[0].data.inputHashes[p]);artifactMap.set(rel(snapshot),record(snapshot));
 }
 assert.equal(digest(path.join(beforeFix,'releases/current-web-build.json')),after.inputHashes['releases/current-web-build.json']);
 const resultDir=path.dirname(signalEvidence[2].file);
 for(const f of fs.readdirSync(resultDir,{withFileTypes:true}).filter(x=>x.isFile()&&/\.(json|log)$/.test(x.name)&&x.name!=='result.json')){const p=path.join(resultDir,f.name);artifactMap.set(rel(p),record(p));} 
 for(const source of labels.sources){
  const metadata=path.join(root,path.dirname(after.labels.path),'sources',source.file+'.json');
  assert.equal(digest(metadata),source.sourceMetadataSha256);artifactMap.set(rel(metadata),record(metadata));
 }
}
// Preserve intermediate selected JARs as well as the previously indexed release.
for(const entry of reportMap.values()) {
 const receipt=JSON.parse(fs.readFileSync(path.join(root,entry.path),'utf8'));
 const candidate=receipt.build?.jar;
 if(receipt.status==='passed'&&typeof candidate==='string'&&candidate.startsWith('releases/r43-web/')&&candidate!==selected.jar) {
  const absolute=path.join(root,candidate);const item=record(absolute);
  assert.equal(item.sha256,receipt.build.sha256??receipt.build.jarSha256);
  preservedBuilds.set(candidate,item);
 }
}
for(const [p,r] of reportMap){r.role=latest.has(p)?'final':r.status==='review-complete-not-accepted'?'quality-rejected':r.status==='review-complete-limited'?'quality-limited':r.status==='diagnosed'?'diagnostic':r.status==='evaluation-complete'?'evaluation':r.status==='regression-complete'||r.status==='passed-with-open-quality-boundaries'?'regression':r.status!=='passed'?'failed-attempt':retained.has(p)?'retained-baseline':'historical';}
if(edge)for(const [p,h] of Object.entries(edge.artifacts))artifactMap.set(p,{path:p,sha256:h});
const filePaths=new Set([...(cullingSignals?['README.md','verification/README.md','verification/R43-DELIVERY.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md','contracts/R43-CULLING-SIGNALS.md','verification/r43-culling-signals/README.md','verification/r43-culling-signals/fixture.json','frontend/src/domain/culling-expression.ts','frontend/src/domain/culling-faces.ts','frontend/tests/r43-culling-review.test.ts','frontend/tests/r43-culling-holdout.test.ts','frontend/src/components/CullingFaceReview.vue','scripts/verify-r43-culling-holdout.mjs','scripts/verify-r43-culling-holdout.py','scripts/verify-r43-culling.mjs','scripts/verify-r43-culling-live.mjs']:[]),...(navigation?['contracts/R43-PHOTO-NAVIGATION.md','scripts/verify-r43-photo-navigation.mjs','frontend/src/domain/photo-navigation.ts','frontend/tests/r43-photo-selection.test.ts','frontend/src/components/ThumbnailCell.vue','frontend/src/components/LibraryPanel.vue','frontend/src/components/Filmstrip.vue','frontend/src/views/EditorView.vue','frontend/src/stores/workspace.ts']:[]),...old.files.map(r=>r.path),...(maskInspection?['contracts/R43-MASK-INSPECTION.md','scripts/verify-r43-mask-inspection.mjs','frontend/src/components/AlphaMaskOverlay.vue','frontend/tests/r42-alpha-overlay.test.ts']:[]),...(edge?['contracts/R43-EDGE-MATTING.md','scripts/verify-r43-edge-matting.py']:[]),...(canvas?['contracts/R43-CANVAS-TRANSPARENCY.md','contracts/R43-MATTING-REVIEW.md','frontend/src/stores/canvas-view.ts','frontend/tests/canvas-view.test.ts','scripts/verify-r43-canvas-transparency.mjs','scripts/verify-r43-matting-review.py']:[]),...(portrait?['contracts/R43-REPAIR-BOUNDARY.md','scripts/verify-r43-portrait-repair.py']:[]),...(texture?['contracts/R43-REPAIR-TEXTURE.md','scripts/verify-r43-repair-texture.py']:[]),selected.jar,'contracts/R43-BATCH-BEAUTY.md','contracts/R43-BATCH-COLOR.md','verification/R43-UI-ACCEPTANCE.md','scripts/index-r43-evidence.mjs',...(calibration?['contracts/R43-FACE-CALIBRATION.md','scripts/verify-r43-face-calibration-live.mjs']:[]),...(creative?['contracts/R43-CREATIVE-WORKSPACE.md','scripts/verify-r43-creative-workspace-live.mjs']:[])]);
// Untouched workflow receipts must not inherit the previous run's rerun=true flag.
const previousCounts=Object.fromEntries(Object.entries(old.counts).map(([key,value])=>[key,
  value&&typeof value==='object'&&!Array.isArray(value)&&Object.hasOwn(value,'rerun')?{...value,rerun:false}:value]));
const tests=JSON.parse(fs.readFileSync(path.join(root,build.runDir,'frontend-tests.json'),'utf8'));assert.equal(tests.numFailedTests,0);assert.equal(tests.numPassedTests,tests.numTotalTests);
const batchResult=incrementalMode?null:batch.checks[1].result;

const index={...old,protected:[...preservedBuilds.values()],version:2,date:'2026-11-29',status:'verified-increment-stages-open',currentBuild:{...build.webJar,selected:record(path.join(root,selected.jar))},
 counts:{...previousCounts,worker:{...old.counts.worker,rerun:false,report:'.run/r43-worker-color-bfd9eed0-7178-4758-8fa5-181410413e49/report.json'},frontend:{passed:tests.numPassedTests,total:tests.numTotalTests,files:tests.testResults.length,rerun:true},backend:{...build.totals,rerun:!build.backendTestEvidence,evidence:build.backendTestEvidence??{report:rel(reports[0].file),kind:'fresh-full-suite'}},...(texture?{workerRepair:{...texture.workerTests,rerun:true,report:rel(reports[4].file)},repairTexture:{checks:texture.checks.length,report:rel(reports[4].file),tone: texture.checks[2]}}:{}),...(portrait?{portraitRepair:{checks:portrait.checks.length,report:rel(reports[5].file),rerun:true,scenes:portrait.cases.map(c=>({id:c.id,changedPixels:c.changedPixels,seconds:c.fullFrameRenderSeconds})),nativeReview:record(path.join(root,portrait.runDir,'native-review.json')),peakProcessRssBytes:portrait.peakProcessRssBytes}}:{}),uiStates:ui.checks.length,...(incrementalMode?{batchBeauty:{...old.counts.batchBeauty,rerun:false,buildSha256:old.counts.batchBeauty.buildSha256??old.currentBuild.sha256},batchColor:{...old.counts.batchColor,rerun:false,buildSha256:old.counts.batchColor.buildSha256??old.currentBuild.sha256},...(cullingSignals?{cullingSignals:{checks:6,rerun:true,buildSha256:build.webJar.sha256,report:rel(reports[2].file),baseline:record(signalEvidence[0].file),regression:record(signalEvidence[1].file),development:record(signalEvidence[2].file),labels:signalEvidence[1].data.labels,counts:signalEvidence[1].data.counts,independentPostFixEvaluation:false,stageClosure:false}}:navigation?{photoNavigation:{checks:navigation.checks.length,rerun:true,buildSha256:build.webJar.sha256,report:rel(reports[2].file),baseline:baselineFile?record(baselineFile):null}}:calibration?{faceCalibration:{checks:calibration.checks.length,rerun:true,buildSha256:build.webJar.sha256,report:rel(reports[2].file),personLabels:calibration.personLabels??null,pixels:calibration.checks[4].result,restored:calibration.checks[5].result}}:canvas?{canvasTransparency:{checks:canvas.checks.length,rerun:true,buildSha256:build.webJar.sha256,report:rel(reports[2].file),desktopSizes:canvas.checks[3].result.states.length,noEditMutation:canvas.checks[1].result,exportPixels:canvas.checks[4].result,restart:canvas.checks[5].result},...(matting?{mattingReview:{report:rel(mattingFile),status:matting.status,regions:Object.keys(matting.regions).length,inspected:matting.visualReview.inspected.length,inferenceRerun:false,productIntegration:false}}:{})}:maskInspection?{maskInspection:{checks:6,rerun:true,buildSha256:build.webJar.sha256,report:rel(reports[2].file),desktopSizes:5,noEditMutation:maskInspection.checks[1].result,liveStrokes:maskInspection.checks[2].result,exportPixels:maskInspection.checks[5].result},...(edge?{edgeMatting:{report:rel(edgeFile),status:edge.status,syntheticCases:6,realRegions:4,syntheticGatePassed:edge.syntheticGatePassed,inferenceRerun:false,productIntegration:false}}:{})}:{faceCalibration:{...old.counts.faceCalibration,rerun:false},creativeWorkspace:{checks:creative.checks.length,layoutCases:creative.layoutCases.length,scenario:creative.scenario,rerun:true,buildSha256:build.webJar.sha256,report:rel(reports[2].file),repair:creative.checks[4].result.pixels,restored:creative.checks[6].result}})}:{batchBeauty:{checks:batch.checks.length,items:batchResult.items,applied:batchResult.applied,review:batchResult.review.length,distinctLayers:batchResult.distinctLayers,rerun:true,buildSha256:build.webJar.sha256}}),launcher:runtime.checks.length,...(colorBatch?{batchColor:{checks:colorBatch.checks.length,...colorBatch.checks[1].result,retry:colorBatch.checks[2].result}}:{})},
 ...(incrementalMode?{retainedWorkflowEvidence:priorEvidence}:{}),
 reports:[...reportMap.values()].sort((a,b)=>a.path.localeCompare(b.path)),artifacts:[...artifactMap.values()].sort((a,b)=>a.path.localeCompare(b.path)),files:[...filePaths].map(p=>record(path.join(root,p))),
 sourceCorrespondence:{verifiedAt:new Date().toISOString(),hashChecks:hashes,frontendAndBackendMatchFinalBuild:true,isolatedStaticResourcesVerifiedInSnapshot:true,embeddedStatic:embedded,workerMatchesFinalBrowserReceipts:true,workerFullSuiteRerun:false,workerTestSourceHashesRecordedAfterRun:!texture,retainedWorkerColorTestHashesRecordedAfterRun:true,workerTestHashTiming:{historicalColor:'recorded-after-run',...(texture?{currentRepair:'frozen-before-run-and-checked-after-run'}:{})}},
 limitations:[...(cullingSignals?['Weak bilateral narrowing is a review cue, not a CLOSED classification; no numerical threshold change','Ten selected photos / eleven target faces / 22 eyes; single agent labels frozen before first inference; no independent human review, no representative population claim','After the first pilot exposed false positives this sample became regression data; replay reuses raw inference; no independent post-fix accuracy claim','Old development closed eyes: one strong CLOSED, three NARROW_SIGNAL, one uncertain and one undetected; complex occlusion remains unresolved','Prior photo navigation, mask, alpha, portrait, RAW and batch receipts retain original builds and are not current reruns']:[]),...(navigation?['Photo navigation validated on six generated images in two modes and a narrow window; no screen-reader or ordinary-user study','Prior mask inspection, alpha, portrait, RAW and batch quality receipts retain originating builds and were not rerun']:[]),...(maskInspection?['Professional black/white view inspects existing effective alpha only; six workflow groups and five desktop sizes do not establish complex-hair segmentation quality','Canvas transparency, face calibration, creative layout, portrait repair and batch receipts retain originating builds and were not rerun']:[]),...(edge?['Closed-form alpha and foreground-colour estimation have separate frozen synthetic and native real-region review; no production model/renderer integration']:[]),...(canvas?['Canvas checks cover transparency display and inspection backdrops on one generated RGBA input, five desktop sizes and unchanged decoded export pixels; not hair, fabric or model quality acceptance','Prior face calibration, creative 80-layout/cheek workflow, Worker tests, portrait spot repair and batch receipts were not rerun; retain original builds']:[]),...(matting?['Frozen MODNet candidates were visually reviewed on four regions of one RAW derivative and rejected for integration; no new inference or speed benchmark, no alpha ground truth, no completed weight redistribution verification']:[]),...(calibration?['Current face calibration validates detection-derived person labels, panel/mode session retention and restored-target confirmation on one licensed group JPEG; not a broad portrait quality or user study','Prior creative-workspace 80-layout/cheek workflow, 346 Worker repair tests and three portrait small-spot receipts were not rerun; retained with their original reports']:[]),...(creative?['Face-calibration browser receipts retain e2c0663341cbabca build; not rerun on this build',portrait?'Three frozen portrait small-spot scenes plus actual cheek UI workflow checked; native crop review by agent only, no clean-photo ground truth or broad portrait acceptance. The 94.14% road tone result belongs only to TEXTURE_V1':texture?'Texture blend reduces mean tone bias on one road patch; source crack detail remains and natural portrait repair quality stays open':'Creative workspace uses one licensed group JPEG; manual native-crop review found visible repair texture; workflow and range passed, natural repair quality remains open','80 desktop layout combinations plus narrow/DPR2 checks do not replace ordinary-user observation, all template/error states, font enlargement or screen-reader evaluation']:[]),...(incrementalMode?['Prior batch beauty/color receipts were not rerun on this build; retained with explicit originating build; no whole-stage inference']:[]),build.backendTestEvidence?'No full Worker rerun; backend tests inherited from exact source/test/migration/POM hashes':'Backend suite rerun; Worker only targeted repair/R6/process regressions rerun, not the full suite','No stage 2/3 closure; stage 4 not started','UI checks cover subsets of U01-U12, not a screen-reader/user study','20 files derive from 3 licensed portraits and a generated nonportrait, not 20 independent portrait scenes','A18 built-in portrait parameters and numeric external color JSON/embedded LUT freezing covered; arbitrary resources and broad portrait quality remain open','No desktop or R43 ZIP delivery; selected report families only, not every R43 experiment']};
fs.writeFileSync(indexFile,JSON.stringify(index,null,2)+'\n');
console.log(JSON.stringify({reports:index.reports.length,artifacts:index.artifacts.length,files:index.files.length,sourceHashChecks:hashes,embeddedStatic:embedded.length,frontend:tests.numPassedTests,stage2:index.stage2,stage3:index.stage3}));
