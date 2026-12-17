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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-connection-recovery.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-connection-recovery-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Shared health request ownership, explicit refresh, transport recovery and draft preservation with real backend/CPU worker',
  limits:['One bundled CC0 coffee sample; connection workflow does not establish portrait/RAW quality or human acceptance','Network interception only delays real health responses or aborts transport; no store injection or fabricated success','Isolated data, hidden services, headless Edge; not desktop acceptance'],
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
let imported, photo, fixture;
const drafts = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('tart:draft:'))));
try {
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 fixture=path.join(run,'source.png');fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);
 report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'bundled CC0 workflow fixture'}];
 await start(false);browser=await chromium.launch({channel:'msedge',headless:true});
 page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(25000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
 await page.goto(base+'/');
 await check('C01 confirmed worker-offline state with a real queued import',async()=>{
   await expect(page.locator('.home-footer')).toContainText('图像引擎离线');
   await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});
   await expect(d).toContainText('解码需等待引擎启动');await d.getByLabel('项目名称',{exact:true}).fill('连接恢复验证');await d.locator('input[type=file]').setInputFiles(fixture);
   const waiting=page.waitForResponse(r=>/\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
   await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());imported=(await response.json()).data;
   await d.getByRole('button',{name:'完成',exact:true}).click();await showTasks();await expect(tasks()).toContainText('图像引擎离线');
   const health=await read('/system/health');assert.equal(health.workerOnline,false);await screenshot('worker-offline');return {imported,health};
 });
 await check('C02 old offline health cannot replace a newer real online result',async()=>{
   const gate=await hold('/system/health');await refresh();await gate.ready;assert.equal(gate.payload().workerOnline,false);
   await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),serviceEnv);
   await until('real worker registration',async()=> (await read('/system/health')).workerOnline);
   await expect(page.locator('.engine-indicator')).toContainText('图像引擎在线',{timeout:25000});assert.ok(gate.count()>=2);
   await gate.release();await settled();await expect(page.locator('.engine-indicator')).toContainText('图像引擎在线');await expect(tasks().locator('.info-line')).toHaveCount(0);await gate.remove();
   await screenshot('late-offline-ignored');return {delayed:gate.payload(),requests:gate.count(),accepted:await read('/system/health')};
 });
 await check('C03 manual refresh queries health and actual task completion together',async()=>{
   await until('real INGEST completion',async()=>{const j=await read('/jobs/'+imported.ingestJobIds[0]);assert.ok(!['FAILED','CANCELLED'].includes(j.state));return j.state==='SUCCEEDED';});
   const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/system/health');await refresh();const r=await response;assert.ok(r.ok());const h=(await r.json()).data;assert.equal(h.workerOnline,true);
   await settled();await expect(tasks().locator('.task-top').first()).toContainText('已完成');await expect(tasks().locator('.info-line')).toHaveCount(0);
   photo=await read('/photos/'+imported.photoIds[0]);assert.ok(photo.currentRevisionId);return {health:h,revision:photo.currentRevisionId};
 });
 await check('C04 late failed health transport cannot disconnect a newer success',async()=>{
   const gate=await hold('/system/health','GET',true);await refresh();await gate.ready;
   const newer=await page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/system/health',{timeout:25000});assert.equal((await newer.json()).data.workerOnline,true);
   await gate.release();await settled();await expect(page.locator('.engine-indicator')).toContainText('图像引擎在线');await expect(tasks().locator('.info-line')).toHaveCount(0);await gate.remove();
   return {requests:gate.count(),failedOldResponseIgnored:true};
 });
 await check('C05 unreachable service is explicit and reconnect preserves the edited draft',async()=>{
   await closeTasks();await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});
   const ev=page.getByLabel('曝光数值',{exact:true});await ev.fill('0.35');await ev.press('Tab');await expect(page.locator('.save-status')).toHaveText('未保存');
   await until('persisted draft',async()=>Object.keys(await drafts()).length>0);await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});
   const before=await drafts(), url=page.url();await showTasks();
   const pattern='**/api/v1/system/health', abort=route=>route.abort('failed');await page.route(pattern,abort);await refresh();await settled();
   await expect(tasks()).toContainText('暂时无法确认本机服务连接');await expect(tasks()).not.toContainText('图像引擎离线');await expect(page.locator('.engine-indicator')).toContainText('连接状态待确认');await screenshot('service-unconfirmed');
   await page.unroute(pattern,abort);await refresh();await settled();await expect(tasks().locator('.info-line')).toHaveCount(0);await closeTasks();
   await expect(ev).toHaveValue('0.35');await expect(page.locator('.save-status')).toHaveText('未保存');assert.equal(page.url(),url);assert.deepEqual(await drafts(),before);
   assert.equal((await read('/photos/'+photo.id+'/revisions')).items.length,1);return {draftUnchanged:true,exposure:await ev.inputValue(),revisionCount:1};
 });
 await check('C06 modes retain different layouts and share connection and draft',async()=>{
   const before=await drafts();await expect(page.locator('.editor-page.studio')).toBeVisible();await expect(page.locator('.inspector-panel')).toBeVisible();await screenshot('studio-connected');
   await page.getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.locator('.creative-tools')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);
   await expect(page.locator('.engine-indicator')).toContainText('图像引擎在线');await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible();assert.deepEqual(await drafts(),before);await screenshot('creative-connected');
   assert.equal(hash(fixture),report.inputs[0].sha256);return {draftShared:true,sourceUnchanged:true,distinctLayouts:true};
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
