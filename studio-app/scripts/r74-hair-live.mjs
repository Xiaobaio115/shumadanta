import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

const rel = p => path.relative(root,p).replaceAll('\\','/');
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const json = p => JSON.parse(fs.readFileSync(p,'utf8'));
const buildReport = path.join(root,'.run/r43-reliability-3636777f-7e6d-46ea-b44d-40ae85f4c8c5/report.json');
const receiptHash = 'f26113e37b6608488bdb3342cd315318302dfb809e775ce6d4189bcce4d5e788';
const jarHash = '2b448211293c3f2769567905453a57eb976750b865c0640e581cf9fcf9a84d75';
assert.equal(hash(buildReport),receiptHash);
const build = json(buildReport);
assert.equal(build.status,'passed');
assert.equal(build.runDir,rel(path.dirname(buildReport)));
const jar = path.join(path.dirname(buildReport),'build/studio-backend-0.1.0.jar');
assert.equal(build.webJar.path,rel(jar));assert.equal(build.webJar.sha256,jarHash);
function verifyBuild() {
  assert.equal(hash(buildReport),receiptHash);assert.equal(hash(jar),jarHash);
  return {report:rel(buildReport),sha256:receiptHash,jar:rel(jar),jarSha256:jarHash};
}
const hair = path.join(root,'verification/r74-hair');
const offlineFile = path.join(hair,'report.json');
const offlineHash = 'fd424b366cbc2c23b4905b12da3955a312130c29833736eac9843123c2bcacf9';
assert.equal(hash(offlineFile),offlineHash);
const offline = json(offlineFile);
const original = path.join(root,offline.source), recipeFile = path.join(hair,'repaired-recipe.json');
const reference = path.join(root,offline.output,'repaired.png');
const protocol = path.join(root,'verification/r43-hair-guides/protocol.json');
const checker = path.join(root,'scripts/r74-hair-live-pixels.py');
const sourceReceipt = Object.keys(offline.inputSha256).find(p=>p.includes('r59-hair-repair-ui-') && p.endsWith('/report.json'));
const inputs = {[rel(offlineFile)]:offlineHash,[offline.source]:offline.rgbSha256,
  [rel(recipeFile)]:offline.sha256['repaired-recipe.json'],[rel(reference)]:offline.sha256['repaired.png'],
  [rel(protocol)]:offline.inputSha256[sourceReceipt.replace('/report.json','/probe-protocol.json')],
  'worker/models/selfie_multiclass_256x256.tflite':offline.modelSha256,[sourceReceipt]:offline.inputSha256[sourceReceipt]};
function verifyInputs(){ for(const [file,digest] of Object.entries(inputs))assert.equal(hash(path.join(root,file)),digest,file); }
verifyInputs();
const run = path.join(root,'.run','r74-hair-live-'+randomUUID());fs.mkdirSync(run);
const data = path.join(run,'data');fs.mkdirSync(data);
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run,MPLCONFIGDIR:run,PYTHONDONTWRITEBYTECODE:'1'});
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),build:verifyBuild(),inputs,
  scope:'One decoded photograph, one API revision, two PNG exports across a backend and worker restart',
  limits:['No UI drawing or preview','No RAW import','No visual acceptance or generalization'],
  scripts:{},checks:[],lifecycle:[],requests:[],exports:[]};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
const save = (name,value) => fs.writeFileSync(path.join(run,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(rel(run));write();
// Isolated launch, PID ownership checks and shutdown adapted from verify-r74-group-live.mjs.
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true})) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
report.isolation={dataDir:rel(data),browser:false,defaultPointerRead:false,officialDataScanned:false};
const splitWorkerManifest=()=>{
  const all=manifest(path.join(root,'worker/studio_worker'));
  const isCache=p=>p.split('/').includes('__pycache__')||/\.py[co]$/.test(p);
  return {sources:Object.fromEntries(Object.entries(all).filter(([p])=>!isCache(p))),
    bytecode:Object.fromEntries(Object.entries(all).filter(([p])=>isCache(p)))};
};
const workerBefore=splitWorkerManifest();
report.workerSources=workerBefore.sources;report.workerBytecodeBefore=workerBefore.bytecode;
const serviceHandles=[]; let generation=0, base, port;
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
async function start() {
  verifyBuild();
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.awt.headless=true','-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],run,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  nonce=(await read('/system/bootstrap')).nonce;assert.ok(nonce);
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],temp,{...env,PYTHONPATH:path.join(root,'worker')});
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();

}
async function stop() {
  if(!serviceHandles.length)return;
  remember(); const result=processes({op:'stop',known:identities});
  for(const x of serviceHandles) {await until('child exit',()=>x.child.exitCode!==null||x.child.signalCode!==null,10000);fs.closeSync(x.fd);}
  serviceHandles.length=0;
  assert.deepEqual(processes({op:'owner',port}),[],'Isolated listening port released');
  report.lifecycle.push({event:'stopped',generation,at:new Date().toISOString(),...result,portReleased:true});write();
}
async function check(name,fn) {report.activeCheck=name;write();const result=await fn();delete report.activeCheck;report.checks.push({name,passed:true,at:new Date().toISOString(),result});write();console.log('passed: '+name);}
let nonce,projectId,photoId,revisionId,recipe;
async function post(route,body,headers={}) {
  const multipart=body instanceof FormData;
  const response=await fetch(base+'/api/v1'+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),
    headers:{'X-Studio-Nonce':nonce,...(multipart?{}:{'Content-Type':'application/json'}),...headers},
    body:multipart?body:JSON.stringify(body)});
  const result=await response.json();report.requests.push({generation,method:'POST',route,status:response.status});write();
  assert.ok(response.ok&&'data'in result,route+' '+JSON.stringify(result));return result.data;
}
async function done(id,label){
  let job;
  await until('job '+id,async()=>{
    job=await read('/jobs/'+id);
    if(['FAILED','CANCELLED','SUCCEEDED'].includes(job.state)){save(label+'-job',job);assert.equal(job.state,'SUCCEEDED',JSON.stringify(job));return true;}
  },240000);return job;
}
async function readBack(label){
  const photo=await read('/photos/'+photoId);save(label+'-photo',photo);
  assert.equal(photo.currentRevisionId,revisionId);assert.equal(photo.currentRevision.id,revisionId);
  assert.deepEqual(photo.currentRevision.recipe,recipe);
  return {revisionId,version:photo.version,allFieldsEqual:true,strokes:recipe.localAdjustments[0].mask.strokes.length};
}
async function exportPng(label){
  const batch=await post('/export-batches',{projectId,items:[{photoId,revisionId}],options:{format:'PNG',quality:95}},{'Idempotency-Key':randomUUID()});
  save(label+'-batch',batch);assert.equal(batch.items.length,1);
  const [item]=batch.items;assert.equal(item.photoId,photoId);assert.equal(item.revisionId,revisionId);
  const job=await done(item.jobId,label), artifact=job.artifacts.find(a=>a.role==='EXPORT');
  assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content',{redirect:'error',signal:AbortSignal.timeout(90000)});
  assert.ok(fetched.ok);const file=path.join(run,label+'.png');
  fs.writeFileSync(file,Buffer.from(await fetched.arrayBuffer()),{flag:'wx'});assert.equal(hash(file),artifact.sha256);
  const result={generation,file:rel(file),sha256:hash(file),batchId:batch.id,jobId:item.jobId,state:job.state,artifactId:artifact.id,revisionId};
  report.exports.push(result);return result;
}
try {
  for(const file of [import.meta.filename,checker]){fs.copyFileSync(file,path.join(run,path.basename(file)));report.scripts[rel(file)]=hash(file);}
  assert.deepEqual(workerBefore.sources,json(path.join(root,sourceReceipt)).workerSources);
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  base='http://127.0.0.1:'+port;report.base=base;
  await check('Import licensed decoded PNG into empty isolated catalog',async()=>{
    await start();projectId=(await post('/projects',{name:'R74 Hair API'})).id;
    const form=new FormData();form.append('files',new Blob([fs.readFileSync(original)],{type:'image/png'}),path.basename(original));
    const imported=await post('/projects/'+projectId+'/imports',form,{'Idempotency-Key':randomUUID()});save('import',imported);
    assert.equal(imported.photoIds.length,1);[photoId]=imported.photoIds;assert.equal(imported.ingestJobIds.length,1);
    await done(imported.ingestJobIds[0],'import');return {projectId,photoId,jobId:imported.ingestJobIds[0]};
  });
  await check('Save one exact 8-stroke revision and read back',async()=>{
    const photo=await read('/photos/'+photoId);assert.equal(photo.importState,'READY');
    recipe=json(recipeFile);const originalId=recipe.source.photoId;assert.notEqual(originalId,photoId);recipe.source.photoId=photoId;
    assert.deepEqual(photo.currentRevision.recipe.source,recipe.source);assert.equal(recipe.localAdjustments[0].mask.strokes.length,8);
    const body={parentId:photo.currentRevisionId,recipe,label:'R74 Hair 8'};save('request',body);
    const saved=await post('/photos/'+photoId+'/revisions',body,{'If-Match':`"${photo.version}"`});save('saved',saved);
    revisionId=saved.revision.id;assert.ok(revisionId);assert.notEqual(revisionId,body.parentId);assert.deepEqual(saved.revision.recipe,recipe);
    return {rebound:'source.photoId',originalId,photoId,parentId:body.parentId,...await readBack('before')};
  });
  await check('Export PNG before restart',()=>exportPng('before'));
  await check('Restart both services and read the saved revision without resubmission',async()=>{
    await stop();await start();return await readBack('after');
  });
  await check('Export saved revision again after restart',async()=>{
    const next=await exportPng('after');assert.notEqual(next.jobId,report.exports[0].jobId);return next;
  });
  await stop();
  await check('Full RGBA and alpha reference disks',async()=>{
    const result=spawnSync(python,['-B','-X','utf8',path.join(run,path.basename(checker)),protocol,reference,...report.exports.map(x=>path.resolve(root,x.file))],{cwd:run,encoding:'utf8',windowsHide:true,timeout:120000});
    assert.equal(result.status,0,result.stderr||String(result.error));const pixels=JSON.parse(result.stdout);save('pixels',pixels);
    assert.equal(pixels.passed,true);return {file:rel(path.join(run,'pixels.json')),sha256:hash(path.join(run,'pixels.json')),comparisons:pixels.comparisons,probes:pixels.summary};
  });
  report.status='passed';
} catch(e){report.status='failed';report.error=e.stack;console.error(e);process.exitCode=1;}
finally {
  try{await stop();verifyBuild();verifyInputs();assert.deepEqual(splitWorkerManifest().sources,workerBefore.sources);
    report.inputAndWorkerHashesUnchanged=true;
  }catch(e){report.status='failed';report.finalCheckError=e.stack;console.error(e);process.exitCode=1;}
  report.finishedAt=new Date().toISOString();write();console.log(report.status,rel(run));
}

