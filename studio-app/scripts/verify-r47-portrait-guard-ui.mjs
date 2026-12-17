import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Compile separately. Five UI groups only; never builds, selects a release or opens official data.
// R48 extends this runner with clipping-aware feedback and read-only retry checks.
// node scripts/verify-r47-portrait-guard-ui.mjs <successful --full-web report.json>
// Lifecycle follows verify-r43-ui-states; portrait/UI flow follows r43-overlap-cheek and R39.
assert.equal(process.argv.length, 3, 'Usage: node scripts/verify-r47-portrait-guard-ui.mjs <full-web report.json>');
const rel = p => path.relative(root, p).replaceAll('\\', '/');
const hash = p => {
  assert.ok(!fs.lstatSync(p).isSymbolicLink(), 'Linked input rejected: '+p);
  assert.notEqual(path.basename(p).toLowerCase(), 'contact.jpg');
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
};
const json = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const canonical = v => JSON.stringify(v, (_key, x) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x);
const buildReport = path.resolve(process.argv[2]), build = json(buildReport);
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful isolated --full-web build is required');
for (const field of ['sourceCopyUnchanged', 'frontendInputsUnchanged', 'protectedBuildsUnchanged', 'officialDataUnchanged'])
  assert.equal(build[field], true, 'Invalid build receipt: '+field);
const jar = path.resolve(root, build.webJar.path);
assert.equal(hash(jar), build.webJar.sha256, 'Packaged JAR differs from build receipt');
const guardSource = 'frontend/src/stores/face-detection.ts';
assert.ok(build.frontendInputs?.[guardSource], 'Build receipt must bind the beautify guard source');
for (const [file, digest] of Object.entries(build.frontendInputs))
  assert.equal(hash(path.resolve(root, file)), digest, 'Frontend changed after build: '+file);
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Linked .run rejected');
fs.mkdirSync(runParent, {recursive:true});
const run = path.join(runParent, 'r48-feedback-portrait-guard-ui-'+randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, {TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1'});
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const report = {status:'running', startedAt:new Date().toISOString(), runDir:rel(run), dataDir:rel(data),
  scope:'Five packaged headless UI groups: real complete detection, two-mode partial-detection refusal with readable single feedback, detection-only retry, two-mode recovery and PNG export',
  limits:['One licensed six-face photograph; no broad portrait/occlusion quality or human usability certification',
    'skipped/truncated states are browser response injections, never attributed to real model inference',
    'With six unchanged real faces, truncated=true requires skippedFaces=14; this is not an isolated truncated-only branch test',
    'Native Image/getImageData observers delegate unchanged calls; no store actions or storage writes are injected',
    'Private undo/redo stacks are verified by complete UI replay of a known three-edit history, not direct access'],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar),guardSourceSha256:build.frontendInputs[guardSource]},
  checks:[],screenshots:[],feedback:[],lifecycle:[],pageErrors:[],injections:[],detections:[],mutations:[]};
const write = () => fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={exists:fs.existsSync(dir),directories:[],files:{}};
  if (!out.exists) return out;
  assert.ok(!fs.lstatSync(dir).isSymbolicLink(), 'Linked root rejected: '+dir);
  function walk(d) {
    for (const f of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
      assert.ok(!f.isSymbolicLink(), 'Linked input rejected'); const p=path.join(d,f.name);
      if (f.isDirectory()) {out.directories.push(rel(p));walk(p);} else if (f.isFile()) out.files[rel(p)]=hash(p);
    }
  }
  walk(dir); return out;
}
const protectedBefore = Object.fromEntries(['data','backend/target','frontend/dist','worker/studio_worker']
  .map(d=>[d,manifest(path.join(root,d))]));
report.protectedBefore=protectedBefore;
let interrupted, browserServer, context, injectionHandler, injectionSpec, routeFailure;
process.once('SIGINT',()=>{interrupted=new Error('SIGINT');});
process.once('SIGTERM',()=>{interrupted=new Error('SIGTERM');});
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
async function until(label,fn,timeout=90000,cleanup=false) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {if(!cleanup){if(interrupted)throw interrupted;if(routeFailure)throw routeFailure;if(report.serviceError)throw new Error(report.serviceError);}const value=await fn();if(value)return value;await delay(180);}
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
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r47.runId='+path.basename(run),'-jar',jar,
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
  for(const x of serviceHandles) {await until('child exit',()=>x.child.exitCode!==null||x.child.signalCode!==null,10000,true);if(x.fd!=null)fs.closeSync(x.fd);}
  serviceHandles.length=0;
  assert.deepEqual(processes({op:'owner',port}),[],'Isolated listening port released');
  report.lifecycle.push({event:'stopped',generation,at:new Date().toISOString(),...result});write();
}

async function check(name,fn) {
  const entry={name,startedAt:new Date().toISOString()};report.checks.push(entry);write();
  try {if(interrupted)throw interrupted;entry.result=await fn();entry.passed=true;console.log('passed: '+name);}
  catch(e){entry.passed=false;entry.error=e.stack||String(e);throw e;}
  finally{entry.finishedAt=new Date().toISOString();write();}
}
function evidence(name,value) {
  const file=path.join(run,name+'.json');fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  return {file:rel(file),sha256:hash(file)};
}
async function screenshot(name) {
  const file=path.join(run,name+'.png');await page.screenshot({path:file});
  report.screenshots.push({file:rel(file),sha256:hash(file),review:'Captured, not independent visual acceptance'});
}
// Read-only DOM measurement: never scroll/focus the target from the test. Playwright
// visibility alone accepts content outside a scrollport; intersect every clipping
// ancestor and the visual viewport, then check the actual text and painted target.
function measureReadable(element) {
  const box=r=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height});
  const bounds=box(element.getBoundingClientRect()),v=window.visualViewport;
  const viewport={left:v?.offsetLeft??0,top:v?.offsetTop??0,
    right:(v?.offsetLeft??0)+(v?.width??window.innerWidth),bottom:(v?.offsetTop??0)+(v?.height??window.innerHeight)};
  const clip={...viewport},ancestors=[];let rendered=element.isConnected,selfClip;
  for(let node=element;node;node=node.parentElement) {
    const css=getComputedStyle(node);
    if(css.display==='none'||css.visibility==='hidden'||css.visibility==='collapse'||Number(css.opacity)===0)rendered=false;
    const paint=/(?:^|\s)(?:paint|strict|content)(?:\s|$)/.test(css.contain);
    const clipsX=paint||/^(auto|scroll|hidden|clip)$/.test(css.overflowX);
    const clipsY=paint||/^(auto|scroll|hidden|clip)$/.test(css.overflowY);
    if(!clipsX&&!clipsY)continue;
    const r=node.getBoundingClientRect(),sx=node.offsetWidth?r.width/node.offsetWidth:1,sy=node.offsetHeight?r.height/node.offsetHeight:1;
    const inner={left:r.left+node.clientLeft*sx,top:r.top+node.clientTop*sy};
    inner.right=inner.left+node.clientWidth*sx;inner.bottom=inner.top+node.clientHeight*sy;
    if(node===element){selfClip={inner,clipsX,clipsY};continue;}
    if(clipsX){clip.left=Math.max(clip.left,inner.left);clip.right=Math.min(clip.right,inner.right);}
    if(clipsY){clip.top=Math.max(clip.top,inner.top);clip.bottom=Math.min(clip.bottom,inner.bottom);}
    ancestors.push({tag:node.tagName,id:node.id,className:node.className,overflowX:css.overflowX,overflowY:css.overflowY,
      contain:css.contain,scrollTop:node.scrollTop,scrollLeft:node.scrollLeft,clip:inner});
  }
  const textClip={...clip};
  if(selfClip?.clipsX){textClip.left=Math.max(textClip.left,selfClip.inner.left);textClip.right=Math.min(textClip.right,selfClip.inner.right);}
  if(selfClip?.clipsY){textClip.top=Math.max(textClip.top,selfClip.inner.top);textClip.bottom=Math.min(textClip.bottom,selfClip.inner.bottom);}
  const within=(r,area=clip)=>r.width>0&&r.height>0&&r.left>=area.left-1&&r.top>=area.top-1&&r.right<=area.right+1&&r.bottom<=area.bottom+1;
  const visibleWidth=Math.max(0,Math.min(bounds.right,clip.right)-Math.max(bounds.left,clip.left));
  const visibleHeight=Math.max(0,Math.min(bounds.bottom,clip.bottom)-Math.max(bounds.top,clip.top));
  const textRects=[],walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
  for(let text=walker.nextNode();text;text=walker.nextNode()) {
    if(!text.textContent.trim())continue;
    const range=document.createRange();range.selectNodeContents(text);
    for(const rect of range.getClientRects())if(rect.width>0&&rect.height>0)textRects.push(box(rect));
  }
  const unobscured=textRects.length>0&&textRects.every(r=>{
    const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
    return hit!==null&&(hit===element||element.contains(hit));
  });
  const fullyVisible=within(bounds),textUnclipped=textRects.length>0&&textRects.every(r=>within(r,textClip));
  return {readable:rendered&&fullyVisible&&textUnclipped&&unobscured,rendered,fullyVisible,textUnclipped,unobscured,
    visibleFraction:bounds.width*bounds.height?visibleWidth*visibleHeight/(bounds.width*bounds.height):0,
    bounds,viewport,clip,textClip,ancestors,textRects,focused:element===document.activeElement||element.contains(document.activeElement)};
}
async function readable(locator,label) {
  let measured;
  try {
    await expect.poll(async()=>{measured=await locator.evaluate(measureReadable);return measured.readable;},
      {timeout:5000,message:label+' must be readable inside the current viewport and all clipping containers without test scrolling'}).toBe(true);
  } finally {
    if(measured)report.feedback.push({label,...evidence(label+'-viewport',measured)});
    write();
  }
  return measured;
}
async function beautyFeedback(label,message) {
  const alert=page.getByTestId('beauty-error'),retry=page.getByTestId('beauty-retry');
  await expect(alert).toHaveCount(1);await expect(alert).toHaveAttribute('role','alert');
  await expect(alert).toContainText(message);
  // includeHidden also rejects a duplicate left in the lower detection controls.
  await expect(page.getByRole('alert',{includeHidden:true}).filter({hasText:message})).toHaveCount(1);
  await expect(page.getByTestId('beauty-presets').getByRole('alert',{includeHidden:true})).toHaveCount(1);
  await expect(page.getByRole('region',{name:'人脸检测',exact:true}).getByRole('alert',{includeHidden:true})).toHaveCount(0);
  await expect(retry).toHaveCount(1);await expect(retry).toBeEnabled();
  const feedback={alert:await readable(alert,label+'-alert'),retry:await readable(retry,label+'-retry')};
  // A readable, usable button is the contract; focusing the alert is optional.
  return feedback;
}
const button = name => page.getByRole('button',{name,exact:true}).first();
const undo = () => button('撤销草稿操作');
const redo = () => button('重做草稿操作');
let photoId, projectId, sampleFile, originalRevision, seed;
async function state() {
  return page.evaluate(()=>{
    // Read-only observation: no store action, setter, event or storage mutation.
    const p=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia;
    const e=p?._s.get('editor'),d=e?.active,f=p?._s.get('face-detection');
    if(!d)return null;
    return JSON.parse(JSON.stringify({photoId:d.photo.id,basisId:d.basisId,recipe:d.draft,hash:d.hash,dirty:d.dirty,
      canEdit:e.canEdit,canUndo:e.canUndoDraft,canRedo:e.canRedoDraft,generation:d.generation,
      previewGeneration:d.previewGeneration,previewState:d.previewState,previewError:d.previewError,
      originalPreviewState:d.originalPreviewState,originalPreviewError:d.originalPreviewError,
      originalUrl:d.originalUrl,previewUrl:d.previewUrl,history:d.history,
      rawDraft:localStorage.getItem('tart:draft:'+d.photo.id),
      faces:f?{busy:f.busy,beautifying:f.beautifying,finePreparing:f.finePreparing,error:f.error,errorSource:f.errorSource,
        precision:f.precision,job:f.job,detection:f.detection,selectedIds:f.selectedIds}:null}));
  });
}
async function stable() {
  return until('persisted, rendered draft',async()=>{
    const s=await state();if(!s||s.photoId!==photoId||!s.canEdit)return false;
    assert.equal(s.previewError,'');assert.equal(s.originalPreviewError,'');
    if(s.previewState||s.originalPreviewState||!s.previewUrl||!s.originalUrl)return false;
    if(s.dirty){const saved=JSON.parse(s.rawDraft||'null');if(!saved||saved.draftHash!==s.hash||
      saved.basisRevisionId!==s.basisId||canonical(saved.recipe)!==canonical(s.recipe))return false;}
    return s;
  },180000);
}
function unchangedPart(s) {
  return {photoId:s.photoId,basisId:s.basisId,recipe:s.recipe,hash:s.hash,dirty:s.dirty,
    canUndo:s.canUndo,canRedo:s.canRedo,generation:s.generation,previewGeneration:s.previewGeneration,
    history:s.history,rawDraft:s.rawDraft};
}
async function image() {
  const i=page.getByTestId('result-image-frame').locator('img').first();
  await expect(i).toBeVisible({timeout:180000});
  await until('decoded result image',()=>i.evaluate(x=>x.complete&&x.naturalWidth>0));
}
async function professional() {
  await button('专业工作室').click();await expect(page.locator('.inspector-panel')).toBeVisible();
  const h=page.locator('.inspector-panel').getByRole('button',{name:'人像精修',exact:true});
  if(await h.getAttribute('aria-expanded')!=='true')await h.click();
  await expect(page.getByTestId('beauty-presets')).toBeVisible();
}
async function beautyMode(mode) {
  if(mode==='studio')await professional();
  else {
    await button('轻松创作').click();await expect(page.locator('.editor-page.creative')).toBeVisible();
    await expect(page.locator('.inspector-panel')).toHaveCount(0);
    await page.locator('.creative-tools').getByRole('button',{name:'美颜',exact:true}).click();
    await expect(page.getByTestId('beauty-presets')).toBeVisible();
  }
  await expect(page.getByTestId('beauty-balanced')).toBeEnabled({timeout:180000});await stable();
}
async function done(id) {
  return until('job '+id,async()=>{const j=await read('/jobs/'+id);
    assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},180000);
}
async function importPhoto(name) {
  await page.goto(base+'/');await button('新建项目并导入').click();
  const d=page.getByRole('dialog',{name:'导入照片',exact:true});
  await d.getByLabel('项目名称',{exact:true}).fill(name);await d.locator('input[type=file]').setInputFiles(sampleFile);
  const pending=page.waitForResponse(r=>/\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
  await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());
  const imported=(await response.json()).data;assert.deepEqual(imported.rejected,[]);assert.equal(imported.photoIds.length,1);
  [photoId]=imported.photoIds;projectId=new URL(response.url()).pathname.split('/')[4];
  for(const id of imported.ingestJobIds)await done(id);
  await d.getByRole('button',{name:'完成',exact:true}).click();
  await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await stable();await image();
  const p=await read('/photos/'+photoId);assert.deepEqual([p.width,p.height],[3088,2316]);originalRevision=p.currentRevisionId;
  return {projectId,photoId,originalRevision};
}
const detectionRoute=/\/api\/v1\/photos\/[^/]+\/face-landmarks(?:\/[^/?]+)?(?:\?.*)?$/;
function completeDetection(d) {
  assert.equal(d?.version,'mediapipe-landmarks-v1');assert.equal(d.faces.length,6,'Expected the licensed six-face baseline');
  assert.equal(d.skippedFaces,0,'Baseline must be real and complete');assert.equal(d.truncated,false);
  assert.equal(d.sourceSha256,report.source.sha256);assert.deepEqual([d.width,d.height],[3088,2316]);
  for(const [i,f] of d.faces.entries()){assert.equal(f.id,'face-'+(i+1));assert.equal(f.mesh.length,478);}
}
async function removeInjection() {
  if(injectionHandler){await page.unroute(detectionRoute,injectionHandler);report.lifecycle.push({event:'response-injection-removed',...injectionSpec});}
  injectionHandler=undefined;injectionSpec=undefined;
}
async function installInjection(kind,label) {
  assert.ok(['skipped','truncated'].includes(kind));injectionSpec={kind,label,photoId};
  const spec={...injectionSpec};
  injectionHandler=async route=>{
    let response;
    try {
      response=await route.fetch({timeout:30000});const original=await response.json();
      if(!response.ok()||original.data?.state!=='SUCCEEDED'||original.data.photoId!==spec.photoId){await route.fulfill({response});return;}
      completeDetection(original.data.detection);
      const delivered=structuredClone(original),d=delivered.data.detection;
      d.truncated=kind==='truncated';d.skippedFaces=d.truncated?20-d.faces.length:1;
      assert.ok(d.faces.length>0&&d.faces.length+d.skippedFaces<=20);
      if(d.truncated)assert.equal(d.faces.length+d.skippedFaces,20);
      assert.deepEqual(d.faces,original.data.detection.faces);
      const record={...spec,injected:true,mechanism:'browser response replacement only',method:route.request().method(),
        url:route.request().url(),jobId:original.data.jobId,changedFields:['detection.skippedFaces','detection.truncated'],
        actual:{faces:d.faces.length,skippedFaces:0,truncated:false},delivered:{faces:d.faces.length,skippedFaces:d.skippedFaces,truncated:d.truncated},
        payload:evidence('injected-response-'+(report.injections.length+1),{original,delivered})};
      report.injections.push(record);write();
      await route.fulfill({response,json:delivered});
    } catch(e){routeFailure=e;try{await route.abort('failed');}catch{}}
    finally{if(response)await response.dispose();}
  };
  await page.route(detectionRoute,injectionHandler);
}
async function detect(kind,label) {
  await removeInjection();await professional();
  const section=page.getByRole('region',{name:'人脸检测',exact:true});
  await expect(section.getByLabel('人脸定位方式')).toBeEnabled({timeout:180000});
  await section.getByLabel('人脸定位方式').selectOption('FINE');
  await until('fine detector idle',async()=>{const f=(await state()).faces;return f.precision==='FINE'&&!f.busy;});
  if(kind)await installInjection(kind,label);
  const endpoint='/api/v1/photos/'+photoId+'/face-landmarks';
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='POST',{timeout:180000});
  await section.getByRole('button',{name:'检测人脸',exact:true}).click();
  return acceptedDetection(pending,kind,label);
}
async function acceptedDetection(pending,kind,label,assertIdleDraft) {
  const response=await pending;assert.ok(response.ok());
  const submitted=(await response.json()).data;
  const accepted=await until('accepted fine response',async()=>{
    const s=await state();if(assertIdleDraft)assertIdleDraft(s);
    const f=s.faces;assert.equal(f.error,'');
    return !f.busy&&f.job?.jobId===submitted.jobId&&f.detection&&f;
  },180000);
  const actual=await read('/photos/'+photoId+'/face-landmarks/'+submitted.jobId);completeDetection(actual.detection);
  assert.equal(actual.state,'SUCCEEDED');assert.ok(!report.detections.some(x=>x.jobId===actual.jobId),'Explicit re-detection must create a new job');
  const expected=structuredClone(actual.detection);
  if(kind){expected.skippedFaces=kind==='truncated'?20-expected.faces.length:1;expected.truncated=kind==='truncated';
    assert.ok(report.injections.some(x=>x.jobId===actual.jobId&&x.label===label),'Injection was not exercised');}
  assert.deepEqual(accepted.detection,expected,'Packaged frontend must accept the contract-valid response');
  const result={label,jobId:actual.jobId,injected:Boolean(kind),actual:evidence(label+'-actual-detection',actual),
    accepted:evidence(label+'-browser-detection',accepted.detection)};
  report.detections.push(result);write();return result;
}
async function retryBeautyDetection(label) {
  // Remove only the explicit response fault. The button must submit a new real
  // detection even when the previous completed job already had usable faces.
  await removeInjection();const injectionsBefore=report.injections.length;
  const before=unchangedPart(await stable()),sampleBefore=await sampling(),posts=report.mutations.length;
  const savedBefore=await read('/photos/'+photoId),endpoint='/api/v1/photos/'+photoId+'/face-landmarks';
  const assertIdleDraft=s=>{
    assert.deepEqual(unchangedPart(s),before,'Retry detection must leave draft/history/localStorage unchanged, including while polling');
    assert.equal(s.faces.beautifying,false,'Retry must not run beauty automatically');
  };
  await expect(page.getByTestId('beauty-retry')).toBeEnabled();
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='POST',{timeout:180000});
  await page.getByTestId('beauty-retry').click();
  const detection=await acceptedDetection(pending,null,label+'-retry',assertIdleDraft);
  const afterState=await stable();assertIdleDraft(afterState);
  const after=unchangedPart(afterState),sampleAfter=await sampling();
  assert.notEqual(afterState.faces.errorSource,'beauty');
  await expect(page.getByTestId('beauty-error')).toHaveCount(0);
  await expect(page.getByTestId('beauty-retry')).toHaveCount(0);
  await expect(page.getByRole('alert',{includeHidden:true}).filter({hasText:'存在未完成定位的人脸'})).toHaveCount(0);
  assert.equal(sampleAfter.rasterReads,sampleBefore.rasterReads,'Detection retry must not sample pixels for beauty');
  const writes=report.mutations.slice(posts).map(({method,path})=>({method,path}));
  assert.deepEqual(writes,[{method:'POST',path:endpoint}],'Only the explicit re-detection may submit a mutation');
  const savedAfter=await read('/photos/'+photoId);
  assert.equal(savedAfter.currentRevisionId,savedBefore.currentRevisionId);
  assert.deepEqual(savedAfter.currentRevision.recipe,savedBefore.currentRevision.recipe);
  assert.equal(report.injections.length,injectionsBefore,'Retry must receive the real unmodified result');
  return {detection,evidence:evidence(label+'-retry-unchanged',{before,after,sampleBefore,sampleAfter,writes,
    revisionId:savedAfter.currentRevisionId}),noAutomaticBeauty:true};
}
async function seedHistory() {
  const h=page.locator('.inspector-panel').getByRole('button',{name:'调色',exact:true});
  if(await h.getAttribute('aria-expanded')!=='true')await h.click();
  const recipes=[(await stable()).recipe];assert.equal((await state()).canUndo,false);assert.equal((await state()).canRedo,false);
  for(const value of ['0.2','0.4','0.6']) {
    const input=page.getByRole('spinbutton',{name:'曝光数值',exact:true});await input.fill(value);await input.press('Tab');
    await until('exposure draft '+value,async()=>Number((await state()).recipe.colorNodes[0]?.params.exposureEv)===Number(value));
    recipes.push((await stable()).recipe);
  }
  await undo().click();assert.deepEqual((await stable()).recipe,recipes[2]);
  assert.equal((await state()).canUndo,true);assert.equal((await state()).canRedo,true);
  return recipes;
}
async function replaySeed() {
  // Prove the whole known past/future, including their endpoints, through actual UI actions.
  for(const index of [1,0]){await undo().click();assert.deepEqual((await stable()).recipe,seed[index]);}
  assert.equal((await state()).canUndo,false);
  for(const index of [1,2,3]){await redo().click();assert.deepEqual((await stable()).recipe,seed[index]);}
  assert.equal((await state()).canRedo,false);
  await undo().click();assert.deepEqual((await stable()).recipe,seed[2]);
  assert.equal((await state()).canUndo,true);assert.equal((await state()).canRedo,true);
}
const sampling = () => page.evaluate(()=>({...window.__r47NativeObservation}));
async function rejected(mode,kind) {
  const label=mode+'-'+kind;
  await page.setViewportSize(kind==='skipped'?{width:1440,height:900}:{width:1366,height:768});
  const detection=await detect(kind,label);await beautyMode(mode);
  const before=unchangedPart(await stable()),sampleBefore=await sampling(),posts=report.mutations.length;
  assert.equal(before.recipe.localAdjustments.length,0);assert.ok(before.canUndo&&before.canRedo);
  const savedBefore=await read('/photos/'+photoId),facesBefore=(await state()).faces;
  await page.getByTestId('beauty-balanced').click();
  const result=await until('partial-detection guard message',async()=>{
    const f=(await state()).faces;return !f.beautifying&&!f.finePreparing&&f.error&&f;
  },180000);
  assert.match(result.error,/存在未完成定位的人脸/);assert.match(result.error,/本次未修改照片/);
  assert.equal(result.errorSource,'beauty');
  assert.deepEqual(result.detection,facesBefore.detection,'Refusal must retain the detected face candidates');
  assert.deepEqual(result.selectedIds,facesBefore.selectedIds,'Refusal must retain the reviewed face selection');
  const feedback=await beautyFeedback(label,result.error);
  const after=unchangedPart(await stable()),sampleAfter=await sampling();
  assert.deepEqual(after,before,'Guard must not touch draft, persisted draft or version history');
  assert.deepEqual(sampleAfter,sampleBefore,'Guard must refuse before native Image/canvas sampling');
  assert.deepEqual(report.mutations.slice(posts),[],'Refusal must not submit previews, revisions or other API writes');
  const savedAfter=await read('/photos/'+photoId);
  assert.equal(savedAfter.currentRevisionId,savedBefore.currentRevisionId);
  assert.deepEqual(savedAfter.currentRevision.recipe,savedBefore.currentRevision.recipe);
  await screenshot(label+'-refused');
  const retry=await retryBeautyDetection(label);await replaySeed();
  const resultFile=evidence(label+'-refusal',{before,after,sampleBefore,sampleAfter,
    message:result.error,errorSource:result.errorSource,viewport:page.viewportSize(),feedback,undoRedo:'Exact known past/future replayed; both endpoints verified; returned to exposure 0.4'});
  return {kind,detection,evidence:resultFile,retry,singleReadableAlert:true,refusedBeforeSampling:true,historyReplayPassed:true};
}
async function savePng(label,expectedRecipe) {
  await button('保存版本').click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:180000});
  const p=await read('/photos/'+photoId);assert.notEqual(p.currentRevisionId,originalRevision);
  assert.deepEqual(p.currentRevision.recipe,expectedRecipe);await stable();
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});
  await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/export-batches'&&r.request().method()==='POST');
  await d.getByRole('button',{name:'开始导出',exact:true}).click();const response=await pending;assert.ok(response.ok());
  const batch=(await response.json()).data;assert.equal(batch.items.length,1);
  const item=batch.items[0];assert.equal(item.photoId,photoId);assert.equal(item.revisionId,p.currentRevisionId);
  const job=await done(item.jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact?.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content',{signal:AbortSignal.timeout(60000)});assert.ok(fetched.ok);
  const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(bytes.length,artifact.size);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.equal(bytes.toString('ascii',12,16),'IHDR');
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[3088,2316]);
  const file=path.join(run,label+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});
  await page.getByRole('dialog',{name:'任务中心',exact:true}).getByRole('button',{name:'关闭对话框',exact:true}).click();
  const decoded=spawnSync(python,['-B','-X','utf8','-c',
    'from PIL import Image;import sys,json;im=Image.open(sys.argv[1]);im.load();assert im.size==(3088,2316);assert im.info.get("icc_profile");print(json.dumps({"size":im.size,"mode":im.mode,"icc":True}))',file],
    {cwd:run,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(decoded.status,0,decoded.stderr||String(decoded.error));
  return {file:rel(file),sha256:hash(file),revisionId:p.currentRevisionId,jobId:item.jobId,decoded:JSON.parse(decoded.stdout),recipe:evidence(label+'-recipe',expectedRecipe)};
}
async function recovered(mode) {
  await removeInjection();const injectionsBefore=report.injections.length;
  const detection=await detect(null,mode+'-recovery');await beautyMode(mode);
  const before=await stable(),sampleBefore=await sampling();assert.equal(before.recipe.localAdjustments.length,0);
  await page.getByTestId('beauty-balanced').click();
  await until('complete-detection beauty success',async()=>{const s=await state();assert.equal(s.faces.error,'');
    return !s.faces.beautifying&&!s.faces.finePreparing&&s.recipe.localAdjustments.length===6;},180000);
  const applied=await stable();assert.equal(applied.dirty,true);assert.equal(applied.canRedo,false);
  await expect(page.getByTestId('beauty-balanced')).toHaveAttribute('aria-pressed','true');
  const sampleAfter=await sampling();assert.ok(sampleAfter.images>sampleBefore.images&&sampleAfter.rasterReads>sampleBefore.rasterReads,
    'Positive control must exercise the native sampling observer');
  for(const layer of applied.recipe.localAdjustments){assert.equal(layer.kind,'LOCAL_RETOUCH');
    assert.equal(layer.params.skinRange?.enabled,true);assert.deepEqual(layer.params.sharedProtection,{version:1,enabled:true});}
  assert.equal((await read('/photos/'+photoId)).currentRevisionId,originalRevision,'No automatic save');
  await undo().click();assert.deepEqual((await stable()).recipe,before.recipe);
  await redo().click();assert.deepEqual((await stable()).recipe,applied.recipe);
  assert.equal(report.injections.length,injectionsBefore,'Recovery must have no injected responses');
  await image();await screenshot(mode+'-recovered');
  return {detection,nativeSampling:{before:sampleBefore,after:sampleAfter},undoRedoExact:true,
    png:await savePng(mode+'-beauty',applied.recipe)};
}
write();console.log('R48 feedback + R47 portrait guard run: '+run);
try {
  const samples=json(path.join(root,'verification/r25-samples/manifest.json'));
  const sample=samples.samples.find(s=>s.filename==='group-four.jpg');
  assert.equal(sample?.license,'CC BY 4.0');assert.equal(sample.author,'Abiba Pauline');
  assert.equal(sample.localPath,'verification/r25-samples/group-four.jpg');sampleFile=path.join(root,sample.localPath);
  assert.equal(sample.sha256,'a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c');assert.equal(hash(sampleFile),sample.sha256);
  report.source={file:sample.localPath,sha256:sample.sha256,author:sample.author,license:sample.license,sourceUrl:sample.pageUrl};
  report.models=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(path.join(root,'worker/models',n))]));
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  base='http://127.0.0.1:'+port;report.base=base;await start();
  browserServer=await chromium.launchServer({channel:'msedge',headless:true});
  const browserProcess=browserServer.process();assert.ok(browserProcess,'Headless browser process must be owned');
  serviceHandles.push({role:'headless-browser',child:browserProcess,fd:null});remember();
  browser=await chromium.connect(browserServer.wsEndpoint());
  context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  await context.addInitScript(()=>{
    // Explicit observer instrumentation only: native results and application state are untouched.
    const counts={images:0,rasterReads:0};window.__r47NativeObservation=counts;
    const NativeImage=window.Image;
    window.Image=new Proxy(NativeImage,{construct(target,args,newTarget){counts.images++;return Reflect.construct(target,args,newTarget);}});
    const native=CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData=function(...args){counts.rasterReads++;return Reflect.apply(native,this,args);};
  });
  page=await context.newPage();page.setDefaultTimeout(30000);
  page.on('pageerror',e=>report.pageErrors.push(String(e)));
  page.on('request',r=>{if(['POST','PUT','PATCH','DELETE'].includes(r.method())&&new URL(r.url()).pathname.startsWith('/api/v1/'))
    report.mutations.push({method:r.method(),path:new URL(r.url()).pathname,at:new Date().toISOString()});});
  await check('G01 licensed photo, real complete detection and nonempty undo/redo baseline',async()=>{
    const imported=await importPhoto('R47 人像保护 · 拒绝与恢复');const detection=await detect(null,'baseline');
    seed=await seedHistory();return {imported,detection,seed:evidence('seed-history',seed),undoDepth:2,redoDepth:1};
  });
  await check('G02 Easy: readable single refusal, clipping-aware viewport checks and detection-only retry',async()=>{
    const results=[];for(const kind of ['skipped','truncated'])results.push(await rejected('easy',kind));return results;
  });
  await check('G03 Easy: remove injection, re-detect, beautify, undo/redo, save and export real PNG',()=>recovered('easy'));
  await check('G04 Studio: readable single refusal, clipping-aware viewport checks and detection-only retry',async()=>{
    await removeInjection();const imported=await importPhoto('R47 专业拒绝与恢复 · 独立草稿');
    await professional();seed=await seedHistory();
    const results=[];for(const kind of ['skipped','truncated'])results.push(await rejected('studio',kind));
    return {imported,seed:evidence('studio-seed-history',seed),undoDepth:2,redoDepth:1,results};
  });
  await check('G05 Studio: remove injection on the same photo, re-detect, beautify, undo/redo, save and export real PNG',()=>recovered('studio'));
  assert.equal(report.checks.length,5);assert.deepEqual(report.pageErrors,[]);if(routeFailure)throw routeFailure;
  report.status='passed';
} catch(e) {
  report.status='failed';report.error=e.stack||String(e);console.error(report.error);
  if(page)try{await screenshot('failure');}catch{}
} finally {
  const cleanup=async(label,fn)=>{try{await fn();}catch(e){report.status='failed';(report.cleanupErrors??=[]).push({label,error:String(e)});}};
  await cleanup('remove browser response injection',()=>removeInjection());
  await cleanup('browser context',async()=>{if(context)await context.close();});
  await cleanup('browser connection',async()=>{if(browser)await browser.close();});
  await cleanup('headless browser process',async()=>{if(browserServer)await browserServer.close();});
  await cleanup('owned process tree',()=>stop());
  // Original spawn handles are a last resort only for OUR still-live roots. Never taskkill by name/port.
  for(const h of serviceHandles)await cleanup('owned root '+h.role,async()=>{
    if(h.child.exitCode===null&&h.child.signalCode===null){h.child.kill();await until('owned root exit',()=>h.child.exitCode!==null||h.child.signalCode!==null,10000,true);}
  });
  report.identities=identities;report.protectedUnchanged={};
  for(const [dir,before] of Object.entries(protectedBefore))await cleanup('protected '+dir,async()=>{
    const same=canonical(manifest(path.join(root,dir)))===canonical(before);report.protectedUnchanged[dir]=same;assert.ok(same,dir+' changed');
  });
  await cleanup('build and licensed source unchanged',async()=>{
    assert.equal(hash(jar),report.build.jarSha256);assert.equal(hash(buildReport),report.build.sha256);
    if(sampleFile)assert.equal(hash(sampleFile),report.source.sha256);
  });
  if(interrupted){report.status='failed';report.interrupted=String(interrupted);}
  report.finishedAt=new Date().toISOString();write();
  console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
