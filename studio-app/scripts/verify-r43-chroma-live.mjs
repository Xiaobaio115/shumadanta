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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-chroma-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-chroma-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Opt-in colour denoise: real RAW import, native preview, shared draft, PNG export and restart',
  limits:['Two camera models only; no broad RAW or image-quality certification','Headless browser; no desktop packaging','No full A15/accessibility certification'],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],landmarkCreates:[],records:[]};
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
async function start() {
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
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

let photoId,projectId,photos,savedId,firstExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},240000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:')).map(([k,v])=>[k.slice('tart:draft:'.length),JSON.parse(v)])));
const draft=async()=>(await drafts())[photoId]?.recipe;
async function image(){
 const img=page.locator('[data-testid="result-image-frame"] img').first();
 await expect(img).toHaveAttribute('alt',photos.find(p=>p.id===photoId).displayName+'，真实编辑预览',{timeout:120000});
 await expect(img).toBeVisible({timeout:120000});await until('decoded canvas',()=>img.evaluate(i=>i.complete&&i.naturalWidth>0));
}
async function selectPhoto(){
 await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);
 // A route change opens an image but deliberately preserves a batch selection.
 // Select through the filmstrip so the export target matches the displayed RAW.
 const button=page.locator('.filmstrip').locator('[data-photo-id="'+photoId+'"]');
 await button.click();await expect(button).toHaveAttribute('aria-pressed','true');await image();
}
async function exportPng(name){
 await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
 const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
 const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
 const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
 const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
 const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();
 const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId,width:artifact.width,height:artifact.height};
}
function comparePixels(a,b){
 const p=spawnSync(python,['-B','-X','utf8','-c',"import sys,json,hashlib;from PIL import Image;a=Image.open(sys.argv[1]);b=Image.open(sys.argv[2]);a.load();b.load();assert a.size==b.size and a.mode==b.mode;assert hashlib.sha256(a.tobytes()).digest()==hashlib.sha256(b.tobytes()).digest();assert a.info.get('icc_profile') and b.info.get('icc_profile');print(json.dumps({'size':a.size,'pixelsEqual':True,'iccPresent':True}))",a,b],{windowsHide:true,encoding:'utf8',timeout:60000});assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
}
write();console.log('R43 RAW live run: '+run);
try{
 const manifestPath=path.join(root,'.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/manifest.json');
 const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));assert.equal(manifest.status,'downloaded');report.sources=manifest.samples;
 for(const s of manifest.samples)assert.equal(hash(path.join(root,s.localPath)),s.sha256);
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 const firstNonce=await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(30000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
 await check('real 24 MP Canon CR2 and rotated Nikon NEF import with default limits',async()=>{
  await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog');await d.getByLabel('项目名称',{exact:true}).fill('R43 高ISO RAW验收');await d.locator('input[type="file"]').setInputFiles(manifest.samples.map(s=>path.join(root,s.localPath)));
  const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,2);projectId=new URL(response.url()).pathname.split('/')[4];
  for(const id of result.ingestJobIds)await done(id);photos=(await read('/projects/'+projectId+'/photos')).items;assert.ok(photos.every(p=>p.isRaw));await d.getByRole('button',{name:'完成',exact:true}).click();
  photoId=photos.find(p=>p.displayName==='canon-m5-12800.cr2').id;await selectPhoto();await expect(page.locator('.inspector-panel')).toBeVisible();
  const photo=await read('/photos/'+photoId);savedId=photo.currentRevisionId;assert.equal(photo.width,6024);assert.equal(photo.height,4020);await screenshot('studio-canon-raw');
  return {photos:photos.map(p=>({id:p.id,name:p.displayName,isRaw:p.isRaw,width:p.width,height:p.height})),defaultPixelLimit:25000000,workerMemoryMiB:2048};
 });
 await check('RAW neutral PNG matches offline full-resolution production export',async()=>{
  firstExport=await exportPng('canon-neutral');const offline=JSON.parse(fs.readFileSync(path.join(root,'.run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486/report.json'),'utf8')).samples.find(s=>s.id==='canon-m5').neutral;
  return {...firstExport,...comparePixels(path.join(root,firstExport.file),path.join(root,offline.path))};
 });
 await check('denoise changes live draft and exact RAW preview without creating a revision',async()=>{
  const revisions=await read('/photos/'+photoId+'/revisions');await page.locator('.inspector-panel').getByRole('button',{name:'细节增强',exact:true}).click();
  const previous=await page.locator('[data-testid="result-image-frame"] img').first().getAttribute('src');await page.getByTestId('detail-color-denoise').fill('0.75');await page.getByTestId('detail-color-denoise').press('Tab');await until('immediate denoise draft',async()=>(await draft())?.detail.colorDenoise?.amount===.75);
  assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedId);assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,revisions.items.length);
  await until('new full-resolution RAW preview',async()=>{const image=page.locator('[data-testid="result-image-frame"] img').first();return (await image.getAttribute('src'))!==previous&&await image.evaluate(i=>i.complete&&i.naturalWidth>0);},240000);
  // The public preview label tracks the requested quality. Inspect this isolated
  // database read-only to verify the Worker's actual RAW full-grid fallback.
  const probe=spawnSync(python,['-B','-X','utf8','-c',`import sys,json,sqlite3
from pathlib import Path
with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+'?mode=ro',uri=True) as db:
 rows=db.execute("SELECT j.id,j.request_json,a.metrics_json FROM job j JOIN job_attempt a ON a.job_id=j.id WHERE j.photo_id=? AND j.type='PREVIEW' AND a.state='SUCCEEDED' ORDER BY a.finished_at DESC",(sys.argv[2],)).fetchall()
 matches=[{'jobId':i,'request':json.loads(r),'metrics':json.loads(m)} for i,r,m in rows if json.loads(r).get('recipe',{}).get('detail',{}).get('colorDenoise',{}).get('amount')==.75]
 assert matches,'No successful denoise preview'
 print(json.dumps(matches[0]))`,path.join(data,'app.db'),photoId],{windowsHide:true,encoding:'utf8',timeout:10000});
  assert.equal(probe.status,0,probe.stderr);const evidence=JSON.parse(probe.stdout);
  assert.equal(evidence.metrics.requestedPreviewQuality,'EXACT');assert.equal(evidence.metrics.effectivePreviewQuality,'EXACT');
  assert.deepEqual([evidence.metrics.workingWidth,evidence.metrics.workingHeight],[6024,4020]);
  const qualityLabel=await page.getByTestId('preview-quality-current').textContent();
  await expect(page.getByTestId('color-denoise-preview-note')).toBeVisible();await screenshot('studio-canon-denoise');return {colorDenoise:.75,noRevisionCreated:true,previewUpdated:true,qualityLabel,actualWorker:evidence};
 });
 await check('colour denoise undo and redo restore the optional draft without saving',async()=>{
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until('undo colour draft',async()=>!(await draft())?.detail.colorDenoise);
  await expect(page.getByTestId('detail-color-denoise')).toHaveValue('0');
  await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await until('redo colour draft',async()=>(await draft())?.detail.colorDenoise?.amount===.75);
  assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedId);
  return {undoRemovesOptionalField:true,redoRestoresAmount:.75,noVersionCreated:true};
 });
 await check('creative mode retains draft in light bottom tray and save creates one version',async()=>{
  await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.creative-tools')).toBeVisible();await page.getByRole('region',{name:'轻松创作工具',exact:true}).getByRole('button',{name:'细节',exact:true}).click();await expect(page.getByTestId('detail-color-denoise')).toHaveCount(0);await expect(page.getByTestId('detail-color-denoise-range')).toHaveValue('0.75');await expect(page.getByTestId('detail-color-denoise-value')).toHaveText('75%');assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedId);
  const before=(await read('/photos/'+photoId+'/revisions')).items.length;await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:180000});const photo=await read('/photos/'+photoId);assert.notEqual(photo.currentRevisionId,savedId);savedId=photo.currentRevisionId;assert.equal(photo.currentRevision.recipe.detail.colorDenoise.amount,.75);assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,before+1);
  firstExport=await exportPng('canon-denoise-before-restart');const offline=path.join(root,'.run/r43-chroma-candidate-0dcee02c-36bb-48d8-978e-3dd99815dafa/canon-m5-chroma.png');report.offlineCandidatePixels=comparePixels(path.join(root,firstExport.file),offline);await screenshot('creative-canon-denoise');return {sharedDraft:true,oneVersionCreated:true,colorDenoise:.75,export:firstExport};
 });
 await check('restart restores saved RAW edit and identical full PNG pixels',async()=>{
  await stop();const nonce=await start();assert.notEqual(nonce,firstNonce);await page.reload();await image();const photo=await read('/photos/'+photoId);assert.equal(photo.currentRevisionId,savedId);assert.equal(photo.currentRevision.recipe.detail.colorDenoise.amount,.75);const after=await exportPng('canon-denoise-after-restart');const pixels=comparePixels(path.join(root,firstExport.file),path.join(root,after.file));assert.deepEqual(pixels.size,[6024,4020]);return {revisionId:savedId,...pixels,after};
 });
 await check('rotated Nikon RAW preserves orientation and baseline PNG pixels',async()=>{
  photoId=photos.find(p=>p.displayName==='lights-tigers.nef').id;await selectPhoto();await expect(page.locator('.inspector-panel')).toBeVisible();const exported=await exportPng('nikon-neutral');const offline=JSON.parse(fs.readFileSync(path.join(root,'.run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486/report.json'),'utf8')).samples.find(s=>s.id==='nikon-lights').neutral;
  const pixels=comparePixels(path.join(root,exported.file),path.join(root,offline.path));assert.deepEqual(pixels.size,[2868,4310]);await screenshot('studio-nikon-oriented');return {...exported,...pixels};
 });
 assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e){report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
 try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
 try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
 report.identities=identities;report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
 report.workerSourcesUnchanged=JSON.stringify(manifest(path.join(root,'worker/studio_worker')))===JSON.stringify(report.workerSources);if(!report.workerSourcesUnchanged)report.status='failed';report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
