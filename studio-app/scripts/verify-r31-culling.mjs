import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Sequential production UI -> CPU worker -> saved revision -> lossless export.
// No desktop app, visible browser, network image upload or production user data.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');

const legacyOnly = process.argv.includes('--legacy-only');
const reportName = legacyOnly ? 'r31-culling-regression.json' : 'r31-culling-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r31-culling-' + Date.now());
const evidenceDir = path.join(root, 'verification/r31-culling');
fs.mkdirSync(runDir, {recursive:true});
fs.mkdirSync(evidenceDir, {recursive:true});
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fingerprint(directory) {
  const result = {};
  if (!fs.existsSync(directory)) return result;
  function walk(folder) {
    for (const item of fs.readdirSync(folder, {withFileTypes:true})) {
      const file = path.join(folder,item.name);
      if(item.isDirectory()) walk(file);
      else if(item.isFile()) result[path.relative(directory,file).replaceAll('\\','/')] = hash(file);
    }
  }
  walk(directory); return result;
}
const relative = file => path.relative(root,file).replaceAll('\\','/');
const userDataBefore = fingerprint(path.join(root,'data'));
const report = {startedAt:new Date().toISOString(), status:'running', runDirectory:relative(runDir),
  scope:'Real CPU face review on two independent RAW portraits and one landscape. Blendshape signals with geometric uncertainty; no calibrated closed-eye/emotion claim.',
  checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[], injectedFailures:[], landmarkCreates:[]};
let launcher, browser, page, logFd, nonce, projectId, run;
let injected503 = false;
const writeReport = () => fs.writeFileSync(path.join(root,'verification',reportName),JSON.stringify(report,null,2)+'\n');
async function api(route, method='GET', body) {
  const response = await fetch(base+'/api/v1'+route,{method,
    headers:{...(nonce?{'X-Studio-Nonce':nonce}:{}),...(body?{'Content-Type':'application/json','Idempotency-Key':randomUUID()}: {})},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
  const json=await response.json();assert.ok(response.ok,route+': '+response.status+' '+JSON.stringify(json));return json.data;
}
async function until(fn,timeout=120000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {
    if(launcher && launcher.exitCode!==null) throw new Error('Isolated service stopped; see launcher.log');
    const value=await fn(); if(value) return value; await delay(200);
  }
  throw new Error('Condition timed out');
}
async function portFree() {
  await new Promise((resolve,reject)=>{
    const server=net.createServer();server.once('error',()=>reject(new Error('Port 8080 occupied; existing service preserved')));
    server.listen(8080,'127.0.0.1',()=>server.close(resolve));
  });
}
async function start() {
  await portFree();
  const env={...process.env,STUDIO_DATA_DIR:path.join(runDir,'data'),STUDIO_WORKER_MEMORY_MB:'2048',OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'};
  for(const key of ['STUDIO_MAX_PIXELS','STUDIO_MAX_FILE_MB','STUDIO_JOB_TIMEOUT_SECONDS']) delete env[key];
  launcher=spawn(process.execPath,[path.join(root,'scripts/start.mjs')],{cwd:root,windowsHide:true,stdio:['ignore',logFd,logFd],env});
  await until(async()=>{try{return(await api('/system/health')).workerOnline;}catch(error){if(['ECONNREFUSED','ECONNRESET','EPIPE','UND_ERR_SOCKET'].includes(error.cause?.code))return false;throw error;}},90000);
  ({nonce}=await api('/system/bootstrap'));
}
async function stop() {
  if(launcher && launcher.exitCode===null) {
    const ended=spawnSync('taskkill',['/PID',String(launcher.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:10000});
    assert.equal(ended.status,0,'Failed to stop owned service tree');
  }
  launcher=undefined;
  await until(async()=>{try{await portFree();return true;}catch{return false;}},20000);
}
async function loaded() {
  await expect(page.locator('.result-pane img')).toBeVisible({timeout:60000});
  await expect.poll(()=>page.locator('.result-pane img').evaluate(i=>i.complete&&i.naturalWidth>1),{timeout:60000}).toBe(true);
}
async function check(name,fn) {
  console.log('检查 · '+name);const startTime=Date.now();
  try {const details=await fn();report.checks.push({name,passed:true,elapsedMs:Date.now()-startTime,details});}
  catch(error){report.checks.push({name,passed:false,error:String(error)});throw error;}
  finally{writeReport();}
}
const dialog=()=>page.getByRole('dialog',{name:'辅助选片',exact:true});
const compare=()=>page.getByRole('dialog',{name:'原始代理比对',exact:true});
const panel=id=>compare().locator('.culling-face-review[data-photo-id="'+id+'"]');
async function closeCompare(){await compare().getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(compare()).toHaveCount(0);}
async function openCompare(photo) {
  await dialog().getByTestId('culling-photo-'+photo.id).getByRole('button',{name:'查看原始代理 '+photo.displayName,exact:true}).click();
  await expect(compare()).toBeVisible();
  await compare().getByLabel('比对参考照片').selectOption('');
}
async function openCulling() {
  await page.getByRole('button',{name:'辅助选片',exact:true}).first().click();
  await expect(dialog()).toBeVisible();
  if(run) {await dialog().getByLabel('选片历史').selectOption(run.id);await expect(dialog().getByTestId('culling-photo-'+run.items[0].photoId)).toBeVisible();}
}
async function draftSnapshot() {
  return page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([key])=>key.startsWith('tart:draft:'))));
}
async function inspect(photo,mode) {
  await panel(photo.id).getByRole('button',{name:'检查人脸',exact:true}).click();
  await expect(panel(photo.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible({timeout:360000});
  await expect(panel(photo.id).locator('svg')).toBeVisible();
  if(mode==='studio') {await panel(photo.id).getByText('查看测量参考',{exact:true}).click();await expect(panel(photo.id).getByTestId('face-review-measurements')).toBeVisible();}
  else {await expect(panel(photo.id).getByTestId('face-review-measurements')).toHaveCount(0);await expect(panel(photo.id).getByText('看看眼睛状态',{exact:true})).toBeVisible();}
  const job=await api('/photos/'+photo.id+'/face-landmarks');assert.equal(job.state,'SUCCEEDED');assert.ok(job.detection.faces.length>0);
  await expect(panel(photo.id).getByTestId('face-expression-review')).toBeVisible();
  assert.ok(job.detection.faces.every(f=>f.expression?.version==='mediapipe-expression-v1'));
  const item=run.items.find(i=>i.photoId===photo.id);assert.equal(job.detection.sourceSha256,item.analysis.sourceSha256);
  const record={name:photo.displayName,mode,jobId:job.jobId,sourceSha256:job.detection.sourceSha256,
    expressions:job.detection.faces.map(f=>f.expression),faces:job.detection.faces.length,skipped:job.detection.skippedFaces,truncated:job.detection.truncated,text:await panel(photo.id).innerText()};
  report.records.push(record);return record;
}

try {
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'verification/r23-samples/manifest.json'),'utf8'));
  const fixtures=['summer-hat.arw','golden-hour.arw','nikon-d90.nef'].map(name=>manifest.samples.find(s=>s.filename===name&&s.status==='downloaded'));
  const jpegManifest=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8'));
  fixtures.push(...['closed-eyes-hat.jpg','group-four.jpg'].map(name=>jpegManifest.samples.find(s=>s.filename===name&&s.status==='downloaded')));
  assert.ok(fixtures.every(Boolean));
  for(const sample of fixtures) assert.equal(hash(path.join(root,sample.localPath)),sample.sha256);
  report.sources=fixtures.map(s=>({id:s.id,filename:s.filename,license:s.license,sourceUrl:s.sourceUrl,sha256:s.sha256}));
  report.independentPortraitSources=2;report.independentLandscapeSources=1;report.resourceOverrides={STUDIO_WORKER_MEMORY_MB:2048};
  report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),
    ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([key])=>key.endsWith('.py')).map(([key,value])=>['worker/studio_worker/'+key,value])),
    ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/models'))).map(([key,value])=>['worker/models/'+key,value]))};
  logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();
  browser=await chromium.launch({channel:'msedge',headless:true});
  page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
  page.on('pageerror',error=>report.pageErrors.push(error.message));
  page.on('response',response=>{
    const url=response.url(), method=response.request().method(),status=response.status();
    if(method==='POST'&&url.endsWith('/face-landmarks'))report.landmarkCreates.push({url,status});
    if(status>=400){const event={url,status,method};
      if(status===404&&method==='GET'&&/\/photos\/[^/]+\/face-landmarks$/.test(new URL(url).pathname))return;
      if(injected503&&status===503)report.injectedFailures.push(event);else report.unexpectedHttpErrors.push(event);
    }
  });
  if (legacyOnly) {
    report.scope = 'Existing culling grouping, decisions, comparison, restart, handoff, export and failure recovery regression on the R31 production JAR.';
    delete report.independentPortraitSources;delete report.independentLandscapeSources;delete report.sources;
    const {verifyCulling}=await import('./verify-culling.mjs');
    await verifyCulling({page,check,api,until,loaded,runDir,report,expect,
      closeDialog:async()=>{await page.getByRole('dialog').last().getByRole('button',{name:'关闭对话框',exact:true}).click();},
      restart:async()=>{await stop();await start();}});
  } else {
  let photos,summer,golden,landscape,initialPhotoState,initialDrafts,initialDecisions;
  await check('真实界面导入3份RAW与2份JPEG并完成本机选片统计',async()=>{
    await page.goto(base+'/',{waitUntil:'networkidle'});
    await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R31 人脸选片复核验收');
    await page.locator('input[type=file]').setInputFiles(fixtures.map(s=>path.join(root,s.localPath)));
    await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});
    projectId=(await api('/projects')).items[0].id;
    photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===fixtures.length&&p.every(x=>x.importState==='READY')&&p;});
    [summer,golden,landscape]=fixtures.map(s=>photos.find(p=>p.displayName===s.filename));
    await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.goto(base+'/#/studio/'+projectId+'?photoId='+summer.id,{waitUntil:'networkidle'});await loaded();
    await page.getByLabel('曝光数值').fill('0.3');await page.getByLabel('曝光数值').press('Tab');
    await expect.poll(async()=>JSON.stringify(await draftSnapshot())).toContain('exposure');
    await page.getByRole('button',{name:'全选',exact:true}).click();await openCulling();
    const response=page.waitForResponse(r=>r.url().endsWith('/culling-runs')&&r.request().method()==='POST');
    await dialog().getByRole('button',{name:'开始分析',exact:true}).click();run=(await(await response).json()).data;
    run=await until(async()=>{const value=await api('/culling-runs/'+run.id);return value.state==='SUCCEEDED'&&value;},360000);
    for(const p of photos)await expect(dialog().getByTestId('culling-photo-'+p.id)).toBeVisible({timeout:30000});
    await dialog().getByTestId('culling-photo-'+summer.id).getByRole('button',{name:'保留',exact:true}).click();
    await until(async()=>{run=await api('/culling-runs/'+run.id);return run.items.find(i=>i.photoId===summer.id).decision==='KEEP';});
    initialPhotoState=await Promise.all(photos.map(p=>api('/photos/'+p.id)));
    initialDrafts=await draftSnapshot();initialDecisions=structuredClone(run);
    return{projectId,runId:run.id,completed:run.completed,manualKeep:summer.id};
  });
  await check('专业模式：两张真人RAW检查、并排比对、串行检查及测量参考',async()=>{
    await openCompare(summer);await compare().getByLabel('比对参考照片').selectOption(golden.id);
    const pending=inspect(summer,'studio');
    await expect(panel(summer.id).getByRole('button',{name:'停止等待'})).toBeVisible();
    await expect(panel(golden.id).getByRole('button',{name:'检查人脸',exact:true})).toBeDisabled();await pending;
    await inspect(golden,'studio');
    await page.screenshot({path:path.join(evidenceDir,'studio-pair.png')});
    await closeCompare();return{portraitCount:2,creates:report.landmarkCreates.length};
  });
  await check('无脸照片明确空结果、不生成错误眼部提示',async()=>{
    await openCompare(landscape);await panel(landscape.id).getByRole('button',{name:'检查人脸',exact:true}).click();
    await expect(panel(landscape.id).getByText('未定位到可检查的人脸；这不表示照片质量差。',{exact:true})).toBeVisible({timeout:360000});
    await expect(panel(landscape.id).locator('svg')).toHaveCount(0);
    const job=await api('/photos/'+landscape.id+'/face-landmarks');assert.equal(job.state,'SUCCEEDED');assert.equal(job.detection.faces.length,0);
    await closeCompare();return{jobId:job.jobId,faces:0};
  });
  await check('闭眼实拍、多人人脸和遮挡显示可复核信号，显式重查创建新分析',async()=>{
    for(const name of ['closed-eyes-hat.jpg','group-four.jpg']) {
      const photo=photos.find(p=>p.displayName===name);await openCompare(photo);await inspect(photo,'studio');
      if(name==='group-four.jpg') {await expect(panel(photo.id).getByLabel('查看哪张人脸')).toBeVisible();await panel(photo.id).getByLabel('查看哪张人脸').selectOption('2');}
      await page.screenshot({path:path.join(evidenceDir,name.replace('.jpg','-review.png'))});await closeCompare();
    }
    await openCompare(summer);await inspect(summer,'studio');
    const before=await api('/photos/'+summer.id+'/face-landmarks');
    await panel(summer.id).getByRole('button',{name:'重新检查',exact:true}).click();
    await expect(panel(summer.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible({timeout:360000});
    const after=await api('/photos/'+summer.id+'/face-landmarks');assert.notEqual(after.jobId,before.jobId);
    assert.deepEqual(after.detection.faces.map(f=>f.expression),before.detection.faces.map(f=>f.expression));
    await closeCompare();return{refreshedFrom:before.jobId,refreshedTo:after.jobId,coefficientsReproduced:true};
  });
  const createsAfterReal=report.landmarkCreates.length;assert.equal(createsAfterReal,6);
  await check('停止等待、切换照片与迟到读取隔离（只延迟已有HTTP结果）',async()=>{
    let release;let readStarted=false;const route=base+'/api/v1/photos/'+summer.id+'/face-landmarks';
    const job=await api('/photos/'+summer.id+'/face-landmarks');
    await page.route(route,async intercepted=>{readStarted=true;await new Promise(resolve=>release=resolve);await intercepted.fulfill({json:{data:job}}).catch(()=>{});});
    await openCompare(summer);await panel(summer.id).getByRole('button',{name:'检查人脸',exact:true}).click();await until(()=>readStarted);
    await panel(summer.id).getByRole('button',{name:'停止等待',exact:true}).click();release();await page.unroute(route);
    await expect(panel(summer.id).getByText(/已停止等待/)).toBeVisible();await expect(panel(summer.id).locator('svg')).toHaveCount(0);
    await panel(summer.id).getByRole('button',{name:'重试人脸检查',exact:true}).click();
    await expect(panel(summer.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible();await closeCompare();
    readStarted=false;
    await page.route(route,async intercepted=>{readStarted=true;await new Promise(resolve=>release=resolve);await intercepted.fulfill({json:{data:job}}).catch(()=>{});});
    await openCompare(summer);await panel(summer.id).getByRole('button',{name:'检查人脸',exact:true}).click();await until(()=>readStarted);
    await compare().getByLabel('比对当前照片').selectOption(golden.id);
    await expect(panel(golden.id).getByRole('button',{name:'检查人脸',exact:true})).toBeEnabled();release();await page.unroute(route);
    await inspect(golden,'studio');await closeCompare();
    assert.equal(report.landmarkCreates.length,createsAfterReal);return{sharedJobNotCancelled:true,lateResultNotApplied:true,newJobs:0};
  });
  await check('读取失败显示错误、重试恢复真实结果',async()=>{
    const route=base+'/api/v1/photos/'+summer.id+'/face-landmarks';injected503=true;
    await page.route(route,r=>r.fulfill({status:503,json:{error:{code:'TEST_UNAVAILABLE',message:'验收注入：读取暂不可用'}}}));
    await openCompare(summer);await panel(summer.id).getByRole('button',{name:'检查人脸',exact:true}).click();
    await expect(panel(summer.id).getByRole('alert')).toBeVisible();await expect(panel(summer.id).locator('svg')).toHaveCount(0);
    await page.unroute(route);injected503=false;
    await panel(summer.id).getByRole('button',{name:'重试人脸检查',exact:true}).click();
    await expect(panel(summer.id).getByText('检查完成，请结合原图复核。',{exact:true})).toBeVisible({timeout:360000});
    await closeCompare();assert.equal(report.landmarkCreates.length,createsAfterReal);return{expectedInjectedFailures:report.injectedFailures.length,newJobs:0};
  });
  const createsBeforeRestart=report.landmarkCreates.length;
  await check('服务重启后复用持久定位、轻松模式隐藏测量数值',async()=>{
    await stop();await start();
    await page.goto(base+'/#/creative/'+projectId+'?photoId='+summer.id,{waitUntil:'networkidle'});await page.reload({waitUntil:'networkidle'});await loaded();
    await openCulling();await openCompare(summer);await inspect(summer,'creative');
    await page.screenshot({path:path.join(evidenceDir,'creative-single.png')});
    await compare().getByLabel('比对当前照片').selectOption(golden.id);await inspect(golden,'creative');
    await expect(compare().getByTestId('face-review-measurements')).toHaveCount(0);
    assert.equal(report.landmarkCreates.length,createsBeforeRestart);return{reuseAfterRestart:true,newJobs:0};
  });
  await check('桌面窄窗口保留可见照片、人脸区域及关闭操作',async()=>{
    await page.setViewportSize({width:1024,height:720});
    const bounds=await compare().boundingBox();assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=1025&&bounds.y+bounds.height<=721);
    const canvas=await compare().locator('.compare-image-scroll').boundingBox();assert.ok(canvas.width>300&&canvas.height>100,JSON.stringify(canvas));
    const face=await panel(golden.id).locator('svg').boundingBox();assert.ok(face.width>=80&&face.height>=96);
    await page.screenshot({path:path.join(evidenceDir,'creative-1024.png')});await closeCompare();
    await dialog().getByRole('button',{name:'关闭对话框',exact:true}).click();return{dialog:bounds,canvas,face};
  });
  await check('检查不改变原图、编辑草稿、保存版本与人工选片决定',async()=>{
    assert.deepEqual(await Promise.all(photos.map(p=>api('/photos/'+p.id))),initialPhotoState);
    assert.deepEqual(await draftSnapshot(),initialDrafts);
    assert.deepEqual(await api('/culling-runs/'+run.id),initialDecisions);
    for(const sample of fixtures)assert.equal(hash(path.join(root,sample.localPath)),sample.sha256);
    return{photoVersionsUnchanged:true,draftsUnchanged:true,cullingDecisionsUnchanged:true,sourceHashesUnchanged:true};
  });
  }
  for(const [file,digest] of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,file)),digest,file+' changed');
  assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
} catch(error) {
  report.status='failed';report.error=error.stack||error.message;
  if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await browser?.close().catch(error=>{report.status='failed';report.cleanupError=String(error);});
  try{await stop();report.ownedServicesStopped=true;}catch(error){report.status='failed';report.cleanupError=String(error);}
  if(logFd!==undefined)fs.closeSync(logFd);
  try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(error){report.status='failed';report.userDataUnchanged=false;report.dataError=String(error);}
  report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw new Error(report.cleanupError||'Culling face review failed');
console.log(reportName+': passed');
