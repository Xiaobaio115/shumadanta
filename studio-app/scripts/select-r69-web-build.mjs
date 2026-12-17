// Offline R69 selection. No search for runs. Only --select can create files.
// node scripts/select-r69-web-build.mjs --build=<report> --eye=<report> --detail=<report> [--check-only | --select]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {atomicReplace,junit} from './select-r61-web-build.mjs';
import {files,current,staticFiles,screenshots,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,list} from './select-r63-web-build.mjs';

import {backendEvidence} from './select-r66-web-build.mjs';
import {frontend,worker,live as detail} from './select-r68-web-build.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R68-EVIDENCE.json', OUT='verification/R69-EVIDENCE.json';
const POINTER_HASH='8ce08927fe36ef6544ecdec31f836e49a8052e2b9de464c711cf0af63fa974e5';
const INDEX_HASH='68761ad02304e934b5fe376be034f115e4887621c50122c8b9838b468c11e2d4';
const BASE_BUILD='.run/r43-reliability-3b2888cb-8bb8-432b-8e5b-07b219c49d0b/report.json';
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const reportPath=prefix=>new RegExp(`^\\.run/${prefix}-${uuid}/report\\.json$`);
const paths={build:reportPath('r43-reliability'),eye:reportPath('r69-eye-live'),detail:reportPath('r68-detail-live')};

export function options(args) {
  const opt={};
  for (const arg of args) {
    if (arg==='--select'||arg==='--check-only') {check(!opt.mode,'Duplicate mode');opt.mode=arg.slice(2);continue;}
    const m=/^--(build|eye|detail|live)=(.+)$/.exec(arg);
    check(m,'Unknown option '+arg);
    const key=m[1]==='live'?'eye':m[1];
    check(!opt[key],'Duplicate option '+arg);opt[key]=m[2].replaceAll('\\','/').replace(/^\.\//,'');
  }
  for (const [key,re] of Object.entries(paths)) check(re.test(opt[key]),'Expected --'+key+'=<project-relative report path>');
  check(new Set(keys(paths).map(k=>opt[k].toLowerCase())).size===3,'Three distinct receipts required');
  return {mode:'check-only',...opt};
}

export function baseline(io,previous,cur) {
  same(sha(previous),POINTER_HASH,'Selected R68 pointer');
  const pointer=JSON.parse(previous),index=io.read(INDEX,INDEX_HASH),old=io.read(index.report.file,index.report.sha256);
  same(pointer.sourceReceipt,index.report.file,'R68 receipt');same(old.runDir+'/report.json',pointer.sourceReceipt,'R68 audit');
  check(pointer.version===1 && pointer.databaseVersion===4 && pointer.jar===`releases/r68-web/${pointer.sha256}/${JAR}`,'R68 pointer');
  for (const r of [index,old]) check(r.status==='passed' && r.selected===true && r.qualityComplete===false,'R68 selection');
  same(index.receipts,old.receipts,'R68 receipts');same(old.webJar.sha256,pointer.sha256,'R68 JAR');io.ref(pointer.jar,pointer.sha256);
  const historical=({file,sha256})=>{same(old.references[file],sha256,'R68 reference '+file);return io.ref(file,sha256);};
  for (const entry of Object.values(old.receipts)) historical(entry);
  historical(old.inherited.backup);
  const base=io.read(old.receipts.build.file);
  same(base.webJar,{path:old.webJar.file,sha256:pointer.sha256},'R68 original JAR');historical(old.webJar);
  same(index.inherited,old.inherited,'R68 history');same(old.receipts.build.file,BASE_BUILD,'R68 full build');
  for (const name of ['select-r61-web-build','select-r63-web-build','select-r68-web-build','verify-r43-reliability','verify-r68-detail-ui']) {
    const p=`scripts/${name}.mjs`;io.ref(p,old.references[p]);
  }
  io.ref('scripts/select-r66-web-build.mjs','ff265f657dfa7858f9c6deb76a19dcbd66b02e877a02bb6abe92937f318c3f02');
  same(frozen(base),cur.frozen,'R68 backend, tests, migrations, fixtures and POM');
  const d=base.runDir;
  same(d+'/report.json',BASE_BUILD,'R68 build directory');
  check(!base.backendTestEvidence && base.status==='passed' && base.exitStatus===0,'Original backend regression');
  const totals={tests:0,failures:0,errors:0,skipped:0};
  for (const s of list(base.suites,'R68 suites')) {
    const t=junit(io.bytes(s.file,s.sha256).toString());
    for (const k of keys(t)) {same(s[k],t[k],'JUnit '+k);totals[k]+=t[k];}
  }
  same(totals,base.totals,'R68 backend totals');
  for (const e of base.evidence) historical(e);
  io.ref(d+'/maven.log',old.references[d+'/maven.log']);
  const prior=old.inherited.receipt,w=old.receipts.worker;
  const binding=worker(io,io.read(w.file,w.sha256),cur,w,io.read(prior.file,prior.sha256));
  same(binding,old.workerBinding,'R68 Worker suite');
  return {old,base,workerBinding:{...binding,rerun:false},
    inherited:{pointer,pointerSha256:POINTER_HASH,index:io.ref(INDEX),receipt:index.report,rerun:false}};
}

function frozen(b) {
  const inputs=subset(b.inputs,b.runDir+'/source/',true);delete inputs['backend/pom.xml'];
  for (const k of keys(inputs)) if (k.startsWith(STATIC)) delete inputs[k];
  return inputs;
}
const FRONTEND_CHANGES=['components/CullingFaceReview.vue','components/DetailLoupe.vue','composables/useDetailPreview.ts',
  'domain/culling-faces.ts','domain/eye-region.ts'].map(p=>'frontend/src/'+p);
export function scope(base,b,cur) {
  same(b.frontendInputs,cur.frontend,'Current frontend');same(frozen(b),cur.frozen,'Current backend and fixtures');
  const changed=keys({...base.frontendInputs,...cur.frontend}).filter(p=>base.frontendInputs[p]!==cur.frontend[p]);
  same(changed,FRONTEND_CHANGES,'R69 frontend scope');
  for (const p of changed) check(Object.hasOwn(cur.frontend,p),'Deleted '+p);
  return changed;
}

// Both archives are hash-pinned. Compare uncompressed non-web entries, including
// dependencies. Only the embedded isolated POM may differ, checked against source.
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

export function build(io,b,cur,{base,old}) {
  const d=b.runDir,src=d+'/source/';passed(b,old.finishedAt);
  flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  backendEvidence(b,base,old.receipts.build);
  same(b.scope,'Frontend regression + fresh isolated web JAR; backend tests inherited with exact source/test/migration/POM hashes','Build scope');
  io.snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.inputs,io.inventory(d+'/source'),'Frozen inputs');
  same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Protected files');
  const changed=scope(base,b,cur),pom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(src+'backend/pom.xml').toString(),io.bytes(pom,base.inputs[pom]).toString().replaceAll(base.runDir,d),'Isolated POM');
  same(b.webJar.path,d+'/build/'+JAR,'JAR location');check(b.webJar.sha256!==base.webJar.sha256,'Reused R68 JAR');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256),assets=subset(b.inputs,src+STATIC,true);
  staticFiles(jar,assets);
  check(assets['index.html']!==base.inputs[base.runDir+'/source/'+STATIC+'index.html'],'Unchanged R68 web entry');
  const entries=backendEntries(jar,b.inputs[src+'backend/pom.xml']);
  same(entries,backendEntries(io.bytes(base.webJar.path,base.webJar.sha256),base.inputs[pom]),'R68 packaged backend');
  const log=io.bytes(d+'/maven.log').toString();
  check(log.includes('BUILD SUCCESS') && log.includes('Tests are skipped.'),'Maven package log');
  for (const name of ['frontend-build','typecheck','frontend-tests']) io.ref(d+'/'+name+'.log');
  const t=io.read(d+'/frontend-tests.json'),frontendTests=frontend(io,t);
  const prior=old.checks.find(c=>c.name==='fullweb' && c.passed).result;
  const eyeTests=t.testResults.find(x=>path.basename(x.name)==='r69-eye-region.test.ts')?.assertionResults.length;
  check(eyeTests>=14,'Missing R69 eye-region tests');
  check(frontendTests>=prior.frontendTests+14 && t.startTime>=Date.parse(b.startedAt) && t.startTime<=Date.parse(b.finishedAt),'Reduced or stale frontend run');
  return {frontendTests,eyeTests,backendTests:b.totals.tests,backendRerun:false,backendEvidence:old.receipts.build,
    identicalBackendEntries:keys(entries).length,changed};
}

const EYE_CASES=[['A05',1,'右'],['B06',1,'左'],['A02',3,'']];
const EYE_CHECKS=['isolated licensed import, saved manual KEEP and nonempty draft baseline',
  ...EYE_CASES.map(([id])=>id),'restart','easy mode after restart'];
const digest=h=>typeof h==='string' && /^[a-f0-9]{64}$/.test(h);

// The eye runner records terminated processes and remaining processes. Children
// that exit normally (including the closed browser) are absent from both lists.
function eyeServices(io,r) {
  const valid=i=>Number.isSafeInteger(i.pid) && i.pid>0 && Number.isFinite(i.created) && i.created>0 &&
    Number.isSafeInteger(i.parent) && Array.isArray(i.command) && i.command.length;
  const known=list(r.identities,'Eye service identities');
  check(known.every(valid) && list(r.browserIdentities,'Eye browser identities').every(valid),'Eye process identity');
  const events=[...r.lifecycle],started=new Set();let last=Date.parse(r.startedAt);
  function event(generation,type) {
    const e=events.shift();check(e?.generation===generation && e.event===type,'Eye lifecycle '+type);
    if (type!=='ready' || e.at!=null) {
      const time=Date.parse(e.at);check(time>=last && time<=Date.parse(r.finishedAt),'Eye lifecycle time');last=time;
    }
    return e;
  }
  function cleanup(e) {
    same(e.remaining,[],'Eye remaining processes');
    check(Array.isArray(e.stopped) && e.stopped.every(valid),'Eye stopped processes');
  }
  for (const g of [1,2]) {
    const pair=['backend','worker'].map(role=>{
      const e=event(g,'started'),i=known.find(k=>k.pid===e.pid);
      check(e.role===role && i && !started.has(i.pid),'Eye service pid');started.add(i.pid);
      io.ref(`${r.runDir}/${role}-${g}.log`);return i;
    });
    const ready=event(g,'ready'),cmd=pair[0].command,w=pair[1].command;
    flags(ready,'workerOnline workerConfigured');same(ready.jarSha256,r.build.jarSha256,'Eye ready JAR');
    same(ready.backendPid,pair[0].pid,'Eye ready backend');same(r.base,'http://127.0.0.1:'+ready.port,'Eye origin');
    check(cmd.includes('-jar') && cmd[cmd.indexOf('-jar')+1]===io.local(r.build.jar) && cmd.includes('--server.address=127.0.0.1') &&
      cmd.includes('--server.port='+ready.port) && cmd.includes('--studio.data-dir='+io.local(r.runDir+'/data')),'Eye isolated backend');
    check(w[0]===io.local(r.workerRuntime.python) && w.includes('-B') && w.includes('-m') && w.at(-1)==='studio_worker','Eye Worker command');
    const stop=event(g,'stopped');cleanup(stop);
    for (const i of pair) same(stop.stopped.find(x=>x.pid===i.pid),i,'Eye owned service cleanup');
  }
  same(events,[],'Eye extra events');cleanup(r.browserCleanup);
}

function originalRecipe(source) {
  return {schemaVersion:2,pipelineVersion:'dual-v2',source,
    decode:{profileId:'raw-linear-srgb-v1',decoderVersion:'cpu-m1'},
    colorNodes:[{id:'color-1',kind:'BASIC_COLOR',version:1,enabled:true,
      params:{exposureEv:0,temperatureOffset:0,tint:0,contrast:0,highlights:0,shadows:0,saturation:0}}],
    geometry:{targets:[],manualControlPoints:[]},localAdjustments:[],
    background:{mode:'KEEP',foregroundMaskId:null,backgroundBlobId:null},
    detail:{denoise:0,clarity:0,superResolution:{enabled:false,scale:2,modelId:null}},
    framing:{crop:{x:0,y:0,width:1,height:1},rotateQuarterTurns:0,flipX:false,flipY:false},overlays:[],modelManifest:[]};
}
function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.keys(value).sort((a,b)=>a.localeCompare(b)).map(k=>[k,canonical(value[k])]));
}
export function eyeCrop(io,r,e,side,record,index,source) {
  const {id,photoId,jobId,revisionId,request:q,ticket,artifact:a,pixels:px,region,center}=e;
  const label=source.id+'-'+side;
  same([id,e.side,e.faceIndex,photoId,e.landmarkJobId,e.sourceSha256,e.state,e.closed],
    [source.id,side,index,record.photoId,record.jobId,source.sha256,'SUCCEEDED',true],label+' identity');
  check(jobId && revisionId && e.faceId && r.baseline.revisionIds.find(v=>v.photoId===photoId)?.ids.includes(revisionId),label+' revision');
  const {fullWidth:w,fullHeight:h}=region;
  check([w,h].every(n=>Number.isSafeInteger(n)&&n>0) && e.corners.length===2 &&
    e.corners.every(c=>c.length===2 && c.every(n=>Number.isFinite(n) && n>=0 && n<=1)),label+' coordinates');
  const [[x1,y1],[x2,y2]]=e.corners;
  same(center,{x:(x1+x2)/2,y:(y1+y2)/2},label+' midpoint');
  const origin=(v,n)=>Math.max(0,Math.min(Math.floor(v*n)-128,n-256));
  const width=Math.min(w,256),height=Math.min(h,256);
  same(region,{left:origin(center.x,w),top:origin(center.y,h),width,height,fullWidth:w,fullHeight:h},label+' crop');
  const recipe=originalRecipe({photoId,originalSha256:source.sha256,orientation:q.recipe.source.orientation});
  const draftHash=sha(JSON.stringify(canonical(recipe)));
  same(q,{basisRevisionId:revisionId,recipe,draftHash,maxEdge:256,previewQuality:'EXACT',detailRegion:q.detailRegion},label+' original recipe');
  same(keys(q.detailRegion),['x','y'],label+' request center');
  check(['x','y'].every(k=>Number.isFinite(q.detailRegion[k]) && Math.abs(q.detailRegion[k]-center[k])<=1e-12) &&
    draftHash!==r.editedDraft.draftHash && /^"\d+"$/.test(e.ifMatch),label+' source request');
  same([ticket.jobId,ticket.revisionId,ticket.previewQuality,ticket.draftHash],[jobId,revisionId,'EXACT',draftHash],label+' ticket');
  check(digest(ticket.renderKey) && a.id && digest(a.sha256),label+' artifact');
  same([a.role,a.mime,a.width,a.height,e.file,e.sha256],['PREVIEW','image/png',width,height,r.runDir+'/'+label+'.png',a.sha256],label+' PNG');
  const png=io.bytes(e.file,e.sha256);
  same([png.subarray(0,8).toString('hex'),png.readUInt32BE(16),png.readUInt32BE(20),png.length],['89504e470d0a1a0a',width,height,a.size],label+' image bytes');
  same(px.expectedRegion,region,label+' expected crop');
  same([px.differentPixels,px.differentChannels,px.maxDelta],[0,0,0],label+' pixels');
  check(digest(px.sourcePixelsSha256) && px.sourcePixelsSha256===px.pngPixelsSha256 &&
    list(px.attempts,label+' attempts').some(x=>x.job_id===jobId && x.state==='SUCCEEDED' && x.worker_id?.startsWith('cpu-')),label+' CPU comparison');
  same(e.display.length,3,label+' zoom sequence');
  function display(v,f) {
    check(v,label+' missing display');
    same([v.src,v.natural,v.devicePixels,v.midpointVisible],
      [r.base+'/api/v1/artifacts/'+a.id+'/content',[width,height],[width*f,height*f],true],label+' display');
  }
  for (const [i,f] of [1,2,1].entries()) display(e.display[i],f);
  if (label==='A05-right') display(e.afterRefresh,1);
}

export function eye(io,r,b,cur,receipt) {
  passed(r,b.finishedAt);
  same(r.build,{report:receipt.file,sha256:receipt.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Eye build and JAR');
  const [setup,...checks]=results(r,EYE_CHECKS),d=r.runDir;
  same(r.runner.file,'scripts/verify-r69-eye-live.mjs','Eye runner');
  io.ref(r.runner.file,r.runner.sha256);io.ref(d+'/runner.mjs',r.runner.sha256);
  flags(r,'workerSourcesUnchanged modelHashesUnchanged jarUnchanged buildReportUnchanged runnerUnchanged inputSampleUnchanged');
  same(r.protectedBefore,cur.protected,'Eye protected baseline');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  flags(r.isolation,'headless windowsHide automaticLoopbackPort');flags(r.browser,'headless windowsHide');same(r.isolation.data,d+'/data','Eye isolation');
  const hook='frontend/src/composables/useCullingFaces.ts';same(r.fixedHook,{path:hook,sha256:cur.frontend[hook]},'Eye hook');
  for (const file of ['components/CullingFaceReview.vue','composables/useDetailPreview.ts','domain/culling-faces.ts','domain/eye-region.ts','domain/detail-region.ts','domain/recipe.ts','api/client.ts'])
    check(Object.hasOwn(r.eyeInputs,'frontend/src/'+file),'Missing eye input '+file);
  for (const [file,h] of Object.entries(r.eyeInputs)) same(h,cur.frontend[file],'Eye source '+file);
  same(r.workerSources,{...cur.worker,...cur.bytecode},'Eye Worker files');
  const env=r.workerRuntime;
  same(env,{python:'.venv/Scripts/python.exe',pythonSha256:io.ref('.venv/Scripts/python.exe').sha256,cwd:'worker',module:'studio_worker',bytecodeDisabled:true},'Eye Worker environment');
  for (const name of ['face_landmarker.task','face_detection_yunet_2023mar.onnx']) same(r.modelHashes[name],cur.models['worker/models/'+name],'Eye model '+name);
  eyeServices(io,r);
  const manifest=io.read('verification/r67-culling/evidence.json','e2bd6316d9b4b9c75d29ce95feb57e1e070848d1ddfd20f1f33fd0d3d6945349');
  same([r.sources.length,r.records.length,r.landmarkCreates.length,r.landmarkReceipts.length,r.eyes.length],[3,6,3,3,6],'Eye counts');
  for (const get of [e=>e.jobId,e=>e.ticket.renderKey,e=>e.artifact.id]) same(new Set(r.eyes.map(get)).size,6,'Distinct eye jobs, keys and artifacts');
  const phases=[],images=[],ids=[];
  for (const [i,[id,index,side]] of EYE_CASES.entries()) {
    const row=manifest.rows.find(x=>x.id===id),source=manifest.sources.find(x=>x.file===row.file);
    same(r.sources[i],{...source,name:source.file,file:source.localPath,id},'Eye sample '+id);
    io.ref(source.localPath,row.sourceSha256);same(source.sha256,row.sourceSha256,'Eye SHA');
    const rec=r.records[i],easy=r.records[i+3],create=r.landmarkCreates[i],reply=r.landmarkReceipts[i],pair=r.eyes.slice(2*i,2*i+2);
    check(rec.photoId && rec.jobId && rec.faces>=index && rec.labels.length===2 && reply.status>=200 && reply.status<300,'Eye detection '+id);
    same([rec.phase,rec.state,rec.sourceSha256,create.phase,create.path,reply.phase,reply.job.jobId],
      [id,'SUCCEEDED',source.sha256,id,'/api/v1/photos/'+rec.photoId+'/face-landmarks',id,rec.jobId],'Landmark identity '+id);
    same([easy.phase,easy.jobId,easy.photoId,easy.sourceSha256,easy.state],['easy',rec.jobId,rec.photoId,source.sha256,'SUCCEEDED'],'Reused landmarks '+id);
    same(checks[i],{id,index,side,labels:rec.labels,jobId:rec.jobId,eyeJobs:pair.map(e=>e.jobId)},'Eye check '+id);
    ids.push(rec.photoId);images.push(id);
    same(pair.map(e=>e.ids).sort(),[[33,133],[362,263]],'Eye corner indices '+id);
    check(pair[0].faceId===pair[1].faceId && pair[0].center.x<pair[1].center.x,'Eye order '+id);
    for (const [j,direction] of ['left','right'].entries()) {
      eyeCrop(io,r,pair[j],direction,rec,index,r.sources[i]);
      const label=id+'-'+direction;phases.push(label);images.push(label+'-100',label+'-200');
    }
    phases.push(id);
  }
  check(new Set(ids).size===3 && setup.kept===ids[0] && setup.kept===r.editedDraft.photoId && digest(r.editedDraft.draftHash),'Manual KEEP and draft');
  same(r.detailPosts,r.eyes.map(e=>({phase:e.id,path:'/api/v1/photos/'+e.photoId+'/draft-previews',request:e.request})),'Six eye requests');
  const mutations=r.network.filter(x=>x.event==='mutation');
  same(mutations.filter(x=>x.path.endsWith('/draft-previews')).length,6,'Eye preview count');
  check(!mutations.some(x=>/\/culling-runs\/|\/revisions$|\/organization$|\/cancel$/.test(x.path)),'Unexpected eye writes or cancellations');
  flags(checks[3],'draftAndDecisionUnchanged recoveryOffered');flags(checks[4],'originalEyeControlsAbsent reusedLandmarks');
  same(checks[4].photos,EYE_CASES.map(c=>c[0]),'Easy mode photos');
  same(r.preservation.map(x=>x.phase),[...phases,'restart','easy'],'Eye preservation phases');
  const first=r.preservation[0];
  for (const field of ['historySha256','draftSha256']) check(digest(r.baseline[field]),'Eye baseline '+field);
  same(first.decisions.map(x=>x.photoId).sort(),[...ids].sort(),'Culling photos');
  same(first.decisions.find(x=>x.photoId===setup.kept).decision,'KEEP','Kept photo');
  for (const v of r.preservation) same([v.unchanged,v.historySha256,v.draftSha256,v.cullingVersion,v.decisions],
    [true,r.baseline.historySha256,r.baseline.draftSha256,first.cullingVersion,first.decisions],'Eye preservation '+v.phase);
  screenshots(io,r,[...images,'restart',...EYE_CASES.map(([id])=>'easy-'+id)]);
  return {jarSha256:b.webJar.sha256,checks:r.checks.length,eyes:r.eyes.length,differentPixels:0,landmarks:3,refreshPreserved:true,previewPosts:6,cancellations:0,preservation:r.preservation.length};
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
  const locks=[59,60,61,63,66,67,68,69].map(n=>`.run/r${n}-selector.lock`),held=[];
  const run='.run/r69-delivery-audit-'+randomUUID(),startedAt=now(),token=json({run,pid:process.pid});
  const exists=p=>fs.existsSync(local(p)),replace=(p,data,expected)=>atomicReplace(local(p),data,{expected});
  function remove(p,data) {same(raw(p),data,'Concurrent change '+p);fs.unlinkSync(local(p));}
  function verify(expected) {
    io.unchanged();same(raw(POINTER),expected,'Concurrent pointer change');
    for (const p of locks) if (select) same(raw(p),token,'Selector lock');else check(!exists(p),'Selector busy '+p);
  }
  try {
    check(!exists(OUT),'R69 evidence already exists');
    for (const p of locks) {
      if (!select) {check(!exists(p),'Selector busy '+p);continue;}
      const fd=fs.openSync(local(p),'wx');held.push([p,fd]);fs.writeFileSync(fd,token);
    }
    ref('scripts/select-r69-web-build.mjs');
    const previous=raw(POINTER),cur=current(io),history=baseline(io,previous,cur);
    const receipts={worker:history.old.receipts.worker},docs={};
    for (const k of keys(paths)) {
      const r=docs[k]=io.read(opt[k]);receipts[k]={file:opt[k],sha256:refs[opt[k]]};
      same(r.runDir+'/report.json',opt[k],k+' path');
    }
    const b=docs.build,webJar={file:b.webJar.path,sha256:b.webJar.sha256};
    const fullweb=build(io,b,cur,history),{workerBinding}=history;
    const checks={fullweb,worker:{tests:workerBinding.tests,rerun:false,
      fullInventoryFrozenDuringSuite:workerBinding.fullInventoryFrozenDuringSuite,inheritedFixtures:workerBinding.inheritedFixtures},
      detail:detail(io,docs.detail,b,cur,receipts.build),eye:eye(io,docs.eye,b,cur,receipts.build)};
    const dest=`releases/r69-web/${webJar.sha256}/${JAR}`;
    if (exists(dest)) ref(dest,webJar.sha256);
    verify(previous);check(!exists(OUT),'Concurrent R69 evidence');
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
