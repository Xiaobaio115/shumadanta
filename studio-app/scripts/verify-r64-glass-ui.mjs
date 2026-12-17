import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Isolated service and shutdown helpers follow the audited R63 harness.
const candidate=process.argv[2];
const build=candidate && JSON.parse(fs.readFileSync(path.resolve(root,candidate),'utf8'));
if(build){assert.equal(build.status,'passed');assert.equal(candidate,build.runDir+'/report.json');assert.match(build.runDir,/^\.run\/r43-reliability-[0-9a-f-]+$/);assert.equal(build.webJar.path,build.runDir+'/build/studio-backend-0.1.0.jar');}
const selected=build?{jar:build.webJar.path,sha256:build.webJar.sha256,sourceReceipt:candidate}:JSON.parse(fs.readFileSync(path.join(root,'releases/current-web-build.json'),'utf8'));
const jar=path.resolve(root,selected.jar);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar),selected.sha256);
const run=path.join(root,'.run',(candidate?'r66-glass-ui-':'r64-glass-ui-')+randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Native glass photograph, manual BRUSH + background exports, no automatic material inference',
  limits:['One real photograph with no physical alpha ground truth','Hand-drawn approximate foreground and reflections','No independent visual acceptance'],
  build:selected,qualityComplete:false,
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
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');assert.equal(batch.items[0].revisionId,(await read('/photos/'+photoId)).currentRevisionId);
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

let photoId, projectId, savedRevision, beforeExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));
function pixels(a,b) {
  const p=spawnSync(python,['-B','-X','utf8','-c',"import sys,json,numpy as np;from PIL import Image;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;print(json.dumps({'changedPixels':int(np.count_nonzero(np.any(a!=b,axis=-1))),'transparentPixels':int(np.count_nonzero(a[:,:,3]==0)),'partialPixels':int(np.count_nonzero((a[:,:,3]>0)&(a[:,:,3]<255)))}))",a,b],{windowsHide:true,encoding:'utf8'});
  assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
}

write();console.log(run);
const productInputsBefore={};
for(const dir of ['frontend/src','backend/src'])Object.assign(productInputsBefore,manifest(path.join(root,dir)));
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const original=path.join(root,'.run/r43-glass-photo-ccd0f589-d7c5-4e22-a943-0d99d1e56e64/source.jpg');
  assert.equal(hash(original),'ed46a4b28854925114392fd754cac643f8eef646587722a1bf27d481a5d6c350');
  report.source={file:rel(original),sha256:hash(original),credit:'Bent drinking glass - 2, Almanta, CC BY-SA 4.0. Edited and composited under the same license.'};
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1920,height:1440}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  const openMasks=async()=>{const b=page.getByRole('button',{name:'蒙版与图层',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(page.getByRole('region',{name:'手动蒙版',exact:true})).toBeVisible();};
  const recipe=async()=>{const d=await drafts();const raw=d['tart:draft:'+photoId];return raw?JSON.parse(raw).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
  const settle=async()=>{await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:150000});await image();};
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  const field=name=>page.getByLabel(name,{exact:true}).first();
  const set=async(name,value)=>{await field(name).fill(String(value));await field(name).press('Tab');};
  const frame=page.getByTestId('mask-image-frame');
  const mask=async()=>(await recipe()).localAdjustments[0].mask;
  await check('G01 Import full-size glass and draw translucent glass, stem, foot and highlights',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R64 半透明杯体');await d.locator('input[type=file]').setInputFiles(original);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();await openMasks();
    const photo=await read('/photos/'+photoId);assert.deepEqual([photo.width,photo.height],[2048,1536]);
    await button('添加画笔蒙版').click();await expect(frame).toBeVisible();
    // Reference coordinates on the existing 640 x 480 guide, executed on the native source.
    const strokes=[
      [15.8,94,21,[[224,105],[226,121],[226,143],[225,154]]],
      [10.8,83,16,[[216,69],[240,78],[245,130],[223,188]]],
      [2.9,73,50,[[224,228],[221,280],[219,352],[216,390],[220,400]]],
      [3.5,60,35,[[157,431],[200,423],[239,423],[276,428]]],
      [1.2,60,50,[[152,429],[180,435],[219,438],[254,435],[282,430]]],
      [1.1,75,62,[[214,49],[199,73],[190,98],[191,126],[195,146]]],
      [2.0,68,83,[[213,91],[208,114],[207,141],[211,148]]],
      [1.6,58,76,[[242,103],[243,119],[238,131]]],
      [1.1,60,48,[[256,108],[258,127],[249,151],[243,163]]],
      [.5,80,83,[[218,259],[216,295],[214,335],[213,364]]],
      [.6,60,57,[[172,41],[190,32],[211,29],[234,30],[258,35],[280,50]]]
    ];
    for(const [i,[radius,hardness,opacity,points]] of strokes.entries()){
      for(const [label,value] of [['半径',radius],['硬度',hardness],['不透明度',opacity]])await set('画笔'+label+'数值',value);
      const rect=await frame.boundingBox();const xy=([x,y])=>[rect.x+x/640*rect.width,rect.y+y/480*rect.height];
      await page.mouse.move(...xy(points[0]));await page.mouse.down();
      for(const point of points.slice(1))await page.mouse.move(...xy(point),{steps:3});await page.mouse.up();
      await until('brush '+i,async()=> (await mask()).strokes.length===i+1,8000);
      const stroke=(await mask()).strokes[i];assert.equal(stroke.opacity,opacity/100);assert.ok(Math.abs(stroke.radius-radius/100)<1e-6);
    }
    if(candidate){
      const {inspectBrush}=await import('./r66-inspect-brush.mjs');
      fs.copyFileSync(path.join(root,'scripts/r66-inspect-brush.mjs'),path.join(run,'r66-inspect-brush.mjs'));
      report.inspection=await inspectBrush({page,expect,frame,recipe,screenshot,button});write();
    }
    await screenshot('paint');await button('完成范围编辑，查看结果').click();await settle();
    await button('手动背景').click();await expect(field('背景模式')).toBeVisible();return {size:[photo.width,photo.height],strokes:strokes.length};
  });
  const save=async(name,mode,color)=>{
    if(await field('背景模式').inputValue()!==mode)await field('背景模式').selectOption(mode);
    if(color)await set('背景颜色十六进制',color);
    await until('background mode',async()=>{const b=(await recipe()).background;return b.mode===mode&&(!color||b.color.toUpperCase()===color);},8000);
    await settle();const expected=await recipe();assert.equal(expected.background.foregroundMaskId,expected.localAdjustments[0].id);
    await button('保存版本').click();await until('saved recipe',async()=>isDeepStrictEqual((await read('/photos/'+photoId)).currentRevision.recipe,expected),15000);
    await expect(page.locator('.save-status')).toHaveText('已保存');await settle();
    fs.writeFileSync(path.join(run,name+'.json'),JSON.stringify(expected,null,2));await screenshot(name+'-ui');return exportPng(name);
  };
  await check('G02 Transparent PNG preserves partial coverage',async()=>{
    beforeExport=await save('glass','TRANSPARENT');const file=path.join(root,beforeExport.file);const stats=pixels(file,file);
    assert.ok(stats.transparentPixels>0 && stats.partialPixels>0);return {beforeExport,...stats};
  });
  await check('G03 Export same brush with light and dark solid backgrounds',async()=>{
    const white=await save('white','SOLID','#FFFFFF'),black=await save('black','SOLID','#000000');
    const restored=await save('restore','TRANSPARENT');assert.equal(pixels(path.join(root,beforeExport.file),path.join(root,restored.file)).changedPixels,0);
    return {white,black,restored};
  });
  await check('G04 Restart and recover saved brush, re-export RGBA',async()=>{
    const expected=await recipe();await stop();await start();await page.reload();await image();await settle();
    assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,expected);
    const after=await exportPng('restart');const stats=pixels(path.join(root,beforeExport.file),path.join(root,after.file));assert.equal(stats.changedPixels,0);return {after,...stats};
  });
  const productInputsAfter={};for(const dir of ['frontend/src','backend/src'])Object.assign(productInputsAfter,manifest(path.join(root,dir)));
  assert.deepEqual(productInputsAfter,productInputsBefore);report.productSourcesUnchanged=true;
  assert.deepEqual(report.pageErrors,[]);report.status='passed';

} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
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
