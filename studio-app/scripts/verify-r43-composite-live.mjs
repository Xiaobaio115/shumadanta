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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-composite-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-composite-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Nonempty soft foreground, RGB/RGBA cover positioning, preview/PNG/JPEG consistency and restart',
  limits:['One bundled CC0 coffee image and generated background; no hair/portrait/transparent-material quality claim','No model quality claim: mask is painted through UI; real HTTP/CPU processing, no injected success responses','UI actions with read-only store observation; no visible browser or desktop app'],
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
for(const [file,digest] of Object.entries(build.frontendInputs))assert.equal(hash(path.resolve(root,file)),digest,'Build input: '+file);
report.frontendSources=manifest(path.join(root,'frontend/src'));
const protectedBefore={};
for(const d of ['data','backend/target','frontend/dist']) protectedBefore[d]=manifest(path.join(root,d));
const splitWorkerManifest=()=>{
  const all=manifest(path.join(root,'worker/studio_worker'));
  const isCache=p=>p.split('/').includes('__pycache__')||/\.py[co]$/.test(p);
  return {sources:Object.fromEntries(Object.entries(all).filter(([p])=>!isCache(p))),
    bytecode:Object.fromEntries(Object.entries(all).filter(([p])=>isCache(p)))};
};
const workerBefore=splitWorkerManifest();
report.workerSources=workerBefore.sources;report.workerBytecodeBefore=workerBefore.bytecode;
const serviceHandles=[]; let generation=0, browser, page, peer, base, port;
const identities=[];
const processCode = `import sys,json,psutil,time
request=json.load(sys.stdin)
def identity(p): return {'pid':p.pid,'created':p.create_time(),'parent':p.ppid(),'command':p.cmdline()}
def family(p):
 try:return [p]+p.children(recursive=True)
 except psutil.NoSuchProcess:return []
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
   for q in family(p):
    try:result[q.pid]=identity(q)
    except psutil.NoSuchProcess:pass
 for pid in request.get('pids',[]):
  try:
   p=psutil.Process(pid)
   if p.ppid()!=request['parent']:raise RuntimeError('Unexpected parent')
   for q in family(p):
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
   for q in family(p):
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
  report.identities=identities;write();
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
async function screenshot(name) {await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}

const releases=[];
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function done(id){return until('ingest '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';});}
async function home(){await page.getByRole('link',{name:'数码蛋挞首页',exact:true}).click();await expect(page.locator('.home-page')).toBeVisible();}
async function openProject(name){await home();await page.locator('.project-row').filter({hasText:name}).click();await library();}
async function importProject(name,fixture){
  if(!await page.locator('.home-page').isVisible())await home();
  await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
  const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill(name);await d.locator('input[type=file]').setInputFiles(fixture);
  const waiting=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
  await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());
  const imported=(await response.json()).data,projectId=new URL(response.url()).pathname.split('/')[4];
  for(const id of imported.ingestJobIds)await done(id);
  await d.getByRole('button',{name:'完成',exact:true}).click();await library();await image();await gridCount(1);
  return {projectId,photoId:imported.photoIds[0],name};
}
async function panel() {
  const button=page.getByRole('button',{name:'手动背景',exact:true});
  if(await button.getAttribute('aria-expanded')!=='true')await button.click();
  await expect(page.getByRole('region',{name:'图片背景',exact:true})).toBeVisible();
}
async function state(){return page.evaluate(()=>{
  const stores=document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s;
  const bg=stores.get('image-background'),editor=stores.get('editor');
  return JSON.parse(JSON.stringify({importing:bg.importing,message:bg.message,recipe:editor.active.draft,
    hash:editor.active.hash,previewUrl:editor.active.previewUrl,previewState:editor.active.previewState,previewQuality:editor.active.previewQuality,previewIdentity:editor.active.previewIdentity,photoId:editor.active.photo.id,canUndo:editor.canUndoDraft,canRedo:editor.canRedoDraft}));
});}

const tickets=[];
let nonce, project, transparent, saved, rgbOutput, rgbaOutput;
async function post(route, body) {
  const response=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID()},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const result=await response.json();assert.ok(response.ok&&'data'in result,route+': '+JSON.stringify(result));return result.data;
}
async function job(id){return until('job '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED'&&j;});}
async function download(a,name) {
  const response=await fetch(base+a.url);assert.equal(response.status,200);
  const file=path.join(run,name);fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()));assert.equal(hash(file),a.sha256);
  report.artifacts??=[];report.artifacts.push({file:rel(file),sha256:hash(file),role:a.role,artifactId:a.id});write();return file;
}
async function save(){const old=(await read('/photos/'+project.photoId)).currentRevisionId;await page.getByRole('button',{name:'保存版本',exact:true}).click();return until('saved revision',async()=>{const p=await read('/photos/'+project.photoId);return p.currentRevisionId!==old&&p;});}
async function exported(revisionId,name,format='PNG'){
  const b=await post('/export-batches',{projectId:project.projectId,items:[{photoId:project.photoId,revisionId}],options:{format,quality:95}});
  const j=await job(b.items[0].jobId),a=j.artifacts.find(a=>a.role==='EXPORT');assert.ok(a);
  return {file:await download(a,name),job:j,revisionId};
}
async function preview(name){
  const s=await state();const t=await until('current draft preview ticket',()=>tickets.findLast(t=>t.photoId===project.photoId&&t.request.draftHash===s.hash));
  const j=await job(t.ticket.jobId),a=j.artifacts.find(a=>a.role==='PREVIEW');assert.ok(a);
  await until('current preview displayed',async()=>((await state()).previewUrl??'').includes(a.id));await image();
  assert.equal(t.request.previewQuality,'EXACT');return {file:await download(a,name),job:j,request:t.request};
}
function pixels(args) {
  const r=spawnSync(python,['-B','-X','utf8',path.join(root,'scripts/r43-composite-pixels.py'),...args,'--expected-size','600','400','--require-opaque','--require-intermediate'],{cwd:root,windowsHide:true,encoding:'utf8',timeout:60000});
  assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout);
}
function identical(a,b){
  const r=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image;import numpy as np,json,sys;a=np.asarray(Image.open(sys.argv[1]).convert('RGBA'));b=np.asarray(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;(np.testing.assert_array_equal(a,b));print(json.dumps({'identical':True,'size':[a.shape[1],a.shape[0]],'pixels':a.shape[0]*a.shape[1]}))",a,b],{cwd:root,windowsHide:true,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout);
}
async function chooseMode(name){await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();await image();}
async function importBackground(file){await page.getByLabel('导入背景图片',{exact:true}).setInputFiles(file);await until('background imported to draft',async()=>{const s=await state();return !s.importing&&s.recipe.background.mode==='IMAGE'&&s;});await expect(page.getByRole('button',{name:'使用背景：'+path.basename(file),exact:true})).toHaveAttribute('aria-pressed','true',{timeout:90000});}
async function focus(axis,value){await page.getByLabel(axis==='x'?'背景水平焦点':'背景垂直焦点',{exact:true}).fill(String(value));await until('focus '+axis,async()=>(await state()).recipe.background[axis==='x'?'positionX':'positionY']===value);}
const fixture=path.join(run,'coffee.png'),rgb=path.join(run,'wide-rgb.png'),rgba=path.join(run,'tall-rgba.png');
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);
  const code="from PIL import Image;import numpy as np,sys;x,y=np.meshgrid(np.arange(1000),np.arange(300));a=np.stack((20+200*x/999,30+190*y/299,210-160*x/999),axis=2).astype('uint8');Image.fromarray(a).save(sys.argv[1]);x,y=np.meshgrid(np.arange(300),np.arange(900));a=np.stack((30+180*x/299,200-130*y/899,25+160*y/899,40+190*y/899),axis=2).astype('uint8');Image.fromarray(a).save(sys.argv[2])";
  const made=spawnSync(python,['-B','-X','utf8','-c',code,rgb,rgba],{windowsHide:true,encoding:'utf8'});assert.equal(made.status,0,made.stderr);
  report.inputs=[fixture,rgb,rgba].map(file=>({file:rel(file),sha256:hash(file)}));
  nonce=await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);
  page.on('pageerror',e=>report.pageErrors.push(String(e)));
  page.on('response',async r=>{if(r.url().endsWith('/draft-previews')&&r.ok())try{tickets.push({photoId:new URL(r.url()).pathname.split('/')[4],ticket:(await r.json()).data,request:r.request().postDataJSON()});}catch(e){report.pageErrors.push(String(e));}});
  await page.goto(base+'/');
  await check('C01 paint nonempty soft foreground through professional canvas',async()=>{
    project=await importProject('主体背景成片核对',fixture);await chooseMode('专业工作室');await page.getByLabel('草稿预览质量',{exact:true}).selectOption('EXACT');await panel();
    await page.getByRole('button',{name:'添加背景画笔选区',exact:true}).click();
    await page.getByLabel('画笔半径数值',{exact:true}).fill('23');await page.getByLabel('画笔硬度数值',{exact:true}).fill('65');
    const frame=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(frame);
    await page.mouse.move(frame.x+frame.width*.42,frame.y+frame.height*.5);await page.mouse.down();await page.mouse.move(frame.x+frame.width*.58,frame.y+frame.height*.5,{steps:8});await page.mouse.up();
    const s=await state();assert.equal(s.recipe.localAdjustments.length,1);assert.ok(s.recipe.localAdjustments[0].mask.strokes.length>0);
    await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await panel();await page.getByLabel('背景模式',{exact:true}).selectOption('TRANSPARENT');
    const p=await preview('transparent-preview.png');saved=await save();transparent=await exported(saved.currentRevisionId,'transparent.png');
    const same=identical(p.file,transparent.file);await screenshot('professional-nonempty-mask');
    return {strokePoints:s.recipe.localAdjustments[0].mask.strokes[0].points.length,previewEqualsPng:same,recipe:saved.currentRevision.recipe};
  });
  await check('C02 RGB cover positioning updates draft and matches preview/export',async()=>{
    await importBackground(rgb);await focus('x',.8);
    const before=(await state()).recipe;await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();assert.equal((await state()).recipe.background.positionX,.5);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();assert.deepEqual((await state()).recipe,before);
    const p=await preview('rgb-preview.png');saved=await save();rgbOutput=await exported(saved.currentRevisionId,'rgb-output.png');
    const same=identical(p.file,rgbOutput.file);const oracle=pixels(['--foreground',transparent.file,'--background',rgb,'--output',rgbOutput.file,'--position-x','.8','--position-y','.5']);
    await screenshot('professional-rgb-composite');return {previewEqualsPng:same,oracle,recipe:saved.currentRevision.recipe};
  });
  await check('C03 RGBA background retains fractional alpha and white JPEG',async()=>{
    await importBackground(rgba);await focus('y',.2);const p=await preview('rgba-preview.png');saved=await save();rgbaOutput=await exported(saved.currentRevisionId,'rgba-output.png');
    const jpeg=await exported(saved.currentRevisionId,'rgba-output.jpg','JPEG');const same=identical(p.file,rgbaOutput.file);
    const oracle=pixels(['--foreground',transparent.file,'--background',rgba,'--output',rgbaOutput.file,'--position-x','.5','--position-y','.2','--jpeg',jpeg.file]);
    await screenshot('professional-rgba-composite');return {previewEqualsPng:same,oracle,recipe:saved.currentRevision.recipe};
  });
  await check('C04 shared composite survives easy/pro switch without merging their interfaces',async()=>{
    await focus('y',.7);const before=(await state()).recipe;await preview('draft-before-mode.png');await chooseMode('轻松创作');
    await expect(page.locator('.creative-tools')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);assert.deepEqual((await state()).recipe,before);
    await expect(page.getByLabel('背景垂直焦点',{exact:true})).toHaveCount(0);await screenshot('creative-composite');
    await chooseMode('专业工作室');await panel();await expect(page.getByLabel('背景垂直焦点',{exact:true})).toHaveValue('0.7');assert.deepEqual((await state()).recipe,before);
    saved=await save();rgbaOutput=await exported(saved.currentRevisionId,'rgba-final.png');return {sharedRecipe:before,easyDetailedControls:false};
  });
  await check('C05 persisted composite and exported pixels survive service restart',async()=>{
    const expected=saved.currentRevision.recipe;await page.goto('about:blank');await stop();nonce=await start();await page.goto(base+'/');await openProject(project.name);await image();await panel();
    assert.deepEqual((await state()).recipe,expected);const replay=await exported(saved.currentRevisionId,'rgba-restarted.png');const same=identical(rgbaOutput.file,replay.file);
    const oracle=pixels(['--foreground',transparent.file,'--background',rgba,'--output',replay.file,'--position-x','.5','--position-y','.7']);
    await screenshot('composite-restarted');return {identicalAfterRestart:same,oracle,revisionId:saved.currentRevisionId};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);report.workerBytecodeAfter=workerAfter.bytecode;report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);if(!report.frontendSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
