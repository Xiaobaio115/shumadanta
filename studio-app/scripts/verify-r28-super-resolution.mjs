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

const reportName = 'r28-super-resolution-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r28-super-resolution-' + Date.now());
const evidenceDir = path.join(root, 'verification/r28-web');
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
  scope:'R28 isolated production web: real CPU 2x, both modes, instant draft, undo/redo, full-image preview, saved export, restart, crop/rotation/overlay, resource rejection and recovery.', checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[]};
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
const tickets=[];
const draft=id=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),id);
const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},420000);
async function preview(photoId,failed=false){
 const d=await draft(photoId);assert.ok(d);
 return until(async()=>{const t=tickets.findLast(x=>x.url.includes('/photos/'+photoId+'/')&&x.request.draftHash===d.draftHash);if(!t)return false;
 const j=await api('/jobs/'+t.ticket.jobId);if(j.state==='FAILED'){if(failed)return {ticket:t,job:j};throw Error(JSON.stringify(j));}
 if(j.state!=='SUCCEEDED')return false;if(failed)throw Error('Oversized photo unexpectedly succeeded');
 const a=j.artifacts.find(a=>a.role==='PREVIEW');return a&&(await page.locator('.result-pane img').getAttribute('src'))?.includes(a.id)&&{ticket:t,job:j};},420000);
}
async function exported(photoId,revisionId,file){
 const b=await api('/export-batches','POST',{projectId,items:[{photoId,revisionId}],options:{format:'PNG',quality:95}}),j=await finished(b.items[0].jobId),a=j.artifacts.find(a=>a.role==='EXPORT');assert.ok(a);
 const r=await fetch(base+a.url);assert.equal(r.status,200);fs.writeFileSync(file,Buffer.from(await r.arrayBuffer()));assert.equal(hash(file),a.sha256);return {file,jobId:j.id,artifact:a};
}
async function save(p){const old=(await api('/photos/'+p.id)).currentRevisionId;await page.getByRole('button',{name:'保存版本',exact:true}).click();return until(async()=>{const x=await api('/photos/'+p.id);return x.currentRevisionId!==old&&x;});}
function imageCheck(mode,...args){const r=spawnSync(python,['-X','utf8',path.join(root,'scripts/r28-image-checks.py'),mode,...args.map(String)],{cwd:root,windowsHide:true,encoding:'utf8',timeout:180000});assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout);}
async function open(p,mode){await page.goto(base+'/#/'+mode+'/'+projectId+'?photoId='+p.id,{waitUntil:'networkidle'});await loaded();}
async function details(mode){const button=page.getByRole('button',{name:mode==='studio'?'细节增强':'细节',exact:true});if(!(await page.getByTestId('super-resolution-toggle').isVisible()))await button.click();await expect(page.getByTestId('super-resolution-toggle')).toBeEnabled({timeout:60000});}
let fixtures,photos,savedEasy,easyOutput;
try{
 fixtures=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8')).samples.filter(s=>['closed-eyes-event.jpg','profile-man.jpg','group-four.jpg'].includes(s.filename));assert.equal(fixtures.length,3);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);report.sources=fixtures;report.resourceOverrides={STUDIO_WORKER_MEMORY_MB:2048};
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v])),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/models'))).map(([k,v])=>['worker/models/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{if(r.status()>=400){const u=new URL(r.url());if(r.status()===404&&r.request().method()==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(u.pathname))return;report.unexpectedHttpErrors.push({url:r.url(),status:r.status()});}
 if(r.url().endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url:r.url(),ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));});
 await check('真实网页导入3张实拍原件',async()=>{
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R28 2倍超清验收');await page.locator('input[type=file]').setInputFiles(fixtures.map(s=>path.join(root,s.localPath)));await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
  photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===3&&p.every(x=>x.importState==='READY')&&p;},420000);await page.getByRole('button',{name:'完成',exact:true}).click();report.imported=photos;return {count:photos.length};
 });
 const easy=photos.find(p=>p.displayName==='closed-eyes-event.jpg'),pro=photos.find(p=>p.displayName==='profile-man.jpg'),large=photos.find(p=>p.displayName==='group-four.jpg');
 await check('轻松模式一键放大、即时草稿、撤销重做、精确预览',async()=>{
  await open(easy,'creative');await details('creative');await expect(page.getByTestId('super-resolution-professional')).toHaveCount(0);await expect(page.getByRole('heading',{name:'放大，更清晰'})).toBeVisible();
  const preference=await page.getByTestId('preview-quality').inputValue();assert.equal(preference,'FAST');await page.getByTestId('super-resolution-toggle').click();await until(async()=>{const d=await draft(easy.id);return d?.recipe.detail.superResolution.enabled;});
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect(page.getByTestId('super-resolution-toggle')).toHaveAttribute('aria-pressed','false');await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await expect(page.getByTestId('super-resolution-toggle')).toHaveAttribute('aria-pressed','true');
  const p=await preview(easy.id);assert.equal(p.ticket.request.previewQuality,'EXACT');await expect(page.getByTestId('super-resolution-preview-note')).toBeVisible();await expect(page.getByTestId('preview-quality-current')).toContainText('精确');assert.equal(await page.getByTestId('preview-quality').inputValue(),preference);await page.screenshot({path:path.join(evidenceDir,'easy-2x.png')});return {previewJobId:p.job.id,preference,requested:'EXACT'};
 });
 await check('轻松模式保存与真实全尺寸2倍PNG导出',async()=>{
  savedEasy=await save(easy);assert.equal(savedEasy.currentRevision.recipe.detail.superResolution.enabled,true);easyOutput=await exported(easy.id,savedEasy.currentRevisionId,path.join(runDir,'easy-2x.png'));
  const stats=imageCheck('dimensions',easyOutput.file,easy.width*2,easy.height*2);report.records.push({mode:'create',savedRevisionId:savedEasy.currentRevisionId,...easyOutput,stats});return stats;
 });
 await check('专业模式独立参数说明与同一配方共享',async()=>{
  await open(easy,'studio');await details('studio');await expect(page.getByTestId('super-resolution-professional')).toBeVisible();await expect(page.getByTestId('super-resolution-toggle')).toHaveAttribute('aria-pressed','true');await expect(page.getByRole('heading',{name:'2× 模型超分'})).toBeVisible();await page.screenshot({path:path.join(evidenceDir,'studio-2x.png')});return {shared:true};
 });
 await check('关闭超分恢复原快速偏好与正常尺寸',async()=>{
  await page.getByTestId('super-resolution-toggle').click();await until(async()=>{const d=await draft(easy.id);return d&&!d.recipe.detail.superResolution.enabled;});const p=await preview(easy.id);assert.equal(p.ticket.request.previewQuality,'FAST');await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect(page.getByTestId('super-resolution-toggle')).toHaveAttribute('aria-pressed','true');await loaded();return{disabledPreviewQuality:'FAST'};
 });
 let transformed;
 await check('专业模式裁剪旋转后超分、最终构图贴纸',async()=>{
  await open(pro,'studio');await page.getByRole('button',{name:'裁剪',exact:true}).click();await page.getByLabel('宽度 %',{exact:true}).fill('50');await page.getByLabel('宽度 %',{exact:true}).press('Tab');await page.getByLabel('高度 %',{exact:true}).fill('60');await page.getByLabel('高度 %',{exact:true}).press('Tab');await page.getByRole('button',{name:'完成裁剪',exact:true}).click();await page.getByRole('button',{name:'顺时针旋转90度',exact:true}).click();
  await details('studio');await page.getByTestId('super-resolution-toggle').click();await page.getByRole('button',{name:'文字与贴纸',exact:true}).click();await page.getByTestId('overlay-add-CIRCLE').click();await page.getByTestId('overlay-x').fill('0.5');await page.getByTestId('overlay-y').fill('0.5');await page.getByTestId('overlay-size').fill('0.1');await page.getByTestId('overlay-opacity').fill('1');await page.getByTestId('overlay-color').fill('#ff00ff');
  const d=await until(async()=>{const d=await draft(pro.id);return d?.recipe.detail.superResolution.enabled&&d.recipe.overlays?.length===1&&d.recipe.overlays[0].color.toLowerCase()==='#ff00ff'&&d;});assert.equal(d.recipe.framing.rotateQuarterTurns,1);await preview(pro.id);const saved=await save(pro);transformed=await exported(pro.id,saved.currentRevisionId,path.join(runDir,'framed-overlay-2x.png'));
  const w=Math.ceil(pro.width*.5),h=Math.ceil(pro.height*.6);const stats=imageCheck('overlay',transformed.file,h*2,w*2);report.records.push({mode:'studio',recipe:saved.currentRevision.recipe,...transformed,stats});await page.screenshot({path:path.join(evidenceDir,'studio-framed-overlay.png')});return stats;
 });
 await check('超预算大图明确失败、关闭功能恢复',async()=>{
  await open(large,'studio');await details('studio');await page.getByTestId('super-resolution-toggle').click();await until(async()=>{const d=await draft(large.id);return d?.recipe.detail.superResolution.enabled;});const rejected=await preview(large.id,true);assert.match(JSON.stringify(rejected.job),/SUPER_RESOLUTION_TOO_LARGE/);await expect(page.getByText(/超分后的像素超过本机预算/).first()).toBeVisible();await page.screenshot({path:path.join(evidenceDir,'resource-limit.png')});
  await page.getByTestId('super-resolution-toggle').click();await until(async()=>await draft(large.id)===null);await expect(page.getByTestId('super-resolution-toggle')).toHaveAttribute('aria-pressed','false');await expect(page.getByText(/超分后的像素超过本机预算/)).toHaveCount(0);await loaded();return {rejectedJob:rejected.job.id,error:'SUPER_RESOLUTION_TOO_LARGE',cleanBaselineRestored:true};
 });
 await check('保存版本重启后逐像素一致',async()=>{
  await stop();await start();await page.reload({waitUntil:'networkidle'});const p=await api('/photos/'+easy.id);assert.equal(p.currentRevisionId,savedEasy.currentRevisionId);assert.deepEqual(p.currentRevision.recipe,savedEasy.currentRevision.recipe);const replay=await exported(easy.id,p.currentRevisionId,path.join(runDir,'easy-2x-restarted.png'));return imageCheck('identical',easyOutput.file,replay.file);
 });
 const resources=spawnSync(python,['-X','utf8',path.join(root,'scripts/r23-quality-images.py'),'resources',path.join(runDir,'data/app.db')],{cwd:root,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(resources.status,0,resources.stderr);report.resources=JSON.parse(resources.stdout);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R28 acceptance failed');console.log(reportName+': passed');
