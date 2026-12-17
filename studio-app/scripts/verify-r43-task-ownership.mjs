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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-task-ownership.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-task-ownership-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Task cancel/retry ownership against delayed real GET responses, action failures and restart persistence',
  limits:['One bundled CC0 coffee sample; task lifecycle checks do not establish portrait/RAW quality or human acceptance','Real queued INGEST jobs and real cancel/retry receipts; route interception only delays existing responses or aborts transport','Active-worker cancellation timing is covered by existing backend tests, not by these queued-task browser checks','Isolated data, hidden services, headless Edge; no application store injection'],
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
const identities=[]; let serviceEnv;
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
  serviceEnv=env;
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

const releases=[];
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
const tasks=()=>page.getByRole('dialog',{name:'任务中心',exact:true});
const row=id=>tasks().locator('.task-row').filter({hasText:id});
// Imported photo ID is stable and all retry rows refer to it; order is newest first.
const newest=()=>tasks().locator('.task-row').first();
async function expectNewest(state){await expect(newest().locator('.task-top')).toContainText(state);}
async function cancel(){const wait=page.waitForResponse(r=>/\/jobs\/[^/]+\/cancel$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await newest().getByRole('button',{name:'取消任务',exact:true}).click();const res=await wait;assert.ok(res.ok());return (await res.json()).data;}
async function retry(){const wait=page.waitForResponse(r=>/\/jobs\/[^/]+\/retry$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await newest().getByRole('button',{name:'重试',exact:true}).click();const res=await wait;assert.ok(res.ok());const j=(await res.json()).data;await expectNewest('排队中');return j;}
async function hold(pathname,method='GET',abort=false){
 const ready=deferred(),release=deferred(),finished=deferred();let response,payload,used=false,count=0;
 releases.push(release.resolve);const pattern='**/api/v1'+pathname;
 const handler=async route=>{if(route.request().method()!==method){await route.continue();return;}count++;
   if(used){await route.continue();return;}used=true;
   try{response=await route.fetch();assert.ok(response.ok());payload=(await response.json()).data;
     ready.resolve();await release.promise;if(abort)await route.abort('failed');else await route.fulfill({response});
   }catch(e){report.routeError=String(e);ready.resolve();}finally{finished.resolve();}
 };
 await page.route(pattern,handler);
 return {ready:ready.promise,payload:()=>payload,count:()=>count,async release(){release.resolve();await finished.promise;},async remove(){await page.unroute(pattern,handler);}};
}
async function refresh(){await tasks().getByRole('button',{name:'刷新状态',exact:true}).click();}
async function settled(){await expect(tasks().getByRole('button',{name:'刷新状态',exact:true})).toBeEnabled();}
async function closeTasks(){await tasks().getByRole('button',{name:'关闭对话框',exact:true}).click();}
async function showTasks(){const home=page.getByRole('button',{name:'任务中心',exact:true});if(await home.count())await home.click();else await page.locator('.status-bar').getByRole('button',{name:/^任务/}).click();await expect(tasks()).toBeVisible();}
const chain=[];let imported,photo,fixture;
try{
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 fixture=path.join(run,'source.png');fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);
 report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'bundled CC0 workflow fixture'}];
 await start(false);browser=await chromium.launch({channel:'msedge',headless:true});
 page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
 await page.goto(base+'/');
 await check('T01 import a real queued photo without a worker',async()=>{
   await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
   const d=page.getByRole('dialog',{name:'导入照片',exact:true});
   await d.getByLabel('项目名称',{exact:true}).fill('任务状态验证');await d.locator('input[type=file]').setInputFiles(fixture);
   const waiting=page.waitForResponse(r=>/\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
   await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());imported=(await response.json()).data;
   chain.push((await read('/jobs/'+imported.ingestJobIds[0])));assert.equal(chain[0].state,'QUEUED');
   await d.getByRole('button',{name:'完成',exact:true}).click();await showTasks();await expectNewest('排队中');return {imported,job:chain[0]};
 });
 await check('T02 delayed queued GET cannot overwrite a real cancellation',async()=>{
   const id=chain.at(-1).id,gate=await hold('/jobs/'+id);await refresh();await gate.ready;assert.equal(gate.payload().state,'QUEUED');
   const cancelled=await cancel();assert.equal(cancelled.state,'CANCELLED');await expectNewest('已取消');
   await gate.release();await settled();await expectNewest('已取消');await expect(tasks().locator('.inline-error')).toHaveCount(0);await gate.remove();
   await screenshot('studio-cancel-retained');return {delayed:gate.payload(),cancelled};
 });
 await check('T03 pending cancellation suppresses polling until the actual response arrives',async()=>{
   const replacement=await retry();chain.push(replacement);const gate=await hold('/jobs/'+replacement.id),mutation=await hold('/jobs/'+replacement.id+'/cancel','POST');
   await refresh();await gate.ready;await newest().getByRole('button',{name:'取消任务',exact:true}).click();await mutation.ready;
   assert.equal(mutation.payload().state,'CANCELLED');await gate.release();await settled();const before=gate.count();await refresh();await settled();assert.equal(gate.count(),before);
   await mutation.release();await expectNewest('已取消');await mutation.remove();await gate.remove();return {replacement,delayed:gate.payload(),cancelled:mutation.payload(),pollsDuringPendingAction:gate.count()-before};
 });
 await check('T04 interrupted obsolete GET does not remove the cancelled task or raise a false error',async()=>{
   const replacement=await retry();chain.push(replacement);const gate=await hold('/jobs/'+replacement.id,'GET',true);await refresh();await gate.ready;
   const cancelled=await cancel();await expectNewest('已取消');await gate.release();await settled();await expectNewest('已取消');await expect(tasks().locator('.inline-error')).toHaveCount(0);await gate.remove();
   return {replacement,cancelled,trackedIds:await page.evaluate(()=>JSON.parse(localStorage.getItem('tart:jobIds')||'[]'))};
 });
 await check('T05 failed cancellation is visible and a later retry can cancel normally',async()=>{
   const replacement=await retry();chain.push(replacement);const pattern='**/api/v1/jobs/'+replacement.id+'/cancel',handler=route=>route.abort('failed');await page.route(pattern,handler);
   await newest().getByRole('button',{name:'取消任务',exact:true}).click();await expect(tasks().getByRole('alert')).toBeVisible();assert.equal((await read('/jobs/'+replacement.id)).state,'QUEUED');
   await page.unroute(pattern,handler);await refresh();await settled();await expectNewest('排队中');const cancelled=await cancel();await expectNewest('已取消');await expect(tasks().getByRole('alert')).toHaveCount(0);
   return {replacement,cancelled};
 });
 await check('T06 the replacement completes through the real CPU worker with one photo and revision',async()=>{
   const replacement=await retry();chain.push(replacement);await closeTasks();
   await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),serviceEnv);
   await until('worker completion',async()=>{const j=await read('/jobs/'+replacement.id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';});
   await showTasks();await refresh();await settled();await expectNewest('已完成');await expect(tasks().locator('.task-row')).toHaveCount(chain.length);
   for(const j of chain.slice(0,-1))assert.equal((await read('/jobs/'+j.id)).state,'CANCELLED');
   photo=await read('/photos/'+imported.photoIds[0]);assert.ok(photo.currentRevisionId);assert.equal((await read('/photos/'+photo.id+'/revisions')).items.length,1);
   assert.equal((await read('/projects/'+photo.projectId+'/photos?limit=100')).items.length,1);
   report.taskSnapshots=await Promise.all(chain.map(j=>read('/jobs/'+j.id)));await closeTasks();
   await page.getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.locator('.creative-tools')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);
   await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await screenshot('creative-retried-photo');
   return {jobIds:chain.map(j=>j.id),photoId:photo.id,currentRevisionId:photo.currentRevisionId,historyCount:1};
 });
 await check('T07 restart restores accepted task states and the same image version',async()=>{
   const tracked=await page.evaluate(()=>JSON.parse(localStorage.getItem('tart:jobIds')||'[]'));for(const j of chain)assert.ok(tracked.includes(j.id));
   await page.goto('about:blank');await stop();await start();await page.goto(base+'/');await showTasks();await refresh();await settled();
   const snapshots=await Promise.all(chain.map(j=>read('/jobs/'+j.id)));assert.deepEqual(snapshots,report.taskSnapshots);
   await expect(tasks().locator('.task-row')).toHaveCount(chain.length);assert.equal(await tasks().locator('.task-top').filter({hasText:'已取消'}).count(),chain.length-1);
   const restored=await read('/photos/'+photo.id);assert.equal(restored.currentRevisionId,photo.currentRevisionId);assert.deepEqual(restored.currentRevision.recipe,photo.currentRevision.recipe);
   assert.equal((await read('/photos/'+photo.id+'/revisions')).items.length,1);assert.equal(hash(fixture),report.inputs[0].sha256);
   return {restoredJobs:snapshots.map(j=>({id:j.id,state:j.state})),revisionUnchanged:true,sourceUnchanged:true};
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
