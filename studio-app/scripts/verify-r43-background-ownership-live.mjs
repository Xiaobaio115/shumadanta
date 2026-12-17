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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-background-ownership-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-background-ownership-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Background import ownership, interrupted upload response, foreground change, shared draft and restart',
  limits:['One bundled CC0 coffee image and generated background; no hair/portrait/transparent-material quality claim','Import responses are delayed after real server processing; multipart transport rebuilt from exact selected fixture because interception omits file bytes; no fabricated success payload','UI actions with read-only store observation; no visible browser or desktop app'],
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
for(const [file,digest] of Object.entries(build.frontendInputs))assert.equal(hash(path.resolve(root,file)),digest,'Build input: '+file);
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
def family(p):
 try:return [p]+p.children(recursive=True)
 except psutil.NoSuchProcess:return []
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
   for q in family(p):
    try:result[q.pid]=identity(q)
    except psutil.NoSuchProcess:pass
 for pid in request.get('pids',[]):
  try:
   p=psutil.Process(pid)
   if p.ppid()!=request['parent']:raise RuntimeError('Unexpected parent')
   for q in family(p):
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
   for q in family(p):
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
  report.identities=identities;write();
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
async function screenshot(name) {await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});const file=path.join(run,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}

const releases=[];
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function done(id){return until('ingest '+id,async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';});}
async function home(){await page.getByRole('link',{name:'数码蛋挞首页',exact:true}).click();await expect(page.locator('.home-page')).toBeVisible();}
async function openProject(name){await home();await page.locator('.project-row').filter({hasText:name}).click();await library();}
async function importProject(name,fixture){
  if(!await page.locator('.home-page').isVisible())await home();
  await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
  const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill(name);await d.locator('input[type=file]').setInputFiles(fixture);
  const waiting=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
  await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await waiting;assert.ok(response.ok());
  const imported=(await response.json()).data,projectId=new URL(response.url()).pathname.split('/')[4];
  for(const id of imported.ingestJobIds)await done(id);
  await d.getByRole('button',{name:'完成',exact:true}).click();await library();await image();await gridCount(1);
  return {projectId,photoId:imported.photoIds[0],name};
}
async function panel() {
  const button=page.getByRole('button',{name:'手动背景',exact:true});
  if(await button.getAttribute('aria-expanded')!=='true')await button.click();
  await expect(page.getByRole('region',{name:'图片背景',exact:true})).toBeVisible();
}
async function state(){return page.evaluate(()=>{
  const stores=document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s;
  const bg=stores.get('image-background'),editor=stores.get('editor');
  return JSON.parse(JSON.stringify({importing:bg.importing,message:bg.message,recipe:editor.active.draft,
    photoId:editor.active.photo.id,canUndo:editor.canUndoDraft,canRedo:editor.canRedoDraft}));
});}
async function forwardUpload(route,file){
  const request=route.request(),body=request.postDataBuffer()?.toString('utf8')??'';
  const group=body.match(/name="groupName"\r\n\r\n([^\r]*)/),name=body.match(/filename="([^"]+)"/);
  assert.ok(group&&name&&name[1]===path.basename(file));
  const headers={...request.headers()};delete headers['content-type'];delete headers['content-length'];
  return page.request.post(request.url(),{headers,multipart:{files:{name:name[1],mimeType:'image/png',buffer:fs.readFileSync(file)},groupName:group[1]}});
}
async function holdImport(file=path.join(run,'background.png')){
  const ready=deferred(),release=deferred(),finished=deferred();let taken=false,payload;
  releases.push(release.resolve);const pattern='**/api/v1/projects/*/imports';
  const handler=async route=>{
    if(taken||route.request().method()!=='POST'){await route.continue();return;}taken=true;
    try{const response=await forwardUpload(route,file);assert.ok(response.ok(),response.status()+': '+await response.text());payload=(await response.json()).data;
      ready.resolve();await release.promise;await route.fulfill({response});finished.resolve();
    }catch(e){report.routeError=String(e);write();ready.resolve();finished.resolve();await route.abort('failed').catch(()=>{});}
  };
  await page.route(pattern,handler);
  return {ready:ready.promise,get data(){return payload;},async release(){release.resolve();await finished.promise;await page.unroute(pattern,handler);}};
}
async function chooseMode(name){await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();await image();}
async function pickFile(file){await page.getByLabel('导入背景图片',{exact:true}).setInputFiles(file);}
let project,maskOne,maskTwo,initialRecipe,savedRecipe,backgroundPhoto;
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(run,'source.png'),backdrop=path.join(run,'background.png'),otherBackdrop=path.join(run,'other-background.png');
  fs.copyFileSync(path.join(root,'frontend/public/samples/coffee.png'),fixture);
  const made=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image;import sys;Image.new('RGB',(640,480),(40,110,160)).save(sys.argv[1]);Image.new('RGB',(640,480),(160,70,40)).save(sys.argv[2])",backdrop,otherBackdrop],{windowsHide:true,encoding:'utf8'});assert.equal(made.status,0,made.stderr);
  report.inputs=[fixture,backdrop,otherBackdrop].map(file=>({file:rel(file),sha256:hash(file)}));
  await start();browser=await chromium.launch({channel:'msedge',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  await page.goto(base+'/');
  await check('B01 real project and two manual foreground regions',async()=>{
    project=await importProject('背景导入归属验收',fixture);await chooseMode('专业工作室');await panel();
    await page.getByRole('button',{name:'添加背景画笔选区',exact:true}).click();
    await page.getByRole('button',{name:'添加画笔蒙版',exact:true}).click();await panel();
    const options=await page.getByLabel('背景保留区域',{exact:true}).locator('option').evaluateAll(xs=>xs.map(x=>x.value));
    assert.equal(options.length,2);[maskOne,maskTwo]=options;await page.getByLabel('背景保留区域',{exact:true}).selectOption(maskOne);
    initialRecipe=(await state()).recipe;assert.equal(initialRecipe.background.mode,'KEEP');
    return {project,maskOne,maskTwo};
  });
  await check('B02 switching mode abandons delayed auto-apply and keeps imported asset',async()=>{
    const gate=await holdImport();await pickFile(backdrop);await gate.ready;assert.equal(report.routeError,undefined);assert.equal((await state()).importing,true);
    await chooseMode('轻松创作');assert.equal((await state()).importing,false);
    await expect(page.locator('.creative-tools')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);
    await gate.release();await until('pending background settled',async()=>!(await state()).importing);
    assert.deepEqual((await state()).recipe,initialRecipe);backgroundPhoto=gate.data.photoIds[0];
    for(const id of gate.data.ingestJobIds)await done(id);
    assert.equal((await read('/photos/'+backgroundPhoto)).importState,'READY');
    assert.equal((await read('/photos/'+project.photoId+'/revisions')).items.length,1);
    await screenshot('creative-abandoned-upload');return {assetRetained:backgroundPhoto,noAutoSave:true};
  });
  await check('B03 changing foreground source invalidates a pending upload',async()=>{
    await chooseMode('专业工作室');await panel();await page.getByLabel('背景保留区域',{exact:true}).selectOption(maskOne);
    const gate=await holdImport();await pickFile(backdrop);await gate.ready;assert.equal(report.routeError,undefined);
    await page.getByLabel('背景保留区域',{exact:true}).selectOption(maskTwo);
    assert.equal((await state()).importing,false);const before=await state();
    await gate.release();await expect(page.getByLabel('导入背景图片',{exact:true})).toBeEnabled();
    assert.deepEqual((await state()).recipe,before.recipe);assert.equal((await state()).message,before.message);
    for(const id of gate.data.ingestJobIds)await done(id);
    return {background:'KEEP',foreground:maskTwo};
  });
  await check('B04 successful import applies current foreground immediately and undo restores it',async()=>{
    const before=(await state()).recipe;
    await pickFile(backdrop);await until('image background applied',async()=>{const s=await state();return !s.importing&&s.recipe.background.mode==='IMAGE';});
    const applied=(await state()).recipe;assert.equal(applied.background.foregroundMaskId,maskTwo);
    assert.equal((await read('/photos/'+project.photoId+'/revisions')).items.length,1);
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();assert.deepEqual((await state()).recipe,before);
    await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();assert.deepEqual((await state()).recipe,applied);
    await page.getByLabel('背景水平焦点',{exact:true}).fill('0.8');
    assert.equal((await state()).recipe.background.positionX,.8);await image();await screenshot('professional-imported-background');
    return {foreground:maskTwo,positionX:.8,historyBeforeSave:1};
  });
  await check('B05 reselecting the current background cancels an older upload even without a draft change',async()=>{
    const selected=page.locator('.background-source-grid button[aria-pressed="true"]').first();
    await selected.click();const before=(await state()).recipe;
    assert.equal(before.background.positionX,.5);assert.equal(before.background.positionY,.5);
    const gate=await holdImport(otherBackdrop);await pickFile(otherBackdrop);await gate.ready;
    assert.equal(report.routeError,undefined);assert.equal((await state()).importing,true);
    await selected.click();assert.equal((await state()).importing,false);
    const feedback=(await state()).message;assert.deepEqual((await state()).recipe,before);
    await gate.release();for(const id of gate.data.ingestJobIds)await done(id);
    assert.deepEqual((await state()).recipe,before);assert.equal((await state()).message,feedback);
    assert.equal((await read('/photos/'+project.photoId+'/revisions')).items.length,1);
    await page.getByLabel('背景水平焦点',{exact:true}).fill('0.8');
    return {reselectedBlob:before.background.backgroundBlobId,discardedImportedPhoto:gate.data.photoIds[0],historyBeforeSave:1};
  });
  await check('B06 shared draft survives mode switch, explicit save and service restart',async()=>{ 
    const before=(await state()).recipe;await chooseMode('轻松创作');assert.deepEqual((await state()).recipe,before);
    await chooseMode('专业工作室');await panel();assert.deepEqual((await state()).recipe,before);
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:90000});
    savedRecipe=(await read('/photos/'+project.photoId)).currentRevision.recipe;assert.deepEqual(savedRecipe,before);
    await page.goto('about:blank');await stop();await start();await page.goto(base+'/');await openProject(project.name);await image();await panel();
    assert.deepEqual((await state()).recipe,savedRecipe);assert.equal((await read('/photos/'+project.photoId+'/revisions')).items.length,2);
    assert.equal((await read('/photos/'+backgroundPhoto)).importState,'READY');
    await screenshot('background-restarted');return {historyAfterSave:2,background:savedRecipe.background,assetRetained:true};
  });
  assert.deepEqual(report.pageErrors,[]);assert.equal(report.routeError,undefined);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  for (const release of releases) release();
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
