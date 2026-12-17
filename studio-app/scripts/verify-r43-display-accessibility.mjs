import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomInt, randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// A fresh, verified isolated build is required. No production data or visible window.
const buildReport = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-display-accessibility.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const scenarios = {
  '--overlap-batch': {prefix:'r43-overlap-batch-', module:'r43-overlap-batch', entry:'verifyOverlapBatch', scope:'Full resolution six-face group through the professional batch entry at 100% BALANCED with a separate single-person photo', limits:['Two licensed originals']},
  '--overlap-cheek': {prefix:'r43-overlap-cheek-', module:'r43-overlap-cheek', helper:'r43-overlap-cheek-pixels.py', entry:'verifyOverlapCheek', scope:'Six-person retouch with a real occluding glasses rim and native PNG comparison', limits:['One group portrait and two sampled lens cores']},
  '--raw-late-cancel': {prefix:'r43-raw-late-cancel-', module:'r43-night-raw', entry:'verifyCompletedRawCancel', productionLauncher:true, scope:'Delay an in-flight web cancellation until the actual RAW export has published', limits:['One Canon export and one delayed request']},
  '--preview-order': {prefix:'r43-filter-preview-order-', module:'r43-preview-order', entry:'verifyPreviewOrder', scope:'Late completed preview arrives after a newer live filter draft on 20 photos', limits:['20 distinct tagged derivatives of one coffee photo', 'One headless browser and one worker']},
  '--raw-cancel-worker-loss': {prefix:'r43-raw-cancel-loss-', module:'r43-night-raw', entry:'verifyCancelledRawWorkerLoss', productionLauncher:true, scope:'Cancel an in-progress RAW from the web, lose its worker, then exhaust bounded launcher restarts', limits:['One frozen in-flight Canon export', 'Local production web launcher on Windows']},
  '--raw-launcher-recovery': {prefix:'r43-launcher-raw-recovery-', module:'r43-night-raw', entry:'verifyRawWorkerLoss', productionLauncher:true, scope:'Actual web launcher restores its worker and completes the interrupted RAW export in the original session', limits:['One Canon camera and one interrupted export']},
  '--raw-worker-loss': {prefix:'r43-raw-worker-loss-', module:'r43-night-raw', entry:'verifyRawWorkerLoss', scope:'Interrupt the isolated RAW export worker and restore the service while the web session and backend stay live', limits:['One real Canon photo', 'Test harness restarts the worker supervisor', 'Single job and revision']},
  '--fine-brush-small-mask': {prefix:'r43-fine-brush-small-mask-', module:'r43-hair-inspection', helper:'r43-fine-brush-pixels.py', entry:'verifySmallMaskFineBrush', scope:'One original-pixel repair on a 25% affine mask, including restored fine preview with a reset large brush', limits:['One licensed portrait','Brush precision only; not automatic hair quality approval']},
  '--fine-brush': {prefix:'r43-fine-brush-', module:'r43-hair-inspection', helper:'r43-fine-brush-pixels.py', entry:'verifyFineBrush', scope:'One original-pixel model repair through preview, history, modes and full-size PNG export', limits:['One licensed portrait and one affine mask','Brush precision only; not automatic hair quality approval']},
  '--collar-repair': {prefix:'r43-collar-repair-', module:'r43-hair-inspection', helper:'r43-hair-manual-pixels.py', extraHelpers:['r43-collar-pixels.py'], entry:'verifyCollarRepair', scope:'Full-frame local repair of the dark fringe at a shirt collar and shoulder', limits:['One manual repair on one licensed photograph']},
  '--hair-local-repair': {prefix:'r43-hair-local-repair-', module:'r43-hair-inspection', helper:'r43-hair-manual-pixels.py', entry:'verifyLocalEarRepair', scope:'Full-frame model and local eraser exported at original size', limits:['One decoded 4024x6024 camera portrait','Ear and neck only']},
  '--hair-precise': {prefix:'r43-hair-precise-', module:'r43-hair-inspection', helper:'r43-hair-manual-pixels.py', entry:'verifyPreciseHairExport', scope:'Measure a hand-traced transparent PNG with snapping off and 0.1% feather', limits:['Same annotated native photo crop and trace as the prior manual export']},
  '--hair-manual': {prefix:'r43-hair-manual-', module:'r43-hair-inspection', helper:'r43-hair-manual-pixels.py', entry:'verifyManualHairExport', scope:'Save and export a model mask and a hand-traced foreground on the same portrait crop', limits:['One 810x820 crop','Local probes and native-size visual review']},
  '--hair-inspection': {prefix:'r43-hair-inspection-', module:'r43-hair-inspection', entry:'verifyHairInspection', scope:'View a portrait model mask over three solid colors while editing', limits:['Native crop of one RAW portrait','Web preview compositing only']},
  '--tab-recovery': {prefix:'r43-tab-recovery-', module:'r43-tab-recovery', entry:'verifyTabRecovery', scope:'Recover independent drafts for one photo across two web tabs', limits:['Two same-origin tabs in one headless browser']},
  '--small-circle': {prefix:'r43-small-circle-', module:'r43-small-circle', entry:'verifySmallCircle', scope:'Close and refine a tiny disk in the professional canvas', limits:['One synthetic 41-pixel disk']},
  '--group-lens': {prefix:'r43-group-lens-', module:'r43-coffee-selection', helper:'r43-group-lens-pixels.py', entry:'verifyGroupLens', scope:'Fit and manually edit one occluding lens in a group portrait and compare full web exports', limits:['One CC BY 4.0 group portrait with a manually traced lens silhouette','Three preselected protected patches','Lens silhouette only']},
  '--coffee-selection': {prefix:'r43-coffee-selection-', module:'r43-coffee-selection', helper:'r43-coffee-selection-pixels.py', entry:'verifyCoffeeSelection', scope:'Rough lasso, fitted outline, manual correction and saved PNG on a real coffee photograph', limits:['One 600x400 CC0 photograph','Approximate reference contour drawn from the original']},
  '--canon-basic-denoise': {prefix:'r43-canon-basic-web-', module:'r43-night-raw', helper:'r43-basic-denoise-crops.py', entry:'verifyCanonBasicDenoise', scope:'Basic denoise and zero reset on a Canon high ISO RAW, compared to its low ISO reference', limits:['Known indoor scene', 'Exposure differences and integer registration']},
  '--canon-iso-pair': {prefix:'r43-canon-iso-pair-web-', module:'r43-night-raw', helper:'r43-night-raw-crops.py', extraHelpers:['r43-iso-pair-crops.py'], entry:'verifyCanonIsoPair', scope:'Three full web exports from a Canon ISO 100/6400 exposure pair', limits:['One interior scene','Two distinct exposures']},
  '--night-raw': {prefix:'r43-night-raw-', module:'r43-night-raw', helper:'r43-night-raw-crops.py', entry:'verifyNightRaw', scope:'Web import, draft and original-size PNG comparison on a high ISO camera RAW', limits:['Single night aircraft landing RAW','No clean reference or independent reader']},
  '--raw-no-thumbnail': {prefix:'r43-raw-no-thumbnail-', module:'r43-raw-no-thumbnail', helper:'r43-raw-no-thumbnail.py', entry:'verifyNoThumbnail', scope:'Import, thumbnail and full export of a real sensor capture with embedded JPEG removed', limits:['Controlled derivative of a prior Panasonic RW2 capture']},
  '--linear-color': {prefix:'r43-linear-color-', module:'r43-linear-color', helper:'r43-linear-color.py', entry:'verifyLinearColor', scope:'Oriented linear RGB chart through both web canvases and full RGBA output', limits:['Synthetic sRGB-primary chart','Headless browser pixel readback']},
};
const selectedScenario = scenarios[process.argv[3]];
assert.ok(!process.argv[3] || Object.hasOwn(scenarios, process.argv[3]), 'Unknown scenario');
const run = path.join(root, '.run', (selectedScenario?.prefix ?? 'r43-display-accessibility-') + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Production web display density, effective CSS viewport, reduced motion and forced colors; real isolated import and shared draft',
  limits:['One generated geometric PNG; no portrait or RAW quality claim','Headless DPR and effective CSS viewport simulation; not OS text scaling or real browser zoom','No user screen-reader or physical display/color calibration claim'],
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
for (const [file, digest] of Object.entries(build.frontendInputs)) assert.equal(hash(path.resolve(root,file)),digest,'Build input: '+file);
report.frontendSources=manifest(path.join(root,'frontend/src'));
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
elif request['op']=='suspend':
 p=matches(request['supervisor'])
 if p is None or p.ppid()!=request['launcher'] or 'studio_worker' not in p.cmdline():raise RuntimeError('Worker identity changed')
 p.suspend()
 branch=p.children(recursive=True)
 for q in branch:q.suspend()
 if not any('studio_worker.child' in q.cmdline() for q in branch):raise RuntimeError('No active compute child')
 print(json.dumps({'suspended':[p.pid]+[q.pid for q in branch]}))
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
// Some Windows ephemeral ranges include browser-blocked ports (for example 6566).
async function availableWebPort() {
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = randomInt(49152, 65536);
    try {
      await new Promise((resolve, reject) => {
        const socket = net.createServer();
        socket.once('error', reject);
        socket.listen(candidate, '127.0.0.1', () => socket.close(resolve));
      });
      return candidate;
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
  throw new Error('No loopback test port available');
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
let replaceWorker, verifyRestartLimit;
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
  if(selectedScenario?.entry === 'verifyRawWorkerLoss') replaceWorker = async () => {
    const current = serviceHandles.find(s => s.role === 'worker')?.child;
    assert.ok(current?.pid && current.exitCode === null && current.signalCode === null);
    // Match only the exact worker started in this run, and require an active compute child.
    const owned = processes({op:'remember', parent:process.pid, pids:[current.pid], known:[]});
    const supervisor = owned.find(p => p.pid === current.pid && p.parent === process.pid && p.command.includes('studio_worker'));
    assert.ok(supervisor && owned.some(p => p.pid !== supervisor.pid && p.command.includes('studio_worker.child')));
    const result = processes({op:'stop', known:[supervisor]});
    assert.deepEqual(result.remaining, []);
    assert.deepEqual(processes({op:'owner',port}), [child.pid]);
    const replacement = await startService('replacement-worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
    return {oldPid:current.pid,replacementPid:replacement.pid,backendPid:child.pid};
  };
  if(withWorker) await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
  return nonce;
}
async function startProduction() {
  const selection = JSON.parse(fs.readFileSync(path.join(root,'releases/current-web-build.json'), 'utf8'));
  assert.equal(selection.sha256, build.webJar.sha256);
  report.launcherSource = {path:'scripts/dev.mjs',sha256:hash(path.join(root,'scripts/dev.mjs'))};
  const env = {...process.env};
  for (const key of Object.keys(env)) if (/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(key) || ['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(key)) delete env[key];
  Object.assign(env, {STUDIO_PORT:String(port),STUDIO_DATA_DIR:data,STUDIO_WORKER_MEMORY_MB:'2048',OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const launcher = await startService('web-launcher',process.execPath,[path.join(root,'scripts/dev.mjs'),'--production'],root,env);
  const descendants = () => processes({op:'remember',parent:process.pid,pids:[launcher.pid],known:[]});
  await until('production worker registered', async () => {
    assert.equal(launcher.exitCode,null);
    try {const h=await read('/system/health');return h.databaseVersion===4 && h.workerOnline;} catch(e) {if (e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },90000);
  const [backend]=processes({op:'owner',port});
  assert.ok(descendants().some(p=>p.pid===backend && p.parent===launcher.pid));
  const supervisorIn = tree => tree.find(p=>p.parent===launcher.pid && p.command.includes('studio_worker'));
  const stopSupervisor = original => {
    const stopped = processes({op:'stop',known:[original]});
    assert.deepEqual(stopped.remaining, []);
  };
  const awaitReplacement = original => until('launcher replaced worker', () => {
    const next = supervisorIn(descendants());
    return next && (next.pid !== original.pid || next.created !== original.created) && next;
  }, 20000);
  replaceWorker = async beforeLoss => {
    const original = supervisorIn(descendants());
    assert.ok(original);
    const branch = processes({op:'remember',parent:launcher.pid,pids:[original.pid],known:[]});
    assert.ok(branch.some(p=>p.command.includes('studio_worker.child')));
    if (beforeLoss) {
      processes({op:'suspend',supervisor:original,launcher:launcher.pid});
      await beforeLoss();
    }
    stopSupervisor(original);
    const replacement = await awaitReplacement(original);
    assert.deepEqual(processes({op:'owner',port}),[backend]);
    return {oldPid:original.pid,replacementPid:replacement.pid,backendPid:backend,launcherPid:launcher.pid};
  };
  verifyRestartLimit = async () => {
    const nonce = (await read('/system/bootstrap')).nonce;
    const log = () => fs.readFileSync(path.join(run,`web-launcher-${generation}.log`),'utf8');
    const replaced = [];
    for (const seconds of [2,4]) {
      const current = supervisorIn(descendants());
      assert.ok(current);
      stopSupervisor(current);
      replaced.push((await awaitReplacement(current)).pid);
      assert.ok(log().includes(`图像服务将在 ${seconds} 秒后重启。`));
    }
    const last = supervisorIn(descendants());
    assert.equal(last.pid,replaced.at(-1));
    stopSupervisor(last);
    await until('restart cap reported',()=>log().includes('图像服务在五分钟内已重启三次'));
    await delay(5500);
    assert.equal(supervisorIn(descendants()),undefined);
    assert.deepEqual([...log().matchAll(/图像服务将在 (\d+) 秒后重启/g)].map(m=>Number(m[1])),[1,2,4]);
    await until('health reports worker offline',async()=>!(await read('/system/health')).workerOnline,55000);
    assert.deepEqual(processes({op:'owner',port}),[backend]);
    await page.reload();
    await image();
    assert.equal((await read('/system/bootstrap')).nonce,nonce);
    return {restartDelaysSeconds:[1,2,4],launcherPid:launcher.pid,backendPid:backend,workerOnline:false,editorPhotoLoaded:true};
  };
  remember();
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
async function screenshot(name) {await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}



async function reachable(locator) {
  await locator.scrollIntoViewIfNeeded();
  await locator.click({trial:true});
  const box=await locator.boundingBox();const v=page.viewportSize();
  assert.ok(box&&box.x>=-1&&box.y>=-1&&box.x+box.width<=v.width+1&&box.y+box.height<=v.height+1, 'Control clipped: '+JSON.stringify(box));
  return box;
}
async function sampleDisplay() {
  return page.evaluate(()=>{
    const style=s=>{const el=document.querySelector(s);if(!el)return null;const c=getComputedStyle(el),r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,background:c.backgroundColor,color:c.color,border:c.border,outline:c.outline,outlineStyle:c.outlineStyle,outlineWidth:c.outlineWidth,animationDuration:c.animationDuration,animationIterationCount:c.animationIterationCount};};
    return {viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},pageOverflow:document.documentElement.scrollWidth>innerWidth,
      stage:style('.canvas-stage'),image:style('[data-testid="result-image-frame"] img'),activeMode:style('.mode-nav .active'),inactiveMode:style('.mode-nav button:not(.active)'),activeTool:style('.creative-category-row .active'),toolbar:style('.canvas-toolbar'),dialog:style('dialog'),
      activeIndicator:(()=>{const el=document.querySelector('.mode-nav .active');return el?getComputedStyle(el,'::after').backgroundColor:null})(),
      forcedColors:matchMedia('(forced-colors: active)').matches,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches};
  });
}
async function scenario(name,fn) {
  try {await check(name,fn);}catch(e){report.checks.push({name,passed:false,error:e.stack||String(e)});try{await screenshot('failed-'+report.checks.length);}catch{}write();console.error(name+': '+e.message);}
}
async function verifyDisplay() {
  const fixture=path.join(run,'display.png');
  const generated=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,ImageDraw;import sys;im=Image.new('RGBA',(1200,800),(220,216,206,255));d=ImageDraw.Draw(im);d.ellipse((300,100,900,700),fill=(190,80,54,255));d.rectangle((30,30,240,220),fill=(0,0,0,0));im.save(sys.argv[1])",fixture],{windowsHide:true,encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'generated transparent geometry, no portrait'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(10000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();let d=page.getByRole('dialog',{name:'导入照片',exact:true});
  await d.getByLabel('项目名称',{exact:true}).fill('R43 显示与操作可达性');await d.locator('input[type=file]').setInputFiles(fixture);
  const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;
  const projectId=new URL(response.url()).pathname.split('/')[4],photoId=imported.photoIds[0];report.projectId=projectId;report.photoId=photoId;
  for(const id of imported.ingestJobIds)await until('ingest',async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state));return j.state==='SUCCEEDED';});await d.getByRole('button',{name:'完成',exact:true}).click();
  const dismiss=page.getByRole('button',{name:'关闭通知',exact:true});if(await dismiss.isVisible())await dismiss.click();
  const revision=(await read('/photos/'+photoId)).currentRevisionId;
  const sizes=[{width:1920,height:1080},{width:1440,height:900},{width:1366,height:768},{width:1280,height:720},{width:1024,height:768},{width:683,height:384},{width:512,height:384}];
  for(const mode of ['studio','creative']) for(const viewport of sizes) {
    await scenario(mode+' '+viewport.width+'x'+viewport.height+' controls, canvas and dialog',async()=>{
      await page.setViewportSize(viewport);await page.emulateMedia({forcedColors:'none',reducedMotion:'no-preference'});await page.goto(base+'/#/'+mode+'/'+projectId+'?photoId='+photoId);await image();
      await expect(page.locator('.editor-page.'+mode)).toBeVisible();
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const before=await sampleDisplay();assert.equal(before.pageOverflow,false,'Page horizontal overflow');assert.ok(before.stage.height>=96,'Canvas too short: '+before.stage.height);assert.ok(before.stage.width>=160,'Canvas too narrow');
      assert.ok(Math.abs(before.image.width/before.image.height-1.5)<0.01,'Image stretched');
      await reachable(page.getByRole('button',{name:'导出',exact:true}));
      await page.getByRole('button',{name:'导出',exact:true}).click();d=page.getByRole('dialog',{name:'导出照片',exact:true});await expect(d).toBeVisible();await reachable(d.getByRole('button',{name:'开始导出',exact:true}));await page.keyboard.press('Escape');await expect(d).toHaveCount(0);
      await reachable(page.getByRole('button',{name:'导入',exact:true}));
      if(mode==='creative') {
        await expect(page.locator('.inspector-panel')).toHaveCount(0);
        const categories=page.locator('.creative-category-row button');const names=await categories.allTextContents();
        for(let i=0;i<names.length;i++) await reachable(categories.nth(i));
        await page.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true}).click();await expect(page.getByRole('region',{name:'调色参数'})).toBeVisible();
        await reachable(page.getByRole('button',{name:'收起工具参数',exact:true}));const open=await sampleDisplay();assert.ok(open.stage.height>=96&&open.stage.width>=160,'Open tools leave usable photo area');const ev=page.getByLabel('曝光数值',{exact:true});await reachable(ev);await page.getByRole('button',{name:'收起工具参数',exact:true}).click();
      } else {
        await expect(page.locator('.creative-category-row')).toHaveCount(0);
        if(!await page.locator('.inspector-panel').isVisible())await page.getByRole('button',{name:'显示编辑面板',exact:true}).click();
        await expect(page.locator('.inspector-panel')).toBeVisible();
      }
      await screenshot(mode+'-'+viewport.width+'x'+viewport.height);assert.equal((await read('/photos/'+photoId)).currentRevisionId,revision);return {before,after:await sampleDisplay(),revisionUnchanged:true};
    });
  }
  await page.setViewportSize({width:1280,height:720});
  for(const mode of ['studio','creative']) await scenario(mode+' forced colors and reduced motion',async()=>{
    await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});await page.goto(base+'/#/'+mode+'/'+projectId+'?photoId='+photoId);await image();
    if(mode==='creative')await page.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true}).click();
    const sample=await sampleDisplay();await screenshot(mode+'-forced-colors');
    assert.ok(sample.forcedColors&&sample.reducedMotion);
    const a=sample.activeMode,b=sample.inactiveMode;
    assert.equal(a.outlineStyle,'solid','Selected mode must have a real visible outline');assert.ok(parseFloat(a.outlineWidth)>=2);await expect(page.locator('.mode-nav .active')).toHaveAttribute('aria-current','page');
    if(mode==='creative'){assert.equal(sample.activeTool.outlineStyle,'solid');assert.ok(parseFloat(sample.activeTool.outlineWidth)>=2);}
    const alphaStyle=await page.locator('[data-testid="result-image-frame"]').evaluate(el=>({adjust:getComputedStyle(el).forcedColorAdjust,image:getComputedStyle(el).backgroundImage}));assert.equal(alphaStyle.adjust,'none');assert.ok(alphaStyle.image.includes('conic-gradient'),'Transparent pixels retain checker backdrop');
    await page.getByRole('button',{name:'键盘操作',exact:true}).click();const help=page.getByRole('dialog',{name:'键盘操作'});const motion=await help.evaluate(el=>getComputedStyle(el).animationDuration);assert.ok(parseFloat(motion)<=0.001);await page.keyboard.press('Escape');
    return sample;
  });
  for(const dpr of [1,1.25,1.5,2])await scenario('DPR '+dpr+' at 1440x900 CSS viewport',async()=>{
    const previous=page;page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:dpr,reducedMotion:'reduce'});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
    try {await page.goto(base+'/#/creative/'+projectId+'?photoId='+photoId);await image();const sample=await sampleDisplay();assert.equal(sample.viewport.dpr,dpr);assert.ok(Math.abs(sample.image.width/sample.image.height-1.5)<0.01);await reachable(page.getByRole('button',{name:'导出',exact:true}));return sample;}finally{await page.close();page=previous;}
  });

  await scenario('Short viewport filmstrip expansion and return preserve controls in both modes',async()=>{
    const outcomes=[];
    await page.emulateMedia({forcedColors:'none',reducedMotion:'reduce'});
    for(const mode of ['studio','creative']){
      await page.setViewportSize({width:512,height:384});await page.goto(base+'/#/'+mode+'/'+projectId+'?photoId='+photoId);await image();
      const film=page.getByRole('region',{name:'照片胶片栏'}),toggle=film.getByRole('button',{name:'当前选集',exact:true});
      await expect(film).toHaveClass(/collapsed/);await expect(toggle).toHaveAttribute('aria-expanded','false');assert.equal(Math.round((await film.boundingBox()).height),40);
      for(const height of [104,160,40]){
        await toggle.click();await expect(toggle).toHaveAttribute('aria-expanded',String(height!==40));
        if(height!==40)await expect(film.locator('.thumbnail-cell')).toHaveCount(1);
        await reachable(toggle);await reachable(film.getByRole('button',{name:'批量导出',exact:true}));
        if(mode==='creative'&&height===160)await expect(film).toHaveClass(/tall/);
      }
      await page.setViewportSize({width:1440,height:900});await expect(film).not.toHaveClass(/collapsed/);outcomes.push({mode,shortDefault:40,expanded:[104,160],restoresNormal:true});
    }
    return outcomes;
  });
  await scenario('Small viewport dirty draft survives display changes, saves once and exports real PNG',async()=>{
    await page.setViewportSize({width:512,height:384});await page.emulateMedia({forcedColors:'none',reducedMotion:'reduce'});
    await page.goto(base+'/#/creative/'+projectId+'?photoId='+photoId);await page.reload();await image();
    await page.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true}).click();
    const ev=page.getByLabel('曝光数值',{exact:true});await ev.fill('0.4');await ev.press('Tab');await expect(page.locator('.save-status')).toHaveText('未保存');
    const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));
    const before=await drafts();assert.ok(Object.keys(before).length);assert.equal((await read('/photos/'+photoId)).currentRevisionId,revision);
    for(const viewport of [{width:683,height:384},{width:1024,height:768},{width:512,height:384}]){
      await page.setViewportSize(viewport);await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});await expect(ev).toHaveValue('0.4');assert.deepEqual(await drafts(),before);
    }
    await screenshot('creative-short-dirty-forced');
    await page.getByRole('button',{name:'收起工具参数',exact:true}).click();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();await expect(page.locator('.creative-category-row')).toHaveCount(0);assert.deepEqual(await drafts(),before);
    await reachable(page.getByRole('button',{name:'保存版本',exact:true}));await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});
    const saved=await read('/photos/'+photoId);assert.notEqual(saved.currentRevisionId,revision);assert.equal(saved.currentRevision.recipe.colorNodes[0].params.exposureEv,0.4);assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,2);
    await page.getByRole('button',{name:'导出',exact:true}).click();d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');await reachable(d.getByRole('button',{name:'开始导出',exact:true}));await screenshot('export-short-forced');
    const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();const res=await pending;assert.ok(res.ok());const batch=(await res.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].revisionId,saved.currentRevisionId);
    let job;await until('PNG export',async()=>{job=await read('/jobs/'+batch.items[0].jobId);assert.ok(!['FAILED','CANCELLED'].includes(job.state));return job.state==='SUCCEEDED';},180000);
    const artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
    const out=path.join(run,'short-viewport-export.png');fs.writeFileSync(out,bytes,{flag:'wx'});
    const pixel=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image;import numpy as np,json,sys;a=np.array(Image.open(sys.argv[1]).convert('RGBA'));b=np.array(Image.open(sys.argv[2]).convert('RGBA'));assert a.shape==b.shape;alpha=int(np.count_nonzero(a[:,:,3]!=b[:,:,3]));changed=int(np.count_nonzero(np.any(a[:,:,:3]!=b[:,:,:3],axis=-1)&(a[:,:,3]>0)));assert alpha==0;assert changed>100000;print(json.dumps({'width':b.shape[1],'height':b.shape[0],'visibleChangedPixels':changed,'alphaChangedPixels':alpha}))",fixture,out],{windowsHide:true,encoding:'utf8'});assert.equal(pixel.status,0,pixel.stderr);
    const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await reachable(tasks.getByRole('button',{name:'关闭对话框',exact:true}));await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();
    await page.reload();await image();await expect(page.locator('.save-status')).toHaveText('已保存');assert.equal((await read('/photos/'+photoId)).currentRevisionId,saved.currentRevisionId);
    return {draftSurvivesResizeAndMode:true,versions:2,savedRevision:saved.currentRevisionId,export:{file:rel(out),sha256:hash(out),...JSON.parse(pixel.stdout)}};
  });
}
write();console.log(run);
try {
  port = await availableWebPort();
  base = 'http://127.0.0.1:' + port;
  report.base = base;
  if (selectedScenario) {
    for (const file of [selectedScenario.module+'.mjs', selectedScenario.helper, ...(selectedScenario.extraHelpers || [])].filter(Boolean)) {
      fs.copyFileSync(path.join(root, 'scripts', file), path.join(run, file));
    }
    report.scope = selectedScenario.scope;
    report.limits = selectedScenario.limits;
    if (selectedScenario.productionLauncher) await startProduction(); else await start();
    browser = await chromium.launch({channel:'msedge',headless:true});
    const context = await browser.newContext({viewport:{width:1440,height:1000}});
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => report.pageErrors.push(String(e)));
    const verify = (await import('./'+selectedScenario.module+'.mjs'))[selectedScenario.entry];
    await verify({ page, expect, root, run, base, report, read, until, check, hash, screenshot, image, python, replaceWorker, verifyRestartLimit });
  } else {
    await verifyDisplay();
  }
  assert.deepEqual(report.pageErrors,[]);report.status=report.checks.every(c=>c.passed)?'passed':'failed';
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
  report.frontendSourcesUnchanged=JSON.stringify(manifest(path.join(root,'frontend/src')))===JSON.stringify(report.frontendSources);
  if(!report.frontendSourcesUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
