import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r77-conflict-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r77-conflict-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Two independent browser contexts, genuine preview conflicts, cancel, keep, discard and reload.',
  limits:["One licensed summer portrait; no broad portrait or occlusion quality claim","No ordinary-user observation, aesthetic score or occlusion guarantee","Real UI writes; no desktop, visible browser, official data or automatic identity reconstruction"],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  humanReceipts:0,
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],expectedHttpConflicts:[]};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true})) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {assert.notEqual(f.name.toLowerCase(),'contact.jpg');out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
const protectedBefore={};
for(const d of ['data','backend/target','frontend/dist']) protectedBefore[d]=manifest(path.join(root,d));
const splitWorkerManifest=()=>{
  const all=manifest(path.join(root,'worker/studio_worker'));
  const isCache=p=>p.split('/').includes('__pycache__')||/\.py[co]$/.test(p);
  return {sources:Object.fromEntries(Object.entries(all).filter(([p])=>!isCache(p))),
    bytecode:Object.fromEntries(Object.entries(all).filter(([p])=>isCache(p)))};
};
const workerBefore=splitWorkerManifest();
report.workerSources=workerBefore.sources;report.workerBytecodeBefore=workerBefore.bytecode;
const serviceHandles=[]; let generation=0, browser, page, peer, base, port;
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
   try:family=[p]+p.children(recursive=True)
   except psutil.NoSuchProcess:continue
   for q in family:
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
   try:family=[p]+p.children(recursive=True)
   except psutil.NoSuchProcess:continue
   for q in family:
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
async function start(withWorker=true) {
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  if(withWorker) await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  if(withWorker) await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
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
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}



async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}

const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:')).map(([k,v])=>[k.slice('tart:draft:'.length),JSON.parse(v)])));
let photoId, projectId;
const recipe=async()=>(await drafts())[photoId]?.recipe??(await read('/photos/'+photoId)).currentRevision.recipe;
async function state() {return page.evaluate(()=>{const e=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('editor');const d=e?.active;return d&&JSON.parse(JSON.stringify({recipe:d.draft,hash:d.hash,dirty:d.dirty,busy:d.busy,previewState:d.previewState,previewError:d.previewError,canUndo:e.canUndoDraft,canRedo:e.canRedoDraft}));});}
async function settled() {await until('current preview settled',async()=>{const s=await state();if(s?.previewError)throw Error(s.previewError);return s&&!s.previewState&&!s.busy;},180000);await image();}
async function mode(name) {await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();await settled();}
try {
  const archive=path.resolve(root,'../outputs/轻松创作-首次试用包.zip');
  const file=path.join(run,'summer-portrait.jpg');
  const extracted=spawnSync(python,['-B','-X','utf8','-c',"import sys,zipfile,pathlib;pathlib.Path(sys.argv[2]).write_bytes(zipfile.ZipFile(sys.argv[1]).read('summer-portrait.jpg'))",archive,file],{windowsHide:true,encoding:'utf8'});
  assert.equal(extracted.status,0,extracted.stderr);
  assert.equal(hash(file),'11f010028ce22fefad6f957161b656cdfd0937aba0658d7f6b406c34441c3b36');
  const sample={localPath:rel(file)};
  report.sources=[{file:rel(file),sha256:hash(file),author:'fwolny',license:'CC BY-SA 4.0',archiveSha256:hash(archive)}];
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1366,height:768}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  let initialRevision;
  await check('C01 Import the trial photo, start from home',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R77 版本冲突');await d.locator('input[type=file]').setInputFiles(path.join(root,sample.localPath));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);photoId=result.photoIds[0];projectId=new URL(response.url()).pathname.split('/')[4];for(const id of result.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await settled();await page.goto(base+'/');
    await page.locator('.recent-photo-list button').filter({hasText:'summer-portrait.jpg'}).first().click();await settled();
    if(!await page.locator('.creative-tools').isVisible())await mode('轻松创作');
    assert.equal(new URLSearchParams(page.url().split('?').at(-1)).get('photoId'),photoId);await expect(page.locator('.creative-tools')).toBeVisible();await settled();const p=await read('/photos/'+photoId);initialRevision=p.currentRevisionId;for(const b of await page.getByRole('button',{name:'关闭通知',exact:true}).all())if(await b.isVisible())await b.click();return {photoId,projectId,initialRevision};
  });
  await mode('专业工作室');
  const serverPhoto=()=>read('/photos/'+photoId);
  const exposure=p=>p.getByLabel('曝光数值',{exact:true});
  const adjust=async (p,value)=>{await exposure(p).fill(value);await exposure(p).press('Tab');};
  const resolve=page.getByRole('button',{name:'解决预览冲突',exact:true});
  const dialog=page.getByRole('dialog',{name:'正式版本已在其他窗口修改'});
  const getServer=async value=>{
    const before=await serverPhoto();
    await adjust(peer,value);
    await peer.getByRole('button',{name:'保存版本',exact:true}).click();
    await expect(peer.locator('.save-status')).toHaveText('已保存',{timeout:90000});
    const next=await serverPhoto();assert.ok(next.version>before.version);
    assert.equal(next.currentRevision.recipe.colorNodes[0].params.exposureEv,Number(value));return next;
  };
  const trigger=async value=>{
    const response=page.waitForResponse(r=>r.url().endsWith('/photos/'+photoId+'/draft-previews')&&r.request().method()==='POST');
    await adjust(page,value);const res=await response;assert.equal(res.status(),409);
    report.expectedHttpConflicts.push({status:res.status(),code:(await res.json()).error.code});
    await expect(resolve).toHaveCount(1);await expect(resolve).toBeVisible();await expect(exposure(page)).toBeDisabled();
    await expect(page.getByRole('button',{name:'重试预览',exact:true})).toHaveCount(0);
    await expect(page.getByTestId('canvas-status-strip').getByRole('alert')).toContainText('上一次成功的预览');
    await expect(exposure(page)).toHaveValue(value);await resolve.press('Enter');await expect(dialog).toBeVisible();
  };
  peer=await browser.newPage({viewport:{width:1366,height:768}});peer.on('pageerror',e=>report.pageErrors.push(String(e)));
  await peer.goto(page.url());await image(peer);await expect(exposure(peer)).toHaveValue('0');
  const localWrites=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/revisions'))localWrites.push(r.url());});
  let remote;
  await check('C02 Real HTTP 409, cancel preserves the draft and the other window’s save',async()=>{
    remote=await getServer('0.2');await trigger('0.75');await screenshot('conflict');
    await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(dialog).toBeHidden();
    await expect(resolve).toBeVisible();await expect(exposure(page)).toHaveValue('0.75');
    assert.equal((await serverPhoto()).currentRevisionId,remote.currentRevisionId);
    assert.equal((await drafts())[photoId].recipe.colorNodes[0].params.exposureEv,0.75);
    return {serverRevision:remote.currentRevisionId,localExposure:0.75,remoteExposure:0.2};
  });
  await check('C03 Keep the local recipe on the latest baseline, reopen and check the preview',async()=>{
    await resolve.click();const refreshed=page.waitForResponse(r=>r.url().endsWith('/draft-previews')&&r.ok());
    await dialog.getByRole('button',{name:'保留草稿并更新基线'}).click();const ticket=(await (await refreshed).json()).data;
    const job=await done(ticket.jobId);assert.equal(ticket.revisionId,remote.currentRevisionId);
    const artifact=job.artifacts.find(a=>a.role==='PREVIEW');
    await expect(page.locator('.result-pane img')).toHaveAttribute('src','/api/v1/artifacts/'+artifact.id+'/content',{timeout:30000});
    await expect(page.getByTestId('canvas-status-strip').getByRole('alert')).toHaveCount(0,{timeout:60000});await settled();
    await expect(exposure(page)).toHaveValue('0.75');await expect(resolve).toHaveCount(0);
    assert.equal((await drafts())[photoId].basisRevisionId,remote.currentRevisionId);
    await page.reload();await image();await settled();await expect(exposure(page)).toHaveValue('0.2');
    await page.getByRole('button',{name:'恢复草稿',exact:true}).click();
    await expect(exposure(page)).toHaveValue('0.75');await settled();
    assert.equal((await serverPhoto()).currentRevisionId,remote.currentRevisionId);assert.deepEqual(localWrites,[]);
    return {basisId:remote.currentRevisionId,reopenedExposure:0.75,implicitWrites:0};
  });
  await check('C04 A second real conflict, explicitly use the server version and remove the draft',async()=>{
    remote=await getServer('0.4');await trigger('0.9');
    await dialog.getByRole('button',{name:'使用服务器版本',exact:true}).click();await expect(resolve).toHaveCount(0);
    await expect(exposure(page)).toHaveValue('0.4');
    await until('new saved preview completed',async()=>{const d=await state();return !d.busy&&!d.previewState;});
    await settled();assert.equal((await drafts())[photoId],undefined);
    assert.deepEqual((await state()).recipe,remote.currentRevision.recipe);assert.deepEqual(localWrites,[]);
    await page.reload();await image();await settled();await expect(exposure(page)).toHaveValue('0.4');
    assert.equal((await serverPhoto()).currentRevisionId,remote.currentRevisionId);
    return {serverRevision:remote.currentRevisionId,reopenedExposure:0.4,draftRemoved:true,implicitWrites:0};
  });
  assert.deepEqual(report.pageErrors,[]);for(const s of report.sources)assert.equal(hash(path.join(root,s.file)),s.sha256);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{report.failureRecipe=await recipe();await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
