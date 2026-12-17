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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-batch-color-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-batch-color-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'20-photo external color preset and inline LUT freezing, actual two-window version conflict, per-item retry, draft isolation, PNG export and restart',
  limits:['20 generated color/geometry PNGs, no portrait or RAW quality claim','External DIGITALTART_COLOR JSON with numeric inline LUT only; no arbitrary file references','Draft-generation receipts do not certify preview quality or save completion'],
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



async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const receipt=()=>page.evaluate(()=>{const entry=Object.entries(localStorage).find(([k])=>k.startsWith('tart:batch-color:'));return entry?JSON.parse(entry[1]):null;});
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:')).map(([k,v])=>[k.slice('tart:draft:'.length),JSON.parse(v)])));
const dialog=()=>page.getByRole('dialog',{name:'批量调色',exact:true});
write();console.log('R43 external color batch run: '+run);
try {
  const inputs=path.join(run,'inputs');fs.mkdirSync(inputs);
  const generated=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,ImageDraw\nfrom pathlib import Path\nimport sys\nr=Path(sys.argv[1])\nfor i in range(20):\n w,h=(480,320) if i%3 else (320,480)\n im=Image.new('RGB',(w,h));p=im.load()\n for y in range(h):\n  for x in range(w):p[x,y]=((x*255//w+i*3)%256,(y*255//h+i*7)%256,(x+y+i*13)%256)\n ImageDraw.Draw(im).ellipse((w//4,h//4,w*3//4,h*3//4),fill=(150+i*3,90,70))\n im.save(r/('%02d-color.png'%(i+1)))",inputs],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(generated.status,0,generated.stderr);
  const files=fs.readdirSync(inputs).sort().map(n=>path.join(inputs,n));report.inputs=files.map(f=>({file:rel(f),sha256:hash(f),source:'generated RGB gradient and circle'}));
  const color={exposureEv:.45,temperatureOffset:.12,tint:0,contrast:.05,highlights:-.1,shadows:.1,saturation:.08};
  const advanced={version:1,enabled:true,curves:Object.fromEntries(['master','red','green','blue'].map(k=>[k,[0,.25,.5,.75,1]])),hsl:Object.fromEntries(['red','orange','yellow','green','aqua','blue','purple','magenta'].map(k=>[k,{hue:0,saturation:0,lightness:0}])),grading:Object.fromEntries(['shadows','midtones','highlights'].map(k=>[k,{hue:0,saturation:0,luminance:0}])),lut:{size:2,title:'Frozen warm LUT',amount:.65,data:Array.from({length:8},(_,i)=>[(i%2)*.8+.1,(Math.floor(i/2)%2)*.8+.1,Math.floor(i/4)*.8+.1])},vignette:.1,grain:.03,grainSeed:23};
  const preset={version:1,kind:'DIGITALTART_COLOR',name:'R43 固定暖调',colorNodes:[{id:'color-1',kind:'BASIC_COLOR',version:1,enabled:true,params:color}],advancedColor:advanced};
  const presetFile=path.join(run,'external-preset.json'),originalPreset=JSON.stringify(preset,null,2);fs.writeFileSync(presetFile,originalPreset);
  report.externalPreset={file:rel(presetFile),originalFileSha256:hash(presetFile)};
  port=await new Promise((resolve,reject)=>{const srv=net.createServer();srv.once('error',reject);srv.listen(0,'127.0.0.1',()=>{const p=srv.address().port;srv.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  let projectId,photos,dirtyPhoto,conflictPhoto,dirtyDraft,successful,successfulDraft,exportedRevision;
  await check('Import 20 PNGs and retain an existing draft',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 外部预设批次');await d.locator('input[type=file]').setInputFiles(files);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,20);projectId=new URL(response.url()).pathname.split('/')[4];for(const id of result.ingestJobIds)await done(id);
    photos=(await read('/projects/'+projectId+'/photos?limit=50')).items;dirtyPhoto=photos.find(p=>p.displayName==='01-color.png');conflictPhoto=photos.find(p=>p.displayName==='02-color.png');await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+dirtyPhoto.id);await image();await page.getByLabel('曝光数值',{exact:true}).fill('0.3');await page.getByLabel('曝光数值',{exact:true}).press('Tab');await until('existing draft',async()=>!!(await drafts())[dirtyPhoto.id]);dirtyDraft=(await drafts())[dirtyPhoto.id];await page.getByRole('button',{name:'全选',exact:true}).click();return {projectId,files:20,dirtyPhoto:dirtyPhoto.id};
  });
  await check('Freeze external LUT and selection; actual other-window save is reviewed',async()=>{
    let release,held=false;const gate=new Promise(resolve=>{release=resolve});
    await page.route(base+'/api/v1/photos/'+conflictPhoto.id,async route=>{
      if(route.request().method()==='GET'&&!held&&(await receipt())?.items.find(i=>i.photoId===conflictPhoto.id)?.status==='CHECKING'){held=true;await gate;}
      await route.continue();
    });
    await page.getByTestId('open-batch-color').click();await dialog().getByLabel('外部调色预设',{exact:true}).check();await dialog().getByLabel('批量载入调色预设',{exact:true}).setInputFiles(presetFile);await page.getByTestId('batch-color-start').click();await until('held real version request',()=>held);
    const frozen=await receipt();assert.equal(frozen.items.length,20);assert.deepEqual(frozen.snapshot.preset,preset);assert.equal(frozen.snapshot.fileSha256,report.externalPreset.originalFileSha256);
    // Changing the selected file on disk cannot alter the stored numeric LUT.
    const changed=structuredClone(preset);changed.advancedColor.lut.data[0][0]=.8;changed.colorNodes[0].params.exposureEv=2;fs.writeFileSync(presetFile,JSON.stringify(changed));report.externalPreset.changedFileSha256=hash(presetFile);
    await dialog().getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('button',{name:'清空',exact:true}).click();
    peer=await browser.newPage({viewport:{width:1440,height:900}});peer.on('pageerror',e=>report.pageErrors.push(String(e)));await peer.goto(base+'/#/studio/'+projectId+'?photoId='+conflictPhoto.id);await image(peer);await peer.getByLabel('曝光数值',{exact:true}).fill('0.2');await peer.getByLabel('曝光数值',{exact:true}).press('Tab');await peer.getByRole('button',{name:'保存版本',exact:true}).click();await expect(peer.locator('.save-status')).toHaveText('已保存',{timeout:90000});const changedPhoto=await read('/photos/'+conflictPhoto.id);assert.ok(changedPhoto.version>conflictPhoto.version);await peer.close();peer=null;release();
    await until('20 terminal items',async()=>!!(await receipt())?.finishedAt,180000);await page.unroute(base+'/api/v1/photos/'+conflictPhoto.id);const r=await receipt(),dd=await drafts();
    assert.equal(r.items.filter(i=>i.status==='APPLIED').length,18);assert.equal(r.items.filter(i=>i.status==='REVIEW').length,2);assert.deepEqual(r.snapshot,frozen.snapshot);assert.deepEqual(dd[dirtyPhoto.id],dirtyDraft);assert.equal(dd[conflictPhoto.id],undefined);
    for(const item of r.items.filter(i=>i.status==='APPLIED')){const p=await read('/photos/'+item.photoId),d=dd[item.photoId];assert.equal(p.currentRevisionId,item.basisId);const expected=structuredClone(p.currentRevision.recipe);expected.colorNodes=structuredClone(preset.colorNodes);expected.advancedColor=structuredClone(preset.advancedColor);assert.deepEqual(d.recipe,expected);}
    report.batchReceipt=r;successful=r.items.find(i=>i.name==='03-color.png');successfulDraft=dd[successful.photoId];await page.getByTestId('open-batch-color').click();await expect(dialog().locator('li[data-photo-id]')).toHaveCount(20);await screenshot('batch-color-results');await page.setViewportSize({width:1024,height:768});await dialog().getByRole('button',{name:'关闭',exact:true}).scrollIntoViewIfNeeded();const bounds=await dialog().evaluate(d=>{const r=d.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,overflow:d.scrollWidth>d.clientWidth}});assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.right<=1024&&bounds.bottom<=768&&!bounds.overflow);await expect(dialog().getByRole('button',{name:'关闭',exact:true})).toBeInViewport();await screenshot('batch-color-small');await page.setViewportSize({width:1440,height:900});return {items:20,applied:18,review:r.items.filter(i=>i.status==='REVIEW').map(i=>({name:i.name,reason:i.message})),frozenPresetSha256:r.snapshot.contentSha256,lutSha256:r.snapshot.lutSha256,actualConflictVersion:changedPhoto.version};
  });
  await check('Dirty retry preserves draft; resolve actual conflict and retry only that photo',async()=>{
    const before=(await receipt()).items.filter(i=>i.status==='APPLIED');await dialog().locator('[data-photo-id="'+dirtyPhoto.id+'"]').getByRole('button',{name:'按当前版本重试',exact:true}).click();await until('dirty retry',async()=>!!(await receipt())?.finishedAt);assert.deepEqual((await drafts())[dirtyPhoto.id],dirtyDraft);assert.deepEqual((await receipt()).items.filter(i=>i.status==='APPLIED'),before);
    await dialog().locator('[data-photo-id="'+conflictPhoto.id+'"]').getByRole('button',{name:'检查照片',exact:true}).click();await page.getByRole('button',{name:'处理版本冲突',exact:true}).click();await page.getByRole('button',{name:'使用服务器版本',exact:true}).click();await expect(page.getByRole('button',{name:'处理版本冲突',exact:true})).toHaveCount(0);await page.getByTestId('open-batch-color').click();await dialog().locator('[data-photo-id="'+conflictPhoto.id+'"]').getByRole('button',{name:'按当前版本重试',exact:true}).click();await until('conflict retry',async()=>{const r=await receipt();return r?.finishedAt&&r.items.find(i=>i.photoId===conflictPhoto.id)?.status==='APPLIED';});const r=await receipt();assert.equal(r.items.find(i=>i.photoId===conflictPhoto.id).status,'APPLIED');assert.deepEqual(r.items.filter(i=>before.some(b=>b.photoId===i.photoId)),before);assert.deepEqual((await drafts())[conflictPhoto.id].recipe.advancedColor,preset.advancedColor);return {applied:19,review:1,successfulItemsUnchanged:true,frozenLutReusedAfterDiskChange:true};
  });
  await check('Undo one draft, restore it and share with simple creative mode',async()=>{
    await dialog().locator('[data-photo-id="'+successful.photoId+'"]').getByRole('button',{name:'检查照片',exact:true}).click();await image();await page.getByRole('button',{name:'撤销草稿操作',exact:true}).first().click();await expect(page.locator('.save-status')).toHaveText('已保存');await page.getByRole('button',{name:'重做草稿操作',exact:true}).first().click();await until('redo draft',async()=>!!(await drafts())[successful.photoId]);assert.equal((await drafts())[successful.photoId].draftHash,successfulDraft.draftHash);
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.getByTestId('open-batch-color')).toHaveCount(0);await expect(page.locator('.inspector-panel')).toHaveCount(0);assert.equal((await drafts())[successful.photoId].draftHash,successfulDraft.draftHash);await screenshot('creative-shared-color');await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();return {undoRedo:true,sharedDraft:true,professionalControlsHidden:true};
  });
  async function exportPng(name){
    await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].revisionId,exportedRevision);const job=await done(batch.items[0].jobId),a=job.artifacts.find(a=>a.role==='EXPORT');const responseFile=await fetch(base+'/api/v1/artifacts/'+a.id+'/content');assert.ok(responseFile.ok);const bytes=Buffer.from(await responseFile.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),a.sha256);const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),artifact:a.id};
  }
  await check('Explicit save and real PNG export preserve the exact frozen recipe',async()=>{
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});const p=await read('/photos/'+successful.photoId);assert.deepEqual(p.currentRevision.recipe,successfulDraft.recipe);exportedRevision=p.currentRevisionId;return {...await exportPng('batch-color-export'),photoId:successful.photoId,revisionId:exportedRevision};
  });
  await check('Restart restores receipts without replay; exported pixels remain identical',async()=>{
    const before=await receipt(),dd=await drafts();await stop();await start();await page.reload();await image();await page.getByTestId('open-batch-color').click();await expect(dialog().locator('li[data-photo-id]')).toHaveCount(20);assert.deepEqual(await receipt(),before);assert.deepEqual(await drafts(),dd);await screenshot('batch-color-restart');await dialog().getByRole('button',{name:'关闭',exact:true}).click();const output=await exportPng('batch-color-restart-export');
    const compare=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image\nimport numpy as np,json,sys\na=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'))\nassert a.shape==b.shape\nn=int(np.count_nonzero(a!=b));print(json.dumps({'shape':list(a.shape),'changedComponents':n}));assert n==0",path.join(run,'batch-color-export.png'),path.join(root,output.file)],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(compare.status,0,compare.stderr);return {rows:20,noReplay:true,draftsPreserved:Object.keys(dd).length,output,pixels:JSON.parse(compare.stdout)};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.protectedUnchanged={};for(const [d,m] of Object.entries(protectedBefore)){report.protectedUnchanged[d]=JSON.stringify(manifest(path.join(root,d)))===JSON.stringify(m);if(!report.protectedUnchanged[d])report.status='failed';}
  report.workerSourcesUnchanged=JSON.stringify(manifest(path.join(root,'worker/studio_worker')))===JSON.stringify(report.workerSources);if(!report.workerSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
