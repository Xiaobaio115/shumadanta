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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-preview-recovery.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-preview-recovery-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Original/result preview recovery with real HTTP and CPU Worker; browser load/error events and one 503 are explicit fault injection',
  limits:['Headless recovery checks; no screen-reader or ordinary-user study','Browser decoded-image caches are bypassed with explicit error events, not claimed as natural network failures','No portrait or RAW quality claim'],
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
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}

const requests=[];
async function loaded(selector) {
  const img=page.locator(selector);await expect(img).toBeVisible({timeout:90000});
  await expect.poll(()=>img.evaluate(i=>i.complete&&i.naturalWidth>0),{timeout:90000}).toBe(true);
  return img.getAttribute('src');
}
async function draft(id) {return page.evaluate(id=>localStorage.getItem('tart:draft:'+id),id);}
function artifactFile(url) {
  const id=url.split('/').at(-2);
  const paths=Object.keys(manifest(path.join(data,'renders'))).filter(p=>path.basename(p).startsWith(id+'.'));
  assert.equal(paths.length,1);return path.resolve(root,paths[0]);
}
async function broken(url, pane) {
  const file=artifactFile(url), bytes=fs.readFileSync(file);
  fs.writeFileSync(file,bytes.subarray(0,Math.max(1,Math.floor(bytes.length/2))));
  const response=await fetch(base+url);assert.equal(response.status,410);assert.equal((await response.json()).error.code,'ARTIFACT_INTEGRITY_FAILED');
  report.faults??=[];report.faults.push({kind:'truncate isolated artifact, verify real HTTP 410, inject current image error event',file:rel(file),originalSha256:createHash('sha256').update(bytes).digest('hex'),pane});write();
  return ()=>fs.writeFileSync(file,bytes);
}
async function mode(name) {await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();}
async function side() {await page.getByLabel('对比布局').selectOption('side');}
async function assertDraft(id,before) {
  assert.equal(await draft(id),before);await expect(page.locator('.save-status')).toContainText('未保存');
}
write();console.log('R43 preview recovery run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const source=path.join(root,'frontend/public/samples/astronaut.png');
  const second=path.join(run,'astronaut.jpg');
  const conversion=spawnSync(python,['-B','-X','utf8','-c','from PIL import Image;import sys;Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2],quality=91)',source,second],{windowsHide:true,encoding:'utf8'});
  assert.equal(conversion.status,0,conversion.stderr);
  const fixtures=[source,second];report.inputs=fixtures.map(file=>({file:rel(file),sha256:hash(file),kind:'existing sample, JPEG conversion is not an independent portrait'}));
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  await page.route('**/api/v1/artifacts/**/content',r=>r.continue());
  page.on('request',r=>{if(r.method()==='POST'&&/\/(draft-previews|previews|revisions)$/.test(new URL(r.url()).pathname))requests.push({url:r.url(),body:r.postDataJSON()});});
  let projectId,ids,revisions;
  await check('P01 real PNG/JPEG import with CPU previews',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 预览恢复验收');await d.locator('input[type=file]').setInputFiles(fixtures);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];ids=imported.photoIds;assert.equal(ids.length,2);
    for(const id of imported.ingestJobIds)await until('ingest',async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state));return j.state==='SUCCEEDED';});await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+ids[0]);await loaded('.result-pane img');
    revisions=await Promise.all(ids.map(async id=>({id,revision:(await read('/photos/'+id)).currentRevisionId})));
    return {projectId,ids,revisions};
  });
  let before;
  await check('P02 broken original, failed request, then actual regeneration preserves current draft',async()=>{
    await page.getByLabel('曝光数值').fill('0.65');await page.getByLabel('曝光数值').press('Tab');
    await expect(page.locator('.save-status')).toContainText('未保存');await until('draft applied',async()=>{const saved=await draft(ids[0]);return saved&&JSON.parse(saved).recipe.colorNodes[0].params.exposureEv===.65;});
    await until('draft preview request',()=>requests.some(r=>r.url.endsWith('/draft-previews')));
    await expect(page.getByTestId('preview-quality-current')).toContainText('快速',{timeout:90000});
    const result=await loaded('.result-pane img');before=await draft(ids[0]);
    // The photo cache may now reference the draft; get original via real DOM before damaging it.
    await side();const originalUrl=await loaded('.original-pane img');await page.getByLabel('对比布局').selectOption('result');
    const restore=await broken(originalUrl,'original');
    try {
      await side();await page.locator('.original-pane img').dispatchEvent('error');await expect(page.locator('.original-pane')).toContainText('原始预览加载失败');await screenshot('studio-original-error');
      const failPattern='**/api/v1/photos/'+ids[0]+'/previews';
      await page.route(failPattern,r=>r.fulfill({status:503,json:{error:{code:'TEST_OFFLINE',message:'验收注入：连接中断',retryable:true},requestId:'preview-recovery-test'}}),{times:1});
      await page.getByRole('button',{name:'重新生成原始预览',exact:true}).click();
      await expect(page.locator('.original-pane')).toContainText('连接中断');
      await page.getByRole('button',{name:'重新生成原始预览',exact:true}).click();
      const recovered=await loaded('.original-pane img');assert.notEqual(recovered,originalUrl);assert.equal(await loaded('.result-pane img'),result);
      await assertDraft(ids[0],before);await screenshot('studio-original-recovered');
      return {originalUrl,recovered,resultUnchanged:true,draftUnchanged:true,request503Injected:true};
    } finally {restore();}
  });
  await check('P03 damaged draft result regenerates at selected quality and preserves original',async()=>{
    const original=await loaded('.original-pane img'),result=await loaded('.result-pane img');
    await page.getByLabel('对比布局').selectOption('original');const restore=await broken(result,'result');
    try {
      await side();await page.locator('.result-pane img').dispatchEvent('error');await expect(page.locator('.result-pane')).toContainText('当前结果加载失败');
      await page.getByRole('button',{name:'重新生成当前结果',exact:true}).click();const recovered=await loaded('.result-pane img');
      assert.notEqual(recovered,result);assert.equal(await loaded('.original-pane img'),original);await assertDraft(ids[0],before);
      await expect(page.getByTestId('preview-quality-current')).toContainText('快速');return {result,recovered,originalUnchanged:true,draftUnchanged:true,quality:'FAST'};
    } finally {restore();}
  });
  await check('P04 late image events cannot break the next photo',async()=>{
    const oldResult=await page.locator('.result-pane img').elementHandle(),oldOriginal=await page.locator('.original-pane img').elementHandle();
    await page.locator('.filmstrip .thumbnail-image').nth(1).click();await side();
    const result=await loaded('.result-pane img'),original=await loaded('.original-pane img');
    for(const element of [oldResult,oldOriginal])await element.evaluate(el=>{el.dispatchEvent(new Event('error'));el.dispatchEvent(new Event('load'));});
    await expect(page.locator('.canvas-message')).toHaveCount(0);assert.equal(await loaded('.result-pane img'),result);assert.equal(await loaded('.original-pane img'),original);
    await expect(page.getByTestId('preview-quality-current')).toContainText('精确');
    await page.locator('.filmstrip .thumbnail-image').nth(0).click();await loaded('.result-pane img');await assertDraft(ids[0],before);
    return {syntheticLateDomEvents:4,currentPhotoUnaffected:true,previousDraftRetained:true};
  });
  await check('P05 creative recovery shares the draft while retaining its simpler workspace',async()=>{
    await mode('轻松创作');await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();
    await side();const original=await loaded('.original-pane img'),result=await loaded('.result-pane img');
    await page.getByLabel('对比布局').selectOption('result');const restore=await broken(original,'creative original');
    try {
      await side();await page.locator('.original-pane img').dispatchEvent('error');await expect(page.locator('.original-pane')).toContainText('原始预览加载失败');
      await page.getByRole('button',{name:'重新生成原始预览',exact:true}).click();const recovered=await loaded('.original-pane img');
      assert.notEqual(recovered,original);assert.equal(await loaded('.result-pane img'),result);await assertDraft(ids[0],before);await screenshot('creative-original-recovered');
    } finally {restore();}
    await mode('专业工作室');await expect(page.getByLabel('曝光数值')).toHaveValue('0.65');await assertDraft(ids[0],before);
    return {professionalInspectorAbsent:true,creativeToolsPresent:true,sharedDraftUnchanged:true};
  });
  await check('P06 recovery creates no saved revision and undo/redo remains usable',async()=>{
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect(page.getByLabel('曝光数值')).toHaveValue('0');
    await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await expect(page.getByLabel('曝光数值')).toHaveValue('0.65');
    assert.equal(requests.filter(r=>r.url.endsWith('/revisions')).length,0);
    const after=await Promise.all(ids.map(async id=>({id,revision:(await read('/photos/'+id)).currentRevisionId})));assert.deepEqual(after,revisions);
    return {savedRevisionsUnchanged:true,noAutomaticSave:true,undoRedo:true};
  });
  assert.deepEqual(report.pageErrors,[]);report.requests=requests;report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  const workerAfter=splitWorkerManifest();report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);report.workerBytecodeAfter=workerAfter.bytecode;report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
