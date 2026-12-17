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
import { verifyComputeInterruption } from './r43-export-compute-interruption.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const computeOnly=process.argv[3]==='--compute-interruption';
assert.ok(process.argv.length<=4 && (!process.argv[3]||computeOnly),'Unknown verification option');
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-export-recovery.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', (computeOnly?'r43-export-compute-':'r43-export-recovery-') + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real PNG export cancellation, crash before publication, lease recovery, lost completion receipt and interrupted ZIP download',
  limits:['One bundled CC0 coffee sample, PNG EXPORT and ZIP download lifecycle; no portrait/RAW quality or human acceptance claim','Real unmodified CPU Worker and backend; a loopback gateway holds or drops real completion traffic without fabricating responses','Crash is injected after image outputs are staged and before commit, not mid-kernel; only verified test-owned processes are stopped','No database writes or app store injection; SQLite is opened read-only for attempt/publication assertions','Recomputed PNGs require exact decoded RGBA and ICC/metadata except ICC creation timestamp bytes 24..35; each artifact SHA is verified independently. Repeated downloads of an already published ZIP must be byte-identical'],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],expectedHttpConflicts:[]};
if(computeOnly){
 report.scope='Real EXPORT interruption and cancellation during CPU detail computation, followed by lease recovery';
 report.limits=['One enlarged bundled CC0 coffee stress fixture; not additional real photographs or RAW/portrait quality evidence','Real CPU worker, no computation mocking or database writes; verify DETAIL heartbeat, increasing child CPU, no staged output or completion before interrupt','Only PID and creation-time verified test-owned worker trees may be terminated','Exact RGBA and ICC except creation timestamp across recomputations; not visual quality certification'];
 const module=path.join(root,'scripts/r43-export-compute-interruption.mjs');report.computeModule={file:rel(module),sha256:hash(module)};
 fs.copyFileSync(module,path.join(run,'compute-module.mjs'));
}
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
elif request['op']=='active':
 result={}
 for i in request['known']:
  p=matches(i)
  if p:
   descendants=p.children(recursive=True)
   for q in descendants:
    try:
     if 'studio_worker.child' not in q.cmdline():continue
     for child in [q]+q.children(recursive=True):
      cpu=child.cpu_times();result[child.pid]={**identity(child),'cpuSeconds':cpu.user+cpu.system,'rss':child.memory_info().rss}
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
async function check(name,fn) {
 const startedAt=new Date().toISOString();report.activeCheck=name;write();
 try {const result=await fn();report.checks.push({name,passed:true,startedAt,at:new Date().toISOString(),result});console.log('passed: '+name);}
 catch(e) {report.checks.push({name,passed:false,startedAt,at:new Date().toISOString(),error:e.stack||String(e)});throw e;}
 finally {delete report.activeCheck;write();}
}
async function screenshot(name) {await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}

function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
const tasks=()=>page.getByRole('dialog',{name:'任务中心',exact:true});
const exportPanel=id=>tasks().locator(`.export-batch[data-batch-id="${id}"]`);
const exportItem=id=>exportPanel(id).locator('.batch-item');
async function showTasks(){const home=page.getByRole('button',{name:'任务中心',exact:true});if(await home.count())await home.click();else await page.locator('.status-bar').getByRole('button',{name:/^任务/}).click();await expect(tasks()).toBeVisible();}
async function closeTasks(){await tasks().getByRole('button',{name:'关闭对话框',exact:true}).click();}
async function refresh(){await tasks().getByRole('button',{name:'刷新状态',exact:true}).click();await expect(tasks().getByRole('button',{name:'刷新状态',exact:true})).toBeEnabled();}
async function expectedState(id,state){await expect(exportItem(id)).toHaveCount(1);await expect(exportItem(id).locator('.batch-item-heading')).toContainText(state);}
let gateway, gatewayPort, activeGate, worker, workerNumber=0;
const gates=[], sockets=new Set(), completions=[], completionResponses=[], workerRegistrations=[], workerClaims=[], heartbeats=[], imports=[];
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
   if(req.url.endsWith('/heartbeat')){const p=JSON.parse(body);heartbeats.push({jobId:req.url.split('/')[4],attemptId:p.attemptId,stage:p.stage,progress:p.progress,at:new Date().toISOString()});}
   if(req.url.endsWith('/complete')){
    const payload=JSON.parse(body);completions.push({path:req.url,attemptId:payload.attemptId,bodySha256:createHash('sha256').update(body).digest('hex')});
    if(activeGate&&!activeGate.used&&payload.outputs?.some(output=>output.role==='EXPORT')){gate=activeGate;gate.used=true;gate.path=req.url;gate.body=body;gate.payload=payload;gate.seen();if(gate.mode!=='lose-receipt')await gate.unblock;}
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
function activeChildren(){const identity=identities.find(i=>i.pid===worker.pid);assert.ok(identity);return processes({op:'active',known:[identity]});}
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
async function retry(id,jobId){
 const waiting=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/jobs/'+jobId+'/retry'&&r.request().method()==='POST');
 await exportItem(id).getByRole('button',{name:'重试',exact:true}).click();const response=await waiting;assert.ok(response.ok());return (await response.json()).data;
}

async function image(){
 const img=page.locator('[data-testid="result-image-frame"] img').first();await expect(img).toBeVisible({timeout:90000});
 await until('decoded image',()=>img.evaluate(i=>i.complete&&i.naturalWidth>0));
 await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});
}
async function queueExport(){
 await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
 const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');
 await d.getByRole('button',{name:'开始导出',exact:true}).click();const response=await pending;assert.ok(response.ok());
 const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);assert.equal(batch.items[0].revisionId,revisionId);
 await expect(tasks()).toBeVisible();await expect(exportItem(batch.id)).toHaveCount(1);await expect(exportPanel(batch.id).getByRole('button',{name:'一键下载 ZIP',exact:true})).toBeDisabled();return batch;
}
async function done(id){let job;await until('finished job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},90000);return job;}
const exportArtifacts=entry=>entry.artifacts.filter(a=>a.role==='EXPORT');
const pngComparator=path.join(root,'scripts/verify-r37-png-replay.py');
report.pngComparator={file:rel(pngComparator),sha256:hash(pngComparator)};
function preserveStaged(output,name){
 assert.equal(output.mime,'image/png');
 const file=path.resolve(data,output.tempKey),relative=path.relative(data,file);
 assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'Staged output must stay inside isolated data');
 let cursor=data;for(const part of relative.split(path.sep)){cursor=path.join(cursor,part);assert.ok(!fs.lstatSync(cursor).isSymbolicLink(),'Linked staged output rejected');}
 assert.equal(hash(file),output.sha256);assert.equal(fs.statSync(file).size,output.size);
 const copy=path.join(run,name+'.png');fs.copyFileSync(file,copy,fs.constants.COPYFILE_EXCL);assert.equal(hash(copy),output.sha256);
 return {file:rel(copy),sha256:hash(copy),bytes:output.size};
}
function comparePng(first,second){
 for(const item of [first,second])assert.equal(hash(path.join(root,item.file)),item.sha256);
 const result=spawnSync(python,['-B','-X','utf8',pngComparator,path.join(root,first.file),path.join(root,second.file)],{cwd:root,windowsHide:true,encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr||String(result.error));const compared=JSON.parse(result.stdout);
 assert.equal(compared.passed,true);assert.equal(compared.changedPixels,0);assert.deepEqual(compared.dimensions,sourceDimensions);
 assert.deepEqual(compared.fileSha256,[first.sha256,second.sha256]);return compared;
}
async function content(id,name){
 const job=await done(id);const artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact);assert.equal(artifact.mime,'image/png');
 const r=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(r.ok);const bytes=Buffer.from(await r.arrayBuffer());
 const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});assert.equal(hash(file),artifact.sha256);assert.equal(bytes.length,artifact.size);
 return {file:rel(file),sha256:hash(file),artifactId:artifact.id,bytes:bytes.length};
}
async function refusedArchive(id,code){
 const response=await fetch(base+'/api/v1/export-batches/'+id+'/download');const body=await response.json();
 assert.equal(response.status,409);assert.equal(body.error.code,code);return {status:response.status,code};
}
function downloadTempFiles(){const dir=path.join(data,'tmp/batch-downloads');return fs.existsSync(dir)?fs.readdirSync(dir):[];}
async function archive(id,name){
 const response=await fetch(base+'/api/v1/export-batches/'+id+'/download');assert.ok(response.ok);
 assert.match(response.headers.get('content-type'),/application\/zip/);const bytes=Buffer.from(await response.arrayBuffer());
 assert.equal(bytes.length,Number(response.headers.get('content-length')));const file=path.join(run,name+'.zip');fs.writeFileSync(file,bytes,{flag:'wx'});
 const code=`import sys,json,zipfile,hashlib,io
from PIL import Image
r=json.load(sys.stdin)
with zipfile.ZipFile(r['path']) as z:
 assert z.testzip() is None
 manifest=json.loads(z.read('manifest.json'))
 assert manifest['batchId']==r['batchId']
 assert len(manifest['items'])==1
 item=manifest['items'][0]
 assert item['state']=='SUCCEEDED' and item['revisionId']==r['revisionId']
 assert len(z.namelist())==2 and set(z.namelist())=={'manifest.json',item['outputName']}
 data=z.read(item['outputName'])
 assert hashlib.sha256(data).hexdigest()==r['expectedSha']==item['sha256']
 assert len(data)==item['size']
 with Image.open(io.BytesIO(data)) as im:
  im.load(); dimensions=list(im.size)
  assert im.format=='PNG' and dimensions==r['expectedDimensions']
 print(json.dumps({'members':z.namelist(),'manifest':manifest,'dimensions':dimensions,'imageSha256':hashlib.sha256(data).hexdigest()}))`;
 const result=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify({path:file,batchId:id,revisionId,expectedSha:recoveredContent.sha256,expectedDimensions:sourceDimensions}),timeout:15000});
 assert.equal(result.status,0,result.stderr);await until('temporary ZIP cleanup',()=>downloadTempFiles().length===0,10000);
 return {file:rel(file),sha256:hash(file),bytes:bytes.length,...JSON.parse(result.stdout)};
}
async function interruptedDownload(id){
 return await new Promise((resolve,reject)=>{
  const request=http.get(base+'/api/v1/export-batches/'+id+'/download',response=>{
   if(response.statusCode!==200){response.resume();reject(new Error('Unexpected ZIP status '+response.statusCode));return;}
   const expectedBytes=Number(response.headers['content-length']);let receivedBytes=0;response.on('error',()=>{});
   response.once('data',chunk=>{receivedBytes+=chunk.length;response.destroy();request.destroy();
    try{assert.ok(receivedBytes>0&&receivedBytes<expectedBytes,'Must interrupt an incomplete body');resolve({expectedBytes,receivedBytes,interrupted:true});}catch(e){reject(e);}
   });
  });request.once('error',reject);request.setTimeout(10000,()=>request.destroy(new Error('ZIP request timed out')));
 });
}
const fixture=path.join(run,'source.png');let original,photoId,projectId,revisionId,sourceDimensions,baseline,batch,replacement,crashGate,firstLedger,recoveredContent,lostBatch,stableZip;
try {
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'bundled CC0 workflow fixture'}];
 await start(false);await startGateway();browser=await chromium.launch({channel:'msedge',headless:true});
 page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
 if(computeOnly){
  await verifyComputeInterruption({root,run,data,base,python,page,expect,report,hash,rel,read,until,check,fixture,importPhoto,bootWorker,done,ledger,closeTasks,image,crashWorker,queueExport,refresh,expectedState,exportItem,exportPanel,tasks,retry,content,comparePng,screenshot,activeChildren,heartbeats,completions,exportArtifacts,
    setContext(photo){photoId=photo.id;projectId=photo.projectId;revisionId=photo.currentRevisionId;sourceDimensions=[photo.width,photo.height];}});
 }else{
 await check('E01 real imported photo queues PNG export without publishing unfinished output',async()=>{
  original=await importPhoto('导出中断与恢复');photoId=original.photoIds[0];await bootWorker();await done(original.ingestJobIds[0]);
  const photo=await read('/photos/'+photoId);projectId=photo.projectId;revisionId=photo.currentRevisionId;sourceDimensions=[photo.width,photo.height];assert.ok(sourceDimensions.every(v=>Number.isInteger(v)&&v>0));baseline=ledger(photoId);assert.equal(baseline.revisions.length,1);
  await closeTasks();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();await crashWorker('idle-worker-stopped-before-export');
  batch=await queueExport();const job=await read('/jobs/'+batch.items[0].jobId);assert.equal(job.state,'QUEUED');assert.equal(exportArtifacts(ledger(photoId)).length,0);
  return {photoId,projectId,revisionId,sourceDimensions,batch,pendingDownload:await refusedArchive(batch.id,'BATCH_NOT_READY')};
 });
 await check('E02 cancelled running export refuses late output and offers no ZIP',async()=>{
  const gate=arm('hold');await bootWorker();await until('real EXPORT completion',()=>gate.used);await gate.ready;
  assert.equal((await read('/jobs/'+batch.items[0].jobId)).state,'RUNNING');await refresh();await expectedState(batch.id,'处理中');
  const pending=page.waitForResponse(r=>r.url().endsWith('/jobs/'+batch.items[0].jobId+'/cancel')&&r.request().method()==='POST');
  await exportItem(batch.id).getByRole('button',{name:'取消任务',exact:true}).click();const r=await pending;assert.ok(r.ok());const cancellation=(await r.json()).data;assert.equal(cancellation.state,'CANCEL_REQUESTED');
  gate.release();await gate.done;assert.equal(gate.response.status,409);assert.equal(gate.response.body.error.code,'CANCEL_REQUESTED');
  await until('export cancelled',async()=>(await read('/jobs/'+batch.items[0].jobId)).state==='CANCELLED');await refresh();await expectedState(batch.id,'已取消');await expect(exportPanel(batch.id).getByRole('button',{name:'一键下载 ZIP',exact:true})).toBeDisabled();await expect(exportItem(batch.id).getByRole('link',{name:'下载 PNG',exact:true})).toHaveCount(0);
  const after=ledger(photoId);assert.deepEqual(after.revisions,baseline.revisions);assert.equal(exportArtifacts(after).length,0);
  const noDownload=await refusedArchive(batch.id,'NO_SUCCESSFUL_EXPORTS');await screenshot('export-cancelled');
  return {cancellation,completionStatus:409,completionCode:'CANCEL_REQUESTED',noDownload,after};
 });
 await check('E03 crashed EXPORT worker recovers after actual lease expiry with one published artifact',async()=>{
  crashGate=arm('drop-request');replacement=await retry(batch.id,batch.items[0].jobId);await until('EXPORT crash boundary',()=>crashGate.used);await crashGate.ready;
  const staged=crashGate.payload.outputs;assert.equal(staged.length,1);assert.equal(staged[0].role,'EXPORT');assert.equal(exportArtifacts(ledger(photoId)).length,0);
  const stagedContent=preserveStaged(staged[0],'crash-staged-export');
  const stopped=await crashWorker('export-worker-crashed-before-publication');crashGate.release();await crashGate.done;
  const pendingDownload=await refusedArchive(batch.id,'BATCH_NOT_READY');const startedAt=Date.now();await bootWorker();await done(replacement.id);
  const after=ledger(photoId),attempts=after.attempts.filter(a=>a.job_id===replacement.id);assert.deepEqual(attempts.map(a=>a.state),['EXPIRED','SUCCEEDED']);assert.equal(attempts[0].error_code,'LEASE_EXPIRED');
  assert.deepEqual(after.revisions,baseline.revisions);assert.equal(exportArtifacts(after).length,1);assert.equal(exportArtifacts(after)[0].attempt_id,attempts[1].id);
  recoveredContent=await content(replacement.id,'recovered-export');const pixelComparison=comparePng(stagedContent,recoveredContent);
  const currentBatch=await read('/export-batches/'+batch.id);assert.equal(currentBatch.items[0].jobId,replacement.id);assert.equal(currentBatch.items[0].state,'SUCCEEDED');
  await refresh();await expectedState(batch.id,'已完成');await expect(exportPanel(batch.id).getByRole('button',{name:'一键下载 ZIP',exact:true})).toBeEnabled();await expect(exportItem(batch.id).getByRole('link',{name:'下载 PNG',exact:true})).toHaveCount(1);await screenshot('export-recovered');firstLedger=after;
  return {stopped,pendingDownload,recoveredInMs:Date.now()-startedAt,stagedContent,pixelComparison,content:recoveredContent,after};
 });
 await check('E04 stale export completion cannot overwrite recovered artifact or saved revision',async()=>{
  const response=await fetch(base+crashGate.path,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+serviceEnv.STUDIO_WORKER_TOKEN},body:crashGate.body});
  const body=await response.json();assert.equal(response.status,409);assert.equal(body.error.code,'STALE_ATTEMPT');assert.deepEqual(ledger(photoId),firstLedger);
  return {status:response.status,errorCode:body.error.code,ledgerUnchanged:true};
 });
 await check('E05 accepted EXPORT completion with lost receipt retries without duplicate publication',async()=>{
  await crashWorker('idle-worker-stopped-before-receipt-test');await closeTasks();lostBatch=await queueExport();const gate=arm('lose-receipt');await bootWorker();
  await until('accepted EXPORT completion',()=>gate.used);await gate.ready;await gate.done;assert.equal(gate.response.status,200);
  await until('same EXPORT completion retried',()=>completionResponses.filter(c=>c.attemptId===gate.payload.attemptId&&c.status===200).length===2);await done(lostBatch.items[0].jobId);
  const requests=completions.filter(c=>c.attemptId===gate.payload.attemptId);assert.equal(requests.length,2);assert.equal(requests[0].bodySha256,requests[1].bodySha256);
  const after=ledger(photoId),attempts=after.attempts.filter(a=>a.job_id===lostBatch.items[0].jobId);assert.deepEqual(attempts.map(a=>a.state),['SUCCEEDED']);
  assert.deepEqual(after.revisions,baseline.revisions);assert.equal(exportArtifacts(after).length,2);assert.equal(exportArtifacts(after).filter(a=>a.job_id===lostBatch.items[0].jobId).length,1);
  const replay=await content(lostBatch.items[0].jobId,'receipt-retried-export');const pixelComparison=comparePng(recoveredContent,replay);
  await refresh();await expectedState(lostBatch.id,'已完成');return {requests,responses:completionResponses.filter(c=>c.attemptId===gate.payload.attemptId),replay,pixelComparison,after};
 });
 await check('E06 interrupted ZIP download cleans temporary output and retries byte-identically',async()=>{
  stableZip=await archive(batch.id,'before-interruption');const before=ledger(photoId);const interruption=await interruptedDownload(batch.id);
  await until('interrupted ZIP removed',()=>downloadTempFiles().length===0,10000);const retryZip=await archive(batch.id,'after-interruption');
  assert.equal(retryZip.sha256,stableZip.sha256);assert.deepEqual(ledger(photoId),before);
  return {interruption,beforeArchive:stableZip,retriedArchive:retryZip,temporaryFiles:downloadTempFiles(),ledgerUnchanged:true};
 });
 await check('E07 backend restart preserves export batch and identical downloadable ZIP without reprocessing',async()=>{
  const before=ledger(photoId),savedBatch=await read('/export-batches/'+batch.id);await page.goto('about:blank');await stop();await start(false);await bootWorker();
  await until('idle restarted worker',()=>workerClaims.some(c=>c.workerId===registeredWorkerId&&c.jobId===null));const after=ledger(photoId);assert.deepEqual(after,before);assert.deepEqual(await read('/export-batches/'+batch.id),savedBatch);
  const restoredZip=await archive(batch.id,'after-restart');assert.equal(restoredZip.sha256,stableZip.sha256);assert.equal(hash(fixture),report.inputs[0].sha256);
  await page.goto(base+'/#/creative/'+projectId+'?photoId='+photoId);await image();await showTasks();await refresh();await screenshot('creative-restored-exports');
  return {before,after,restoredZip,sourceUnchanged:true,temporaryFiles:downloadTempFiles()};
 });
 }
 assert.equal(report.checks.length,computeOnly?3:7);assert.ok(report.checks.every(c=>c.passed));assert.deepEqual(report.pageErrors,[]);assert.equal(report.gatewayError,undefined);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);for(const gate of gates)gate.release();if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
 for(const gate of gates)gate.release();
 try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
 try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
 if(gateway)try{for(const socket of sockets)socket.destroy();await new Promise(resolve=>gateway.close(resolve));assert.deepEqual(processes({op:'owner',port:gatewayPort}),[]);report.gatewayPortReleased=true;}catch(e){report.status='failed';report.gatewayCleanupError=String(e);}
 report.identities=identities;report.completions=completions;report.completionResponses=completionResponses;report.workerRegistrations=workerRegistrations;report.workerClaims=workerClaims;report.heartbeats=heartbeats;
 report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
 const workerAfter=splitWorkerManifest();report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);report.workerBytecodeAfter=workerAfter.bytecode;report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
 report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);if(!report.frontendSourcesUnchanged)report.status='failed';
 report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,passed:report.checks.filter(c=>c.passed).length}));
}
process.exitCode=report.status==='passed'?0:1;
