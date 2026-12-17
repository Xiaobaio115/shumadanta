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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r77-brush-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r77-brush-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Professional brush keyboard and pointer movement, cross-mode draft, local PNG pixel bounds and cold restart.',
  limits:["One licensed summer portrait; no broad portrait or occlusion quality claim","No ordinary-user observation, aesthetic score or occlusion guarantee","Real UI writes; no desktop, visible browser, official data or automatic identity reconstruction"],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  humanReceipts:0,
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
   try:family=[p]+p.children(recursive=True)
   except psutil.NoSuchProcess:continue
   for q in family:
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
   try:family=[p]+p.children(recursive=True)
   except psutil.NoSuchProcess:continue
   for q in family:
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
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}



async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}

const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:')).map(([k,v])=>[k.slice('tart:draft:'.length),JSON.parse(v)])));
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();
  const link=tasks.locator('[data-batch-id="'+batch.id+'"]').getByRole('link',{name:'下载 PNG',exact:true});
  await expect(link).toBeVisible({timeout:30000});await expect(link).toHaveAttribute('href',new RegExp('/artifacts/'+artifact.id+'/content$'));
  await link.focus();await expect(link).toBeFocused();
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:30000}),page.keyboard.press('Enter')]);
  const file=path.join(run,name+'.png');await download.saveAs(file);assert.equal(await download.failure(),null);
  assert.equal(hash(file),artifact.sha256);
  await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

let photoId, projectId, savedRecipe, edited;
const recipe=async()=>(await drafts())[photoId]?.recipe??(await read('/photos/'+photoId)).currentRevision.recipe;
async function state() {return page.evaluate(()=>{const e=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('editor');const d=e?.active;return d&&JSON.parse(JSON.stringify({recipe:d.draft,hash:d.hash,dirty:d.dirty,busy:d.busy,previewState:d.previewState,previewError:d.previewError,canUndo:e.canUndoDraft,canRedo:e.canRedoDraft}));});}
async function settled() {await until('current preview settled',async()=>{const s=await state();if(s?.previewError)throw Error(s.previewError);return s&&!s.previewState&&!s.busy;},180000);await image();}
async function mode(name) {await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();await settled();}
try {
  const archive=path.resolve(root,'../outputs/轻松创作-首次试用包.zip');
  const file=path.join(run,'summer-portrait.jpg');
  const extracted=spawnSync(python,['-B','-X','utf8','-c',"import sys,zipfile,pathlib;pathlib.Path(sys.argv[2]).write_bytes(zipfile.ZipFile(sys.argv[1]).read('summer-portrait.jpg'))",archive,file],{windowsHide:true,encoding:'utf8'});
  assert.equal(extracted.status,0,extracted.stderr);
  assert.equal(hash(file),'11f010028ce22fefad6f957161b656cdfd0937aba0658d7f6b406c34441c3b36');
  const sample={localPath:rel(file)};
  report.sources=[{file:rel(file),sha256:hash(file),author:'fwolny',license:'CC BY-SA 4.0',archiveSha256:hash(archive)}];
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1366,height:768}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  let initialRevision, initialRecipe;
  await check('K01 Import the trial photo, start from home',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R77 画笔移动');await d.locator('input[type=file]').setInputFiles(path.join(root,sample.localPath));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);photoId=result.photoIds[0];projectId=new URL(response.url()).pathname.split('/')[4];for(const id of result.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await settled();await page.goto(base+'/');
    await page.locator('.recent-photo-list button').filter({hasText:'summer-portrait.jpg'}).first().click();await settled();
    if(!await page.locator('.creative-tools').isVisible())await mode('轻松创作');
    assert.equal(new URLSearchParams(page.url().split('?').at(-1)).get('photoId'),photoId);await expect(page.locator('.creative-tools')).toBeVisible();await settled();const p=await read('/photos/'+photoId);initialRevision=p.currentRevisionId;initialRecipe=p.currentRevision.recipe;for(const b of await page.getByRole('button',{name:'关闭通知',exact:true}).all())if(await b.isVisible())await b.click();return {photoId,projectId,initialRevision};
  });
  let baseline,originalStroke,advanced;
  const tools=()=>page.getByTestId('canvas-mask-tools');
  const stage=()=>page.locator('.canvas-stage');
  const frame=()=>page.getByTestId('mask-image-frame');
  const button=name=>page.getByRole('button',{name,exact:true});
  const drag=async (x,y,dx,dy)=>{
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:6});await page.mouse.up();
  };
  const stroke=async()=> (await state()).recipe.localAdjustments[0].mask.strokes[0];
  const shift=async (from,dx,dy)=>{
    const after=await stroke();
    assert.equal(after.points.length,from.points.length);
    after.points.forEach(([x,y],i)=>{
      assert.ok(Math.abs((x-from.points[i][0])*2000-dx)<.001);
      assert.ok(Math.abs((y-from.points[i][1])*1336-dy)<.001);
    });
    return after;
  };
  await check('K02 Keyboard motion on a zoomed brush, guards and undo/redo',async()=>{
    baseline=await exportPng('baseline');assert.equal(baseline.revisionId,initialRevision);
    await mode('专业工作室');await button('蒙版与图层').click();await button('添加画笔蒙版').click();
    const locate=tools().getByTestId('locate-mask');await expect(locate).toBeEnabled();
    const full=await frame().boundingBox();
    await drag(full.x+full.width*.36,full.y+full.height*.42,full.width*.13,full.height*.08);
    await expect.poll(async()=> (await stroke())?.points.length??0).toBeGreaterThan(1);
    originalStroke=await stroke();
    for(const name of ['画布橡皮擦','画布画笔添加']) {
      await button(name).click();await stage().focus();await page.keyboard.press('ArrowRight');
      assert.deepEqual(await stroke(),originalStroke);
    }
    await locate.click();await expect.poll(async()=> (await frame().boundingBox()).width).toBeGreaterThan(full.width*2);
    await button('画布移动画笔蒙版').press('Enter');await expect(stage()).toBeFocused();
    await expect(stage()).toHaveAccessibleName(/方向键移动蒙版 1 个原图像素/);
    await page.keyboard.press('Control+ArrowLeft');await page.keyboard.down('Space');
    await page.keyboard.press('ArrowUp');await page.keyboard.up('Space');assert.deepEqual(await stroke(),originalStroke);
    await page.keyboard.press('ArrowRight');const single=await shift(originalStroke,1,0);
    await page.keyboard.press('Shift+ArrowDown');advanced=await shift(single,0,10);
    await button('撤销草稿操作').click();assert.deepEqual(await stroke(),single);
    await button('重做草稿操作').click();assert.deepEqual(await stroke(),advanced);
    await screenshot('keyboard');return {step:1,accelerated:10,undoRedo:true,guarded:true};
  });
  await check('K03 Locate, drag, return to fit, edit exposure and switch modes',async()=>{
    await tools().getByTestId('locate-mask').click();await expect(stage()).toBeFocused();
    const box=await stage().boundingBox(), image=await frame().boundingBox();
    await drag(box.x+box.width/2,box.y+box.height/2,40,24);
    const moved=await stroke();const [x,y]=moved.points[0];
    assert.ok(Math.abs((x-advanced.points[0][0])*image.width-40)<2);
    assert.ok(Math.abs((y-advanced.points[0][1])*image.height-24)<2);
    await stage().press('0');assert.deepEqual(await stroke(),moved);
    await stage().press('ArrowLeft');await shift(moved,-1,0);
    await page.getByLabel('蒙版曝光数值',{exact:true}).fill('1');
    await button('查看处理结果').click();await settled();savedRecipe=(await state()).recipe;
    assert.equal(savedRecipe.localAdjustments[0].params.exposureEv,1);
    assert.deepEqual({...savedRecipe,localAdjustments:[]},initialRecipe);
    await mode('轻松创作');await expect(page.locator('.creative-tools')).toBeVisible();
    await expect(button('画布移动画笔蒙版')).toHaveCount(0);await expect(tools()).toHaveCount(0);
    await stage().press('Shift+ArrowRight');assert.deepEqual((await state()).recipe,savedRecipe);
    await mode('专业工作室');assert.deepEqual((await state()).recipe,savedRecipe);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,initialRevision);
    return {drag:true,modePreserved:true};
  });
  const measure=(src,dst,op)=>{
    const q=spawnSync(python,['-B','-X','utf8','-c',`import json,sys,numpy as np
from PIL import Image
a,b=[np.asarray(Image.open(p).convert('RGBA')) for p in sys.argv[1:3]]
assert a.shape==b.shape==(1336,2000,4)
if sys.argv[3]=='replay':
 print(json.dumps({'changedRgbaComponents':int(np.count_nonzero(a!=b))}))
else:
 stroke=json.load(sys.stdin)
 y,x=np.nonzero(np.any(a!=b,axis=2))
 # Independent geometric envelope of the polyline, allowing one edge pixel for rasterization.
 points=np.array(stroke['points'])*[2000,1336]
 d=np.full(x.shape,np.inf)
 for p,q in zip(points,points[1:]):
  dx,dy=q-p;u=x+.5-p[0];v=y+.5-p[1]
  t=np.clip((u*dx+v*dy)/max(dx*dx+dy*dy,1e-15),0,1)
  d=np.minimum(d,np.hypot(u-t*dx,v-t*dy))
 print(json.dumps({'changedPixels':int(x.size),'outsideChanges':int((d>stroke['radius']*1336+1).sum())}))`,path.join(root,src.file),path.join(root,dst.file),op],
    {input:JSON.stringify(savedRecipe.localAdjustments[0].mask.strokes[0]),windowsHide:true,encoding:'utf8',timeout:30000});
    assert.equal(q.status,0,q.stderr);return JSON.parse(q.stdout);
  };
  await check('K04 Save the moved brush and verify local effect against an original PNG',async()=>{
    await button('保存版本').click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});
    const saved=await read('/photos/'+photoId);assert.deepEqual(saved.currentRevision.recipe,savedRecipe);
    edited=await exportPng('moved');assert.notEqual(edited.revisionId,initialRevision);assert.equal(edited.revisionId,saved.currentRevisionId);
    const pixels=measure(baseline,edited,'local');assert.ok(pixels.changedPixels>100);assert.equal(pixels.outsideChanges,0);
    return {edited,baseline,...pixels};
  });
  await check('K05 Cold service restart, reopen and export the identical saved revision',async()=>{
    await stop();await start();await page.reload();await settled();
    assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,savedRecipe);
    assert.deepEqual((await state()).recipe,savedRecipe);
    const replay=await exportPng('reopened');assert.equal(replay.revisionId,edited.revisionId);
    const pixels=measure(edited,replay,'replay');assert.equal(pixels.changedRgbaComponents,0);return {replay,...pixels};
  });
  assert.deepEqual(report.pageErrors,[]);for(const s of report.sources)assert.equal(hash(path.join(root,s.file)),s.sha256);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{report.failureRecipe=await recipe();report.expectedSavedRecipe=savedRecipe;await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
