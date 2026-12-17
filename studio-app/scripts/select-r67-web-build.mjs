// Offline R67 selection. No search for runs. Only --select can create files.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {atomicReplace,junit} from './select-r61-web-build.mjs';
import {files,current,staticFiles,services,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,list} from './select-r63-web-build.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R66-EVIDENCE.json', OUT='verification/R67-EVIDENCE.json';
const POINTER_HASH='3f028c470ace1eb2ba242c0567845417b458a81c8c30356c86d1685595817e64';
const INDEX_HASH='f4b111669177a106f985330a5dc1eeb6d3edec3b897e9793ec4b678213ab7617';
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const prefixes={build:'r43-reliability',live:'r67-face-guard-live',easy:'r67-easy-candidate'};
export function options(args) {
  const opt={};
  for (const arg of args) {
    if (arg==='--select'||arg==='--check-only') {check(!opt.mode,'Duplicate mode');opt.mode=arg.slice(2);continue;}
    const m=/^--(build|live|easy)=(.+)$/.exec(arg);
    check(m&&!opt[m[1]],'Unknown or duplicate option '+arg);opt[m[1]]=m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  for (const [key,prefix] of Object.entries(prefixes)) check(new RegExp(`^\\.run/${prefix}-${uuid}/report\\.json$`).test(opt[key]),'Expected --'+key+'=<project-relative report.json>');
  return {mode:'check-only',...opt};
}

export function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'Selected R66 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),old=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R66 receipt');same(old.runDir+'/report.json',pointer.sourceReceipt,'R66 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r66-web/${pointer.sha256}/${JAR}`,'R66 pointer');
  for (const r of [index,old]) check(r.status==='passed' && r.selected===true && r.qualityComplete===false,'R66 selection');
  same(index.receipts,old.receipts,'R66 receipts');same(old.webJar.sha256,pointer.sha256,'R66 JAR');io.ref(pointer.jar,pointer.sha256);
  const historical=({file,sha256})=>{same(old.references[file],sha256,'R66 reference '+file);return io.ref(file,sha256);};
  for (const entry of Object.values(old.receipts)) historical(entry);
  historical(old.inherited.backup);
  const base=io.read(old.receipts.build.file),w=old.workerBinding;
  same(base.webJar,{path:old.webJar.file,sha256:pointer.sha256},'R66 original JAR');historical(old.webJar);
  same(w.receipt,old.receipts.worker,'Worker receipt');same(cur.runtime,w.runtimeFileHashes,'Worker runtime and models');same(cur.tests,w.testFileHashes,'Worker tests');
  for (const k of ['gaps','missing','changed']) same(w[k],[],'Worker '+k);
  const dir=path.posix.dirname(w.receipt.file),xml=dir+'/worker-full.xml';
  same(junit(io.bytes(xml,old.references[xml]).toString()).tests,w.tests,'Worker XML');
  const full=base.backendTestEvidence;historical({file:full.report,sha256:full.sha256});
  return {old,base,full:io.read(full.report),inherited:{pointer,pointerSha256:POINTER_HASH,index:io.ref(INDEX),receipt:index.report,rerun:false}};
}

const allowed=[
  ...['api/client','domain/draft-storage','domain/geometry-transition','stores/assistant','stores/editor',
    'stores/face-detection','stores/parametric-geometry'].map(p=>'frontend/src/'+p+'.ts'),
  ...['Catalog','FaceGeometryGuard'].map(p=>'backend/src/main/java/cn/digitaltart/studio/'+p+'.java'),
  'backend/src/test/java/cn/digitaltart/studio/R67FaceGeometryGuardTest.java','backend/src/test/resources/r67/faces.json'
].sort();
function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
export function scope(base,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend and fixtures');
  const old={...base.frontendInputs,...frozen(base)},next={...cur.frontend,...cur.frozen};
  const changed=[...new Set([...keys(old),...keys(next)])].filter(k=>old[k]!==next[k]).sort();
  same(changed,allowed,'R67 input scope');check(changed.every(k=>Object.hasOwn(next,k)),'Deleted R67 input');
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
  same(counts.get('cn.digitaltart.studio.R67FaceGeometryGuardTest'),19,'R67 guard tests');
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
  same(sha(JSON.stringify(tests)),'6edce64119fc2b685a1ccc30298ece1946648602ae511316cde48c2c3d4eb782','Frontend test sources');
  same(t.testResults.map(s=>path.relative(io.local('frontend/tests'),s.name).replaceAll('\\','/')).sort(),keys(subset(tests,'frontend/tests/',true)),'Frontend test files');
  check(t.success===true && t.numTotalTests===2431 && t.numTotalTests===t.numPassedTests &&
    ['numFailedTests','numPendingTests','numTodoTests','numFailedTestSuites','numPendingTestSuites'].every(k=>t[k]===0),'Frontend totals');
  const expected={'parametric-geometry':61,'r35-face-guard':22,'r37-geometry-order-store':12,'r41-face-provenance':17,
    'r43-face-calibration':18,'r49-neighbor-mesh-guard':13,'r67-face-landmarks':11};
  for (const [name,n] of Object.entries(expected)) same(t.testResults.find(s=>path.basename(s.name)===name+'.test.ts')?.assertionResults.length,n,name);
  let count=0;
  for (const s of list(t.testResults,'Frontend suites')) {
    same(s.status,'passed','Frontend suite');
    for (const a of list(s.assertionResults,'Frontend assertions')) {same(a.status,'passed','Frontend case');count++;}
  }
  same(count,t.numTotalTests,'Frontend count');return count;
}

export function build(io,b,cur,{base,old,full}) {
  passed(b,old.finishedAt);flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  const d=b.runDir,src=d+'/source/',runner='scripts/verify-r43-reliability.mjs';
  io.ref(runner,old.references[runner]);io.snapshot(runner,d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen inputs');same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  const changed=scope(base,b,cur),pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'Isolated POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==base.webJar.sha256,'Reused R66 JAR');
  staticFiles(io.bytes(b.webJar.path,b.webJar.sha256),subset(b.inputs,src+STATIC,true));
  return {...regression(io,b,full),changed};
}

function binding(r,b,receipt) {
  passed(r,b.finishedAt);
  same(r.build,{report:receipt.file,sha256:receipt.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Runtime build');
}
export function writes(r) {
  const {guardWrites:g,webWrites:w}=r;
  check(g.acceptedPreviews===2 && g.versionUnchanged===true && Array.isArray(g.before) && g.before.length===2 && g.before.every(n=>Number.isSafeInteger(n)&&n>=0),'Guard writes');
  same(g.after,g.before,'Job/revision counts');
  check(Array.isArray(g.rejections) && g.rejections.length>=12,'Guard rejections');
  const seen=new Set();
  for (const x of g.rejections) {
    same(x.status,400,'Guard rejection status');seen.add([x.name,x.route,x.quality??''].join('/'));
  }
  for (const group of ['overlap-1','overlap-3','missing','unknown'])
    for (const suffix of ['draft-previews/FAST','draft-previews/EXACT','revisions/']) check(seen.has(group+'/'+suffix),'Missing rejection '+group+'/'+suffix);
  const routes=new Set(),id=new RegExp("^"+uuid+"$");
  for (const x of list(w,'Web writes')) {
    check(Number.isInteger(x.status) && x.status>=200 && x.status<300 && typeof x.jobId==='string' && id.test(x.jobId),'Web status or landmark job');
    check(x.jobId===w[0].jobId && x.embedded===false,'Landmark job or embedded reference');
    check(x.route==='revisions'|| (x.route==='draft-previews' && ['FAST','EXACT'].includes(x.quality)),'Web route or quality');routes.add(x.route);
  }
  same(w.at(-1).route,'revisions','Last portrait save');
  same(routes.size,2,'Web preview and save');
  return {acceptedPreviews:2,rejections:g.rejections.length,webWrites:w.length,jobId:w[0].jobId};
}

const liveSteps=[
  "Import licensed group JPEG and export the untouched baseline",
  "Detect actual people and pin zero-value controls to one visually chosen person",
  "Guard FAST / EXACT / save against real overlap and invalid provenance",
  "Reject real cross-person drags at zero and disabled strength without damaging redo",
  "Allow small correction and strength, then share exact draft with simpler creative mode",
  "Recover unsaved face edits with the original detection reference",
  "Save real PNG and prove unselected visible-person pixels unchanged",
  "Restart exact saved replay and reject restored zero calibration without provenance"
];
export function live(io,r,b,cur,receipt) {
  binding(r,b,receipt);
  const d=r.runDir,summary=writes(r),[photo,people,guard,drag,edit,recovery,pixels,restart]=results(r,liveSteps);
  // This run's unique successful landmarks job and exports were independently checked offline.
  if (d==='.run/r67-face-guard-live-18ec826f-e50c-42c7-9065-51398531d51c') {
    same(summary.jobId,'27b46812-50a3-460a-a000-08b8e18b228e','Audited detection job');
    io.ref(d+'/report.json','880f17cb3a4aae575d60dcf35a3abd97c7d3e5a05c15b27ee61f247a9d326743');
  }
  const runner=io.ref('scripts/verify-r43-face-calibration-live.mjs','a0231c7c6199730a0e373fce4d6724733fa4e03afba50239ae83a6f74f3d45a5');
  io.ref(d+'/runner.mjs',runner.sha256);
  same(r.helper,io.ref('scripts/r67-portrait-writes.mjs','ab1a12e6b4cb73e72a34b3161d9e8b0201f378171d34d643e32c53e03a9cf006'),'Live helper');
  io.ref(d+'/guard.mjs',r.helper.sha256);
  flags(r,'workerSourcesUnchanged');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  same(r.workerSources,{...cur.worker,...cur.bytecode},'Live Worker');
  // stop() also discovers transient children after remember(). Keep every recorded identity mandatory.
  const known=new Set(r.identities.map(i=>i.pid)),stopped=r.lifecycle.flatMap(x=>x.stopped??[]);
  check(stopped.every(pid=>Number.isSafeInteger(pid)&&pid>0) && new Set(stopped).size===stopped.length,'Live cleanup');
  services(io,{...r,lifecycle:r.lifecycle.map(x=>x.event==='stopped'?{...x,stopped:x.stopped.filter(pid=>known.has(pid))}:x)},true);
  same(guard,{accepted:2,rejected:summary.rejections},'Guard totals');
  flags(drag,'zeroRejected disabledRejected backgroundRejected redoPreserved rejectedDraftsUnchanged');
  flags(edit,'sharedWithoutSaving calibrationHiddenInCreative');flags(recovery,'sameDraft sameReference baselineUnchanged');
  flags(restart,'zeroAllowed unprovenCalibrationRejected undoPreserved');same(restart.changedComponents,0,'Live replay');
  same([edit.targetId,r.personLabels.owner],[people.targetId,people.owner],'Same portrait target');
  const sample=io.ref('verification/r25-samples/group-four.jpg','a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c');
  same(r.sources.map(({file,sha256})=>({file,sha256})),[sample],'Group source');
  for (const shot of list(r.screenshots,'Live screenshots')) {check(shot.file.startsWith(d+'/'),'Foreign screenshot');io.ref(shot.file,shot.sha256);}
  same(r.frozenRegions.file,d+'/frozen-regions.json','Regions path');
  same(r.frozenRegions.sha256,'d0bbcb401b14403e17bc763e84f77c635c6bf69898e12a74becec0066aeb247d','Frozen regions');
  const regions=io.read(r.frozenRegions.file,r.frozenRegions.sha256),det=io.read(d+'/detected-faces.json');
  same(r.modelHashes,{'face_landmarker.task':det.modelSha256,'face_detection_yunet_2023mar.onnx':det.detectorModelSha256},'Detection models');
  for (const [name,h] of Object.entries(r.modelHashes)) same(h,cur.models['worker/models/'+name],'Live model');
  same([det.sourceSha256,det.faces.length,det.width,det.height],[sample.sha256,people.detectedPeople,3088,2316],'Detection source');
  const others=det.faces.filter(f=>f.id!==people.owner);
  check(others.length===det.faces.length-1 && others.some(f=>f.id===people.neighbor),'Owner and neighbor');
  const {edited,...metrics}=pixels,{baseline}=photo,{replay}=restart;
  same(metrics,io.read(d+'/pixels.json'),'Pixel evidence');same(metrics.dimensions,[det.width,det.height],'Pixel dimensions');
  check(metrics.changedPixels>=metrics.ownerChangedPixels && metrics.ownerChangedPixels>0,'Owner effect');
  const boxes=[...regions.unselected,...others.map(({id,x,y,width,height})=>({name:id,box:[x,y,x+width,y+height]}))];
  same(metrics.unselected,boxes.map(({name,box})=>({name,changedPixels:0,pixelBox:box.map((v,i)=>(i<2?Math.floor:Math.ceil)(v*(i%2?det.height:det.width)))})),'Unselected pixel boxes');
  check(baseline.revisionId && edited.revisionId && baseline.revisionId!==edited.revisionId && baseline.sha256!==edited.sha256,'New portrait edit');
  same(replay.revisionId,edited.revisionId,'Replayed revision');
  for (const [name,e] of Object.entries({baseline,adjusted:edited,restarted:replay})) {
    same(e.file,d+'/'+name+'.png','Live export path');const png=io.bytes(e.file,e.sha256);
    same([png.subarray(0,8).toString('hex'),png.readUInt32BE(16),png.readUInt32BE(20)],['89504e470d0a1a0a',det.width,det.height],'Native PNG');
  }
  return {...summary,steps:liveSteps.length,ownerChangedPixels:metrics.ownerChangedPixels,unchangedBoxes:boxes.length,recovery,changedComponents:restart.changedComponents};
}

const steps=['frozen-inputs','actual-worker-import','M2-04','M2-06','M2-07','same-jar-restart-replay','cleanup-and-preservation'];
export function easy(io,r,b,cur,receipt,pointer) {
  binding(r,b,receipt);same(r.requiredChecks,steps,'Easy contract');
  const [f,ingest,...rest]=results(r,steps),restart=r.restart;
  flags(r,'workerSourcesUnchanged workerBytecodeUnchanged modelHashesUnchanged workerRuntimeUnchanged outputsUnchanged jarUnchanged pointerUnchanged runnerUnchanged inputSampleUnchanged');
  same(r.workerSources,cur.worker,'Easy Worker');same(r.modelHashes,subset(cur.models,'worker/models/',true),'Easy models');
  same(r.workerBytecodeBefore,cur.bytecode,'Easy bytecode');same(r.workerBytecodeAfter,cur.bytecode,'Easy bytecode after');
  const runtime=r.workerRuntime;
  same([runtime.python,runtime.cwd,runtime.module,runtime.bytecodeDisabled],['.venv/Scripts/python.exe','worker','studio_worker',true],'Worker command');
  io.ref(runtime.python,runtime.pythonSha256);services(io,r,false);
  flags(r,'buildReportUnchanged previousFilesUnchanged');
  const previousFiles={[pointer.jar]:pointer.sha256,[INDEX]:INDEX_HASH,
    'verification/r66-easy/candidate/verify-r66-easy-ui.mjs':'b374c0b243c9e30cef2b84ff4517d2bd592ef0f1f4d41fa3c85d2b6c704fc8a5',
    'verification/r66-easy/candidate/evidence.json':'738393f77d105d03bf0e50a238ba9055d9307d3fc133715767149947d7799cd4'};
  same(r.preservation,{pointer:POINTER,pointerSha256:POINTER_HASH,previousFiles},'Easy R66 preservation');
  for (const [file,h] of Object.entries(previousFiles)) io.ref(file,h);
  same(r.runner,io.ref('scripts/verify-easy-candidate.mjs','dfdcaa859c7d2cdb25da87a0a7c4a92dfcb209fec39a1205a02c4cdbf814b6b1'),'Easy runner');
  io.ref(r.runDir+'/runner.mjs',r.runner.sha256);
  const source=list(r.sources,'Easy source')[0];
  io.ref(source.file,source.sha256);io.ref(source.manifest,source.manifestSha256);
  same(f,{jarSha256:b.webJar.sha256,workerFiles:keys(cur.worker).length,inputSha256:source.sha256},'Frozen easy inputs');
  same(ingest.source.originalSha256,source.sha256,'Imported photo');
  check(list(ingest.attempts,'Worker import').every(a=>a.some(x=>x.state==='SUCCEEDED')),'Worker import');
  flags(restart,'formalUnchanged cleanDraft');same([restart.sameJarSha256,restart.restarts],[b.webJar.sha256,1],'Restart JAR');
  same(rest[3],{savedVersions:3,uiPngExports:4,restartedApiExports:3,originalUnchanged:true},'Easy replay');
  same(rest[4],{serviceGenerations:2,serviceRemaining:0,browserRemaining:0,jarAndWorkerUnchanged:true},'Easy cleanup');
  same([r.cases.length,restart.replays.length],[3,3],'Easy cases');
  const artifacts=new Map();
  for (const e of [...list(r.records,'Easy records'),...list(r.screenshots,'Easy screenshots'),...r.cases.flatMap(c=>[c.baseline,c.undone,c.unconfirmedCanvas].filter(Boolean))]) {
    check(e.file.startsWith(r.runDir+'/'),'Foreign easy artifact');io.ref(e.file,e.sha256);artifacts.set(e.file,e.sha256);
  }
  let previous=r.baseline;
  for (const [i,tool] of ['blur','sticker','assistant'].entries()) {
    const c=r.cases[i],s=rest[i],p=restart.replays[i],id=steps[i+2],rev=c.saved.after.currentRevisionId;
    same([c.id,c.tool,s.tool,s.seq,s.revision,c.saved.before.currentRevisionId],[id,tool,tool,i+1,rev,previous.revisionId],'Saved edit');
    flags(s,'undoPixelsEqual redoPixelsEqual');
    check(s.differentPixels>0 && c.effect.differentPixels===s.differentPixels && c.effect.pixelsEqual===false,'Visible effect');
    same([p.id,p.seq,p.revisionId,p.recipeEqual],[id,i+1,rev,true],'Restart revision');
    for (const [generation,e] of [[1,c.export],[2,p.exported]]) {
      same([e.generation,e.revisionId,e.photoId,artifacts.get(e.file)],[generation,rev,ingest.photoId,e.sha256],'Easy export');
      check(e.attempts.some(x=>x.job_id===e.jobId && x.state==='SUCCEEDED'),'Export job');
    }
    same([p.pixels.candidateFile,p.pixels.appliedFile],[c.export.file,p.exported.file],'Compared exports');
    for (const q of [c.undoPixels,c.redoPixels,p.pixels,...(i===2?[c.unconfirmedPixels,c.confirmPixels]:[c.adjustUndoPixels,c.adjustRedoPixels])]) {
      check(q.pixelsEqual===true && q.differentPixels===0 && /^[a-f0-9]{64}$/.test(q.pixelSha256[0]) && q.pixelSha256[0]===q.pixelSha256[1],'Easy pixel equality');
      same(q.fileSha256,[artifacts.get(q.candidateFile),artifacts.get(q.appliedFile)],'Compared file hashes');
    }
    previous=c.export;
  }
  return {steps:steps.length,replays:3,artifacts:artifacts.size};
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
  const locks=[59,60,61,63,66,67].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r67-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for (const p of locks) if (select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R67 evidence already exists');
    for (const p of locks) {
      if (!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    const previous=raw(POINTER),cur=current(io),history=baseline(io,previous,cur);
    const receipts={worker:history.old.receipts.worker},docs={};
    for (const k of keys(prefixes)) {
      const r=docs[k]=io.read(opt[k]);receipts[k]={file:opt[k],sha256:refs[opt[k]]};
      same(r.runDir+'/report.json',opt[k],k+' path');
    }
    const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256},workerBinding=history.old.workerBinding;
    const checks={fullweb:build(io,b,cur,history),worker:{tests:workerBinding.tests,rerun:false},
      live:live(io,docs.live,b,cur,receipts.build),easy:easy(io,docs.easy,b,cur,receipts.build,history.inherited.pointer)};
    const dest=`releases/r67-web/${webJar.sha256}/${JAR}`;
    if (exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R67 evidence');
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
