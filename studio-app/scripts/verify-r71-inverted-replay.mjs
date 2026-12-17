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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r71-inverted-replay.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r71-inverted-replay-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Saved inverted strokes, independent PNG alpha footprint, restart and fresh browser',
  limits:['One licensed RAW derivative resized to 1600px; not complex-hair quality acceptance','Keyboard and semantic assertions, no screen-reader user study','Black/white is a preview of existing effective alpha, not a new segmentation model'],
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
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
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
write();console.log('R71 alpha inspection run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const original=path.join(root,'verification/r34-edge/original-decoded.png');assert.equal(hash(original),'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6');
  const fixture=path.join(run,'portrait-source.png');const generated=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image;import sys;im=Image.open(sys.argv[1]).convert('RGB');im.thumbnail((1600,1600),Image.Resampling.LANCZOS);im.save(sys.argv[2])",original,fixture],{windowsHide:true,encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);report.inputs=[{file:rel(original),sha256:hash(original),kind:'licensed frozen RAW derivative'},{file:rel(fixture),sha256:hash(fixture),kind:'1600px Lanczos UI fixture'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  const panel=()=>page.getByRole('region',{name:'手动蒙版',exact:true});
  const openMasks=async()=>{const b=page.getByRole('button',{name:'蒙版与图层',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(panel()).toBeVisible();};
  const ready=async()=>{await expect(page.locator('[data-testid="alpha-overlay"][data-ready="true"]')).toBeVisible({timeout:150000});await expect(page.getByTestId('alpha-overlay-status')).toHaveCount(0);};
  const locate=async()=>{await openMasks();const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();await ready();};
  const recipe=async()=>{const d=await drafts();const raw=d['tart:draft:'+photoId];return raw?JSON.parse(raw).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
  const subject=async()=>(await recipe()).localAdjustments.find(l=>l.mask.kind==='ALPHA');
  const settle=async()=>{await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:150000});await image();};
  const stats=()=>page.getByTestId('alpha-overlay').evaluate(c=>{const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let black=0,white=0,gray=0,opaque=0,nonGray=0;for(let i=0;i<d.length;i+=4){if(d[i]===0)black++;else if(d[i]===255)white++;else gray++;if(d[i+3]===255)opaque++;if(d[i]!==d[i+1]||d[i]!==d[i+2])nonGray++;}return {pixels:c.width*c.height,black,white,gray,opaque,nonGray};});
  const pixel=()=>page.getByTestId('alpha-overlay').evaluate(c=>Array.from(c.getContext('2d').getImageData(Math.floor(c.width*.5),Math.floor(c.height*.5),1,1).data));
  await check('M01 real subject alpha, saved transparent baseline and orange overlay',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R71 修边颜色检查');await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();await openMasks();await page.getByRole('button',{name:'AI 识别主体',exact:true}).click();await locate();await expect(page.getByTestId('alpha-inspection')).toHaveValue('overlay');await screenshot('studio-overlay');
    const layer=await subject();assert.ok(layer);assert.equal((await recipe()).background.mode,'TRANSPARENT');await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await settle();await page.getByRole('button',{name:'保存版本',exact:true}).first().click();await until('saved subject',async()=>{const p=await read('/photos/'+photoId);if(p.currentRevision.recipe.background.mode!=='TRANSPARENT')return false;savedRevision=p.currentRevisionId;return true;});await settle();beforeExport=await exportPng('export-before');return {photoId,layerId:layer.id,savedRevision,beforeExport};
  });

  const button=name=>page.getByRole('button',{name,exact:true}).first();
  const field=name=>page.getByLabel(name,{exact:true});
  const savedMask=p=>p.currentRevision.recipe.localAdjustments.find(l=>l.mask.kind==='ALPHA').mask;
  async function persist(name,modes) {
    const previous=savedRevision,mask=(await subject()).mask;
    assert.ok(mask.inverted);assert.deepEqual((mask.strokes||[]).map(s=>s.mode),modes);
    await button('完成范围编辑，查看结果').click();await settle();await button('保存版本').click();
    const p=await until('revision '+name,async()=>{const item=await read('/photos/'+photoId);return item.currentRevisionId!==previous && item;});
    savedRevision=p.currentRevisionId;assert.ok(savedRevision);
    const saved=savedMask(p);assert.ok(saved.inverted);assert.deepEqual(saved.strokes??[],mask.strokes??[]);
    await settle();const out=await exportPng(name);assert.equal(out.revisionId,savedRevision);
    return {...out,strokes:saved.strokes??[]};
  }
  async function paint(action,target) {
    await locate();await page.getByTestId('alpha-inspection').selectOption('matte');
    await button(action).click();const val=field('画笔不透明度数值');await val.fill('50');await val.press('Tab');
    const b=await page.getByTestId('mask-image-frame').boundingBox();await page.mouse.click(b.x+b.width/2,b.y+b.height/2);
    await expect.poll(async()=>(await pixel())[0]).toBe(target);
    await screenshot('matte-'+target);
  }
  let baseMask,add,erase;
  await check('S01 save inverted mask alone',async()=>{
    await locate();await page.getByTestId('alpha-inspection').selectOption('matte');await field('反选当前蒙版').check();
    await expect.poll(async()=>(await pixel())[0]).toBe(0);await screenshot('matte-0');
    return baseMask=await persist('inverted',[]);
  });
  await check('S02 save visible addition',async()=>{
    await paint('画布补选模型蒙版',128);return add=await persist('added',['ERASE']);
  });
  await check('S03 save visible erasure',async()=>{
    await paint('画布擦除模型蒙版',64);return erase=await persist('erased',['ERASE','ADD']);
  });
  await check('S04 compare exported alpha at center and everywhere outside the dab',async()=>{
    const [a,b]=erase.strokes;assert.equal(a.opacity,.5);assert.equal(b.opacity,.5);
    assert.deepEqual({...a,mode:b.mode},b);assert.deepEqual(add.strokes,[a]);
    const test=spawnSync(python,['-B','-X','utf8','-c',`
import numpy as np,sys,json
from PIL import Image
s=json.loads(sys.argv[1]);imgs=[np.array(Image.open(p).convert('RGBA'),dtype=np.int16) for p in sys.argv[2:]]
h,w=imgs[0].shape[:2];x,y=s['points'][0];r=min(w,h)*s['radius'];yy,xx=np.ogrid[:h,:w]
assert all(p==s['points'][0] for p in s['points'])
d=np.hypot(xx+.5-x*w,yy+.5-y*h);outside=d>r+1
center=[int(i[int(y*h),int(x*w),3]) for i in imgs]
results=[]
for before,after in zip(imgs,imgs[1:]):
 delta=after[:,:,3]-before[:,:,3]
 results.append(dict(increased=int((delta>0).sum()),decreased=int((delta<0).sum()),outsideChanged=int(np.any(before[outside]!=after[outside],axis=1).sum())))
print(json.dumps(dict(width=w,height=h,center=center,radius=r,deltas=results)))`,JSON.stringify(a),...[baseMask,add,erase].map(f=>path.join(root,f.file))],{windowsHide:true,encoding:'utf8'});
    assert.equal(test.status,0,test.stderr);const metrics=JSON.parse(test.stdout);console.log(metrics);
    const [up,down]=metrics.deltas;
    assert.ok(up.increased>0 && !up.decreased && down.decreased>0 && !down.increased);
    assert.ok(!up.outsideChanged && !down.outsideChanged);
    assert.ok(metrics.center.every((v,i)=>Math.abs(v-[0,128,64][i])<=1));return metrics;
  });
  await check('S05 restart backend and Worker, reload in a clean browser context and re-export',async()=>{
    const url=page.url();await page.close();await stop();await start();
    page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
    await page.goto(url);await image();assert.deepEqual(await drafts(),{});
    const p=await read('/photos/'+photoId);assert.equal(p.currentRevisionId,erase.revisionId);
    assert.deepEqual(savedMask(p).strokes,erase.strokes);assert.ok(savedMask(p).inverted);
    await locate();await page.getByTestId('alpha-inspection').selectOption('matte');await expect.poll(async()=>(await pixel())[0]).toBe(64);
    await screenshot('fresh-matte');await button('完成范围编辑，查看结果').click();await settle();
    const replay=await exportPng('fresh-replay');assert.equal(replay.revisionId,erase.revisionId);
    const diff=pixels(path.join(root,erase.file),path.join(root,replay.file));assert.equal(diff.changedPixels,0);
    return {replay,...diff,emptyDraft:true,center:64};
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
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
