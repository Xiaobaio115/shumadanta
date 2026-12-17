import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Usage: node scripts/verify-r70-skin-live.mjs <frozen successful full-web report.json>
// Prepare-only: importing is not supported. No argument prints usage without writes/services.
// All runtime output stays in .run/r70-skin-live-<uuid>.
// No downloads, .run discovery, desktop, visible browser, build or product writes.
if (process.argv.length!==3 || process.argv[2]==='--help') {
  console.log('Usage: node scripts/verify-r70-skin-live.mjs <frozen full-web report.json>');
  process.exit(process.argv[2]==='--help'?0:2);
}
assert.ok(process.argv[2], 'A successful full-web build report is required');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const REQUIRED_CHECKS = ['frozen-inputs','actual-worker-import','studio-skin','creative-simple','same-jar-restart-recovery','bounded-real-worker-scope','cleanup-and-preservation'];
function local(p) {
  const resolved=path.resolve(root,p), relative=path.relative(root,resolved);
  assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'Path must be inside project: '+p);
  let current=root;
  for(const part of relative.split(path.sep)) {current=path.join(current,part);if(fs.existsSync(current))assert.ok(!fs.lstatSync(current).isSymbolicLink(),'Linked path rejected: '+current);}
  return resolved;
}
const buildReport=local(process.argv[2]), build=JSON.parse(fs.readFileSync(buildReport,'utf8'));
assert.equal(build.status,'passed');assert.equal(build.exitStatus,0);assert.ok(build.totals.tests>0);for(const key of ['failures','errors','skipped'])assert.equal(build.totals[key],0);
for(const flag of ['frontendInputsUnchanged','sourceCopyUnchanged','protectedBuildsUnchanged','officialDataUnchanged'])assert.equal(build[flag],true,flag);
assert.ok(build.webJar?.path&&build.webJar.sha256,'Full-web JAR identity required');
assert.match(build.runDir,/^\.run\/r43-reliability-[a-f0-9-]{36}$/);
assert.equal(rel(buildReport),build.runDir+'/report.json');
assert.equal(build.webJar.path,build.runDir+'/build/studio-backend-0.1.0.jar');
const jar=local(build.webJar.path);assert.equal(hash(jar),build.webJar.sha256);
const run=local('.run/r70-skin-live-'+randomUUID());fs.mkdirSync(run);
console.log('run: '+rel(run));
const data=path.join(run,'data');fs.mkdirSync(data);
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run,PYTHONDONTWRITEBYTECODE:'1'});
fs.copyFileSync(import.meta.filename,path.join(run,'runner.mjs'));
const require=createRequire(path.join(root,'frontend/package.json'));
const browserChildren=[],originalSpawn=childProcess.spawn;
childProcess.spawn=function(command,args,options){const child=originalSpawn.call(this,command,args,{...options,windowsHide:true});browserChildren.push(child);return child;};
const {chromium,expect}=require('@playwright/test');
const tools=['FACE_LANDMARKS','FACE_PROTECTION','SHARED_FACE_PROTECTION'];
const report={schemaVersion:1,requiredChecks:REQUIRED_CHECKS,status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
 scope:'One NASA portrait, two active retouch layers. Compare selected-layer bypass to two independent full Worker PNG exports. Check framing, draft, history, creative mode and restart.',
 limits:['Checks decoded RGBA, not perceived quality or physical monitor calibration.','No production data, downloads or desktop app.'],
 comparisons:[],detailPosts:[],fullRenders:[],preservation:[],
 isolation:{data:rel(data),headless:true,windowsHide:true,noRecursiveRunDiscovery:true},
 build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
 runner:{file:rel(import.meta.filename),sha256:hash(import.meta.filename)},
 checks:[],lifecycle:[],records:[],screenshots:[],pageErrors:[],network:[],modes:[],capabilities:[]};
const write=()=>fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir,accept=()=>true) {
  const absolute=local(dir);assert.ok(!rel(absolute).startsWith('.run/'),'Never recursively enumerate .run');
  const out={};if(!fs.existsSync(absolute))return out;
  function walk(d){for(const f of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    assert.ok(!f.isSymbolicLink(),'Linked input rejected');const p=path.join(d,f.name);
    if(f.isDirectory()){assert.notEqual(f.name,'.run','No recursive .run discovery');walk(p);}else if(accept(rel(p)))out[rel(p)]=hash(p);
  }}walk(absolute);return out;
}
function frontendInputsNow(){
 const out={...manifest('frontend/src'),...manifest('frontend/public')};
 for(const entry of fs.readdirSync(local('frontend'),{withFileTypes:true})){
   assert.ok(!entry.isSymbolicLink(),'Linked frontend input rejected');const name=entry.name,key='frontend/'+name;
   if(entry.isDirectory()&&['config','configs'].includes(name))Object.assign(out,manifest(key));
   else if(entry.isFile()&&/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:pnpm-lock|yarn\.lock|bun\.lockb?)(?:\.yaml)?|index\.html|tsconfig.*\.json|.*\.config\.[^.]+|\.env(?:\..*)?|\.npmrc)$/.test(name))out[key]=hash(local(key));
 }
 return out;
}
const bytecode=p=>p.includes('/__pycache__/')||p.endsWith('.pyc');
const protectedBefore={};

const serviceHandles=[]; let generation=0, browser, page, base, port;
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
   if p.create_time()==created:
    saved=identity(p);p.terminate();stopped.append(saved)
  except psutil.NoSuchProcess:pass
 gone,alive=psutil.wait_procs([p for p,c in targets.values()],timeout=5)
 if alive:raise RuntimeError('Owned processes remain: '+str([p.pid for p in alive]))
 alreadyExited=[i for i in request['known'] if not any(s['pid']==i['pid'] and s['created']==i['created'] for s in stopped) and matches(i) is None]
 print(json.dumps({'stopped':stopped,'alreadyExited':alreadyExited,'remaining':[]}))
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
  assert.equal(hash(jar),report.build.jarSha256,'Same final JAR at every start');
  assert.deepEqual(manifest('worker/studio_worker',p=>!bytecode(p)),report.workerSources,'Same worker at every start');
  for(const [n,h] of Object.entries(report.modelHashes))assert.equal(hash(path.join(root,'worker/models',n)),h,'Same model at every start');
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r70.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  const beforeWorker=await read('/system/capabilities');
  assert.ok(!beforeWorker.tools.some(t=>tools.includes(t.toolId)&&t.availability==='READY'),'No READY before actual Worker');
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
  const ready=await until('actual Worker portrait READY',async()=>{const caps=await read('/system/capabilities');return tools.every(id=>caps.tools.some(t=>t.toolId===id&&t.availability==='READY'))&&caps;});
  report.capabilities.push({generation,beforeWorker,afterActualWorker:ready,identities:structuredClone(identities)});
  report.lifecycle.push({event:'ready',generation,jarSha256:hash(jar),port,backendPid:child.pid,workerOnline:true,workerConfigured:true,at:new Date().toISOString()});write();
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
async function check(name,fn) {try{const result=await fn();report.checks.push({name,passed:true,at:new Date().toISOString(),result});write();console.log('passed: '+name);}catch(e){report.checks.push({name,passed:false,at:new Date().toISOString(),error:String(e)});write();throw e;}}
async function screenshot(name) {const file=path.join(run,'ui-'+name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}


// Scenario helpers and bounded run follow.

async function preflight(){
 await check('frozen-inputs',async()=>{
   for(const d of ['data','backend/target','frontend/dist'])protectedBefore[d]=manifest(d);report.protectedBefore=protectedBefore;
   report.workerSources=manifest('worker/studio_worker',p=>!bytecode(p));report.workerBytecodeBefore=manifest('worker/studio_worker',bytecode);
   report.workerRuntime={python:rel(python),pythonSha256:hash(python),cwd:'worker',module:'studio_worker',bytecodeDisabled:true};
   report.modelHashes=Object.fromEntries(Object.entries(manifest('worker/models')).map(([p,h])=>[p.slice('worker/models/'.length),h]));
   assert.deepEqual(frontendInputsNow(),build.frontendInputs,'Complete frozen frontend inventory');report.sourceInputs={...build.frontendInputs};assert.ok(Object.keys(report.sourceInputs).length>0);
   for(const [p,h] of Object.entries(report.sourceInputs))assert.equal(hash(local(p)),h,'Frontend build/source identity '+p);
   report.buildInputs={...build.inputs};const prefix=build.runDir+'/source/';report.backendSourceBindings=[];
   for(const [p,h] of Object.entries(build.inputs)){
     assert.equal(hash(local(p)),h,'Frozen build input '+p);
     if(p.startsWith(prefix+'backend/src/')&&!p.startsWith(prefix+'backend/src/main/resources/static/')) {const current=p.slice(prefix.length);assert.equal(hash(local(current)),h,'Current backend source '+current);report.sourceInputs[current]=h;report.backendSourceBindings.push({current,frozen:p,sha256:h});}
   }
   assert.ok(report.backendSourceBindings.length>0);report.productInputs={...manifest('frontend/src'),...manifest('backend/src')};
   for(const [p,h] of Object.entries(report.productInputs))assert.equal(report.sourceInputs[p],h,'Every product source is represented by build '+p);
   const manifestFile=local('verification/r10-samples/NHQ202009150002-metadata.json');
   const meta=JSON.parse(fs.readFileSync(manifestFile,'utf8')).collection.items[0];
   assert.equal(meta.data[0].nasa_id,'NHQ202009150002');
   const sample={file:'verification/r10-samples/NHQ202009150002.png',sha256:'1b889e7d4092b4df8332cd53ac636f35b26f3d84611115299f09acf9cf6fb847',
     author:meta.data[0].photographer,title:meta.data[0].title,sourceUrl:meta.href,manifest:rel(manifestFile),manifestSha256:hash(manifestFile)};
   assert.equal(hash(local(sample.file)),sample.sha256);report.sources=[sample];
   const modelNames=Object.keys(report.modelHashes);assert.ok(modelNames.length>0);
   report.workerInputs={...report.workerSources,...manifest('worker/models'),...Object.fromEntries(fs.readdirSync(local('worker')).filter(n=>/^requirements.*\.txt$/.test(n)).map(n=>['worker/'+n,hash(local('worker/'+n))]))};
   return {jarSha256:hash(jar),sourceFiles:Object.keys(report.sourceInputs).length,workerFiles:Object.keys(report.workerSources).length,inputSha256:sample.sha256};
 });

}
let photo,projectId,nonce,phase='setup';
const frame=()=>page.locator('.original-pane:visible [data-testid="mask-image-frame"] > img:visible, .result-pane:visible [data-testid="result-image-frame"] > img:visible').first();
const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),photo.id);
const formal=()=>read('/photos/'+photo.id);
async function loaded(){await expect(frame()).toBeVisible({timeout:120000});await expect.poll(()=>frame().evaluate(i=>i.complete&&i.naturalWidth>0),{timeout:120000}).toBe(true);}
async function terminal(id){return until('Worker job '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},180000);}
function py(code,input){const r=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:run,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:20000});assert.equal(r.status,0,r.stderr||String(r.error));return JSON.parse(r.stdout);}
function attempts(jobId){const result=py(`import sys,json,sqlite3,pathlib
q=json.load(sys.stdin)
c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
print(json.dumps([dict(r) for r in c.execute('SELECT job_id,worker_id,state,attempt_no,started_at,finished_at,metrics_json FROM job_attempt WHERE job_id=?',(q['id'],))]))`,{db:path.join(data,'app.db'),id:jobId});assert.ok(result.some(x=>x.state==='SUCCEEDED'&&x.worker_id.startsWith('cpu-')),'Actual CPU attempt required');return result;}
async function capture(job,label,role='PREVIEW'){
 assert.equal(job.state,'SUCCEEDED');assert.equal(job.photoId,photo.id);assert.deepEqual(job.request.recipe.source,report.initialRecipe.source);const artifact=job.artifacts.find(a=>a.role===role);assert.ok(artifact);
 const response=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content',{signal:AbortSignal.timeout(10000)});assert.equal(response.status,200);
 const file=path.join(run,label+(artifact.mime==='image/png'?'.png':'.jpg'));fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()),{flag:'wx'});assert.equal(hash(file),artifact.sha256);
 const record={label,state:job.state,file:rel(file),sha256:hash(file),artifact,jobId:job.id,photoId:job.photoId,revisionId:job.revisionId,request:job.request,attempts:attempts(job.id),generation};report.records.push(record);write();return record;
}
function pixels(left,right){
 const result=py(`import sys,json,hashlib
import numpy as np
from PIL import Image
paths=json.load(sys.stdin);images=[Image.open(p) for p in paths];arrays=[np.asarray(i.convert('RGBA')) for i in images]
a,b=arrays;assert a.shape==b.shape
icc=[i.info.get('icc_profile',b'') for i in images];diff=np.abs(a.astype('int16')-b.astype('int16'))
print(json.dumps({'decoder':'Pillow RGBA, no resize or tolerance','sizes':[list(i.size) for i in images],'pixelSha256':[hashlib.sha256(x.tobytes()).hexdigest() for x in arrays],'pixelsEqual':bool(np.array_equal(a,b)),'differentPixels':int(np.any(diff!=0,axis=2).sum()),'differentChannels':int((diff!=0).sum()),'maximumChannelDifference':int(diff.max()),'alphaEqual':bool(np.array_equal(a[:,:,3],b[:,:,3])),'alphaExtrema':[[int(x[:,:,3].min()),int(x[:,:,3].max())] for x in arrays],'icc':{'sha256':[hashlib.sha256(x).hexdigest() for x in icc],'lengths':[len(x) for x in icc],'differentByteOffsets':[i for i,(x,y) in enumerate(zip(*icc)) if x!=y],'equalExceptCreationDate':len(icc[0])==len(icc[1]) and icc[0][:24]+icc[0][36:]==icc[1][:24]+icc[1][36:]}}))`,[local(left.file),local(right.file)]);
 return {candidateFile:left.file,appliedFile:right.file,fileSha256:[left.sha256,right.sha256],fileBytesEqual:left.sha256===right.sha256,...result};
}
function differentPixels(a,b){const result=pixels(a,b);assert.ok(result.differentPixels>0&&result.maximumChannelDifference>0,'Real operator pixel effect required');assert.equal(result.alphaEqual,true,'Alpha must be preserved');return result;}
function originalBlob(){const blob=py(`import sys,json,sqlite3,pathlib
q=json.load(sys.stdin);c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
print(json.dumps(dict(c.execute('SELECT b.storage_key,b.sha256,b.byte_size FROM photo_asset p JOIN file_blob b ON b.id=p.original_blob_id WHERE p.id=?',(q['id'],)).fetchone())))`,{db:path.join(data,'app.db'),id:photo.id});const file=local(path.join(data,blob.storage_key));assert.ok(file.startsWith(data+path.sep));assert.equal(hash(file),report.sources[0].sha256);assert.equal(blob.sha256,report.sources[0].sha256);assert.equal(fs.statSync(file).size,blob.byte_size);return {...blob,file:rel(file)};}


function workerInputsNow() {
 return {...manifest('worker/studio_worker',p=>!bytecode(p)),...manifest('worker/models'),
   ...Object.fromEntries(fs.readdirSync(local('worker')).filter(n=>/^requirements.*\.txt$/.test(n)).map(n=>['worker/'+n,hash(local('worker/'+n))]))};
}
function sameManifest(a,b){assert.deepEqual(a,b);return true;}
function hashesUnchanged(inputs){assert.ok(inputs&&Object.keys(inputs).length);for(const [p,h] of Object.entries(inputs))assert.equal(hash(local(p)),h,p);return true;}

const skin=id=>page.getByTestId('skin-'+id);
const button=name=>page.getByRole('button',{name,exact:true});
const masks=()=>page.getByRole('region',{name:'局部柔肤',exact:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort((a,b)=>a.localeCompare(b)).map(k=>[k,canonical(value[k])]));
 return value;
}
const digest=value=>sha(JSON.stringify(canonical(value)));
let baseline,stored,recipes,canvasSrc,previewSrc;
const imageResponses=new Map();
async function snapshot(){
 const drafts=await page.evaluate(()=>{
   const collect=s=>Object.fromEntries(Object.entries(s).filter(([k])=>/^tart:(?:tab-)?draft(?:-copy)?:/.test(k)).sort());
   return {local:collect(localStorage),session:collect(sessionStorage)};
 });
 const history={photo:await formal(),revisions:await read('/photos/'+photo.id+'/revisions')};
 return {drafts,history};
}
function summary(s){return {draftSha256:digest(s.drafts),historySha256:digest(s.history),revisionIds:s.history.revisions.items.map(r=>r.id)};}
async function selected(){
 const list=masks().locator('.mask-list > button');await expect(list).toHaveCount(2);
 await expect(list.nth(1)).toHaveAttribute('aria-pressed','true');await expect(list.first()).toHaveAttribute('aria-pressed','false');
 await expect(masks().getByRole('checkbox',{name:'启用当前蒙版'})).toBeChecked();
}
async function preserved(label,studio=true){
 const actual=await snapshot();const entry={phase:label,...summary(actual),unchanged:false};report.preservation.push(entry);write();
 assert.deepEqual(actual,baseline,label+' changed raw drafts or persisted history');
 if(studio){
   await selected();assert.equal(await frame().getAttribute('src'),canvasSrc);
   const actions=masks().locator('.draft-actions button');await expect(actions).toHaveCount(2);
   entry.draftActions=await actions.evaluateAll(nodes=>nodes.map(n=>({name:n.getAttribute('aria-label'),disabled:n.disabled})));
   assert.deepEqual(entry.draftActions.map(a=>a.disabled),[false,true]);
 }
 entry.unchanged=true;write();
}

// Work on integer source pixel indices through the half-open crop, then rotate and flip.
// Normalize once at the end, independently of the frontend's floating-point mapping.
function sampleMapping(sample,recipe){
 const {width:w,height:h}=photo;assert.equal(photo.orientation,1);assert.deepEqual([w,h],[1280,799]);
 assert.equal(recipe.detail.superResolution.enabled,false);assert.deepEqual(recipe.geometry,report.initialRecipe.geometry);
 const {crop:c,rotateQuarterTurns,flipX,flipY}=recipe.framing;
 const left=Math.floor(c.x*w),top=Math.floor(c.y*h),right=Math.min(w,Math.ceil((c.x+c.width)*w)),bottom=Math.min(h,Math.ceil((c.y+c.height)*h));
 const sx=Math.min(w-1,Math.floor(sample.sampleX*w)),sy=Math.min(h-1,Math.floor(sample.sampleY*h));
 assert.ok(sx>=left&&sx<right&&sy>=top&&sy<bottom,'Cheek sample must survive crop');
 let x=sx-left,y=sy-top,W=right-left,H=bottom-top;
 for(let i=0;i<rotateQuarterTurns;i++) [x,y,W,H]=[H-1-y,x,H,W];
 if(flipX)x=W-1-x;if(flipY)y=H-1-y;
 const center={x:(x+.5)/W,y:(y+.5)/H};
 const box={left:Math.max(0,Math.min(x-128,W-256)),top:Math.max(0,Math.min(y-128,H-256)),width:Math.min(256,W),height:Math.min(256,H),fullWidth:W,fullHeight:H};
 return {sample,source:{width:w,height:h},sourcePixel:{x:sx,y:sy},sourceCenter:{x:(sx+.5)/w,y:(sy+.5)/h},cropPixels:{left,top,right,bottom},framing:recipe.framing,outputPixel:{x,y},center,box};
}
async function editCanvas(action,match){
 const response=page.waitForResponse(r=>r.url()===base+'/api/v1/photos/'+photo.id+'/draft-previews'&&r.request().method()==='POST'&&
   !r.request().postDataJSON().detailRegion&&match(r.request().postDataJSON().recipe),{timeout:180000});response.catch(()=>{});
 await action();const r=await response;assert.equal(r.status(),202);const ticket=(await r.json()).data;
 const job=await terminal(ticket.jobId);const a=job.artifacts.find(i=>i.role==='PREVIEW');assert.ok(a);
 previewSrc='/api/v1/artifacts/'+a.id+'/content';
 await loaded();
 if(await page.locator('.result-pane:visible [data-testid="result-image-frame"] > img:visible').count())await expect(frame()).toHaveAttribute('src',previewSrc,{timeout:45000});
 const saved=await draft();assert.deepEqual(saved.recipe,job.request.recipe);assert.equal(saved.draftHash,ticket.draftHash);
 return saved;
}
async function setup(){
 const heading=page.locator('.accordion-heading').filter({hasText:'人像精修'});
 if(await heading.getAttribute('aria-expanded')!=='true')await heading.click();
 await expect(masks()).toBeVisible();await expect(skin('loupe')).toHaveCount(0);
 const manual=await editCanvas(async()=>{
   await button('添加柔肤椭圆').click();await button('完成范围编辑，查看结果').click();
 },r=>r.localAdjustments.length===1);
 const auto=await editCanvas(async()=>{
   await expect(page.getByTestId('beauty-balanced')).toBeEnabled({timeout:60000});await page.getByTestId('beauty-balanced').click();
 },r=>r.localAdjustments.length===2);
 const landmark=await read('/photos/'+photo.id+'/face-landmarks');assert.equal(landmark.state,'SUCCEEDED');assert.equal(landmark.photoId,photo.id);
 const d=landmark.detection;assert.equal(d.version,'mediapipe-landmarks-v1');assert.equal(d.sourceSha256,report.sources[0].sha256);assert.equal(d.faces.length,1);
 report.landmarks={jobId:landmark.jobId,photoId:photo.id,state:landmark.state,attempts:attempts(landmark.jobId),sourceSha256:d.sourceSha256,version:d.version,faces:d.faces.length};
 const [other,layer]=auto.recipe.localAdjustments;assert.deepEqual(other,manual.recipe.localAdjustments[0]);assert.notEqual(other.id,layer.id);
 for(const l of [other,layer]){assert.equal(l.kind,'LOCAL_RETOUCH');assert.equal(l.enabled,true);assert.ok(l.params.amount>0);}
 assert.equal(layer.mask.kind,'PROTECTED_RADIAL');assert.equal(layer.params.skinRange.enabled,true);
 const sample=layer.params.skinRange,face=d.faces[0];
 assert.ok(sample.sampleX>=face.x&&sample.sampleX<=face.x+face.width&&sample.sampleY>=face.y&&sample.sampleY<=face.y+face.height);
 report.selectedLayerId=layer.id;report.otherLayerId=other.id;
 const geometry=page.locator('.framing-section .geometry-controls');
 const click=name=>geometry.getByRole('button',{name,exact:true}).click();
 await click('裁剪');
 for(const [field,value] of [['宽度 %','86.3'],['高度 %','89.1'],['左侧 %','5.1'],['顶部 %','3.7']]){
   const input=geometry.getByLabel(field,{exact:true});await input.fill(value);await input.press('Tab');
 }
 await click('完成裁剪');await click('顺时针旋转90度');
 stored=await editCanvas(()=>click('水平翻转'),r=>r.framing.flipX&&r.framing.rotateQuarterTurns===1);
 assert.deepEqual(stored.recipe.localAdjustments,auto.recipe.localAdjustments);
 const f=stored.recipe.framing;assert.equal(f.flipY,false);
 for(const [k,v] of Object.entries({width:.863,height:.891,x:.051,y:.037}))assert.ok(Math.abs(f.crop[k]-v)<1e-12,'Crop '+k);
 assert.equal(stored.draftHash,digest(stored.recipe));await selected();await expect(skin('loupe')).toHaveAttribute('aria-expanded','false');
 canvasSrc=await frame().getAttribute('src');baseline=await snapshot();
 assert.equal(baseline.history.revisions.items.length,1);assert.equal(stored.basisRevisionId,baseline.history.photo.currentRevisionId);
 assert.deepEqual(baseline.history.photo.currentRevision.recipe,report.initialRecipe);
 assert.equal(Object.keys(baseline.drafts.local).length,2);assert.equal(Object.keys(baseline.drafts.session).length,1);
 for(const raw of [...Object.values(baseline.drafts.local),...Object.values(baseline.drafts.session)])assert.deepEqual(JSON.parse(raw),stored);
 report.baseline={...summary(baseline),photoId:photo.id,draftHash:stored.draftHash,recipe:stored.recipe,canvasSrc,previewSrc};
 report.mapping=sampleMapping(sample,stored.recipe);
 recipes={current:structuredClone(stored.recipe),bypass:structuredClone(stored.recipe)};
 recipes.bypass.localAdjustments[1].enabled=false;
 await skin('loupe').scrollIntoViewIfNeeded();await screenshot('setup');await preserved('setup');
}

// Use production EXPORT on a private copy of the verified original. No server save or export.
// Inputs come from the pre-loupe draft, never from a detail job or its reported crop.
function renderReferences(){
 const oracle=path.join(run,'oracle');fs.mkdirSync(path.join(oracle,'originals'),{recursive:true});
 const source=path.join(oracle,'originals','portrait.png');fs.copyFileSync(local(report.originalBefore.file),source,fs.constants.COPYFILE_EXCL);
 assert.equal(hash(source),report.sources[0].sha256);
 const env={...process.env,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'};
 for(const k of Object.keys(env))if(/^(STUDIO_|PYTHONPATH$|PYTHONHOME$)/i.test(k))delete env[k];
 const input={root:oracle,photoId:photo.id,recipes,input:{storageKey:'originals/portrait.png',size:fs.statSync(source).size,sha256:hash(source)}};
 const code=`import json,sys
from pathlib import Path
from studio_worker.config import Limits
from studio_worker.rendering import execute_task
q=json.load(sys.stdin);out={}
for name,recipe in q['recipes'].items():
 task={'input':q['input'],'outputPrefix':'tmp/'+name+'/one/', 'job':{'type':'EXPORT','photoId':q['photoId'],'request':{'recipe':recipe,'options':{'format':'PNG','quality':95}}}}
 result=execute_task(task,Path(q['root']),Limits())
 assert len(result['outputs'])==1
 out[name]=result
print(json.dumps(out))`;
 const r=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:local('worker'),env,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:180000});
 assert.equal(r.status,0,r.stderr||String(r.error));const rendered=JSON.parse(r.stdout);
 for(const label of ['current','bypass']){
   const {outputs:[out],metrics}=rendered[label],box=report.mapping.box;
   assert.equal(out.tempKey,`tmp/${label}/one/export.png`);assert.equal(out.role,'EXPORT');assert.equal(out.mime,'image/png');
   assert.deepEqual([out.width,out.height],[box.fullWidth,box.fullHeight]);assert.ok(!metrics.detailRegion);
   const file=local(path.join(oracle,out.tempKey));assert.equal(hash(file),out.sha256);
   report.fullRenders.push({label,method:'studio_worker.rendering.execute_task',type:'EXPORT',recipe:recipes[label],draftHash:digest(recipes[label]),file:rel(file),...out,metrics});
 }
 assert.equal(hash(source),report.sources[0].sha256);write();
}
function compare(part){
 const full=report.fullRenders.find(f=>f.label===part.label);assert.deepEqual(part.request.recipe,full.recipe);
 const box=report.mapping.box,reference=path.join(run,part.label+'-reference.png');
 const result=py(`import sys,json,hashlib,numpy as np
from PIL import Image
p,f,b,reference=json.load(sys.stdin)
with Image.open(f) as im:
 assert im.format=='PNG' and im.size==(b['fullWidth'],b['fullHeight'])
 x,y=b['left'],b['top'];crop=im.crop((x,y,x+b['width'],y+b['height'])).convert('RGBA');crop.save(reference)
 expected=np.asarray(crop)
with Image.open(p) as im:
 assert im.format=='PNG' and im.size==(b['width'],b['height'])
 actual=np.asarray(im.convert('RGBA'))
delta=np.abs(actual.astype('int16')-expected.astype('int16'))
sha=lambda a:hashlib.sha256(a.tobytes()).hexdigest()
print(json.dumps(dict(pixels=int(actual.shape[0]*actual.shape[1]),pngPixelsSha256=sha(actual),fullCropPixelsSha256=sha(expected),differentPixels=int(np.any(delta,axis=2).sum()),differentChannels=int((delta!=0).sum()),maxDelta=int(delta.max()))))`,[local(part.file),local(full.file),box,reference]);
 report.comparisons.push({label:part.label,part:part.file,full:full.file,box,reference:rel(reference),referenceSha256:hash(reference),...result});write();
 assert.deepEqual([result.differentPixels,result.differentChannels,result.maxDelta],[0,0,0]);assert.equal(result.fullCropPixelsSha256,result.pngPixelsSha256);
}
async function display(record,phaseLabel){
 const box=report.mapping.box,src='/api/v1/artifacts/'+record.artifact.id+'/content';
 await expect(skin('pixels')).toHaveAttribute('src',src,{timeout:45000});await skin('pixels').scrollIntoViewIfNeeded();
 const display=await skin('pixels').evaluate(async i=>{
   await i.decode();const r=i.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;
   return {src:i.getAttribute('src'),size:[i.naturalWidth,i.naturalHeight],physical:[r.width*devicePixelRatio,r.height*devicePixelRatio],midpointVisible:document.elementFromPoint(x,y)===i};
 });
 assert.deepEqual(display.size,[box.width,box.height]);assert.deepEqual(display.physical,display.size);assert.ok(display.midpointVisible);
 await expect(skin(record.label)).toHaveAttribute('aria-pressed','true');await expect(skin(record.label==='current'?'bypass':'current')).toHaveAttribute('aria-pressed','false');
 await expect(skin('map').locator('img')).toHaveAttribute('src',previewSrc);
 const image=imageResponses.get(base+src);assert.ok(image&&image.ok(),'Browser loaded Worker PNG');
 display.browserSha256=sha(await image.body());assert.equal(display.browserSha256,record.sha256);
 const rects=await skin('map').evaluate(async m=>{const i=m.querySelector('img');await i.decode();return [m,i,m.querySelector('i')].map(n=>n.getBoundingClientRect().toJSON());});
 const [map,img,mark]=rects;assert.ok(img.width>0&&img.height>0);
 for(const k of ['left','top','width','height'])assert.ok(Math.abs(map[k]-img[k])<1,JSON.stringify(rects));
 for(const [k,v] of Object.entries({left:img.left+img.width*box.left/box.fullWidth,top:img.top+img.height*box.top/box.fullHeight,width:img.width*box.width/box.fullWidth,height:img.height*box.height/box.fullHeight}))assert.ok(Math.abs(mark[k]-v)<1,JSON.stringify(rects));
 await screenshot(phaseLabel);await preserved(phaseLabel);return {...display,navigator:rects};
}
async function detail(label,action){
 phase=label;const recipe=recipes[label];
 const pending=page.waitForResponse(r=>r.url()===base+'/api/v1/photos/'+photo.id+'/draft-previews'&&r.request().method()==='POST'&&!!r.request().postDataJSON().detailRegion,{timeout:45000});
 pending.catch(()=>{});await action();const response=await pending;assert.equal(response.status(),202);
 const request=response.request(),{detailRegion,...body}=request.postDataJSON(),ticket=(await response.json()).data;
 assert.equal(request.headers()['if-match'],JSON.stringify(String(baseline.history.photo.version)));
 assert.deepEqual(body,{basisRevisionId:stored.basisRevisionId,recipe,draftHash:digest(recipe),maxEdge:256,previewQuality:'EXACT'});
 assert.deepEqual(Object.keys(detailRegion).sort(),['x','y']);
 for(const k of ['x','y'])assert.ok(Number.isFinite(detailRegion[k])&&Math.abs(detailRegion[k]-report.mapping.center[k])<=1e-12,'Wrong sample pixel center '+k);
 assert.equal(ticket.draftHash,body.draftHash);assert.equal(ticket.revisionId,stored.basisRevisionId);assert.equal(ticket.previewQuality,'EXACT');assert.ok(ticket.jobId&&ticket.renderKey);
 const job=await terminal(ticket.jobId);assert.equal(job.id,ticket.jobId);assert.equal(job.type,'PREVIEW');assert.equal(job.revisionId,ticket.revisionId);
 for(const [k,v] of Object.entries({...body,detailRegion,renderKey:ticket.renderKey}))assert.deepEqual(job.request[k],v,'Job field '+k);
 assert.deepEqual(job.metrics.detailRegion,report.mapping.box);assert.equal(job.artifacts.length,1);
 const item=await capture(job,label);item.ticket=ticket;item.box=job.metrics.detailRegion;item.metrics=job.metrics;
 assert.deepEqual([item.artifact.mime,item.artifact.width,item.artifact.height],['image/png',item.box.width,item.box.height]);
 assert.equal(item.attempts.length,1);
 // The public Job API projects only metrics.detailRegion. Read the CPU attempt for quality.
 item.workerMetrics=JSON.parse(item.attempts[0].metrics_json);
 assert.equal(item.workerMetrics.effectivePreviewQuality,'EXACT');assert.equal(item.workerMetrics.requestedPreviewQuality,'EXACT');
 assert.deepEqual(item.workerMetrics.detailRegion,item.box);
 item.display=await display(item,label);compare(item);return item;
}
try {
 await preflight();
 port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(e=>e?reject(e):resolve(p));});});
 base='http://127.0.0.1:'+port;report.base=base;nonce=await start();const firstNonce=nonce;
 browser=await chromium.launch({channel:'msedge',headless:true,timeout:30000});report.browser={version:browser.version(),channel:'msedge',headless:true,windowsHide:true};
 page=await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});page.setDefaultTimeout(25000);page.setDefaultNavigationTimeout(30000);
 page.on('response',r=>{if(r.request().resourceType()==='image'&&r.ok()&&!imageResponses.has(r.url()))imageResponses.set(r.url(),r);});
 page.on('pageerror',e=>report.pageErrors.push(String(e)));
 page.on('request',request=>{const u=new URL(request.url());if(u.origin===base&&u.pathname.startsWith('/api/v1/'))report.network.push({phase,method:request.method(),path:u.pathname,event:['GET','HEAD'].includes(request.method())?'read':'mutation',at:new Date().toISOString()});});
 page.on('request',req=>{
   if(req.method()!=='POST'||!req.url().startsWith(base+'/api/v1/')||!req.url().endsWith('/draft-previews'))return;
   const body=req.postDataJSON();if(body.detailRegion)report.detailPosts.push({phase,path:new URL(req.url()).pathname,request:body});
 });
 await check('actual-worker-import',async()=>{
   await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const dialog=page.getByRole('dialog');
   await dialog.getByLabel('项目名称',{exact:true}).fill('R70 柔肤局部核对');await dialog.locator('input[type="file"]').setInputFiles(local(report.sources[0].file));
   const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
   pending.catch(()=>{});await dialog.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;
   assert.deepEqual(imported.rejected,[]);assert.equal(imported.photoIds.length,1);projectId=new URL(response.url()).pathname.split('/')[4];
   for(const id of imported.ingestJobIds)await terminal(id);
   const photos=(await read('/projects/'+projectId+'/photos')).items;assert.equal(photos.length,1);photo=photos[0];assert.equal(photo.id,imported.photoIds[0]);
   await dialog.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photo.id);await loaded();
   report.initialRecipe=(await formal()).currentRevision.recipe;assert.equal(report.initialRecipe.source.photoId,photo.id);assert.equal(report.initialRecipe.source.originalSha256,report.sources[0].sha256);
   report.originalBefore=originalBlob();
   return {projectId,photoId:photo.id,ingestJobs:imported.ingestJobIds,attempts:imported.ingestJobIds.map(attempts),source:report.initialRecipe.source,capabilityGeneration:1};
 });

 phase='setup-layers';
 await check('studio-skin',async()=>{
   await setup();report.modes.push('studio');renderReferences();
   const current=await detail('current',()=>skin('loupe').click());
   const bypass=await detail('bypass',()=>skin('bypass').click());
   assert.deepEqual(current.request.detailRegion,bypass.request.detailRegion);assert.deepEqual(current.box,bypass.box);
   for(const k of ['jobId','draftHash','renderKey'])assert.notEqual(current.ticket[k],bypass.ticket[k]);
   assert.notEqual(current.artifact.id,bypass.artifact.id);report.effect=differentPixels(current,bypass);
   phase='return-current';await skin('current').click();report.returnCurrent=await display(current,phase);
   assert.equal(report.returnCurrent.src,current.display.src);await skin('loupe').click();
   await expect(skin('loupe')).toHaveAttribute('aria-expanded','false');await expect(skin('pixels')).toHaveCount(0);await preserved('closed');
   return {selectedLayerId:report.selectedLayerId,otherLayerId:report.otherLayerId,onlySelectedDisabled:true,returnedToCurrent:true,
     center:report.mapping.center,box:report.mapping.box,comparisons:report.comparisons.length,changedPixels:report.effect.differentPixels};
 });
 phase='creative';
 await check('creative-simple',async()=>{
   await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
   await expect(page).toHaveURL(/#\/creative\//);await loaded();report.modes.push('creative');
   await page.locator('.creative-category-row [data-tool="beauty"]').click();await expect(page.getByTestId('beauty-presets')).toBeVisible();
   await expect(skin('loupe')).toHaveCount(0);const manual=page.locator('.easy-beauty > details');
   if(!(await manual.evaluate(d=>d.open)))await manual.locator('summary').click();
   await expect(masks()).toBeVisible();await selected();await masks().locator('.mask-list > button').nth(1).scrollIntoViewIfNeeded();
   for(const id of ['loupe','map','pixels','current','bypass'])await expect(skin(id)).toHaveCount(0);
   await screenshot('creative-manual');await preserved('creative',false);
   return {manualExpanded:true,selectedLayerId:report.selectedLayerId,advancedToolsHidden:true};
 });
 phase='restart';
 await check('same-jar-restart-recovery',async()=>{
   await stop();nonce=await start();assert.notEqual(nonce,firstNonce);await page.reload();await loaded();
   await expect(button('恢复草稿')).toBeVisible();await preserved('restart',false);await screenshot('restart');
   return {restarts:1,sameJarSha256:hash(jar),recoveryOffered:true,draftUnchanged:true,historyUnchanged:true};
 });
 await check('bounded-real-worker-scope',async()=>{
   assert.deepEqual(report.pageErrors,[]);assert.equal(report.capabilities.length,2);assert.equal(generation,2);
   assert.deepEqual(report.records.map(r=>r.label),['current','bypass']);assert.deepEqual(report.detailPosts.map(p=>p.phase),['current','bypass']);
   assert.equal(report.preservation.length,7);assert.ok(report.preservation.every(p=>p.unchanged));
   const mutations=report.network.filter(e=>e.event==='mutation');
   assert.deepEqual(mutations.filter(e=>/\/(?:revisions|organization|export-batches)(?:\/|$)/.test(e.path)),[]);
   assert.deepEqual(mutations.filter(e=>['current','bypass','return-current'].includes(e.phase)).map(e=>[e.method,e.path]),report.detailPosts.map(p=>['POST',p.path]));
   assert.equal(mutations.filter(e=>e.path.endsWith('/face-landmarks')).length,1);
   for(const r of [...report.records,...report.fullRenders,...report.screenshots])assert.equal(hash(local(r.file)),r.sha256);
   for(const c of report.comparisons)assert.equal(hash(local(c.reference)),c.referenceSha256);
   assert.deepEqual(originalBlob(),report.originalBefore);assert.equal(hash(path.join(run,'runner.mjs')),report.runner.sha256);
   return {modes:2,saves:0,uiExports:0,restarts:1,detailPosts:2,fullWorkerExports:2,records:2,noHttpMocks:true,originalUnchanged:true};
 });
 report.status='passed';
} catch(error){report.status='failed';report.error=error.stack||String(error);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
 try {
   report.browserIdentities=processes({op:'remember',parent:process.pid,pids:browserChildren.filter(c=>c.exitCode===null&&c.signalCode===null).map(c=>c.pid),known:[]});
   if(browser)await browser.close();report.browserCleanup=processes({op:'stop',known:report.browserIdentities});
 }catch(error){report.status='failed';report.browserCleanupError=String(error);}
 childProcess.spawn=originalSpawn;
 try{await stop();}catch(error){report.status='failed';report.cleanupError=String(error);}report.identities=identities;
 try {
   await check('cleanup-and-preservation',async()=>{
     assert.ok(!report.cleanupError&&!report.browserCleanupError,'All owned process cleanup must complete');
     assert.deepEqual(report.browserCleanup.remaining,[]);assert.ok(report.browserIdentities.length>0);
     const covered=(known,cleaned)=>known.every(i=>[...cleaned.stopped,...cleaned.alreadyExited].some(c=>c.pid===i.pid&&c.created===i.created));
     assert.ok(covered(report.browserIdentities,report.browserCleanup));
     const stops=report.lifecycle.filter(e=>e.event==='stopped');assert.equal(stops.length,2);for(const event of stops)assert.deepEqual(event.remaining,[]);
     assert.ok(covered(identities,{stopped:stops.flatMap(s=>s.stopped),alreadyExited:stops.flatMap(s=>s.alreadyExited)}));
     report.protectedUnchanged={};for(const [directory,before] of Object.entries(protectedBefore))report.protectedUnchanged[directory]=sameManifest(manifest(directory),before);assert.equal(Object.keys(report.protectedUnchanged).length,3);
     assert.deepEqual(frontendInputsNow(),build.frontendInputs,'Complete frontend inventory after run');report.sourceInputsUnchanged=hashesUnchanged(report.sourceInputs);
     report.productSourcesUnchanged=sameManifest({...manifest('frontend/src'),...manifest('backend/src')},report.productInputs);
     report.buildInputsUnchanged=hashesUnchanged(report.buildInputs);
     report.workerSourcesUnchanged=sameManifest(manifest('worker/studio_worker',p=>!bytecode(p)),report.workerSources);
     report.workerInputsUnchanged=sameManifest(workerInputsNow(),report.workerInputs);
     report.workerBytecodeAfter=manifest('worker/studio_worker',bytecode);report.workerBytecodeUnchanged=sameManifest(report.workerBytecodeAfter,report.workerBytecodeBefore);
     report.modelHashesUnchanged=sameManifest(Object.fromEntries(Object.entries(manifest('worker/models')).map(([p,h])=>[p.slice('worker/models/'.length),h])),report.modelHashes);
     report.workerRuntimeUnchanged=hash(python)===report.workerRuntime.pythonSha256;
     report.jarUnchanged=hash(jar)===report.build.jarSha256;report.buildReportUnchanged=hash(buildReport)===report.build.sha256;report.runnerUnchanged=hash(import.meta.filename)===report.runner.sha256;
     report.inputSampleUnchanged=report.sources.every(s=>hash(local(s.file))===s.sha256&&hash(local(s.manifest))===s.manifestSha256);
     for(const [key,value] of Object.entries(report))if(key.endsWith('Unchanged')&&typeof value==='boolean')assert.equal(value,true,key);
     return {serviceGenerations:2,serviceRemaining:0,browserRemaining:0,protectedUnchanged:report.protectedUnchanged,sourceAndWorkerUnchanged:true};
   });
   assert.deepEqual(report.checks.map(c=>c.name),REQUIRED_CHECKS);assert.ok(report.checks.every(c=>c.passed));
 }catch(error){report.status='failed';report.protectionError=error.stack||String(error);}
 report.finishedAt=new Date().toISOString();write();
 console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,jarSha256:report.build.jarSha256,browserRemaining:report.browserCleanup?.remaining,cleanupError:report.cleanupError}));
}
process.exitCode=report.status==='passed'?0:1;
