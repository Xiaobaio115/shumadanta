import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-batch-beauty-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-batch-beauty-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'20-photo professional portrait batches, real per-photo CPU landmarks, draft/identity isolation, partial review, retry, saved export and restart',
  limits:['20 files from 3 licensed portrait originals plus 1 generated nonportrait; not 20 independent portraits','Resized JPEG derivatives; no RAW, model accuracy or full A18 quality claim','Built-in beauty parameters and pinned models only; no external preset assets copied'],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],expectedHttpConflicts:[]};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true})) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {assert.notEqual(f.name.toLowerCase(),'contact.jpg');out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
const protectedBefore={};
for(const d of ['data','backend/target','frontend/dist']) protectedBefore[d]=manifest(path.join(root,d));
report.workerSources=manifest(path.join(root,'worker/studio_worker'));
const serviceHandles=[]; let generation=0, browser, page, peer, base, port;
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
   if p.create_time()==created:p.terminate();stopped.append(p.pid)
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
async function start(withWorker=true) {
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  if(withWorker) await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  if(withWorker) await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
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
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}



async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const receipt=()=>page.evaluate(()=>{const entry=Object.entries(localStorage).find(([k])=>k.startsWith('tart:batch-beauty:'));return entry?JSON.parse(entry[1]):null;});
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:')).map(([k,v])=>[k.slice('tart:draft:'.length),JSON.parse(v)])));
const dialog=()=>page.getByRole('dialog',{name:'批量人像精修',exact:true});
write();console.log('R43 portrait batch run: '+run);
try {
  const manifestFile=path.join(root,'verification/r25-samples/manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const names=['closed-eyes-hat.jpg','closed-eyes-color.jpg','group-four.jpg'];
  const sources=names.map(name=>manifest.samples.find(s=>s.filename===name&&s.status==='downloaded'));
  assert.ok(sources.every(Boolean));for(const s of sources){assert.equal(s.localPath,'verification/r25-samples/'+s.filename);assert.equal(hash(path.join(root,s.localPath)),s.sha256);}
  report.sources=sources.map(s=>({file:s.localPath,sha256:s.sha256,license:s.license,sourceUrl:s.sourceUrl}));
  report.modelHashes=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(path.join(root,'worker/models',n))]));
  const inputs=path.join(run,'inputs');fs.mkdirSync(inputs);
  const generation=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,ImageOps,ImageDraw\nfrom pathlib import Path\nimport sys\nr=Path(sys.argv[1])\nfor i in range(19):\n im=ImageOps.exif_transpose(Image.open(sys.argv[2+i%3])).convert('RGB');im.thumbnail((1024,1024),Image.Resampling.LANCZOS);im.save(r/('%02d-portrait.jpg'%(i+1)),quality=94)\nim=Image.new('RGB',(800,600),'#bfc8c7');ImageDraw.Draw(im).ellipse((200,100,600,500),fill='#aa5033');im.save(r/'20-circle.png')",inputs,...sources.map(s=>path.join(root,s.localPath))],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(generation.status,0,generation.stderr);
  const files=fs.readdirSync(inputs).sort().map(n=>path.join(inputs,n));report.inputs=files.map((f,i)=>({file:rel(f),sha256:hash(f),source:i<19?sources[i%3].localPath:'generated',transform:i<19?'EXIF transpose, max 1024 LANCZOS, RGB JPEG q94':'RGB circle'}));
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  report.landmarkCreates=[];page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/face-landmarks'))report.landmarkCreates.push({path:new URL(r.url()).pathname,at:new Date().toISOString()});});
  let projectId,photos,dirtyPhoto,dirtyDraft,successful,successfulDraft,exportedRevision;
  await check('Import 20 files and preserve a pre-existing draft',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();let d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 逐图人像批次');await d.locator('input[type=file]').setInputFiles(files);
    const importing=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await importing;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,20);projectId=new URL(response.url()).pathname.split('/')[4];for(const id of result.ingestJobIds)await done(id);
    photos=(await read('/projects/'+projectId+'/photos?limit=50')).items;assert.equal(photos.length,20);dirtyPhoto=photos.find(p=>p.displayName==='01-portrait.jpg');await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+dirtyPhoto.id);await image();await page.getByLabel('曝光数值',{exact:true}).fill('0.3');await page.getByLabel('曝光数值',{exact:true}).press('Tab');await until('existing draft',async()=>!!(await drafts())[dirtyPhoto.id]);dirtyDraft=(await drafts())[dirtyPhoto.id];await page.getByRole('button',{name:'全选',exact:true}).click();return {projectId,photos:photos.length,dirtyPhoto:dirtyPhoto.id};
  });
  await check('Real CPU batch freezes selection and creates independent per-photo draft layers',async()=>{
    await page.getByTestId('open-batch-beauty').click();await dialog().getByLabel('批量美颜档位',{exact:true}).selectOption('BALANCED');await dialog().getByLabel('批量美颜强度',{exact:true}).fill('60');await page.getByTestId('batch-beauty-start').click();await until('receipt frozen',async()=>!!(await receipt())?.items?.length);await dialog().getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('button',{name:'清空',exact:true}).click();await page.getByTestId('open-batch-beauty').click();await expect(dialog().getByLabel('批量美颜档位',{exact:true})).toHaveValue('BALANCED');await expect(dialog().getByLabel('批量美颜强度',{exact:true})).toHaveValue('60');
    await until('all 20 items terminal',async()=>{const r=await receipt();return r?.finishedAt&&r.items.length===20&&r.items.every(i=>['APPLIED','REVIEW'].includes(i.status));},600000);
    const r=await receipt(),dd=await drafts();assert.equal(r.strength,60);assert.equal(r.preset.id,'BALANCED');assert.deepEqual(dd[dirtyPhoto.id],dirtyDraft);assert.equal(r.items.find(i=>i.photoId===dirtyPhoto.id).status,'REVIEW');assert.equal(r.items.find(i=>i.name==='20-circle.png').status,'REVIEW');
    const applied=r.items.filter(i=>i.status==='APPLIED');assert.ok(applied.length>=2,'At least independent single-person portraits must apply');const layerIds=new Set(),instances=new Set();const checks=[];
    for(const item of applied){const photo=await read('/photos/'+item.photoId);assert.equal(photo.currentRevisionId,item.basisId);const d=dd[item.photoId];assert.ok(d);assert.deepEqual(d.recipe.source,photo.currentRevision.recipe.source);assert.deepEqual(d.recipe.framing,photo.currentRevision.recipe.framing);assert.deepEqual(d.recipe.colorNodes,photo.currentRevision.recipe.colorNodes);const job=await read('/photos/'+item.photoId+'/face-landmarks/'+item.jobId);assert.equal(job.detection.sourceSha256,item.sourceSha256);assert.equal(job.detection.faces.length,item.faces.length);assert.equal(d.recipe.localAdjustments.length,item.faces.length);for(const layer of d.recipe.localAdjustments){assert.ok(!layerIds.has(layer.id));layerIds.add(layer.id);assert.ok(Math.abs(layer.params.amount-.252)<1e-9);assert.equal(layer.params.sharedProtection.enabled,true);}for(const face of item.faces){assert.ok(!instances.has(face.instanceId));instances.add(face.instanceId);assert.ok(face.instanceId.startsWith(item.photoId+':'+item.sourceSha256+':'));}checks.push({photoId:item.photoId,source:item.sourceSha256,jobId:item.jobId,faces:item.faces.length,draftHash:d.draftHash});}
    report.batchReceipt=r;report.perPhoto=checks;successful=applied.find(i=>i.name==='02-portrait.jpg')??applied[0];successfulDraft=dd[successful.photoId];await screenshot('batch-results');await page.setViewportSize({width:1024,height:768});await dialog().getByRole('button',{name:'关闭',exact:true}).scrollIntoViewIfNeeded();const bounds=await dialog().evaluate(d=>{const r=d.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,overflow:d.scrollWidth>d.clientWidth};});assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.right<=1024&&bounds.bottom<=768&&!bounds.overflow,'Batch dialog fits small desktop');await expect(dialog().getByRole('button',{name:'关闭',exact:true})).toBeInViewport();await screenshot('batch-small-desktop');await page.setViewportSize({width:1440,height:900});return {items:20,applied:applied.length,review:r.items.filter(i=>i.status==='REVIEW').map(i=>({name:i.name,reason:i.message})),distinctLayers:layerIds.size,distinctInstances:instances.size,manualDraftUnchanged:true};
  });
  await check('Per-item retry cannot overwrite the existing draft or rerun completed items',async()=>{
    const before=(await receipt()).items.filter(i=>i.status==='APPLIED'),count=report.landmarkCreates.length;
    await dialog().locator('[data-photo-id="'+dirtyPhoto.id+'"]').getByRole('button',{name:'按当前版本重试',exact:true}).click();await until('retry completed',async()=>!!(await receipt())?.finishedAt);assert.equal(report.landmarkCreates.length,count);assert.deepEqual((await receipt()).items.filter(i=>i.status==='APPLIED'),before);assert.deepEqual((await drafts())[dirtyPhoto.id],dirtyDraft);return {noDuplicateDetection:true,noDraftOverwrite:true};
  });
  await check('Inspect one result, undo/redo only that photo, and share it with creative mode',async()=>{
    await dialog().locator('[data-photo-id="'+successful.photoId+'"]').getByRole('button',{name:'检查照片',exact:true}).click();await image();await expect(page.locator('.save-status')).toHaveText('未保存');await page.getByRole('button',{name:'撤销草稿操作',exact:true}).first().click();await expect(page.locator('.save-status')).toHaveText('已保存');await page.getByRole('button',{name:'重做草稿操作',exact:true}).first().click();await until('redo draft',async()=>!!(await drafts())[successful.photoId]);assert.equal((await drafts())[successful.photoId].draftHash,successfulDraft.draftHash);
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.getByTestId('open-batch-beauty')).toHaveCount(0);await expect(page.locator('.inspector-panel')).toHaveCount(0);assert.equal((await drafts())[successful.photoId].draftHash,successfulDraft.draftHash);await screenshot('creative-shared-batch-draft');await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();return {singlePhotoUndo:true,sharedDraft:true,professionalControlsHidden:true};
  });
  await check('Save/export one real result with exact recipe and PNG artifact',async()=>{
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});const photo=await read('/photos/'+successful.photoId);assert.deepEqual(photo.currentRevision.recipe,successfulDraft.recipe);exportedRevision=photo.currentRevisionId;
    await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,successful.photoId);assert.equal(batch.items[0].revisionId,exportedRevision);const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);const file=path.join(run,'batch-result.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {photoId:successful.photoId,revisionId:exportedRevision,file:rel(file),sha256:hash(file)};
  });
  await check('Restart keeps the batch receipt and untouched recoverable drafts without replay',async()=>{
    const before=await receipt(),dd=await drafts(),creates=report.landmarkCreates.length;await stop();await start();await page.reload();await expect(page.getByTestId('open-batch-beauty')).toBeVisible();await image();await page.getByTestId('open-batch-beauty').click();await expect(dialog().locator('li[data-photo-id]')).toHaveCount(20);assert.deepEqual(await receipt(),before);assert.deepEqual(await drafts(),dd);assert.equal(report.landmarkCreates.length,creates);assert.equal((await read('/photos/'+successful.photoId)).currentRevisionId,exportedRevision);await screenshot('batch-restart');return {rows:20,noReplay:true,draftsPreserved:Object.keys(dd).length,savedVersionPreserved:true};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  report.workerSourcesUnchanged=JSON.stringify(manifest(path.join(root,'worker/studio_worker')))===JSON.stringify(report.workerSources);if(!report.workerSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
