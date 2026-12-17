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

const reportName = 'r27-beauty-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r27-beauty-' + Date.now());
const evidenceDir = path.join(root, 'verification/r27-web');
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
  scope:'R27 production web: eight real JPEG imports, mode separation, representative cheek sampling, level changes, undo/redo, exact previews and natural and polished beauty PNG exports, professional shared-protection toggle and saved restart. Five-image preset evaluation is recorded separately.',
  checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[], injectedFailures:[], landmarkCreates:[]};
let launcher, browser, page, logFd, nonce, projectId, run;
let injected503 = false;
const writeReport = () => fs.writeFileSync(path.join(root,'verification',reportName),JSON.stringify(report,null,2)+'\n');
async function api(route, method='GET', body, version) {
  const response = await fetch(base+'/api/v1'+route,{method,
    headers:{...(nonce?{'X-Studio-Nonce':nonce}:{}),...(version===undefined?{}:{'If-Match':'"'+version+'"'}),...(body?{'Content-Type':'application/json','Idempotency-Key':randomUUID()}: {})},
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
  const item=run.items.find(i=>i.photoId===photo.id);assert.equal(job.detection.sourceSha256,item.analysis.sourceSha256);
  const record={name:photo.displayName,mode,jobId:job.jobId,sourceSha256:job.detection.sourceSha256,
    faces:job.detection.faces.length,skipped:job.detection.skippedFaces,truncated:job.detection.truncated,text:await panel(photo.id).innerText()};
  report.records.push(record);return record;
}

const tickets=[];
const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},420000);
const draft=id=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),id);
async function exported(photoId,revisionId,file){
 const b=await api('/export-batches','POST',{projectId,items:[{photoId,revisionId}],options:{format:'PNG',quality:95}}),j=await finished(b.items[0].jobId),a=j.artifacts.find(a=>a.role==='EXPORT');assert.ok(a);
 const r=await fetch(base+a.url);assert.equal(r.status,200);fs.writeFileSync(file,Buffer.from(await r.arrayBuffer()));assert.equal(hash(file),a.sha256);return file;
}
function pixels(file){const r=spawnSync(python,['-X','utf8',path.join(root,'scripts/r27-quality-images.py'),file,evidenceDir],{cwd:root,windowsHide:true,encoding:'utf8',timeout:240000});assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout);}
try {
 const fixtures=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8')).samples;assert.equal(fixtures.length,8);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);
 report.sources=fixtures;report.resourceOverrides={STUDIO_WORKER_MEMORY_MB:2048};
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v])),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/models'))).map(([k,v])=>['worker/models/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();
 browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{
 const url=r.url(),method=r.request().method(),status=r.status();if(method==='POST'&&url.endsWith('/face-landmarks'))report.landmarkCreates.push({url,status});
 if(status>=400){if(status===404&&method==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(new URL(url).pathname))return;report.unexpectedHttpErrors.push({url,status,method});}
 if(url.endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url,ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));
 });
 let photos,initialPhotoState,initialDrafts,initialDecisions;const byName=n=>photos.find(p=>p.displayName===n);
 await check('原件导入：8张真实JPEG，含MPF主照片与附属缩略图',async()=>{
 await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R27 真实困难样片验收');
 await page.locator('input[type=file]').setInputFiles(fixtures.map(s=>path.join(root,s.localPath)));await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();
 await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
 photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===8&&p.every(x=>x.importState==='READY')&&p;},420000);
 await page.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+byName('closed-eyes-color.jpg').id,{waitUntil:'networkidle'});await loaded();report.imported=photos;return {count:8,mpfPhoto:byName('closed-eyes-color.jpg').id};
 });
 await check('真实选片统计与人工保留',async()=>{
 await page.getByRole('button',{name:'全选',exact:true}).click();await openCulling();const response=page.waitForResponse(r=>r.url().endsWith('/culling-runs')&&r.request().method()==='POST');await dialog().getByRole('button',{name:'开始分析',exact:true}).click();run=(await(await response).json()).data;
 run=await until(async()=>{const v=await api('/culling-runs/'+run.id);if(v.state==='FAILED')throw Error(JSON.stringify(v));return v.state==='SUCCEEDED'&&v;},420000);
 for(const p of photos)await expect(dialog().getByTestId('culling-photo-'+p.id)).toBeVisible({timeout:30000});const p=byName('closed-eyes-hat.jpg');await dialog().getByTestId('culling-photo-'+p.id).getByRole('button',{name:'保留',exact:true}).click();
 await until(async()=>{run=await api('/culling-runs/'+run.id);return run.items.find(i=>i.photoId===p.id).decision==='KEEP';});initialPhotoState=await Promise.all(photos.map(p=>api('/photos/'+p.id)));initialDrafts=await draftSnapshot();initialDecisions=structuredClone(run);return{completed:run.completed};
 });
 await check('闭眼候选与复杂光线：呈现真实几何结果，不判定闭眼或情绪',async()=>{
 for(const n of ['closed-eyes-hat.jpg','closed-eyes-event.jpg','closed-eyes-color.jpg','singer.jpg']){const p=byName(n);await openCompare(p);await inspect(p,'studio');await page.screenshot({path:path.join(evidenceDir,n+'-review.png')});await closeCompare();}return{samples:4};
 });
 await check('严重侧脸及裁切：明确未完成定位，不伪造五官',async()=>{
 for(const n of ['profile-man.jpg','profile-woman.jpg','closed-eyes-mono.jpg']){const p=byName(n);await openCompare(p);await panel(p.id).getByRole('button',{name:'检查人脸',exact:true}).click();await expect(panel(p.id).getByText('未定位到可检查的人脸；这不表示照片质量差。',{exact:true})).toBeVisible({timeout:360000});await expect(panel(p.id).locator('svg')).toHaveCount(0);
 const j=await api('/photos/'+p.id+'/face-landmarks');assert.equal(j.state,'SUCCEEDED');assert.equal(j.detection.faces.length,0);if(n.startsWith('profile')){assert.equal(j.detection.skippedFaces,1);await expect(panel(p.id)).toContainText('1 张候选人脸未完成精细定位');}report.records.push({name:n,faces:0,skipped:j.detection.skippedFaces,text:await panel(p.id).innerText()});await closeCompare();}return{sideProfiles:2,croppedFace:1};
 });
 await check('多人照片：逐脸切换原始代理裁块',async()=>{
 const p=byName('group-four.jpg');await openCompare(p);const r=await inspect(p,'studio');assert.equal(r.faces,6);const sel=panel(p.id).getByLabel('查看哪张人脸');await expect(sel.locator('option')).toHaveCount(6);const views=[];
 for(let i=0;i<6;i++){await sel.selectOption(String(i));await expect(panel(p.id).getByRole('img',{name:'人脸 '+(i+1)+' 原始代理放大',exact:true})).toBeVisible();views.push(await panel(p.id).locator('svg').getAttribute('viewBox'));}assert.equal(new Set(views).size,6);await page.screenshot({path:path.join(evidenceDir,'studio-group.png')});await closeCompare();return{faces:6,distinctCrops:6};
 });
 const creates=report.landmarkCreates.length;assert.equal(creates,8);
 await check('重启复用定位；轻松模式隐藏数值；窄窗口可操作',async()=>{
 await stop();await start();const p=byName('closed-eyes-hat.jpg');await page.goto(base+'/#/creative/'+projectId+'?photoId='+p.id,{waitUntil:'networkidle'});await page.reload({waitUntil:'networkidle'});await loaded();await openCulling();await openCompare(p);await inspect(p,'creative');await expect(compare().getByTestId('face-review-measurements')).toHaveCount(0);
 await page.setViewportSize({width:1024,height:720});const b=await compare().boundingBox();assert.ok(b.x>=0&&b.y>=0&&b.x+b.width<=1025&&b.y+b.height<=721);await page.screenshot({path:path.join(evidenceDir,'creative-1024.png')});await closeCompare();await dialog().getByRole('button',{name:'关闭对话框',exact:true}).click();assert.equal(report.landmarkCreates.length,creates);await page.setViewportSize({width:1440,height:900});return{newJobs:0,bounds:b};
 });
 await check('复核前后原图、版本、草稿、人工决定保持一致',async()=>{
 assert.deepEqual(await Promise.all(photos.map(p=>api('/photos/'+p.id))),initialPhotoState);assert.deepEqual(await draftSnapshot(),initialDrafts);assert.deepEqual(await api('/culling-runs/'+run.id),initialDecisions);for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);return{unchanged:true};
 });
 await check('轻松模式侧脸美颜失败有说明且不改草稿',async()=>{
 const p=byName('profile-man.jpg');await page.goto(base+'/#/creative/'+projectId+'?photoId='+p.id,{waitUntil:'networkidle'});await page.reload({waitUntil:'networkidle'});await loaded();await page.getByRole('button',{name:'美颜',exact:true}).first().click();const before=await draftSnapshot(),photoBefore=await api('/photos/'+p.id);
 await expect(page.getByTestId('beauty-natural')).toBeEnabled({timeout:60000});await page.getByTestId('beauty-natural').click();await expect(page.getByTestId('beauty-status')).toContainText('未取得可靠五官轮廓，本次未修改照片',{timeout:360000});await expect(page.getByTestId('beauty-natural')).toHaveAttribute('aria-pressed','false');assert.deepEqual(await draftSnapshot(),before);assert.deepEqual(await api('/photos/'+p.id),photoBefore);await page.screenshot({path:path.join(evidenceDir,'creative-profile-unavailable.png')});return{draftUnchanged:true,messageVisible:true};
 });
 for(const [name,mode] of [['closed-eyes-color.jpg','studio'],['closed-eyes-event.jpg','creative'],['group-four.jpg','studio']])await check('真实柔肤、精确预览、保存及PNG导出 · '+name+' · '+mode,async()=>{
 const p=byName(name),sample=fixtures.find(s=>s.filename===name);await page.goto(base+'/#/'+mode+'/'+projectId+'?photoId='+p.id,{waitUntil:'networkidle'});await page.reload({waitUntil:'networkidle'});await loaded();
 if(mode==='studio'){const b=page.getByRole('button',{name:'人像精修',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();}else await page.getByRole('button',{name:'美颜',exact:true}).first().click();
 await expect(page.getByTestId('beauty-natural')).toBeEnabled({timeout:60000});await page.getByTestId('beauty-natural').click();const expected=name==='group-four.jpg'?6:1;
 const initial=await until(async()=>{const v=await draft(p.id);return v?.recipe.localAdjustments?.length===expected&&v.recipe.localAdjustments.every(l=>l.params.amount===.26)&&v;},420000);
 await expect(page.getByTestId('beauty-sampling-status')).toContainText('多点');
 assert.ok(initial.recipe.localAdjustments.every(l=>l.params.sharedProtection?.version===1&&l.params.sharedProtection.enabled===true));
 const sampled=initial.recipe.localAdjustments.map(l=>({id:l.id,x:l.params.skinRange.sampleX,y:l.params.skinRange.sampleY}));
 await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();
 // Returning to the clean baseline removes the recovery cache (editor.persistAndPreview).
 await until(async()=>await draft(p.id)===null,60000);
 await expect(page.getByTestId('beauty-natural')).toHaveAttribute('aria-pressed','false');
 await expect(page.getByTestId('beauty-status')).toContainText('已从草稿撤回');
 await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();
 const restored=await until(async()=>{const v=await draft(p.id);return v?.recipe.localAdjustments?.length===expected&&v;},60000);
 assert.deepEqual(restored.recipe,initial.recipe);
 await expect(page.getByTestId('beauty-natural')).toHaveAttribute('aria-pressed','true');
 for(const [level,amount] of [['polished',.58],['balanced',.42],['natural',.26]]) {
   await page.getByTestId('beauty-'+level).click();
   const switched=await until(async()=>{const v=await draft(p.id);return v?.recipe.localAdjustments?.length===expected&&v.recipe.localAdjustments.every(l=>l.params.amount===amount)&&v;},60000);
   await expect(page.getByTestId('beauty-'+level)).toHaveAttribute('aria-pressed','true');
   assert.deepEqual(switched.recipe.localAdjustments.map(l=>({id:l.id,x:l.params.skinRange.sampleX,y:l.params.skinRange.sampleY})),sampled);
 }
 await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();
 const undone=await until(async()=>{const v=await draft(p.id);return v?.recipe.localAdjustments?.length===expected&&v.recipe.localAdjustments.every(l=>l.params.amount===.42)&&v;},60000);
 await expect(page.getByTestId('beauty-balanced')).toHaveAttribute('aria-pressed','true');
 await expect(page.getByTestId('beauty-natural')).toHaveAttribute('aria-pressed','false');
 await expect(page.getByTestId('beauty-status')).toContainText('标准');
 assert.deepEqual(undone.recipe.localAdjustments.map(l=>({id:l.id,x:l.params.skinRange.sampleX,y:l.params.skinRange.sampleY})),sampled);
 await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();
 const v=await until(async()=>{const v=await draft(p.id);return v?.recipe.localAdjustments?.length===expected&&v.recipe.localAdjustments.every(l=>l.params.amount===.26)&&v;},60000),recipe=v.recipe;
 assert.deepEqual(recipe,initial.recipe);
 await expect(page.getByTestId('beauty-natural')).toHaveAttribute('aria-pressed','true');
 await expect(page.getByTestId('beauty-status')).toContainText('自然');
 if(mode==='studio') {
   await page.getByRole('button',{name:'选择柔肤五官保护蒙版 1',exact:true}).click();
   const toggle=page.getByRole('checkbox',{name:'同时保护其他人脸五官',exact:true});await expect(toggle).toBeChecked();await toggle.uncheck();
   await until(async()=>{const d=await draft(p.id);return d&&!d.recipe.localAdjustments[0].params.sharedProtection;});
   await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect(toggle).toBeChecked();
   await until(async()=>{const d=await draft(p.id);return d&&JSON.stringify(d.recipe)===JSON.stringify(recipe);});
   await page.getByRole('button',{name:'查看处理结果',exact:true}).click();await loaded();
 } else await expect(page.getByRole('checkbox',{name:'同时保护其他人脸五官',exact:true})).toHaveCount(0);
 report.samplingResults??=[];report.samplingResults.push({name,mode,coordinates:sampled,message:await page.getByTestId('beauty-sampling-status').innerText(),levelChanges:['NATURAL','POLISHED','BALANCED','NATURAL'],undoRedoVerified:true,presetStateVerified:true,fullUndoRedoVerified:true});
 await page.getByTestId('preview-quality').selectOption('EXACT');const preview=await until(async()=>{const t=tickets.findLast(t=>t.url.includes('/photos/'+p.id+'/')&&t.request.draftHash===v.draftHash&&t.ticket.previewQuality==='EXACT');if(!t)return false;const j=await api('/jobs/'+t.ticket.jobId);if(j.state==='FAILED')throw Error(JSON.stringify(j));const a=j.artifacts.find(a=>a.role==='PREVIEW');return j.state==='SUCCEEDED'&&a&&(await page.locator('.result-pane img').getAttribute('src'))?.includes(a.id)&&{jobId:j.id,artifact:a};},420000);
 await loaded();await expect(page.getByTestId('preview-quality-current')).toContainText('精确');const previous=(await api('/photos/'+p.id)).currentRevisionId;await page.getByRole('button',{name:'保存版本',exact:true}).click();const saved=await until(async()=>{const x=await api('/photos/'+p.id);return x.currentRevisionId!==previous&&x;});assert.deepEqual(saved.currentRevision.recipe,recipe);
 const reference=structuredClone(recipe);reference.localAdjustments=[];const plain=(await api('/photos/'+p.id+'/revisions','POST',{parentId:saved.currentRevisionId,recipe:reference,label:'R27 pixel reference'},saved.version)).photo,id=name.replace('.jpg','')+'-'+mode;
 const record={id,name,mode,sample,recipe,photoId:p.id,exactPreview:preview,savedRevisionId:saved.currentRevisionId,referenceRevisionId:plain.currentRevisionId,output:await exported(p.id,saved.currentRevisionId,path.join(runDir,id+'-beauty.png')),reference:await exported(p.id,plain.currentRevisionId,path.join(runDir,id+'-reference.png'))};
 const file=path.join(runDir,id+'-record.json');fs.writeFileSync(file,JSON.stringify(record,null,2));record.metrics=pixels(file);report.records.push(record);await page.screenshot({path:path.join(evidenceDir,id+'-ui.png')});return{layers:expected,...record.metrics};
 });
 await check('多人精致档真实导出与保存重启',async()=>{
 const p=byName('group-four.jpg'),sample=fixtures.find(s=>s.filename==='group-four.jpg');
 await page.goto(base+'/#/studio/'+projectId+'?photoId='+p.id,{waitUntil:'networkidle'});await page.reload({waitUntil:'networkidle'});await loaded();
 const section=page.getByRole('button',{name:'人像精修',exact:true});if(await section.getAttribute('aria-expanded')!=='true')await section.click();
 await expect(page.getByTestId('beauty-polished')).toBeEnabled({timeout:60000});await page.getByTestId('beauty-polished').click();
 const v=await until(async()=>{const d=await draft(p.id);return d?.recipe.localAdjustments?.length===6&&d.recipe.localAdjustments.every(l=>l.params.amount===.58&&l.params.sharedProtection?.enabled)&&d;},420000);
 const previous=(await api('/photos/'+p.id)).currentRevisionId;await page.getByRole('button',{name:'保存版本',exact:true}).click();
 const saved=await until(async()=>{const x=await api('/photos/'+p.id);return x.currentRevisionId!==previous&&x;});assert.deepEqual(saved.currentRevision.recipe,v.recipe);
 const ref=report.records.find(r=>r.name==='group-four.jpg'&&r.reference),id='group-four-polished';
 const record={id,name:'group-four.jpg',mode:'studio',sample,recipe:v.recipe,photoId:p.id,savedRevisionId:saved.currentRevisionId,output:await exported(p.id,saved.currentRevisionId,path.join(runDir,id+'.png')),reference:ref.reference};
 const file=path.join(runDir,id+'-record.json');fs.writeFileSync(file,JSON.stringify(record,null,2));record.metrics=pixels(file);report.records.push(record);
 await stop();await start();await page.reload({waitUntil:'networkidle'});await loaded();
 const replay=await api('/photos/'+p.id);assert.equal(replay.currentRevisionId,saved.currentRevisionId);assert.deepEqual(replay.currentRevision.recipe,v.recipe);
 const replayFile=await exported(p.id,replay.currentRevisionId,path.join(runDir,id+'-restarted.png'));
 const check=spawnSync(python,['-X','utf8','-c','from PIL import Image; import numpy as np,sys; np.testing.assert_array_equal(np.asarray(Image.open(sys.argv[1])),np.asarray(Image.open(sys.argv[2])))',record.output,replayFile],{cwd:root,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(check.status,0,check.stderr);
 await page.screenshot({path:path.join(evidenceDir,id+'-restarted.png')});return{...record.metrics,savedRestartIdentical:true};
 });
 const resource=spawnSync(python,['-X','utf8',path.join(root,'scripts/r23-quality-images.py'),'resources',path.join(runDir,'data/app.db')],{cwd:root,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(resource.status,0,resource.stderr);report.resources=JSON.parse(resource.stdout);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R27 acceptance failed');console.log(reportName+': passed');
