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
const run = path.join(root, '.run', 'r44-selection-holes-api-' + randomUUID());
fs.mkdirSync(run);
const data = path.join(run, 'data'); fs.mkdirSync(data);
const report = {status:'running', startedAt:new Date().toISOString(),runDir:rel(run),
 scope:'Real v1/v2 selection, saved inner contours, translated masks, transparent PNG, inversion and restart', fixtureKind:'opaque-colour-ring',
 limits:['Synthetic ring confirms geometry and data flow, not broad photographic quality or alpha matting', 'HTTP-only runner; no browser or UI validation claimed', 'No desktop application or visible browser; isolated test data only'],
 build:{report:rel(buildFile),reportSha256:hash(buildFile),jar:rel(jar),jarSha256:hash(jar)},checks:[],lifecycle:[]};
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
const protectedDirs = ['backend/src','frontend/public','data','backend/target','frontend/dist','frontend/src','worker/studio_worker'];
const before = Object.fromEntries(protectedDirs.map(dir=>[dir,manifest(path.join(root,dir))]));
report.protectedBefore = before;
const handles = []; let generation = 0, launchSequence = 0, backend, nonce, port, base, serviceEnv;
function py(code,input) {
 const result = spawnSync(python,['-B','-X','utf8','-c',code],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',TEMP:run,TMP:run}});
 assert.equal(result.status,0,result.stderr||String(result.error)); return JSON.parse(result.stdout);
}
const processCode = `import sys,json,psutil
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
  children=p.children(recursive=True); processes=children+[p]; identities=[(q,q.create_time()) for q in processes]
  for q,created in reversed(identities):
   try:
    if q.create_time()==created:q.kill()
   except psutil.NoSuchProcess:pass
  gone,alive=psutil.wait_procs(processes,timeout=8); assert not alive
  print(json.dumps({'stopped':[q.pid for q in processes],'remaining':[]}))
 except psutil.NoSuchProcess:print(json.dumps({'stopped':[],'remaining':[]}))
`;
async function until(label,action,timeout=150000,interval=100) {
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const value=await action();if(value)return value;await delay(interval);}
 throw new Error('Timed out: '+label);
}
async function api(route,body,method=body?'POST':'GET',headers={}) {
 const form = body instanceof FormData;
 const response = await fetch(base+'/api/v1'+route,{method,headers:{...(body?{'X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID()}:{}),...(!form&&body?{'Content-Type':'application/json'}:{}),...headers},body:form?body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 const result=await response.json(); assert.ok(response.ok,route+': '+JSON.stringify(result)); return result.data;
}
async function launch(role,command,args,cwd,env) {
 const log=path.join(run,role+'-'+generation+'-'+(++launchSequence)+'.log');
 const fd=fs.openSync(log,'wx');
 const child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore',fd,fd]});
 const handle={role,child,fd};handles.push(handle);
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 handle.identity=py(processCode,{op:'identity',pid:child.pid,parent:process.pid});
 report.lifecycle.push({event:'started',role,generation,log:rel(log),...handle.identity});save();return handle;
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
 Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_API_URL:base,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_WORKER_MEMORY_MB:'2048',PYTHONDONTWRITEBYTECODE:'1',PYTHONUNBUFFERED:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1',JAVA_TOOL_OPTIONS:'-Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8'});
 serviceEnv=env;
 backend=await launch('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,'--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
 await until('backend startup',async()=>{assert.equal(backend.child.exitCode,null);try{return (await api('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}},60000);
 assert.deepEqual(py(processCode,{op:'owner',port}),[backend.child.pid]);
 nonce=(await api('/system/bootstrap')).nonce;
 if(withWorker){await launch('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);await until('CPU worker ready',async()=> (await api('/system/health')).workerOnline);}
}
async function check(name,action) {
 report.activeCheck=name;save();
 const started=performance.now();
 try {const result=await action();report.checks.push({name,passed:true,milliseconds:Math.round(performance.now()-started),result});console.log('passed: '+name);}
 catch(error){report.checks.push({name,passed:false,error:error.stack});throw error;}
 finally{delete report.activeCheck;save();}
}

let project,photo,initial,refined,saved,originals,exported;
async function completed(id) {
 return until('worker '+id,async()=>{
  const job=await api('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));
  return job.state==='SUCCEEDED' && job;
 });
}
async function selection(points, version='grabcut-object-v2') {
 const before=await api('/photos/'+photo.id);
 const ticket=await api('/photos/'+photo.id+'/object-selections',version==='grabcut-object-v2'?{analysisVersion:version,points}:{version,points});
 const result=await until('object selection',async()=>{
  const item=await api('/photos/'+photo.id+'/object-selections/'+ticket.jobId);
  assert.ok(!['FAILED','CANCELLED'].includes(item.state),JSON.stringify(item));return item.state==='SUCCEEDED'&&item;
 });
 assert.equal((await api('/photos/'+photo.id)).currentRevisionId,before.currentRevisionId);
 return result;
}
async function exportPng(revision,label) {
 const batch=await api('/export-batches',{projectId:project.id,items:[{photoId:photo.id,revisionId:revision.id}],options:{format:'PNG',quality:95}});
 const job=await completed(batch.items[0].jobId);assert.deepEqual(job.request.recipe,revision.recipe);
 const artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact);
 const response=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(response.ok);
 const file=path.join(run,label+'.png');fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()),{flag:'wx'});
 assert.equal(hash(file),artifact.sha256);
 return {file:rel(file),sha256:hash(file),artifactId:artifact.id};
}

const fixture=path.join(run,'ring.png');
const points=[[1470/2399,830/1799],[1670/2399,830/1799],[1670/2399,1030/1799],[1470/2399,1030/1799]];
const originalsToReplay=[];
async function saveRecipe(recipe,label) {
 photo=await api('/photos/'+photo.id);
 const receipt=await api('/photos/'+photo.id+'/revisions',{parentId:photo.currentRevisionId,recipe,label},'POST',{'If-Match':'"'+photo.version+'"'});
 photo=receipt.photo;assert.equal(photo.currentRevisionId,receipt.revision.id);
 return receipt.revision;
}
const pixelCode=`import sys,json,hashlib,numpy as np
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['input']) as im:a=np.asarray(im.convert('RGBA'))
with Image.open(r['output']) as im:b=np.asarray(im.convert('RGBA'));assert im.info.get('icc_profile')
assert a.shape==b.shape==(1800,2400,4)
x,y=r.get('center',[1570,930])
if r['mode']=='transparent':
 assert b[y,x,3]==0 and b[y-60,x,3]==255 and b[50,50,3]==0
elif r['mode']=='inverse':
 assert b[y,x,0]>a[y,x,0] and np.array_equal(a[y-60,x],b[y-60,x])
else:
 assert np.array_equal(a[y,x],b[y,x])
 assert b[y-60,x,0]>a[y-60,x,0]
 assert np.array_equal(a[50,50],b[50,50])
 assert np.array_equal(a[...,3],b[...,3])
print(json.dumps({'mode':r['mode'],'holeCenter':b[y,x].tolist(),'ringPixel':b[y-60,x].tolist(),'pixelSha256':hashlib.sha256(b.tobytes()).hexdigest()}))`;
try {
 py(`import sys,json,cv2,numpy as np
from PIL import Image
r=json.load(sys.stdin)
a=np.full((1800,2400,3),136,np.uint8)
cv2.circle(a,(1570,930),80,(35,76,111),-1)
cv2.circle(a,(1570,930),30,(136,136,136),-1)
Image.fromarray(a).save(r['file']);print('{}')`,{file:fixture});
 report.fixture={file:rel(fixture),sha256:hash(fixture),size:[2400,1800],rough:points};
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));port=socket.address().port;await new Promise(r=>socket.close(r));base='http://127.0.0.1:'+port;report.port=port;
 await start(true);
 await check('H01 real web JAR imports a local ring with the CPU worker',async()=>{
  const tool=(await api('/system/capabilities')).tools.find(t=>t.toolId==='OBJECT_REFINE');assert.equal(tool.availability,'READY');
  project=await api('/projects',{name:'R44 selection with inner holes'});
  const form=new FormData();form.append('files',new Blob([fs.readFileSync(fixture)],{type:'image/png'}),'ring.png');
  const imported=await api('/projects/'+project.id+'/imports',form);
  photo=await until('ingest',async()=>{const p=await api('/photos/'+imported.photoIds[0]);assert.notEqual(p.importState,'FAILED');return p.importState==='READY'&&p;});
  assert.deepEqual([photo.width,photo.height],[2400,1800]);initial=photo.currentRevision;
  originals=manifest(path.join(data,'originals'));assert.ok(Object.values(originals).includes(report.fixture.sha256));
  return {photoId:photo.id,revisionId:initial.id};
 });
 await check('H02 v1 keeps its old shape and v2 returns a real interior contour with net area',async()=>{
  const history=await api('/photos/'+photo.id+'/revisions');
  const old=await selection(points,'grabcut-object-v1');assert.equal(old.selection.version,'grabcut-object-v1');
  assert.ok(!Object.hasOwn(old.selection,'holes') || old.selection.holes==null);
  refined=await selection(points);assert.equal(refined.selection.version,'grabcut-object-v2');
  assert.equal(refined.selection.sourceSha256,report.fixture.sha256);assert.equal(refined.selection.holes.length,1);
  assert.ok(refined.selection.areaRatio < old.selection.areaRatio-.0005);
  assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),history);
  const geometry=py(`import sys,json,cv2,numpy as np
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['file']) as im:a=np.asarray(im)
f=np.zeros(a.shape[:2],np.uint8)
for ring,value in [(r['selection']['points'],1)]+[(h,0) for h in r['selection']['holes']]:
 cv2.fillPoly(f,[np.rint(np.array(ring)*[2399,1799]).astype(np.int32)],value)
t=a[...,0]<100
score=float(np.count_nonzero(t&(f>0))/np.count_nonzero(t|(f>0)))
assert score>=.96,score
print(json.dumps({'iou':score,'holeCount':len(r['selection']['holes']),'netAreaRatio':r['selection']['areaRatio']}))`,{file:fixture,selection:refined.selection});
  return {v1:old.selection,v2:refined.selection,geometry,historyUnchanged:true};
 });
 const selectionMask={kind:'POLYGON',version:2,inverted:false,feather:0,points:refined.selection.points,holes:refined.selection.holes};
 await check('H03 saved v2 mask adjusts ring pixels and leaves the hole unchanged',async()=>{
  const recipe=structuredClone(initial.recipe);
  recipe.localAdjustments=[{id:'ring',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:1,mask:selectionMask}];
  saved=await saveRecipe(recipe,'ring preserving hole');assert.deepEqual(saved.recipe.localAdjustments[0].mask,selectionMask);
  exported=await exportPng(saved,'ring-adjusted');originalsToReplay.push({revision:saved,export:exported});
  const pixels=py(pixelCode,{input:fixture,output:path.join(root,exported.file),mode:'adjustment'});
  return {revisionId:saved.id,export:exported,pixels};
 });
 await check('H04 transparent PNG excludes the inner hole',async()=>{
  const recipe=structuredClone(saved.recipe);recipe.localAdjustments[0].exposureEv=0;
  recipe.background={mode:'TRANSPARENT',foregroundMaskId:'ring',backgroundBlobId:null};
  const revision=await saveRecipe(recipe,'ring transparent');const exported=await exportPng(revision,'ring-transparent');
  originalsToReplay.push({revision,export:exported});
  return {revisionId:revision.id,export:exported,pixels:py(pixelCode,{input:fixture,output:path.join(root,exported.file),mode:'transparent'})};
 });
 await check('H05 translated outer and inner rings stay aligned in saved pixels',async()=>{
  const recipe=structuredClone(saved.recipe), mask=recipe.localAdjustments[0].mask;
  const move=ring=>ring.map(([x,y])=>[x-.1,y+.03]);mask.points=move(mask.points);mask.holes=mask.holes.map(move);
  const revision=await saveRecipe(recipe,'translated ring');assert.deepEqual(revision.recipe.localAdjustments[0].mask,mask);
  const exported=await exportPng(revision,'ring-translated');originalsToReplay.push({revision,export:exported});
  return {revisionId:revision.id,export:exported,pixels:py(pixelCode,{input:fixture,output:path.join(root,exported.file),mode:'translated',center:[1330,984]})};
 });
 await check('H06 inversion includes the hole and excludes the ring',async()=>{
  const recipe=structuredClone(saved.recipe);recipe.localAdjustments[0].mask.inverted=true;
  const revision=await saveRecipe(recipe,'inverted ring');const exported=await exportPng(revision,'ring-inverted');
  originalsToReplay.push({revision,export:exported});
  return {revisionId:revision.id,export:exported,pixels:py(pixelCode,{input:fixture,output:path.join(root,exported.file),mode:'inverse'})};
 });
 await check('H07 touching holes are rejected without changing current revision',async()=>{
  const current=await api('/photos/'+photo.id),recipe=structuredClone(saved.recipe);
  const mask=recipe.localAdjustments[0].mask, p=mask.points[0];
  const center=mask.points.reduce((sum,q)=>[sum[0]+q[0]/mask.points.length,sum[1]+q[1]/mask.points.length],[0,0]);
  mask.holes=[[p,[center[0]-.004,center[1]],[center[0]+.004,center[1]]]];
  const response=await fetch(base+'/api/v1/photos/'+photo.id+'/revisions',{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),'If-Match':'"'+current.version+'"'},body:JSON.stringify({parentId:current.currentRevisionId,recipe,label:'invalid touching hole'})});
  const error=await response.json();assert.equal(response.status,400,JSON.stringify(error));
  assert.ok(JSON.stringify(error).includes('孔洞必须严格位于外轮廓内部且不能接触边界'),JSON.stringify(error));
  assert.equal((await api('/photos/'+photo.id)).currentRevisionId,current.currentRevisionId);
  return {status:response.status,error,revisionUnchanged:true};
 });
 await check('H08 restart restores each inner contour and frozen exports remain pixel exact',async()=>{
  const history=await api('/photos/'+photo.id+'/revisions');
  for(const handle of [...handles].reverse())await stopHandle(handle);
  await start(true);assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),history);
  const reopened=await api('/photos/'+photo.id);assert.deepEqual(reopened.currentRevision.recipe.localAdjustments[0].mask,originalsToReplay.at(-1).revision.recipe.localAdjustments[0].mask);
  const replay=[];
  for(let i=0;i<originalsToReplay.length;i++){
   const original=originalsToReplay[i], again=await exportPng(original.revision,'reopened-'+i);
   const identity=py(`import sys,json,hashlib
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['a']) as a,Image.open(r['b']) as b:
 assert a.size==b.size and a.mode==b.mode and a.tobytes()==b.tobytes()
 print(json.dumps({'pixelSha256':hashlib.sha256(a.tobytes()).hexdigest(),'unchanged':True}))`,{a:path.join(root,original.export.file),b:path.join(root,again.file)});
   replay.push({revisionId:original.revision.id,export:again,identity});
  }
  assert.deepEqual(manifest(path.join(data,'originals')),originals);
  return {historyCount:history.items.length,replay,managedSourcesUnchanged:true};
 });
 report.status='passed';
} catch(error){report.status='failed';report.error=error.stack;console.error(error.stack);}
finally {
 for(const handle of [...handles].reverse())try{await stopHandle(handle);}catch(error){report.status='failed';(report.cleanupErrors??=[]).push(String(error));}
 if(port){report.portReleased=py(processCode,{op:'owner',port}).length===0;if(!report.portReleased)report.status='failed';}
 report.protectedUnchanged=Object.fromEntries(Object.entries(before).map(([dir,files])=>[dir,JSON.stringify(files)===JSON.stringify(manifest(path.join(root,dir)))]));
 if(!Object.values(report.protectedUnchanged).every(Boolean))report.status='failed';
 report.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,passed:report.checks.filter(c=>c.passed).length}));
}
process.exitCode=report.status==='passed'?0:1;
