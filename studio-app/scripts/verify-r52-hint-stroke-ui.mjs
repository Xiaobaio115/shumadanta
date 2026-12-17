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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r52-hint-stroke-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r52-hint-stroke-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Professional continuous hints: atomic source-space strokes, cancellation/rejection, individual editing, shared-mode draft, synthetic and real-photo refinement, persistence and export',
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
const fixture=path.join(run,'thin-bridge.png');
const generated=spawnSync(python,['-B','-X','utf8','-c',"import sys,cv2,numpy as np;from PIL import Image;a=np.full((900,1200,3),136,np.uint8);a[300:650,300:500]=(35,76,111);a[350:600,720:900]=(35,76,111);a[449:451,500:720]=(35,76,111);cv2.circle(a,(400,550),45,(136,136,136),-1);Image.fromarray(a).save(sys.argv[1])",fixture],{encoding:'utf8',windowsHide:true});
assert.equal(generated.status,0,generated.stderr);report.fixture={file:rel(fixture),sha256:hash(fixture),size:[1200,900],bridge:[500,449,720,451],hole:[400,550,45]};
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

let selected,translated,selectionRequest;
write();console.log('R52 fine object UI run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(12000);page.on('pageerror',e=>report.pageErrors.push(String(e)));

  const markers=()=>page.locator('.object-hint-overlay .hint-symbol');
  async function mark(kind,x,y){
    await page.getByTestId('object-hint-'+kind).click();
    const b=await page.getByTestId('object-hint-overlay').boundingBox();assert.ok(b);
    await page.mouse.click(b.x+b.width*x/1200,b.y+b.height*y/900);
  }
  await check('U01 UI imports real image and closes a rough four-point selection',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R52 细连接与保留提示验收');await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();savedRevision=(await read('/photos/'+photoId)).currentRevisionId;
    await openMasks();await page.getByTestId('add-lasso').click();await page.getByLabel('套索吸附强度数值',{exact:true}).fill('0');const frame=page.getByTestId('mask-image-frame');await expect(frame).toBeVisible();await until('decoded source',()=>frame.locator('img').evaluate(i=>i.complete&&i.naturalWidth>0));const b=await frame.boundingBox();
    for(const [x,y] of [[260,260],[940,260],[940,700],[260,700]])await page.mouse.click(b.x+b.width*x/1200,b.y+b.height*y/900);
    await page.getByRole('button',{name:'闭合选区',exact:true}).click();await expect.poll(async()=>(await recipe()).localAdjustments.length).toBe(1);assert.equal((await polygon()).points.length,4);return {photoId,projectId,savedRevision};
  });

  let rough;
  await check('H01 visible foreground marker and radius align with source; Escape retains hints without draft writes',async()=>{
    rough=await recipe();await page.getByTestId('object-hint-controls').locator('summary').click();
    await expect(page.getByTestId('object-hint-foreground')).toBeEnabled();
    const radius=page.getByLabel('物体提示标记半径',{exact:true});await radius.focus();await page.keyboard.press('Home');for(let i=0;i<9;i++)await page.keyboard.press('ArrowRight');await expect(radius).toHaveValue('1');
    await mark('foreground',400,400);await expect(markers()).toHaveCount(1);assert.deepEqual(await recipe(),rough);
    const geometry=await page.getByTestId('object-hint-overlay').evaluate(el=>{
      const frame=el.getBoundingClientRect(),symbol=el.querySelector('.hint-symbol').getBoundingClientRect(),disk=el.querySelector('circle').getBoundingClientRect();
      return {handleSize:[symbol.width,symbol.height],center:[(symbol.x+symbol.width/2-frame.x)/frame.width,(symbol.y+symbol.height/2-frame.y)/frame.height],offset:[symbol.x+symbol.width/2-disk.x-disk.width/2,symbol.y+symbol.height/2-disk.y-disk.height/2],radius:disk.width/2/frame.width*1200};
    });
    assert.ok(Math.abs(geometry.center[0]-400/1200)<.001&&Math.abs(geometry.center[1]-400/900)<.001);
    assert.ok(geometry.handleSize.every(v=>Math.abs(v-22)<.1),'hint handle must remain a 22px circle');
    assert.ok(geometry.offset.every(v=>Math.abs(v)<.2));assert.ok(Math.abs(geometry.radius-9)<.2);
    await page.keyboard.press('Escape');await expect(page.getByTestId('object-hint-foreground')).toHaveAttribute('aria-pressed','false');await expect(markers()).toHaveCount(1);assert.deepEqual(await recipe(),rough);
    await screenshot('studio-foreground-hint');return {geometry,noDraftWrite:true};
  });
  const hintPositions=()=>page.locator('.object-hint-overlay circle[data-hint-index]').evaluateAll(els=>els.map(el=>({x:Number(el.getAttribute('cx'))/1200,y:Number(el.getAttribute('cy'))/900,radius:Number(el.getAttribute('r'))/900})));
  const hintHandle=i=>page.locator(`[data-hint-handle="${i}"]`);
  async function assertCircularHandles() {
    const sizes = await markers().evaluateAll(els=>els.map(el=>{const b=el.getBoundingClientRect();return [b.width,b.height];}));
    assert.ok(sizes.length>0 && sizes.every(size=>size.every(v=>Math.abs(v-22)<.1)), 'hint handles must remain 22px circles at each viewport');
    return sizes;
  }

  await check('E01 pointer edits commit on release; Escape and resize cancel without draft changes',async()=>{
    const original=await hintPositions(), before=await recipe();
    await drag(hintHandle(0),9,7);const moved=await hintPositions();assert.ok(moved[0].x>original[0].x&&moved[0].y>original[0].y);
    const b=await hintHandle(0).boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+15,b.y+b.height/2+6,{steps:4});
    assert.notDeepEqual(await hintPositions(),moved);await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await hintPositions(),moved);
    const c=await hintHandle(0).boundingBox();await page.mouse.move(c.x+c.width/2,c.y+c.height/2);await page.mouse.down();await page.mouse.move(c.x+c.width/2+10,c.y+c.height/2+5,{steps:3});
    await page.setViewportSize({width:1366,height:768});await page.mouse.up();assert.deepEqual(await hintPositions(),moved);await assertCircularHandles();await page.setViewportSize({width:1440,height:900});await assertCircularHandles();
    await page.getByRole('button',{name:'放大',exact:true}).click();await assertCircularHandles();assert.deepEqual(await hintPositions(),moved);
    await page.getByRole('button',{name:'适应',exact:true}).click();await assertCircularHandles();
    assert.deepEqual(await recipe(),before);return {original,moved,escapeCancelled:true,resizeCancelled:true,screenHandlePixels:22,zoomInvariant:true,noDraftWrite:true};
  });
  await check('E02 keyboard nudges use source pixels and isolate polygon history',async()=>{
    await hintHandle(0).focus();const before=await hintPositions();await page.keyboard.press('ArrowRight');await page.keyboard.press('Shift+ArrowDown');
    const after=await hintPositions();assert.ok(Math.abs(after[0].x-before[0].x-1/1199)<1e-10);assert.ok(Math.abs(after[0].y-before[0].y-10/899)<1e-10);
    assert.deepEqual(await recipe(),rough);return {before,after,sourceStep:[1,10],noDraftWrite:true};
  });
  await check('E03 exact coordinates and per-point radius validate inputs and restore rejected values',async()=>{
    await page.getByRole('button',{name:'精确定位与单点修改',exact:true}).click();
    const x=page.getByLabel('提示水平位置百分比',{exact:true}), y=page.getByLabel('提示垂直位置百分比',{exact:true}), radius=page.getByLabel('当前提示半径百分比',{exact:true});
    const before=await hintPositions();await x.fill('0');await x.press('Tab');assert.deepEqual(await hintPositions(),before);await expect(x).not.toHaveValue('0');
    await radius.fill('0');await radius.press('Tab');assert.deepEqual(await hintPositions(),before);
    await x.fill(String(400/1200*100));await x.press('Tab');await y.fill(String(400/900*100));await y.press('Tab');await radius.fill('1.2');await radius.press('Tab');
    const changed=await hintPositions();assert.ok(Math.abs(changed[0].x-400/1200)<1e-10);assert.ok(Math.abs(changed[0].y-400/900)<1e-10);assert.ok(Math.abs(changed[0].radius-.012)<1e-10);
    await radius.fill('1');await radius.press('Tab');assert.deepEqual(await recipe(),rough);await screenshot('studio-hint-position');return {changed,invalidRestored:true,noDraftWrite:true};
  });
  await check('E04 keyboard coordinate addition and individual deletion preserve other hints and focus',async()=>{
    const original=await hintPositions();
    await page.getByTestId('object-hint-background').click();
    const x=page.getByLabel('提示水平位置百分比',{exact:true}), y=page.getByLabel('提示垂直位置百分比',{exact:true});
    await x.fill('80');await x.press('Tab');await y.fill('80');await y.press('Tab');
    const add=page.getByTestId('object-hint-add-position');await add.focus();await page.keyboard.press('Enter');await expect(markers()).toHaveCount(2);
    await page.getByRole('button',{name:'退出标记',exact:true}).click();await hintHandle(1).focus();await page.keyboard.press('Delete');await expect(markers()).toHaveCount(1);await expect(hintHandle(0)).toBeFocused();assert.deepEqual(await hintPositions(),original);
    await page.getByTestId('object-hint-background').click();await page.getByTestId('object-hint-add-position').click();await expect(markers()).toHaveCount(2);
    await page.getByTestId('object-hint-remove-selected').click();await expect(markers()).toHaveCount(1);assert.deepEqual(await hintPositions(),original);
    await page.getByRole('button',{name:'退出标记',exact:true}).click();await page.getByRole('button',{name:'精确定位与单点修改',exact:true}).click();
    assert.deepEqual(await recipe(),rough);return {keyboardAdd:true,keyboardDelete:true,panelDelete:true,focusRestored:true};
  });

  const pendingStroke=()=>page.getByTestId('object-hint-stroke-preview');
  async function tool(kind='foreground') {
    const button=page.getByTestId('object-hint-'+kind);
    if(await button.getAttribute('aria-pressed')!=='true')await button.click();
  }
  async function beginStroke(points,width=1200,height=900,steps=8) {
    const b=await page.getByTestId('object-hint-overlay').boundingBox();assert.ok(b);
    await page.mouse.move(b.x+b.width*points[0][0]/width,b.y+b.height*points[0][1]/height);await page.mouse.down();
    for(const [x,y] of points.slice(1))await page.mouse.move(b.x+b.width*x/width,b.y+b.height*y/height,{steps});
    return b;
  }
  async function restoreOne(){while(await markers().count()>1)await page.getByTestId('object-hint-remove-last').click();}
  await check('S01 opt-in stroke previews before release and commits one complete source-spaced hint batch',async()=>{
    const toggle=page.getByTestId('object-hint-stroke');await expect(toggle).not.toBeChecked();await toggle.check();await tool();
    const before=await hintPositions();await beginStroke([[400,370],[440,370]]);
    await expect.poll(()=>pendingStroke().count()).toBe(5);await expect(markers()).toHaveCount(1);assert.deepEqual(await recipe(),rough);
    await screenshot('studio-stroke-preview');await page.mouse.up();await expect(markers()).toHaveCount(7);await expect(pendingStroke()).toHaveCount(0);
    const after=await hintPositions(),samples=after.slice(1);const xs=samples.map(p=>p.x*1200);
    for(let i=0;i<5;i++)assert.ok(Math.abs(xs[i]-(400+9*i))<1);
    assert.ok(Math.abs(xs[5]-440)<1);assert.deepEqual(after[0],before[0]);assert.deepEqual(await recipe(),rough);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);await restoreOne();
    return {samples,noPartialCommit:true,noRecipeOrRevisionWrite:true,sourceSpacingPixels:9};
  });
  await check('S02 Escape, blur, pointer cancellation, lost capture, resize and Space cancel pending stroke',async()=>{
    const baseline=await hintPositions(),cases=[];
    for(const cancel of ['Escape','blur','pointercancel','lostpointercapture','resize','Space']){
      await tool();await beginStroke([[400,370],[425,370]]);assert.ok(await pendingStroke().count()>1);
      if(cancel==='Escape')await page.keyboard.press('Escape');
      if(cancel==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
      if(cancel==='pointercancel'||cancel==='lostpointercapture')await page.getByTestId('object-hint-overlay').locator('svg').dispatchEvent(cancel,{pointerId:1});
      if(cancel==='resize')await page.setViewportSize({width:1366,height:768});
      if(cancel==='Space')await page.keyboard.down('Space');
      await page.mouse.up();if(cancel==='Space')await page.keyboard.up('Space');
      await expect(pendingStroke()).toHaveCount(0);assert.deepEqual(await hintPositions(),baseline);assert.deepEqual(await recipe(),rough);
      if(cancel==='resize')await page.setViewportSize({width:1440,height:900});cases.push(cancel);
    }
    return {cases,syntheticEnvironmentEvents:['blur','pointercancel','lostpointercapture'],noPartialCommit:true};
  });
  await check('S03 outside polygon, outside image and over-budget strokes reject atomically',async()=>{
    const baseline=await hintPositions(),errors=[];await tool();
    await beginStroke([[400,400],[250,400]]);await page.mouse.up();await expect(page.getByTestId('object-refine-error')).toContainText('粗圈内部');errors.push(await page.getByTestId('object-refine-error').innerText());assert.deepEqual(await hintPositions(),baseline);
    await beginStroke([[400,400],[750,400]]);await page.mouse.up();await expect(page.getByTestId('object-refine-error')).toContainText('最多添加32');errors.push(await page.getByTestId('object-refine-error').innerText());assert.deepEqual(await hintPositions(),baseline);
    await tool('background');const radius=page.getByLabel('物体提示标记半径',{exact:true});await radius.focus();await radius.press('End');
    await beginStroke([[20,100],[-10,100]]);await page.mouse.up();await expect(page.getByTestId('object-refine-error')).toContainText('移出了照片');errors.push(await page.getByTestId('object-refine-error').innerText());assert.deepEqual(await hintPositions(),baseline);assert.deepEqual(await recipe(),rough);
    await radius.focus();await radius.press('Home');for(let i=0;i<9;i++)await radius.press('ArrowRight');await expect(radius).toHaveValue('1');
    return {errors,retainedOriginalHints:true,unchangedDraft:true};
  });
  await check('S04 zoom and pan preserve stroke source spacing and original-image position',async()=>{
    await tool();await page.getByRole('button',{name:'放大',exact:true}).click();
    await page.locator('.canvas-stage').focus();await page.keyboard.down('Space');await drag(page.getByTestId('object-hint-overlay'),17,11);await page.keyboard.up('Space');
    await beginStroke([[400,370],[440,370]],1200,900,3);await page.mouse.up();await expect(markers()).toHaveCount(7);
    const samples=(await hintPositions()).slice(1);for(let i=0;i<5;i++){assert.ok(Math.abs(samples[i].x*1200-400-9*i)<1);assert.ok(Math.abs(samples[i].y*900-370)<1);}
    assert.deepEqual(await recipe(),rough);await restoreOne();await page.getByRole('button',{name:'适应',exact:true}).click();
    await page.getByTestId('object-hint-stroke').uncheck();await page.keyboard.press('Escape');return {samples,sourceSpacingPixels:9};
  });

  await check('H02 conflicting real hints fail explicitly and retain markers and original draft',async()=>{
    await mark('background',400,400);await expect(markers()).toHaveCount(2);
    const pending=page.waitForResponse(r=>r.url().endsWith('/object-selections')&&r.request().method()==='POST');await page.getByTestId('object-refine').click();
    const response=await pending;assert.ok(response.ok());const submitted=(await response.json()).data;
    let failed;await until('conflicting hints rejected',async()=>{failed=await read('/jobs/'+submitted.jobId);assert.notEqual(failed.state,'SUCCEEDED');return failed.state==='FAILED';});
    assert.equal(failed.errorCode,'INVALID_OBJECT_HINTS');await expect(page.getByTestId('object-refine-error')).toBeVisible();await expect(markers()).toHaveCount(2);assert.deepEqual(await recipe(),rough);
    await screenshot('studio-conflicting-hints');await page.getByTestId('object-hint-remove-last').click();await expect(markers()).toHaveCount(1);
    await mark('background',400,550);await mark('foreground',800,450);await expect(markers()).toHaveCount(3);return {jobId:submitted.jobId,errorCode:failed.errorCode,retainedHints:true};
  });
  await check('H03 pointer drag and Space pan cannot create accidental hints',async()=>{
    const overlay=page.getByTestId('object-hint-overlay');const b=await overlay.boundingBox();assert.ok(b);
    await page.mouse.move(b.x+b.width*.5,b.y+b.height*.5);await page.mouse.down();await page.mouse.move(b.x+b.width*.5+12,b.y+b.height*.5+7,{steps:4});await page.mouse.up();await expect(markers()).toHaveCount(3);
    await page.keyboard.down('Space');await expect(page.locator('.canvas-stage')).toHaveClass(/panning/);
    await drag(overlay,20,10);await page.keyboard.up('Space');await expect(page.locator('.canvas-stage')).not.toHaveClass(/panning/);await expect(markers()).toHaveCount(3);assert.deepEqual(await recipe(),rough);
    const after=await overlay.boundingBox();assert.ok(Math.abs(after.x-b.x)>5||Math.abs(after.y-b.y)>5);
    await screenshot('studio-hints-panned');return {noAccidentalHints:true,pan:[after.x-b.x,after.y-b.y]};
  });
  await check('F04 legacy v3 refuses severed marked body and keeps correction input',async()=>{
    const option=page.getByTestId('object-hint-fine');await expect(option).toBeVisible();await expect(option).not.toBeChecked();
    const pending=page.waitForResponse(r=>r.url().endsWith('/object-selections')&&r.request().method()==='POST');await page.getByTestId('object-refine').click();
    const response=await pending;assert.ok(response.ok());assert.equal(response.request().postDataJSON().analysisVersion,'grabcut-object-v3');const submitted=(await response.json()).data;
    let failed;await until('legacy bridge refusal',async()=>{failed=await read('/jobs/'+submitted.jobId);assert.notEqual(failed.state,'SUCCEEDED');return failed.state==='FAILED';});
    assert.equal(failed.errorCode,'OBJECT_HINTS_UNSATISFIED');await expect(page.getByTestId('object-refine-error')).toBeVisible();
    await expect(markers()).toHaveCount(3);assert.deepEqual(await recipe(),rough);await screenshot('studio-legacy-bridge-refusal');
    return {errorCode:failed.errorCode,unchangedDraft:true,retainedMarkers:3};
  });
  await check('F05 opt-in v4 retains both ends and the hole in one undoable result',async()=>{
    const option=page.getByTestId('object-hint-fine');await option.focus();await page.keyboard.press('Space');await expect(option).toBeChecked();assert.deepEqual(await recipe(),rough);
    const pending=page.waitForRequest(r=>r.url().endsWith('/object-selections')&&r.method()==='POST');await page.getByTestId('object-refine').click();selectionRequest=(await pending).postDataJSON();
    assert.equal(selectionRequest.analysisVersion,'grabcut-object-v4');assert.equal(selectionRequest.hints.length,3);
    await expect.poll(async()=>(await polygon()).version,{timeout:120000}).toBe(2);selected=await polygon();assert.equal(selected.holes.length,1);
    await expect(markers()).toHaveCount(0);const after=await recipe();await assertUndo(rough,after);await settleContours();
    const coverage=await page.locator('.polygon-fill').evaluate(el=>{
      const at=(x,y)=>el.isPointInFill(new DOMPoint(x/1200*1000,y/900*1000));
      return {hole:at(400,550),left:at(400,400),right:at(800,450),bridge:at(600,450),background:at(600,420)};
    });
    assert.deepEqual(coverage,{hole:false,left:true,right:true,bridge:true,background:false});assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    translated=selected;await screenshot('studio-fine-bridge-result');return {selectionRequest,coverage,oneUndo:true,transientHintsCleared:true};
  });
  await check('H05 clear and mode switch discard transient hints while sharing the exact result draft',async()=>{
    await mark('foreground',400,400);await expect(markers()).toHaveCount(1);await page.getByTestId('object-hint-clear').click();await expect(markers()).toHaveCount(0);await mark('foreground',400,400);
    const before=await recipe();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();
    await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();await expect(page.getByTestId('object-hint-controls')).toHaveCount(0);await expect(page.getByTestId('object-hint-overlay')).toHaveCount(0);assert.deepEqual(await recipe(),before);await screenshot('creative-simple');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();await locate();await expect(markers()).toHaveCount(0);assert.deepEqual(await recipe(),before);
    return {sharedDraft:true,transientHintsCleared:true,creativeProfessionalControlsHidden:true};
  });
  await check('U06 save and reload retain both contours and UI PNG export completes',async()=>{
    await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();const buttons=page.getByRole('button',{name:'保存版本',exact:true});assert.equal(await buttons.count(),1);await buttons.click();await until('save revision',async()=>{const p=await read('/photos/'+photoId);if(p.currentRevisionId===savedRevision)return false;savedRevision=p.currentRevisionId;assert.deepEqual(p.currentRevision.recipe.localAdjustments[0].mask,translated);return true;});
    const exported=await exportPng('ui-export');beforeExport=exported;assert.equal(exported.revisionId,savedRevision);await page.reload();await image();await locate();assert.deepEqual(await polygon(),translated);await expect(page.locator('.polygon-line[data-hole="0"]')).toBeVisible();return {savedRevision,exported,reloadedContours:true};
  });

  await check('H06 backend restart preserves polygon v2 and produces pixel-identical export',async()=>{
    await stop();await start();await page.reload();await image();await locate();assert.deepEqual(await polygon(),translated);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    await expect(page.getByTestId('object-hint-overlay')).toHaveCount(0);
    await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();const exported=await exportPng('ui-export-after-restart');const comparison=compareExports(beforeExport,exported);assert.equal(exported.revisionId,savedRevision);await locate();return {savedRevision,exported,identicalPixels:true,comparison};
  });
  await check('U07 professional canvas stays usable in three desktop sizes without page errors',async()=>{
    const layouts=[];for(const [width,height] of [[1024,768],[1440,900],[1920,1080]]){await page.setViewportSize({width,height});await expect(page.getByTestId('polygon-move')).toBeInViewport();const layout=await page.evaluate(()=>({scrollWidth:document.documentElement.scrollWidth,canvas:document.querySelector('.canvas-stage').getBoundingClientRect().toJSON()}));assert.ok(layout.scrollWidth<=width+1);assert.ok(layout.canvas.width>=280&&layout.canvas.height>=120);await screenshot('studio-size-'+width);layouts.push({width,height,...layout});}assert.deepEqual(report.pageErrors,[]);return {layouts};
  });
  assert.equal(report.checks.length,18);assert.ok(report.checks.every(c=>c.passed));report.status='passed';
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
