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
const chromatic = process.argv.includes('--chromatic');
const transparent = process.argv.includes('--transparent');
const seedSupport = process.argv.includes('--seed-support');
const mixedAlpha = process.argv.includes('--mixed-alpha');
assert.ok(!(chromatic && transparent),'Choose one selection fixture kind');
assert.ok(process.argv.slice(3).every(a=>['--chromatic','--transparent','--repair-v2','--seed-support','--mixed-alpha'].includes(a)),'Unknown argument');
const run = path.join(root, '.run', (seedSupport ? 'r43-seed-selection-api-' : transparent ? 'r43-alpha-selection-api-' : chromatic ? 'r43-color-selection-api-' : 'r43-local-selection-api-') + randomUUID());
fs.mkdirSync(run);
const data = path.join(run, 'data'); fs.mkdirSync(data);
const report = {status:'running', startedAt:new Date().toISOString(),runDir:rel(run),
 scope:seedSupport ? 'Full-image and rounded-away-background lasso failures, same worker recovery, frozen revision, PNG and restart' : 'Real local CPU object selection, unchanged API, frozen revision, PNG and restart on a high-resolution small circle', fixtureKind:transparent?'white-object-transparent-background':chromatic?'equal-luminance-colour':'luminance-contrast',
 limits:['Synthetic circle confirms original-pixel geometry, not photographic quality', 'HTTP-only runner; no browser or UI validation claimed', 'No desktop application or visible browser; isolated test data only'],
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
 Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_API_URL:base,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_WORKER_MEMORY_MB:'2048',PYTHONDONTWRITEBYTECODE:'1',PYTHONUNBUFFERED:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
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
async function selection(points) {
 const before=await api('/photos/'+photo.id);
 const ticket=await api('/photos/'+photo.id+'/object-selections',{version:'grabcut-object-v1',points});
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
const fixture=path.join(run,'small-circle.png');
const points=[[2424/4199,1496/2999],[2518/4199,1496/2999],[2518/4199,1590/2999],[2424/4199,1590/2999]];
try {
 py(`import sys,json,cv2,numpy as np
from PIL import Image
r=json.load(sys.stdin)
a=np.empty((3000,4200,4 if r['transparent'] else 3),np.uint8)
if r['transparent']:
 a[:]=(255,255,255,0);cv2.circle(a,(2471,1543),32,(255,255,255,255),-1)
else:
 a[:]=(0,0,255) if r['chromatic'] else (236,236,236);cv2.circle(a,(2471,1543),32,(98,0,0) if r['chromatic'] else (35,76,181),-1)
Image.fromarray(a).save(r['file']);print('{}')`,{file:fixture,chromatic,transparent});
 report.fixture={file:rel(fixture),sha256:hash(fixture),size:[4200,3000],rough:points};
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));port=socket.address().port;await new Promise(r=>socket.close(r));base='http://127.0.0.1:'+port;report.port=port;
 await start(true);
 await check('L01 current selected JAR accepts real local worker and imports isolated high-resolution image',async()=>{
  const tool=(await api('/system/capabilities')).tools.find(t=>t.toolId==='OBJECT_REFINE');assert.equal(tool.availability,'READY');
  project=await api('/projects',{name:'R43 high-resolution local object selection'});
  const form=new FormData();form.append('files',new Blob([fs.readFileSync(fixture)],{type:'image/png'}),'small-circle.png');
  const imported=await api('/projects/'+project.id+'/imports',form);
  photo=await until('ingest',async()=>{const p=await api('/photos/'+imported.photoIds[0]);assert.notEqual(p.importState,'FAILED');return p.importState==='READY'&&p;});
  assert.deepEqual([photo.width,photo.height],[4200,3000]);initial=photo.currentRevision;
  originals=manifest(path.join(data,'originals'));assert.ok(Object.values(originals).includes(report.fixture.sha256));
  return {projectId:project.id,photoId:photo.id,revisionId:initial.id};
 });
 if(seedSupport) await check('S01 absent background returns a business error and preserves history and sources',async()=>{
  const historyBefore=await api('/photos/'+photo.id+'/revisions');
  const photoBefore=await api('/photos/'+photo.id);
  const failed=[];
  // The high-resolution source is resized to1280x914 for a whole-frame solve.
  // The second lasso has a one-pixel source border; after downsampling and
  // rasterization this disappears, leaving no background samples.
  const cases=[
   {name:'whole-image',points:[[0,0],[1,0],[1,1],[0,1]]},
   {name:'background-rounded-away-after-resize',points:[[.0002,.0002],[.9998,.0002],[.9998,.9998],[.0002,.9998]]},
  ];
  for(const item of cases){
   const ticket=await api('/photos/'+photo.id+'/object-selections',{version:'grabcut-object-v1',points:item.points});
   const result=await until(item.name,async()=>{
    const current=await api('/photos/'+photo.id+'/object-selections/'+ticket.jobId);
    return ['FAILED','SUCCEEDED','CANCELLED'].includes(current.state)&&current;
   });
   assert.equal(result.state,'FAILED',JSON.stringify(result));
   assert.equal(result.errorCode,'OBJECT_NOT_FOUND',JSON.stringify(result));
   assert.equal(result.selection,null);
   assert.equal((await api('/system/health')).workerOnline,true);
   failed.push({name:item.name,points:item.points,jobId:result.jobId,state:result.state,errorCode:result.errorCode});
  }
  assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),historyBefore);
  const after=await api('/photos/'+photo.id);
  assert.equal(after.currentRevisionId,photoBefore.currentRevisionId);
  assert.equal(after.version,photoBefore.version);
  assert.deepEqual(manifest(path.join(data,'originals')),originals);
  report.failedSelections=failed;
  return {cases:failed,revisionUnchanged:true,photoVersionUnchanged:true,historyUnchanged:true,managedSourcesUnchanged:true,workerOnline:true};
 });
 await check('L02 real analysis returns original-pixel contour without creating a revision',async()=>{
  refined=await selection(points);assert.equal(refined.selection.sourceSha256,report.fixture.sha256);
  const geometry=py(`import sys,json,numpy as np,cv2
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['file']) as im:a=np.asarray(im)
contour=np.rint(np.array(r['selection']['points'])*[4199,2999]).astype(np.int32)
found=np.zeros((3000,4200),np.uint8);cv2.fillPoly(found,[contour],1);truth=(a[:,:,3]>=128) if r['transparent'] else (a[:,:,0]>0) if r['chromatic'] else (a[:,:,0]<100)
score=float(np.count_nonzero(truth&(found>0))/np.count_nonzero(truth|(found>0)));assert score>=.96,score
print(json.dumps({'iou':score,'contourPoints':len(contour),'areaRatio':r['selection']['areaRatio']}))`,{file:fixture,selection:refined.selection,chromatic,transparent});
  return {jobId:refined.jobId,geometry,selection:refined.selection,revisionUnchanged:true};
 });
 await check('L03 fitted polygon saves through the existing revision protocol and PNG changes only its pixels',async()=>{
  const recipe=structuredClone(initial.recipe);
  recipe.localAdjustments=[{id:'local-object',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:transparent?-.8:.8,
    mask:{kind:'POLYGON',version:1,inverted:false,feather:0,points:refined.selection.points}}];
  photo=await api('/photos/'+photo.id);
  const receipt=await api('/photos/'+photo.id+'/revisions',{parentId:photo.currentRevisionId,recipe,label:'original-pixel local circle'},'POST',{'If-Match':'"'+photo.version+'"'});
  saved=receipt.revision;photo=receipt.photo;assert.equal(photo.currentRevisionId,saved.id);
  assert.deepEqual(saved.recipe.localAdjustments[0].mask.points,refined.selection.points);
  exported=await exportPng(saved,'selected');
  const stats=py(`import sys,json,numpy as np,cv2
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['input']) as im:a=np.asarray(im.convert('RGBA'))
with Image.open(r['output']) as im:b=np.asarray(im.convert('RGBA'));assert im.info.get('icc_profile')
assert a.shape==b.shape==(3000,4200,4)
contour=np.rint(np.array(r['points'])*[4199,2999]).astype(np.int32)
area=np.zeros((3000,4200),np.uint8);cv2.fillPoly(area,[contour],1)
outside=cv2.dilate(area,np.ones((5,5),np.uint8))==0
changed=np.any(a!=b,axis=2)
assert int(changed[outside].sum())==0
assert np.array_equal(a[:,:,3],b[:,:,3])
assert int(changed.sum())>2500
channel=0 if r['chromatic'] else 2
assert (b[1543,2471,channel]<a[1543,2471,channel]) if r['transparent'] else (b[1543,2471,channel]>a[1543,2471,channel])
print(json.dumps({'changedPixels':int(changed.sum()),'outside2pxMarginChanged':int(changed[outside].sum()),'alphaChanged':0,'centerBefore':a[1543,2471].tolist(),'centerAfter':b[1543,2471].tolist()}))`,{input:fixture,output:path.join(root,exported.file),points:refined.selection.points,chromatic,transparent});
  return {revisionId:saved.id,export:exported,pixels:stats};
 });
 await check('L04 restart retains fitted vertices and re-renders the frozen version pixel-exactly',async()=>{
  const history=await api('/photos/'+photo.id+'/revisions');
  for(const handle of [...handles].reverse())await stopHandle(handle);
  await start(true);
  assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),history);
  if(seedSupport) for(const failed of report.failedSelections){
   const retained=await api('/photos/'+photo.id+'/object-selections/'+failed.jobId);
   assert.equal(retained.state,'FAILED');assert.equal(retained.errorCode,'OBJECT_NOT_FOUND');assert.equal(retained.selection,null);
  }
  const reopened=await api('/photos/'+photo.id);assert.equal(reopened.currentRevisionId,saved.id);
  assert.deepEqual(reopened.currentRevision.recipe.localAdjustments[0].mask.points,refined.selection.points);
  const again=await exportPng(saved,'selected-after-restart');
  const identity=py(`import sys,json,hashlib
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['a']) as a,Image.open(r['b']) as b:
 assert a.size==b.size and a.mode==b.mode and a.tobytes()==b.tobytes()
 print(json.dumps({'pixelSha256':hashlib.sha256(a.tobytes()).hexdigest(),'unchanged':True}))`,{a:path.join(root,exported.file),b:path.join(root,again.file)});
  assert.deepEqual(manifest(path.join(data,'originals')),originals);
  return {historyCount:history.items.length,reopenedRevision:reopened.currentRevisionId,export:again,identity,managedSourcesUnchanged:true};
 });
 if(mixedAlpha) await check('S02 mixed-translucent selection remains stable, preserves PNG alpha and replays after restart',async()=>{
  const fixed=path.join(root,'.run/r43-transparent-audit-agent-01/final-01');
  const protocol=JSON.parse(fs.readFileSync(path.join(fixed,'protocol.json'),'utf8'));
  const baselineAudit=JSON.parse(fs.readFileSync(path.join(fixed,'report.json'),'utf8'));
  const cases=[];
  for(const name of ['estimated-alpha','cap254','single-pixel255']){
   const input=path.join(fixed,'originals',name+'.png');
   assert.equal(hash(input),baselineAudit.cases[name].fixtureSha256);
   const form=new FormData();form.append('files',new Blob([fs.readFileSync(input)],{type:'image/png'}),name+'.png');
   const imported=await api('/projects/'+project.id+'/imports',form);
   photo=await until('mixed-alpha import',async()=>{const p=await api('/photos/'+imported.photoIds[0]);assert.notEqual(p.importState,'FAILED');return p.importState==='READY'&&p;});
   const fitted=await selection(protocol.normalizedPoints);
   const recipe=structuredClone(photo.currentRevision.recipe);
   recipe.localAdjustments=[{id:'mixed-alpha-selection',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:-1,
    mask:{kind:'POLYGON',version:1,inverted:false,feather:0,points:fitted.selection.points}}];
   photo=await api('/photos/'+photo.id);
   const receipt=await api('/photos/'+photo.id+'/revisions',{parentId:photo.currentRevisionId,recipe,label:name},'POST',{'If-Match':'"'+photo.version+'"'});
   photo=receipt.photo;
   const exported=await exportPng(receipt.revision,name);
   const stats=py(`import sys,json,numpy as np,cv2
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['input']) as im:a=np.asarray(im.convert('RGBA'))
with Image.open(r['output']) as im:b=np.asarray(im.convert('RGBA'));assert im.info.get('icc_profile')
assert a.shape==b.shape==(480,640,4)
assert np.array_equal(a[...,3],b[...,3])
selected=np.zeros((480,640),np.uint8);cv2.fillPoly(selected,[np.rint(np.array(r['points'])*[639,479]).astype(np.int32)],1)
support=a[...,3]>0
recall=float(np.count_nonzero(support&(selected>0))/np.count_nonzero(support));assert recall>=.95,recall
changed=np.any(a[...,:3]!=b[...,:3],axis=2)
regions={}
for key,box in {'clear':[161,113,179,148],'stem':[218,308,226,336],'right_glass':[415,152,435,178],'outside':[67,118,95,151]}.items():
 x0,y0,x1,y1=box;regions[key]=float(changed[y0:y1,x0:x1].mean())
assert regions['clear']==regions['stem']==1
assert regions['right_glass']==regions['outside']==0
print(json.dumps({'alphaChangedPixels':0,'supportRecall':recall,'regions':regions}))`,{input,output:path.join(root,exported.file),points:fitted.selection.points});
   cases.push({name,input:rel(input),inputSha256:hash(input),photoId:photo.id,revision:receipt.revision,selection:fitted.selection,export:exported,stats,
     history:await api('/photos/'+photo.id+'/revisions')});
  }
  const pair=py(`import sys,json,numpy as np,cv2
from PIL import Image
r=json.load(sys.stdin);masks=[]
for case in r['cases']:
 m=np.zeros((480,640),np.uint8);cv2.fillPoly(m,[np.rint(np.array(case['selection']['points'])*[639,479]).astype(np.int32)],1);masks.append(m>0)
a,b=masks[1:];iou=float(np.count_nonzero(a&b)/np.count_nonzero(a|b));assert iou>=.95,iou
print(json.dumps({'cap254VsSinglePixel255Iou':iou,'changedSelectionPixels':int(np.count_nonzero(a!=b))}))`,{cases});
  const originalsBeforeRestart=manifest(path.join(data,'originals'));
  for(const handle of [...handles].reverse())await stopHandle(handle);
  await start(true);
  for(const entry of cases){
   photo=await api('/photos/'+entry.photoId);assert.equal(photo.currentRevisionId,entry.revision.id);
   assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),entry.history);
   const replay=await exportPng(entry.revision,entry.name+'-reopened');
   const identity=py(`import sys,json,hashlib
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['a']) as a,Image.open(r['b']) as b:
 assert a.size==b.size and a.mode==b.mode and a.tobytes()==b.tobytes()
 print(json.dumps({'pixelSha256':hashlib.sha256(a.tobytes()).hexdigest(),'unchanged':True}))`,{a:path.join(root,entry.export.file),b:path.join(root,replay.file)});
   entry.replay={export:replay,identity};
  }
  assert.deepEqual(manifest(path.join(data,'originals')),originalsBeforeRestart);
  return {cases,pair,managedSourcesUnchanged:true,scope:'Existing photo plus supplied experimental PNG alpha; not physical glass extraction or new independent photography'};
 });
 if(process.argv.includes('--repair-v2')) await check('L05 versioned repair persists, exports and replays old/new methods after restart',async()=>{
  const source=path.join(root,'.run/r43-heal-audit-agent-01/F02-before.png');
  const form=new FormData();form.append('files',new Blob([fs.readFileSync(source)],{type:'image/png'}),'repair-transition.png');
  const imported=await api('/projects/'+project.id+'/imports',form);
  photo=await until('repair ingest',async()=>{const item=await api('/photos/'+imported.photoIds[0]);assert.notEqual(item.importState,'FAILED');return item.importState==='READY'&&item;});
  const baseRecipe=structuredClone(photo.currentRevision.recipe),revisions=[],exports=[];
  const fixtureLayer=JSON.parse(fs.readFileSync(path.join(root,'.run/r43-heal-audit-agent-01/F02-recipe.json'),'utf8'));
  for(const method of ['TEXTURE_V1','BOUNDARY_V1','TEXTURE_V2','BOUNDARY_V2']){
   const recipe=structuredClone(baseRecipe),layer=structuredClone(fixtureLayer);layer.params.method=method;recipe.localAdjustments=[layer];
   const receipt=await api('/photos/'+photo.id+'/revisions',{parentId:photo.currentRevisionId,recipe,label:method},'POST',{'If-Match':'"'+photo.version+'"'});
   photo=receipt.photo;const revision=receipt.revision;assert.equal(revision.recipe.localAdjustments[0].params.method,method);
   revisions.push(revision);exports.push(await exportPng(revision,method));
  }
  const stats=py(`import sys,json,numpy as np
from pathlib import Path
from PIL import Image
sys.path.insert(0,str(Path.cwd()/'worker'))
from studio_worker.imaging import mask_weights
r=json.load(sys.stdin)
with Image.open(r['source']) as im:original=np.asarray(im.convert('RGBA'))
support=mask_weights(r['mask'],161,101,0,101)>0
outputs=[];items=[]
for entry in r['exports']:
 with Image.open(entry['file']) as im:out=np.asarray(im.convert('RGBA'));assert im.info.get('icc_profile')
 assert np.array_equal(out[...,3],original[...,3])
 assert np.array_equal(out[~support],original[~support])
 outputs.append(out)
 items.append({'method':entry['method'],'changedPixels':int(np.any(out!=original,axis=2).sum()),'outsideChanged':0,'alphaChanged':0})
for index,name in [(0,'F02-texture-control.png'),(1,'F02-boundary.png')]:
 with Image.open(Path(r['audit'])/name) as im:expected=np.asarray(im.convert('RGBA'))
 assert np.array_equal(outputs[index],expected),'old version pixels changed'
old_step=abs(int(outputs[1][50,28,0])-int(outputs[1][50,27,0]))
new_step=abs(int(outputs[3][50,28,0])-int(outputs[3][50,27,0]))
assert old_step==14 and new_step<=4,(old_step,new_step)
print(json.dumps({'items':items,'oldBoundaryStep':old_step,'newBoundaryStep':new_step,'oldVersionsPixelExact':True}))`,{source,mask:fixtureLayer.mask,audit:path.join(root,'.run/r43-heal-audit-agent-01'),exports:exports.map((entry,i)=>({file:path.join(root,entry.file),method:revisions[i].recipe.localAdjustments[0].params.method}))});
  const history=await api('/photos/'+photo.id+'/revisions');
  for(const handle of [...handles].reverse())await stopHandle(handle);
  await start(true);
  assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),history);
  const replay=[];
  for(let i=0;i<revisions.length;i++){
   const again=await exportPng(revisions[i],revisions[i].recipe.localAdjustments[0].params.method+'-reopened');
   const identity=py(`import sys,json,hashlib
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['a']) as a,Image.open(r['b']) as b:
 assert a.size==b.size and a.mode==b.mode and a.tobytes()==b.tobytes()
 print(json.dumps({'pixelSha256':hashlib.sha256(a.tobytes()).hexdigest(),'unchanged':True}))`,{a:path.join(root,exports[i].file),b:path.join(root,again.file)});
   replay.push({method:revisions[i].recipe.localAdjustments[0].params.method,revisionId:revisions[i].id,export:again,identity});
  }
  return {photoId:photo.id,historyCount:history.items.length,exports,stats,replay};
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
