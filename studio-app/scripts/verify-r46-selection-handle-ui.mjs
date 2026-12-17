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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r46-selection-handle-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r46-selection-handle-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real packaged UI: fixed-size circular polygon controls and unchanged draft through zoom, plus real mouse/keyboard precision; R45 display patch acceptance',
  limits:['Synthetic opaque ring only; no natural photograph quality or human usability claim','Headless Edge; no visible browser or desktop application','Browser assertions plus captured screenshots; screenshots require separate visual review'],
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
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1',JAVA_TOOL_OPTIONS:'-Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r45.runId='+path.basename(run),'-jar',jar,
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

let photoId, projectId, savedRevision, beforeExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));

const pointerBefore=hash(path.join(root,'releases/current-web-build.json'));
const fixture=path.join(run,'ring.png');
const generated=spawnSync(python,['-B','-X','utf8','-c',"import sys,cv2,numpy as np;from PIL import Image;a=np.full((900,1200,3),136,np.uint8);cv2.circle(a,(620,450),180,(35,76,111),-1);cv2.circle(a,(620,450),90,(136,136,136),-1);Image.fromarray(a).save(sys.argv[1])",fixture],{encoding:'utf8',windowsHide:true});
assert.equal(generated.status,0,generated.stderr);report.fixture={file:rel(fixture),sha256:hash(fixture),size:[1200,900],center:[620,450],outerRadius:180,innerRadius:90};
async function image(){const im=page.locator('[data-testid="result-image-frame"] img');await expect(im).toHaveCount(1);await expect(im).toBeVisible({timeout:90000});await until('decoded image',()=>im.evaluate(i=>i.complete&&i.naturalWidth>0));}
const recipe=async()=>{const stored=await drafts();return stored['tart:draft:'+photoId]?JSON.parse(stored['tart:draft:'+photoId]).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
const polygon=async()=>(await recipe()).localAdjustments.find(l=>l.mask.kind==='POLYGON').mask;
async function openMasks(){const b=page.getByRole('button',{name:'蒙版与图层',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(page.getByRole('region',{name:'手动蒙版',exact:true})).toBeVisible();}
async function locate(){await openMasks();const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();await expect(page.getByTestId('polygon-move')).toBeVisible();}
async function drag(locator,dx,dy){const b=await locator.boundingBox();assert.ok(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+dx,b.y+b.height/2+dy,{steps:8});await page.mouse.up();}
async function assertUndo(before,after){await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(before);await page.getByLabel('重做草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(after);}

async function settleContours(){
  await page.waitForFunction(id=>{
    const value=JSON.parse(localStorage.getItem('tart:draft:'+id)||'null')?.recipe;
    const mask=value?.localAdjustments.find(l=>l.mask.kind==='POLYGON')?.mask;
    if(!mask)return false;
    const elements=[...document.querySelectorAll('.polygon-overlay [data-vertex],.polygon-overlay [data-hole-vertex]')];
    return elements.length===mask.points.length+(mask.holes||[]).reduce((n,r)=>n+r.length,0)&&elements.every(el=>{
      const h=el.getAttribute('data-hole-vertex');const index=el.getAttribute('data-vertex');
      const point=h?mask.holes[Number(h.split(':')[0])][Number(h.split(':')[1])]:mask.points[Number(index)];
      return Math.abs(Number(el.getAttribute('cx'))/1000-point[0])<1e-9&&Math.abs(Number(el.getAttribute('cy'))/1000-point[1])<1e-9;
    });
  },photoId);
}

let selected,translated,selectionRequest;
write();console.log('R46 selection handle UI run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(12000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  await check('U01 UI imports real image and closes a rough four-point selection',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R45 选区键盘精修验收');await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();savedRevision=(await read('/photos/'+photoId)).currentRevisionId;
    await openMasks();await page.getByTestId('add-lasso').click();await page.getByLabel('套索吸附强度数值',{exact:true}).fill('0');const frame=page.getByTestId('mask-image-frame');await expect(frame).toBeVisible();await until('decoded source',()=>frame.locator('img').evaluate(i=>i.complete&&i.naturalWidth>0));const b=await frame.boundingBox();
    for(const [x,y] of [[400,230],[840,230],[840,670],[400,670]])await page.mouse.click(b.x+b.width*x/1200,b.y+b.height*y/900);
    await page.getByRole('button',{name:'闭合选区',exact:true}).click();await expect.poll(async()=>(await recipe()).localAdjustments.length).toBe(1);assert.equal((await polygon()).points.length,4);return {photoId,projectId,savedRevision};
  });
  await check('U02 real v2 refinement exposes hole outline and even-odd overlay without saving',async()=>{
    const pending=page.waitForRequest(r=>r.url().endsWith('/object-selections')&&r.method()==='POST');await page.getByTestId('object-refine').click();selectionRequest=(await pending).postDataJSON();assert.equal(selectionRequest.analysisVersion,'grabcut-object-v2');
    await expect.poll(async()=>(await polygon()).version,{timeout:120000}).toBe(2);selected=await polygon();assert.equal(selected.holes.length,1);await expect(page.getByTestId('polygon-hole-count')).toContainText('内部空洞：1 个');await expect(page.locator('.polygon-line[data-hole="0"]')).toBeVisible();await expect(page.locator('.polygon-fill')).toHaveAttribute('fill-rule','evenodd');
    const coverage=await page.locator('.polygon-fill').evaluate(el=>({hole:el.isPointInFill(new DOMPoint(620/1200*1000,450/900*1000)),ring:el.isPointInFill(new DOMPoint(620/1200*1000,310/900*1000))}));assert.deepEqual(coverage,{hole:false,ring:true});assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);await screenshot('studio-hole-overlay');return {selectionRequest,outerPoints:selected.points.length,innerPoints:selected.holes[0].length,coverage};
  });

  async function measureNudge(key,target,expectedX,expectedY){
    await settleContours();const before=await recipe(),mask=await polygon();
    const handle=target.kind==='move'?page.getByTestId('polygon-move'):page.locator('[data-hole-vertex="0:'+target.index+'"]');
    await handle.focus();await expect(handle).toBeFocused();await assertHandleSizes();
    const frame=await page.locator('.polygon-overlay').boundingBox();assert.ok(frame&&frame.width>0&&frame.height>0);
    await page.keyboard.press(key);await expect.poll(async()=>JSON.stringify(await polygon())).not.toBe(JSON.stringify(mask));await settleContours();
    const after=await recipe(),next=await polygon();
    const a=target.kind==='move'?mask.points[0]:mask.holes[0][target.index];const b=target.kind==='move'?next.points[0]:next.holes[0][target.index];
    const dx=(b[0]-a[0])*frame.width,dy=(b[1]-a[1])*frame.height;
    assert.ok(Math.abs(dx-expectedX)<.002,JSON.stringify({dx,expectedX,frame}));assert.ok(Math.abs(dy-expectedY)<.002,JSON.stringify({dy,expectedY,frame}));
    if(target.kind==='move')for(const [oldRing,newRing] of [[mask.points,next.points],[mask.holes[0],next.holes[0]]])for(let i=0;i<oldRing.length;i++){assert.ok(Math.abs((newRing[i][0]-oldRing[i][0])*frame.width-expectedX)<.002);assert.ok(Math.abs((newRing[i][1]-oldRing[i][1])*frame.height-expectedY)<.002);}
    else {assert.deepEqual(next.points,mask.points);for(let i=0;i<mask.holes[0].length;i++)if(i!==target.index)assert.deepEqual(next.holes[0][i],mask.holes[0][i]);}
    await assertUndo(before,after);assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    return {key,target,frame:{width:frame.width,height:frame.height},cssDelta:{x:dx,y:dy},oneUndo:true,noSavedRevision:true};
  }

  let previousHandleSizes;
  async function assertHandleSizes(){
    const sizes=[];
    for(const [name,locator,min,max] of [
      ['outer',page.locator('[data-vertex="0"]'),12,14],
      ['inner',page.locator('[data-hole-vertex="0:0"]'),12,14],
      ['move',page.getByTestId('polygon-move'),20,24],
    ]){
      await expect.poll(async()=>{
        const b=await locator.boundingBox();
        report.handleMeasurements??={};report.handleMeasurements[name]={...b,min,max,geometry:await locator.evaluate(el=>({bbox:JSON.stringify(el.getBBox()),rect:el.getBoundingClientRect().toJSON(),transform:el.getAttribute('transform'),ctm:el.getScreenCTM()?.toString(),radius:el.getAttribute('r'),stroke:getComputedStyle(el).strokeWidth,vectorEffect:getComputedStyle(el).vectorEffect}))};write();
        return b&&Math.abs(b.width-b.height)<=.1&&b.width>=min-.1&&b.width<=max+.1;
      }).toBe(true);
      const b=await locator.boundingBox();sizes.push({name,width:b.width,height:b.height});
    }
    if(previousHandleSizes)for(let i=0;i<sizes.length;i++){assert.ok(Math.abs(sizes[i].width-previousHandleSizes[i].width)<.1);assert.ok(Math.abs(sizes[i].height-previousHandleSizes[i].height)<.1);}
    else previousHandleSizes=sizes;
    return sizes;
  }
  await check('Z01 actual 50 100 200 percent zoom keeps one and ten CSS pixel steps for whole masks and hole vertices',async()=>{
    const rows=[];
    for(const zoom of [50,100,200]){
      const draftBeforeZoom=await recipe();const input=page.getByLabel('预览缩放百分比',{exact:true});await input.fill(String(zoom));await input.press('Tab');await expect(input).toHaveValue(String(zoom));
      await expect.poll(async()=>(await page.locator('.polygon-overlay').boundingBox()).width).toBeCloseTo(1200*zoom/100,1);
      assert.deepEqual(await recipe(),draftBeforeZoom);const sizes=await assertHandleSizes();const mask=await polygon(),index=mask.holes[0].reduce((best,p,i)=>p[1]<mask.holes[0][best][1]?i:best,0);
      rows.push({zoom,sizes,zoomDoesNotEditDraft:true,move:await measureNudge('ArrowRight',{kind:'move'},1,0),inner:await measureNudge('Shift+ArrowUp',{kind:'vertex',index},0,-10)});
      await screenshot('studio-zoom-'+zoom);
    }
    return {zooms:rows,units:'CSS pixels of displayed image frame; not original image pixels',physicalDpiTest:false};
  });
  await check('Z02 fitting a resized desktop window recomputes keyboard steps without changing saved history',async()=>{
    const rows=[];for(const [width,height] of [[1024,768],[1920,1080]]){
      const draftBeforeResize=await recipe();await page.setViewportSize({width,height});await page.getByRole('button',{name:'适应',exact:true}).click();
      await expect(page.getByTestId('polygon-move')).toBeInViewport();
      assert.deepEqual(await recipe(),draftBeforeResize);const sizes=await assertHandleSizes();rows.push({viewport:{width,height},sizes,resizeDoesNotEditDraft:true,move:await measureNudge('Shift+ArrowDown',{kind:'move'},0,10)});
      const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight}));assert.ok(layout.width<=width+1);
    }
    assert.deepEqual(report.pageErrors,[]);return {windows:rows};
  });
  assert.equal(report.checks.length,4);assert.ok(report.checks.every(c=>c.passed));report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');fs.writeFileSync(path.join(run,'failure-aria.txt'),await page.locator('body').ariaSnapshot());}catch{}console.error(report.error);}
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
