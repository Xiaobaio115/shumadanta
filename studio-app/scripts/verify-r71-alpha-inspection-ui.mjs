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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r71-alpha-inspection-ui.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r71-alpha-inspection-ui-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Visible selection direction, alpha coverage and linear-light colour inspection at fit and fine zoom with real portrait, Worker pixel comparison, draft neutrality and restart',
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
  await check('M02 monochrome pixels and hidden preview change neither draft nor model requests',async()=>{
    await locate();const stored=await drafts(),saved=await recipe();const requests=[];const listener=r=>{if(r.method()!=='GET'&&r.url().includes('/api/v1/'))requests.push({method:r.method(),url:r.url()});};page.on('request',listener);
    await page.getByTestId('alpha-inspection').selectOption('matte');await expect(page.getByTestId('alpha-overlay')).toHaveAttribute('data-inspection','matte');await expect.poll(async()=>(await stats()).nonGray).toBe(0);const counts=await stats();assert.equal(counts.opaque,counts.pixels);assert.ok(counts.black>100&&counts.white>100&&counts.gray>100);await expect(panel()).toContainText('白色保留 · 黑色透明 · 灰色半透明');await screenshot('studio-matte');
    await page.getByLabel('显示黑白蒙版',{exact:true}).uncheck();await expect.poll(async()=>(await stats()).opaque).toBe(0);await page.getByLabel('显示黑白蒙版',{exact:true}).check();await expect.poll(async()=>{const current=await stats();return current.pixels>0&&current.opaque===current.pixels;}).toBe(true);
    await page.getByTestId('alpha-inspection').selectOption('overlay');await expect.poll(async()=>(await stats()).nonGray).toBeGreaterThan(0);await page.getByTestId('alpha-inspection').selectOption('matte');await expect.poll(async()=>(await stats()).nonGray).toBe(0);page.off('request',listener);
    assert.deepEqual(requests,[]);assert.deepEqual(await drafts(),stored);assert.deepEqual(await recipe(),saved);assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);return {counts,noMutationRequests:true,draftUnchanged:true};
  });
  async function captureInspection(name, fine=false) {
    const selector=fine?'alpha-fine-overlay':'alpha-overlay';
    await page.getByTestId('alpha-inspection').selectOption('matte');
    await expect(page.getByTestId(selector)).toBeVisible();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const photo=await read('/photos/'+photoId);
    const seed=await page.getByTestId(selector).evaluate((canvas,{fine,photo})=>{
      const image=document.querySelector('[data-testid="mask-image-frame"] img');
      const source=document.createElement('canvas');source.width=canvas.width;source.height=canvas.height;
      // Match the production readback canvas: CPU and GPU downsampling differ.
      const context=source.getContext('2d',{willReadFrequently:true});
      if(fine){const [x,y,w,h]=JSON.parse(canvas.dataset.sourceRect);const rotated=photo.orientation>=5&&photo.orientation<=8;const sw=rotated?photo.height:photo.width,sh=rotated?photo.width:photo.height;context.drawImage(image,x/sw*image.naturalWidth,y/sh*image.naturalHeight,w/sw*image.naturalWidth,h/sh*image.naturalHeight,0,0,source.width,source.height);}
      else context.drawImage(image,0,0,source.width,source.height);
      return {matte:canvas.toDataURL(),source:source.toDataURL(),sourceRect:canvas.dataset.sourceRect??null,pixelExact:canvas.dataset.pixelExact??null,width:canvas.width,height:canvas.height};
    },{fine,photo});
    for(const kind of ['source','matte'])fs.writeFileSync(path.join(run,name+'-'+kind+'.png'),Buffer.from(seed[kind].split(',')[1],'base64'),{flag:'wx'});
    const elapsed=[],viewGeometry={};
    for(const view of ['on-white','on-gray','on-black']){
      const start=performance.now();await page.getByTestId('alpha-inspection').selectOption(view);
      await expect(page.getByTestId(selector)).toHaveAttribute('data-inspection',view);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const captured=await page.getByTestId(selector).evaluate(c=>({png:c.toDataURL(),sourceRect:c.dataset.sourceRect??null,pixelExact:c.dataset.pixelExact??null,width:c.width,height:c.height}));
      const png=captured.png;viewGeometry[view]={...captured,png:undefined};
      elapsed.push({view,automationAndPaintMs:Math.round(performance.now()-start)});
      fs.writeFileSync(path.join(run,name+'-'+view+'.png'),Buffer.from(png.split(',')[1],'base64'),{flag:'wx'});
      await screenshot(name+'-'+view+'-ui');
    }
    fs.writeFileSync(path.join(run,name+'-geometry.json'),JSON.stringify({fine,seed:{...seed,source:undefined,matte:undefined},views:viewGeometry},null,2));
    const checked=spawnSync(python,['-B','-X','utf8','scripts/verify-r57-inspection-pixels.py',run,name],{cwd:root,windowsHide:true,encoding:'utf8',timeout:60000});
    assert.equal(checked.status,0,checked.stderr||checked.stdout);
    return {...JSON.parse(checked.stdout),sourceRect:seed.sourceRect,pixelExact:seed.pixelExact,elapsed};
  }
  await check('C01 fit view three backgrounds match actual Worker colour without changing recipe',async()=>{
    const before=await recipe(),stored=await drafts();
    const result=await captureInspection('fit');
    assert.deepEqual(await recipe(),before);assert.deepEqual(await drafts(),stored);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    await page.getByTestId('alpha-inspection').selectOption('matte');
    return {...result,draftUnchanged:true,savedRevisionUnchanged:true};
  });
  async function hoverMatte(fine) {
    const overlay = page.getByTestId(fine ? 'alpha-fine-overlay' : 'alpha-overlay');
    await expect(overlay).toBeVisible();
    const pos = await overlay.evaluate(c => {
      const rect=c.getBoundingClientRect(), ctx=c.getContext('2d'), data=ctx.getImageData(0,0,c.width,c.height).data;
      for(let y=5;y<c.height-5;y++) for(let x=5;x<c.width-5;x++) {
        const value=data[(y*c.width+x)*4];
        if(value<25 || value>230) continue;
        return {x:rect.left+(x+.5)*rect.width/c.width,y:rect.top+(y+.5)*rect.height/c.height,value};
      }
    });
    assert.ok(pos,'expected a semi-transparent edge pixel');
    await page.mouse.move(pos.x,pos.y);
    const label=page.getByTestId('alpha-coverage');
    await expect(label).toHaveText(/^覆盖 [0-9]+[.][0-9]%$/);
    const percent=parseFloat((await label.textContent()).split(' ')[1]);
    assert.ok(Math.abs(percent-pos.value*100/255)<.26,JSON.stringify({pos,percent}));
    return {...pos,percent};
  }
  await check('C02 original-pixel fine viewport uses the same colour after zoom and pan',async()=>{
    const before=await recipe(),stored=await drafts();
    await page.getByRole('button',{name:'画布擦除模型蒙版',exact:true}).click();
    const radius=page.getByLabel('修边画笔原图像素半径',{exact:true}),oldRadius=await radius.inputValue();
    await radius.fill('1');await radius.press('Tab');
    const zoom=page.getByLabel('预览缩放百分比',{exact:true});await zoom.fill('150');await zoom.press('Tab');
    await expect(page.getByTestId('alpha-fine-overlay')).toBeVisible();
    await page.locator('.canvas-stage').focus();await expect(page.locator('.canvas-stage')).toBeFocused();
    const stage=await page.locator('.canvas-stage').boundingBox();
    await page.keyboard.down('Space');await page.mouse.move(stage.x+stage.width*.5,stage.y+stage.height*.3);await page.mouse.down();await page.mouse.move(stage.x+stage.width*.5,stage.y+stage.height*.8,{steps:12});await page.mouse.up();await page.keyboard.up('Space');
    assert.deepEqual(await recipe(),before,'Space-pan must not draw an eraser stroke');
    const result=await captureInspection('fine',true);assert.equal(result.pixelExact,'true');
    assert.deepEqual(await recipe(),before);assert.deepEqual(await drafts(),stored);
    await page.getByTestId('alpha-inspection').selectOption('matte');
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const fineReading=await hoverMatte(true);await screenshot('fine-reading');
    await radius.fill(oldRadius);await radius.press('Tab');await page.getByRole('button',{name:'适应',exact:true}).click();
    await page.getByTestId('alpha-inspection').selectOption('matte');await ready();
    return {...result,fineReading,draftUnchanged:true,noAccidentalStroke:true};
  });
  await check('M03 erase, undo and redo are visible in monochrome while only the draft changes',async()=>{
    await expect(page.getByTestId('alpha-overlay')).toHaveAttribute('data-inspection','matte');await expect.poll(async()=>(await pixel())[0]).toBeGreaterThan(200);const before=await recipe(),beforePixel=await pixel();assert.ok(beforePixel[0]>200);await page.getByRole('button',{name:'画布擦除模型蒙版',exact:true}).click();const box=await page.getByTestId('mask-image-frame').boundingBox();await page.mouse.click(box.x+box.width*.5,box.y+box.height*.5);await until('one erase stroke',async()=>((await subject()).mask.strokes?.length??0)===1);await expect.poll(async()=>(await pixel())[0]).toBeLessThan(30);const erased=await pixel();
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).first().click();await expect.poll(async()=>(await pixel())[0]).toBe(beforePixel[0]);assert.deepEqual(await recipe(),before);
    await page.getByRole('button',{name:'重做草稿操作',exact:true}).first().click();await expect.poll(async()=>(await pixel())[0]).toBe(erased[0]);await screenshot('matte-erase');await page.getByRole('button',{name:'撤销草稿操作',exact:true}).first().click();assert.deepEqual(await recipe(),before);assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);return {beforePixel,erased,restored:true,savedRevisionUnchanged:true};
  });
  await check('V01 inverted subject adds and erases visible coverage with 50% brush, then restores the saved recipe',async()=>{
    const before=await recipe(), label=page.getByTestId('alpha-coverage');
    const byLabel=name=>page.getByLabel(name,{exact:true});
    const button=name=>page.getByRole('button',{name,exact:true}).first();
    await button('画布补选模型蒙版').click();
    const fitReading=await hoverMatte(false);
    await byLabel('显示黑白蒙版').uncheck();await expect(label).toHaveText('覆盖 —');
    await byLabel('显示黑白蒙版').check();
    await byLabel('反选当前蒙版').check();
    await byLabel('画笔不透明度数值').fill('50');await byLabel('画笔不透明度数值').press('Tab');
    await expect.poll(async()=>(await pixel())[0]).toBeLessThan(55);
    const initial=(await pixel())[0], state=await recipe();
    const center=async()=>{const b=await page.getByTestId('mask-image-frame').boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);};
    await center();await page.mouse.down();
    await expect.poll(async()=>Math.abs((await pixel())[0]-(initial+255)/2)).toBeLessThan(1);
    await expect(label).toHaveText(/覆盖 [5-6][0-9][.][0-9]%/);assert.deepEqual(await recipe(),state);
    const pending=await label.textContent();await screenshot('inverted-add');await page.mouse.up();
    await expect.poll(async()=>(await subject()).mask.strokes?.[0]?.mode).toBe('ERASE');
    const added=(await pixel())[0];assert.ok(added>initial);const afterAdd=await recipe();
    await button('画布擦除模型蒙版').click();await center();await page.mouse.down();await page.mouse.up();
    await expect.poll(async()=>(await subject()).mask.strokes?.[1]?.mode).toBe('ADD');
    await expect.poll(async()=>Math.abs((await pixel())[0]-added/2)).toBeLessThan(1);
    const erased=(await pixel())[0];assert.ok(erased<added);
    const undo=async()=>button('撤销草稿操作').click();
    await undo();await expect.poll(recipe).toEqual(afterAdd);await undo();await expect.poll(recipe).toEqual(state);
    await undo();await expect.poll(recipe).toEqual(before);await byLabel('画笔不透明度数值').fill('100');
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    return {fitReading,initial,pending,added,erased,restored:true,savedRevisionUnchanged:true};
  });
  await check('M04 creative remains simple and studio restores monochrome preference',async()=>{
    const before=await recipe();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();await expect(page.getByTestId('alpha-inspection')).toHaveCount(0);await expect(page.getByTestId('alpha-coverage')).toHaveCount(0);await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.creative-category-row')).toBeVisible();assert.deepEqual(await recipe(),before);await screenshot('creative-simple');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();await locate();await expect(page.getByTestId('alpha-inspection')).toHaveValue('matte');assert.deepEqual(await recipe(),before);return {creativeSimple:true,studioPreferenceRestored:true,draftUnchanged:true};
  });
  await check('M05 keyboard controls fit six desktop viewport sizes',async()=>{
    const states=[];for(const [width,height] of [[1024,768],[1280,720],[1366,768],[1440,900],[1920,1080],[2560,1440]]){await page.setViewportSize({width,height});const s=page.getByTestId('alpha-inspection');await s.focus();await expect(s).toBeFocused();await s.press('Home');await s.press('ArrowDown');await s.press('Enter');await expect(s).toHaveValue('matte');await s.press('Tab');await expect(s).toBeInViewport();const layout=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,canvas:document.querySelector('.canvas-stage').getBoundingClientRect().toJSON(),control:document.querySelector('[data-testid="alpha-inspection"]').getBoundingClientRect().toJSON()}));assert.ok(layout.scroll<=width+1);assert.ok(layout.control.x>=0&&layout.control.right<=width+1);assert.ok(layout.canvas.height>=120);await screenshot('studio-matte-'+width);states.push({width,height,canvas:layout.canvas,control:layout.control});}await page.setViewportSize({width:1440,height:900});return {states};
  });
  await check('M06 view is never baked into saved PNG and survives real service restart',async()=>{
    await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await settle();const after=await exportPng('export-after-matte');const diff=pixels(path.join(root,beforeExport.file),path.join(root,after.file));assert.equal(diff.changedPixels,0);assert.ok(diff.transparentPixels>1000&&diff.partialPixels>100);await stop();await start();await page.reload();await image();await locate();await expect(page.getByTestId('alpha-inspection')).toHaveValue('matte');await expect.poll(async()=>(await stats()).nonGray).toBe(0);await screenshot('restored-matte');await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await settle();const restarted=await exportPng('export-after-restart');const restartDiff=pixels(path.join(root,beforeExport.file),path.join(root,restarted.file));assert.equal(restartDiff.changedPixels,0);assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);return {before:beforeExport,after,restarted,...diff,restartChangedPixels:restartDiff.changedPixels};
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
