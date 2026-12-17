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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-export-freeze.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-export-freeze-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real save/export races in both modes, same-request retry, draft preservation and immutable PNG replay',
  limits:['One generated RGBA geometric fixture; no portrait/RAW quality or independent user acceptance claim','Route interception delays or loses real HTTP responses; server payloads are not fabricated','Each save uses the real UI in separate browser contexts; no visible browser or desktop app'],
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
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}


let photoId, projectId;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
async function setExposure(p, value, mode='studio') {
  const section=p.locator(mode==='studio'?'.inspector-panel':'.creative-category-row');
  const input=p.getByLabel('曝光数值',{exact:true});
  if(!await input.isVisible())await section.getByRole('button',{name:'调色',exact:true}).click();
  await input.fill(String(value));await input.press('Tab');
  await expect(p.locator('.save-status')).toHaveText('未保存');
}
async function closeTasks(p=page) {
  const tasks=p.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();
  await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
}
async function exportDialog(p=page) {
  await p.locator('.export-button').click();const d=p.getByRole('dialog',{name:'导出照片',exact:true});
  await d.getByLabel('文件格式').selectOption('PNG');return d;
}
async function submitDialog(d,p=page,label='开始导出') {
  const waiting=p.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');
  await d.getByRole('button',{name:label,exact:true}).click();const response=await waiting;assert.ok(response.ok());
  const batch=(await response.json()).data;await closeTasks(p);return batch;
}
async function download(batch,name) {
  assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const response=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(response.ok);
  const bytes=Buffer.from(await response.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});
  return {file:rel(file),sha256:hash(file),batchId:batch.id,revisionId:batch.items[0].revisionId};
}
function pixels(a,b) {
  const r=spawnSync(python,['-B','-X','utf8','-c',"import sys,json,numpy as np;from PIL import Image;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;print(json.dumps({'changedPixels':int(np.count_nonzero(np.any(a!=b,axis=-1))),'visibleChangedPixels':int(np.count_nonzero(np.any(a!=b,axis=-1)&(a[:,:,3]>0))),'alphaChangedPixels':int(np.count_nonzero(a[:,:,3]!=b[:,:,3])),'transparentPixels':int(np.count_nonzero(a[:,:,3]==0)),'partialPixels':int(np.count_nonzero((a[:,:,3]>0)&(a[:,:,3]<255)))}))",path.join(root,a.file),path.join(root,b.file)],{windowsHide:true,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
async function saveInPeer(value) {
  await peer.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image(peer);
  await setExposure(peer,value);await peer.locator('.canvas-stage').focus();
  const waiting=peer.waitForResponse(r=>r.url().endsWith('/photos/'+photoId+'/revisions')&&r.request().method()==='POST');
  await peer.keyboard.press('Control+s');const response=await waiting;assert.ok(response.ok());
  const saved=(await response.json()).data;await expect(peer.locator('.save-status')).toHaveText('已保存');return saved;
}
async function raceExport(name,ownExposure,otherExposure,mode) {
  await setExposure(page,ownExposure,mode);
  let own,other,routeError;let intercepted=0;
  const pattern='**/api/v1/photos/'+photoId+'/revisions';
  const handler=async route=>{
    if(route.request().method()!=='POST')return route.continue();
    try {
      intercepted++;assert.equal(intercepted,1);const response=await route.fetch();assert.ok(response.ok());
      own=(await response.json()).data;
      other=await saveInPeer(otherExposure);
      assert.equal(other.revision.parentId,own.revision.id);
      assert.equal((await read('/photos/'+photoId)).currentRevisionId,other.revision.id);
      await route.fulfill({response});
    } catch(e) {routeError=e;await route.abort();}
  };
  await page.route(pattern,handler);
  try {
    const d=await exportDialog();await expect(d.getByRole('radio',{name:'先保存草稿，再导出',exact:true})).toBeChecked();
    const batch=await submitDialog(d);if(routeError)throw routeError;
    assert.equal(intercepted,1);assert.equal(batch.items[0].revisionId,own.revision.id);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,other.revision.id);
    const output=await download(batch,name+'-confirmed');
    const otherBatch=await submitDialog(await exportDialog(peer),peer);
    assert.equal(otherBatch.items[0].revisionId,other.revision.id);
    const otherOutput=await download(otherBatch,name+'-peer');const diff=pixels(output,otherOutput);
    assert.ok(diff.visibleChangedPixels>100000);assert.equal(diff.alphaChangedPixels,0);
    await screenshot(name);
    return {ownRevision:own.revision.id,ownExposure,otherRevision:other.revision.id,otherExposure,
      parent:other.revision.parentId,delayedRealSaveResponses:intercepted,output,otherOutput,diff};
  } finally {await page.unroute(pattern,handler);}
}
async function rawExport(revisionId,name) {
  const nonce=(await read('/system/bootstrap')).nonce;
  const response=await fetch(base+'/api/v1/export-batches',{method:'POST',headers:{'Content-Type':'application/json',
    'X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),Origin:base},body:JSON.stringify({projectId,
      items:[{photoId,revisionId}],options:{format:'PNG',quality:95}})});
  const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return download(result.data,name);
}
write();console.log('R43 export freeze run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(run,'transparent-source.png');
  const generated=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,ImageDraw;import sys;im=Image.new('RGBA',(1200,800),(210,90,40,0));d=ImageDraw.Draw(im);d.ellipse((250,50,950,750),fill=(25,140,190,80));d.ellipse((290,90,910,710),fill=(25,140,190,180));d.ellipse((330,130,870,670),fill=(25,140,190,255));d.rectangle((550,310,650,490),fill=(0,0,0,0));im.save(sys.argv[1])",fixture],{windowsHide:true,encoding:'utf8'});
  assert.equal(generated.status,0,generated.stderr);report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'generated RGBA geometric source'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});
  async function newPage() {const p=await browser.newPage({viewport:{width:1440,height:900}});p.setDefaultTimeout(30000);p.on('pageerror',e=>report.pageErrors.push(String(e)));return p;}
  page=await newPage();peer=await newPage();
  const revisions=async()=>(await read('/photos/'+photoId+'/revisions')).items;
  let original,studio,creative;
  await check('E01 real import and original PNG',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
    const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 导出版本锁定');await d.locator('input[type=file]').setInputFiles(fixture);
    const waiting=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());
    const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;
    for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    original=await download(await submitDialog(await exportDialog()),'original');assert.equal((await revisions()).length,1);
    return {photoId,projectId,original};
  });
  await check('E02 studio save A export remains A after peer saves B before response delivery',async()=>{
    studio=await raceExport('studio-race',.7,-.6,'studio');assert.equal((await revisions()).length,3);return studio;
  });
  await check('E03 lost real export response retries same batch after peer advances current revision',async()=>{
    const submissions=[];let firstBatch,peerRevision,routeError;
    const pattern='**/api/v1/export-batches';
    const handler=async route=>{
      if(route.request().method()!=='POST')return route.continue();
      try {
        submissions.push({body:route.request().postDataJSON(),key:route.request().headers()['idempotency-key']});
        const response=await route.fetch();assert.ok(response.ok());
        if(submissions.length===1){firstBatch=(await response.json()).data;peerRevision=(await saveInPeer(-.2)).revision.id;await route.abort('failed');}
        else await route.fulfill({response});
      }catch(e){routeError=e;await route.abort();}
    };
    await page.route(pattern,handler);
    try {
      const d=await exportDialog();await d.getByRole('button',{name:'开始导出',exact:true}).click();
      await expect(d.getByRole('alert')).toBeVisible();if(routeError)throw routeError;
      await expect(d.getByLabel('文件格式')).toBeDisabled();
      const batch=await submitDialog(d,page,'重试相同导出请求');if(routeError)throw routeError;
      assert.equal(submissions.length,2);assert.deepEqual(submissions[0],submissions[1]);
      assert.equal(batch.id,firstBatch.id);assert.equal(batch.items[0].jobId,firstBatch.items[0].jobId);
      assert.equal(batch.items[0].revisionId,studio.otherRevision);assert.notEqual(batch.items[0].revisionId,peerRevision);
      const output=await download(batch,'lost-response-retry');assert.equal(pixels(output,studio.otherOutput).changedPixels,0);
      return {submissions,batchId:batch.id,jobId:batch.items[0].jobId,peerRevision,output};
    }finally{await page.unroute(pattern,handler);}
  });
  await check('E04 formal-only export preserves the unsaved draft and creates no revision',async()=>{
    await setExposure(page,1.1);const before=(await revisions()).length;
    await until('persisted draft',()=>page.evaluate(id=>!!localStorage.getItem('tart:draft:'+id),photoId));
    const draft=await page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)),photoId);
    const current=(await read('/photos/'+photoId)).currentRevisionId;
    const d=await exportDialog();await d.getByRole('radio',{name:'只导出正式版本，保留草稿',exact:true}).check();
    const batch=await submitDialog(d);assert.equal(batch.items[0].revisionId,current);
    const after=await page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)),photoId);
    assert.deepEqual(after.recipe,draft.recipe);assert.equal(after.basisRevisionId,draft.basisRevisionId);
    assert.equal((await revisions()).length,before);await expect(page.locator('.save-status')).toHaveText('未保存');
    return {draftHash:draft.draftHash,basisRevisionId:draft.basisRevisionId,exportedRevision:current,revisionCount:before,output:await download(batch,'formal-with-draft')};
  });
  await check('E05 creative keeps its simple controls and freezes its own save despite a studio peer',async()=>{
    await page.close();page=peer;peer=await newPage();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();
    await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();
    creative=await raceExport('creative-race',.9,.1,'creative');
    return {...creative,creativeSimplified:true,revisionCount:(await revisions()).length};
  });
  await check('E06 restart re-exports both earlier confirmed versions with identical RGBA pixels',async()=>{
    const current=(await read('/photos/'+photoId)).currentRevisionId,count=(await revisions()).length;
    await stop();await start();
    const a=await rawExport(studio.ownRevision,'studio-after-restart'),b=await rawExport(creative.ownRevision,'creative-after-restart');
    const ad=pixels(a,studio.output),bd=pixels(b,creative.output);assert.equal(ad.changedPixels,0);assert.equal(bd.changedPixels,0);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,current);assert.equal((await revisions()).length,count);
    assert.equal(hash(fixture),report.inputs[0].sha256);return {currentRevision:current,revisionCount:count,studio:a,creative:b,studioDiff:ad,creativeDiff:bd,fixtureUnchanged:true};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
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
  report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);
  if(!report.frontendSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
