import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {root, python} from './environment.mjs';

const preflightOnly=process.argv.includes('--preflight');
const sourceId=process.argv.find(arg=>arg.startsWith('--source='))?.slice('--source='.length) || 'nikon-lights';
assert.ok(['nikon-lights','canon-m5'].includes(sourceId),'Use an existing licensed RAW source: nikon-lights or canon-m5');
assert.ok(process.argv[2], 'Supply a successful isolated full-web build report');
const buildFile = path.resolve(root, process.argv[2]);
const build = JSON.parse(fs.readFileSync(buildFile, 'utf8'));
assert.equal(build.status, 'passed');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rel = file => path.relative(root, file).replaceAll('\\', '/');
const jar = path.resolve(root, build.webJar.path);
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-raw-recipe-freeze-' + randomUUID());
fs.mkdirSync(run);
const data = path.join(run, 'data'); fs.mkdirSync(data);
const report = {status:'running', preflightOnly, startedAt:new Date().toISOString(), runDir:rel(run),
  sourceId,
  scope:'Existing licensed RAW ('+sourceId+'): crop, brush mask, inline LUT and imported background revision freeze; transparent PNG, white JPEG and restart through real HTTP/CPU worker',
  limits:['Existing licensed RAW fixture is not a new independent image-quality sample',
    'API integration only; no UI automation, desktop app or visible browser',
    'Brush matte is an explicit test selection, not semantic AI or hair-matting acceptance',
    'LUT is submitted as inline recipe data; this is not a new UI .cube parser test',
    'Only external fixture copies are changed; imported managed blobs are checked unchanged',
    'One RAW camera/source per run, current 8-bit sRGB export policy; no wide-gamut/16-bit or all-camera claim'],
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
const protectedDirs = ['backend/src','frontend/public','data','backend/target','frontend/dist','frontend/src','worker/studio_worker'];
const before = Object.fromEntries(protectedDirs.map(dir=>[dir,manifest(path.join(root,dir))]));
report.protectedBefore = before;
const handles = []; let generation = 0, launchSequence = 0, backend, nonce, port, base, serviceEnv;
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
 assert icc, 'Export must carry an ICC profile'
 profile=ImageCms.ImageCmsProfile(io.BytesIO(icc))
 # Independent jobs create the same sRGB profile with a different creation timestamp.
 # Preserve every other profile byte when comparing the color interpretation.
 stable_icc=icc[:24]+bytes(12)+icc[36:]
 print(json.dumps({'size':list(image.size),'mode':image.mode,'pixelSha256':hashlib.sha256(image.tobytes()).hexdigest(),'profileDescription':ImageCms.getProfileDescription(profile).strip(),'profileSha256ExceptCreationTime':hashlib.sha256(stable_icc).hexdigest()}))
`,{file});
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
function owned(file) {
 const absolute=path.resolve(file),relative=path.relative(data,absolute);
 assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
 let cursor=data;for(const part of relative.split(path.sep)){cursor=path.join(cursor,part);if(fs.existsSync(cursor))assert.ok(!fs.lstatSync(cursor).isSymbolicLink());}
 return absolute;
}

const originals=[];const artifacts=[];let project;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function completed(jobId) {
 let job;await until('real worker task '+jobId,async()=>{job=await api('/jobs/'+jobId);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},240000,150);return job;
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

let photo, revisionA, revisionB, transparentRevision, rawReceipt, originalFiles, aBaseline, frozenA, frozenAJpeg, batchB, transparentPng, transparentJpeg;
const versions={}, outputs={};
const resourceColorA=[36,86,176], resourceColorB=[198,64,43];
const backgroundFile=path.join(run,'selected-background.png');
function writeBackground(color) {
 return py(`import sys,json
from PIL import Image
r=json.load(sys.stdin);Image.new('RGB',(800,600),tuple(r['color'])).save(r['file'])
print(json.dumps({'written':True}))`,{file:backgroundFile,color});
}
async function importPhoto(file,mime,name=path.basename(file)) {
 const form=new FormData();form.append('files',new Blob([fs.readFileSync(file)],{type:mime}),name);
 const ticket=await api('/projects/'+project.id+'/imports',form);assert.equal(ticket.photoIds.length,1);
 let result;await until('ingest '+name,async()=>{result=await api('/photos/'+ticket.photoIds[0]);assert.notEqual(result.importState,'FAILED',JSON.stringify(result));return result.importState==='READY';},240000,150);
 return result;
}
async function saveRevision(recipe,label) {
 photo=await api('/photos/'+photo.id);
 const saved=await api('/photos/'+photo.id+'/revisions',{parentId:photo.currentRevisionId,recipe,label},'POST',{'If-Match':'"'+photo.version+'"'});
 photo=saved.photo;assert.equal(photo.currentRevisionId,saved.revision.id);
 versions[label]=saved.revision;
 return saved.revision;
}
function colorRecipe(recipe,amount=0.8) {
 const next=structuredClone(recipe);
 next.advancedColor={version:1,enabled:true,
  curves:Object.fromEntries(['master','red','green','blue'].map(k=>[k,[0,.25,.5,.75,1]])),
  hsl:Object.fromEntries(['red','orange','yellow','green','aqua','blue','purple','magenta'].map(k=>[k,{hue:0,saturation:0,lightness:0}])),
  grading:Object.fromEntries(['shadows','midtones','highlights'].map(k=>[k,{hue:0,saturation:0,luminance:0}])),
  lut:{size:2,title:'Frozen warm LUT fixture',amount,data:[]},vignette:0,grain:0,grainSeed:0};
 for(const blue of [0,1])for(const green of [0,1])for(const red of [0,1])next.advancedColor.lut.data.push([.12+.88*red,.9*green,.75*blue]);
 return next;
}
function recipeA(baseRecipe,blob) {
 const recipe=colorRecipe(baseRecipe);
 recipe.framing={crop:{x:.125,y:.125,width:.75,height:.75},rotateQuarterTurns:1,flipX:true,flipY:false};
 recipe.localAdjustments=[{id:'frozen-mask',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:.65,mask:{kind:'BRUSH',version:1,inverted:false,strokes:[{mode:'ADD',radius:.22,hardness:.65,opacity:1,points:[[.3,.5],[.7,.5]]}]}}];
 recipe.background={mode:'IMAGE',foregroundMaskId:'frozen-mask',backgroundBlobId:blob,positionX:.5,positionY:.5};
 return recipe;
}
function recipeB(a,blob) {
 const next=structuredClone(a);
 next.framing={crop:{x:.125,y:.25,width:.5,height:.5},rotateQuarterTurns:0,flipX:false,flipY:true};
 next.localAdjustments[0].mask.strokes[0].radius=.12;next.localAdjustments[0].mask.strokes[0].points=[[.3,.4],[.55,.6]];next.localAdjustments[0].exposureEv=-.35;
 next.advancedColor.lut.amount=.35;next.advancedColor.lut.title='B cool LUT fixture';next.advancedColor.lut.data=next.advancedColor.lut.data.map(([r,g,b])=>[r*.7,g,Math.min(1,b+.2)]);
 next.background.backgroundBlobId=blob;
 return next;
}
function recipeTransparent(a) {
 const recipe=structuredClone(a);recipe.background={mode:'TRANSPARENT',foregroundMaskId:'frozen-mask',backgroundBlobId:null};return recipe;
}
function recipeWithoutLut(a) {const recipe=structuredClone(a);recipe.advancedColor.lut=null;return recipe;}
function recipeWithoutLocal(a) {const recipe=structuredClone(a);recipe.localAdjustments[0].exposureEv=0;return recipe;}
function expectedSize(recipe) {
 const width=photo.width,height=photo.height;assert.ok(width>0&&height>0);
 const c=recipe.framing.crop;
 const out=[Math.ceil((c.x+c.width)*width)-Math.floor(c.x*width),Math.ceil((c.y+c.height)*height)-Math.floor(c.y*height)];
 return recipe.framing.rotateQuarterTurns%2?out.reverse():out;
}
async function enqueue(revision,format='PNG') {
 const batch=await api('/export-batches',{projectId:project.id,items:[{photoId:photo.id,revisionId:revision.id}],options:{format,quality:95}});
 assert.equal(batch.items[0].revisionId,revision.id);
 const job=await api('/jobs/'+batch.items[0].jobId);assert.deepEqual(job.request.recipe,revision.recipe);
 const stem=photo.displayName.substring(0,photo.displayName.lastIndexOf('.'));
 assert.equal(batch.items[0].outputName,stem+'-'+photo.id.slice(0,8)+(format==='PNG'?'.png':'.jpg'));
 return batch;
}
function imageStats(file) {
 return py(`import sys,json,numpy as np
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['file']) as im:
 p=np.asarray(im.convert('RGBA'));a=p[:,:,3]
 print(json.dumps({'size':list(im.size),'mode':im.mode,'alphaMin':int(a.min()),'alphaMax':int(a.max()),'transparentPixels':int((a==0).sum()),'opaquePixels':int((a==255).sum()),'partialPixels':int(((a>0)&(a<255)).sum()),'corners':[p[y,x].tolist() for x,y in [(0,0),(im.width-1,0),(0,im.height-1),(im.width-1,im.height-1)]],'exifOrientation':im.getexif().get(274)}))
`,{file});
}
async function finish(batch,label,revision) {
 const job=await completed(batch.items[0].jobId);assert.equal(job.revisionId,revision.id);assert.deepEqual(job.request.recipe,revision.recipe);
 const artifact=await remember(job.artifacts.find(a=>a.role==='EXPORT'),label,'EXPORT');
 const receipt=await normal(artifact);
 const file=path.join(root,artifact.file),identity=imageIdentity(file),stats=imageStats(file);
 assert.deepEqual(identity.size,expectedSize(revision.recipe));assert.match(identity.profileDescription,/sRGB/i);
 assert.ok(stats.exifOrientation===null||stats.exifOrientation===undefined||stats.exifOrientation===1);
 const response=await fetch(base+artifact.url,{method:'HEAD'});
 const disposition=response.headers.get('content-disposition');
 assert.ok(disposition.includes(encodeURIComponent(batch.items[0].outputName)),disposition);
 const result={label,revisionId:revision.id,recipeHash:revision.recipeHash,batchId:batch.id,jobId:job.id,outputName:batch.items[0].outputName,artifactId:artifact.id,file:artifact.file,sha256:artifact.sha256,identity,stats,download:receipt,contentDisposition:disposition};
 outputs[label]=result;return result;
}
async function render(revision,label,format='PNG') {return finish(await enqueue(revision,format),label,revision);}
function comparePixels(a,b) {
 return py(`import sys,json,numpy as np
from PIL import Image
r=json.load(sys.stdin)
with Image.open(r['a']) as ai,Image.open(r['b']) as bi:
 assert ai.size==bi.size
 a=np.asarray(ai.convert('RGBA'));b=np.asarray(bi.convert('RGBA'));d=np.abs(a.astype('int16')-b.astype('int16'))
 print(json.dumps({'changedPixels':int(np.any(d>0,axis=2).sum()),'maxChannelDifference':int(d.max()),'meanAbsoluteDifference':float(d.mean())}))
`,{a:path.join(root,a.file),b:path.join(root,b.file)});
}
async function launchWorker() {
 await launch('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),serviceEnv);
}
function originalManifest() {return manifest(path.join(data,'originals'));}
try {
 if(preflightOnly) {
  report.scope='Recipe schema and existing source/build hash preflight only; HTTP, exports, queue freeze and restart NOT executed';
  await check('P01 shared scenario recipes satisfy the actual Worker validator and preserve independent snapshots',async()=>{
   const baseRecipe=py(`import sys,json
sys.path.insert(0,json.load(sys.stdin)['worker'])
from studio_worker.recipe import DEFAULTS
print(json.dumps(DEFAULTS))`,{worker:path.join(root,'worker')});
   const sourceManifest=path.join(root,'.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/manifest.json');
   const source=JSON.parse(fs.readFileSync(sourceManifest,'utf8')).samples.find(s=>s.id===sourceId);
   assert.equal(hash(path.resolve(root,source.localPath)),source.sha256);
   baseRecipe.source={photoId:'preflight-photo',originalSha256:source.sha256,orientation:1};
   const a=recipeA(baseRecipe,'preflight-bg-a'),snapshot=structuredClone(a);
   const recipes={A:a,B:recipeB(a,'preflight-bg-b'),transparent:recipeTransparent(a),noLut:recipeWithoutLut(a),noLocal:recipeWithoutLocal(a)};
   assert.deepEqual(a,snapshot);
   const validation=py(`import sys,json,hashlib
r=json.load(sys.stdin);sys.path.insert(0,r['worker'])
from studio_worker.recipe import validate_recipe
result={}
for name,recipe in r['recipes'].items():
 validated=validate_recipe(recipe,'preflight-photo',r['sha256'])
 assert validated==recipe
 result[name]={'valid':True,'recipeSha256':hashlib.sha256(json.dumps(recipe,sort_keys=True).encode()).hexdigest()}
print(json.dumps(result))`,{worker:path.join(root,'worker'),recipes,sha256:source.sha256});
   return {validation,recipes,sourceSha256:source.sha256,independentSnapshots:true,noServicesStarted:true,noRenderExecuted:true};
  });
 } else {
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));port=socket.address().port;await new Promise(r=>socket.close(r));base='http://127.0.0.1:'+port;report.port=port;
 await start(true);
 await check('R01 licensed RAW and same-path background imports retain independent immutable sources',async()=>{
  const sourceManifest=path.join(root,'.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/manifest.json');
  const source=JSON.parse(fs.readFileSync(sourceManifest,'utf8')).samples.find(s=>s.id===sourceId);
  assert.ok(source,'Source must have a local license receipt');
  const file=path.resolve(root,source.localPath);assert.equal(hash(file),source.sha256);
  originals.push({file:rel(file),sha256:source.sha256});rawReceipt={...source,manifest:rel(sourceManifest),manifestSha256:hash(sourceManifest)};
  project=await api('/projects',{name:'R43 RAW recipe export freeze'});photo=await importPhoto(file,source.contentType);
  assert.equal(photo.metadata.isRaw,true);assert.ok(photo.width>1600&&photo.height>1600);
  writeBackground(resourceColorA);const aHash=hash(backgroundFile),bgA=await importPhoto(backgroundFile,'image/png','background-A.png');
  writeBackground(resourceColorB);const bHash=hash(backgroundFile),bgB=await importPhoto(backgroundFile,'image/png','background-B.png');assert.notEqual(aHash,bHash);
  const sources=(await api('/projects/'+project.id+'/background-sources')).items;
  const a=sources.find(s=>s.photoId===bgA.id),b=sources.find(s=>s.photoId===bgB.id);assert.ok(a&&b);assert.notEqual(a.blobId,b.blobId);
  report.backgrounds={A:{...a,sha256:aHash,color:resourceColorA},B:{...b,sha256:bHash,color:resourceColorB}};
  originalFiles=originalManifest();assert.ok(Object.values(originalFiles).includes(aHash));assert.ok(Object.values(originalFiles).includes(bHash));assert.ok(Object.values(originalFiles).includes(source.sha256));
  return {rawReceipt,rawPhoto:{id:photo.id,width:photo.width,height:photo.height,metadata:photo.metadata},backgrounds:report.backgrounds,managedOriginals:originalFiles};
 });
 await check('R02 queue frozen A, edit crop mask LUT background into B before any queued work executes',async()=>{
  const recipe=recipeA(photo.currentRevision.recipe,report.backgrounds.A.blobId);
  revisionA=await saveRevision(recipe,'A - crop brush LUT background');aBaseline=await render(revisionA,'A-baseline');
  assert.equal(aBaseline.stats.alphaMin,255);
  for(const c of aBaseline.stats.corners)assert.deepEqual(c,[...resourceColorA,255]);
  const worker=handles.findLast(h=>h.role==='worker'&&!h.closed);assert.ok(worker);await stopHandle(worker);
  frozenA=await enqueue(revisionA);frozenAJpeg=await enqueue(revisionA,'JPEG');
  const next=recipeB(revisionA.recipe,report.backgrounds.B.blobId);
  revisionB=await saveRevision(next,'B - independently edited');batchB=await enqueue(revisionB);
  writeBackground([11,230,55]);assert.notEqual(hash(backgroundFile),report.backgrounds.A.sha256);assert.notEqual(hash(backgroundFile),report.backgrounds.B.sha256);
  for(const batch of [frozenA,frozenAJpeg,batchB])assert.equal((await api('/jobs/'+batch.items[0].jobId)).state,'QUEUED');
  assert.deepEqual(originalManifest(),originalFiles);
  return {A:revisionA,B:revisionB,frozenBatches:[frozenA,frozenAJpeg,batchB],externalBackgroundNowSha256:hash(backgroundFile),queuedBeforeWorker:true,managedSourcesUnchanged:true};
 });
 await check('R03 real CPU exports keep A pixels and imported background while B renders independently',async()=>{
  await launchWorker();
  const a=await finish(frozenA,'A-after-B',revisionA),jpeg=await finish(frozenAJpeg,'A-JPEG-after-B',revisionA),b=await finish(batchB,'B-result',revisionB);
  assert.deepEqual(a.identity,aBaseline.identity);const diff=comparePixels(a,aBaseline);assert.equal(diff.changedPixels,0);
  assert.notEqual(a.identity.pixelSha256,b.identity.pixelSha256);assert.notDeepEqual(a.identity.size,b.identity.size);
  assert.equal(b.stats.alphaMin,255);for(const c of b.stats.corners)assert.deepEqual(c,[...resourceColorB,255]);
  assert.equal(jpeg.stats.mode,'RGB');assert.equal((await api('/photos/'+photo.id)).currentRevisionId,revisionB.id);
  assert.deepEqual(originalManifest(),originalFiles);
  return {a,jpeg,b,oldVersionDiff:diff,managedSourcesUnchanged:true};
 });
 await check('R04 transparent RAW recipe retains brush alpha in PNG and composites JPEG on white',async()=>{
  const recipe=recipeTransparent(revisionA.recipe);
  transparentRevision=await saveRevision(recipe,'T - transparent');transparentPng=await render(transparentRevision,'transparent-PNG');transparentJpeg=await render(transparentRevision,'transparent-JPEG','JPEG');
  const stats=transparentPng.stats;assert.equal(stats.mode,'RGBA');assert.equal(stats.alphaMin,0);assert.equal(stats.alphaMax,255);assert.ok(stats.transparentPixels>10000&&stats.opaquePixels>10000&&stats.partialPixels>10000);
  const composite=py(`import sys,json,numpy as np
from PIL import Image,ImageFilter
r=json.load(sys.stdin)
with Image.open(r['png']) as png,Image.open(r['jpeg']) as jpg:
 p=np.asarray(png.convert('RGBA'));j=np.asarray(jpg.convert('RGB'));a=p[:,:,3:4].astype('float64')/255
 expected=np.rint(p[:,:,:3]*a+255*(1-a)).astype('int16');delta=j.astype('int16')-expected
 # Keep JPEG edge ringing out of the fully transparent interior assertion.
 inside=np.asarray(png.getchannel('A').filter(ImageFilter.MaxFilter(17)))==0
 assert int(inside.sum())>10000
 white=j[inside];rmse=float(np.sqrt(np.mean(delta.astype('float64')**2)))
 assert int(white.min())>=253,(int(white.min()),rmse)
 assert rmse<5,rmse
 print(json.dumps({'transparentInteriorPixels':int(inside.sum()),'minimumWhiteChannel':int(white.min()),'whiteCompositeRmse':rmse,'jpegMode':jpg.mode}))
`,{png:path.join(root,transparentPng.file),jpeg:path.join(root,transparentJpeg.file)});
  return {png:transparentPng,jpeg:transparentJpeg,composite};
 });
 await check('R05 independent control exports prove inline LUT and local masked exposure affect actual RAW pixels',async()=>{
  const noLut=recipeWithoutLut(revisionA.recipe);
  const noLutVersion=await saveRevision(noLut,'control - without LUT'),noLutOutput=await render(noLutVersion,'control-no-LUT');
  const noLocal=recipeWithoutLocal(revisionA.recipe);
  const noLocalVersion=await saveRevision(noLocal,'control - without local exposure'),noLocalOutput=await render(noLocalVersion,'control-no-local');
  const lutDiff=comparePixels(aBaseline,noLutOutput),localDiff=comparePixels(aBaseline,noLocalOutput);
  assert.ok(lutDiff.changedPixels>10000&&lutDiff.meanAbsoluteDifference>.1);assert.ok(localDiff.changedPixels>10000&&localDiff.meanAbsoluteDifference>.1);
  for(const output of [noLutOutput,noLocalOutput])for(const c of output.stats.corners)assert.deepEqual(c,[...resourceColorA,255]);
  return {noLutOutput,noLocalOutput,lutDiff,localDiff};
 });
 await check('R06 restart preserves history resources downloads and re-renders frozen A and transparent version pixel-exactly',async()=>{
  const beforePhoto=await api('/photos/'+photo.id),beforeHistory=await api('/photos/'+photo.id+'/revisions');
  const retained=Object.values(outputs);
  for(const handle of [...handles].reverse())await stopHandle(handle);
  await start(true);
  assert.equal((await api('/photos/'+photo.id)).currentRevisionId,beforePhoto.currentRevisionId);assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),beforeHistory);
  for(const artifact of artifacts)await normal(artifact,false);
  const a=await render(revisionA,'A-after-restart'),transparent=await render(transparentRevision,'transparent-after-restart');
  assert.deepEqual(a.identity,aBaseline.identity);assert.deepEqual(transparent.identity,transparentPng.identity);
  const aDiff=comparePixels(a,aBaseline),transparentDiff=comparePixels(transparent,transparentPng);assert.equal(aDiff.changedPixels,0);assert.equal(transparentDiff.changedPixels,0);
  assert.deepEqual(await api('/photos/'+photo.id+'/revisions'),beforeHistory);assert.equal((await api('/photos/'+photo.id)).currentRevisionId,beforePhoto.currentRevisionId);
  assert.deepEqual(originalManifest(),originalFiles);for(const original of originals)assert.equal(hash(path.join(root,original.file)),original.sha256);
  return {historyCount:beforeHistory.items.length,currentRevisionId:beforePhoto.currentRevisionId,retainedDownloadCount:retained.length,a,transparent,aDiff,transparentDiff,managedSourcesUnchanged:true};
 });
 }
 report.status='passed';
} catch(error) {report.status='failed';report.error=error.stack;console.error(error.stack);}
finally {
 for(const handle of [...handles].reverse())try{await stopHandle(handle);}catch(error){report.status='failed';(report.cleanupErrors??=[]).push(String(error));}
 if(port){report.portReleased=py(processCode,{op:'owner',port}).length===0;if(!report.portReleased)report.status='failed';}
 report.protectedUnchanged=Object.fromEntries(Object.entries(before).map(([dir,files])=>[dir,JSON.stringify(files)===JSON.stringify(manifest(path.join(root,dir)))]));
 if(!Object.values(report.protectedUnchanged).every(Boolean))report.status='failed';
 if(originalFiles){report.managedSourcesUnchanged=JSON.stringify(originalFiles)===JSON.stringify(originalManifest());if(!report.managedSourcesUnchanged)report.status='failed';}
 report.artifacts=artifacts;report.outputs=outputs;report.versions=versions;report.rawSource=rawReceipt;report.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,passed:report.checks.filter(c=>c.passed).length}));
}
process.exitCode=report.status==='passed'?0:1;
