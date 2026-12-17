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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-import-ownership.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-import-ownership-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Import destination ownership, lost response retry, refresh failure, mode separation and persistence',
  limits:['One bundled CC0 coffee sample imported into two isolated projects; no portrait/RAW quality or independent user acceptance claim','Route interception delays real upload responses, drops one accepted response, aborts one upload and one list GET; server payloads are never fabricated; intercepted multipart transport is rebuilt from the exact UI-selected fixture because Chromium omits file bytes','Real UI project and import mutations; no visible browser or desktop app'],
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

const releases=[];
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function done(id){return until('ingest '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';});}
async function home(){if(!await page.locator('.home-page').isVisible())await page.getByRole('link',{name:'数码蛋挞首页',exact:true}).click();await expect(page.locator('.home-page')).toBeVisible();}
async function openProject(name){await home();await page.locator('.project-row').filter({hasText:name}).click();await library();}
async function importedList(project){return (await read('/projects/'+project+'/photos?limit=100')).items;}
const dialog=()=>page.getByRole('dialog',{name:'导入照片',exact:true});
async function prepare(fixture,group='本次导入'){
  await page.locator('.project-actions').getByRole('button',{name:'导入',exact:true}).click();
  await dialog().locator('input[type=file]').setInputFiles(fixture);await dialog().getByLabel('来源分组',{exact:true}).fill(group);
}
async function finishReceipt(result){for(const id of result.ingestJobIds)await done(id);await dialog().getByRole('button',{name:'完成',exact:true}).click();await image();}
async function upload(){
  const waiting=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
  await dialog().getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());
  return {result:(await response.json()).data,projectId:new URL(response.url()).pathname.split('/')[4],key:response.request().headers()['idempotency-key']};
}
async function importProject(name,fixture){
  await home();await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
  await dialog().getByLabel('项目名称',{exact:true}).fill(name);await dialog().locator('input[type=file]').setInputFiles(fixture);
  const {result,projectId}=await upload();await finishReceipt(result);await library();await gridCount(1);
  return {projectId,photoId:result.photoIds[0],name};
}
async function forwardUpload(route){
  // Chromium interception omits file bytes in multipart postData. Rebuild the
  // transport from the exact selected fixture; retain the real nonce/key/group.
  const request=route.request(), body=request.postDataBuffer()?.toString('utf8') ?? '';
  const group=body.match(/name="groupName"\r\n\r\n([^\r]*)/), name=body.match(/filename="([^"]+)"/);
  assert.ok(group && name && name[1]===path.basename(fixture),'Expected the selected fixture and group');
  const headers={...request.headers()};delete headers['content-type'];delete headers['content-length'];
  return page.request.post(request.url(),{headers,multipart:{files:{name:name[1],mimeType:'image/png',buffer:fs.readFileSync(fixture)},groupName:group[1]}});
}
async function holdUpload(project){
  const pattern='**/api/v1/projects/'+project+'/imports',ready=deferred(),release=deferred(),finished=deferred();let payload,key;
  releases.push(release.resolve);
  const handler=async route=>{
    if(route.request().method()!=='POST'){await route.continue();return;}
    try {key=route.request().headers()['idempotency-key'];const response=await forwardUpload(route);assert.ok(response.ok(),response.status()+": "+await response.text());payload=(await response.json()).data;
      ready.resolve();await release.promise;await route.fulfill({response});finished.resolve();
    }catch(e){report.routeError=String(e);ready.resolve();finished.resolve();}
  };
  await page.route(pattern,handler);
  return {ready:ready.promise,result:()=>payload,key:()=>key,async release(){release.resolve();await finished.promise;await page.unroute(pattern,handler);}};
}
let a,b,recipes,fixture;
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  fixture=path.join(run,'source.png');fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);
  report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'bundled CC0 coffee sample; workflow-only validation'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  await page.goto(base+'/');
  await check('I01 create two projects and import through the real dialog',async()=>{
    a=await importProject('导入验证 A',fixture);b=await importProject('导入验证 B',fixture);
    recipes=[];for(const p of [a,b]){const photo=await read('/photos/'+p.photoId);recipes.push({id:p.photoId,currentRevisionId:photo.currentRevisionId,recipe:photo.currentRevision.recipe});}
    return {a,b};
  });
  await check('I02 lost accepted response retries the exact batch without duplicating photos or jobs',async()=>{
    await openProject(a.name);await prepare(fixture,'丢失回执批次');
    const pattern='**/api/v1/projects/'+a.projectId+'/imports';let first=true,accepted;const keys=[];
    const handler=async route=>{keys.push(route.request().headers()['idempotency-key']);
      try {
        if(first){first=false;const response=await forwardUpload(route);assert.ok(response.ok(),response.status()+": "+await response.text());accepted=(await response.json()).data;await route.abort('failed');}
        else await route.continue();
      } catch(e) { report.routeError=String(e); write(); await route.abort('failed').catch(()=>{}); }
    };await page.route(pattern,handler);
    await dialog().getByRole('button',{name:'导入照片',exact:true}).click();await expect(dialog().getByRole('button',{name:'重试本次导入',exact:true})).toBeEnabled();
    assert.ok(accepted,report.routeError);await expect(dialog().getByLabel('来源分组',{exact:true})).toBeDisabled();
    for(const id of accepted.ingestJobIds)await done(id);assert.equal((await importedList(a.projectId)).length,2);
    await screenshot('studio-import-retry');const waiting=page.waitForResponse(r=>r.url().endsWith('/projects/'+a.projectId+'/imports')&&r.request().method()==='POST');
    await dialog().getByRole('button',{name:'重试本次导入',exact:true}).click();const response=await waiting;assert.ok(response.ok());
    const retried=(await response.json()).data;assert.deepEqual(retried,accepted);assert.equal(keys.length,2);assert.equal(keys[0],keys[1]);
    await page.unroute(pattern,handler);await finishReceipt(retried);assert.equal((await importedList(a.projectId)).length,2);
    return {sameKey:true,accepted,retried,photosAfterRetry:2};
  });
  await check('I03 delayed real import stays in its project after browser navigation',async()=>{
    await openProject(a.name);await prepare(fixture,'导航期间导入');const gate=await holdUpload(a.projectId);
    await dialog().getByRole('button',{name:'导入照片',exact:true}).click();await gate.ready;
    for(const id of gate.result().ingestJobIds)await done(id);
    await page.goBack();await expect(page.locator('.home-page')).toBeVisible();await openProject(b.name);await image();await gridCount(1);
    const reads=[];const watch=req=>{const p=new URL(req.url()).pathname;if(req.method()==='GET'&&(p===`/api/v1/projects/${b.projectId}/photos`||p===`/api/v1/projects/${b.projectId}/albums`))reads.push(p);};page.on('request',watch);
    await gate.release();await prepare(fixture,'确认旧请求已释放');await expect(dialog().getByRole('button',{name:'导入照片',exact:true})).toBeEnabled();
    await dialog().getByRole('button',{name:'取消',exact:true}).click();page.off('request',watch);assert.deepEqual(reads,[]);
    await expect(page.locator('.notification').filter({hasText:'导入结果已更新'})).toHaveCount(0);
    assert.equal((await importedList(a.projectId)).length,3);assert.equal((await importedList(b.projectId)).length,1);
    return {accepted:gate.result(),sourceCount:3,destinationCount:1,destinationRefreshes:reads};
  });
  await check('I04 accepted upload with a failed refresh is reported as accepted and is not offered for retry',async()=>{
    await openProject(a.name);await prepare(fixture,'刷新中断批次');const gate=await holdUpload(a.projectId);
    await dialog().getByRole('button',{name:'导入照片',exact:true}).click();await gate.ready;
    for(const id of gate.result().ingestJobIds)await done(id);
    const pattern='**/api/v1/projects/'+a.projectId+'/photos?*';let aborted=0;
    const handler=async route=>{if(!aborted){aborted++;await route.abort('failed');}else await route.continue();};await page.route(pattern,handler);
    await gate.release();await expect(dialog().getByRole('button',{name:'完成',exact:true})).toBeVisible();
    await expect(page.locator('.notification').filter({hasText:'无需重复导入'})).toBeVisible();
    await expect(dialog().getByRole('button',{name:'重试本次导入',exact:true})).toHaveCount(0);assert.equal(aborted,1);
    await expect(page.locator('.notification.error')).toHaveCount(0);await screenshot('accepted-refresh-interrupted');await page.unroute(pattern,handler);await finishReceipt(gate.result());
    assert.equal((await importedList(a.projectId)).length,4);return {accepted:gate.result(),refreshAborts:aborted,photos:4};
  });
  await check('I05 a new project import cannot reuse an abandoned failed batch',async()=>{
    await openProject(a.name);await prepare(fixture,'放弃的请求');const pattern='**/api/v1/projects/'+a.projectId+'/imports';let oldKey;
    const handler=async route=>{oldKey=route.request().headers()['idempotency-key'];await route.abort('failed');};await page.route(pattern,handler);
    await dialog().getByRole('button',{name:'导入照片',exact:true}).click();await expect(dialog().getByRole('button',{name:'重试本次导入',exact:true})).toBeEnabled();
    await dialog().getByRole('button',{name:'取消',exact:true}).click();await page.unroute(pattern,handler);
    await openProject(b.name);await prepare(fixture,'项目 B 新批次');const next=await upload();assert.equal(next.projectId,b.projectId);assert.notEqual(next.key,oldKey);
    await finishReceipt(next.result);assert.equal((await importedList(a.projectId)).length,4);assert.equal((await importedList(b.projectId)).length,2);
    return {newKey:true,sourceCount:4,destinationCount:2};
  });
  await check('I06 creative import retains the light canvas and bottom tools',async()=>{
    await page.getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();
    await prepare(fixture,'轻松创作批次');const next=await upload();await finishReceipt(next.result);
    await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.locator('.creative-tools')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);
    await expect(page.locator('.notification.error')).toHaveCount(0);await screenshot('creative-import');assert.equal((await importedList(b.projectId)).length,3);return {photos:3,mode:'creative'};
  });
  await check('I07 real service restart preserves all seven imports and initial edit versions',async()=>{
    const before={};for(const p of [a,b])before[p.projectId]=(await importedList(p.projectId)).map(x=>x.id).sort();
    await page.goto('about:blank');await stop();await start();await page.goto(base+'/');
    for(const p of [a,b])assert.deepEqual((await importedList(p.projectId)).map(x=>x.id).sort(),before[p.projectId]);
    for(const old of recipes){const p=await read('/photos/'+old.id);assert.equal(p.currentRevisionId,old.currentRevisionId);assert.deepEqual(p.currentRevision.recipe,old.recipe);assert.equal((await read('/photos/'+old.id+'/revisions')).items.length,1);}
    await openProject(b.name);await gridCount(3);await image();assert.equal(hash(fixture),report.inputs[0].sha256);
    return {ids:before,originalRecipesUnchanged:true,sourceFileUnchanged:true};
  });
  assert.deepEqual(report.pageErrors,[]);assert.equal(report.routeError,undefined);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  for (const release of releases) release();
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
