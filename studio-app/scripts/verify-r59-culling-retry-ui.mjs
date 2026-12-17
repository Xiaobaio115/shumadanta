import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r59-culling-retry-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.equal(build.frontendInputsUnchanged,true);
assert.equal(build.protectedBuildsUnchanged,true);
assert.equal(build.officialDataUnchanged,true);
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r59-culling-retry-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
// Playwright's launcher omits windowsHide; enforce it inside this runner only.
const browserChildren=[];
const originalSpawn=childProcess.spawn;
childProcess.spawn=function(command,args,options) {
  const child=originalSpawn.call(this,command,args,{...options,windowsHide:true});
  browserChildren.push(child);return child;
};
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'One licensed portrait; real landmark success, one explicit-recheck create HTTP 503, real retry success, saved decision and draft across same-JAR restart',
  limits:['One create HTTP failure only; latest/capability failure branches remain unit-test coverage','No accuracy claim or old culling matrix; headless browser, no desktop packaging'],
  isolation:{headless:true,windowsHide:true,data:rel(data),automaticLoopbackPort:true},
  network:[],injectedFailures:[],preservation:[],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],landmarkCreates:[],records:[]};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {assert.notEqual(f.name.toLowerCase(),'contact.jpg');out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
const protectedBefore={};
for(const d of ['data','backend/target','frontend/dist']) protectedBefore[d]=manifest(path.join(root,d));
report.protectedBefore=protectedBefore;
report.workerSources=manifest(path.join(root,'worker/studio_worker'));
report.workerRuntime={python:rel(python),pythonSha256:hash(python),cwd:'worker',module:'studio_worker',bytecodeDisabled:true};
report.runner={file:rel(import.meta.filename),sha256:hash(import.meta.filename)};
const hook='frontend/src/composables/useCullingFaces.ts';
assert.equal(hash(path.join(root,hook)),build.frontendInputs[hook],'Fixed hook matches final build input');
report.fixedHook={path:hook,sha256:hash(path.join(root,hook))};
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
  assert.equal(hash(jar),report.build.jarSha256,'Same final JAR at every start');
  assert.deepEqual(manifest(path.join(root,'worker/studio_worker')),report.workerSources,'Same worker at every start');
  for(const [n,h] of Object.entries(report.modelHashes))assert.equal(hash(path.join(root,'worker/models',n)),h,'Same model at every start');
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r59.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
  report.lifecycle.push({event:'ready',generation,jarSha256:hash(jar),port,backendPid:child.pid,workerOnline:true,workerConfigured:true});write();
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
async function check(name,fn) {const result=await fn();report.checks.push({name,passed:true,at:new Date().toISOString(),result});write();console.log('passed: '+name);}
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
const cullDialog = () => page.getByRole('dialog',{name:'辅助选片',exact:true});
const compare = () => page.getByRole('dialog',{name:'原始代理比对',exact:true});
const panel = id => compare().locator('.culling-face-review[data-photo-id="'+id+'"]');
async function closeCompare() {await compare().getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(compare()).toHaveCount(0);}
async function openCompare(photo) {
  await cullDialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'查看原始代理 '+photo.displayName,exact:true}).click();
  await expect(compare()).toBeVisible();await compare().getByLabel('比对参考照片').selectOption('');
}
async function drafts() {
  return page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([key])=>key.startsWith('tart:draft:')).sort(([a],[b])=>a.localeCompare(b))));
}
let projectId,photo,culling,baseline,firstJob,retryJob,phase='setup';
const createResponses=[];
function createResponse() {
  return page.waitForResponse(r=>r.url()===base+'/api/v1/photos/'+photo.id+'/face-landmarks'&&r.request().method()==='POST',{timeout:30000});
}
async function realCreate(response) {
  assert.ok(response.ok(),'Real landmark creation must succeed');
  const job=(await response.json()).data;
  assert.ok(job.jobId);createResponses.push({phase,status:response.status(),job});write();return job;
}
async function completed() {
  await expect(panel(photo.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible({timeout:180000});
  await expect(panel(photo.id).locator('svg')).toBeVisible();
  const job=await read('/photos/'+photo.id+'/face-landmarks');
  assert.equal(job.state,'SUCCEEDED');assert.ok(job.detection.faces.length>0);
  assert.equal(job.detection.sourceSha256,report.sources[0].sha256);
  report.records.push({phase,jobId:job.jobId,state:job.state,sourceSha256:job.detection.sourceSha256,faces:job.detection.faces.length});
  remember();return job;
}
async function snapshot() {
  return {culling:await read('/culling-runs/'+culling.id),drafts:await drafts(),photo:await read('/photos/'+photo.id),revisions:await read('/photos/'+photo.id+'/revisions')};
}
async function preserved(label) {
  const actual=await snapshot();assert.deepEqual(actual,baseline,label+': decisions, culling version, drafts, photo and saved revisions unchanged');
  report.preservation.push({phase:label,unchanged:true,cullingVersion:actual.culling.version,decisions:actual.culling.items.map(i=>({photoId:i.photoId,decision:i.decision})),draftSha256:createHash('sha256').update(JSON.stringify(actual.drafts)).digest('hex')});write();
}
write();console.log('R59 culling retry run: '+run);
try {
  const manifestFile=path.join(root,'verification/r25-samples/manifest.json');
  const sourceManifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const sample=sourceManifest.samples.find(s=>s.filename==='closed-eyes-hat.jpg'&&s.status==='downloaded');
  assert.ok(sample);assert.equal(sample.localPath,'verification/r25-samples/closed-eyes-hat.jpg');
  assert.equal(hash(path.join(root,sample.localPath)),sample.sha256);
  report.sources=[{file:sample.localPath,sha256:sample.sha256,license:sample.license,author:sample.author,sourceUrl:sample.pageUrl,manifest:rel(manifestFile),manifestSha256:hash(manifestFile)}];
  report.modelHashes=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(path.join(root,'worker/models',n))]));
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  base='http://127.0.0.1:'+port;report.base=base;
  const firstNonce=await start();
  browser=await chromium.launch({channel:'msedge',headless:true});
  report.browser={version:browser.version(),channel:'msedge',headless:true,windowsHide:true};
  page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  page.on('request',r=>{
    const pathname=new URL(r.url()).pathname;
    if(r.method()==='POST'&&/\/face-landmarks$/.test(pathname))report.landmarkCreates.push({phase,path:pathname,at:new Date().toISOString()});
    if(phase!=='setup'&&!['GET','HEAD'].includes(r.method()))report.network.push({phase,event:'mutation',method:r.method(),path:pathname});
  });
  page.on('response',r=>{
    const pathname=new URL(r.url()).pathname;
    if(pathname.includes('/face-landmarks')||pathname==='/api/v1/system/capabilities')report.network.push({phase,event:'response',method:r.request().method(),path:pathname,status:r.status(),at:new Date().toISOString()});
  });
  await check('isolated licensed import, saved manual KEEP and nonempty draft baseline',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog');
    await d.getByLabel('项目名称',{exact:true}).fill('R59 重查失败后重试最小验收');
    await d.locator('input[type="file"]').setInputFiles(path.join(root,sample.localPath));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());
    const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,1);projectId=new URL(response.url()).pathname.split('/')[4];
    for(const id of result.ingestJobIds)await until('ingest',async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';},180000);
    const photos=(await read('/projects/'+projectId+'/photos')).items;assert.equal(photos.length,1);photo=photos[0];
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photo.id);
    await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});
    await page.getByLabel('曝光数值',{exact:true}).fill('0.3');await page.getByLabel('曝光数值',{exact:true}).press('Tab');
    await until('nonempty shared draft',async()=>JSON.stringify(await drafts()).includes('exposure'));
    await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'辅助选片',exact:true}).click();await expect(cullDialog()).toBeVisible();
    const created=page.waitForResponse(r=>r.url().endsWith('/culling-runs')&&r.request().method()==='POST');
    await cullDialog().getByRole('button',{name:'开始分析',exact:true}).click();const cResponse=await created;assert.ok(cResponse.ok());culling=(await cResponse.json()).data;
    culling=await until('culling analysis',async()=>{const c=await read('/culling-runs/'+culling.id);assert.ok(!['FAILED','PARTIAL','CANCELLED'].includes(c.state),JSON.stringify(c));return c.state==='SUCCEEDED'&&c;},180000);
    assert.equal(culling.items.length,1);assert.equal(culling.items[0].decision,'UNREVIEWED');
    const tile=cullDialog().getByTestId('culling-photo-'+photo.id);await expect(tile).toBeVisible();
    await tile.getByRole('button',{name:'保留',exact:true}).click();
    await until('manual KEEP persisted',async()=>(await read('/culling-runs/'+culling.id)).items[0].decision==='KEEP');
    await expect(cullDialog().getByText('决定保存于本机项目',{exact:true})).toBeVisible();
    baseline=await snapshot();assert.ok(Object.keys(baseline.drafts).length>0);
    report.baseline=baseline;phase='initial-real-create';await openCompare(photo);
    return {projectId,photoId:photo.id,cullingRunId:culling.id,decision:'KEEP',draftKeys:Object.keys(baseline.drafts)};
  });
  await check('first face check creates and completes one real worker job',async()=>{
    const pending=createResponse();await panel(photo.id).getByRole('button',{name:'检查人脸',exact:true}).click();
    const created=await realCreate(await pending);firstJob=await completed();assert.equal(firstJob.jobId,created.jobId);
    assert.equal(report.landmarkCreates.length,1);await preserved('initial success');
    return {jobId:firstJob.jobId,state:firstJob.state,faces:firstJob.detection.faces.length};
  });
  await check('explicit recheck fails only one create with HTTP 503 and leaves old SUCCEEDED untouched',async()=>{
    phase='explicit-recheck-injected-failure';
    const url=base+'/api/v1/photos/'+photo.id+'/face-landmarks';let injected=0;
    await page.route(url,async route=>{
      if(route.request().method()==='POST'&&injected===0) {
        injected++;report.injectedFailures.push({phase,method:'POST',url,status:503,forwardedToBackend:false,at:new Date().toISOString()});
        await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'R59_CREATE_ONCE',message:'R59 单次重查创建失败',retryable:true}})});
      } else await route.continue();
    });
    const pending=createResponse();await panel(photo.id).getByRole('button',{name:'重新检查',exact:true}).click();
    assert.equal((await pending).status(),503);
    await expect(panel(photo.id).getByRole('alert')).toHaveText('R59 单次重查创建失败');
    await expect(panel(photo.id).getByRole('button',{name:'重试人脸检查',exact:true})).toBeEnabled();
    await expect(panel(photo.id).getByText('检查完成，请结合原图复核。',{exact:true})).toHaveCount(0);
    await expect(panel(photo.id).locator('svg')).toHaveCount(0);
    assert.equal(injected,1);assert.equal(report.landmarkCreates.length,2);
    assert.deepEqual(await read('/photos/'+photo.id+'/face-landmarks'),firstJob);
    await page.unroute(url);await preserved('single injected create failure');await screenshot('create-failed-retry-available');
    return {httpStatus:503,injectedRequests:injected,oldJobId:firstJob.jobId,oldState:'SUCCEEDED',errorShown:true};
  });
  await check('retry performs real create and completes a new job instead of accepting old SUCCEEDED',async()=>{
    phase='retry-real-create';
    const pending=createResponse();await panel(photo.id).getByRole('button',{name:'重试人脸检查',exact:true}).click();
    const created=await realCreate(await pending);assert.notEqual(created.jobId,firstJob.jobId);
    retryJob=await completed();assert.equal(retryJob.jobId,created.jobId);assert.notEqual(retryJob.jobId,firstJob.jobId);
    assert.equal(report.landmarkCreates.length,3);assert.equal(createResponses.length,2);
    assert.equal(report.injectedFailures.length,1);report.realCreateResponses=createResponses;
    await preserved('retry success');await screenshot('retry-new-job-completed');
    await closeCompare();await expect(cullDialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'保留',exact:true})).toHaveAttribute('aria-pressed','true');
    return {beforeJobId:firstJob.jobId,afterJobId:retryJob.jobId,attempts:3,realCreates:2,injectedFailures:1};
  });
  await check('same final JAR restart preserves saved decision, draft and latest real landmark job',async()=>{
    phase='restart';await cullDialog().getByRole('button',{name:'关闭对话框',exact:true}).click();
    await stop();const nonce=await start();assert.notEqual(nonce,firstNonce);
    await page.reload();await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});
    await preserved('restart and page reload');assert.deepEqual(await read('/photos/'+photo.id+'/face-landmarks'),retryJob);
    await page.getByRole('button',{name:'辅助选片',exact:true}).click();await expect(cullDialog()).toBeVisible();
    await cullDialog().getByLabel('选片历史').selectOption(culling.id);
    await expect(cullDialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'保留',exact:true})).toHaveAttribute('aria-pressed','true');
    await openCompare(photo);const creates=report.landmarkCreates.length;
    await panel(photo.id).getByRole('button',{name:'检查人脸',exact:true}).click();
    const reused=await completed();assert.equal(reused.jobId,retryJob.jobId);assert.equal(report.landmarkCreates.length,creates);
    await preserved('reopened saved history');await screenshot('restart-saved-keep');
    await closeCompare();await cullDialog().getByRole('button',{name:'关闭对话框',exact:true}).click();
    return {sameJarSha256:hash(jar),savedDecision:'KEEP',draftUnchanged:true,reusedJobId:reused.jobId,noNewCreate:true};
  });
  const unwantedMutations=report.network.filter(r=>r.event==='mutation'&&(/\/culling-runs\//.test(r.path)||/\/revisions$|\/organization$/.test(r.path)));
  assert.deepEqual(unwantedMutations,[],'No decision/revision/organization writes during verification');
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {
  report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);
} finally {
  try {
    report.browserIdentities=processes({op:'remember',parent:process.pid,pids:browserChildren.filter(c=>c.exitCode===null&&c.signalCode===null).map(c=>c.pid),known:[]});
    if(browser)await browser.close();
    report.browserCleanup=processes({op:'stop',known:report.browserIdentities});
  } catch(e){report.status='failed';report.browserCleanupError=String(e);}
  childProcess.spawn=originalSpawn;
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  try {
    report.protectedUnchanged={};
    for(const [d,m] of Object.entries(protectedBefore)) {
      report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);
      if(!report.protectedUnchanged[d])report.status='failed';
    }
    report.workerSourcesUnchanged=JSON.stringify(manifest(path.join(root,'worker/studio_worker')))===JSON.stringify(report.workerSources);
    report.modelHashesUnchanged=Object.entries(report.modelHashes||{}).every(([n,h])=>hash(path.join(root,'worker/models',n))===h);
    report.jarUnchanged=hash(jar)===report.build.jarSha256;
    report.buildReportUnchanged=hash(buildReport)===report.build.sha256;
    report.runnerUnchanged=hash(import.meta.filename)===report.runner.sha256;
    report.inputSampleUnchanged=(report.sources||[]).every(s=>hash(path.join(root,s.file))===s.sha256);
    if(!report.workerSourcesUnchanged||!report.modelHashesUnchanged||!report.jarUnchanged||!report.buildReportUnchanged||!report.runnerUnchanged||!report.inputSampleUnchanged)report.status='failed';
  } catch(e){report.status='failed';report.protectionError=String(e);}
  report.finishedAt=new Date().toISOString();write();
  console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
