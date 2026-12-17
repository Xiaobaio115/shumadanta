import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-worker-recovery.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-worker-recovery-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real worker cancellation at publication, process crash and lease recovery, stale completion refusal and lost completion receipt',
  limits:['One bundled CC0 coffee sample, INGEST lifecycle only; no portrait/RAW quality or human acceptance claim','Real unmodified CPU Worker and backend; a loopback gateway holds or drops real completion traffic without fabricating responses','Crash is injected after image outputs are staged and before commit, not mid-kernel; only verified test-owned processes are stopped','No database writes or app store injection; SQLite is opened read-only for attempt/publication assertions'],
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

function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
const tasks=()=>page.getByRole('dialog',{name:'任务中心',exact:true});
const newest=()=>tasks().locator('.task-row').first();
async function showTasks(){const home=page.getByRole('button',{name:'任务中心',exact:true});if(await home.count())await home.click();else await page.locator('.status-bar').getByRole('button',{name:/^任务/}).click();await expect(tasks()).toBeVisible();}
async function closeTasks(){await tasks().getByRole('button',{name:'关闭对话框',exact:true}).click();}
async function refresh(){await tasks().getByRole('button',{name:'刷新状态',exact:true}).click();await expect(tasks().getByRole('button',{name:'刷新状态',exact:true})).toBeEnabled();}
async function expectedState(state){await expect(newest().locator('.task-top')).toContainText(state);}
let gateway, gatewayPort, activeGate, worker, workerNumber=0;
const gates=[], sockets=new Set(), completions=[], completionResponses=[], workerRegistrations=[], workerClaims=[], imports=[];
let registeredWorkerId;
function arm(mode){
 assert.ok(['hold','drop-request','lose-receipt'].includes(mode));
 const ready=deferred(),release=deferred(),done=deferred();
 const gate={mode,ready:ready.promise,release:release.resolve,done:done.promise,used:false,seen:ready.resolve,unblock:release.promise,finish:done.resolve};
 gates.push(gate);activeGate=gate;return gate;
}
async function startGateway(){
 gateway=http.createServer(async(req,res)=>{
  try {
   assert.equal(req.method,'POST');assert.ok(req.url.startsWith('/internal/v1/'));
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const body=Buffer.concat(chunks);assert.ok(body.length<2*1024*1024);
   let gate;
   if(req.url.endsWith('/complete')){
    const payload=JSON.parse(body);completions.push({path:req.url,attemptId:payload.attemptId,bodySha256:createHash('sha256').update(body).digest('hex')});
    if(activeGate&&!activeGate.used){gate=activeGate;gate.used=true;gate.path=req.url;gate.body=body;gate.payload=payload;gate.seen();if(gate.mode!=='lose-receipt')await gate.unblock;}
   }
   if(gate?.mode==='drop-request'){res.destroy();gate.finish();return;}
   const upstream=await fetch(base+req.url,{method:'POST',headers:{'Content-Type':'application/json','Authorization':req.headers.authorization},body,signal:AbortSignal.timeout(10000)});
   const bytes=Buffer.from(await upstream.arrayBuffer());
   if(req.url==='/internal/v1/workers/register'&&upstream.ok){registeredWorkerId=JSON.parse(body).workerId;workerRegistrations.push({workerId:registeredWorkerId,status:upstream.status});}
   if(req.url==='/internal/v1/jobs/claim'&&upstream.ok){workerClaims.push({workerId:JSON.parse(body).workerId,jobId:JSON.parse(bytes).data?.job?.id??null});}
   if(req.url.endsWith('/complete'))completionResponses.push({path:req.url,attemptId:JSON.parse(body).attemptId,status:upstream.status,errorCode:JSON.parse(bytes).error?.code??null});
   if(gate){gate.response={status:upstream.status,body:JSON.parse(bytes)};}
   if(gate?.mode==='lose-receipt')res.destroy();else {res.writeHead(upstream.status,{'Content-Type':'application/json','Content-Length':bytes.length});res.end(bytes);}
   gate?.finish();
  }catch(e){report.gatewayError=String(e);res.destroy();activeGate?.finish();}
 });
 gateway.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
 await new Promise((resolve,reject)=>{gateway.once('error',reject);gateway.listen(0,'127.0.0.1',resolve);});
 gatewayPort=gateway.address().port;report.gatewayPort=gatewayPort;
}
async function bootWorker(){
 workerNumber++;const registrationsBefore=workerRegistrations.length;
 worker=await startService('worker-'+workerNumber,python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),{...serviceEnv,STUDIO_API_URL:'http://127.0.0.1:'+gatewayPort});
 await until('actual worker registration',()=>workerRegistrations.length===registrationsBefore+1);return worker;
}
async function crashWorker(reason='worker-crashed-before-publication'){
 remember();const identity=identities.find(i=>i.pid===worker.pid);assert.ok(identity,'Owned worker identity recorded');
 const result=processes({op:'stop',known:[identity]});await until('crashed worker exit',()=>worker.exitCode!==null||worker.signalCode!==null,10000);
 report.lifecycle.push({event:reason,pid:worker.pid,...result,at:new Date().toISOString()});write();return result;
}
function ledger(photoId){
 const code=`import sys,json,sqlite3,pathlib
r=json.load(sys.stdin)
c=sqlite3.connect(pathlib.Path(r['database']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
queries={'photos':('SELECT id,current_revision_id,import_state FROM photo_asset WHERE id=?',(r['photoId'],)), 'revisions':('SELECT id,seq,recipe_hash FROM edit_revision WHERE photo_id=? ORDER BY seq',(r['photoId'],)), 'attempts':('SELECT a.id,a.job_id,a.attempt_no,a.state,a.error_code FROM job_attempt a JOIN job j ON j.id=a.job_id WHERE j.photo_id=? ORDER BY a.started_at,a.attempt_no',(r['photoId'],)), 'artifacts':('SELECT a.id,a.job_id,a.attempt_id,a.role,b.sha256,b.storage_key FROM artifact a JOIN job j ON j.id=a.job_id JOIN file_blob b ON b.id=a.blob_id WHERE j.photo_id=? ORDER BY a.role,a.id',(r['photoId'],))}
print(json.dumps({k:[dict(x) for x in c.execute(sql,args)] for k,(sql,args) in queries.items()}))
c.close()`;
 const result=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify({database:path.join(data,'app.db'),photoId}),timeout:10000});
 assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
async function importPhoto(label){
 await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'导入照片',exact:true});await dialog.getByLabel('项目名称',{exact:true}).fill(label);await dialog.locator('input[type=file]').setInputFiles(fixture);
 const waiting=page.waitForResponse(r=>/\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
 await dialog.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());const receipt=(await response.json()).data;imports.push(receipt);
 await dialog.getByRole('button',{name:'完成',exact:true}).click();await showTasks();return receipt;
}
async function retry(){
 const waiting=page.waitForResponse(r=>/\/jobs\/[^/]+\/retry$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
 await newest().getByRole('button',{name:'重试',exact:true}).click();const response=await waiting;assert.ok(response.ok());return (await response.json()).data;
}
const fixture=path.join(run,'source.png');let original, replacement, crashGate, firstLedger, second, third;
try {
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'bundled CC0 workflow fixture'}];
 await start(false);await startGateway();browser=await chromium.launch({channel:'msedge',headless:true});
 page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
 await check('W01 real queued import has no published image result',async()=>{
  original=await importPhoto('运行中取消与恢复');const job=await read('/jobs/'+original.ingestJobIds[0]);assert.equal(job.state,'QUEUED');
  const before=ledger(original.photoIds[0]);assert.equal(before.revisions.length,0);assert.equal(before.artifacts.length,0);return {job,before};
 });
 await check('W02 UI cancellation refuses a real late completion and worker acknowledges cancellation',async()=>{
  const gate=arm('hold');await bootWorker();await until('real worker completion gate',()=>gate.used);await gate.ready;assert.equal((await read('/jobs/'+original.ingestJobIds[0])).state,'RUNNING');
  const waiting=page.waitForResponse(r=>r.url().endsWith('/jobs/'+original.ingestJobIds[0]+'/cancel')&&r.request().method()==='POST');
  await newest().getByRole('button',{name:'取消任务',exact:true}).click();const response=await waiting;assert.ok(response.ok());const cancelReceipt=(await response.json()).data;assert.equal(cancelReceipt.state,'CANCEL_REQUESTED');
  gate.release();await gate.done;assert.equal(gate.response.status,409);assert.equal(gate.response.body.error.code,'CANCEL_REQUESTED');
  await until('worker cancellation acknowledged',async()=>(await read('/jobs/'+original.ingestJobIds[0])).state==='CANCELLED');
  await refresh();await expectedState('已取消');const after=ledger(original.photoIds[0]);assert.equal(after.revisions.length,0);assert.equal(after.artifacts.length,0);assert.deepEqual(after.attempts.map(a=>a.state),['CANCELLED']);
  await screenshot('running-cancel-acknowledged');return {cancelReceipt,completionStatus:gate.response.status,completionError:gate.response.body.error.code,after};
 });
 await check('W03 crashed worker is recovered by real lease expiry and produces one version',async()=>{
  crashGate=arm('drop-request');replacement=await retry();await until('real crash boundary',()=>crashGate.used);await crashGate.ready;
  const before=ledger(original.photoIds[0]);assert.equal(before.attempts.at(-1).state,'RUNNING');assert.equal(before.revisions.length,0);assert.ok(crashGate.payload.outputs.length>0);
  const stopped=await crashWorker();crashGate.release();await crashGate.done;assert.equal((await read('/jobs/'+replacement.id)).state,'RUNNING');
  const startedAt=Date.now();await bootWorker();
  await until('lease expiry and replacement attempt',async()=>{const j=await read('/jobs/'+replacement.id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';},90000);
  await refresh();await expectedState('已完成');const after=ledger(original.photoIds[0]);
  assert.deepEqual(after.attempts.map(a=>a.state),['CANCELLED','EXPIRED','SUCCEEDED']);assert.equal(after.attempts[1].error_code,'LEASE_EXPIRED');assert.equal(after.revisions.length,1);assert.ok(after.artifacts.length>0);
  assert.ok(after.artifacts.every(a=>a.attempt_id===after.attempts[2].id));assert.notEqual(after.attempts[1].id,after.attempts[2].id);assert.equal((await read('/projects/'+(await read('/photos/'+original.photoIds[0])).projectId+'/photos?limit=100')).items.length,1);
  firstLedger=after;return {before,stopped,recoveredInMs:Date.now()-startedAt,after};
 });
 await check('W04 real obsolete attempt manifest cannot alter committed result',async()=>{
  const response=await fetch(base+crashGate.path,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+serviceEnv.STUDIO_WORKER_TOKEN},body:crashGate.body});
  const body=await response.json();assert.equal(response.status,409);assert.equal(body.error.code,'STALE_ATTEMPT');assert.deepEqual(ledger(original.photoIds[0]),firstLedger);
  return {status:response.status,errorCode:body.error.code,ledgerUnchanged:true};
 });
 await check('W05 loss of the accepted completion receipt retries identical outputs without duplicates',async()=>{
  // Stop the idle worker first so UI import and dialog navigation cannot race the gateway barrier.
  await crashWorker('idle-worker-stopped');second=await importPhoto('完成回执丢失');const gate=arm('lose-receipt');await bootWorker();await until('real worker completion gate',()=>gate.used);await gate.ready;await gate.done;assert.equal(gate.response.status,200);
  await until('identical completion retry accepted',()=>completionResponses.filter(c=>c.attemptId===gate.payload.attemptId&&c.status===200).length===2);
  await until('completed once',async()=>(await read('/jobs/'+second.ingestJobIds[0])).state==='SUCCEEDED');await refresh();await expectedState('已完成');
  const receipts=completions.filter(c=>c.attemptId===gate.payload.attemptId);assert.equal(receipts[0].bodySha256,receipts[1].bodySha256);
  const after=ledger(second.photoIds[0]);assert.equal(after.revisions.length,1);assert.deepEqual(after.attempts.map(a=>a.state),['SUCCEEDED']);assert.equal(new Set(after.artifacts.map(a=>a.role)).size,after.artifacts.length);assert.ok(after.artifacts.length>0);
  return {completionRequests:receipts,completionResponses:completionResponses.filter(c=>c.attemptId===gate.payload.attemptId),after};
 });
 await check('W06 cancellation survives worker death before acknowledgement without retrying',async()=>{
  await crashWorker('idle-worker-stopped');third=await importPhoto('取消后进程中断');const gate=arm('drop-request');await bootWorker();await until('real worker completion gate',()=>gate.used);await gate.ready;
  const waiting=page.waitForResponse(r=>r.url().endsWith('/jobs/'+third.ingestJobIds[0]+'/cancel')&&r.request().method()==='POST');await newest().getByRole('button',{name:'取消任务',exact:true}).click();const receipt=(await (await waiting).json()).data;assert.equal(receipt.state,'CANCEL_REQUESTED');
  await crashWorker();gate.release();await gate.done;await bootWorker();
  await until('cancel recovery',async()=>(await read('/jobs/'+third.ingestJobIds[0])).state==='CANCELLED',90000);await refresh();await expectedState('已取消');
  const after=ledger(third.photoIds[0]);assert.deepEqual(after.attempts.map(a=>a.state),['CANCELLED']);assert.equal(after.attempts[0].error_code,'LEASE_EXPIRED');assert.equal(after.revisions.length,0);assert.equal(after.artifacts.length,0);
  return {receipt,after};
 });
 await check('W07 backend restart preserves publications and cancelled tasks without reprocessing',async()=>{
  const before=imports.map(i=>ledger(i.photoIds[0]));await page.goto('about:blank');await stop();await start(false);await bootWorker();await until('restarted worker has no task to reprocess',()=>workerClaims.some(c=>c.workerId===registeredWorkerId&&c.jobId===null));await page.goto(base+'/');await showTasks();await refresh();
  const after=imports.map(i=>ledger(i.photoIds[0]));assert.deepEqual(after,before);assert.equal(after.reduce((n,x)=>n+x.revisions.length,0),2);
  await expect(tasks().locator('.task-row')).toHaveCount(4);assert.equal(await tasks().locator('.task-top').filter({hasText:'已取消'}).count(),2);assert.equal(await tasks().locator('.task-top').filter({hasText:'已完成'}).count(),2);
  assert.equal(hash(fixture),report.inputs[0].sha256);await screenshot('recovered-task-history');return {before,after,sourceUnchanged:true};
 });
 assert.deepEqual(report.pageErrors,[]);assert.equal(report.gatewayError,undefined);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);for(const gate of gates)gate.release();if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
 for(const gate of gates)gate.release();
 try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
 try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
 if(gateway)try{for(const socket of sockets)socket.destroy();await new Promise(resolve=>gateway.close(resolve));assert.deepEqual(processes({op:'owner',port:gatewayPort}),[]);report.gatewayPortReleased=true;}catch(e){report.status='failed';report.gatewayCleanupError=String(e);}
 report.identities=identities;report.completions=completions;report.completionResponses=completionResponses;report.workerRegistrations=workerRegistrations;report.workerClaims=workerClaims;
 report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
 const workerAfter=splitWorkerManifest();report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);report.workerBytecodeAfter=workerAfter.bytecode;report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
 report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);if(!report.frontendSourcesUnchanged)report.status='failed';
 report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
