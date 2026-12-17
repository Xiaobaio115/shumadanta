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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r54-polygon-hole-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r54-polygon-hole-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Explicit single-hole inspection and repair on a real coffee v4 result, plus inherited canvas workflows; undo/redo, mode boundaries, save/restart and export pixel locality',
  limits:['Synthetic bridge plus one existing coffee photograph; not an independent quality dataset or human usability acceptance','Headless Edge; no visible browser or desktop application','Browser assertions plus captured screenshots; screenshots require separate visual review'],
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
  const response=await fetch(base+'/api/v1'+route,{signal:AbortSignal.timeout(10000),headers:{Connection:'close'}});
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
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1',JAVA_TOOL_OPTIONS:'-Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r46.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){
      const code=e.cause?.code;
      if(['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET','EPIPE'].includes(code)){
        (report.startupRetries??=[]).push({generation,code,at:new Date().toISOString()});write();return false;
      }
      throw e;
    }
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
async function check(name,fn) {report.activeCheck=name;write();try {const result=await fn();report.checks.push({name,passed:true,at:new Date().toISOString(),result});console.log('passed: '+name);} catch(error) {report.checks.push({name,passed:false,error:String(error)});throw error;} finally {delete report.activeCheck;write();}}
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

function compareExports(before, after) {
  const code = `import sys,json,hashlib,numpy as np
from PIL import Image
p=json.load(sys.stdin)
a=Image.open(p['before']);b=Image.open(p['after'])
assert a.size==b.size
x=np.asarray(a.convert('RGBA'));y=np.asarray(b.convert('RGBA'))
assert x.shape==y.shape
changed=int(np.any(x!=y,axis=2).sum());delta=int(np.abs(x.astype(np.int16)-y.astype(np.int16)).max())
ia=a.info.get('icc_profile',b'');ib=b.info.get('icc_profile',b'')
assert len(ia)==len(ib) and len(ia)>36
# ICC header bytes 24..35 are the profile creation date/time. All other bytes must match.
offsets=[i for i,(u,v) in enumerate(zip(ia,ib)) if u!=v]
profile=ia[:24]+ia[36:]==ib[:24]+ib[36:]
metadata={k:v for k,v in a.info.items() if k!='icc_profile'}=={k:v for k,v in b.info.items() if k!='icc_profile'}
assert changed==0 and delta==0 and profile and metadata
print(json.dumps({'beforeFileSha256':hashlib.sha256(open(p['before'],'rb').read()).hexdigest(),'afterFileSha256':hashlib.sha256(open(p['after'],'rb').read()).hexdigest(),'width':a.width,'height':a.height,'changedPixels':changed,'maxChannelDifference':delta,'rgbaSha256Before':hashlib.sha256(x.tobytes()).hexdigest(),'rgbaSha256After':hashlib.sha256(y.tobytes()).hexdigest(),'iccBytesBefore':len(ia),'iccBytesAfter':len(ib),'iccDifferingOffsets':offsets,'iccEqualIgnoringCreationTime':profile,'nonIccMetadataEqual':metadata}))`;
  const checked=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify({before:path.join(root,before.file),after:path.join(root,after.file)}),timeout:30000});
  assert.equal(checked.status,0,checked.stderr||checked.error?.message);
  const comparison=JSON.parse(checked.stdout);assert.equal(comparison.beforeFileSha256,before.sha256);assert.equal(comparison.afterFileSha256,after.sha256);
  return comparison;
}

let photoId, projectId, savedRevision, beforeExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));

const pointerBefore=hash(path.join(root,'releases/current-web-build.json'));
async function image(){const im=page.locator('[data-testid="result-image-frame"] img');await expect(im).toHaveCount(1);await expect(im).toBeVisible({timeout:90000});await until('decoded image',()=>im.evaluate(i=>i.complete&&i.naturalWidth>0));}
const recipe=async()=>{const stored=await drafts();return stored['tart:draft:'+photoId]?JSON.parse(stored['tart:draft:'+photoId]).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
const polygon=async()=>(await recipe()).localAdjustments.find(l=>l.mask.kind==='POLYGON').mask;
async function openMasks(){const b=page.getByRole('button',{name:'蒙版与图层',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(page.getByRole('region',{name:'手动蒙版',exact:true})).toBeVisible();}
async function locate(){await openMasks();const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();await expect(page.getByTestId('polygon-move')).toBeVisible();}
async function drag(locator,dx,dy){const b=await locator.boundingBox();assert.ok(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+dx,b.y+b.height/2+dy,{steps:8});await page.mouse.up();}
async function assertUndo(before,after){await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(before);await page.getByLabel('重做草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(after);}

async function settleContours(){
  await page.waitForFunction(id=>{
    const value=JSON.parse(localStorage.getItem('tart:draft:'+id)||'null')?.recipe;
    const mask=value?.localAdjustments.find(l=>l.mask.kind==='POLYGON')?.mask;
    if(!mask)return false;
    const elements=[...document.querySelectorAll('.polygon-overlay [data-vertex],.polygon-overlay [data-hole-vertex]')];
    return elements.length===mask.points.length+(mask.holes||[]).reduce((n,r)=>n+r.length,0)&&elements.every(el=>{
      const h=el.getAttribute('data-hole-vertex');const index=el.getAttribute('data-vertex');
      const point=h?mask.holes[Number(h.split(':')[0])][Number(h.split(':')[1])]:mask.points[Number(index)];
      return Math.abs(Number(el.getAttribute('cx'))/1000-point[0])<1e-9&&Math.abs(Number(el.getAttribute('cy'))/1000-point[1])<1e-9;
    });
  },photoId);
}


async function assertLayout(checkEdges=true,frameId="mask-image-frame"){
 await expect.poll(()=>page.evaluate(({check,frameId})=>{
  const stage=document.querySelector('.canvas-stage'),frame=document.querySelector(`[data-testid="${frameId}"]`);
  if(!stage || !frame)return false;
  const s=stage.getBoundingClientRect(), f=frame.getBoundingClientRect();
  const controls=[...document.querySelectorAll('.mask-canvas-tools,.canvas-badges,.notifications.docked')];
  if(controls.some(el=>{const r=el.getBoundingClientRect();return r.height>0&&r.top<s.bottom-.5&&r.bottom>s.top+.5&&r.left<s.right&&r.right>s.left;}))return false;
  if(document.documentElement.scrollWidth>innerWidth)return false;
  if(!check)return true;
  if(f.top<s.top||f.bottom>s.bottom||f.left<s.left||f.right>s.right)return false;
  return [[.1,.01],[.5,.01],[.9,.01],[.01,.5],[.99,.5],[.1,.99],[.5,.99],[.9,.99]].every(([x,y])=>{
   const hit=document.elementFromPoint(f.x+x*f.width,f.y+y*f.height);
   // Result images intentionally delegate pointer input to the pan/zoom stage.
   return frameId==='mask-image-frame'?frame.contains(hit):hit===stage;
  });
 },{check:checkEdges,frameId}),{timeout:12000}).toBe(true);
}

const sample=path.join(root,'assets/samples/coffee.png');
assert.equal(hash(sample),'cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7');
const frozenFile=path.join(root,'.run/r50-real-object-3af3fff9-b47e-44a7-8569-ad5335f58cc8/report.json');
const baseline=JSON.parse(fs.readFileSync(frozenFile,'utf8')).cases.find(c=>c.case==='place-setting'&&c.version==='v4-dense');
report.fixture={file:rel(sample),sha256:hash(sample),size:[600,400],frozen:{file:rel(frozenFile),sha256:hash(frozenFile)},points:baseline.points,hints:baseline.options.hints};
const markers=()=>page.locator('.object-hint-overlay .hint-symbol');
let rough,corrected;
async function beginStroke(points){
 const b=await page.getByTestId('object-hint-overlay').boundingBox();
 await page.mouse.move(b.x+b.width*points[0][0]/599,b.y+b.height*points[0][1]/399);await page.mouse.down();
 for(const [x,y] of points.slice(1))await page.mouse.move(b.x+b.width*x/599,b.y+b.height*y/399,{steps:8});
}
write();console.log('R54 canvas workspace UI run: '+run);
try {
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(12000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
 await check('C01 actual coffee import and visible coarse polygon',async()=>{
  await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R54 咖啡贴边圈选');await d.locator('input[type=file]').setInputFiles(sample);
  const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
  await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();savedRevision=(await read('/photos/'+photoId)).currentRevisionId;
  await openMasks();await page.getByTestId('add-lasso').click();await page.getByLabel('套索吸附强度数值',{exact:true}).fill('0');const frame=page.getByTestId('mask-image-frame');await expect(frame).toBeVisible();await until('decoded source',()=>frame.locator('img').evaluate(i=>i.complete&&i.naturalWidth>0));await expect(page.getByRole('button',{name:'闭合选区',exact:true})).toBeDisabled();await assertLayout();const b=await frame.boundingBox();
  for(const [x,y] of baseline.points)await page.mouse.click(b.x+b.width*x,b.y+b.height*y);
  await page.getByRole('button',{name:'闭合选区',exact:true}).click();await expect.poll(async()=>(await recipe()).localAdjustments.length).toBe(1);rough=await recipe();assert.equal((await polygon()).points.length,baseline.points.length);
  const actual=(await polygon()).points;for(let i=0;i<actual.length;i++)for(let j=0;j<2;j++)assert.ok(Math.abs(actual[i][j]-baseline.points[i][j])<1e-6);
  await screenshot('coffee-default-fit-edge-selection');return {photoId,projectId,savedRevision,actualPoints:actual,noShrinkOrDismissWorkaround:true};
 });
 await check('L01 default-fit edge hit targets and detached controls at desktop sizes',async()=>{
  const before=await recipe(), layouts=[];
  for(const viewport of [{width:1280,height:720},{width:1440,height:900},{width:1920,height:1080}]){
   await page.setViewportSize(viewport);await page.getByRole('button',{name:'适应',exact:true}).click();
   await assertLayout();layouts.push({viewport,frame:await page.getByTestId('mask-image-frame').boundingBox()});
   await screenshot('canvas-'+viewport.width);
  }
  await page.setViewportSize({width:1440,height:900});await page.getByRole('button',{name:'适应',exact:true}).click();
  assert.deepEqual(await recipe(),before);return {layouts,recipeUnchanged:true};
 });
 await check('L02 contour-only inspection, restored handles, redraw cancellation, focus and zoom',async()=>{
  const before=await recipe(), handles=page.locator('.polygon-overlay [data-vertex]');
  await page.getByTestId('polygon-show-handles').uncheck();await expect(handles).toHaveCount(0);
  await expect(page.locator('.polygon-line')).toHaveCount(1);assert.deepEqual(await recipe(),before);
  await page.getByRole('button',{name:'放大',exact:true}).click();await assertLayout(false);
  const stage=page.locator('.canvas-stage');await stage.focus();await page.keyboard.press('ArrowRight');
  await page.getByRole('button',{name:'适应',exact:true}).click();await page.getByTestId('polygon-show-handles').check();
  await expect(handles).toHaveCount((await polygon()).points.length);await assertLayout();
  await page.getByRole('button',{name:'重画范围',exact:true}).click();await expect(page.getByRole('button',{name:'闭合选区',exact:true})).toBeDisabled();
  const frame=await page.getByTestId('mask-image-frame').boundingBox();await page.mouse.click(frame.x+frame.width*.15,frame.y+frame.height*.15);
  await page.getByRole('button',{name:'取消',exact:true}).click();await expect(handles).toHaveCount((await polygon()).points.length);assert.deepEqual(await recipe(),before);
  await page.getByRole('button',{name:'全屏专注预览',exact:true}).click();await image();await assertLayout(true,'result-image-frame');await screenshot('canvas-focused');
  await page.getByRole('button',{name:'退出专注预览',exact:true}).click();await locate();await assertLayout();assert.deepEqual(await recipe(),before);
  return {hideRestore:true,redrawCancel:true,focusZoomPan:true,recipeUnchanged:true};
 });
 await check('C02 switching to easy mode cancels an in-progress professional stroke without draft changes',async()=>{
  await page.getByTestId('object-hint-controls').locator('summary').click();await page.getByTestId('object-hint-stroke').check();await page.getByTestId('object-hint-foreground').click();await beginStroke([[343,271],[354,292]]);assert.ok(await page.getByTestId('object-hint-stroke-preview').count()>1);
  // Keyboard activation while the pointer is held exercises mode-switch cancellation without a prior pointerup.
  await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).focus();await page.keyboard.press('Enter');await page.mouse.up();await image();
  await expect(page.locator('.creative-category-row')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.getByTestId('object-hint-overlay')).toHaveCount(0);assert.deepEqual(await recipe(),rough);await expect(page.getByTestId('polygon-show-handles')).toHaveCount(0);await screenshot('coffee-easy-mode');
  await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();await locate();await expect(markers()).toHaveCount(0);assert.deepEqual(await recipe(),rough);
  const details=page.getByTestId('object-hint-controls');if(await details.getAttribute('open')===null)await details.locator('summary').click();await expect(page.getByTestId('object-hint-stroke')).not.toBeChecked();return {pendingStrokeCancelled:true,sharedDraft:true,easyProfessionalControlsHidden:true};
 });
 await check('C03 original dense hints fail explicitly and retain rough polygon and all input',async()=>{
  await page.getByRole('button',{name:'精确定位与单点修改',exact:true}).click();
  const x=page.getByLabel('提示水平位置百分比',{exact:true}),y=page.getByLabel('提示垂直位置百分比',{exact:true});
  for(const hint of baseline.options.hints){
   await page.getByTestId('object-hint-'+hint.kind).click();await x.fill(String(hint.x*100));await x.press('Tab');await y.fill(String(hint.y*100));await y.press('Tab');await page.getByTestId('object-hint-add-position').click();
   const r=page.getByLabel('当前提示半径百分比',{exact:true});await r.fill(String(hint.radius*100));await r.press('Tab');
  }
  await page.getByRole('button',{name:'精确定位与单点修改',exact:true}).click();await expect(markers()).toHaveCount(18);await page.getByTestId('object-hint-fine').check();
  const pending=page.waitForResponse(r=>r.url().endsWith('/object-selections')&&r.request().method()==='POST');await page.getByTestId('object-refine').click();const response=await pending;assert.ok(response.ok());const request=response.request().postDataJSON();
  assert.equal(request.analysisVersion,'grabcut-object-v4');for(let i=0;i<18;i++){assert.equal(request.hints[i].kind,baseline.options.hints[i].kind);for(const k of ['x','y','radius'])assert.ok(Math.abs(request.hints[i][k]-baseline.options.hints[i][k])<1e-12);}
  const submitted=(await response.json()).data;let failed;await until('baseline rejected',async()=>{failed=await read('/jobs/'+submitted.jobId);assert.notEqual(failed.state,'SUCCEEDED');return failed.state==='FAILED';});assert.equal(failed.errorCode,'OBJECT_SELECTION_TOO_COMPLEX');await expect(page.getByTestId('object-refine-error')).toBeVisible();await expect(markers()).toHaveCount(18);assert.deepEqual(await recipe(),rough);await screenshot('coffee-before-correction');return {request,jobId:submitted.jobId,errorCode:failed.errorCode,unchangedDraft:true};
 });
 await check('C04 visible correction stroke passes through real v4 worker and commits one undoable mask',async()=>{
  await page.getByTestId('object-hint-stroke').check();const radius=page.getByLabel('物体提示标记半径',{exact:true});await radius.focus();await radius.press('Home');for(let i=0;i<13;i++)await radius.press('ArrowRight');await expect(radius).toHaveValue('1.4');await page.getByTestId('object-hint-foreground').click();
  await beginStroke([[343,271],[354,292],[369,314]]);await expect(markers()).toHaveCount(18);await screenshot('coffee-correction-preview');await page.mouse.up();await expect(markers()).toHaveCount(28);assert.deepEqual(await recipe(),rough);
  const pending=page.waitForResponse(r=>r.url().endsWith('/object-selections')&&r.request().method()==='POST');await page.getByTestId('object-refine').click();const response=await pending;assert.ok(response.ok());const request=response.request().postDataJSON();assert.equal(request.hints.length,28);assert.equal(request.analysisVersion,'grabcut-object-v4');const submitted=(await response.json()).data;await done(submitted.jobId);
  await expect.poll(async()=>(await polygon()).version,{timeout:120000}).toBe(2);corrected=await polygon();assert.ok(corrected.holes.length>0);await expect(markers()).toHaveCount(0);const after=await recipe();await assertUndo(rough,after);await settleContours();await screenshot('coffee-corrected-contour');
  const f=path.join(run,'actual-stroke-request.json');fs.writeFileSync(f,JSON.stringify(request,null,2)+'\n');return {request,requestFile:rel(f),requestSha256:hash(f),jobId:submitted.jobId,mask:corrected,oneUndo:true,acceptedNotQualityPass:true};
 });
 await check('L03 corrected holes stay visible without vertex clutter',async()=>{
  const before=await recipe();await page.getByTestId('polygon-show-handles').uncheck();
  await expect(page.locator('.polygon-overlay circle')).toHaveCount(0);await expect(page.locator('.polygon-overlay path[data-hole]')).toHaveCount(corrected.holes.length);
  await page.getByRole('checkbox',{name:'显示橙色叠加',exact:true}).uncheck();await expect(page.locator('.polygon-fill')).toHaveCount(0);await screenshot('coffee-clean-contours');
  assert.deepEqual(await recipe(),before);await page.getByRole('checkbox',{name:'显示橙色叠加',exact:true}).check();await page.getByTestId('polygon-show-handles').check();
  await settleContours();assert.deepEqual(await recipe(),before);return {holes:corrected.holes.length,viewOnly:true};
 });
 await check('C05 actual-photo corrected mask saves reloads exports and survives service restart with identical pixels',async()=>{
  await openMasks();await page.getByLabel('蒙版曝光数值',{exact:true}).fill('0.5');await page.getByLabel('蒙版曝光数值',{exact:true}).press('Tab');
  await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await page.getByRole('button',{name:'保存版本',exact:true}).click();await until('saved revision',async()=>{const p=await read('/photos/'+photoId);if(p.currentRevisionId===savedRevision)return false;savedRevision=p.currentRevisionId;assert.deepEqual(p.currentRevision.recipe.localAdjustments[0].mask,corrected);return true;});
  beforeExport=await exportPng('coffee-export');
  const pixels=spawnSync(python,['-B','-X','utf8','-c',`import sys,json,numpy as np
from PIL import Image
p=json.load(sys.stdin);a=np.array(Image.open(p['source']).convert('RGB')).astype(int);b=np.array(Image.open(p['export']).convert('RGB')).astype(int);delta=np.abs(a-b)
inside=delta[120:145,270:300];outside=delta[100:200,520:590]
r={'changedPixels':int(np.any(delta>0,axis=2).sum()),'innerMeanDifference':float(inside.mean()),'outsideMaxDifference':int(outside.max()),'insideBox':[270,120,300,145],'outsideBox':[520,100,590,200]}
assert r['innerMeanDifference']>3 and r['outsideMaxDifference']<=1,r
print(json.dumps(r))`],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify({source:sample,export:path.join(root,beforeExport.file)})});
  assert.equal(pixels.status,0,pixels.stderr||pixels.error?.message);const regionObservation=JSON.parse(pixels.stdout);
  await page.reload();await image();await locate();assert.deepEqual(await polygon(),corrected);await stop();await start();await page.reload();await image();await locate();assert.deepEqual(await polygon(),corrected);await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();const exported=await exportPng('coffee-export-after-restart');const comparison=compareExports(beforeExport,exported);assert.deepEqual(report.pageErrors,[]);return {savedRevision,beforeExport,exported,comparison,regionObservation,localExposure:.5};
 });

 await check('H01 inspecting an internal ring does not edit the shared draft and stays outside the photo',async()=>{
  await locate(); const before=await recipe(), picker=page.getByTestId('polygon-hole-picker');
  await expect(page.getByTestId('polygon-hole-fill')).toBeDisabled();await picker.selectOption('3');
  await expect(page.locator('.polygon-overlay [data-selected="true"]')).toHaveCount(1);
  await expect(page.locator('.polygon-overlay [data-selected="true"]')).toHaveAttribute('data-hole','3');
  await page.getByTestId('polygon-show-handles').uncheck();await page.getByRole('checkbox',{name:'显示橙色叠加',exact:true}).uncheck();
  await expect(page.locator('.polygon-overlay [data-selected="true"]')).toHaveCount(1);
  await expect(page.locator('.polygon-overlay circle')).toHaveCount(0);await expect(page.locator('.polygon-fill')).toHaveCount(0);
  await expect(page.getByTestId('polygon-hole-locator')).toBeVisible();
  for(const viewport of [{width:1280,height:720},{width:1440,height:900},{width:1920,height:1080}]){
   await page.setViewportSize(viewport);await page.getByRole('button',{name:'适应',exact:true}).click();await assertLayout();await screenshot('hole-inspection-'+viewport.width);
  }
  assert.deepEqual(await recipe(),before);
  await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();
  await expect(page.getByTestId('polygon-hole-tools')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();assert.deepEqual(await recipe(),before);
  await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();await locate();
  await expect(picker).toHaveValue('');await expect(page.getByTestId('polygon-hole-fill')).toBeDisabled();
  return {inspectedIndex:3,viewOnly:true,handlesAndOverlayIndependent:true,professionalOnly:true};
 });
 await check('H02 marking disables hole repair and inverted repair explains and records the opposite effect',async()=>{
  const original=await recipe(), picker=page.getByTestId('polygon-hole-picker');await picker.selectOption('3');
  const details=page.getByTestId('object-hint-controls');if(await details.getAttribute('open')===null)await details.locator('summary').click();
  await page.getByTestId('object-hint-foreground').click();await expect(picker).toBeDisabled();await expect(picker).toHaveValue('');
  await expect(page.getByTestId('polygon-hole-fill')).toBeDisabled();assert.deepEqual(await recipe(),original);
  await page.getByRole('button',{name:'退出标记',exact:true}).click();await expect(picker).toBeEnabled();
  await page.getByLabel('反选当前蒙版',{exact:true}).check();await expect.poll(async()=>(await polygon()).inverted).toBe(true);
  const before=await recipe();await picker.selectOption('3');await expect(page.getByTestId('polygon-hole-fill')).toHaveText('移除此内轮廓');
  await page.getByTestId('polygon-hole-fill').click();await expect.poll(async()=>(await polygon()).holes.length).toBe(3);
  const after=await recipe(),expected=structuredClone(before);expected.localAdjustments[0].mask.holes.splice(3,1);assert.deepEqual(after,expected);
  await expect(picker).toHaveValue('');await assertUndo(before,after);
  await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(before);
  await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(original);
  // Explicitly remove every remaining hole, including the last, then restore the saved mask.
  for(let remaining=4;remaining>0;remaining--){await picker.selectOption('0');await page.getByTestId('polygon-hole-fill').click();await expect.poll(async()=>(await polygon()).holes.length).toBe(remaining-1);}
  await expect(page.getByTestId('polygon-hole-tools')).toHaveCount(0);assert.equal((await polygon()).version,2);
  for(let i=0;i<4;i++)await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(original);
  return {markingGuard:true,invertedSemantics:true,oneUndo:true,lastHoleExplicitlyFilled:true,originalRestored:true};
 });
 await check('H03 explicit fill preserves other contours and persists through reload restart and localized pixel export',async()=>{
  const before=await recipe(),selectedHole=structuredClone(corrected.holes[3]);
  await page.getByTestId('polygon-hole-picker').selectOption('3');await page.getByTestId('polygon-hole-fill').click();
  await expect.poll(async()=>(await polygon()).holes.length).toBe(3);
  const after=await recipe(),expected=structuredClone(before);expected.localAdjustments[0].mask.holes.splice(3,1);assert.deepEqual(after,expected);
  await expect(page.getByTestId('polygon-hole-picker')).toHaveValue('');await expect(page.getByTestId('polygon-hole-fill')).toBeDisabled();
  await assertUndo(before,after);await settleContours();await screenshot('coffee-filled-single-hole');
  await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await page.getByRole('button',{name:'保存版本',exact:true}).click();
  await until('hole repair saved',async()=>{const p=await read('/photos/'+photoId);if(p.currentRevisionId===savedRevision)return false;savedRevision=p.currentRevisionId;assert.deepEqual(p.currentRevision.recipe,after);return true;});
  const filled=await exportPng('coffee-filled-export');
  const pixels=spawnSync(python,['-B','-X','utf8','-c',`import sys,json,numpy as np
from PIL import Image
p=json.load(sys.stdin);a=np.asarray(Image.open(p['before']).convert('RGB')).astype(int);b=np.asarray(Image.open(p['after']).convert('RGB')).astype(int)
h,w=a.shape[:2];ring=p['ring'];margin=2*int(np.ceil(p['feather']*min(w,h)))+2
x0=max(0,int(min(x for x,y in ring)*w)-margin);x1=min(w,int(np.ceil(max(x for x,y in ring)*w))+margin+1)
y0=max(0,int(min(y for x,y in ring)*h)-margin);y1=min(h,int(np.ceil(max(y for x,y in ring)*h))+margin+1)
delta=np.abs(a-b);changed=np.any(delta>0,axis=2);region=np.zeros((h,w),dtype=bool);region[y0:y1,x0:x1]=True
r={'changedPixels':int(changed.sum()),'outsideChangedPixels':int(changed[~region].sum()),'maxDifference':int(delta.max()),'selectedHoleBoundsWithFeather':[x0,y0,x1,y1]}
assert r['changedPixels']>0 and r['outsideChangedPixels']==0,r
for hole in p['otherHoles']:
 x=int(sum(pt[0] for pt in hole)/len(hole)*w);y=int(sum(pt[1] for pt in hole)/len(hole)*h)
 assert np.array_equal(a[y,x],b[y,x]),(x,y)
r['otherHoleCentrePixelsUnchanged']=len(p['otherHoles']);print(json.dumps(r))`],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify({before:path.join(root,beforeExport.file),after:path.join(root,filled.file),ring:selectedHole,feather:corrected.feather,otherHoles:after.localAdjustments[0].mask.holes})});
  assert.equal(pixels.status,0,pixels.stderr||pixels.error?.message);const pixelLocality=JSON.parse(pixels.stdout);
  await page.reload();await image();await locate();assert.deepEqual(await recipe(),after);await expect(page.getByTestId('polygon-hole-picker')).toHaveValue('');
  await stop();await start();await page.reload();await image();await locate();assert.deepEqual(await recipe(),after);
  await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();const restarted=await exportPng('coffee-filled-after-restart');
  const comparison=compareExports(filled,restarted);assert.deepEqual(report.pageErrors,[]);
  return {selectedIndex:3,maskBefore:before.localAdjustments[0].mask,maskAfter:after.localAdjustments[0].mask,savedRevision,filled,restarted,pixelLocality,comparison};
 });
 assert.equal(report.checks.length,11);assert.ok(report.checks.every(c=>c.passed));report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');fs.writeFileSync(path.join(run,'failure-aria.txt'),await page.locator('body').ariaSnapshot());}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.portReleased=!port||processes({op:'owner',port}).length===0;if(!report.portReleased)report.status='failed';
  report.selectedBuildUnchanged=hash(path.join(root,'releases/current-web-build.json'))===pointerBefore;if(!report.selectedBuildUnchanged)report.status='failed';
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
