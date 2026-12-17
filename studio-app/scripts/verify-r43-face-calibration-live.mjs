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
const guard = process.argv[3] === '--r67';
assert.ok(process.argv.length === 3 || (guard && process.argv.length === 4));
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-face-calibration-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', (guard ? 'r67-face-guard-live-' : 'r43-face-calibration-live-') + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real multi-person anchor ownership at zero/disabled strength; undo/redo, local correction, mode sharing, saved PNG and restart',
  limits:["One licensed group JPEG; no broad portrait or occlusion quality claim","Detected boxes and manually frozen visible-person rectangles only; no guarantee for missed people","Real UI writes; no desktop, visible browser, official data or automatic identity reconstruction"],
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
report.workerSources=manifest(path.join(root,'worker/studio_worker'));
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
const controls=()=>page.getByRole('region',{name:'五官与身体参数',exact:true});
const undo=()=>page.getByRole('button',{name:'撤销草稿操作',exact:true}).first();
const redo=()=>page.getByRole('button',{name:'重做草稿操作',exact:true}).first();
let landmarksJobId;
if (guard) {
  const helper = path.join(root, 'scripts/r67-portrait-writes.mjs');
  fs.copyFileSync(helper, path.join(run, 'guard.mjs'));
  report.helper = {file:rel(helper),sha256:hash(helper)};
  report.webWrites = [];
  report.scope += '; real FAST, EXACT and save validation for overlapping faces and missing evidence';
}
let photoId, projectId, detected, owner, neighbor, target, baseline, edited, savedRecipe;
const recipe=async()=>(await drafts())[photoId]?.recipe??(await read('/photos/'+photoId)).currentRevision.recipe;
async function targetAnchors(){return (await recipe()).geometry.targets.find(t=>t.id===target.id).anchors;}
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}
async function enterPortrait(){
  if(!await controls().isVisible())await page.locator('.inspector-panel').getByRole('button',{name:'人像精修',exact:true}).click();await expect(controls()).toBeVisible();
}
async function dragTo(point){
  const a=await page.getByRole('button',{name:'调整锚点 1',exact:true}).boundingBox(),f=await page.getByTestId('parametric-overlay').boundingBox();assert.ok(a&&f);
  await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(f.x+f.width*point[0],f.y+f.height*point[1],{steps:10});await page.mouse.up();
}
write();console.log('Face calibration run '+run);
try{
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8'));
  const sample=manifest.samples.find(s=>s.filename==='group-four.jpg');assert.equal(sample.license,'CC BY 4.0');assert.equal(sample.localPath,'verification/r25-samples/group-four.jpg');assert.equal(hash(path.join(root,sample.localPath)),sample.sha256);
  report.sources=[{file:sample.localPath,sha256:sample.sha256,license:sample.license,author:sample.author,sourceUrl:sample.pageUrl}];
  report.modelHashes=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(path.join(root,'worker/models',n))]));
  // Frozen from visual inspection before detection/output, independent of model boxes.
  const regions={ownerHint:[.36,.32],unselected:[{name:'middle foreground',box:[.435,.30,.56,.50]},{name:'center right foreground',box:[.61,.315,.75,.58]},{name:'right foreground',box:[.72,.25,.98,.72]},{name:'background left',box:[.21,.085,.26,.15]},{name:'background partial',box:[.32,0,.36,.06]},{name:'background right',box:[.88,.045,.96,.16]}]};
  const regionsFile=path.join(run,'frozen-regions.json');fs.writeFileSync(regionsFile,JSON.stringify(regions,null,2),{flag:'wx'});report.frozenRegions={file:rel(regionsFile),sha256:hash(regionsFile),frozenAt:new Date().toISOString()};write();
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  if (guard) page.on('response', response => {
    const req = response.request();
    const route = new URL(req.url()).pathname.split('/').at(-1);
    if (req.method() !== 'POST' || !['draft-previews', 'revisions'].includes(route)) return;
    const payload = req.postDataJSON();
    if (!payload?.recipe?.geometry?.targets?.some(t => t.enabled && t.amount !== 0)) return;
    report.webWrites.push({route, status:response.status(), jobId:payload.faceLandmarksJobId,
      quality:payload.previewQuality, embedded:JSON.stringify(payload.recipe).includes('faceLandmarksJobId')});
  });
  await check('Import licensed group JPEG and export the untouched baseline',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 人物锚点归属');await d.locator('input[type=file]').setInputFiles(path.join(root,sample.localPath));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,1);photoId=result.photoIds[0];projectId=new URL(response.url()).pathname.split('/')[4];for(const id of result.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();baseline=await exportPng('baseline');return {projectId,photoId,baseline};
  });
  await check('Detect actual people and pin zero-value controls to one visually chosen person',async()=>{
    await enterPortrait();const submitted=page.waitForResponse(r=>r.url().endsWith('/photos/'+photoId+'/face-landmarks')&&r.request().method()==='POST');await controls().getByRole('button',{name:'定位五官',exact:true}).click();const response=await submitted;assert.ok(response.ok());const detectionJob=(await response.json()).data;landmarksJobId=detectionJob.jobId;
    await until('fine detection',async()=>{const job=await read('/photos/'+photoId+'/face-landmarks/'+detectionJob.jobId);if(job?.state==='FAILED')throw Error(JSON.stringify(job));detected=job?.detection;return !!detected;},180000);
    assert.ok(detected.faces.length>=2);assert.equal(detected.skippedFaces,0);assert.equal(detected.truncated,false);
    owner=[...detected.faces].sort((a,b)=>Math.hypot(a.x+a.width/2-regions.ownerHint[0],a.y+a.height/2-regions.ownerHint[1])-Math.hypot(b.x+b.width/2-regions.ownerHint[0],b.y+b.height/2-regions.ownerHint[1]))[0];
    assert.ok(Math.hypot(owner.x+owner.width/2-regions.ownerHint[0],owner.y+owner.height/2-regions.ownerHint[1])<.12,'Selected visible foreground person, not a small background face');
    neighbor=detected.faces.filter(f=>f.id!==owner.id).sort((a,b)=>Math.hypot(a.x-owner.x,a.y-owner.y)-Math.hypot(b.x-owner.x,b.y-owner.y))[0];
    await until('initial detect action completed',async()=>await controls().getByRole('button',{name:'定位五官',exact:true}).isEnabled());
    if(!(await recipe()).geometry.targets.some(t=>t.groupId==='face-shape-'+owner.id)){
      await controls().getByLabel('选择定位人物',{exact:true}).selectOption(owner.id);await controls().getByRole('button',{name:'添加此人物参数',exact:true}).click();
    }
    await until('chosen target',async()=>{target=(await recipe()).geometry.targets.find(t=>t.groupId==='face-shape-'+owner.id&&t.feature==='NOSE_WIDTH');return !!target;});
    assert.ok((await recipe()).geometry.targets.every(t=>t.amount===0));await controls().getByLabel('选择参数目标',{exact:true}).selectOption(target.id);
    const expectedPerson='人物 '+(detected.faces.findIndex(f=>f.id===owner.id)+1);
    // A selected subset must retain the detection's ordinal, not its insertion rank.
    await expect(controls().getByLabel('选择参数目标',{exact:true}).locator('option:checked')).toHaveText(expectedPerson+' · 鼻翼宽度');
    await expect(controls().getByTestId('parametric-person-context')).toContainText(expectedPerson);
    report.personLabels={owner:owner.id,expected:expectedPerson,studio:await controls().getByLabel('选择参数目标',{exact:true}).locator('option:checked').textContent()};
    fs.writeFileSync(path.join(run,'detected-faces.json'),JSON.stringify(detected,null,2),{flag:'wx'});return {detectedPeople:detected.faces.length,owner:owner.id,neighbor:neighbor.id,targetId:target.id,targets:(await recipe()).geometry.targets.length};
  });
  if (guard) await check('Guard FAST / EXACT / save against real overlap and invalid provenance', async () => {
    await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});
    const {checkPortraitWrites} = await import('./r67-portrait-writes.mjs');
    report.guardWrites = await checkPortraitWrites({base,photoId,read,jobId:landmarksJobId,detected,data,done});
    return {accepted:report.guardWrites.acceptedPreviews, rejected:report.guardWrites.rejections.length};
  });
  await check('Reject real cross-person drags at zero and disabled strength without damaging redo',async()=>{
    await controls().getByRole('button',{name:'校准画布锚点',exact:true}).click();await expect(page.getByTestId('parametric-overlay')).toBeVisible();
    const initial=await recipe();await page.getByRole('button',{name:'调整锚点 1',exact:true}).press('ArrowRight');await until('legal local correction persisted',async()=>!isDeepStrictEqual(await recipe(),initial));const local=await recipe();
    await undo().click();await until('undo local correction',async()=>isDeepStrictEqual(await recipe(),initial));await expect(redo()).toBeEnabled();
    const before=(await drafts())[photoId];await dragTo([neighbor.x+neighbor.width/2,neighbor.y+neighbor.height/2]);await expect(controls().getByRole('alert')).toContainText('其他人物');assert.deepEqual((await drafts())[photoId],before);await expect(redo()).toBeEnabled();await controls().getByRole('alert').scrollIntoViewIfNeeded();await screenshot('zero-neighbor-rejected');
    await redo().click();await until('redo remains exact',async()=>isDeepStrictEqual(await recipe(),local));await undo().click();await until('back at original',async()=>isDeepStrictEqual(await recipe(),initial));
    await controls().getByLabel('启用参数目标',{exact:true}).uncheck();await until('disabled persisted',async()=>!(await recipe()).geometry.targets.find(t=>t.id===target.id).enabled);const disabled=(await drafts())[photoId];await dragTo([neighbor.x+neighbor.width/2,neighbor.y+neighbor.height/2]);await expect(controls().getByRole('alert')).toContainText('其他人物');assert.deepEqual((await drafts())[photoId],disabled);
    await controls().getByLabel('启用参数目标',{exact:true}).check();await until('enabled persisted',async()=>(await recipe()).geometry.targets.find(t=>t.id===target.id).enabled);
    const beforeBackground=await recipe();await dragTo([.08,.7]);await expect(controls().getByRole('alert')).toContainText('当前人物');assert.deepEqual(await recipe(),beforeBackground);
    return {zeroRejected:true,disabledRejected:true,backgroundRejected:true,redoPreserved:true,rejectedDraftsUnchanged:true};
  });
  await check('Allow small correction and strength, then share exact draft with simpler creative mode',async()=>{
    const before=await recipe();await page.getByRole('button',{name:'调整锚点 1',exact:true}).press('ArrowRight');await until('correction',async()=>!isDeepStrictEqual(await recipe(),before));
    await page.getByRole('button',{name:'完成锚点校准，查看结果',exact:true}).click();await controls().getByLabel('鼻翼宽度数值',{exact:true}).fill('10');await controls().getByLabel('鼻翼宽度数值',{exact:true}).press('Tab');
    await until('ten percent applied',async()=>(await recipe()).geometry.targets.find(t=>t.id===target.id).amount===.1);savedRecipe=await recipe();
    await page.locator('.inspector-panel').getByRole('button',{name:'调色',exact:true}).click();
    await expect(controls()).toHaveCount(0);await enterPortrait();
    await controls().getByLabel('选择参数目标',{exact:true}).selectOption(target.id);
    await expect(controls().getByTestId('parametric-person-context')).toContainText(report.personLabels.expected);
    assert.deepEqual(await recipe(),savedRecipe);report.personLabels.toolSwitchRetained=true;
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();await page.getByRole('button',{name:'美颜',exact:true}).click();
    await expect(page.getByRole('region',{name:'自然微调',exact:true})).toBeVisible();await expect(page.getByTestId('parametric-person-context')).toContainText(report.personLabels.expected);report.personLabels.creative=await page.getByTestId('parametric-person-context').textContent();await expect(page.getByRole('button',{name:'校准画布锚点',exact:true})).toHaveCount(0);await expect(page.locator('.inspector-panel')).toHaveCount(0);assert.deepEqual(await recipe(),savedRecipe);await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});await screenshot('creative-shared-facial-draft');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await enterPortrait();await controls().getByLabel('选择参数目标',{exact:true}).selectOption(target.id);assert.deepEqual(await recipe(),savedRecipe);
    await controls().getByLabel('鼻翼宽度数值',{exact:true}).fill('11');
    await until('still editable after mode switch',async()=>(await recipe()).geometry.targets.find(t=>t.id===target.id).amount===.11);
    await undo().click();await until('mode switch edit undo',async()=>isDeepStrictEqual(await recipe(),savedRecipe));
    report.personLabels.editAfterModeSwitch=true;
    return {targetId:target.id,amount:.1,sharedWithoutSaving:true,calibrationHiddenInCreative:true};
  });
  if (guard) await check('Recover unsaved face edits with the original detection reference',async()=>{
    const before = (await drafts())[photoId];
    assert.equal(before.faceLandmarksJobId,landmarksJobId);
    assert.deepEqual(before.recipe,savedRecipe);
    const baselineId = (await read('/photos/'+photoId)).currentRevisionId;
    await page.reload();
    const recover = page.getByRole('button',{name:'恢复草稿',exact:true});
    await expect(recover).toBeVisible({timeout:30000});
    const pending = page.waitForResponse(r => r.url().endsWith('/photos/'+photoId+'/draft-previews') && r.request().method()==='POST');
    await recover.click();
    const response=await pending;
    assert.ok(response.ok(), await response.text());
    assert.equal(response.request().postDataJSON().faceLandmarksJobId,landmarksJobId);
    await done((await response.json()).data.jobId);
    const restored = (await drafts())[photoId];
    assert.equal(restored.faceLandmarksJobId,landmarksJobId);
    assert.deepEqual(restored.recipe, savedRecipe);
    assert.equal(restored.draftHash,before.draftHash);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,baselineId);
    return {sameDraft:true,sameReference:true,baselineUnchanged:true};
  });
  await check('Save real PNG and prove unselected visible-person pixels unchanged',async()=>{
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,savedRecipe);edited=await exportPng('adjusted');
    if (guard) {
      for (const route of ['draft-previews','revisions']) {
        assert.ok(report.webWrites.some(w => w.route === route && w.status >= 200 && w.status < 300), JSON.stringify(report.webWrites));
      }
      for (const write of report.webWrites) {
        assert.equal(write.jobId,landmarksJobId);
        assert.equal(write.embedded,false);
        assert.ok(write.status >= 200 && write.status < 300,JSON.stringify(write));
      }
    }
    const input={baseline:path.join(root,baseline.file),edited:path.join(root,edited.file),regions,detected,owner:owner.id,out:run};const inputFile=path.join(run,'pixel-input.json');fs.writeFileSync(inputFile,JSON.stringify(input),{flag:'wx'});
    const pixels=spawnSync(python,['-B','-X','utf8','-c',String.raw`import sys,json,math
from PIL import Image
import numpy as np
from pathlib import Path
q=json.loads(Path(sys.argv[1]).read_text());a=np.array(Image.open(q['baseline']).convert('RGBA'));b=np.array(Image.open(q['edited']).convert('RGBA'));assert a.shape==b.shape
h,w=a.shape[:2];changed=np.any(a!=b,axis=2);rows=[]
def check(name,box):
 x0,y0,x1,y1=box;roi=(math.floor(x0*w),math.floor(y0*h),min(w,math.ceil(x1*w)),min(h,math.ceil(y1*h)))
 l,t,r,bt=roi;n=int(np.count_nonzero(changed[t:bt,l:r]));assert n==0,(name,n);rows.append({'name':name,'pixelBox':roi,'changedPixels':n})
for r in q['regions']['unselected']:check(r['name'],r['box'])
for f in q['detected']['faces']:
 if f['id']!=q['owner']:check(f['id'],[f['x'],f['y'],f['x']+f['width'],f['y']+f['height']])
f=next(f for f in q['detected']['faces'] if f['id']==q['owner']);l=max(0,math.floor(f['x']*w)-30);t=max(0,math.floor(f['y']*h)-30);r=min(w,math.ceil((f['x']+f['width'])*w)+30);bt=min(h,math.ceil((f['y']+f['height'])*h)+30)
assert int(np.count_nonzero(changed[t:bt,l:r]))>0
Image.fromarray(a[t:bt,l:r]).save(Path(q['out'])/'owner-baseline-crop.png');Image.fromarray(b[t:bt,l:r]).save(Path(q['out'])/'owner-adjusted-crop.png')
print(json.dumps({'dimensions':[w,h],'changedPixels':int(changed.sum()),'unselected':rows,'ownerChangedPixels':int(changed[t:bt,l:r].sum())}))`,inputFile],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(pixels.status,0,pixels.stderr);const result=JSON.parse(pixels.stdout);fs.writeFileSync(path.join(run,'pixels.json'),JSON.stringify(result,null,2),{flag:'wx'});return {edited,...result};
  });
  await check('Restart exact saved replay and reject restored zero calibration without provenance',async()=>{
    await stop();await start();await page.reload();await image();assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,savedRecipe);const replay=await exportPng('restarted');
    const same=spawnSync(python,['-B','-X','utf8','-c',"import sys;from PIL import Image;import numpy as np;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;assert np.array_equal(a,b);print('0')",path.join(root,edited.file),path.join(root,replay.file)],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(same.status,0,same.stderr);
    await enterPortrait();await controls().getByLabel('选择参数目标',{exact:true}).selectOption(target.id);await expect(controls().getByLabel('选择参数目标',{exact:true}).locator('option:checked')).toHaveText('待确认分组 1 · 鼻翼宽度');await expect(controls().getByTestId('parametric-person-context')).toContainText('待重新定位');report.personLabels.restored=await controls().getByTestId('parametric-person-context').textContent();await controls().getByRole('button',{name:'当前参数归零',exact:true}).click();await until('zero restored target',async()=>(await recipe()).geometry.targets.find(t=>t.id===target.id).amount===0);
    await controls().getByRole('button',{name:'校准画布锚点',exact:true}).click();const before=(await drafts())[photoId];await page.getByRole('button',{name:'调整锚点 1',exact:true}).press('ArrowRight');await expect(controls().getByRole('alert')).toContainText('对应关系');assert.deepEqual((await drafts())[photoId],before);
    await undo().click();await until('undo zero exact saved version',async()=>isDeepStrictEqual(await recipe(),savedRecipe));await controls().getByRole('alert').scrollIntoViewIfNeeded();await screenshot('restored-ownership-rejected');return {replay,changedComponents:0,zeroAllowed:true,unprovenCalibrationRejected:true,undoPreserved:true};
  });
  assert.deepEqual(report.pageErrors,[]);for(const s of report.sources)assert.equal(hash(path.join(root,s.file)),s.sha256);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{report.failureRecipe=await recipe();report.expectedSavedRecipe=savedRecipe;await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  report.workerSourcesUnchanged=JSON.stringify(manifest(path.join(root,'worker/studio_worker')))===JSON.stringify(report.workerSources);if(!report.workerSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
