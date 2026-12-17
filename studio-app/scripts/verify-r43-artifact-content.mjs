import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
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
const run = path.join(root, '.run', 'r43-artifact-content-' + randomUUID());
fs.mkdirSync(run);
const data = path.join(run, 'data'); fs.mkdirSync(data);
const report = {status:'running', startedAt:new Date().toISOString(), runDir:rel(run),
  scope:'Real CPU PNG/JPEG/RAW import, preview/export artifact integrity, missing-file regeneration and restart',
  limits:['Existing photographic and RAW fixtures are reused for transport integrity, not new image-quality acceptance',
    'No UI automation, desktop application or visible browser',
    'Faults modify only explicitly identified artifacts inside this isolated run; no direct database writes',
    'Validation is before response headers; concurrent external edits after verification are outside this check'],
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
function imageIdentity(file) {
 return py(`import sys,json,hashlib,io
from PIL import Image,ImageCms
r=json.load(sys.stdin)
with Image.open(r['file']) as image:
 image.load()
 icc=image.info.get('icc_profile')
 assert icc, 'Regenerated preview must carry an ICC profile'
 profile=ImageCms.ImageCmsProfile(io.BytesIO(icc))
 # Independent jobs create the same sRGB profile with a different creation timestamp.
 # Preserve every other profile byte when comparing the color interpretation.
 stable_icc=icc[:24]+bytes(12)+icc[36:]
 print(json.dumps({'size':list(image.size),'mode':image.mode,'pixelSha256':hashlib.sha256(image.tobytes()).hexdigest(),'profileDescription':ImageCms.getProfileDescription(profile).strip(),'profileSha256ExceptCreationTime':hashlib.sha256(stable_icc).hexdigest()}))
`,{file});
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

const fixtures=[];const originals=[];const artifacts=[];let project;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function completed(jobId) {
 let job;await until('real worker task '+jobId,async()=>{job=await api('/jobs/'+jobId);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},150000,150);return job;
}
function artifactFile(artifact) {
 const matches=['renders','exports'].flatMap(folder=>Object.keys(manifest(path.join(data,folder)))).filter(p=>path.basename(p).startsWith(artifact.id+'.'));
 assert.equal(matches.length,1,'one isolated artifact file');const file=owned(path.join(root,matches[0]));
 assert.equal(hash(file),artifact.sha256);return file;
}
async function remember(artifact,source,role) {
 const file=artifactFile(artifact);const entry={...artifact,source,role,file:rel(file)};
 artifacts.push(entry);return entry;
}
async function bytesOf(artifact,options={}) {
 const started=performance.now();const response=await fetch(base+artifact.url,{...options,signal:AbortSignal.timeout(60000)});
 const bytes=Buffer.from(await response.arrayBuffer());return {response,bytes,milliseconds:Math.round(performance.now()-started)};
}
async function normal(artifact,full=true) {
 const {response,bytes,milliseconds}=await bytesOf(artifact);
 assert.equal(response.status,200);assert.equal(digest(bytes),artifact.sha256);assert.equal(bytes.length,artifact.size);
 assert.equal(response.headers.get('content-type'),artifact.mime);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.ok(response.headers.get('content-disposition').startsWith(artifact.role==='EXPORT'?'attachment;':'inline;'));
 if(full) {
  const range=await bytesOf(artifact,{headers:{Range:'bytes=2-17'}});assert.equal(range.response.status,206);
  assert.deepEqual(range.bytes,bytes.subarray(2,18));assert.equal(range.response.headers.get('content-range'),'bytes 2-17/'+artifact.size);
  const head=await bytesOf(artifact,{method:'HEAD'});assert.equal(head.response.status,200);assert.equal(head.bytes.length,0);
  assert.equal(Number(head.response.headers.get('content-length')),artifact.size);
 }
 return {id:artifact.id,source:artifact.source,role:artifact.role,bytes:bytes.length,sha256:digest(bytes),milliseconds,rangeAndHead:full};
}
async function rejected(artifact,code,options={}) {
 const {response,bytes}=await bytesOf(artifact,options);assert.equal(response.status,410);
 assert.equal(response.headers.get('content-disposition'),null);assert.match(response.headers.get('content-type'),/application\/json/);
 const body=JSON.parse(bytes.toString('utf8'));assert.equal(body.error.code,code);
 assert.ok(!JSON.stringify(body).includes(data));assert.ok(!JSON.stringify(body).includes(artifact.file));
 return {id:artifact.id,status:response.status,code,downloadHeaderAbsent:true};
}
function protectedAssets() {return Object.fromEntries(['originals','renders','exports'].map(d=>[d,manifest(path.join(data,d))]));}
try {
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));port=socket.address().port;await new Promise(r=>socket.close(r));base='http://127.0.0.1:'+port;report.port=port;
 await start(true);
 await check('A01 real CPU imports PNG, JPEG and an existing Nikon RAW',async()=>{
  const png=path.join(root,'frontend/public/samples/astronaut.png');assert.ok(fs.existsSync(png));
  const jpeg=path.join(run,'astronaut.jpg');
  py(`import sys,json
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['source']) as im:im.convert('RGB').save(r['target'],quality=91)
print(json.dumps({'converted':True}))`,{source:png,target:jpeg});
  const sourceManifest=path.join(root,'.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/manifest.json');
  const raw=JSON.parse(fs.readFileSync(sourceManifest,'utf8')).samples.find(s=>s.id==='nikon-lights');
  const rawFile=path.resolve(root,raw.localPath);assert.equal(hash(rawFile),raw.sha256);
  const inputs=[{file:png,mime:'image/png',label:'PNG'},{file:jpeg,mime:'image/jpeg',label:'JPEG'},{file:rawFile,mime:raw.contentType,label:'RAW'}];
  project=await api('/projects',{name:'R43 image artifact integrity'});
  for(const input of inputs) {
   originals.push({file:rel(input.file),sha256:hash(input.file)});
   const form=new FormData();form.append('files',new Blob([fs.readFileSync(input.file)],{type:input.mime}),path.basename(input.file));
   const imported=await api('/projects/'+project.id+'/imports',form);assert.equal(imported.photoIds.length,1);
   let photo;await until(input.label+' ingest',async()=>{photo=await api('/photos/'+imported.photoIds[0]);assert.notEqual(photo.importState,'FAILED');return photo.importState==='READY';},150000,150);
   assert.equal(photo.metadata.isRaw,input.label==='RAW');
   const fixture={...input,photo};fixtures.push(fixture);
   for(const [id,role] of [[photo.thumbnailArtifactId,'THUMBNAIL'],[photo.previewArtifactId,'PROXY']]) {
    assert.ok(id);const candidates=['renders','exports'].flatMap(folder=>Object.keys(manifest(path.join(data,folder)))).filter(p=>path.basename(p).startsWith(id+'.'));assert.equal(candidates.length,1);
    const file=path.join(root,candidates[0]);const response=await fetch(base+'/api/v1/artifacts/'+id+'/content');assert.equal(response.status,200);
    const bytes=Buffer.from(await response.arrayBuffer());assert.equal(digest(bytes),hash(file));
    await remember({id,url:'/api/v1/artifacts/'+id+'/content',size:bytes.length,sha256:digest(bytes),mime:response.headers.get('content-type')},input.label,role);
   }
  }
  return {sources:originals,rawSourceReceipt:{path:rel(sourceManifest),sha256:hash(sourceManifest)},photos:fixtures.map(f=>({source:f.label,id:f.photo.id,metadata:f.photo.metadata}))};
 });
 await check('A02 real previews and JPEG/PNG exports preserve bytes, MIME, range and HEAD',async()=>{
  for(const fixture of fixtures) {
   const preview=await api('/photos/'+fixture.photo.id+'/previews',{revisionId:fixture.photo.currentRevisionId});
   const previewJob=await completed(preview.jobId);await remember(previewJob.artifacts.find(a=>a.role==='PREVIEW'),fixture.label,'PREVIEW');
   for(const format of ['PNG','JPEG']) {
    const batch=await api('/export-batches',{projectId:project.id,items:[{photoId:fixture.photo.id,revisionId:fixture.photo.currentRevisionId}],options:{format}});
    const job=await completed(batch.items[0].jobId);await remember(job.artifacts.find(a=>a.role==='EXPORT'),fixture.label,'EXPORT');
   }
  }
  const results=[];for(const artifact of artifacts)results.push(await normal(artifact));return results;
 });
 await check('A03 truncated and same-length altered artifacts fail before image headers, then recover exact bytes',async()=>{
  const beforeAssets=protectedAssets(),results=[];
  for(const artifact of artifacts) {
   const file=owned(path.join(root,artifact.file)),original=fs.readFileSync(file);
   try {
    fs.writeFileSync(file,original.subarray(0,Math.floor(original.length/2)));
    const truncated=await rejected(artifact,'ARTIFACT_INTEGRITY_FAILED');
    const changed=Buffer.from(original);changed[changed.length-1]^=1;fs.writeFileSync(file,changed);
    const altered=await rejected(artifact,'ARTIFACT_INTEGRITY_FAILED');
    const range=await rejected(artifact,'ARTIFACT_INTEGRITY_FAILED',{headers:{Range:'bytes=0-7'}});
    assert.equal(hash(file),digest(changed));results.push({source:artifact.source,role:artifact.role,truncated,altered,range});
   } finally {fs.writeFileSync(file,original);assert.equal(hash(file),artifact.sha256);}
   await normal(artifact,false);
  }
  assert.deepEqual(protectedAssets(),beforeAssets);return {results,allArtifactBytesRestored:true};
 });
 await check('A04 missing previews are rejected and regenerated through the real worker',async()=>{
  const results=[];
  for(const fixture of fixtures) {
   const old=artifacts.find(a=>a.source===fixture.label&&a.role==='PREVIEW');const file=owned(path.join(root,old.file));
   const held=path.join(run,old.id+'.held');assert.ok(!fs.existsSync(held));fs.renameSync(file,held);
   let missing;try{missing=await rejected(old,'ARTIFACT_MISSING');}finally{fs.renameSync(held,file);}
   assert.equal(hash(file),old.sha256);await rejected(old,'ARTIFACT_MISSING');old.unavailable=true;
   const preview=await api('/photos/'+fixture.photo.id+'/previews',{revisionId:fixture.photo.currentRevisionId});
   const job=await completed(preview.jobId);const replacement=await remember(job.artifacts.find(a=>a.role==='PREVIEW'),fixture.label,'PREVIEW');
   assert.notEqual(replacement.id,old.id);
   const originalImage=imageIdentity(file),regeneratedImage=imageIdentity(owned(path.join(root,replacement.file)));
   assert.deepEqual(regeneratedImage,originalImage,'Regeneration must preserve decoded pixels and color interpretation');
   await normal(replacement);
   results.push({source:fixture.label,missing,replacement:replacement.id,sha256:replacement.sha256,imageIdentity:regeneratedImage,
    comparison:'Decoded size/mode/pixels and validated ICC bytes excluding creation time; each artifact download matches its own registered SHA256'});
  }
  return results;
 });
 await check('A05 restart preserves original bytes, missing states and regenerated downloads without a worker',async()=>{
  const assetsBefore=protectedAssets();
  for(const handle of [...handles].reverse())await stopHandle(handle);
  await start(false);
  const results=[];
  for(const artifact of artifacts)results.push(artifact.unavailable?await rejected(artifact,'ARTIFACT_MISSING'):await normal(artifact,false));
  assert.deepEqual(protectedAssets(),assetsBefore);
  for(const source of originals)assert.equal(hash(path.join(root,source.file)),source.sha256);
  return {results,registeredFilesUnchanged:true,sourceFixturesUnchanged:true,noWorkerAfterRestart:true};
 });
 report.status='passed';
} catch(error) {report.status='failed';report.error=error.stack;}
finally {
 for(const handle of [...handles].reverse())try{await stopHandle(handle);}catch(error){report.status='failed';(report.cleanupErrors??=[]).push(String(error));}
 if(port){report.portReleased=py(processCode,{op:'owner',port}).length===0;if(!report.portReleased)report.status='failed';}
 report.protectedUnchanged=Object.fromEntries(Object.entries(before).map(([dir,files])=>[dir,JSON.stringify(files)===JSON.stringify(manifest(path.join(root,dir)))]));
 if(!Object.values(report.protectedUnchanged).every(Boolean))report.status='failed';
 report.artifacts=artifacts;report.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,passed:report.checks.filter(c=>c.passed).length}));
}
process.exitCode=report.status==='passed'?0:1;
