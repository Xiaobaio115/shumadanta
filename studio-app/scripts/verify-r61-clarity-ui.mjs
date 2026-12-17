import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Usage: node scripts/verify-r61-clarity-ui.mjs <frozen successful full-web report.json>
// Prepare-only: importing is not supported. No argument prints usage without writes/services.
// All runtime output stays in verification/r61-clarity-runtime/run-<uuid>.
// No downloads, .run discovery, desktop, visible browser, build or product writes.
if (process.argv.length!==3 || process.argv[2]==='--help') {
  console.log('Usage: node scripts/verify-r61-clarity-ui.mjs <frozen full-web report.json>');
  process.exit(process.argv[2]==='--help'?0:2);
}
assert.ok(process.argv[2], 'A successful full-web build report is required');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const REQUIRED_CHECKS = ['frozen-inputs','actual-worker-import','studio-live-clarity','creative-live-clarity','same-jar-restart-replay','bounded-real-worker-scope','cleanup-and-preservation'];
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
const jar=local(build.webJar.path);assert.equal(hash(jar),build.webJar.sha256);
const evidenceRoot=local('verification/r61-clarity-runtime');fs.mkdirSync(evidenceRoot,{recursive:true});
const run=local('verification/r61-clarity-runtime/run-'+randomUUID());fs.mkdirSync(run);
const data=path.join(run,'data');fs.mkdirSync(data);
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run,PYTHONDONTWRITEBYTECODE:'1'});
fs.copyFileSync(import.meta.filename,path.join(run,'runner.mjs'));
const require=createRequire(path.join(root,'frontend/package.json'));
const browserChildren=[],originalSpawn=childProcess.spawn;
childProcess.spawn=function(command,args,options){const child=originalSpawn.call(this,command,args,{...options,windowsHide:true});browserChildren.push(child);return child;};
const {chromium,expect}=require('@playwright/test');
const METHOD='CLARITY_PROTECTED_V1';
const report={schemaVersion:1,requiredChecks:REQUIRED_CHECKS,status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
 scope:'One existing licensed 1000x667 natural JPEG; two actual clarity UIs, live draft, explicit protection, EXACT Worker previews, undo/redo, saved PNG exports and one same-JAR restart.',
 limits:['No new downloads or optional transparent synthetic PNG; alpha preservation here covers the natural JPEG opaque alpha only.','Pixel differences prove this bounded operator path, not general image quality acceptance.','Unsupported Worker rejection belongs to backend ProtectedClarityTest; this runner does not fake Worker registration.','No inherited workflows rerun, no select, no desktop or visible browser.'],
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
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r61.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  const beforeWorker=await read('/system/capabilities');
  assert.ok(!beforeWorker.tools.some(t=>t.toolId===METHOD&&t.availability==='READY'),'No READY before actual Worker');
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
  const ready=await until('actual Worker clarity READY',async()=>{const caps=await read('/system/capabilities');return caps.tools.some(t=>t.toolId===METHOD&&t.availability==='READY')&&caps;});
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
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}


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
   const manifestFile=local('verification/r25-samples/manifest.json'),sourceManifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
   const sample=sourceManifest.samples.find(s=>s.filename==='closed-eyes-hat.jpg'&&s.status==='downloaded');assert.ok(sample);assert.equal(hash(local(sample.localPath)),sample.sha256);
   report.sources=[{file:sample.localPath,sha256:sample.sha256,license:sample.license,author:sample.author,sourceUrl:sample.pageUrl,manifest:rel(manifestFile),manifestSha256:hash(manifestFile)}];
   const modelNames=Object.keys(report.modelHashes);assert.ok(modelNames.length>0);
   report.workerInputs={...report.workerSources,...manifest('worker/models'),...Object.fromEntries(fs.readdirSync(local('worker')).filter(n=>/^requirements.*\.txt$/.test(n)).map(n=>['worker/'+n,hash(local('worker/'+n))]))};
   report.backendUnsupportedWorkerTest={file:'backend/src/test/java/cn/digitaltart/studio/ProtectedClarityTest.java',sha256:hash(local('backend/src/test/java/cn/digitaltart/studio/ProtectedClarityTest.java')),execution:'Not run by this UI runner; use candidate backend test evidence.'};
   return {jarSha256:hash(jar),sourceFiles:Object.keys(report.sourceInputs).length,workerFiles:Object.keys(report.workerSources).length,inputSha256:sample.sha256};
 });

}
let photo,projectId,nonce,phase='setup';
const frame=()=>page.locator('[data-testid="result-image-frame"] img').first();
const controls=()=>page.getByRole('region',{name:'细节增强',exact:true});
const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),photo.id);
const formal=()=>read('/photos/'+photo.id);
async function loaded(){await expect(frame()).toBeVisible({timeout:120000});await expect.poll(()=>frame().evaluate(i=>i.complete&&i.naturalWidth>0),{timeout:120000}).toBe(true);}
async function terminal(id){return until('Worker job '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},180000);}
async function api(route,body){const response=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID()},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result.data;}
function py(code,input){const r=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:run,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:20000});assert.equal(r.status,0,r.stderr||String(r.error));return JSON.parse(r.stdout);}
function attempts(jobId){const result=py(`import sys,json,sqlite3,pathlib
q=json.load(sys.stdin)
c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
print(json.dumps([dict(r) for r in c.execute('SELECT job_id,worker_id,state,attempt_no,started_at,finished_at FROM job_attempt WHERE job_id=?',(q['id'],))]))`,{db:path.join(data,'app.db'),id:jobId});assert.ok(result.some(x=>x.state==='SUCCEEDED'&&x.worker_id.startsWith('cpu-')),'Actual CPU attempt required');return result;}
async function capture(job,label,role='PREVIEW'){
 assert.equal(job.state,'SUCCEEDED');assert.equal(job.photoId,photo.id);assert.deepEqual(job.request.recipe.source,report.initialRecipe.source);const artifact=job.artifacts.find(a=>a.role===role);assert.ok(artifact);
 const response=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content',{signal:AbortSignal.timeout(10000)});assert.equal(response.status,200);
 const file=path.join(run,label+(artifact.mime==='image/png'?'.png':'.jpg'));fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()),{flag:'wx'});assert.equal(hash(file),artifact.sha256);
 const record={file:rel(file),sha256:hash(file),artifact,jobId:job.id,photoId:job.photoId,revisionId:job.revisionId,request:job.request,attempts:attempts(job.id),generation};report.records.push(record);write();return record;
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
function equalPixels(a,b){const result=pixels(a,b);assert.equal(result.pixelsEqual,true,'Decoded RGBA must be identical');assert.equal(result.differentChannels,0);return result;}
function differentPixels(a,b){const result=pixels(a,b);assert.ok(result.differentPixels>0&&result.maximumChannelDifference>0,'Real operator pixel effect required');assert.equal(result.alphaEqual,true,'Alpha must be preserved');return result;}
async function openMode(mode){await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:mode==='studio'?'专业工作室':'轻松创作',exact:true}).click();await expect(page).toHaveURL(new RegExp('#/'+mode+'/'));await loaded();
 const button=mode==='studio'?page.locator('.accordion-heading').filter({hasText:'细节增强'}):page.locator('.creative-category-row [data-tool="detail"]');
 if(await button.getAttribute('aria-expanded')!=='true')await button.click();await expect(controls()).toBeVisible();}
async function setAmount(mode,value){if(mode==='studio')await controls().getByTestId('detail-clarity').fill(String(value));else {const slider=controls().getByTestId('detail-clarity-range');await slider.press('Home');for(let i=0;i<Math.round(value*100);i++)await slider.press('ArrowRight');await expect(slider).toHaveValue(String(value));}}
async function changed(label,action,expected){
 const previous=await formal();const pending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/photos/'+photo.id+'/draft-previews'&&expected(r.request().postDataJSON().recipe),{timeout:30000});
 pending.catch(()=>{});await action();const response=await pending;assert.equal(response.status(),202);const ticket=(await response.json()).data,request=response.request().postDataJSON();
 assert.equal(request.basisRevisionId,previous.currentRevisionId);assert.equal(response.request().headers()['if-match'],JSON.stringify(String(previous.version)));const job=await terminal(ticket.jobId);assert.equal(ticket.previewQuality,'EXACT');assert.equal(job.request.previewQuality,'EXACT');assert.equal(job.request.renderKey,ticket.renderKey);assert.equal(job.request.draftHash,ticket.draftHash);assert.equal(job.revisionId,ticket.revisionId);assert.equal(job.request.basisRevisionId,ticket.revisionId);assert.deepEqual(job.request.recipe,request.recipe);assert.deepEqual(request.recipe.source,report.initialRecipe.source);
 const stored=await until('live draft persisted',async()=>{const d=await draft();return d?.draftHash===ticket.draftHash&&d;});assert.deepEqual(stored.recipe,request.recipe);
 const artifact=await capture(job,label);await until('canvas displays bound artifact',async()=>String(await frame().getAttribute('src')).includes(artifact.artifact.id));await loaded();
 const after=await formal();assert.equal(after.currentRevisionId,previous.currentRevisionId);assert.equal(after.version,previous.version);
 return {label,ticket,request,artifact,draft:stored,formalUnchanged:true};
}
async function save(label,recipe){const before=await formal(),revisions=await read('/photos/'+photo.id+'/revisions');const pending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/photos/'+photo.id+'/revisions');pending.catch(()=>{});await page.getByRole('button',{name:'保存版本',exact:true}).click();const response=await pending;assert.ok(response.ok());const after=await formal();assert.equal(after.version,before.version+1);assert.equal((await read('/photos/'+photo.id+'/revisions')).items.length,revisions.items.length+1);assert.deepEqual(after.currentRevision.recipe,recipe);await until('saved draft cleared',async()=>await draft()===null);return {label,before,after};}
async function exportUi(label,revision){await page.getByRole('button',{name:'导出',exact:true}).click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/export-batches');pending.catch(()=>{});await d.getByRole('button',{name:'开始导出',exact:true}).click();const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].revisionId,revision.id);const job=await terminal(batch.items[0].jobId);assert.equal(job.revisionId,revision.id);assert.deepEqual(job.request.recipe,revision.recipe);const artifact=await capture(job,label,'EXPORT');const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).toBeHidden();return artifact;}
async function replay(label,revision,kind){const request=kind==='PREVIEW'?{revisionId:revision.id,maxEdge:1600,previewQuality:'EXACT'}:{projectId,items:[{photoId:photo.id,revisionId:revision.id}],options:{format:'PNG',quality:95}};const response=await api(kind==='PREVIEW'?'/photos/'+photo.id+'/previews':'/export-batches',request);const job=await terminal(kind==='PREVIEW'?response.jobId:response.items[0].jobId);assert.equal(job.revisionId,revision.id);assert.deepEqual(job.request.recipe,revision.recipe);if(kind==='PREVIEW')assert.equal(job.request.previewQuality,'EXACT');return capture(job,label,kind);}
function originalBlob(){const blob=py(`import sys,json,sqlite3,pathlib
q=json.load(sys.stdin);c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
print(json.dumps(dict(c.execute('SELECT b.storage_key,b.sha256,b.byte_size FROM photo_asset p JOIN file_blob b ON b.id=p.original_blob_id WHERE p.id=?',(q['id'],)).fetchone())))`,{db:path.join(data,'app.db'),id:photo.id});const file=local(path.join(data,blob.storage_key));assert.ok(file.startsWith(data+path.sep));assert.equal(hash(file),report.sources[0].sha256);assert.equal(blob.sha256,report.sources[0].sha256);assert.equal(fs.statSync(file).size,blob.byte_size);return {...blob,file:rel(file)};}


function workerInputsNow() {
 return {...manifest('worker/studio_worker',p=>!bytecode(p)),...manifest('worker/models'),
   ...Object.fromEntries(fs.readdirSync(local('worker')).filter(n=>/^requirements.*\.txt$/.test(n)).map(n=>['worker/'+n,hash(local('worker/'+n))]))};
}
function sameManifest(a,b){assert.deepEqual(a,b);return true;}
function hashesUnchanged(inputs){assert.ok(inputs&&Object.keys(inputs).length);for(const [p,h] of Object.entries(inputs))assert.equal(hash(local(p)),h,p);return true;}
function formalIdentity(value){const copy=structuredClone(value);delete copy.previewArtifactId;delete copy.previewQuality;return copy;}
const detailMatches=(amount,protectedValue)=>recipe=>recipe.detail.clarity===amount && (protectedValue?recipe.detail.clarityMethod===METHOD:!Object.hasOwn(recipe.detail,'clarityMethod'));
async function modeScenario(mode,amount){
 phase=mode;
 await openMode(mode);
 await page.getByTestId('preview-quality').selectOption('EXACT');
 const toggle=()=>controls().getByTestId('clarity-protection-toggle');
 await expect(toggle()).toBeEnabled();
 const result={mode,amount,applyCount:0,undoCount:1,redoCount:1,liveDrafts:[],saved:{},exports:{},pixelComparisons:{}};
 const take=async(label,action,expected)=>{const r=await changed(mode+'-'+label,action,expected);result.liveDrafts.push(r);return r;};
 if(await toggle().getAttribute('aria-pressed')==='true'){
   const current=(await formal()).currentRevision.recipe.detail.clarity;
   await take('disable-protection',()=>toggle().click(),detailMatches(current,false));
 }
 await expect(toggle()).toHaveAttribute('aria-pressed','false');
 const legacy=await take('legacy-strength',()=>setAmount(mode,amount),detailMatches(amount,false));
 assert.ok(!Object.hasOwn(legacy.request.recipe.detail,'clarityMethod'),'Legacy omission is literal');
 result.saved.legacy=await save(mode+'-legacy',legacy.request.recipe);
 result.exports.legacy=await exportUi(mode+'-legacy-export',result.saved.legacy.after.currentRevision);
 const protectedDraft=await take('enable-protection',()=>toggle().click(),detailMatches(amount,true));
 await expect(toggle()).toHaveAttribute('aria-pressed','true');
 await expect(page.getByTestId('protected-clarity-preview-note')).toBeVisible();
 if(mode==='studio'){
   await expect(controls().getByTestId('detail-clarity')).toHaveValue(String(amount));
   result.presentation={kind:'number',value:await controls().getByTestId('detail-clarity').inputValue()};
 }else{
   await expect(controls().getByTestId('detail-clarity-value')).toHaveText(Math.round(amount*100)+'%');
   await expect(controls().getByTestId('detail-clarity-range')).toHaveAttribute('aria-valuetext',Math.round(amount*100)+'%');
   result.presentation={kind:'percentage',value:await controls().getByTestId('detail-clarity-value').textContent()};
 }
 const zero=await take('zero-strength',()=>setAmount(mode,0),detailMatches(0,true));
 const undo=await take('undo-zero',()=>controls().getByRole('button',{name:'撤销草稿操作',exact:true}).click(),detailMatches(amount,true));
 const redo=await take('redo-zero',()=>controls().getByRole('button',{name:'重做草稿操作',exact:true}).click(),detailMatches(0,true));
 result.pixelComparisons.undo=equalPixels(protectedDraft.artifact,undo.artifact);
 result.pixelComparisons.redo=equalPixels(zero.artifact,redo.artifact);
 result.saved.zero=await save(mode+'-zero',redo.request.recipe);
 result.exports.zero=await exportUi(mode+'-zero-export',result.saved.zero.after.currentRevision);
 const finalDraft=await take('protected-strength',()=>setAmount(mode,amount),detailMatches(amount,true));
 result.pixelComparisons.restoredStrength=equalPixels(protectedDraft.artifact,finalDraft.artifact);
 result.saved.protected=await save(mode+'-protected',finalDraft.request.recipe);
 result.exports.protected=await exportUi(mode+'-protected-export',result.saved.protected.after.currentRevision);
 result.pixelComparisons.legacy=differentPixels(result.exports.legacy,result.exports.protected);
 result.pixelComparisons.zero=differentPixels(result.exports.zero,result.exports.protected);
 result.preview={legacy:legacy.artifact,zero:redo.artifact,protected:finalDraft.artifact};
 const sourceAlpha=pixels(report.sources[0],result.exports.protected);assert.equal(sourceAlpha.alphaEqual,true);
 result.sourcePreservation={original:originalBlob(),alphaEqual:sourceAlpha.alphaEqual,alphaExtrema:sourceAlpha.alphaExtrema,sizes:sourceAlpha.sizes};
 await screenshot(mode+'-protected-saved');report.modes.push(result);write();
 return {mode,applyCount:0,undoCount:1,redoCount:1,saveCount:3,exportCount:3,previewQuality:'EXACT',presentation:result.presentation,
   protectedRevisionId:result.saved.protected.after.currentRevisionId,legacyDifferentPixels:result.pixelComparisons.legacy.differentPixels,zeroDifferentPixels:result.pixelComparisons.zero.differentPixels};
}

try {
 await preflight();
 port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(e=>e?reject(e):resolve(p));});});
 base='http://127.0.0.1:'+port;report.base=base;nonce=await start();const firstNonce=nonce;
 browser=await chromium.launch({channel:'msedge',headless:true,timeout:30000});report.browser={version:browser.version(),channel:'msedge',headless:true,windowsHide:true};
 page=await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});page.setDefaultTimeout(25000);page.setDefaultNavigationTimeout(30000);
 page.on('pageerror',e=>report.pageErrors.push(String(e)));
 page.on('request',request=>{const u=new URL(request.url());if(u.origin===base&&u.pathname.startsWith('/api/v1/'))report.network.push({phase,method:request.method(),path:u.pathname,event:['GET','HEAD'].includes(request.method())?'read':'mutation',at:new Date().toISOString()});});
 await check('actual-worker-import',async()=>{
   await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const dialog=page.getByRole('dialog');
   await dialog.getByLabel('项目名称',{exact:true}).fill('R61 清晰度保护实际服务链');await dialog.locator('input[type="file"]').setInputFiles(local(report.sources[0].file));
   const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
   pending.catch(()=>{});await dialog.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;
   assert.deepEqual(imported.rejected,[]);assert.equal(imported.photoIds.length,1);projectId=new URL(response.url()).pathname.split('/')[4];
   for(const id of imported.ingestJobIds)await terminal(id);
   const photos=(await read('/projects/'+projectId+'/photos')).items;assert.equal(photos.length,1);photo=photos[0];assert.equal(photo.id,imported.photoIds[0]);
   await dialog.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photo.id);await loaded();
   report.initialRecipe=(await formal()).currentRevision.recipe;assert.equal(report.initialRecipe.source.photoId,photo.id);assert.equal(report.initialRecipe.source.originalSha256,report.sources[0].sha256);
   assert.ok(!Object.hasOwn(report.initialRecipe.detail,'clarityMethod'));report.originalBefore=originalBlob();
   return {projectId,photoId:photo.id,ingestJobs:imported.ingestJobIds,attempts:imported.ingestJobIds.map(attempts),source:report.initialRecipe.source,capabilityGeneration:1};
 });
 await check('studio-live-clarity',()=>modeScenario('studio',0.4));
 await check('creative-live-clarity',()=>modeScenario('creative',0.7));
 phase='restart';
 await check('same-jar-restart-replay',async()=>{
   const before=await formal();await stop();nonce=await start();assert.notEqual(nonce,firstNonce);await page.reload();await loaded();
   assert.deepEqual(formalIdentity(await formal()),formalIdentity(before));assert.equal(await draft(),null);report.restart={sameJarSha256:hash(jar),restarts:1,formalUnchanged:true,cleanDraft:true,replays:[]};
   for(const mode of report.modes)for(const variant of ['legacy','zero','protected']){
     const revision=mode.saved[variant].after.currentRevision;
     if(variant==='legacy')assert.ok(!Object.hasOwn(revision.recipe.detail,'clarityMethod'));
     else assert.equal(revision.recipe.detail.clarityMethod,METHOD);
     const persisted=(await read('/photos/'+photo.id+'/revisions')).items.find(r=>r.id===revision.id);assert.ok(persisted);assert.deepEqual(persisted.recipe,revision.recipe);
     const preview=await replay(mode.mode+'-'+variant+'-restart-preview',revision,'PREVIEW');
     const exported=await replay(mode.mode+'-'+variant+'-restart-export',revision,'EXPORT');
     report.restart.replays.push({mode:mode.mode,variant,revisionId:revision.id,recipe:revision.recipe,preview,export:exported,
       previewPixelComparison:equalPixels(mode.preview[variant],preview),exportPixelComparison:equalPixels(mode.exports[variant],exported)});write();
   }
   await screenshot('same-jar-restart');return {sameJarSha256:hash(jar),restarts:1,replayedRevisions:report.restart.replays.length,decodedRgbaEqual:true};
 });
 await check('bounded-real-worker-scope',async()=>{
   assert.deepEqual(report.pageErrors,[]);assert.equal(report.capabilities.length,2);assert.equal(generation,2);assert.equal(report.modes.length,2);
   const mutations=report.network.filter(r=>r.event==='mutation'&&r.phase!=='setup');
   assert.equal(mutations.filter(r=>r.method==='POST'&&r.path.endsWith('/revisions')).length,6,'Three explicit saves per mode');
   assert.equal(mutations.filter(r=>r.method==='POST'&&r.path.endsWith('/export-batches')).length,6,'Three UI exports per mode');
   assert.deepEqual(mutations.filter(r=>!(/\/(draft-previews|previews|revisions|export-batches)$/.test(r.path))),[],'No assistant Apply or unrelated mutation');
   for(const record of report.records){assert.equal(record.request.recipe.source.originalSha256,report.sources[0].sha256);assert.ok(record.attempts.some(a=>a.job_id===record.jobId&&a.state==='SUCCEEDED'&&a.worker_id.startsWith('cpu-')));}
   assert.deepEqual(originalBlob(),report.originalBefore);
   return {modes:2,saves:6,uiExports:6,restarts:1,applyCount:0,records:report.records.length,noHttpMocks:true,originalUnchanged:true};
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
