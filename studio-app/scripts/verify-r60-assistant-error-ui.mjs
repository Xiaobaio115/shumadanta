import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Usage: node scripts/verify-r60-assistant-error-ui.mjs <successful full-web report.json>
// HTTP fault injection only: never removes a font, mutates a job, or mocks a Worker artifact.
// No .run discovery, visible browser, desktop packaging, or product/build writes.
assert.ok(process.argv[2], 'A successful full-web build report is required');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function local(p) {
  const resolved=path.resolve(root,p), relative=path.relative(root,resolved);
  assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'Path must be inside project: '+p);
  let current=root;
  for(const part of relative.split(path.sep)) {current=path.join(current,part);if(fs.existsSync(current))assert.ok(!fs.lstatSync(current).isSymbolicLink(),'Linked path rejected: '+current);}
  return resolved;
}
const buildReport=local(process.argv[2]), build=JSON.parse(fs.readFileSync(buildReport,'utf8'));
assert.equal(build.status,'passed');
for(const flag of ['frontendInputsUnchanged','sourceCopyUnchanged','protectedBuildsUnchanged','officialDataUnchanged'])assert.equal(build[flag],true,flag);
assert.ok(build.webJar?.path&&build.webJar.sha256,'Full-web JAR identity required');
const jar=local(build.webJar.path);assert.equal(hash(jar),build.webJar.sha256);
const run=local('.run/r60-assistant-error-ui-'+randomUUID());fs.mkdirSync(run);
const data=path.join(run,'data');fs.mkdirSync(data);
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run,PYTHONDONTWRITEBYTECODE:'1'});
fs.copyFileSync(import.meta.filename,path.join(run,'runner.mjs'));
const require=createRequire(path.join(root,'frontend/package.json'));
const browserChildren=[],originalSpawn=childProcess.spawn;
childProcess.spawn=function(command,args,options){const child=originalSpawn.call(this,command,args,{...options,windowsHide:true});browserChildren.push(child);return child;};
const {chromium,expect}=require('@playwright/test');
const report={status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'One licensed small JPEG; professional and creative assistant failure guidance via candidate-only job GET HTTP injection; real Worker regeneration; one atomic draft apply and one undo per mode; one redo/save and same-JAR restart.',
  limits:['SYSTEM_FONT_UNAVAILABLE is injected into HTTP job GET responses, not an actual missing-font experiment.','No mask, RAW, culling, export, desktop, or inherited 18-workflow rerun.','Two candidate GET failures total; other failure codes remain existing test coverage.'],
  isolation:{headless:true,windowsHide:true,data:rel(data),automaticLoopbackPort:true,noRecursiveRunDiscovery:true},
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  runner:{file:rel(import.meta.filename),sha256:hash(import.meta.filename)},
  checks:[],lifecycle:[],network:[],injectedFailures:[],injectionCounts:{studio:0,creative:0,total:0},preservation:[],screenshots:[],pageErrors:[],modes:[],candidateCreates:[],records:[]};
const write=()=>fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir,accept=()=>true) {
  const absolute=local(dir);assert.ok(!rel(absolute).startsWith('.run/'),'Never recursively enumerate .run');
  const out={};if(!fs.existsSync(absolute))return out;
  function walk(d){for(const f of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    assert.ok(!f.isSymbolicLink(),'Linked input rejected');const p=path.join(d,f.name);
    if(f.isDirectory())walk(p);else if(accept(rel(p)))out[rel(p)]=hash(p);
  }}walk(absolute);return out;
}
const bytecode=p=>p.includes('/__pycache__/')||p.endsWith('.pyc');
const protectedBefore={};
const serviceDeadline=Date.now()+20*60*1000;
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
  const deadline=Math.min(Date.now()+timeout,serviceDeadline);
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
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r60.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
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

let photo,projectId,phase='setup',activeMode,interception,nonce;
const panel=()=>page.locator('.assistant-panel');
const frame=()=>page.locator('[data-testid="result-image-frame"] img').first();
const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),photo.id);
async function draftStores(){return page.evaluate(()=>{
 const pick=s=>Object.fromEntries(Object.entries(s).filter(([k])=>/^tart:(draft:|draft-copy:|tab-draft:)/.test(k)).sort(([a],[b])=>a.localeCompare(b)));
 return {local:pick(localStorage),session:pick(sessionStorage)};
});}
async function formal(){return {photo:await read('/photos/'+photo.id),revisions:await read('/photos/'+photo.id+'/revisions')};}
function formalIdentity(snapshot){const copy=structuredClone(snapshot);delete copy.photo.previewArtifactId;return copy;}
async function loaded(locator=frame()) {await expect(locator).toBeVisible({timeout:120000});await expect.poll(()=>locator.evaluate(img=>img.complete&&img.naturalWidth>0),{timeout:120000}).toBe(true);}
async function terminal(id){return until('real Worker job '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},180000);}
async function candidate(label,inject){
 const candidatePath='/api/v1/photos/'+photo.id+'/draft-previews';
 interception={label,inject,pending:true,jobId:null,hits:0};
 const responsePromise=page.waitForResponse(r=>new URL(r.url()).pathname===candidatePath&&r.request().method()==='POST',{timeout:30000});
 await panel().getByTestId('assistant-generate').click();
 const response=await responsePromise;assert.equal(response.status(),202);
 const ticket=(await response.json()).data,request=response.request().postDataJSON();
 assert.equal(interception.jobId,ticket.jobId,'Injection bound before candidate POST reaches UI');
 const record={mode:activeMode,label,ticket,request,httpStatus:response.status(),ifMatch:response.request().headers()['if-match']};
 report.candidateCreates.push(record);write();return record;
}
async function captureArtifact(job,label){
 assert.equal(job.state,'SUCCEEDED');const artifact=job.artifacts.find(a=>a.role==='PREVIEW');assert.ok(artifact,'Real Worker preview required');
 const response=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content',{signal:AbortSignal.timeout(10000)});assert.equal(response.status,200);
 const bytes=Buffer.from(await response.arrayBuffer()),sha256=createHash('sha256').update(bytes).digest('hex');assert.equal(sha256,artifact.sha256);
 const file=path.join(run,label+(artifact.mime==='image/png'?'.png':'.jpg'));fs.writeFileSync(file,bytes,{flag:'wx'});
 const record={file:rel(file),sha256,artifact,jobId:job.id,request:job.request,photoId:job.photoId,revisionId:job.revisionId};report.records.push(record);return record;
}
async function preserved(label,baseline){
 const actual={formal:await formal(),drafts:await draftStores(),canvas:await frame().getAttribute('src')};
 assert.deepEqual(actual,baseline,label+': candidate does not mutate draft/formal revision/editor preview');
 report.preservation.push({phase:label,unchanged:true,photoVersion:actual.formal.photo.version,revisionId:actual.formal.photo.currentRevisionId,formalSha256:digest(actual.formal),draftSha256:digest(actual.drafts),canvas:actual.canvas});write();
}

function comparePixels(a,b){
 const code = `import sys,json,hashlib,struct
from PIL import Image,ImageChops
paths=json.load(sys.stdin)
images=[Image.open(p) for p in paths]
rgba=[im.convert('RGBA') for im in images]
icc=[im.info.get('icc_profile',b'') for im in images]
pixels=[im.tobytes() for im in rgba]
different=[i for i,(x,y) in enumerate(zip(icc[0],icc[1])) if x!=y]
result={'decoder':'Pillow RGBA, no resize or tolerance','sizes':[list(im.size) for im in images],'pixelSha256':[hashlib.sha256(p).hexdigest() for p in pixels],'pixelsEqual':images[0].size==images[1].size and pixels[0]==pixels[1],'differentChannels':sum(x!=y for x,y in zip(pixels[0],pixels[1])),'icc':{'lengths':[len(c) for c in icc],'sha256':[hashlib.sha256(c).hexdigest() for c in icc],'differentByteOffsets':different,'creationDates':[list(struct.unpack('>6H',c[24:36])) if len(c)>=36 else None for c in icc],'equalExceptCreationDate':len(icc[0])==len(icc[1]) and icc[0][:24]+icc[0][36:]==icc[1][:24]+icc[1][36:]}}
print(json.dumps(result))`;
 const r=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:run,windowsHide:true,encoding:'utf8',input:JSON.stringify([local(a.file),local(b.file)]),timeout:15000});
 assert.equal(r.status,0,r.stderr);const result={candidateFile:a.file,appliedFile:b.file,fileSha256:[a.sha256,b.sha256],fileBytesEqual:a.sha256===b.sha256,...JSON.parse(r.stdout)};return result;
}
function dbCounts(){
 const code='import sqlite3,json,sys,pathlib\nc=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True)\nprint(json.dumps({t:c.execute("SELECT count(*) FROM "+t).fetchone()[0] for t in ["job","edit_revision"]}))';
 const r=spawnSync(python,['-B','-X','utf8','-c',code,path.join(data,'app.db')],{cwd:run,windowsHide:true,encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
async function stalePreviewRejected(record){
 const before=dbCounts(),beforeFormal=await formal();
 const response=await fetch(base+'/api/v1/photos/'+photo.id+'/draft-previews',{method:'POST',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'If-Match':'"'+(beforeFormal.photo.version+1)+'"'},body:JSON.stringify(record.request)});
 const body=await response.json();assert.equal(response.status,409,JSON.stringify(body));
 const after=dbCounts();assert.deepEqual(after,before,'Rejected stale preview creates no job or revision');assert.deepEqual(await formal(),beforeFormal);
 report.atomicBackend={kind:'real stale If-Match HTTP request; read-only isolated SQLite counts',status:response.status,body,before,after,unchanged:true};return report.atomicBackend;
}
async function verifyMode(mode){
 activeMode=mode;phase=mode+'-failure';
 await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:mode==='studio'?'专业工作室':'轻松创作',exact:true}).click();
 await expect(page).toHaveURL(new RegExp('#/'+mode+'/'));await loaded();
 await page.getByTestId('preview-quality').selectOption('EXACT');
 await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:120000});await loaded();
 if(!await panel().isVisible())await page.locator('.app-header').getByRole('button',{name:'AI 助手',exact:true}).click();
 await expect(panel()).toBeVisible();
 await panel().getByTestId('assistant-plan').selectOption(mode==='studio'?'NATURAL_BRIGHT':'WARM_PORTRAIT');
 const baseline={formal:await formal(),drafts:await draftStores(),canvas:await frame().getAttribute('src')};
 const baselineRecipe=baseline.formal.photo.currentRevision.recipe;
 const baselineResponse=await fetch(new URL(baseline.canvas,base),{signal:AbortSignal.timeout(10000)});assert.ok(baselineResponse.ok);
 const baselineFile=path.join(run,mode+'-baseline.jpg');fs.writeFileSync(baselineFile,Buffer.from(await baselineResponse.arrayBuffer()),{flag:'wx'});
 const baselineArtifact={file:rel(baselineFile),sha256:hash(baselineFile)};
 assert.equal(await draft(),null,'Each mode starts with clean draft');
 const result={mode,baseline,baselineArtifact,applyCount:0,undoCount:0};report.modes.push(result);
 await check(mode+': candidate-only HTTP FAILED error has Chinese recovery guidance without mutations',async()=>{
   result.failedCandidate=await candidate(mode+'-injected',true);
   await expect(panel().getByTestId('assistant-status')).toContainText('系统字体（微软雅黑）缺失或无法读取');
   await expect(panel().getByTestId('assistant-status')).toContainText('关闭文字图层');
   await expect(panel().getByTestId('assistant-status')).toContainText('修复系统字体后重试');
   await expect(panel().getByTestId('assistant-status')).toContainText('候选未写入草稿；处理后请重新生成');
   await expect(panel().getByTestId('assistant-apply')).toBeDisabled();
   await expect(panel().getByRole('button',{name:'撤销草稿操作',exact:true})).toBeDisabled();
   await expect(panel().getByTestId('assistant-preview')).toHaveCount(0);
   assert.equal(interception.hits,1);assert.equal(report.injectionCounts[mode],1);
   result.errorText=await panel().getByTestId('assistant-status').innerText();
   result.actualFirstJob=await terminal(result.failedCandidate.ticket.jobId);
   assert.notEqual(result.actualFirstJob.errorCode,'SYSTEM_FONT_UNAVAILABLE','Injected failure never written to backend');
   await preserved(mode+' injected failure',baseline);await screenshot(mode+'-font-http-failure');
   return {jobId:result.failedCandidate.ticket.jobId,injectedHTTPResponses:1,realBackendState:result.actualFirstJob.state,chineseRecovery:result.errorText,applyDisabled:true,unchanged:true};
 });
 interception=null;phase=mode+'-real-regenerate';
 await check(mode+': removing HTTP injection produces a new real Worker candidate',async()=>{
   result.realCandidate=await candidate(mode+'-real',false);
   assert.notEqual(result.realCandidate.ticket.jobId,result.failedCandidate.ticket.jobId);
   await expect(panel().getByTestId('assistant-apply')).toBeEnabled({timeout:180000});await loaded(panel().getByTestId('assistant-preview'));
   const job=await terminal(result.realCandidate.ticket.jobId),ticket=result.realCandidate.ticket;
   assert.equal(job.photoId,photo.id);assert.equal(job.revisionId,ticket.revisionId);assert.equal(job.request.basisRevisionId,ticket.revisionId);assert.equal(job.request.draftHash,ticket.draftHash);assert.equal(job.request.renderKey,ticket.renderKey);assert.equal(job.request.previewQuality,'EXACT');
   assert.deepEqual(job.request.recipe,result.realCandidate.request.recipe);
   result.artifact=await captureArtifact(job,mode+'-real-candidate');
   const preview=await panel().getByTestId('assistant-preview').getAttribute('src');assert.ok(preview.includes(result.artifact.artifact.id));assert.notEqual(preview,baseline.canvas);
   const baselineResponse=await fetch(new URL(baseline.canvas,base),{signal:AbortSignal.timeout(10000)});assert.ok(baselineResponse.ok);
   const baselineHash=createHash('sha256').update(Buffer.from(await baselineResponse.arrayBuffer())).digest('hex');assert.notEqual(result.artifact.sha256,baselineHash,'Candidate bytes differ from saved baseline');
   const color=job.request.recipe.colorNodes[0].params;assert.equal(color.exposureEv,mode==='studio'?.3:.15);assert.equal(job.request.recipe.detail.denoise,mode==='studio'?.1:.18);
   await preserved(mode+' real candidate ready',baseline);await screenshot(mode+'-real-candidate-ready');
   return {jobId:job.id,artifactId:result.artifact.artifact.id,sha256:result.artifact.sha256,baselineSha256:baselineHash,identityMatched:true,previewQuality:'EXACT',draftUnchanged:true};
 });
 interception=null;phase=mode+'-apply';
 await check(mode+': one confirmation applies whole recipe and one undo restores it',async()=>{
   const readCount=report.network.length;
   const appliedPending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/photos/'+photo.id+'/draft-previews');
   await panel().getByTestId('assistant-apply').click();result.applyCount++;
   await expect(panel().getByTestId('assistant-status')).toContainText('方案已写入草稿');
   await expect(panel().getByTestId('assistant-apply')).toBeDisabled();
   const applied=await until('applied draft persistence',async()=>{const d=await draft();return d?.draftHash===result.realCandidate.ticket.draftHash&&d;});
   assert.deepEqual(applied.recipe,result.realCandidate.request.recipe);assert.notDeepEqual(applied.recipe,baselineRecipe);
   assert.deepEqual(await formal(),baseline.formal,'Apply only writes local draft');
   assert.ok(report.network.slice(readCount).some(r=>r.method==='GET'&&r.path==='/api/v1/photos/'+photo.id),'Confirmation checks actual backend version');
   const appliedResponse=await appliedPending;assert.equal(appliedResponse.status(),202);const appliedTicket=(await appliedResponse.json()).data;
   assert.equal(appliedTicket.previewQuality,'EXACT');assert.equal(appliedTicket.draftHash,result.realCandidate.ticket.draftHash);assert.equal(appliedTicket.renderKey,result.realCandidate.ticket.renderKey);
   const appliedJob=await terminal(appliedTicket.jobId);assert.equal(appliedJob.photoId,photo.id);assert.equal(appliedJob.revisionId,result.realCandidate.ticket.revisionId);assert.equal(appliedJob.request.previewQuality,'EXACT');assert.deepEqual(appliedJob.request.recipe,applied.recipe);assert.equal(appliedJob.request.draftHash,applied.draftHash);assert.equal(appliedJob.request.renderKey,appliedTicket.renderKey);
   result.appliedArtifact=await captureArtifact(appliedJob,mode+'-applied-editor');result.appliedTicket=appliedTicket;
   await until('applied editor exact artifact identity',async()=>String(await frame().getAttribute('src')).includes(result.appliedArtifact.artifact.id));await loaded();
   result.pixelComparison=comparePixels(result.artifact,result.appliedArtifact);write();
   assert.equal(result.pixelComparison.pixelsEqual,true,'Decoded candidate and applied RGBA pixels are exactly equal');assert.equal(result.pixelComparison.differentChannels,0);
   assert.equal(result.pixelComparison.icc.equalExceptCreationDate,true,'ICC identity differs at most in creation date');
   result.appliedDraft=applied;await screenshot(mode+'-single-apply');
   await panel().getByRole('button',{name:'撤销草稿操作',exact:true}).click();result.undoCount++;
   await until('one undo clears clean-baseline draft',async()=>await draft()===null);
   await expect(panel().getByRole('button',{name:'撤销草稿操作',exact:true})).toBeDisabled();
   await expect(panel().getByRole('button',{name:'重做草稿操作',exact:true})).toBeEnabled();
   await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:120000});await loaded();
   const restoredUrl=await frame().getAttribute('src');assert.ok(restoredUrl&&!restoredUrl.includes(result.appliedArtifact.artifact.id),'Undo replaces applied artifact');
   const restoredResponse=await fetch(new URL(restoredUrl,base),{signal:AbortSignal.timeout(10000)});assert.ok(restoredResponse.ok);
   const restoredFile=path.join(run,mode+'-undo-restored.jpg');fs.writeFileSync(restoredFile,Buffer.from(await restoredResponse.arrayBuffer()),{flag:'wx'});
   result.undoPixelComparison=comparePixels(baselineArtifact,{file:rel(restoredFile),sha256:hash(restoredFile)});assert.equal(result.undoPixelComparison.pixelsEqual,true,'Single undo exactly restores baseline pixels');
   result.afterUndoFormal=await formal();assert.deepEqual(formalIdentity(result.afterUndoFormal),formalIdentity(baseline.formal),'Undo preserves complete formal revision/photo identity; computed latest preview may be regenerated');assert.deepEqual(await draftStores(),baseline.drafts);
   await screenshot(mode+'-single-undo');
   return {applyCount:result.applyCount,undoCount:result.undoCount,wholeRecipeApplied:true,appliedImageSha256:result.appliedArtifact.sha256,pixelComparison:result.pixelComparison,baselineRestored:true,formalUnchanged:true,undoDisabledAfterSingleUndo:true};
 });
 return result;
}
write();console.log('R60 assistant run: '+run);
try {
 await check('candidate build, product sources, Worker and licensed input are hash-bound',async()=>{
   for(const d of ['data','backend/target','frontend/dist'])protectedBefore[d]=manifest(d);report.protectedBefore=protectedBefore;
   report.workerSources=manifest('worker/studio_worker',p=>!bytecode(p));report.workerBytecodeBefore=manifest('worker/studio_worker',bytecode);
   report.workerRuntime={python:rel(python),pythonSha256:hash(python),cwd:'worker',module:'studio_worker',bytecodeDisabled:true};
   report.modelHashes=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(local('worker/models/'+n))]));
   report.sourceInputs={...build.frontendInputs};assert.ok(Object.keys(report.sourceInputs).length>0);
   for(const [p,h] of Object.entries(report.sourceInputs))assert.equal(hash(local(p)),h,'Frontend build/source identity '+p);
   const prefix=build.runDir+'/source/';report.backendSourceBindings=[];
   for(const [p,h] of Object.entries(build.inputs)){
     assert.equal(hash(local(p)),h,'Frozen build input '+p);
     if(p.startsWith(prefix+'backend/src/')&&!p.startsWith(prefix+'backend/src/main/resources/static/')) {const current=p.slice(prefix.length);assert.equal(hash(local(current)),h,'Current backend source '+current);report.sourceInputs[current]=h;report.backendSourceBindings.push({current,frozen:p,sha256:h});}
   }
   assert.ok(report.backendSourceBindings.length>0);report.productInputs={...manifest('frontend/src'),...manifest('backend/src')};
   for(const [p,h] of Object.entries(report.productInputs))assert.equal(report.sourceInputs[p],h,'Every product source is represented by build '+p);
   const manifestFile=local('verification/r25-samples/manifest.json'),sourceManifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
   const sample=sourceManifest.samples.find(s=>s.filename==='closed-eyes-hat.jpg'&&s.status==='downloaded');assert.ok(sample);assert.equal(hash(local(sample.localPath)),sample.sha256);
   report.sources=[{file:sample.localPath,sha256:sample.sha256,license:sample.license,author:sample.author,sourceUrl:sample.pageUrl,manifest:rel(manifestFile),manifestSha256:hash(manifestFile)}];
   return {jarSha256:hash(jar),sourceFiles:Object.keys(report.sourceInputs).length,workerFiles:Object.keys(report.workerSources).length,inputSha256:sample.sha256};
 });
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 base='http://127.0.0.1:'+port;report.base=base;nonce=await start();const firstNonce=nonce;
 browser=await chromium.launch({channel:'msedge',headless:true,timeout:30000});report.browser={version:browser.version(),channel:'msedge',headless:true,windowsHide:true};
 page=await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});page.setDefaultTimeout(25000);page.setDefaultNavigationTimeout(30000);
 page.on('pageerror',e=>report.pageErrors.push(String(e)));
 page.on('request',r=>{const u=new URL(r.url());if(u.origin===base&&u.pathname.startsWith('/api/v1/'))report.network.push({phase,method:r.method(),path:u.pathname,event:['GET','HEAD'].includes(r.method())?'read':'mutation',at:new Date().toISOString()});});
 // Pass-through POST capture establishes job identity before any browser polling can occur.
 await page.route('**/api/v1/photos/*/draft-previews',async route=>{
   const target=interception;
   if(route.request().method()!=='POST'||!target?.pending)return route.continue();
   try {target.pending=false;const response=await route.fetch({timeout:20000,maxRetries:0}),envelope=await response.json();assert.equal(response.status(),202);target.jobId=envelope.data.jobId;assert.ok(target.jobId);await route.fulfill({response});}
   catch(e){report.pageErrors.push('candidate capture: '+String(e));await route.abort();}
 });
 await page.route('**/api/v1/jobs/*',async route=>{
   const target=interception,request=route.request(),pathname=new URL(request.url()).pathname;
   if(request.method()!=='GET'||!target?.inject||pathname!=='/api/v1/jobs/'+target.jobId)return route.continue();
   try {
     assert.equal(target.hits,0,'Only one injected candidate GET per mode');
     const response=await route.fetch({timeout:20000,maxRetries:0}),envelope=await response.json();assert.equal(response.status(),200);assert.equal(envelope.data.id,target.jobId);
     const actual=envelope.data,synthetic={...actual,state:'FAILED',errorCode:'SYSTEM_FONT_UNAVAILABLE',errorDetails:{verification:'R60 candidate job GET HTTP fault injection; no system font removed'},artifacts:[]};
     target.hits++;report.injectionCounts[activeMode]++;report.injectionCounts.total++;
     report.injectedFailures.push({mode:activeMode,phase,kind:'HTTP_RESPONSE_FAULT_INJECTION',method:'GET',path:pathname,httpStatus:200,jobId:actual.id,realBackendState:actual.state,injectedState:'FAILED',errorCode:synthetic.errorCode,identity:{photoId:actual.photoId,revisionId:actual.revisionId,draftHash:actual.request.draftHash,renderKey:actual.request.renderKey},at:new Date().toISOString()});
     write();await route.fulfill({response,json:{...envelope,data:synthetic}});
   }catch(e){report.pageErrors.push('HTTP injection: '+String(e));await route.abort();}
 });
 await check('one existing licensed small JPEG imports through actual candidate JAR and Worker',async()=>{
   await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog');
   await d.getByLabel('项目名称',{exact:true}).fill('R60 助手错误恢复有界验证');await d.locator('input[type="file"]').setInputFiles(local(report.sources[0].file));
   const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
   await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());
   const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,1);projectId=new URL(response.url()).pathname.split('/')[4];
   for(const id of result.ingestJobIds)await terminal(id);
   const photos=(await read('/projects/'+projectId+'/photos')).items;assert.equal(photos.length,1);photo=photos[0];assert.equal(photo.id,result.photoIds[0]);
   await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photo.id);await loaded();
   return {projectId,photoId:photo.id,ingestJobs:result.ingestJobIds,inputSha256:report.sources[0].sha256};
 });
 await verifyMode('studio');const creative=await verifyMode('creative');
 phase='backend-atomic-rejection';await check('backend stale preview rejection atomically creates neither job nor revision',()=>stalePreviewRejected(creative.realCandidate));
 phase='save-once';
 await check('one redo and one explicit save creates exactly one formal revision',async()=>{
   const before=await formal();await panel().getByRole('button',{name:'重做草稿操作',exact:true}).click();
   await until('redo restored candidate',async()=>{const d=await draft();return d?.draftHash===creative.realCandidate.ticket.draftHash;});
   await page.getByRole('dialog',{name:'AI 助手',exact:true}).getByRole('button',{name:'关闭对话框',exact:true}).click();
   const pending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/photos/'+photo.id+'/revisions');
   await page.getByRole('button',{name:'保存版本',exact:true}).click();const response=await pending;assert.ok(response.ok());
   const saved=await formal();assert.equal(saved.revisions.items.length,before.revisions.items.length+1);assert.equal(saved.photo.version,before.photo.version+1);assert.notEqual(saved.photo.currentRevisionId,before.photo.currentRevisionId);
   assert.deepEqual(saved.photo.currentRevision.recipe,creative.realCandidate.request.recipe);await until('saved draft cleared',async()=>await draft()===null);
   report.saved={before,after:saved,redoCount:1,saveCount:1};await screenshot('saved-single-assistant-revision');return {revisionId:saved.photo.currentRevisionId,revisionDelta:1,versionDelta:1,saveCount:1,redoCount:1};
 });
 phase='restart';
 await check('same candidate JAR restart preserves only the deliberately saved assistant revision',async()=>{
   await stop();nonce=await start();assert.notEqual(nonce,firstNonce);await page.reload();await loaded();
   assert.deepEqual(formalIdentity(await formal()),formalIdentity(report.saved.after));assert.equal(await draft(),null);
   await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await loaded();assert.deepEqual(await formal(),report.saved.after);
   await screenshot('same-jar-restart-saved-revision');return {sameJarSha256:hash(jar),revisionId:report.saved.after.photo.currentRevisionId,formalUnchanged:true,cleanDraft:true};
 });
 await check('bounded scope and exact injection/mutation totals',async()=>{
   assert.deepEqual(report.injectionCounts,{studio:1,creative:1,total:2});assert.equal(report.candidateCreates.length,4);
   const mutations=report.network.filter(r=>r.event==='mutation'&&r.phase!=='setup');
   const saves=mutations.filter(r=>r.method==='POST'&&r.path.endsWith('/revisions'));assert.equal(saves.length,1);assert.equal(saves[0].phase,'save-once');
   assert.deepEqual(mutations.filter(r=>!(/\/(draft-previews|previews|revisions)$/.test(r.path))),[]);
   assert.deepEqual(report.pageErrors,[]);return {candidateCreates:4,injectedFailures:2,modes:2,applies:2,undos:2,redoes:1,saves:1,restarts:1};
 });
 report.status='passed';
} catch(e){report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
 try {
   report.browserIdentities=processes({op:'remember',parent:process.pid,pids:browserChildren.filter(c=>c.exitCode===null&&c.signalCode===null).map(c=>c.pid),known:[]});
   if(browser)await browser.close();report.browserCleanup=processes({op:'stop',known:report.browserIdentities});
 }catch(e){report.status='failed';report.browserCleanupError=String(e);}
 childProcess.spawn=originalSpawn;
 try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}report.identities=identities;
 try {
   report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore))report.protectedUnchanged[d]=JSON.stringify(manifest(d))===JSON.stringify(m);
   report.workerSourcesUnchanged=JSON.stringify(manifest('worker/studio_worker',p=>!bytecode(p)))===JSON.stringify(report.workerSources);
   report.workerBytecodeAfter=manifest('worker/studio_worker',bytecode);report.workerBytecodeUnchanged=JSON.stringify(report.workerBytecodeAfter)===JSON.stringify(report.workerBytecodeBefore);
   report.modelHashesUnchanged=Object.entries(report.modelHashes||{}).every(([n,h])=>hash(local('worker/models/'+n))===h);
   report.jarUnchanged=hash(jar)===report.build.jarSha256;report.buildReportUnchanged=hash(buildReport)===report.build.sha256;report.runnerUnchanged=hash(import.meta.filename)===report.runner.sha256;
   report.inputSampleUnchanged=!!report.sources?.length&&report.sources.every(s=>hash(local(s.file))===s.sha256&&hash(local(s.manifest))===s.manifestSha256);
   report.sourceInputsUnchanged=!!report.sourceInputs&&Object.entries(report.sourceInputs).every(([p,h])=>hash(local(p))===h);
   report.productSourcesUnchanged=JSON.stringify({...manifest('frontend/src'),...manifest('backend/src')})===JSON.stringify(report.productInputs);
   report.injectionScopeVerified=report.injectedFailures.length===2&&report.injectedFailures.every(f=>f.method==='GET'&&f.kind==='HTTP_RESPONSE_FAULT_INJECTION'&&report.candidateCreates.some(c=>c.mode===f.mode&&c.label.endsWith('-injected')&&c.ticket.jobId===f.jobId));
   if(!report.injectionScopeVerified)report.status='failed';
   report.workerRuntimeUnchanged=hash(python)===report.workerRuntime?.pythonSha256;
   for(const [key,value] of Object.entries(report))if(key.endsWith('Unchanged')&&typeof value==='boolean'&&!value)report.status='failed';
   if(Object.values(report.protectedUnchanged).some(v=>!v)||Object.keys(report.protectedUnchanged).length!==3)report.status='failed';
 }catch(e){report.status='failed';report.protectionError=String(e);}
 report.finishedAt=new Date().toISOString();write();
 const reportDir=local('verification/r60-assistant-runtime');if(!fs.existsSync(reportDir))fs.mkdirSync(reportDir);
 const published=path.join(reportDir,path.basename(run)+'.json');fs.copyFileSync(path.join(run,'report.json'),published,fs.constants.COPYFILE_EXCL);
 console.log(JSON.stringify({report:rel(path.join(run,'report.json')),publishedReport:rel(published),status:report.status,checks:report.checks.length,injectionCounts:report.injectionCounts,jarSha256:report.build.jarSha256,browserRemaining:report.browserCleanup?.remaining,cleanupError:report.cleanupError}));
}
process.exitCode=report.status==='passed'?0:1;
