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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-accessibility-export.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-accessibility-export-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Keyboard save, mask shortcut ownership, stable mode screenshots, saved PNG export and real service restart',
  limits:['One generated geometric PNG; no portrait or RAW quality claim','Keyboard and semantic assertions, no screen-reader user study','Synthetic alpha fixture checks presentation and unchanged export, not hair quality'],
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
async function screenshot(name) {await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}


async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

let photoId, projectId, savedRevision, beforeExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));
const frameStyles=()=>page.locator('.image-transform.canvas-transparency').evaluateAll(xs=>xs.map(x=>({color:getComputedStyle(x).backgroundColor,image:getComputedStyle(x).backgroundImage})));
async function assertBackdrop(value) {
  await expect(page.locator('.canvas-area')).toHaveAttribute('data-canvas-backdrop',value);
  const styles=await frameStyles();assert.ok(styles.length>0);
  for(const s of styles) if(value==='checker')assert.ok(s.image.includes('conic-gradient'));else {assert.equal(s.image,'none');assert.equal(s.color,{white:'rgb(255, 255, 255)',gray:'rgb(128, 128, 128)',black:'rgb(0, 0, 0)'}[value]);}
  return styles;
}
function pixels(a,b) {
  const p=spawnSync(python,['-B','-X','utf8','-c',"import sys,json,numpy as np;from PIL import Image;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;print(json.dumps({'changedPixels':int(np.count_nonzero(np.any(a!=b,axis=-1))),'visibleChangedPixels':int(np.count_nonzero(np.any(a!=b,axis=-1)&(a[:,:,3]>0))),'alphaChangedPixels':int(np.count_nonzero(a[:,:,3]!=b[:,:,3])),'transparentPixels':int(np.count_nonzero(a[:,:,3]==0)),'partialPixels':int(np.count_nonzero((a[:,:,3]>0)&(a[:,:,3]<255)))}))",a,b],{windowsHide:true,encoding:'utf8'});
  assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
}
write();console.log('R43 accessibility export run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(run,'transparent-source.png');const generated=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,ImageDraw;import sys;im=Image.new('RGBA',(1200,800),(210,90,40,0));d=ImageDraw.Draw(im);d.ellipse((250,50,950,750),fill=(25,140,190,80));d.ellipse((290,90,910,710),fill=(25,140,190,180));d.ellipse((330,130,870,670),fill=(25,140,190,255));d.rectangle((550,310,650,490),fill=(0,0,0,0));im.save(sys.argv[1])",fixture],{windowsHide:true,encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'generated RGBA geometric source'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  const revisions=async()=>(await read('/photos/'+photoId+'/revisions')).items;
  let initialCount, savedRecipe, editedExport;
  await check('K01 real import and original PNG export',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 键盘保存与导出');await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();savedRevision=(await read('/photos/'+photoId)).currentRevisionId;initialCount=(await revisions()).length;beforeExport=await exportPng('original');return {photoId,projectId,initialCount,original:beforeExport};
  });
  await check('K02 selection arrows remain owned by mask handles and never pan the canvas',async()=>{
    await page.locator('.inspector-panel').getByRole('button',{name:'蒙版与图层',exact:true}).click();await page.getByRole('button',{name:'添加椭圆蒙版',exact:true}).click();
    const handle=page.locator('.canvas-stage').getByRole('button',{name:'移动蒙版',exact:true});await expect(handle).toBeVisible();
    const frame=page.getByTestId('mask-image-frame');const original=await frame.boundingBox();const before=await handle.evaluate(el=>parseFloat(el.style.left));const beforeY=await handle.evaluate(el=>parseFloat(el.style.top));
    await handle.press('ArrowRight');await expect.poll(()=>handle.evaluate(el=>parseFloat(el.style.left))).toBeCloseTo(before+.1,4);
    await handle.press('Shift+ArrowDown');await expect.poll(()=>handle.evaluate(el=>parseFloat(el.style.top))).toBeCloseTo(beforeY+1,4);const after=await frame.boundingBox();assert.ok(Math.abs(after.x-original.x)<.1&&Math.abs(after.y-original.y)<.1);
    await page.locator('.canvas-stage').focus();await page.keyboard.press('ArrowRight');assert.deepEqual(await frame.boundingBox(),after);
    assert.equal((await revisions()).length,initialCount);await screenshot('mask-keyboard');await page.getByRole('button',{name:'删除蒙版',exact:true}).click();await expect(page.locator('.mask-handle')).toHaveCount(0);await expect(page.locator('.save-status')).toHaveText('已保存');
    return {maskMovePercent:.1,shiftMovePercent:1,frameUnchanged:true,noFormalVersion:true};
  });
  await check('K03 live draft and Ctrl+S create exactly one saved version',async()=>{
    await page.locator('.inspector-panel').getByRole('button',{name:'调色',exact:true}).click();const input=page.getByLabel('曝光数值',{exact:true});await input.fill('0.4');await input.press('Tab');await expect(page.locator('.save-status')).toHaveText('未保存');assert.equal((await revisions()).length,initialCount);
    await page.locator('.canvas-stage').focus();await page.keyboard.press('Control+s');await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:180000});const p=await read('/photos/'+photoId);assert.notEqual(p.currentRevisionId,savedRevision);savedRevision=p.currentRevisionId;savedRecipe=p.currentRevision.recipe;assert.equal(savedRecipe.colorNodes[0].params.exposureEv,.4);assert.equal((await revisions()).length,initialCount+1);
    const writes=[];const listener=r=>{if(r.request().method()==='POST'&&r.url().includes('/revisions'))writes.push(r.url());};page.on('response',listener);await page.keyboard.press('Control+s');await page.getByRole('button',{name:'键盘操作',exact:true}).click();await page.keyboard.press('Escape');page.off('response',listener);assert.deepEqual(writes,[]);assert.equal((await revisions()).length,initialCount+1);
    return {exposureEv:.4,savedRevision,versionsBefore:initialCount,versionsAfter:(await revisions()).length,duplicateShortcutWrites:writes};
  });
  await check('K04 comparison and stable professional creative help do not create versions',async()=>{
    await page.getByLabel('对比布局',{exact:true}).selectOption('split');const divider=page.getByRole('slider',{name:'原图与结果分割线'});await divider.press('Home');await divider.press('End');await page.getByLabel('对比布局',{exact:true}).selectOption('result');await screenshot('studio-stable');
    await page.getByRole('button',{name:'键盘操作',exact:true}).click();await screenshot('studio-help-stable');await page.keyboard.press('Escape');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();await screenshot('creative-stable');
    await page.getByRole('button',{name:'键盘操作',exact:true}).click();const d=page.getByRole('dialog',{name:'键盘操作',exact:true});await expect(d.locator('summary')).toHaveText('轻松创作操作');await screenshot('creative-help-stable');await page.setViewportSize({width:480,height:900});await screenshot('help-480-stable');const box=await d.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=481);assert.equal(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.keyboard.press('Escape');await page.setViewportSize({width:1440,height:900});
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();assert.equal((await revisions()).length,initialCount+1);assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,savedRecipe);return {stableAnimationCapture:true,creativeSimplified:true,versionCount:initialCount+1};
  });
  await check('K05 saved PNG reflects edited pixels and preserves transparency',async()=>{
    editedExport=await exportPng('saved-edit');assert.equal(editedExport.revisionId,savedRevision);const diff=pixels(path.join(root,beforeExport.file),path.join(root,editedExport.file));assert.ok(diff.visibleChangedPixels>100000);assert.equal(diff.alphaChangedPixels,0);assert.ok(diff.transparentPixels>100000&&diff.partialPixels>10000);return {editedExport,...diff};
  });
  await check('K06 real backend worker restart restores saved recipe and identical RGBA export',async()=>{
    await stop();await start();await page.reload();await image();await expect(page.locator('.save-status')).toHaveText('已保存');const p=await read('/photos/'+photoId);assert.equal(p.currentRevisionId,savedRevision);assert.deepEqual(p.currentRevision.recipe,savedRecipe);assert.equal((await revisions()).length,initialCount+1);const replay=await exportPng('after-restart');assert.equal(replay.revisionId,savedRevision);const diff=pixels(path.join(root,editedExport.file),path.join(root,replay.file));assert.equal(diff.changedPixels,0);await screenshot('restored-stable');return {replay,...diff,savedRevision};
  });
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
  report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);
  if(!report.frontendSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
