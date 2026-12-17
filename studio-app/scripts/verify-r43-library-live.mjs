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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-library-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-library-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real UI library organization, dual-mode layout, two-tab conflict and restart persistence',
  limits:['Three generated PNGs; transparency consistency only, no portrait/RAW quality claim','Headless browser; no desktop packaging','No full A15/accessibility certification'],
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
async function start() {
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
  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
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

write();console.log('R43 live run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const sampleCode=`from PIL import Image,ImageDraw\nfrom pathlib import Path\nimport sys\nr=Path(sys.argv[1])\nfor n,bg,fg in [('circle', '#d4d0c8','#bf593b'),('square','#263b52','#c8d6c9')]:\n im=Image.new('RGB',(900,600),bg);d=ImageDraw.Draw(im)\n if n=='circle':d.ellipse((270,120,630,480),fill=fg)\n else:d.rectangle((270,120,630,480),fill=fg)\n im.save(r/(n+'.png'))\n`;
  const samples=spawnSync(python,['-B','-X','utf8','-c',sampleCode,run],{cwd:root,windowsHide:true,encoding:'utf8'});assert.equal(samples.status,0,samples.stderr);
  report.inputs=['circle','square'].map(n=>({file:rel(path.join(run,n+'.png')),sha256:hash(path.join(run,n+'.png')),kind:'generated geometry; no portrait'}));
  const firstNonce=await start();browser=await chromium.launch({channel:'msedge',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  let projectId,photoIds,albumId,beforeRecipes;
  await check('real UI import and decoded thumbnails',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog');
    await d.getByLabel('项目名称',{exact:true}).fill('R43 图库整理验收');await d.locator('input[type="file"]').setInputFiles(['circle','square'].map(n=>path.join(run,n+'.png')));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;
    projectId=new URL(response.url()).pathname.split('/')[4];photoIds=result.photoIds;assert.equal(photoIds.length,2);assert.deepEqual(result.rejected,[]);
    for(const id of result.ingestJobIds)await until('ingest '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';});
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoIds[0]);await library();await image();await gridCount(2);
    await until('real thumbnails',()=>page.locator('.library-grid img').evaluateAll(imgs=>imgs.length===2&&imgs.every(i=>i.complete&&i.naturalWidth>0)));
    beforeRecipes=[];for(const id of photoIds){const p=await read('/photos/'+id);beforeRecipes.push({id,currentRevisionId:p.currentRevisionId,recipe:p.currentRevision?.recipe});}
    return {projectId,photoIds};
  });
  await check('create album and batch flag, color, tag, membership',async()=>{
    await page.locator('.library-grid').getByRole('button',{name:'打开 circle.png',exact:true}).click();await page.locator('.library-grid').getByRole('button',{name:'打开 square.png',exact:true}).click({modifiers:['Control']});
    await openDetails('相册管理');await page.getByLabel('新相册名称',{exact:true}).fill('交付精选');await page.getByRole('button',{name:'新建相册',exact:true}).click();
    albumId=await until('created album',async()=>{const a=await read('/projects/'+projectId+'/albums');return a.items.find(a=>a.name==='交付精选')?.id;});await gridCount(0);
    await openDetails('整理选中照片');await expect(page.locator('summary').filter({hasText:'整理选中照片'})).toHaveText('整理选中照片 · 2');
    await page.getByLabel('设置旗标',{exact:true}).selectOption('PICK');await page.getByLabel('设置色标',{exact:true}).selectOption('GREEN');await page.getByLabel('照片标签',{exact:true}).fill('秋日');await page.getByLabel('目标相册',{exact:true}).selectOption(albumId);await saveOrganization();await gridCount(2);
    for(const before of beforeRecipes){const p=await read('/photos/'+before.id);assert.equal(p.organization.flag,'PICK');assert.equal(p.organization.colorLabel,'GREEN');assert.deepEqual(p.organization.tags,['秋日']);assert.deepEqual(p.organization.albumIds,[albumId]);assert.equal(p.currentRevisionId,before.currentRevisionId);assert.deepEqual(p.currentRevision?.recipe,before.recipe);}
    await screenshot('studio-organized');return {albumId,photos:2,recipesUnchanged:true};
  });
  await check('additive per-photo tags and exact filters',async()=>{
    await page.locator('.library-grid').getByRole('button',{name:'打开 circle.png',exact:true}).click();await page.getByLabel('照片标签',{exact:true}).fill('圆形');await saveOrganization();
    await openDetails('专业筛选');await page.getByLabel('标签筛选',{exact:true}).fill('圆形');await gridCount(1);await expect(page.locator('.library-grid').getByRole('button',{name:'打开 circle.png',exact:true})).toBeVisible();
    await page.getByLabel('标签筛选',{exact:true}).fill('秋日');await gridCount(2);await page.getByLabel('色标筛选',{exact:true}).selectOption('RED');await gridCount(0);
    await page.getByRole('button',{name:/^全部照片/}).click();await gridCount(2);await page.getByLabel('筛选相册',{exact:true}).selectOption(albumId);
    await page.getByLabel('相册新名称',{exact:true}).fill('已校对');await page.getByLabel('相册新名称',{exact:true}).press('Enter');
    await until('renamed album',async()=>{const a=await read('/projects/'+projectId+'/albums');return a.items[0].name==='已校对'&&a.items[0].photoCount===2;});
    return {sharedTag:2,uniqueTag:1,mismatchedColor:0,keyboardRename:true};
  });
  await check('studio and creative remain distinct; shared photo and organization',async()=>{
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await image();await expect(page.locator('.creative-tools')).toBeVisible();await library();
    await expect(page.locator('summary').filter({hasText:'相册管理'})).toHaveCount(0);await expect(page.locator('summary').filter({hasText:'专业筛选'})).toHaveCount(0);await expect(page.getByLabel('筛选相册',{exact:true})).toHaveValue(albumId);await gridCount(2);await screenshot('creative-shared-album');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await library();await expect(page.locator('.creative-tools')).toHaveCount(0);await expect(page.locator('summary').filter({hasText:'相册管理'})).toBeVisible();
    return {creativeHidesProfessionalOrganizer:true,albumAndPhotoShared:true};
  });
  await check('five required desktop viewport layouts and scrollable library',async()=>{
    const layouts=[];
    for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[1280,720],[1024,768]]) {
      await page.setViewportSize({width,height});await library();await openDetails('相册管理');await openDetails('整理选中照片');await image();
      await page.getByLabel('照片标签',{exact:true}).scrollIntoViewIfNeeded();await expect(page.getByLabel('照片标签',{exact:true})).toBeInViewport();
      const m=await page.evaluate(()=>{const b=s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight};};return {width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth+1,filters:b('.library-filters'),grid:b('.library-grid'),canvas:b('.canvas-area')};});
      assert.equal(m.overflow,false);assert.ok(m.grid.height>=100,'Thumbnails retain visible area');assert.ok(m.canvas.width>0&&m.canvas.height>0);assert.ok(m.filters.scrollHeight>=m.filters.clientHeight);layouts.push(m);await screenshot('studio-'+width+'x'+height);
    }
    await page.setViewportSize({width:1440,height:900});return layouts;
  });
  await check('two real tabs reject stale organization without overwriting',async()=>{
    peer=await browser.newPage({viewport:{width:1440,height:900}});peer.on('pageerror',e=>report.pageErrors.push(String(e)));await peer.goto(page.url());await library(peer);await gridCount(2,peer);
    const p=(await read('/projects/'+projectId+'/photos?limit=10')).items.find(p=>p.displayName==='circle.png');
    const staleVersion=p.organization.version;
    await page.locator('.library-grid').getByRole('button',{name:'收藏 circle.png',exact:true}).click();await until('first tab favorite',async()=>{const x=await read('/photos/'+p.id);return x.organization.favorite&&x.organization.version===staleVersion+1;});
    const conflict=peer.waitForResponse(r=>r.url().endsWith('/photos/'+p.id+'/organization')&&r.request().method()==='PATCH');await peer.locator('.library-grid').getByRole('button',{name:'收藏 circle.png',exact:true}).click();const response=await conflict;assert.equal(response.status(),409);report.expectedHttpConflicts.push({status:409,path:new URL(response.url()).pathname});
    await expect(peer.getByText('照片整理属性已在其他窗口更新，已刷新，请重新操作。',{exact:true})).toBeVisible();assert.equal((await read('/photos/'+p.id)).organization.version,staleVersion+1);await expect(peer.locator('.library-grid').getByRole('button',{name:'取消收藏 circle.png',exact:true})).toBeVisible();await peer.close();peer=null;return {staleVersion,status:409,noReplay:true};
  });
  await check('restart retains album, membership and each photo metadata',async()=>{
    const before={albums:await read('/projects/'+projectId+'/albums'),photos:[]};for(const id of photoIds)before.photos.push(await read('/photos/'+id));
    remember();await stop();const secondNonce=await start();assert.notEqual(secondNonce,firstNonce);
    assert.deepEqual(await read('/projects/'+projectId+'/albums'),before.albums);
    for(const p of before.photos){const after=await read('/photos/'+p.id);assert.deepEqual(after.organization,p.organization);assert.equal(after.currentRevisionId,p.currentRevisionId);}
    await page.reload();await library();await gridCount(2);await image();await page.getByLabel('筛选相册',{exact:true}).selectOption(albumId);await gridCount(2);
    return {albums:1,photos:2,metadataPreserved:true,tabReloaded:true};
  });
  await check('archive album keeps photos and editing history',async()=>{
    await openDetails('相册管理');await page.getByRole('button',{name:'归档相册',exact:true}).click();await expect(page.getByRole('group',{name:'确认归档相册'})).toBeVisible();await page.getByRole('button',{name:'确认归档',exact:true}).click();
    await until('archived album',async()=>!(await read('/projects/'+projectId+'/albums')).items.length);await gridCount(2);await expect(page.getByLabel('筛选相册',{exact:true})).toHaveValue('');
    for(const before of beforeRecipes){const p=await read('/photos/'+before.id);assert.deepEqual(p.organization.albumIds,[]);assert.ok(p.organization.tags.includes('秋日'));assert.equal(p.currentRevisionId,before.currentRevisionId);assert.deepEqual(p.currentRevision?.recipe,before.recipe);}
    return {activeAlbums:0,retainedPhotos:2,recipesUnchanged:true};
  });

  await check('transparent crop UI draft, FAST/EXACT and saved PNG agree',async()=>{
    const input=path.join(run,'transparent-crop.png');
    const generated=spawnSync(python,['-B','-X','utf8','-c',`from PIL import Image
import numpy as np,sys
y,x=np.ogrid[:1600,:2400]
a=np.zeros((1600,2400,4),dtype=np.uint8)
a[:,:,0]=x%256;a[:,:,1]=y%256;a[:,:,2]=150;a[:,:,3]=255
a[(x-1371)**2+(y-811)**2<323**2,3]=0
a[:,:371,3]=0
Image.fromarray(a).save(sys.argv[1])`,input],{windowsHide:true,encoding:'utf8'});
    assert.equal(generated.status,0,generated.stderr);
    report.inputs.push({file:rel(input),sha256:hash(input),kind:'generated RGBA transparency/crop boundary'});
    // Import through the real homepage dialog, with its own project and selection.
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
    let d=page.getByRole('dialog');await d.getByLabel('项目名称',{exact:true}).fill('R43 透明裁剪');await d.locator('input[type="file"]').setInputFiles(input);
    const imported=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await d.getByRole('button',{name:'导入照片',exact:true}).click();const r=await imported;assert.ok(r.ok());const result=(await r.json()).data;
    const project=new URL(r.url()).pathname.split('/')[4],photoId=result.photoIds[0];assert.equal(result.photoIds.length,1);assert.deepEqual(result.rejected,[]);
    async function done(id){return until('real CPU job '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED'&&j;});}
    for(const id of result.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/creative/'+project+'?photoId='+photoId);await image();
    const old=(await read('/photos/'+photoId)).currentRevisionId,tickets=[];
    const listen=async response=>{if(response.url().endsWith('/draft-previews')&&response.request().method()==='POST'&&response.ok())tickets.push({request:response.request().postDataJSON(),ticket:(await response.json()).data});};
    page.on('response',listen);
    async function output(quality,label){
      const t=await until('complete '+quality+' crop ticket',()=>tickets.findLast(t=>{
        const c=t.request.recipe.framing.crop;
        return t.request.previewQuality===quality&&c.x===.125&&c.y===.125&&c.width===.75&&c.height===.75;
      }));
      const job=await done(t.ticket.jobId),a=job.artifacts.find(a=>a.role==='PREVIEW');assert.equal(a.mime,'image/png');
      await until('canvas displays '+quality,()=>page.locator('[data-testid="result-image-frame"] img').evaluateAll((imgs,id)=>imgs.some(i=>i.src.includes(id)&&i.complete&&i.naturalWidth>0),a.id));
      const response=await fetch(base+'/api/v1/artifacts/'+a.id+'/content');assert.ok(response.ok);const bytes=Buffer.from(await response.arrayBuffer());assert.equal(hashBytes(bytes),a.sha256);
      const file=path.join(run,label+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});
      return {file:rel(file),sha256:a.sha256,jobId:job.id,renderKey:t.ticket.renderKey,requestedQuality:quality};
    }
    const hashBytes=b=>createHash('sha256').update(b).digest('hex');
    await page.getByTestId('preview-quality').selectOption('FAST');
    await page.locator('.creative-tools').getByRole('button',{name:'裁剪',exact:true}).click();
    const geometry=page.locator('.geometry-controls');await geometry.getByRole('button',{name:'裁剪',exact:true}).click();
    for(const [label,value] of [['宽度 %','75'],['高度 %','75'],['左侧 %','12.5'],['顶部 %','12.5']]){
      const field=geometry.getByLabel(label,{exact:true});await field.fill(value);await field.press('Tab');
    }
    await geometry.getByRole('button',{name:'完成裁剪',exact:true}).click();const fast=await output('FAST','transparent-fast');
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,old,'Preview does not save a version');
    await expect(page.getByTestId('preview-quality-note')).toContainText('含透明像素的原图裁剪时保留原尺寸计算');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();
    await expect(page.locator('.creative-tools')).toHaveCount(0);assert.equal((await read('/photos/'+photoId)).currentRevisionId,old);
    await page.getByTestId('preview-quality').selectOption('EXACT');const exact=await output('EXACT','transparent-exact');
    assert.notEqual(fast.renderKey,exact.renderKey);
    await page.getByRole('button',{name:'保存版本',exact:true}).click();
    const saved=await until('saved transparent crop',async()=>{const p=await read('/photos/'+photoId);return p.currentRevisionId!==old&&p;});
    assert.deepEqual(saved.currentRevision.recipe.framing.crop,{x:.125,y:.125,width:.75,height:.75});
    await page.locator('.export-button').click();d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
    const exporting=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
    const er=await exporting;assert.ok(er.ok());const batch=(await er.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].revisionId,saved.currentRevisionId);
    const job=await done(batch.items[0].jobId),a=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(a.mime,'image/png');
    const response=await fetch(base+'/api/v1/artifacts/'+a.id+'/content');assert.ok(response.ok);const bytes=Buffer.from(await response.arrayBuffer());assert.equal(hashBytes(bytes),a.sha256);
    const exported=path.join(run,'transparent-export.png');fs.writeFileSync(exported,bytes,{flag:'wx'});
    const compare=spawnSync(python,['-B','-X','utf8','-c',`from PIL import Image
import numpy as np,json,sys
expected=Image.open(sys.argv[1]);assert expected.size==(1800,1200);expected.thumbnail((1600,1600),Image.Resampling.LANCZOS)
results=[]
for p in sys.argv[2:]:
 im=Image.open(p);assert im.mode=='RGBA';a=np.asarray(im);b=np.asarray(expected);assert a.shape==b.shape
 diff=np.abs(a.astype('int16')-b.astype('int16'));assert not diff.any()
 results.append({'width':im.width,'height':im.height,'maxRgbDifference':int(diff[:,:,:3].max()),'maxAlphaDifference':int(diff[:,:,3].max())})
print(json.dumps(results))`,exported,path.join(root,fast.file),path.join(root,exact.file)],{windowsHide:true,encoding:'utf8',timeout:30000});
    assert.equal(compare.status,0,compare.stderr);const pixels=JSON.parse(compare.stdout);
    page.off('response',listen);
    const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});if(await tasks.isVisible())await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();
    await screenshot('transparent-crop-studio');
    return {projectId:project,photoId,fast,exact,export:{file:rel(exported),sha256:a.sha256,jobId:job.id,revisionId:saved.currentRevisionId},pixels,sharedDraft:true,previewDoesNotSave:true,oracle:'full PNG resized with square 1600 LANCZOS; exact RGBA equality'};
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
