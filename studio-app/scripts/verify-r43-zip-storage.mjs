import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {root, python} from './environment.mjs';

assert.ok(process.argv[2], 'Supply a successful isolated full-web build report');
const buildFile = path.resolve(root, process.argv[2]);
const build = JSON.parse(fs.readFileSync(buildFile, 'utf8'));
assert.equal(build.status, 'passed');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rel = file => path.relative(root, file).replaceAll('\\', '/');
const jar = path.resolve(root, build.webJar.path);
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-zip-storage-' + randomUUID());
fs.mkdirSync(run);
const data = path.join(run, 'data'); fs.mkdirSync(data);
const report = {status:'running', startedAt:new Date().toISOString(), runDir:rel(run),
  scope:'Real HTTP import/export, storage-path failure and backend interruption during ZIP generation',
  limits:['Deterministic noise PNG is a storage stress fixture, not photographic or AI quality evidence',
    'Live storage obstruction tests path unavailability, not a physically full disk; zero/mid-write disk-full faults are separate JVM tests',
    'No UI automation in this runner; bundled web UI is checked by the launcher gate',
    'Only isolated data and PID/creation-time verified owned processes are modified; no database writes'],
  build:{report:rel(buildFile), reportSha256:hash(buildFile), jar:rel(jar), jarSha256:hash(jar)}, checks:[], lifecycle:[]};
const save = () => fs.writeFileSync(path.join(run,'report.json'), JSON.stringify(report,null,2)+'\n');
fs.copyFileSync(import.meta.filename,path.join(run,'runner.mjs')); save();
function manifest(directory) {
 if (!fs.existsSync(directory)) return {};
 const result = {};
 for (const entry of fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
  const file = path.join(directory,entry.name); assert.ok(!entry.isSymbolicLink());
  if(entry.isDirectory()) Object.assign(result,manifest(file)); else result[rel(file)] = hash(file);
 }
 return result;
}
const protectedDirs = ['data','backend/target','frontend/dist','frontend/src','worker/studio_worker'];
const before = Object.fromEntries(protectedDirs.map(dir=>[dir,manifest(path.join(root,dir))]));
report.protectedBefore = before;
const handles = []; let generation = 0, backend, nonce, port, base;
function py(code,input) {
 const result = spawnSync(python,['-B','-X','utf8','-c',code],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',TEMP:run,TMP:run}});
 assert.equal(result.status,0,result.stderr||String(result.error)); return JSON.parse(result.stdout);
}
const processCode = `import sys,json,psutil,pathlib
r=json.load(sys.stdin)
if r['op']=='identity':
 p=psutil.Process(r['pid']); assert p.ppid()==r['parent']
 print(json.dumps({'pid':p.pid,'created':p.create_time()}))
elif r['op']=='owner':
 print(json.dumps(sorted(set(c.pid for c in psutil.net_connections(kind='tcp') if c.status=='LISTEN' and c.laddr.port==r['port']))))
else:
 i=r['identity']
 try:
  p=psutil.Process(i['pid']); assert abs(p.create_time()-i['created'])<0.001
  if r['op']=='freeze':
   p.suspend()
   f=pathlib.Path(r['file']); data=f.read_bytes()
   print(json.dumps({'pid':p.pid,'suspended':True,'bytes':len(data),'completeEocd':data[-22:-18]==b'PK\\x05\\x06'}))
  else:
   children=p.children(recursive=True); processes=children+[p]; identities=[(q,q.create_time()) for q in processes]
   for q,created in reversed(identities):
    try:
     if q.create_time()==created:q.kill()
    except psutil.NoSuchProcess:pass
   gone,alive=psutil.wait_procs(processes,timeout=8); assert not alive
   print(json.dumps({'stopped':[q.pid for q in processes],'remaining':[]}))
 except psutil.NoSuchProcess:print(json.dumps({'stopped':[],'remaining':[]}))
`;
async function until(label,action,timeout=90000,interval=100) {
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const value=await action();if(value)return value;await delay(interval);}
 throw new Error('Timed out: '+label);
}
async function api(route,body,method=body?'POST':'GET') {
 const form = body instanceof FormData;
 const response = await fetch(base+'/api/v1'+route,{method,headers:{...(body?{'X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID()}:{}),...(!form&&body?{'Content-Type':'application/json'}:{})},body:form?body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 const result=await response.json(); assert.ok(response.ok,route+': '+JSON.stringify(result)); return result.data;
}
async function launch(role,command,args,cwd,env) {
 const fd=fs.openSync(path.join(run,role+'-'+generation+'.log'),'wx');
 const child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore',fd,fd]});
 const handle={role,child,fd};handles.push(handle);
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 handle.identity=py(processCode,{op:'identity',pid:child.pid,parent:process.pid});
 report.lifecycle.push({event:'started',role,generation,...handle.identity});save();return handle;
}
async function stopHandle(handle) {
 if(handle.closed)return;
 const result=py(processCode,{op:'stop',identity:handle.identity});
 await until('owned child exit',()=>handle.child.exitCode!==null||handle.child.signalCode!==null,10000);
 fs.closeSync(handle.fd);handle.closed=true;
 report.lifecycle.push({event:'stopped',role:handle.role,...result});save();
}
async function start(withWorker) {
 generation++;
 const temp=path.join(run,'service-'+generation);fs.mkdirSync(temp);
 const env={...process.env};
 for(const key of Object.keys(env))if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(key)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(key))delete env[key];
 Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_API_URL:base,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_WORKER_MEMORY_MB:'2048',PYTHONDONTWRITEBYTECODE:'1',PYTHONUNBUFFERED:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
 backend=await launch('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,'--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
 await until('backend startup',async()=>{assert.equal(backend.child.exitCode,null);try{return (await api('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}},60000);
 assert.deepEqual(py(processCode,{op:'owner',port}),[backend.child.pid]);
 nonce=(await api('/system/bootstrap')).nonce;
 if(withWorker){await launch('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);await until('CPU worker ready',async()=> (await api('/system/health')).workerOnline);}
}
async function check(name,action) {
 report.activeCheck=name;save();
 try {const result=await action();report.checks.push({name,passed:true,result});console.log('passed: '+name);}
 catch(error){report.checks.push({name,passed:false,error:error.stack});throw error;}
 finally{delete report.activeCheck;save();}
}
function owned(file) {
 const absolute=path.resolve(file),relative=path.relative(data,absolute);
 assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
 let cursor=data;for(const part of relative.split(path.sep)){cursor=path.join(cursor,part);if(fs.existsSync(cursor))assert.ok(!fs.lstatSync(cursor).isSymbolicLink());}
 return absolute;
}
const zipDir=path.join(data,'tmp/batch-downloads');
const leftovers=()=>fs.existsSync(zipDir)&&fs.statSync(zipDir).isDirectory()?fs.readdirSync(zipDir).filter(n=>/^[0-9a-f-]{36}\.zip$/.test(n)):[];
let batch, photo, artifact, baselineZip, baselineAssets, pendingRequest;
async function archive(name) {
 const response=await fetch(base+'/api/v1/export-batches/'+batch.id+'/download',{signal:AbortSignal.timeout(60000)});
 assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/zip/);
 const file=path.join(run,name+'.zip');const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.length,Number(response.headers.get('content-length')));fs.writeFileSync(file,bytes,{flag:'wx'});
 const verified=py(`import sys,json,zipfile,hashlib
r=json.load(sys.stdin)
with zipfile.ZipFile(r['file']) as z:
 assert z.testzip() is None
 m=json.loads(z.read('manifest.json'));assert m['batchId']==r['batchId'] and len(m['items'])==1
 i=m['items'][0];assert i['revisionId']==r['revisionId'] and i['state']=='SUCCEEDED'
 b=z.read(i['outputName']);assert hashlib.sha256(b).hexdigest()==i['sha256']==r['imageSha256']
 assert len(b)==i['size'] and len(z.namelist())==2
 print(json.dumps({'entries':z.namelist(),'imageBytes':len(b),'imageSha256':i['sha256']}))`,{file,batchId:batch.id,revisionId:photo.currentRevisionId,imageSha256:artifact.sha256});
 await until('ZIP cleanup',()=>leftovers().length===0,10000);return {file:rel(file),sha256:hash(file),bytes:bytes.length,...verified};
}
try {
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));port=socket.address().port;await new Promise(r=>socket.close(r));base='http://127.0.0.1:'+port;report.port=port;
 await start(true);
 await check('Z01 real CPU export creates a verified full-size stress PNG and baseline ZIP',async()=>{
  const file=path.join(run,'noise-storage-fixture.png');
  py(`import sys,json,numpy as np
from PIL import Image
r=json.load(sys.stdin);a=np.random.default_rng(431203).integers(0,256,(3000,4000,3),dtype=np.uint8)
Image.fromarray(a).save(r['file'],format='PNG',compress_level=1)
print(json.dumps({'dimensions':[4000,3000]}))`,{file});
  const project=await api('/projects',{name:'R43 ZIP storage recovery'});
  const form=new FormData();form.append('files',new Blob([fs.readFileSync(file)],{type:'image/png'}),'noise-storage-fixture.png');
  const imported=await api('/projects/'+project.id+'/imports',form);assert.equal(imported.photoIds.length,1);
  await until('real PNG ingest',async()=>{photo=await api('/photos/'+imported.photoIds[0]);assert.notEqual(photo.importState,'FAILED');return photo.importState==='READY';});
  batch=await api('/export-batches',{projectId:project.id,items:[{photoId:photo.id,revisionId:photo.currentRevisionId}],options:{format:'PNG'}});
  let job;await until('real PNG export',async()=>{job=await api('/jobs/'+batch.items[0].jobId);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},120000);
  artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact.size>20*1024*1024);
  baselineZip=await archive('baseline');
  baselineAssets=Object.fromEntries(['originals','renders','exports'].map(d=>[d,manifest(path.join(data,d))]));
  for(const handle of handles.filter(h=>h.role==='worker'))await stopHandle(handle);
  return {fixture:{file:rel(file),sha256:hash(file),dimensions:[4000,3000]},photoId:photo.id,revisionId:photo.currentRevisionId,artifact,archive:baselineZip};
 });
 await check('Z02 unavailable ZIP storage returns JSON error before headers and retries exact bytes',async()=>{
  assert.equal(leftovers().length,0);const held=owned(path.join(data,'tmp/batch-downloads-held'));owned(zipDir);assert.ok(!fs.existsSync(held));fs.renameSync(zipDir,held);
  fs.writeFileSync(zipDir,'isolated-directory-obstruction',{flag:'wx'});
  let failure;
  try {const r=await fetch(base+'/api/v1/export-batches/'+batch.id+'/download');const body=await r.json();assert.equal(r.status,500);assert.equal(body.error.code,'STORAGE_ERROR');assert.equal(r.headers.get('content-disposition'),null);assert.ok(!JSON.stringify(body).includes(data));failure={status:r.status,body};}
  finally{assert.equal(fs.readFileSync(zipDir,'utf8'),'isolated-directory-obstruction');fs.unlinkSync(owned(zipDir));fs.renameSync(held,zipDir);}
  const retry=await archive('storage-restored');assert.equal(retry.sha256,baselineZip.sha256);return {failure,retry};
 });
 let interrupted;
 await check('Z03 backend is stopped with an incomplete ZIP on disk before HTTP headers',async()=>{
  let receivedHeaders=false;
  const requestDone=new Promise(resolve=>{
   pendingRequest=http.get(base+'/api/v1/export-batches/'+batch.id+'/download',response=>{receivedHeaders=true;response.resume();response.once('end',()=>resolve({headers:true,status:response.statusCode}));response.once('error',error=>resolve({error:error.code,headers:true}));});
   pendingRequest.once('error',error=>resolve({error:error.code,headers:receivedHeaders}));
  });
  const name=await until('partial ZIP on disk',()=>leftovers().find(n=>fs.statSync(path.join(zipDir,n)).size>131072),10000,5);
  const file=owned(path.join(zipDir,name));
  const frozen=py(processCode,{op:'freeze',identity:backend.identity,file});
  assert.equal(receivedHeaders,false);assert.equal(frozen.suspended,true);assert.equal(frozen.completeEocd,false);assert.ok(frozen.bytes>0&&frozen.bytes<baselineZip.bytes);
  interrupted={file:rel(file),sha256:hash(file),bytes:fs.statSync(file).size,...frozen};
  await stopHandle(backend);const request=await requestDone;assert.equal(request.headers,false);assert.ok(request.error);assert.ok(fs.existsSync(file));
  return {interrupted,request,sourceHashesUnchanged:JSON.stringify(baselineAssets)===JSON.stringify(Object.fromEntries(['originals','renders','exports'].map(d=>[d,manifest(path.join(data,d))])))};
 });
 await check('Z04 startup clears only owned archives and redownloads identical ZIP without a worker',async()=>{
  const unknown=owned(path.join(zipDir,'keep-user-file.txt'));fs.writeFileSync(unknown,'preserve unknown file',{flag:'wx'});
  await start(false);
  assert.ok(!fs.existsSync(path.join(root,interrupted.file)));assert.equal(fs.readFileSync(unknown,'utf8'),'preserve unknown file');assert.equal(leftovers().length,0);
  const after=await api('/export-batches/'+batch.id);assert.equal(after.items[0].jobId,batch.items[0].jobId);assert.equal(after.items[0].state,'SUCCEEDED');
  const job=await api('/jobs/'+batch.items[0].jobId);assert.equal(job.artifacts.length,1);assert.equal(job.artifacts[0].id,artifact.id);
  assert.deepEqual(Object.fromEntries(['originals','renders','exports'].map(d=>[d,manifest(path.join(data,d))])),baselineAssets);
  const recovered=await archive('after-crash');assert.equal(recovered.sha256,baselineZip.sha256);
  return {removedTemporary:interrupted.file,unknownFilePreserved:true,artifactId:artifact.id,jobId:batch.items[0].jobId,recovered};
 });
 report.status='passed';
} catch(error) {report.status='failed';report.error=error.stack;}
finally {
 pendingRequest?.destroy();
 for(const handle of [...handles].reverse())try{await stopHandle(handle);}catch(error){report.status='failed';(report.cleanupErrors??=[]).push(String(error));}
 if(port){report.portReleased=py(processCode,{op:'owner',port}).length===0;if(!report.portReleased)report.status='failed';}
 report.protectedUnchanged=Object.fromEntries(Object.entries(before).map(([dir,files])=>[dir,JSON.stringify(files)===JSON.stringify(manifest(path.join(root,dir)))]));
 if(!Object.values(report.protectedUnchanged).every(Boolean))report.status='failed';
 report.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,passed:report.checks.filter(c=>c.passed).length}));
}
process.exitCode=report.status==='passed'?0:1;
