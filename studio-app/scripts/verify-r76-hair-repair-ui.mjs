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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r76-hair-repair-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const fine = true;
const run = path.join(root, '.run', 'r76' + '-hair-repair-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Full-size real portrait: source-traced manual alpha repair through actual pointer gestures, undo/redo, native export and restart',
  limits:['One licensed 4024x6024 decoded RAW portrait, no new independent sample','Source-traced strokes reproduced by automation; not a human usability study or automatic matting model','Frozen point probes and visual quality are separate from workflow assertions; fine-hair acceptance remains open'],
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
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}


async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');assert.equal(batch.items[0].revisionId,(await read('/photos/'+photoId)).currentRevisionId);
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),revisionId:batch.items[0].revisionId};
}

let photoId, projectId, savedRevision, beforeExport;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));
const frameStyles=()=>page.locator('.image-transform.canvas-transparency').evaluateAll(xs=>xs.map(x=>({color:getComputedStyle(x).backgroundColor,image:getComputedStyle(x).backgroundImage})));
async function assertBackdrop(value) {
  await expect(page.locator('.canvas-area')).toHaveAttribute('data-canvas-backdrop',value);
  const styles=await frameStyles();assert.ok(styles.length>0);
  for(const s of styles) if(value==='checker')assert.ok(s.image.includes('conic-gradient'));else {assert.equal(s.image,'none');assert.equal(s.color,{white:'rgb(255, 255, 255)',gray:'rgb(128, 128, 128)',black:'rgb(0, 0, 0)'}[value]);}
  return styles;
}
function pixels(a,b) {
  const p=spawnSync(python,['-B','-X','utf8','-c',"import sys,json,numpy as np;from PIL import Image;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;print(json.dumps({'changedPixels':int(np.count_nonzero(np.any(a!=b,axis=-1))),'transparentPixels':int(np.count_nonzero(a[:,:,3]==0)),'partialPixels':int(np.count_nonzero((a[:,:,3]>0)&(a[:,:,3]<255)))}))",a,b],{windowsHide:true,encoding:'utf8'});
  assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
}

write();console.log('Full-size manual hair repair: '+run);
let baselineRecipe, repairedRecipe, repairExport, beforeLast;
const strokePlan=path.join(root,'verification/r74-hair/stroke-plan.json');
const plan=JSON.parse(fs.readFileSync(strokePlan,'utf8'));
const probePlan=path.join(root,'verification/r43-hair-guides/protocol.json');
const productInputsBefore={};
for(const dir of ['frontend/src','backend/src'])Object.assign(productInputsBefore,manifest(path.join(root,dir)));
report.productInputs=productInputsBefore;
fs.copyFileSync(strokePlan,path.join(run,'stroke-plan.json'));
fs.copyFileSync(probePlan,path.join(run,'probe-protocol.json'));
fs.copyFileSync(path.join(root,'scripts/verify-r58-hair-pixels.py'),path.join(run,'pixel-checker.py'));
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const original=path.join(root,'verification/r34-edge/original-decoded.png');assert.equal(hash(original),'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6');
  report.inputs=[{file:rel(original),sha256:hash(original),kind:'full-size licensed RAW derivative; no resize or pre-inference crop'},{file:rel(strokePlan),sha256:hash(strokePlan)},{file:rel(probePlan),sha256:hash(probePlan)}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1920,height:1440}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  const openMasks=async()=>{const b=page.getByRole('button',{name:'蒙版与图层',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(page.getByRole('region',{name:'手动蒙版',exact:true})).toBeVisible();};
  const ready=async()=>{await expect(page.locator('[data-testid="alpha-overlay"][data-ready="true"]')).toBeVisible({timeout:150000});await expect(page.getByTestId('alpha-overlay-status')).toHaveCount(0);};
  const locate=async()=>{await openMasks();const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();await ready();};
  const recipe=async()=>{const d=await drafts();const raw=d['tart:draft:'+photoId];return raw?JSON.parse(raw).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
  const subject=async()=>(await recipe()).localAdjustments.find(l=>l.mask.kind==='ALPHA');
  const settle=async()=>{await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:150000});await image();};
  const save=async()=>{await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await settle();const expected=await recipe();await page.getByRole('button',{name:'保存版本',exact:true}).first().click();await until('saved exact recipe',async()=>{const p=await read('/photos/'+photoId);return isDeepStrictEqual(p.currentRevision.recipe,expected);});await expect(page.locator('.save-status')).toHaveText('已保存');await settle();return (await read('/photos/'+photoId)).currentRevisionId;};
  const frame=page.getByTestId('mask-image-frame'),stage=page.locator('.canvas-stage');
  const point=(rect,p)=>[rect.x+(1370+p[0])/4024*rect.width,rect.y+(2080+p[1])/6024*rect.height];
  async function centerOn(points){
    const bounds=await stage.boundingBox();let rect=await frame.boundingBox();
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);const local=[(Math.min(...xs)+Math.max(...xs))/2,(Math.min(...ys)+Math.max(...ys))/2];
    const target=point(rect,local);const desired=[bounds.x+bounds.width*.5,bounds.y+bounds.height*.5];
    const dx=desired[0]-target[0],dy=desired[1]-target[1];
    // Use short drags that stay inside the visible stage. Focus before Space.
    const count=Math.max(1,Math.ceil(Math.max(Math.abs(dx)/(bounds.width*.35),Math.abs(dy)/(bounds.height*.35))));
    for(let i=0;i<count;i++){
      await stage.focus();await page.keyboard.down('Space');
      await page.mouse.move(desired[0]-dx/count/2,desired[1]-dy/count/2);await page.mouse.down();
      await page.mouse.move(desired[0]+dx/count/2,desired[1]+dy/count/2,{steps:5});await page.mouse.up();await page.keyboard.up('Space');
    }
    rect=await frame.boundingBox();for(const p of points){const [x,y]=point(rect,p);assert.ok(x>bounds.x+25&&x<bounds.x+bounds.width-25&&y>bounds.y+40&&y<bounds.y+bounds.height-40,'Stroke outside visible stage '+JSON.stringify({p,x,y,bounds}));}
    return rect;
  }
  await check('H01 native portrait model baseline is saved and exported through web UI',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R76 耳后与发冠八笔修边');await d.locator('input[type=file]').setInputFiles(original);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();await openMasks();await page.getByRole('button',{name:'AI 识别主体',exact:true}).click();await locate();
    const photo=await read('/photos/'+photoId);assert.deepEqual([photo.width,photo.height],[4024,6024]);assert.equal((await subject()).mask.feather,0);
    baselineRecipe=await recipe();fs.writeFileSync(path.join(run,'baseline-recipe.json'),JSON.stringify(baselineRecipe,null,2));savedRevision=await save();beforeExport=await exportPng('baseline');await locate();return {photoId,projectId,savedRevision,beforeExport,size:[photo.width,photo.height]};
  });
  await check('H02 head-only pointer gestures repair the same model with exact source-pixel brush settings',async()=>{
    const show = page.getByTestId('canvas-mask-tools').locator('input[type=checkbox]').first();
    await show.uncheck();
    await page.getByTestId('locate-mask').click();
    await expect(show).toBeChecked();
    await expect(stage).toBeFocused();
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const bounds = await page.getByTestId('alpha-overlay').evaluate(canvas=>{
      const rect=canvas.getBoundingClientRect(), stage=canvas.closest('.canvas-stage').getBoundingClientRect();
      const {width:w,height:h}=canvas, data=canvas.getContext('2d').getImageData(0,0,w,h).data;
      let left=w, right=0, top=h, bottom=0;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>11){
        left=Math.min(left,x);right=Math.max(right,x+1);top=Math.min(top,y);bottom=Math.max(bottom,y+1);
      }
      return {width:right-left,height:bottom-top,dx:rect.left+(left+right)*rect.width/(2*w)-stage.left-stage.width/2,
        dy:rect.top+(top+bottom)*rect.height/(2*h)-stage.top-stage.height/2};
    });
    assert.ok(bounds.width>0 && bounds.height>0 && Math.max(Math.abs(bounds.dx),Math.abs(bounds.dy)) < 8, JSON.stringify(bounds));
    await screenshot('subject-focused');
    await page.keyboard.press('0');
    assert.deepEqual(await recipe(),baselineRecipe);
    report.modelFocus={bounds,overlayRestored:true,recipeUnchanged:true};
    await page.getByTestId('alpha-inspection').selectOption('on-white');
    const zoom=page.getByLabel('预览缩放百分比',{exact:true});await zoom.fill('70');await zoom.press('Tab');
    {
      const before=await recipe();
      await page.getByRole('button',{name:'画布擦除模型蒙版',exact:true}).click();
      const radius=page.getByLabel('修边画笔原图像素半径',{exact:true});
      for(const px of [12,6,3,1]){
        const preset=page.getByRole('button',{name:`修边半径 ${px} 像素`,exact:true});
        await preset.click();await expect(preset).toHaveAttribute('aria-pressed','true');await expect(radius).toHaveValue(String(px));
        await expect(page.getByTestId('fine-brush-diameter')).toContainText(`笔径 ${px*2} 原图像素`);
      }
      await radius.focus();await page.keyboard.press('BracketRight');await expect(radius).toHaveValue('1');
      await stage.focus();const b=await stage.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
      const cursor=page.getByTestId('brush-cursor');await expect(cursor).toBeVisible();
      for(const [key,px] of [['BracketLeft',1],['BracketRight',2],['Shift+BracketRight',12],['Control+BracketRight',12],['Shift+BracketLeft',2]]){
        await page.keyboard.press(key);await expect(radius).toHaveValue(String(px));await expect(cursor).toBeVisible();
      }
      await page.mouse.down();await page.keyboard.press('BracketRight');await expect(radius).toHaveValue('2');await page.keyboard.press('Escape');await page.mouse.up();
      assert.deepEqual(await recipe(),before);await screenshot('fine-brush');
      report.fineControls={presets:[1,3,6,12],keyboard:true,focusGuard:true,dragGuard:true,settingsNeutral:true};
    }
    const records=[];
    for(const [index,op] of plan.operations.entries()){
      if(index===7){await zoom.fill('200');await zoom.press('Tab');}
      const before=await recipe();if(index===plan.operations.length-1)beforeLast=before;
      await page.getByRole('button',{name:op.mode==='ADD'?'画布补选模型蒙版':'画布擦除模型蒙版',exact:true}).click();
      const radius=page.getByLabel('修边画笔原图像素半径',{exact:true});await radius.fill(String(op.radiusPixels));await radius.press('Tab');
      for(const [label,value] of [['画笔硬度数值',op.hardness*100],['画笔不透明度数值',Math.round(op.opacity*100)]]){const f=page.getByLabel(label,{exact:true});await f.fill(String(value));await f.press('Tab');}
      const rect=await centerOn(op.points);assert.deepEqual(await recipe(),before,'Pan and brush settings do not edit the draft');
      await page.mouse.move(...point(rect,op.points[0]));await page.mouse.down();for(const p of op.points.slice(1))await page.mouse.move(...point(rect,p),{steps:2});await page.mouse.up();
      await until('stroke committed '+index,async()=>((await subject()).mask.strokes??[]).length===index+1);
      const actual=(await subject()).mask.strokes[index];assert.equal(actual.mode,op.mode);assert.ok(Math.abs(actual.radius*4024-op.radiusPixels)<.001);assert.equal(actual.hardness,op.hardness);assert.equal(actual.opacity,op.opacity);
      // Endpoint verification catches canvas clipping / coordinate drift without assuming path simplification details.
      const expected=[op.points[0],op.points.at(-1)];const actualEnds=[actual.points[0],actual.points.at(-1)];
      for(let k=0;k<2;k++){const [x,y]=actualEnds[k];assert.ok(Math.hypot(x*4024-1370-expected[k][0],y*6024-2080-expected[k][1])<1.5,JSON.stringify({index,k,expected:expected[k],actual:actualEnds[k]}));}
      records.push({index,mode:actual.mode,opacity:actual.opacity,radiusPixels:actual.radius*4024,points:actual.points.length});
    }
    repairedRecipe=await recipe();fs.writeFileSync(path.join(run,'repaired-recipe.json'),JSON.stringify(repairedRecipe,null,2));
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);{await zoom.fill('100');await zoom.press('Tab');}await centerOn([[230,170],[660,720]]);
    for(const mode of ['on-white','on-gray','on-black']){await page.getByTestId('alpha-inspection').selectOption(mode);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await screenshot('repaired-'+mode);assert.deepEqual(await recipe(),repairedRecipe);}
    return {gestures:records,draftOnly:true,inspectionNeutral:true};
  });
  await check('H03 undo/redo, cancelled gesture and simplified mode preserve the repaired draft',async()=>{
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).first().click();await until('one gesture undo',async()=>isDeepStrictEqual(await recipe(),beforeLast));
    await page.getByRole('button',{name:'重做草稿操作',exact:true}).first().click();await until('one gesture redo',async()=>isDeepStrictEqual(await recipe(),repairedRecipe));
    const b=await stage.boundingBox();await stage.focus();await page.mouse.move(b.x+b.width*.5,b.y+b.height*.5);await page.mouse.down();await page.mouse.move(b.x+b.width*.5+50,b.y+b.height*.5+20,{steps:5});await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await recipe(),repairedRecipe);
    const nav=page.getByRole('navigation',{name:'工作模式'});await nav.getByRole('button',{name:'轻松创作',exact:true}).click();await image();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.getByTestId('alpha-inspection')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();await expect(page.getByRole('group',{name:'常用修边半径'})).toHaveCount(0);assert.deepEqual(await recipe(),repairedRecipe);await screenshot('creative-remains-simple');
    await nav.getByRole('button',{name:'专业工作室',exact:true}).click();await image();await locate();assert.deepEqual(await recipe(),repairedRecipe);return {undoOneGesture:true,redoExact:true,escapeCancelled:true,creativeSimplified:true};
  });
  await check('H04 real native PNG changes alpha only within brush support and keeps original RGB',async()=>{
    const revision=await save();assert.notEqual(revision,savedRevision);repairExport=await exportPng('repaired');
    const result=spawnSync(python,['-B','-X','utf8',path.join(run,'pixel-checker.py'),root,run],{cwd:root,windowsHide:true,encoding:'utf8',timeout:120000});assert.equal(result.status,0,result.stderr||result.stdout);const metrics=JSON.parse(result.stdout);report.quality=metrics.quality;
    return {revision,repairExport,metrics};
  });
  await check('H05 restarting actual services restores the repair and identical exported RGBA pixels',async()=>{
    await stop();await start();await page.reload();await image();const current=await read('/photos/'+photoId);assert.deepEqual(current.currentRevision.recipe,repairedRecipe);await locate();assert.equal((await subject()).mask.strokes.length,plan.operations.length);
    await page.getByTestId('alpha-inspection').selectOption('on-white');await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await settle();const after=await exportPng('after-restart');const diff=pixels(path.join(root,repairExport.file),path.join(root,after.file));assert.equal(diff.changedPixels,0);return {after,...diff,savedStrokeCount:plan.operations.length};
  });
  const productInputsAfter={};for(const dir of ['frontend/src','backend/src'])Object.assign(productInputsAfter,manifest(path.join(root,dir)));
  assert.deepEqual(productInputsAfter,productInputsBefore);report.productSourcesUnchanged=true;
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
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;

