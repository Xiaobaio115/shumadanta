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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r56-conflict-notification-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r56-conflict-notification-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Conflict-notification ownership plus photo-bound confirmations: two photos, two live tabs, both modes, failure retry, unrelated same-text error and restart',
  limits:['Two existing licensed photos exercise editor state safety; no image-quality or independent human-review claim','Headless Edge; no visible browser or desktop application','Browser assertions plus captured screenshots; screenshots require separate visual review'],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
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
  const response=await fetch(base+'/api/v1'+route,{signal:AbortSignal.timeout(10000),headers:{Connection:'close'}});
  const result=await response.json();assert.ok(response.ok&&'data'in result,route+': '+JSON.stringify(result));return result.data;
}
async function startService(role,command,args,cwd,env) {
  const fd=fs.openSync(path.join(run,`${role}-${generation}.log`),'wx');
  const child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore',fd,fd]});
  serviceHandles.push({role,child,fd});child.on('error',e=>{report.serviceError=String(e);});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  remember();report.lifecycle.push({event:'started',role,generation,pid:child.pid,at:new Date().toISOString()});report.identities=identities;write();return child;
}
async function start(withWorker=true) {
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1',JAVA_TOOL_OPTIONS:'-Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r46.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){
      const code=e.cause?.code;
      if(['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET','EPIPE'].includes(code)){
        (report.startupRetries??=[]).push({generation,code,at:new Date().toISOString()});write();return false;
      }
      throw e;
    }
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
async function check(name,fn) {report.activeCheck=name;write();try {const result=await fn();report.checks.push({name,passed:true,at:new Date().toISOString(),result});console.log('passed: '+name);} catch(error) {report.checks.push({name,passed:false,error:String(error)});throw error;} finally {delete report.activeCheck;write();}}
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

function compareExports(before, after) {
  const code = `import sys,json,hashlib,numpy as np
from PIL import Image
p=json.load(sys.stdin)
a=Image.open(p['before']);b=Image.open(p['after'])
assert a.size==b.size
x=np.asarray(a.convert('RGBA'));y=np.asarray(b.convert('RGBA'))
assert x.shape==y.shape
changed=int(np.any(x!=y,axis=2).sum());delta=int(np.abs(x.astype(np.int16)-y.astype(np.int16)).max())
ia=a.info.get('icc_profile',b'');ib=b.info.get('icc_profile',b'')
assert len(ia)==len(ib) and len(ia)>36
# ICC header bytes 24..35 are the profile creation date/time. All other bytes must match.
offsets=[i for i,(u,v) in enumerate(zip(ia,ib)) if u!=v]
profile=ia[:24]+ia[36:]==ib[:24]+ib[36:]
metadata={k:v for k,v in a.info.items() if k!='icc_profile'}=={k:v for k,v in b.info.items() if k!='icc_profile'}
assert changed==0 and delta==0 and profile and metadata
print(json.dumps({'beforeFileSha256':hashlib.sha256(open(p['before'],'rb').read()).hexdigest(),'afterFileSha256':hashlib.sha256(open(p['after'],'rb').read()).hexdigest(),'width':a.width,'height':a.height,'changedPixels':changed,'maxChannelDifference':delta,'rgbaSha256Before':hashlib.sha256(x.tobytes()).hexdigest(),'rgbaSha256After':hashlib.sha256(y.tobytes()).hexdigest(),'iccBytesBefore':len(ia),'iccBytesAfter':len(ib),'iccDifferingOffsets':offsets,'iccEqualIgnoringCreationTime':profile,'nonIccMetadataEqual':metadata}))`;
  const checked=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:root,windowsHide:true,encoding:'utf8',input:JSON.stringify({before:path.join(root,before.file),after:path.join(root,after.file)}),timeout:30000});
  assert.equal(checked.status,0,checked.stderr||checked.error?.message);
  const comparison=JSON.parse(checked.stdout);assert.equal(comparison.beforeFileSha256,before.sha256);assert.equal(comparison.afterFileSha256,after.sha256);
  return comparison;
}

let photoId, projectId, savedRevision, beforeExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));

const pointerBefore=hash(path.join(root,'releases/current-web-build.json'));
async function image(){const im=page.locator('[data-testid="result-image-frame"] img');await expect(im).toHaveCount(1,{timeout:90000});await expect(im).toBeVisible({timeout:90000});await until('decoded image',()=>im.evaluate(i=>i.complete&&i.naturalWidth>0));}
const recipe=async()=>{const stored=await drafts();return stored['tart:draft:'+photoId]?JSON.parse(stored['tart:draft:'+photoId]).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};

let a, b, original, peerRevision, recoveredRevision, forkRevision, finalRecipe;
const button = (tab, name) => tab.getByRole('button', {name, exact:true});
const exposure = tab => tab.getByLabel('曝光数值', {exact:true});
const revisions = id => read('/photos/'+id+'/revisions').then(x=>x.items);
const current = id => read('/photos/'+id).then(x=>x.currentRevision);
const value = r => r.recipe.colorNodes[0].params.exposureEv;
const mutations=[];
function track(tab) {
 tab.on('pageerror',e=>report.pageErrors.push(String(e)));
 tab.on('request',r=>{if(r.url().endsWith('/draft-previews')&&r.method()==='POST'){report.draftRequests.push({tab:tab===page?'main':'peer',url:r.url(),ev:r.postDataJSON()?.recipe?.colorNodes?.[0]?.params.exposureEv});write();}});
 tab.on('request',request=>{if(/\/photos\/[^/]+\/(revisions|current-revision)$/.test(new URL(request.url()).pathname)&&['POST','PUT'].includes(request.method()))mutations.push({method:request.method(),url:request.url(),body:request.postDataJSON()});});
}
async function basic(tab=page, mode='studio') {
 const tool=mode==='creative'?tab.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true}):button(tab,'调色');
 if(await tool.getAttribute('aria-expanded')!=='true')await tool.click();
 await expect(exposure(tab)).toBeVisible();
}
async function navigate(id,mode='studio',tab=page) {
 await tab.evaluate(hash=>{location.hash=hash;},`/${mode}/${projectId}?photoId=${id}`);
 await expect(tab.locator('.current-filename')).toHaveText(id===a?'coffee.png':'chelsea.png');
 await basic(tab,mode);if(tab===page){photoId=id;await image();}
}
// Shared durable copies can legitimately reappear in the peer after reload.
// At scenario boundaries the main photo is saved. Dismiss only the peer's
// surfaced recovery through the real UI before either tab starts a new edit.
async function reloadSavedPeer() {
 await expect(page.locator('.save-status')).toHaveText('已保存');
 const before=mutations.length,baseline=(await current(a)).id;
 await peer.reload();await basic(peer);
 const discard=button(peer,'放弃草稿');const recovered=await discard.isVisible();
 if(recovered)await discard.click();
 await expect(button(peer,'恢复草稿')).toHaveCount(0);
 await expect(exposure(peer)).toBeEnabled();
 assert.equal(mutations.length,before);assert.equal((await current(a)).id,baseline);
 (report.peerSetup??=[]).push({check:report.activeCheck,discardedSurfacedRecovery:recovered,baseline,serverMutations:0});write();
}
async function edit(ev,tab=page,id=a,mode='studio') {
 await tab.bringToFront();await basic(tab,mode);await expect(exposure(tab)).toBeEnabled();
 const [response]=await Promise.all([
  tab.waitForResponse(r=>r.url().endsWith(`/photos/${id}/draft-previews`) && r.request().method()==='POST' && r.request().postDataJSON()?.recipe?.colorNodes?.[0]?.params.exposureEv===ev),
  (async()=>{await exposure(tab).fill(String(ev));await exposure(tab).press('Tab');await expect(exposure(tab)).toHaveValue(String(ev));})(),
 ]);
 assert.ok(response.ok());await expect(tab.locator('.save-status')).toHaveText('未保存');
}
async function save(tab=page,id=a) {
 const pending=tab.waitForResponse(r=>r.url().endsWith(`/photos/${id}/revisions`)&&r.request().method()==='POST');
 await button(tab,'保存版本').click();const response=await pending;assert.ok(response.ok(),await response.text());
 await expect(tab.locator('.save-status')).toHaveText('已保存');return (await response.json()).data.revision;
}
async function history() {const tool=button(page,'编辑历史');if(await tool.getAttribute('aria-expanded')!=='true')await tool.click();await expect(page.locator('.history-tree')).toBeVisible();}
async function moveTo(seq) {await history();await page.locator('.history-tree').getByRole('button',{name:new RegExp(`^版本 ${seq} ·`)}).click();}
async function expectCurrent(id) {await until('current revision '+id,async()=>(await current(a)).id===id);await expect(page.locator('.save-status')).toHaveText('已保存');}
const fixtureNames=['coffee.png','chelsea.png'];report.fixtures=fixtureNames.map(name=>({file:'assets/samples/'+name,sha256:hash(path.join(root,'assets/samples',name))}));
report.routeNavigation='Native location.hash navigation, equivalent to changing the app route without reloading. No application store injection.';
report.draftRequests=[];
write();console.log('R56 conflict notification UI run: '+run);
try {
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
 await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await (await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(30000);track(page);
 await check('C01 import two real photographs and open the same baseline in two tabs',async()=>{
  await page.goto(base+'/');await button(page,'新建项目并导入').click();const dialog=page.getByRole('dialog',{name:'导入照片'});
  await dialog.getByLabel('项目名称',{exact:true}).fill('R56 冲突提示归属');await dialog.locator('input[type=file]').setInputFiles(fixtureNames.map(name=>path.join(root,'assets/samples',name)));
  const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await button(dialog,'导入照片').click();
  const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];assert.equal(imported.photoIds.length,2);
  for(const id of imported.ingestJobIds)await done(id);
  for(const id of imported.photoIds){const p=await read('/photos/'+id);if(p.displayName==='coffee.png')a=id;else if(p.displayName==='chelsea.png')b=id;}assert.ok(a&&b);
  await button(dialog,'完成').click();await navigate(a);original=await current(a);
  peer=await page.context().newPage();peer.setDefaultTimeout(30000);track(peer);await peer.goto(`${base}/#/studio/${projectId}?photoId=${a}`);await basic(peer);
  await expect(exposure(page)).toHaveValue('0');await expect(exposure(peer)).toHaveValue('0');return {projectId,a,b,original:original.id};
 });
 await check('C02 create a genuine stale local recovery by independently saving the other tab',async()=>{
  await edit(.65);await edit(-.35,peer);peerRevision=await save(peer);
  assert.equal(value(peerRevision),-.35);assert.equal((await revisions(a)).length,2);
  await page.reload();await image();await basic();await expect(button(page,'恢复草稿')).toBeVisible();
  await button(page,'恢复草稿').click();await expect(page.getByRole('dialog',{name:'草稿基线已变化'})).toBeVisible();await screenshot('recovery-studio');
  return {savedPeer:peerRevision.id,localDraft:.65,serverDraft:-.35};
 });
 await check('C03 photo and home navigation cancel obsolete recovery without touching either photograph',async()=>{
  const before=mutations.length;await navigate(b);await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(exposure(page)).toHaveValue('0');assert.equal((await revisions(b)).length,1);
  await navigate(a);await expect(button(page,'恢复草稿')).toBeVisible();await button(page,'恢复草稿').click();
  await page.evaluate(()=>{location.hash='/';});await expect(page.getByRole('dialog')).toHaveCount(0);await expect(button(page,'新建项目并导入')).toBeVisible();
  await navigate(a);await expect(button(page,'恢复草稿')).toBeVisible();assert.equal(mutations.length,before);
  assert.equal((await current(a)).id,peerRevision.id);assert.equal(value(await current(b)),0);return {mutations:0,recoveryRetained:true,secondPhotoUntouched:true};
 });
 await check('C04 a fresh confirmation restores only its photo, supports undo and redo, and shares across distinct modes',async()=>{
  await button(page,'恢复草稿').click();await button(page.getByRole('dialog',{name:'草稿基线已变化'}),'使用这份草稿').click();
  await expect(exposure(page)).toHaveValue('0.65');await expect(button(page,'恢复草稿')).toHaveCount(0);assert.equal((await revisions(a)).length,2);
  await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect(exposure(page)).toHaveValue('-0.35');
  await page.getByLabel('重做草稿操作',{exact:true}).click();await expect(exposure(page)).toHaveValue('0.65');
  await navigate(a,'creative');await expect(page.locator('.creative-category-row')).toBeVisible();await expect(button(page,'编辑历史')).toHaveCount(0);
  await expect(exposure(page)).toHaveValue('0.65');await screenshot('recovered-easy-mode');await navigate(a);recoveredRevision=await save();
  assert.equal((await revisions(a)).length,3);assert.equal(recoveredRevision.parentId,peerRevision.id);assert.equal(value(await current(b)),0);
  return {recoveredRevision:recoveredRevision.id,parent:peerRevision.id,undoRedo:true,easyModeSeparate:true};
 });
 await check('C05 navigating away from undo confirmation preserves the dirty photo and its undo stack',async()=>{
  await edit(.9);await history();await page.locator('.history-actions').getByRole('button',{name:'撤销',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'撤销当前草稿'})).toBeVisible();const before=mutations.length;
  await navigate(b);await expect(page.getByRole('dialog')).toHaveCount(0);await navigate(a);await expect(exposure(page)).toHaveValue('0.9');
  await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect(exposure(page)).toHaveValue('0.65');
  await page.getByLabel('重做草稿操作',{exact:true}).click();await expect(exposure(page)).toHaveValue('0.9');assert.equal(mutations.length,before);
  return {draftPreserved:.9,undoValue:.65,noServerMutation:true};
 });
 await check('C06 stale history confirmation is cancelled and a new explicit discard still changes the intended revision',async()=>{
  await moveTo(0);await expect(page.getByRole('dialog',{name:'切换历史版本'})).toBeVisible();const before=mutations.length;
  await navigate(b);await expect(page.getByRole('dialog')).toHaveCount(0);await navigate(a);await expect(exposure(page)).toHaveValue('0.9');assert.equal(mutations.length,before);
  await moveTo(0);await button(page.getByRole('dialog',{name:'切换历史版本'}),'放弃草稿并切换').click();await expectCurrent(original.id);
  assert.equal((await revisions(a)).length,3);return {cancelledMutations:0,explicitRevision:original.id,historyPreserved:3};
 });
 await check('C07 stale branch chooser cannot target another photo and fresh branch selection remains functional',async()=>{
  await edit(.25);forkRevision=await save();assert.equal(forkRevision.parentId,original.id);await moveTo(0);await expectCurrent(original.id);
  await page.locator('.history-actions').getByRole('button',{name:'重做',exact:true}).click();await expect(page.getByRole('dialog',{name:'选择历史分支'})).toBeVisible();const before=mutations.length;
  await navigate(b);await expect(page.getByRole('dialog')).toHaveCount(0);await navigate(a);assert.equal(mutations.length,before);
  await history();await page.locator('.history-actions').getByRole('button',{name:'重做',exact:true}).click();
  await page.getByRole('dialog',{name:'选择历史分支'}).getByRole('button',{name:new RegExp('^版本 '+peerRevision.seq+' ·')}).click();await expectCurrent(peerRevision.id);
  assert.equal((await revisions(a)).length,4);return {fork:forkRevision.id,original:original.id,chosen:peerRevision.id,historyPreserved:4};
 });
 await check('C08 two-tab optimistic conflict retains local edits across cancelled and fresh conflict confirmations',async()=>{
  await reloadSavedPeer();await basic();await edit(.45);await edit(-.6,peer);const changed=await save(peer);
  const failed=page.waitForResponse(r=>r.url().endsWith(`/photos/${a}/revisions`)&&r.request().method()==='POST');await button(page,'保存版本').click();const response=await failed;assert.equal(response.status(),409);
  report.expectedHttpConflicts.push({status:409,url:response.url(),body:await response.json()});await expect(button(page,'处理版本冲突')).toBeVisible();await button(page,'处理版本冲突').click();
  await expect(page.getByRole('dialog',{name:'正式版本已在其他窗口修改'})).toBeVisible();const before=mutations.length;
  await navigate(b);await expect(page.getByRole('dialog')).toHaveCount(0);await navigate(a);await expect(exposure(page)).toHaveValue('0.45');await expect(button(page,'处理版本冲突')).toBeVisible();assert.equal(mutations.length,before);
  await button(page,'处理版本冲突').click();await button(page.getByRole('dialog',{name:'正式版本已在其他窗口修改'}),'保留草稿并更新基线').click();
  await expect(button(page,'处理版本冲突')).toHaveCount(0);await expect(page.locator('.notification.error')).toHaveCount(0);await expect(exposure(page)).toHaveValue('0.45');const result=await save();await expect(page.locator('.notification.error')).toHaveCount(0);assert.equal(result.parentId,changed.id);
  assert.equal((await revisions(a)).length,6);finalRecipe=result.recipe;await screenshot('conflict-resolved-studio');return {remote:changed.id,explicitLocal:result.id,localValue:.45,historyPreserved:6};
 });

 await check('N01 failed baseline refresh stays visible and successful retry clears its own error',async()=>{
  await reloadSavedPeer();await basic();await edit(.55);await edit(-.5,peer);await save(peer);
  const response=page.waitForResponse(r=>r.url().endsWith(`/photos/${a}/revisions`)&&r.request().method()==='POST');
  await button(page,'保存版本').click();assert.equal((await response).status(),409);
  const failedPath=`**/api/v1/photos/${a}`;
  await page.route(failedPath,async route=>{
   assert.equal(route.request().method(),'GET');
   await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'TEST_REFRESH_UNAVAILABLE',message:'验证注入：刷新服务暂不可用',retryable:true}})});
  });
  await button(page,'处理版本冲突').click();await button(page.getByRole('dialog'),'保留草稿并更新基线').click();
  await expect(page.locator('.notification.error')).toContainText('验证注入：刷新服务暂不可用');
  await expect(button(page,'处理版本冲突')).toBeVisible();await expect(exposure(page)).toHaveValue('0.55');
  await screenshot('refresh-failed-preserved');await page.unroute(failedPath);
  await button(page,'处理版本冲突').click();await button(page.getByRole('dialog'),'保留草稿并更新基线').click();
  await expect(button(page,'处理版本冲突')).toHaveCount(0);await expect(page.locator('.notification.error')).toHaveCount(0);
  const result=await save();finalRecipe=result.recipe;return {explicitInjection:'one baseline-refresh GET 503',saved:result.id,oldErrorCleared:true};
 });
 await check('N02 easy mode cancel preserves conflict and discard removes its resolved error',async()=>{
  await reloadSavedPeer();await navigate(a,'creative');await edit(.65,page,a,'creative');await edit(-.4,peer);const remote=await save(peer);
  const response=page.waitForResponse(r=>r.url().endsWith(`/photos/${a}/revisions`)&&r.request().method()==='POST');
  await button(page,'保存版本').click();assert.equal((await response).status(),409);
  await expect(page.locator('.notification.error')).toBeVisible();const message=await page.locator('.notification.error span').innerText();
  await button(page,'处理版本冲突').click();await button(page.getByRole('dialog'),'取消').click();
  await expect(page.locator('.notification.error')).toContainText(message);await expect(exposure(page)).toHaveValue('0.65');
  await button(page,'处理版本冲突').click();await button(page.getByRole('dialog'),'使用服务器版本').click();
  await expect(button(page,'处理版本冲突')).toHaveCount(0);await expect(page.locator('.notification.error')).toHaveCount(0);
  await expect(exposure(page)).toHaveValue('-0.4');await expect(page.locator('.save-status')).toHaveText('已保存');
  await image();await screenshot('conflict-resolved-easy');finalRecipe=remote.recipe;
  return {cancelPreserved:true,discardSelected:remote.id,mode:'creative',errorCleared:true};
 });
 await check('N03 refreshing a conflict preserves a newer same-text error from another operation',async()=>{
  await reloadSavedPeer();await navigate(a);await edit(.75);await edit(-.3,peer);await save(peer);
  const failed=page.waitForResponse(r=>r.url().endsWith(`/photos/${a}/revisions`)&&r.request().method()==='POST');
  await button(page,'保存版本').click();assert.equal((await failed).status(),409);
  const message=await page.locator('.notification.error span').innerText();
  // Use a second photo's real failed save with deliberately identical wording.
  // This is a transport failure injection, not an editor-store or AI-result injection.
  await navigate(b);await edit(.2,page,b);
  const failedPath=`**/api/v1/photos/${b}/revisions`;
  await page.route(failedPath,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'TEST_SAVE_UNAVAILABLE',message,retryable:true}})}));
  const failedSave=page.waitForResponse(r=>r.url().endsWith(`/photos/${b}/revisions`)&&r.request().method()==='POST');
  await button(page,'保存版本').click();assert.equal((await failedSave).status(),503);
  await expect(page.locator('.notification.error')).toContainText(message);await page.unroute(failedPath);
  await navigate(a);await button(page,'处理版本冲突').click();await button(page.getByRole('dialog'),'保留草稿并更新基线').click();
  await expect(button(page,'处理版本冲突')).toHaveCount(0);await expect(page.locator('.notification.error')).toContainText(message);
  const result=await save();finalRecipe=result.recipe;await expect(page.locator('.notification.error')).toContainText(message);
  await screenshot('newer-error-preserved-studio');await button(page,'关闭错误提示').click();await expect(page.locator('.notification.error')).toHaveCount(0);
  // Explicitly undo B's unsaved edit, leaving the second photo at its original version.
  await navigate(b);await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect(exposure(page)).toHaveValue('0');
  await navigate(a);return {explicitInjection:'photo B save 503, same text as photo A conflict',saved:result.id,newerErrorPreserved:true,manualDismiss:true};
 });
 await check('C09 saved recipe, untouched second photo and all branches survive service restart',async()=>{
  const before=await revisions(a),other=await current(b);await peer.close();await stop();await start();await page.reload();await image();await basic();
  await expect(exposure(page)).toHaveValue('0.75');await expect(button(page,'恢复草稿')).toHaveCount(0);await expect(button(page,'处理版本冲突')).toHaveCount(0);
  assert.deepEqual((await current(a)).recipe,finalRecipe);assert.deepEqual(await revisions(a),before);assert.deepEqual(await current(b),other);
  await navigate(b);await expect(exposure(page)).toHaveValue('0');await expect(page.locator('.save-status')).toHaveText('已保存');await navigate(a,'creative');await screenshot('restart-easy-mode');
  assert.deepEqual(report.pageErrors,[]);return {versions:before.length,secondPhotoVersions:(await revisions(b)).length,finalRecipe,unchangedAfterRestart:true};
 });
 report.mutations=mutations;assert.equal(report.checks.length,12);assert.ok(report.checks.every(c=>c.passed));report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');fs.writeFileSync(path.join(run,'failure-aria.txt'),await page.locator('body').ariaSnapshot());}catch{}if(peer&&!peer.isClosed())try{await peer.screenshot({path:path.join(run,'peer-failure.png')});fs.writeFileSync(path.join(run,'peer-failure-aria.txt'),await peer.locator('body').ariaSnapshot());}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.portReleased=!port||processes({op:'owner',port}).length===0;if(!report.portReleased)report.status='failed';
  report.selectedBuildUnchanged=hash(path.join(root,'releases/current-web-build.json'))===pointerBefore;if(!report.selectedBuildUnchanged)report.status='failed';
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
