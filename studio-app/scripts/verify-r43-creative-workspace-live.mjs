import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-creative-workspace-live.mjs <full-web report.json> [--portrait] [--repair-v2]');
const portrait = process.argv.includes('--portrait');
const repairV2 = process.argv.includes('--repair-v2');
const boundaryMethod = repairV2 ? 'BOUNDARY_V2' : 'BOUNDARY_V1';
const textureMethod = repairV2 ? 'TEXTURE_V2' : 'TEXTURE_V1';
assert.ok(process.argv.slice(3).every(a=>['--portrait','--repair-v2'].includes(a)),'Unknown argument');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-creative-workspace-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Unobstructed creative workspace at desktop sizes, real-photo filter/repair/text workflow and exact saved restart replay',
  limits:["One licensed group JPEG; no broad portrait or occlusion quality claim","No ordinary-user observation, aesthetic score or occlusion guarantee","Real UI writes; no desktop, visible browser, official data or automatic identity reconstruction"],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  repairMethods:{boundary:boundaryMethod,texture:textureMethod},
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
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}



async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}

const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:')).map(([k,v])=>[k.slice('tart:draft:'.length),JSON.parse(v)])));
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

let photoId, projectId, savedRecipe, edited;
const recipe=async()=>(await drafts())[photoId]?.recipe??(await read('/photos/'+photoId)).currentRevision.recipe;
async function state() {return page.evaluate(()=>{const e=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('editor');const d=e?.active;return d&&JSON.parse(JSON.stringify({recipe:d.draft,hash:d.hash,dirty:d.dirty,busy:d.busy,previewState:d.previewState,previewError:d.previewError,canUndo:e.canUndoDraft,canRedo:e.canRedoDraft}));});}
async function settled() {await until('current preview settled',async()=>{const s=await state();if(s?.previewError)throw Error(s.previewError);return s&&!s.previewState&&!s.busy;},180000);await image();}
async function tool(name) {const b=page.locator('.creative-category-row').getByRole('button',{name,exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(page.locator('.creative-tray')).toBeVisible();}
async function mode(name) {await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();await settled();}
async function bounds() {
  return page.evaluate(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};const tray=document.querySelector('.creative-tray'),stage=document.querySelector('.canvas-stage'),frame=document.querySelector('[data-testid="result-image-frame"]'),bar=document.querySelector('.canvas-toolbar'),main=document.querySelector('.editor-main');return {tray:rect(tray),stage:rect(stage),frame:rect(frame),bar:rect(bar),main:rect(main),trayOverflow:tray.scrollWidth-tray.clientWidth,bodyOverflow:document.documentElement.scrollWidth-innerWidth};});
}
async function assertLayout() {
  await until('nonoverlapping layout',async()=>{const b=await bounds();return b.tray.height>100&&b.stage.right<=b.tray.x+1&&Math.abs(b.tray.y-b.main.y)<2;});
  const b=await bounds();assert.ok(b.tray.bottom<=b.main.bottom+1);assert.ok(b.stage.width>=380);assert.ok(b.stage.height>=290);assert.ok(b.frame.x>=b.stage.x-1&&b.frame.right<=b.stage.right+1&&b.frame.y>=b.stage.y-1&&b.frame.bottom<=b.stage.bottom+1,'Fit photo entirely inside stage');assert.ok(b.bar.right<=b.tray.x+1);assert.ok(b.trayOverflow<=1,'No clipped horizontal controls');assert.ok(b.bodyOverflow<=1);return b;
}
try {
  const samples=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8'));
  const sample=samples.samples.find(s=>s.filename==='group-four.jpg');assert.equal(sample.license,'CC BY 4.0');assert.equal(hash(path.join(root,sample.localPath)),sample.sha256);report.sources=[{file:sample.localPath,sha256:sample.sha256,license:sample.license,author:sample.author}];
  // Regions are fixed before any inference/edit/output. Used to check local repair support, not filter/text neutrality.
  report.scenario=portrait?'portrait-cheek':'road-patch';
  report.frozenRegions={repair:[.15,.45,.19,.49],sample:[.25,.47],safeOuterRepairBox:[.13,.43,.21,.51],otherVisibleFaces:[[.32,.23,.41,.36],[.435,.30,.56,.50],[.61,.315,.75,.58],[.72,.25,.98,.72],[.21,.085,.26,.15],[.32,0,.36,.06],[.88,.045,.96,.16]]};
  if(portrait) {
    const frozenPath=path.join(root,'.run/r43-portrait-repair-1e3059d8-d6dc-4219-8a16-7c4eeca23642/frozen-cases.json');
    assert.equal(hash(frozenPath),'6c52703e599fadb9bec33e36f386e8ab85e851a33302c4dcb7ca1be7122764c0');
    const c=JSON.parse(fs.readFileSync(frozenPath,'utf8')).cases.find(c=>c.id==='group-cheek');
    report.frozenPortrait={file:rel(frozenPath),sha256:hash(frozenPath),case:c.id};
    // Canvas pointer rounding changes the precise ellipse slightly; retain the actual layer below.
    report.frozenRegions={repair:[2832/3088,1089/2316,2884/3088,1141/2316],sample:[2805/3088,1108/2316],safeOuterRepairBox:[2812/3088,1069/2316,2904/3088,1161/2316],otherVisibleFaces:report.frozenRegions.otherVisibleFaces.filter((_,i)=>i!==3)};
    report.limits.push('UI pointer rounding differs from the exact worker ellipse; this receipt verifies the recorded actual layer');
  }
  fs.writeFileSync(path.join(run,'frozen-regions.json'),JSON.stringify(report.frozenRegions,null,2),{flag:'wx'});write();
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  let initialRevision, initialRecipe;
  await check('Import licensed real group photo through creative entry',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 轻松创作画布');await d.locator('input[type=file]').setInputFiles(path.join(root,sample.localPath));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);photoId=result.photoIds[0];projectId=new URL(response.url()).pathname.split('/')[4];for(const id of result.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/creative/'+projectId+'?photoId='+photoId);await settled();const p=await read('/photos/'+photoId);initialRevision=p.currentRevisionId;initialRecipe=p.currentRevision.recipe;for(const b of await page.getByRole('button',{name:'关闭通知',exact:true}).all())if(await b.isVisible())await b.click();return {photoId,projectId,initialRevision};
  });
  await check('All 16 tool trays preserve a visible fit photo at five desktop sizes',async()=>{
    const rows=[];for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[1280,720],[1024,768]]) {
      await page.setViewportSize({width,height});for(const name of ['美颜','滤镜','调色','妆发','局部模糊','细节','AI 写真','换背景','消除','贴纸','文字','拼图','局部光线','圈选','裁剪','历史']) {await tool(name);await page.getByRole('button',{name:'适应',exact:true}).click();try {rows.push({width,height,tool:name,passed:true,...await assertLayout()});} catch(error) {rows.push({width,height,tool:name,passed:false,error:String(error),...await bounds()});await screenshot(`layout-failure-${width}-${name}`);}report.layoutCases=rows;write();}
      await tool('美颜');await screenshot('beauty-'+width+'x'+height);const before=(await bounds()).stage.width;await page.getByRole('button',{name:'收起工具参数',exact:true}).click();await expect(page.locator('.creative-tray')).toBeHidden();const after=await page.locator('.canvas-stage').boundingBox();assert.ok(after.width>before+280);
    }
    assert.ok(rows.every(r=>r.passed),JSON.stringify(rows.filter(r=>!r.passed)));assert.deepEqual(await recipe(),initialRecipe);assert.equal((await state()).dirty,false);await page.setViewportSize({width:1440,height:900});return {cases:rows,noDraftFromNavigation:true};
  });
  await check('Keyboard, long-panel scrolling, focus mode and DPR2 preserve usable tools',async()=>{
    await page.setViewportSize({width:1024,height:768});await tool('美颜');const tray=page.locator('.creative-tray');const close=page.getByRole('button',{name:'收起工具参数',exact:true});await close.focus();await page.keyboard.press('Tab');await page.keyboard.press('End');await tray.hover();await page.mouse.wheel(0,1600);await expect.poll(()=>tray.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);await expect(close).toBeVisible();await close.focus();await page.keyboard.press('Enter');await expect(tray).toBeHidden();
    await tool('滤镜');await page.getByRole('button',{name:'全屏专注预览',exact:true}).click();await expect(page.locator('.creative-tools')).toHaveCount(0);await page.keyboard.press('Escape');await expect(page.locator('.creative-tools')).toBeVisible();assert.equal(await page.locator('.editor-page').evaluate(e=>e.classList.contains('creative-tray-open')),false);assert.deepEqual(await recipe(),initialRecipe);
    await page.setViewportSize({width:640,height:800});await tool('调色');await page.getByRole('button',{name:'适应',exact:true}).click();const narrow=await bounds();assert.ok(narrow.stage.bottom<=narrow.tray.y);assert.ok(narrow.stage.height>=160);assert.ok(narrow.trayOverflow<=1);await screenshot('narrow-bottom-shelf');
    const original=page;const context=await browser.newContext({viewport:{width:1280,height:720},deviceScaleFactor:2});page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));await page.goto(base+'/#/creative/'+projectId+'?photoId='+photoId);await settled();await tool('美颜');await page.getByRole('button',{name:'适应',exact:true}).click();const dpr2=await assertLayout();await screenshot('beauty-dpr2');await context.close();page=original;await page.setViewportSize({width:1440,height:900});return {keyboard:true,longPanel:true,focus:true,narrow,dpr2};
  });
  let filtered;
  await check('Filter intensity immediately updates draft without applying or saving',async()=>{
    await tool('滤镜');await page.locator('.looks-preset').first().click();await page.getByLabel('滤镜强度数值',{exact:true}).fill('35');await settled();const s=await state();assert.ok(s.dirty);assert.notDeepEqual(s.recipe,initialRecipe);assert.deepEqual(s.recipe.localAdjustments,initialRecipe.localAdjustments);assert.equal((await read('/photos/'+photoId)).currentRevisionId,initialRevision);await screenshot('live-filter-draft');
    // Explicit baseline version solely for an independent full-resolution repair comparison.
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});filtered=await exportPng('filtered-before-repair');return {draft:s,filtered};
  });
  let repaired;
  await check('Real canvas spot repair remains usable while parameter tray stays open',async()=>{
    await tool('消除');await page.getByTestId('repair-new').click();const frame=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(frame);const region=report.frozenRegions;await page.mouse.move(frame.x+frame.width*region.repair[0],frame.y+frame.height*region.repair[1]);await page.mouse.down();await page.mouse.move(frame.x+frame.width*region.repair[2],frame.y+frame.height*region.repair[3],{steps:8});await page.mouse.up();if(portrait){const handle=await page.getByTestId('repair-source').boundingBox();assert.ok(handle);const sx=frame.x+frame.width*region.sample[0],sy=frame.y+frame.height*region.sample[1];assert.ok(sx>=handle.x&&sx<=handle.x+handle.width&&sy>=handle.y&&sy<=handle.y+handle.height,'Frozen nearby sample must exercise the overlapping handle');}await page.mouse.click(frame.x+frame.width*region.sample[0],frame.y+frame.height*region.sample[1]);await page.getByTestId('repair-result').click();await settled();const s=await state(),layer=s.recipe.localAdjustments.find(l=>l.kind==='LOCAL_HEAL');assert.ok(layer&&layer.params.sourceOffsetX!==0);assert.equal(layer.params.method,boundaryMethod);if(portrait){assert.ok(Math.abs((layer.mask.x1+layer.mask.x2)/2+layer.params.sourceOffsetX-region.sample[0])<2/frame.width);assert.ok(Math.abs((layer.mask.y1+layer.mask.y2)/2+layer.params.sourceOffsetY-region.sample[1])<2/frame.height);}
    const fullStrength=await recipe();
    await page.getByRole('slider',{name:'修补强度',exact:true}).fill('55');await settled();
    const reducedStrength=await recipe();assert.equal(reducedStrength.localAdjustments.find(l=>l.id===layer.id).params.amount,.55);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,filtered.revisionId);
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),fullStrength);
    await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),reducedStrength);
    await page.getByRole('slider',{name:'修补强度',exact:true}).fill('100');await settled();assert.deepEqual(await recipe(),fullStrength);
    const textured=await recipe();await page.getByTestId('repair-method').selectOption('CLONE');await settled();const cloned=await recipe();assert.ok(!Object.hasOwn(cloned.localAdjustments.find(l=>l.id===layer.id).params,'method'));assert.equal((await read('/photos/'+photoId)).currentRevisionId,filtered.revisionId);
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),textured);
    await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),cloned);
    await page.getByTestId('repair-method').selectOption(textureMethod);await settled();assert.equal((await recipe()).localAdjustments.find(l=>l.id===layer.id).params.method,textureMethod);assert.equal((await read('/photos/'+photoId)).currentRevisionId,filtered.revisionId);
    await page.getByTestId('repair-method').selectOption(boundaryMethod);await settled();assert.deepEqual(await recipe(),textured);await assertLayout();await screenshot('repair-with-visible-photo');
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});repaired=await exportPng('repaired');
    const pixelInput={a:path.join(root,filtered.file),b:path.join(root,repaired.file),regions:report.frozenRegions,out:run};const inputPath=path.join(run,'repair-pixels-input.json');fs.writeFileSync(inputPath,JSON.stringify(pixelInput),{flag:'wx'});
    const q=spawnSync(python,['-B','-X','utf8','-c',"import sys,json,math;from PIL import Image;import numpy as np;from pathlib import Path;q=json.loads(Path(sys.argv[1]).read_text());a=np.array(Image.open(q['a']).convert('RGBA'));b=np.array(Image.open(q['b']).convert('RGBA'));assert a.shape==b.shape;h,w=a.shape[:2];changed=np.any(a!=b,axis=2);box=q['regions']['safeOuterRepairBox'];l,t,r,bt=[math.floor(box[0]*w),math.floor(box[1]*h),math.ceil(box[2]*w),math.ceil(box[3]*h)];outside=changed.copy();outside[t:bt,l:r]=False;assert not outside.any();assert changed.any();faces=[]\nfor box in q['regions']['otherVisibleFaces']:\n l0,t0,r0,b0=[math.floor(box[0]*w),math.floor(box[1]*h),math.ceil(box[2]*w),math.ceil(box[3]*h)];n=int(changed[t0:b0,l0:r0].sum());assert n==0;faces.append(n)\nImage.fromarray(a[t:bt,l:r]).save(Path(q['out'])/'repair-before-native.png');Image.fromarray(b[t:bt,l:r]).save(Path(q['out'])/'repair-after-native.png');print(json.dumps({'dimensions':[w,h],'changedPixels':int(changed.sum()),'outsideChanges':0,'otherVisibleFacesChanges':faces}))",inputPath],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(q.status,0,q.stderr);return {repaired,layer,pixels:JSON.parse(q.stdout)};
  });
  await check('Text exact undo redo and mode switching keep the shared draft without saving',async()=>{
    const before=(await state()).recipe;await tool('文字');await page.getByTestId('overlay-add-text').click();await page.getByLabel('文字内容',{exact:true}).fill('Our day');await settled();const first=await recipe();await page.getByLabel('文字内容',{exact:true}).fill('Our day together');await settled();const second=await recipe();
    const actions=page.getByRole('region',{name:'文字与内置贴纸',exact:true});await actions.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until('undo text',async()=>isDeepStrictEqual(await recipe(),first));await actions.getByRole('button',{name:'重做草稿操作',exact:true}).click();await until('redo text',async()=>isDeepStrictEqual(await recipe(),second));await settled();await screenshot('creative-final');
    await mode('专业工作室');assert.deepEqual(await recipe(),second);await expect(page.locator('.creative-tools')).toHaveCount(0);if(!await page.locator('.inspector-panel').isVisible())await page.getByRole('button',{name:'显示编辑面板',exact:true}).click();await expect(page.locator('.inspector-panel')).toBeVisible();await screenshot('professional-shared-draft');await mode('轻松创作');assert.deepEqual(await recipe(),second);await expect(page.locator('.inspector-panel')).toHaveCount(0);assert.equal((await read('/photos/'+photoId)).currentRevisionId,repaired.revisionId);assert.deepEqual(second.localAdjustments,before.localAdjustments);savedRecipe=second;return {exactUndoRedo:true,noImplicitSave:true,sharedLocalAdjustments:true};
  });
  await check('Final saved PNG exactly replays after isolated services restart',async()=>{
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});edited=await exportPng('finished');await stop();await start();await page.reload();await settled();assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,savedRecipe);const replay=await exportPng('restarted');const q=spawnSync(python,['-B','-X','utf8','-c',"import sys;from PIL import Image;import numpy as np;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;assert np.array_equal(a,b);print('0')",path.join(root,edited.file),path.join(root,replay.file)],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(q.status,0,q.stderr);return {edited,replay,changedRgbaComponents:0};
  });
  if(repairV2) await check('Saved V1 repair remains explicit in both modes; upgrade is reversible and never auto-saves',async()=>{
    const cases=[];
    for(const legacyMethod of ['TEXTURE_V1','BOUNDARY_V1']) {
      // Explicit API fixture creates an existing old-version recipe; every subsequent edit uses the real UI.
      const current=await read('/photos/'+photoId),legacy=structuredClone(savedRecipe);
      const layer=legacy.localAdjustments.find(l=>l.kind==='LOCAL_HEAL');assert.ok(layer);layer.params.method=legacyMethod;
      const bootstrap=await read('/system/bootstrap');
      const response=await fetch(base+'/api/v1/photos/'+photoId+'/revisions',{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':bootstrap.nonce,'Idempotency-Key':randomUUID(),'If-Match':'"'+current.version+'"'},body:JSON.stringify({parentId:current.currentRevisionId,recipe:legacy,label:'Existing '+legacyMethod+' browser compatibility fixture'})});
      assert.ok(response.ok,await response.clone().text());const receipt=(await response.json()).data;
      await page.close();page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
      await page.goto(base+'/#/creative/'+projectId+'?photoId='+photoId);await settled();await tool('消除');
      await expect(page.getByTestId('repair-method')).toHaveValue(legacyMethod);
      await expect(page.getByTestId('repair-method').locator('option:checked')).toContainText('旧版');
      assert.deepEqual(await recipe(),legacy);assert.equal((await state()).dirty,false);
      await mode('专业工作室');assert.deepEqual(await recipe(),legacy);await expect(page.locator('.creative-tools')).toHaveCount(0);
      await mode('轻松创作');await tool('消除');assert.deepEqual(await recipe(),legacy);
      await page.getByTestId('repair-method').selectOption('BOUNDARY_V2');await settled();const upgraded=await recipe();assert.equal(upgraded.localAdjustments.find(l=>l.id===layer.id).params.method,'BOUNDARY_V2');
      assert.equal((await read('/photos/'+photoId)).currentRevisionId,receipt.revision.id);
      await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),legacy);await expect(page.getByTestId('repair-method')).toHaveValue(legacyMethod);
      await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),upgraded);
      await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await settled();assert.deepEqual(await recipe(),legacy);
      assert.equal((await read('/photos/'+photoId)).currentRevisionId,receipt.revision.id);await screenshot('legacy-'+legacyMethod.toLowerCase());
      cases.push({method:legacyMethod,revisionId:receipt.revision.id,unchangedOnOpen:true,sharedDraft:true,upgradeUndoRedo:true,noImplicitSave:true});
    }
    return {cases,fixtureSetup:'Explicit real API revision; subsequent mode and method edits are browser interactions'};
  });
  assert.deepEqual(report.pageErrors,[]);for(const s of report.sources)assert.equal(hash(path.join(root,s.file)),s.sha256);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{report.failureRecipe=await recipe();report.expectedSavedRecipe=savedRecipe;await screenshot('failure');}catch{}console.error(report.error);}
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
