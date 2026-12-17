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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-organization-requests.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-organization-requests-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Organization mutation ownership, editable form drafts, conflict recovery, mode separation and persistence',
  limits:['One bundled CC0 coffee sample imported into two isolated projects; no portrait/RAW quality or independent user acceptance claim','Route interception delays real HTTP responses and aborts one recovery GET; server payloads are not fabricated','Real UI project and album mutations; no visible browser or desktop app'],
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
for(const [file,digest] of Object.entries(build.frontendInputs))assert.equal(hash(path.resolve(root,file)),digest,'Build input: '+file);
report.frontendSources=manifest(path.join(root,'frontend/src'));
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
async function screenshot(name) {await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}

const releases=[];
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function done(id){return until('ingest '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';});}
async function home(){await page.getByRole('link',{name:'数码蛋挞首页',exact:true}).click();await expect(page.locator('.home-page')).toBeVisible();}
async function openProject(name){await home();await page.locator('.project-row').filter({hasText:name}).click();await library();}
async function importProject(name,fixture){
  if(!await page.locator('.home-page').isVisible())await home();
  await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
  const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill(name);await d.locator('input[type=file]').setInputFiles(fixture);
  const waiting=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
  await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());
  const imported=(await response.json()).data,projectId=new URL(response.url()).pathname.split('/')[4];
  for(const id of imported.ingestJobIds)await done(id);
  await d.getByRole('button',{name:'完成',exact:true}).click();await library();await image();await gridCount(1);
  return {projectId,photoId:imported.photoIds[0],name};
}
async function createAlbum(name,project,wait=true){
  await openDetails('相册管理');await page.getByLabel('新相册名称',{exact:true}).fill(name);
  const response=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v1/projects/${project}/albums`&&r.request().method()==='POST');
  await page.getByRole('button',{name:'新建相册',exact:true}).click();const r=await response;assert.ok(r.ok());const a=(await r.json()).data;
  if(wait)await expect(page.getByLabel('筛选相册',{exact:true})).toHaveValue(a.id);
  return a;
}
async function hold(routePath,method,status=200){
  const ready=deferred(),release=deferred(),finished=deferred();let taken=false,payload;
  releases.push(release.resolve);const pattern='**/api/v1'+routePath;
  const handler=async route=>{
    if(route.request().method()!==method||taken){await route.continue();return;}taken=true;
    try {const response=await route.fetch();assert.equal(response.status(),status);payload=await response.json();
      ready.resolve();await release.promise;await route.fulfill({response});finished.resolve();
    }catch(e){report.routeError=String(e);ready.resolve();finished.resolve();throw e;}
  };
  await page.route(pattern,handler);
  return {ready:ready.promise,async release(){release.resolve();await finished.promise;await page.unroute(pattern,handler);},payload:()=>payload};
}
const favorite=p=>p.locator('.library-grid').getByRole('button',{name:/^(取消)?收藏 source.png$/});
const star=(p,n)=>p.locator('.library-grid').getByRole('button',{name:`source.png ${n}星，重复点击清除`,exact:true});
async function organizer(){await page.locator('.library-grid').getByRole('button',{name:'打开 source.png',exact:true}).click();await openDetails('整理选中照片');}
async function peerUpdate(n){
  if(!peer){peer=await browser.newPage({viewport:{width:1440,height:900}});peer.on('pageerror',e=>report.pageErrors.push(String(e)));}
  await peer.goto(page.url());await library(peer);await image(peer);
  const receipt=peer.waitForResponse(r=>new URL(r.url()).pathname===`/api/v1/photos/${a.photoId}/organization`&&r.request().method()==='PATCH');
  await star(peer,n).click();const response=await receipt;assert.equal(response.status(),200);await expect(star(peer,n)).toBeEnabled();
  return (await response.json()).data;
}
function destinationReads(project){
  const requests=[];const handler=req=>{const p=new URL(req.url()).pathname;if(req.method()==='GET'&&(p===`/api/v1/projects/${project}/photos`||p===`/api/v1/projects/${project}/albums`))requests.push(p);};
  page.on('request',handler);return ()=>{page.off('request',handler);return requests;};
}
let a,b,recipes,created;
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(run,'source.png');fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);
  report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'bundled CC0 coffee sample; workflow-only validation'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  page.on('response',r=>{if(r.status()===409)report.expectedHttpConflicts.push({url:new URL(r.url()).pathname,method:r.request().method()});});
  await page.goto(base+'/');
  await check('O01 import two real projects and record formal image versions',async()=>{
    a=await importProject('整理回执项目 A',fixture);b=await importProject('整理回执项目 B',fixture);
    recipes=[];for(const p of [a,b]){const photo=await read('/photos/'+p.photoId);recipes.push({id:p.photoId,currentRevisionId:photo.currentRevisionId,recipe:photo.currentRevision.recipe});}
    return {a,b};
  });
  await check('O02 delayed favorite receipt does not refresh the destination project',async()=>{
    await openProject(a.name);await image();const gate=await hold(`/photos/${a.photoId}/organization`,'PATCH');
    await favorite(page).click();await gate.ready;assert.equal(gate.payload().data.favorite,true);
    await openProject(b.name);await image();await gridCount(1);const finish=destinationReads(b.projectId);
    await gate.release();await expect(favorite(page)).toBeEnabled();assert.deepEqual(finish(),[]);
    await expect(favorite(page)).toHaveAttribute('aria-pressed','false');
    assert.equal((await read('/photos/'+a.photoId)).organization.favorite,true);
    await expect(page.locator('.notification.error')).toHaveCount(0);return {sourceSaved:true,destinationReloaded:false};
  });
  await check('O03 next batch draft survives a delayed successful save',async()=>{
    await openProject(a.name);await image();await organizer();
    await page.getByLabel('照片标签',{exact:true}).fill('已提交标签');
    const gate=await hold(`/projects/${a.projectId}/organization-batches`,'POST');
    await page.getByRole('button',{name:'保存整理 · 1 张',exact:true}).click();await gate.ready;
    await page.getByLabel('照片标签',{exact:true}).fill('下一批草稿');await page.getByLabel('设置色标',{exact:true}).selectOption('BLUE');
    await gate.release();await expect(page.getByRole('button',{name:'保存整理 · 1 张',exact:true})).toBeEnabled();
    await expect(page.getByLabel('照片标签',{exact:true})).toHaveValue('下一批草稿');await expect(page.getByLabel('设置色标',{exact:true})).toHaveValue('BLUE');
    const organization=(await read('/photos/'+a.photoId)).organization;assert.ok(organization.tags.includes('已提交标签'));assert.ok(!organization.tags.includes('下一批草稿'));assert.notEqual(organization.colorLabel,'BLUE');
    return {savedTags:organization.tags,newDraftRetained:true,newDraftNotAutoSubmitted:true};
  });
  await check('O04 next album name survives a delayed successful creation',async()=>{
    await openDetails('相册管理');await page.getByLabel('新相册名称',{exact:true}).fill('保存中的相册');
    const gate=await hold(`/projects/${a.projectId}/albums`,'POST',201);
    await page.getByRole('button',{name:'新建相册',exact:true}).click();await gate.ready;created=gate.payload().data;
    await page.getByLabel('新相册名称',{exact:true}).fill('下一本相册');await gate.release();
    await expect(page.getByRole('button',{name:'新建相册',exact:true})).toBeEnabled();await expect(page.getByLabel('新相册名称',{exact:true})).toHaveValue('下一本相册');
    const albums=(await read('/projects/'+a.projectId+'/albums')).items;assert.ok(albums.some(x=>x.id===created.id));assert.ok(!albums.some(x=>x.name==='下一本相册'));
    return {createdId:created.id,nextAlbumNotAutoCreated:true};
  });
  await check('O05 navigation cancels UI recovery from a real other-window conflict',async()=>{
    await openProject(a.name);await image();await peerUpdate(2);
    const gate=await hold(`/photos/${a.photoId}`,'GET');await star(page,4).click();await gate.ready;
    await openProject(b.name);await image();await gridCount(1);const finish=destinationReads(b.projectId);
    await gate.release();await expect(favorite(page)).toBeEnabled();assert.deepEqual(finish(),[]);
    await expect(page.locator('.notification.error')).toHaveCount(0);
    assert.equal((await read('/photos/'+a.photoId)).organization.rating,2);
    return {peerRating:2,staleRatingNotReplayed:true,destinationReloaded:false};
  });
  await check('O06 interrupted conflict refresh reports incomplete recovery and preserves the form',async()=>{
    await openProject(a.name);await image();await organizer();await peerUpdate(3);
    await page.getByLabel('照片标签',{exact:true}).fill('冲突未保存');
    let interrupted=0;const pattern=`**/api/v1/photos/${a.photoId}`;
    const abort=async route=>{if(route.request().method()==='GET'&&interrupted===0){interrupted++;await route.abort('failed');}else await route.continue();};
    await page.route(pattern,abort);
    await page.getByRole('button',{name:'保存整理 · 1 张',exact:true}).click();
    await expect(page.locator('.notification.error[role=alert]')).toContainText('本批未保存，未能完整刷新');
    await expect(page.locator('.notification[role=status]')).toHaveCount(0);
    await expect(page.getByLabel('照片标签',{exact:true})).toHaveValue('冲突未保存');assert.equal(interrupted,1);
    await page.unroute(pattern,abort);const saved=(await read('/photos/'+a.photoId)).organization;
    assert.equal(saved.rating,3);assert.ok(!saved.tags.includes('冲突未保存'));
    await screenshot('studio-conflict-recovery');
    await page.reload();await library();await image();await expect(star(page,3)).toHaveClass(/rated/);await expect(star(page,4)).not.toHaveClass(/rated/);
    await expect(page.locator('.notification.error')).toHaveCount(0);
    return {interruptedReads:interrupted,peerRatingAfterReload:saved.rating,failedTagNotSaved:true};
  });
  await check('O07 creative mode retains simple controls and real favorite editing',async()=>{
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();await library();
    await expect(page.locator('.creative-tools')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);
    await expect(page.locator('summary').filter({hasText:'相册管理'})).toHaveCount(0);
    const response=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v1/photos/${a.photoId}/organization`&&r.request().method()==='PATCH');
    await favorite(page).click();assert.equal((await response).status(),200);await expect(favorite(page)).toBeEnabled();await expect(favorite(page)).toHaveAttribute('aria-pressed','false');
    await screenshot('creative-organization');return {simplified:true,favoriteSaved:true};
  });
  await check('O08 organization survives restart without changing photo recipes or history',async()=>{
    const before={};for(const p of [a,b])before[p.photoId]=(await read('/photos/'+p.photoId)).organization;
    if(peer){await peer.close();peer=undefined;}await page.goto('about:blank');await stop();await start();await page.goto(base+'/');
    for(const old of recipes){const p=await read('/photos/'+old.id);assert.deepEqual(p.organization,before[old.id]);assert.equal(p.currentRevisionId,old.currentRevisionId);assert.deepEqual(p.currentRevision.recipe,old.recipe);assert.equal((await read('/photos/'+old.id+'/revisions')).items.length,1);}
    assert.ok((await read('/projects/'+a.projectId+'/albums')).items.some(x=>x.id===created.id));
    await openProject(a.name);await image();await gridCount(1);assert.equal(hash(fixture),report.inputs[0].sha256);
    return {organizationBeforeRestart:before,formalImageVersionsUnchanged:true,sourceFileUnchanged:true};
  });
  assert.equal(report.expectedHttpConflicts.length,2);assert.deepEqual(report.pageErrors,[]);assert.equal(report.routeError,undefined);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  for (const release of releases) release();
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);
  if(!report.frontendSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
