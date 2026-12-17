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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r73-reverse-group-live.mjs <full-web report.json>');
assert.match(path.relative(root,buildReport).replaceAll('\\','/'),/^\.run\/r43-reliability-[0-9a-f-]{36}\/report\.json$/);
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
assert.equal(jar,path.join(path.dirname(buildReport),'build','studio-backend-0.1.0.jar'));
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r73-reverse-group-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Studio 3 then 1, mutual protection, live simultaneous control, save and cold replay',
  limits:['One licensed 3088x2316 group photograph','Keyboard and semantic assertions, no screen-reader user study','Measures exported pixels, not subjective quality'],
  runnerSha256:hash(path.join(run,'runner.mjs')),build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],expectedHttpConflicts:[]};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true})) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {assert.notEqual(f.name.toLowerCase(),'contact.jpg');out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
report.isolation={dataDir:rel(data),headless:true,officialDataScanned:false};
const splitWorkerManifest=()=>{
  const all=manifest(path.join(root,'worker/studio_worker'));
  const isCache=p=>p.split('/').includes('__pycache__')||/\.py[co]$/.test(p);
  return {sources:Object.fromEntries(Object.entries(all).filter(([p])=>!isCache(p))),
    bytecode:Object.fromEntries(Object.entries(all).filter(([p])=>isCache(p)))};
};
const workerBefore=splitWorkerManifest();
report.workerSources=workerBefore.sources;report.workerBytecodeBefore=workerBefore.bytecode;
const serviceHandles=[]; let generation=0, browser, page, base, port;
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
  const child=await startService('backend','java',['-Djava.awt.headless=true','-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],run,env);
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
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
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
// Pixel oracle: the archived no-retouch export and independent source-grid regions.
// Compare the two fresh web exports directly, including every alpha value.
function measure(control,reverse,replay,baseline) {
  const code=`import sys,json,runpy,hashlib
from pathlib import Path
from PIL import Image
import numpy as np
m=runpy.run_path('scripts/r70-group-measure.py')
areas,_=m['regions'](m['read'](Path('verification/r70-group/recipes.json')))
def load(name):
 with Image.open(name) as im:
  assert im.format=='PNG' and im.size==(3088,2316)
  assert im.convert('RGBA').getchannel('A').getextrema()==(255,255)
  return im.convert('RGB')
a,b,c,d=map(load,sys.argv[1:])
def compare(x,y):
 diff=m['delta'](x,y); stats=m['stats'](diff,areas)
 result={k:stats[k] for k in ['all','cores','1.eye-1','eye','brow','lips','overlap','cross','outsideCount']}
 if stats['all']['changed']<=20:
  result['samplesXYDelta']=[[int(i%3088),int(i//3088),int(diff[i])] for i in np.flatnonzero(diff)]
 return result
print(json.dumps(dict(dimensions=list(a.size),opaque=True,corePixels=len(areas['cores']),
 rgbSha256={k:hashlib.sha256(img.tobytes()).hexdigest() for k,img in [('together',a),('reverseAll',b),('replay',c),('base',d)]},
 reverseVsTogether=compare(b,a),replayVsTogether=compare(c,a),replayVsSaved=compare(c,b),
 reverseVsBase=compare(b,d),togetherVsBase=compare(a,d))))`;
  const result=spawnSync(python,['-B','-X','utf8','-c',code,...[control,reverse,replay,baseline].map(x=>path.resolve(root,x))],
    {cwd:root,windowsHide:true,encoding:'utf8',timeout:90000});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
write();console.log('R73 reverse group run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(root,'verification/r25-samples/group-four.jpg');
  const pinned={
    [rel(fixture)]:'a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c',
    'verification/r72-group/jobs.json':'be38e33767ee88dceeda89f258ad3d75ff40931f156f3cfc3076559d01e33a8a',
    'verification/r72-group/metrics.json':'5b977877b74568ebf2f27d5d70cd6dd152aa3142179cc884dcb2101299363420',
    'verification/r70-group/recipes.json':'d02577c5b3673e75f1f52228af899ee8ba428a98d127ee3076fd1855115dd274',
    'scripts/r70-group-measure.py':'f10cc208a5e32549a5dec93a6538c2fc0748b1d0fb69e2e9c8534c7792f38df2',
    'verification/r66-portrait/protocol.json':'372843052a9b48d8031010a2b8050c820e218f9a509fa90629f8c10b85464d16',
    'verification/r40-beauty-sampling-live/group-actual-face-landmarks.json':'bbefff123c85293fbb1b49487eecdcb583e18d743bf11d5d07c97d1a8fffd260'
  };
  const input=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
  const bind=([file,sha256])=>{assert.equal(hash(path.join(root,file)),sha256,file);return {file,sha256};};
  report.inputs=Object.entries(pinned).map(bind);
  const archive=input('verification/r72-group/jobs.json'),baseline=archive.results.base;
  assert.match(baseline.png,/^\.run\/r72-group-[a-f0-9-]+\/tmp\/[a-f0-9-]+\/[a-f0-9-]+\/export\.png$/);
  report.inputs.push(bind([baseline.png,baseline.result.outputs[0].sha256]),bind(['verification/r72-group/recipes.json',archive.planSha256]));
  const oracle=input('verification/r72-group/metrics.json');
  const expected=input('verification/r72-group/recipes.json').cases.reverseAll.recipe.localAdjustments;
  const openPage=async()=>{
    page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(30000);
    page.on('pageerror',e=>report.pageErrors.push(String(e)));
    await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  };
  const launch=async()=>{browser=await chromium.launch({channel:'msedge',headless:true});await openPage();};
  await start();await launch();
  const recipe=async()=>{const d=await drafts();const raw=d['tart:draft:'+photoId];return raw?JSON.parse(raw).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  const settle=async()=>{await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:150000});await image();};
  const flags=async()=>(await recipe()).localAdjustments.map(l=>!!l.params.sharedProtection?.enabled);
  async function detect(label) {
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R73 '+label);await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    await button('人像精修').click();await page.getByLabel('人脸定位方式',{exact:true}).selectOption('FINE');
    await button('检测人脸').click();await expect(page.locator('.face-candidate-list input')).toHaveCount(6,{timeout:90000});
    await screenshot(label+'-six');return {projectId,photoId,faces:6};
  }
  async function addFaces(...indices) {
    for(const i of indices)await page.getByLabel('选择人脸 '+i,{exact:true}).check();
    await button('创建柔肤选区').click();
  }
  async function saveAndExport(name) {
    const finish=button('完成范围编辑，查看结果');if(await finish.isVisible())await finish.click();await settle();
    await button('保存版本').click();
    const saved=await until('saved group',async()=>{const p=await read('/photos/'+photoId);return p.currentRevision.recipe.localAdjustments.length===2&&p;});
    const layers=saved.currentRevision.recipe.localAdjustments;
    assert.ok(layers.every(l=>l.enabled&&l.params.sharedProtection?.enabled));
    await settle();const png=await exportPng(name);assert.equal(png.revisionId,saved.currentRevisionId);
    return {png,layers};
  }
  const withoutId=({id,...layer})=>layer;
  let control,mutualLayers,replay;
  await check('G00 live simultaneous control on its own photo',async()=>{
    const source=await detect('together');await addFaces(1,3);await expect.poll(flags).toEqual([true,true]);
    control=await saveAndExport('together-export');
    await page.close();await openPage();return {...source,...control};
  });
  await check('G01 detect six faces in a fresh project',async()=>{
    const source=await detect('reverse');assert.notEqual(source.photoId,report.checks[0].result.photoId);
    assert.deepEqual(await drafts(),{});assert.deepEqual(await flags(),[]);return source;
  });
  const apply=button('为全部有效人脸层开启相互保护');
  await check('G02 add 3 then 1 separately, preserve the complete first layer',async()=>{
    await addFaces(3);await expect.poll(flags).toEqual([false]);const first=(await recipe()).localAdjustments[0];
    await addFaces(1);await expect.poll(flags).toEqual([false,true]);const layers=(await recipe()).localAdjustments;
    assert.deepEqual(layers[0],first);assert.notEqual(first.id,layers[1].id);
    for(const [i,layer] of layers.entries())for(const key of ['x1','y1','x2','y2'])
      assert.ok(Math.abs(layer.mask[key]-expected[i].mask[key])<1e-5,'Reverse face geometry '+key);
    await apply.scrollIntoViewIfNeeded();await screenshot('separate');
    return {order:[3,1],flags:await flags(),preserved:true,first,layers};
  });
  await check('G03 enable mutual protection, undo, redo',async()=>{
    const before=await recipe();await apply.click();await expect.poll(flags).toEqual([true,true]);const after=await recipe();
    const target=structuredClone(before);target.localAdjustments[0].params.sharedProtection={version:1,enabled:true};
    assert.deepEqual(after,target);mutualLayers=after.localAdjustments;
    await button('撤销草稿操作').click();await expect.poll(recipe).toEqual(before);
    await button('重做草稿操作').click();await expect.poll(recipe).toEqual(after);
    const message=page.getByText('已开启 2 个有效人脸层的相互保护。');await message.scrollIntoViewIfNeeded();await screenshot('mutual');
    return {flags:await flags(),undo:true,redo:true,onlyFirstSharingChanged:true};
  });
  await check('G04 save reversed layers and export PNG',async()=>{
    const saved=await saveAndExport('mutual-export');beforeExport=saved.png;savedRevision=beforeExport.revisionId;
    assert.deepEqual(saved.layers,mutualLayers);
    assert.deepEqual(saved.layers.map(withoutId),control.layers.map(withoutId).reverse());
    return {savedRevision,beforeExport,layers:saved.layers,sameParametersAsControl:true};
  });
  await check('G05 cold browser, backend and Worker restart, re-export saved revision',async()=>{
    const url=page.url();await browser.close();await stop();await start();await launch();
    await page.goto(url);await image();assert.deepEqual(await drafts(),{});assert.deepEqual(await flags(),[true,true]);
    assert.deepEqual((await recipe()).localAdjustments,mutualLayers);
    replay=await exportPng('replay');assert.equal(replay.revisionId,savedRevision);
    return {replay,emptyDraft:true,flags:await flags()};
  });
  await check('G06 compare fresh full-resolution exports, protected regions and R72 reference',async()=>{
    const m=report.pixels=measure(control.png.file,beforeExport.file,replay.file,baseline.png);write();
    assert.equal(m.replayVsSaved.all.changed,0);assert.deepEqual(m.replayVsTogether,m.reverseVsTogether);
    assert.equal(m.corePixels,oracle.areas.cores);
    for(const row of [m.reverseVsBase,m.togetherVsBase,m.reverseVsTogether]) {
      for(const region of ['cores','eye','brow','lips'])assert.equal(row[region].changed,0,region);
      assert.equal(row.outsideCount,0);
    }
    for(const k of ['base','reverseAll','together'])assert.equal(m.rgbSha256[k],oracle.rgbSha256[k],k);
    const historical=oracle.comparisons['reverseAll vs together'];
    assert.deepEqual(m.reverseVsTogether.all,historical.all);
    assert.deepEqual(m.reverseVsTogether.samplesXYDelta,historical.samplesXYDelta);
    return {changedPixels:m.reverseVsTogether.all.changed,peak:m.reverseVsTogether.all.peak,
      replayChangedPixels:m.replayVsSaved.all.changed,protectedCoreChanges:m.reverseVsBase.cores.changed,exactR72Match:true};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.buildUnchanged=hash(buildReport)===report.build.sha256 && hash(jar)===report.build.jarSha256;
  if(!report.buildUnchanged)report.status='failed';
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
