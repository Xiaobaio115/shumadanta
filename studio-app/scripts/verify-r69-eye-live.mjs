import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r69-eye-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.equal(build.frontendInputsUnchanged,true);
assert.equal(build.protectedBuildsUnchanged,true);
assert.equal(build.officialDataUnchanged,true);
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r69-eye-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
// Playwright's launcher omits windowsHide; enforce it inside this runner only.
const browserChildren=[];
const originalSpawn=childProcess.spawn;
childProcess.spawn=function(command,args,options) {
  const child=originalSpawn.call(this,command,args,{...options,windowsHide:true});
  browserChildren.push(child);return child;
};
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real landmarks, six full-resolution eye crops against upright source pixels, mode isolation and restart.',
  limits:['No independent quality acceptance.'],
  isolation:{headless:true,windowsHide:true,data:rel(data),automaticLoopbackPort:true},
  network:[],injectedFailures:[],preservation:[],eyes:[],detailPosts:[],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],landmarkCreates:[],records:[]};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {assert.notEqual(f.name.toLowerCase(),'contact.jpg');out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
const protectedBefore={};
for(const d of ['data','backend/target','frontend/dist']) protectedBefore[d]=manifest(path.join(root,d));
report.protectedBefore=protectedBefore;
report.workerSources=manifest(path.join(root,'worker/studio_worker'));
report.workerRuntime={python:rel(python),pythonSha256:hash(python),cwd:'worker',module:'studio_worker',bytecodeDisabled:true};
report.runner={file:rel(import.meta.filename),sha256:hash(import.meta.filename)};
const hook='frontend/src/composables/useCullingFaces.ts';
assert.equal(hash(path.join(root,hook)),build.frontendInputs[hook],'Fixed hook matches final build input');
report.fixedHook={path:hook,sha256:hash(path.join(root,hook))};
report.eyeInputs={};
for(const name of ['components/CullingFaceReview.vue','composables/useDetailPreview.ts','domain/culling-faces.ts',
  'domain/eye-region.ts','domain/detail-region.ts','domain/recipe.ts','api/client.ts']) {
  const file='frontend/src/'+name;
  report.eyeInputs[file]=hash(path.join(root,file));
  assert.equal(report.eyeInputs[file],build.frontendInputs[file],file+' must match candidate');
}
const serviceHandles=[]; let generation=0, browser, page, base, port;
const identities=[];
const processCode = `import sys,json,psutil,time
request=json.load(sys.stdin)
def identity(p): return {'pid':p.pid,'created':p.create_time(),'parent':p.ppid(),'command':p.cmdline()}
def matches(i):
 try:
  p=psutil.Process(i['pid'])
  return p if abs(p.create_time()-i['created'])<0.001 else None
 except psutil.NoSuchProcess:return None
if request['op']=='remember':
 result={}
 for i in request.get('known',[]):
  p=matches(i)
  if p:
   for q in [p]+p.children(recursive=True):
    try:result[q.pid]=identity(q)
    except psutil.NoSuchProcess:pass
 for pid in request.get('pids',[]):
  try:
   p=psutil.Process(pid)
   if p.ppid()!=request['parent']:raise RuntimeError('Unexpected parent')
   for q in [p]+p.children(recursive=True):
    try:result[q.pid]=identity(q)
    except psutil.NoSuchProcess:pass
  except psutil.NoSuchProcess:pass
 print(json.dumps(list(result.values())))
elif request['op']=='owner':
 print(json.dumps(sorted(set(c.pid for c in psutil.net_connections(kind='tcp') if c.status=='LISTEN' and c.laddr.port==request['port']))))
elif request['op']=='stop':
 targets={}
 for i in request['known']:
  p=matches(i)
  if p:
   for q in [p]+p.children(recursive=True):
    try:targets[q.pid]=(q,q.create_time())
    except psutil.NoSuchProcess:pass
 stopped=[]
 for p,created in reversed(list(targets.values())):
  try:
   if p.create_time()==created:
    saved=identity(p);p.terminate();stopped.append(saved)
  except psutil.NoSuchProcess:pass
 gone,alive=psutil.wait_procs([p for p,c in targets.values()],timeout=5)
 if alive:raise RuntimeError('Owned processes remain: '+str([p.pid for p in alive]))
 print(json.dumps({'stopped':stopped,'remaining':[]}))
`;
function processes(input) {
  const r=spawnSync(python,['-B','-X','utf8','-c',processCode],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:15000});
  assert.equal(r.status,0,'Process identity check: '+(r.stderr||r.error)); return JSON.parse(r.stdout);
}
function remember() {
  const found=processes({op:'remember',parent:process.pid,pids:serviceHandles.filter(x=>x.child.exitCode===null&&x.child.signalCode===null).map(x=>x.child.pid),known:identities});
  for(const i of found) if(!identities.some(x=>x.pid===i.pid&&x.created===i.created))identities.push(i);
}
async function until(label,fn,timeout=90000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {const value=await fn();if(value)return value;await delay(180);}
  throw new Error('Timed out: '+label);
}
async function read(route) {
  const response=await fetch(base+'/api/v1'+route,{signal:AbortSignal.timeout(10000)});
  const result=await response.json();assert.ok(response.ok&&'data'in result,route+': '+JSON.stringify(result));return result.data;
}
async function startService(role,command,args,cwd,env) {
  const fd=fs.openSync(path.join(run,`${role}-${generation}.log`),'wx');
  const child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore',fd,fd]});
  serviceHandles.push({role,child,fd});child.on('error',e=>{report.serviceError=String(e);});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  remember();report.lifecycle.push({event:'started',role,generation,pid:child.pid,at:new Date().toISOString()});write();return child;
}
async function start() {
  assert.equal(hash(jar),report.build.jarSha256,'Same final JAR at every start');
  assert.deepEqual(manifest(path.join(root,'worker/studio_worker')),report.workerSources,'Same worker at every start');
  for(const [n,h] of Object.entries(report.modelHashes))assert.equal(hash(path.join(root,'worker/models',n)),h,'Same model at every start');
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r69.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
  report.lifecycle.push({event:'ready',generation,jarSha256:hash(jar),port,backendPid:child.pid,workerOnline:true,workerConfigured:true});write();
  return nonce;
}
async function stop() {
  if(!serviceHandles.length)return;
  remember(); const result=processes({op:'stop',known:identities});
  for(const x of serviceHandles) {await until('child exit',()=>x.child.exitCode!==null||x.child.signalCode!==null,10000);fs.closeSync(x.fd);}
  serviceHandles.length=0;
  assert.deepEqual(processes({op:'owner',port}),[],'Isolated listening port released');
  report.lifecycle.push({event:'stopped',generation,at:new Date().toISOString(),...result});write();
}
async function check(name,fn) {const result=await fn();report.checks.push({name,passed:true,at:new Date().toISOString(),result});write();console.log('passed: '+name);}
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
const cullDialog = () => page.getByRole('dialog',{name:'辅助选片',exact:true});
const compare = () => page.getByRole('dialog',{name:'原始代理比对',exact:true});
const panel = id => compare().locator('.culling-face-review[data-photo-id="'+id+'"]');
async function closeCompare() {await compare().getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(compare()).toHaveCount(0);}
async function openCompare(photo) {
  await cullDialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'查看原始代理 '+photo.displayName,exact:true}).click();
  await expect(compare()).toBeVisible();await compare().getByLabel('比对参考照片').selectOption('');
}
async function drafts() {
  return page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([key])=>/^tart:draft(?:-copy)?:/.test(key)).sort(([a],[b])=>a.localeCompare(b))));
}
let projectId,photo,culling,baseline,photos,phase='setup';
const createResponses=[];
function createResponse() {
  return page.waitForResponse(r=>r.url()===base+'/api/v1/photos/'+photo.id+'/face-landmarks'&&r.request().method()==='POST',{timeout:30000});
}
async function realCreate(response) {
  assert.ok(response.ok(),'Real landmark creation must succeed');
  const job=(await response.json()).data;
  assert.ok(job.jobId);createResponses.push({phase,status:response.status(),job});write();return job;
}
async function completed() {
  await expect(panel(photo.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible({timeout:180000});
  await expect(panel(photo.id).locator('svg')).toBeVisible();
  const job=await read('/photos/'+photo.id+'/face-landmarks');
  assert.equal(job.state,'SUCCEEDED');assert.equal(job.photoId,photo.id);
  assert.equal(job.detection.version,'mediapipe-landmarks-v1');assert.ok(job.detection.faces.length>0);
  assert.equal(job.detection.sourceSha256,report.sources.find(x=>x.name===photo.displayName).sha256);
  report.records.push({phase,photoId:photo.id,jobId:job.jobId,state:job.state,sourceSha256:job.detection.sourceSha256,faces:job.detection.faces.length});
  remember();return job;
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function snapshot() {
  const history={};
  for(const {id} of photos) history[id]={photo:await read('/photos/'+id),revisions:await read('/photos/'+id+'/revisions')};
  return {culling:await read('/culling-runs/'+culling.id),drafts:await drafts(),history};
}
async function preserved(label) {
  const actual=await snapshot();
  assert.deepEqual(actual,baseline,label+': decisions, culling version, drafts, all photos and revisions unchanged');
  report.preservation.push({phase:label,unchanged:true,cullingVersion:actual.culling.version,
    decisions:actual.culling.items.map(i=>({photoId:i.photoId,decision:i.decision})),
    draftSha256:sha(JSON.stringify(actual.drafts)),historySha256:sha(JSON.stringify(actual.history))});write();
}

// Independent of the UI's measure(), originalEyeRegion() and detailBox().
function eyeTargets(detection,index) {
  const face=detection.faces[index-1];assert.ok(face?.mesh,'Missing selected face mesh');
  const targets=[[33,133],[362,263]].map(ids=>{
    const corners=ids.map(i=>face.mesh[i]);
    const [[x1,y1],[x2,y2]]=corners;
    assert.ok([x1,y1,x2,y2].every(Number.isFinite));
    const center={x:(x1+x2)/2,y:(y1+y2)/2};
    assert.ok(Object.values(center).every(n=>n>=0&&n<=1));
    return {faceIndex:index,faceId:face.id,ids,corners,center};
  }).sort((a,b)=>a.center.x-b.center.x);
  assert.ok(targets[0].center.x<targets[1].center.x);
  return targets;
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
function verifyRequest(req,current,source,center) {
  const recipe=originalRecipe({photoId:current.id,originalSha256:source.sha256,orientation:current.orientation});
  const draftHash=sha(JSON.stringify(canonical(recipe)));
  assert.ok(current.currentRevisionId);assert.equal(current.currentRevision.id,current.currentRevisionId);
  assert.deepEqual(current.currentRevision.recipe.source,recipe.source);
  const {detailRegion,...body}=req;
  assert.deepEqual(body,{basisRevisionId:current.currentRevisionId,recipe,draftHash,maxEdge:256,previewQuality:'EXACT'});
  assert.deepEqual(Object.keys(detailRegion).sort(),['x','y']);
  for(const axis of ['x','y'])assert.ok(Number.isFinite(detailRegion[axis])&&Math.abs(detailRegion[axis]-center[axis])<=1e-12,
    `Wrong ${axis} midpoint: ${detailRegion[axis]} vs ${center[axis]}`);
}
// Decode once per pair. The expected crop comes only from source dimensions and landmark corners.
const oracleCode=`import json,sys,math,hashlib,sqlite3
from pathlib import Path
from PIL import Image
import numpy as np
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
q=json.load(sys.stdin)
decoded=decode_image(Path(q['source']),Limits())
assert not decoded.raw_linear
w,h=decoded.image.size
conn=sqlite3.connect(Path(q['db']).as_uri()+'?mode=ro',uri=True)
conn.row_factory=sqlite3.Row
results=[]
for eye in q['eyes']:
    (x1,y1),(x2,y2)=eye['corners']
    def origin(t,n): return max(0,min(math.floor(t*n)-128,n-256))
    l,t=origin((x1+x2)/2,w),origin((y1+y2)/2,h)
    a,b=min(256,w),min(256,h)
    box=dict(left=l,top=t,width=a,height=b,fullWidth=w,fullHeight=h)
    ref=np.asarray(decoded.image.crop((l,t,l+a,t+b)).convert('RGBA'))
    with Image.open(eye['file']) as image:
        assert image.format=='PNG' and image.size==(a,b) and image.n_frames==1
        got=np.asarray(image.convert('RGBA'))
    diff=np.abs(ref.astype('int16')-got.astype('int16'))
    attempts=[dict(r) for r in conn.execute('SELECT job_id,worker_id,state,attempt_no FROM job_attempt WHERE job_id=?',(eye['jobId'],))]
    results.append(dict(expectedRegion=box,attempts=attempts,sourcePixelsSha256=hashlib.sha256(ref.tobytes()).hexdigest(),
        pngPixelsSha256=hashlib.sha256(got.tobytes()).hexdigest(),differentPixels=int(np.any(diff!=0,axis=2).sum()),
        differentChannels=int((diff!=0).sum()),maxDelta=int(diff.max()),colorPolicy=decoded.metadata['colorPolicy']))
print(json.dumps(results))`;
function comparePair(source,pair) {
  const input={source:path.join(root,source.file),db:path.join(data,'app.db'),
    eyes:pair.map(x=>({file:path.join(root,x.file),corners:x.corners,jobId:x.jobId}))};
  const r=spawnSync(python,['-B','-X','utf8','-c',oracleCode],{cwd:path.join(root,'worker'),windowsHide:true,
    encoding:'utf8',input:JSON.stringify(input),timeout:60000});
  assert.equal(r.status,0,r.stderr||String(r.error));
  const results=JSON.parse(r.stdout);assert.equal(results.length,2);
  for(const [i,eye] of pair.entries())eye.pixels=results[i];write();
  for(const {pixels,region,jobId} of pair) {
    assert.ok(pixels.attempts.some(a=>a.job_id===jobId&&a.state==='SUCCEEDED'&&a.worker_id.startsWith('cpu-')));
    assert.deepEqual(region,pixels.expectedRegion);
    assert.equal(pixels.differentPixels,0);assert.equal(pixels.maxDelta,0);
    assert.equal(pixels.sourcePixelsSha256,pixels.pngPixelsSha256);
  }
}
async function displayEye(img,zoom,src,center,box,factor) {
  await expect(zoom).toHaveText(factor*100+'%');
  await expect(img).toBeVisible({timeout:30000});
  const display=await img.evaluate(async (el,{center,box})=>{
    await el.decode();
    const r=el.getBoundingClientRect(),viewer=el.parentElement,v=viewer.getBoundingClientRect();
    const x=r.left+(center.x*box.fullWidth-box.left)*r.width/box.width;
    const y=r.top+(center.y*box.fullHeight-box.top)*r.height/box.height;
    return {src:el.currentSrc,natural:[el.naturalWidth,el.naturalHeight],
      devicePixels:[r.width*devicePixelRatio,r.height*devicePixelRatio],
      midpointInViewer:[x-v.left,y-v.top],midpointVisible:document.elementFromPoint(x,y)===el};
  },{center,box});
  assert.equal(display.src,src);assert.deepEqual(display.natural,[box.width,box.height]);
  assert.deepEqual(display.devicePixels,[box.width*factor,box.height*factor]);
  assert.equal(display.midpointVisible,true,JSON.stringify(display));return display;
}
async function checkEye(source,landmarks,target,side) {
  const label=source.id+'-'+side, current=baseline.history[photo.id].photo;
  const p=panel(photo.id),button=p.getByTestId('eye-'+side),zoom=p.getByTestId('eye-zoom'),img=p.getByTestId('eye-pixels');
  await expect(button).toHaveAttribute('aria-pressed','false');await expect(img).toHaveCount(0);
  const count=report.detailPosts.length,images=new Map();
  const capture=r=>{if(r.request().resourceType()==='image')images.set(r.url(),r);};
  page.on('response',capture);
  try {
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===base+'/api/v1/photos/'+photo.id+'/draft-previews',{timeout:30000}),
      button.click(),
    ]);
    assert.equal(response.status(),202);const request=response.request().postDataJSON(),ticket=(await response.json()).data;
    const ifMatch=response.request().headers()['if-match'];assert.equal(ifMatch,`"${current.version}"`);
    verifyRequest(request,current,source,target.center);
    assert.notEqual(request.draftHash,report.editedDraft.draftHash);
    assert.ok(ticket.jobId&&ticket.renderKey);assert.equal(ticket.revisionId,current.currentRevisionId);
    assert.equal(ticket.draftHash,request.draftHash);assert.equal(ticket.previewQuality,'EXACT');
    const job=await until(label+' CPU preview',async()=>{
      const j=await read('/jobs/'+ticket.jobId);assert.ok(!['CANCELLED','FAILED'].includes(j.state),JSON.stringify(j));
      return j.state==='SUCCEEDED'&&j;
    },180000);
    assert.equal(job.id,ticket.jobId);assert.equal(job.type,'PREVIEW');assert.equal(job.photoId,photo.id);
    assert.equal(job.revisionId,current.currentRevisionId);
    assert.deepEqual(job.request,{...request,renderKey:ticket.renderKey});
    const region=job.metrics.detailRegion;assert.deepEqual([region.fullWidth,region.fullHeight],[landmarks.detection.width,landmarks.detection.height]);
    assert.equal(job.artifacts.length,1);const [artifact]=job.artifacts;
    assert.ok(artifact.id);assert.equal(artifact.role,'PREVIEW');assert.equal(artifact.mime,'image/png');
    assert.deepEqual([artifact.width,artifact.height],[region.width,region.height]);
    const src=base+'/api/v1/artifacts/'+artifact.id+'/content';
    const record={id:source.id,side,...target,photoId:photo.id,landmarkJobId:landmarks.jobId,sourceSha256:source.sha256,
      ifMatch,request,ticket,jobId:job.id,state:job.state,revisionId:job.revisionId,region,artifact,display:[]};
    report.eyes.push(record);write();
    await expect(button).toHaveAttribute('aria-pressed','true');
    for(const factor of [1,2,1]) {
      if(record.display.length)await zoom.click();
      record.display.push(await displayEye(img,zoom,src,target.center,region,factor));
      if(record.display.length<3)await screenshot(label+'-'+factor*100);
    }
    if(label==='A05-right') {
      // Exercise the real five-second culling refresh while the same eye is open.
      const refresh=await page.waitForResponse(r=>r.request().method()==='GET'&&
        r.url()===base+'/api/v1/culling-runs/'+culling.id,{timeout:15000});
      assert.equal(refresh.status(),200);assert.deepEqual((await refresh.json()).data,baseline.culling);
      await delay(500); // span the viewer's 120 ms debounce after the list update
      record.afterRefresh=await displayEye(img,zoom,src,target.center,region,1);
      await expect(button).toHaveAttribute('aria-pressed','true');
      assert.equal(report.detailPosts.length,count+1,'Culling refresh resubmitted the eye preview');
    }
    // Save the actual image response that populated this <img>, without refetching it.
    const png=images.get(src);assert.ok(png,'No browser response for '+src);assert.equal(png.status(),200);
    assert.match(png.headers()['content-type'],/^image\/png\b/);
    const bytes=await png.body();assert.equal(sha(bytes),artifact.sha256);
    const file=path.join(run,label+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});
    record.file=rel(file);record.sha256=hash(file);assert.equal(record.sha256,artifact.sha256);
    await button.click();await expect(img).toHaveCount(0);await expect(zoom).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-pressed','false');await expect(p.locator('svg')).toBeVisible();
    assert.equal(report.detailPosts.length,count+1);record.closed=true;await preserved(label);return record;
  } finally {page.off('response',capture);}
}
write();console.log('R69 eye run: '+run);
try {
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'verification/r67-culling/evidence.json'),'utf8'));
  const cases=[['A05',1,'右'],['B06',1,'左'],['A02',3,'']];
  report.sources=cases.map(([id])=>{const row=manifest.rows.find(r=>r.id===id),source=manifest.sources.find(x=>x.file===row.file);assert.equal(hash(path.join(root,source.localPath)),row.sourceSha256);return {...source,name:source.file,file:source.localPath,id};});
  report.modelHashes=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(path.join(root,'worker/models',n))]));
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  base='http://127.0.0.1:'+port;report.base=base;
  const firstNonce=await start();
  browser=await chromium.launch({channel:'msedge',headless:true});
  report.browser={version:browser.version(),channel:'msedge',headless:true,windowsHide:true};
  page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  page.on('request',r=>{
    const pathname=new URL(r.url()).pathname;
    if(r.method()==='POST'&&pathname.endsWith('/draft-previews')&&r.postDataJSON().detailRegion)
      report.detailPosts.push({phase,path:pathname,request:r.postDataJSON()});
    if(r.method()==='POST'&&/\/face-landmarks$/.test(pathname))report.landmarkCreates.push({phase,path:pathname,at:new Date().toISOString()});
    if(phase!=='setup'&&!['GET','HEAD'].includes(r.method()))report.network.push({phase,event:'mutation',method:r.method(),path:pathname});
  });
  page.on('response',r=>{
    const pathname=new URL(r.url()).pathname;
    if(pathname.includes('/face-landmarks')||pathname==='/api/v1/system/capabilities')report.network.push({phase,event:'response',method:r.request().method(),path:pathname,status:r.status(),at:new Date().toISOString()});
  });
  await check('isolated licensed import, saved manual KEEP and nonempty draft baseline',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog');
    await d.getByLabel('项目名称',{exact:true}).fill('R69 原图逐眼复核');
    await d.locator('input[type="file"]').setInputFiles(report.sources.map(x=>path.join(root,x.file)));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());
    const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,3);projectId=new URL(response.url()).pathname.split('/')[4];
    for(const id of result.ingestJobIds)await until('ingest',async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';},180000);
    photos=(await read('/projects/'+projectId+'/photos')).items;assert.equal(photos.length,3);
    photo=photos.find(p=>p.displayName===report.sources[0].name);assert.ok(photo);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photo.id);
    await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});
    await page.getByLabel('曝光数值',{exact:true}).fill('0.3');await page.getByLabel('曝光数值',{exact:true}).press('Tab');
    const edited=await until('nonempty exposure draft',async()=>{
      const draft=JSON.parse((await drafts())['tart:draft:'+photo.id]||'null');
      return draft?.recipe.colorNodes[0].params.exposureEv===0.3&&draft;
    });
    assert.equal(edited.basisRevisionId,photo.currentRevisionId);assert.ok(edited.draftHash);
    report.editedDraft={photoId:photo.id,basis:edited.basisRevisionId,draftHash:edited.draftHash,exposureEv:0.3};
    await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'辅助选片',exact:true}).click();await expect(cullDialog()).toBeVisible();
    const created=page.waitForResponse(r=>r.url().endsWith('/culling-runs')&&r.request().method()==='POST');
    await cullDialog().getByRole('button',{name:'开始分析',exact:true}).click();const cResponse=await created;assert.ok(cResponse.ok());culling=(await cResponse.json()).data;
    culling=await until('culling analysis',async()=>{const c=await read('/culling-runs/'+culling.id);assert.ok(!['FAILED','PARTIAL','CANCELLED'].includes(c.state),JSON.stringify(c));return c.state==='SUCCEEDED'&&c;},180000);
    assert.equal(culling.items.length,3);assert.equal(culling.items[0].decision,'UNREVIEWED');
    const tile=cullDialog().getByTestId('culling-photo-'+photo.id);await expect(tile).toBeVisible();
    await tile.getByRole('button',{name:'保留',exact:true}).click();
    await until('manual KEEP persisted',async()=>(await read('/culling-runs/'+culling.id)).items.find(i=>i.photoId===photo.id).decision==='KEEP');
    await expect(cullDialog().getByText('决定保存于本机项目',{exact:true})).toBeVisible();
    await until('draft',async()=>Object.keys(await drafts()).length>0);report.kept=photo;return {projectId,run:culling.id,kept:photo.id};
  });
  baseline=await snapshot();assert.equal(baseline.culling.items.find(i=>i.photoId===report.kept.id).decision,'KEEP');
  report.baseline={historySha256:sha(JSON.stringify(baseline.history)),draftSha256:sha(JSON.stringify(baseline.drafts)),
    revisionIds:photos.map(p=>({photoId:p.id,ids:baseline.history[p.id].revisions.items.map(r=>r.id)}))};
  for(const [id,index,side] of cases)await check(id,async()=>{
   phase=id;const source=report.sources.find(s=>s.id===id);
   photo=photos.find(p=>p.displayName===source.name);assert.ok(photo);await openCompare(photo);
   const pending=createResponse();await panel(photo.id).getByRole('button',{name:'检查人脸',exact:true}).click();const created=await realCreate(await pending);const job=await completed();assert.equal(job.jobId,created.jobId);
   if(index>1)await panel(photo.id).getByLabel('查看哪张人脸').selectOption({index:index-1});
   const eyes=panel(photo.id).getByTestId('face-expression-review').locator('.needs-review');await expect(eyes).toHaveCount(2);
   const labels=await eyes.allTextContents();report.records.at(-1).labels=labels;write();
   if(side){assert.ok(labels[side==='左'?0:1].includes('画面'+side+'眼 · 侧脸可能遮挡这只眼'),JSON.stringify(labels));assert.ok(!labels[side==='左'?1:0].includes('侧脸可能遮挡这只眼'));}
   else assert.ok(labels.every(t=>t.includes('睁闭待核实')),JSON.stringify(labels));
   await expect(panel(photo.id).getByTestId('face-review-measurements')).toBeVisible();await screenshot(id);
   const targets=eyeTargets(job.detection,index),pair=[];
   for(const [i,direction] of ['left','right'].entries())pair.push(await checkEye(source,job,targets[i],direction));
   comparePair(source,pair);await closeCompare();await preserved(id);
   return {id,side,index,labels,jobId:job.jobId,eyeJobs:pair.map(e=>e.jobId)};
  });
  photo=report.kept;
  await check('restart',async()=>{
    phase='restart';await cullDialog().getByRole('button',{name:'关闭对话框',exact:true}).click();await stop();const nonce=await start();assert.notEqual(nonce,firstNonce);
    await page.reload();await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});
    await expect(page.getByRole('button',{name:'恢复草稿',exact:true})).toBeVisible();
    await preserved('restart');assert.equal(report.landmarkCreates.length,3);await screenshot('restart');
    return {draftAndDecisionUnchanged:true,recoveryOffered:true};
  });
  await check('easy mode after restart',async()=>{
    phase='easy';const easy=page.getByRole('button',{name:'轻松创作',exact:true});await easy.click();
    await expect(easy).toHaveAttribute('aria-current','page');
    await page.getByRole('button',{name:'辅助选片',exact:true}).click();await expect(cullDialog()).toBeVisible();
    await expect(cullDialog().getByTestId('culling-photo-'+report.kept.id).getByRole('button',{name:'保留',exact:true})).toHaveAttribute('aria-pressed','true');
    for(const [id,index] of cases) {
      const previous=report.records.find(r=>r.phase===id);photo=photos.find(p=>p.id===previous.photoId);
      await openCompare(photo);const p=panel(photo.id);await expect(p.getByText('看看眼睛状态',{exact:true})).toBeVisible();
      await p.getByRole('button',{name:'检查人脸',exact:true}).click();const job=await completed();assert.equal(job.jobId,previous.jobId);
      if(index>1)await p.getByLabel('查看哪张人脸').selectOption({index:index-1});
      const labels=p.getByTestId('face-expression-review').locator('.needs-review');await expect(labels).toHaveText(previous.labels);
      for(const name of ['eye-left','eye-right','eye-zoom','eye-pixels','face-review-measurements'])await expect(p.getByTestId(name)).toHaveCount(0);
      await screenshot('easy-'+id);await closeCompare();
    }
    await preserved('easy');assert.equal(report.landmarkCreates.length,3);
    return {photos:cases.map(([id])=>id),originalEyeControlsAbsent:true,reusedLandmarks:true};
  });
  assert.equal(report.eyes.length,6);assert.equal(new Set(report.eyes.map(e=>e.jobId)).size,6);
  assert.deepEqual(report.detailPosts,report.eyes.map(e=>({phase:e.id,path:'/api/v1/photos/'+e.photoId+'/draft-previews',request:e.request})));
  assert.equal(report.network.filter(r=>r.event==='mutation'&&r.path.endsWith('/draft-previews')).length,6);
  assert.deepEqual(report.network.filter(r=>r.event==='mutation'&&/\/jobs\/[^/]+\/cancel$/.test(r.path)),[],
    'No job cancellation during eye review, restart or easy mode');
  const unwantedMutations=report.network.filter(r=>r.event==='mutation'&&(/\/culling-runs\//.test(r.path)||/\/revisions$|\/organization$/.test(r.path)));
  report.landmarkReceipts=createResponses;assert.equal(createResponses.length,3);
  assert.deepEqual(unwantedMutations,[],'No decision/revision/organization writes during verification');
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {
  report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);
} finally {
  try {
    report.browserIdentities=processes({op:'remember',parent:process.pid,pids:browserChildren.filter(c=>c.exitCode===null&&c.signalCode===null).map(c=>c.pid),known:[]});
    if(browser)await browser.close();
    report.browserCleanup=processes({op:'stop',known:report.browserIdentities});
  } catch(e){report.status='failed';report.browserCleanupError=String(e);}
  childProcess.spawn=originalSpawn;
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  try {
    report.protectedUnchanged={};
    for(const [d,m] of Object.entries(protectedBefore)) {
      report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);
      if(!report.protectedUnchanged[d])report.status='failed';
    }
    report.workerSourcesUnchanged=JSON.stringify(manifest(path.join(root,'worker/studio_worker')))===JSON.stringify(report.workerSources);
    report.modelHashesUnchanged=Object.entries(report.modelHashes||{}).every(([n,h])=>hash(path.join(root,'worker/models',n))===h);
    report.jarUnchanged=hash(jar)===report.build.jarSha256;
    report.buildReportUnchanged=hash(buildReport)===report.build.sha256;
    report.runnerUnchanged=hash(import.meta.filename)===report.runner.sha256&&hash(path.join(run,'runner.mjs'))===report.runner.sha256;
    report.inputSampleUnchanged=(report.sources||[]).every(s=>hash(path.join(root,s.file))===s.sha256);
    if(!report.workerSourcesUnchanged||!report.modelHashesUnchanged||!report.jarUnchanged||!report.buildReportUnchanged||!report.runnerUnchanged||!report.inputSampleUnchanged)report.status='failed';
  } catch(e){report.status='failed';report.protectionError=String(e);}
  report.finishedAt=new Date().toISOString();write();
  console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
