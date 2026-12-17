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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-culling-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-culling-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Real licensed portraits: culling eye hints, manual decisions, explicit reanalysis and restart',
  limits:['Three earlier development portraits plus three post-pilot regression portraits; no independent post-fix accuracy claim','Headless browser; no desktop packaging','No full A15/accessibility certification'],
  build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],landmarkCreates:[],records:[]};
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
const cullDialog = () => page.getByRole('dialog',{name:'辅助选片',exact:true});
const compare = () => page.getByRole('dialog',{name:'原始代理比对',exact:true});
const panel = id => compare().locator('.culling-face-review[data-photo-id="'+id+'"]');
async function closeCompare() {await compare().getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(compare()).toHaveCount(0);}
async function openCompare(photo) {
  await cullDialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'查看原始代理 '+photo.displayName,exact:true}).click();
  await expect(compare()).toBeVisible();await compare().getByLabel('比对参考照片').selectOption('');
}
async function inspect(photo,mode,refresh=false) {
  await panel(photo.id).getByRole('button',{name:refresh?'重新检查':'检查人脸',exact:true}).click();
  await expect(panel(photo.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible({timeout:180000});
  await expect(panel(photo.id).locator('svg')).toBeVisible();
  if(mode==='studio') {await panel(photo.id).getByText('查看测量参考',{exact:true}).click();await expect(panel(photo.id).getByTestId('face-review-measurements')).toBeVisible();}
  else {await expect(panel(photo.id).getByTestId('face-review-measurements')).toHaveCount(0);await expect(panel(photo.id).getByText('看看眼睛状态',{exact:true})).toBeVisible();}
  const job=await read('/photos/'+photo.id+'/face-landmarks');assert.equal(job.state,'SUCCEEDED');assert.ok(job.detection.faces.length>0);
  const record={name:photo.displayName,mode,jobId:job.jobId,sourceSha256:job.detection.sourceSha256,faces:job.detection.faces.length,
    expressions:job.detection.faces.map(f=>f.expression),skipped:job.detection.skippedFaces,truncated:job.detection.truncated,text:await panel(photo.id).innerText()};
  report.records.push(record);write();return job;
}
async function drafts() {return page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([key])=>key.startsWith('tart:draft:'))));}

write();console.log('R43 culling run: '+run);
try {
  const manifestFile=path.join(root,'verification/r25-samples/manifest.json');
  const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const names=['closed-eyes-hat.jpg','closed-eyes-color.jpg','group-four.jpg'];
  const samples=names.map(name=>manifest.samples.find(s=>s.filename===name&&s.status==='downloaded'));
  assert.ok(samples.every(Boolean));
  for(const s of samples) {assert.equal(s.localPath,'verification/r25-samples/'+s.filename);assert.equal(hash(path.join(root,s.localPath)),s.sha256);}
  const pilot=JSON.parse(fs.readFileSync(path.join(root,'.run/r43-culling-holdout-dcc052f7-a858-4232-af42-9d507ada6634/labels.frozen.json'),'utf8'));
  for(const name of ['obama-open.jpg','john-wall.jpg','andy.jpg']) {
    const source=pilot.sources.find(s=>s.file===name);assert.ok(source);assert.equal(hash(path.join(root,source.localPath)),source.sha256);
    samples.push({...source,filename:name,sourceUrl:source.pageUrl});
  }
  report.sources=samples.map(s=>({file:s.localPath,sha256:s.sha256,license:s.license,sourceUrl:s.sourceUrl}));
  report.modelHashes=Object.fromEntries(['face_landmarker.task','face_detection_yunet_2023mar.onnx'].map(n=>[n,hash(path.join(root,'worker/models',n))]));
  report.labels={file:'scripts/verify-r43-culling-labels.mjs',sha256:hash(path.join(root,'scripts/verify-r43-culling-labels.mjs')),kind:'Previous frozen development labels; no independent human adjudication'};
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const firstNonce=await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  page.on('request',r=>{if(r.method()==='POST'&&/\/face-landmarks$/.test(new URL(r.url()).pathname))report.landmarkCreates.push({path:new URL(r.url()).pathname,at:new Date().toISOString()});});
  let projectId,photos,culling,initialDrafts;const jobs={};
  await check('UI import licensed portraits; analysis keeps manual decisions',async()=>{
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog');
    await d.getByLabel('项目名称',{exact:true}).fill('R43 实拍选片验收');await d.locator('input[type="file"]').setInputFiles(samples.map(s=>path.join(root,s.localPath)));
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const result=(await response.json()).data;assert.deepEqual(result.rejected,[]);assert.equal(result.photoIds.length,samples.length);projectId=new URL(response.url()).pathname.split('/')[4];
    for(const id of result.ingestJobIds)await until('ingest',async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state),JSON.stringify(j));return j.state==='SUCCEEDED';},180000);
    photos=(await read('/projects/'+projectId+'/photos')).items;await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photos[0].id);
    await expect(page.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});
    await page.getByLabel('曝光数值',{exact:true}).fill('0.3');await page.getByLabel('曝光数值',{exact:true}).press('Tab');await until('shared draft',async()=>JSON.stringify(await drafts()).includes('exposure'));initialDrafts=await drafts();
    await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'辅助选片',exact:true}).click();await expect(cullDialog()).toBeVisible();
    const created=page.waitForResponse(r=>r.url().endsWith('/culling-runs')&&r.request().method()==='POST');await cullDialog().getByRole('button',{name:'开始分析',exact:true}).click();culling=(await(await created).json()).data;
    culling=await until('culling analysis',async()=>{const c=await read('/culling-runs/'+culling.id);assert.ok(!['FAILED','PARTIAL','CANCELLED'].includes(c.state),JSON.stringify(c));return c.state==='SUCCEEDED'&&c;},180000);
    assert.equal(culling.items.length,samples.length);assert.ok(culling.items.every(i=>i.decision==='UNREVIEWED'));for(const p of photos)await expect(cullDialog().getByTestId('culling-photo-'+p.id)).toBeVisible();
    return {projectId,runId:culling.id,photos:samples.length,decisions:'UNREVIEWED'};
  });
  await check('two weak-signal portraits produce narrowing cues, not closed-eye classifications',async()=>{
    for(const name of names.slice(0,2)) {
      const photo=photos.find(p=>p.displayName===name);await openCompare(photo);jobs[photo.id]=await inspect(photo,'studio');
      await expect(panel(photo.id).getByTestId('face-expression-review').getByText(/双眼开合偏小，请放大复核/)).toHaveCount(photo.displayName==='closed-eyes-hat.jpg'?2:1);
      await expect(panel(photo.id).getByTestId('face-expression-review').getByText(/疑似闭眼，请复核/)).toHaveCount(photo.displayName==='closed-eyes-hat.jpg'?0:1);
      const sample=samples.find(s=>s.filename===name);assert.equal(jobs[photo.id].detection.sourceSha256,sample.sha256);
      await screenshot('studio-'+name.replace('.jpg',''));await closeCompare();
      assert.ok((await read('/culling-runs/'+culling.id)).items.every(i=>i.decision==='UNREVIEWED'));
    }
    return {photos:2,narrowingReviewHints:3,strongClosureHints:1,automaticDecisionChanges:0};
  });
  await check('new regression portraits separate smiling open eyes from strong closure',async()=>{
    const observed=[];
    for(const name of ['obama-open.jpg','john-wall.jpg']) {
      const photo=photos.find(p=>p.displayName===name);await openCompare(photo);jobs[photo.id]=await inspect(photo,'studio');
      const details=panel(photo.id).getByTestId('face-expression-review');
      const narrow=name==='obama-open.jpg';
      await expect(details.getByText(/双眼开合偏小，请放大复核/)).toHaveCount(narrow?2:0);
      await expect(details.getByText(/疑似闭眼，请复核/)).toHaveCount(narrow?0:2);
      observed.push({file:name,narrowing:narrow?2:0,strongClosure:narrow?0:2});
      await screenshot(narrow?'studio-smiling-open':'studio-strong-closure');await closeCompare();
    }
    assert.ok((await read('/culling-runs/'+culling.id)).items.every(i=>i.decision==='UNREVIEWED'));
    assert.deepEqual(await drafts(),initialDrafts);return {observed,automaticDecisionChanges:0,draftUnchanged:true};
  });
  await check('tilted profile withholds decisive eye signals while preserving model scores',async()=>{
    const photo=photos.find(p=>p.displayName==='andy.jpg');await openCompare(photo);jobs[photo.id]=await inspect(photo,'studio');
    const details=panel(photo.id).getByTestId('face-expression-review');
    await expect(details.getByText(/信号不确定，请复核/)).toHaveCount(2);
    await expect(details.getByText(/疑似闭眼，请复核/)).toHaveCount(0);
    await expect(details.getByText('嘴部信号不可靠，请放大复核',{exact:true})).toBeVisible();
    assert.ok(jobs[photo.id].detection.faces[0].expression.scores.eyeBlinkLeft>=.55);
    await screenshot('studio-tilted-profile');await closeCompare();
    assert.ok((await read('/culling-runs/'+culling.id)).items.every(i=>i.decision==='UNREVIEWED'));
    assert.deepEqual(await drafts(),initialDrafts);
    return {uncertainEyes:2,strongClosureHints:0,automaticDecisionChanges:0,draftUnchanged:true,
      limitation:'The visible closed eye remains a quality miss; the pose gate withholds rather than confirming closure.'};
  });
  await check('multi-person selection shows uncertainty without claiming eyes are open',async()=>{
    const photo=photos.find(p=>p.displayName==='group-four.jpg');await openCompare(photo);jobs[photo.id]=await inspect(photo,'studio');assert.ok(jobs[photo.id].detection.faces.length>1);
    const select=panel(photo.id).getByLabel('查看哪张人脸');await expect(select).toBeVisible();
    const results=[];for(let i=0;i<jobs[photo.id].detection.faces.length;i++) {await select.selectOption(String(i));results.push(await panel(photo.id).getByTestId('face-expression-review').innerText());}
    assert.ok(results.some(t=>t.includes('未见明显闭眼信号，需看原图')));assert.ok(results.some(t=>/不确定|不可靠/.test(t)));
    assert.ok(results.every(t=>!t.includes('确认睁眼')));await screenshot('studio-multi-person');await closeCompare();return {faces:results.length,hints:results};
  });
  await check('manual keep overrides narrowing cue; explicit reanalysis preserves choice and draft',async()=>{
    const photo=photos.find(p=>p.displayName==='closed-eyes-hat.jpg'),tile=cullDialog().getByTestId('culling-photo-'+photo.id);
    await tile.getByRole('button',{name:'保留',exact:true}).click();await until('manual keep',async()=>(await read('/culling-runs/'+culling.id)).items.find(i=>i.photoId===photo.id).decision==='KEEP');
    await openCompare(photo);await inspect(photo,'studio');const before=await read('/photos/'+photo.id+'/face-landmarks');const after=await inspect(photo,'studio',true);assert.notEqual(after.jobId,before.jobId);assert.deepEqual(after.detection.faces.map(f=>f.expression),before.detection.faces.map(f=>f.expression));jobs[photo.id]=after;
    await closeCompare();assert.equal((await read('/culling-runs/'+culling.id)).items.find(i=>i.photoId===photo.id).decision,'KEEP');assert.deepEqual(await drafts(),initialDrafts);
    culling=await read('/culling-runs/'+culling.id);return {beforeJob:before.jobId,afterJob:after.jobId,manualKeepPreserved:true,draftUnchanged:true};
  });
  await check('restart reuses persistent landmarks and creative mode hides measurements',async()=>{
    await cullDialog().getByRole('button',{name:'关闭对话框',exact:true}).click();await stop();const nonce=await start();assert.notEqual(nonce,firstNonce);
    assert.deepEqual(await read('/culling-runs/'+culling.id),culling);for(const [id,job]of Object.entries(jobs)){const after=await read('/photos/'+id+'/face-landmarks');assert.equal(after.jobId,job.jobId);assert.deepEqual(after.detection,job.detection);}
    await page.reload();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'辅助选片',exact:true}).click();await expect(cullDialog()).toBeVisible();await cullDialog().getByLabel('选片历史').selectOption(culling.id);
    const photo=photos.find(p=>p.displayName==='closed-eyes-hat.jpg');await expect(cullDialog().getByTestId('culling-photo-'+photo.id)).toBeVisible();await openCompare(photo);const creates=report.landmarkCreates.length;const reused=await inspect(photo,'creative');assert.equal(reused.jobId,jobs[photo.id].jobId);assert.equal(report.landmarkCreates.length,creates);await expect(panel(photo.id).getByTestId('face-expression-review').getByText(/双眼开合偏小，请放大复核/)).toHaveCount(2);await screenshot('creative-restart-review');await closeCompare();
    const tilted=photos.find(p=>p.displayName==='andy.jpg');await openCompare(tilted);
    const previousCreates=report.landmarkCreates.length;const tiltedReused=await inspect(tilted,'creative');
    assert.equal(tiltedReused.jobId,jobs[tilted.id].jobId);assert.equal(report.landmarkCreates.length,previousCreates);
    await expect(panel(tilted.id).getByTestId('face-expression-review').getByText(/信号不确定，请复核/)).toHaveCount(2);
    await screenshot('creative-tilted-profile');await closeCompare();
    await expect(cullDialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'保留',exact:true})).toHaveAttribute('aria-pressed','true');assert.deepEqual(await drafts(),initialDrafts);
    return {persistentLandmarkJobs:Object.keys(jobs).length,noNewInferenceOnRead:true,creativeHidesMeasurements:true,manualKeepPreserved:true,tabReloaded:true};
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
