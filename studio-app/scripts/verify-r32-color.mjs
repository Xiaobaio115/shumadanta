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

const reportName = 'r32-color-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r32-color-' + Date.now());
const evidenceDir = path.join(root, 'verification/r32-web');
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
  scope:'R32 isolated production web: advanced color, immediate drafts, personal presets, batch undo, export and restart.', checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[]};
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

const controls=()=>page.getByTestId('advanced-color');
const current=async p=>(await draft(p.id))?.recipe??(await api('/photos/'+p.id)).currentRevision.recipe;
const slider=async(label,value)=>{const input=controls().getByLabel(label,{exact:true});await expect(input).toBeEnabled();await input.evaluate((el,value)=>{el.value=String(value);el.dispatchEvent(new Event('input',{bubbles:true}));},value);};
async function expand(text){const summary=controls().getByText(text,{exact:true});if(!(await summary.locator('..').getAttribute('open'))) {if(!(await summary.locator('..').evaluate(e=>e.open)))await summary.click();}}
const shot=async name=>page.screenshot({path:path.join(evidenceDir,name+'.png')});
const waitColor=(p,check)=>until(async()=>check((await current(p)).advancedColor));
let fixtures,photos,chart,portrait,landscape,chartOriginal,portraitOriginal,savedPreset,portraitSaved,portraitOutput;
const cube=(swap=false)=>'TITLE "R32 '+(swap?'swap':'identity')+'"\nLUT_3D_SIZE 2\n'+Array.from({length:8},(_,i)=>{const r=i%2,g=Math.floor(i/2)%2,b=Math.floor(i/4);return(swap?[b,g,r]:[r,g,b]).join(' ')}).join('\n');
try{
 fixtures=[JSON.parse(fs.readFileSync(path.join(root,'verification/r23-samples/manifest.json'),'utf8')).samples.find(s=>s.filename==='golden-hour.arw'),JSON.parse(fs.readFileSync(path.join(root,'verification/r23-samples/manifest.json'),'utf8')).samples.find(s=>s.filename==='nikon-d90.nef')];
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);report.sources=fixtures;
 const chartPath=path.join(runDir,'rgb-chart.png');
 const fixtureResult=spawnSync(python,['-c','from PIL import Image; import numpy as np,sys; y,x=np.mgrid[:173,:257]; a=np.stack((x%256,y*255//172,(x*3+y*2)%256),axis=2).astype(np.uint8); Image.fromarray(a).save(sys.argv[1])',chartPath],{windowsHide:true,encoding:'utf8'});assert.equal(fixtureResult.status,0,fixtureResult.stderr);
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{if(r.status()>=400){const u=new URL(r.url());if(r.status()===404&&r.request().method()==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(u.pathname))return;report.unexpectedHttpErrors.push({url:r.url(),status:r.status()});}if(r.url().endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url:r.url(),ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));});
 await check('网页导入两份真实RAW与独立RGB测试图',async()=>{
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R32 专业调色验收');await page.locator('input[type=file]').setInputFiles([...fixtures.map(s=>path.join(root,s.localPath)),chartPath]);await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
  photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===3&&p.every(x=>x.importState==='READY')&&p;},420000);await page.getByRole('button',{name:'完成',exact:true}).click();[portrait,landscape]=fixtures.map(s=>photos.find(p=>p.displayName===s.filename));chart=photos.find(p=>p.displayName==='rgb-chart.png');report.imported=photos;
  await open(chart,'studio');await expect(controls().getByLabel('启用专业调色')).toBeEnabled({timeout:60000});chartOriginal=await exported(chart.id,chart.currentRevisionId,path.join(runDir,'chart-original.png'));portraitOriginal=await exported(portrait.id,portrait.currentRevisionId,path.join(runDir,'portrait-original.png'));return{count:3};
 });
 await check('真实LUT导入、非法文件拒绝、零强度与红蓝次序像素验证',async()=>{
  await expand('LUT · 本地色彩映射');const input=controls().getByLabel('导入LUT');const before=await current(chart);
  await input.setInputFiles({name:'invalid.cube',mimeType:'text/plain',buffer:Buffer.from('LUT_3D_SIZE 99\n0 0 0')});await expect(controls().getByRole('alert')).toBeVisible();assert.deepEqual(await current(chart),before);
  await input.setInputFiles({name:'swap.cube',mimeType:'text/plain',buffer:Buffer.from(cube(true))});await waitColor(chart,c=>c?.lut?.title==='R32 swap');await preview(chart.id);
  const p=await save(chart),out=await exported(chart.id,p.currentRevisionId,path.join(runDir,'chart-swap.png'));
  const result=spawnSync(python,['-c','from PIL import Image; import numpy as np,sys,json; a=np.asarray(Image.open(sys.argv[1]));b=np.asarray(Image.open(sys.argv[2]));assert np.array_equal(b,a[:,:,[2,1,0]]);print(json.dumps({"swapExact":True,"pixels":a.shape[0]*a.shape[1]}))',chartOriginal.file,out.file],{windowsHide:true,encoding:'utf8'});assert.equal(result.status,0,result.stderr);
  await slider('LUT强度',0);await waitColor(chart,c=>c.lut.amount===0);await preview(chart.id);const zero=await save(chart),zeroOut=await exported(chart.id,zero.currentRevisionId,path.join(runDir,'chart-zero.png'));imageCheck('identical',chartOriginal.file,zeroOut.file);return JSON.parse(result.stdout);
 });
 await check('曲线、HSL、分级、LUT、暗角颗粒即时草稿，撤销重做和禁用',async()=>{
  await open(portrait,'studio');await slider('曲线节点1',.28);await slider('曲线节点2',.54);await slider('曲线节点3',.78);await expand('HSL · 分色调整');await slider('HSL饱和度',-.15);await expand('色彩分级');await slider('染色色相',220);await slider('染色强度',.04);await expand('LUT · 本地色彩映射');await controls().getByLabel('导入LUT').setInputFiles({name:'identity.cube',mimeType:'text/plain',buffer:Buffer.from(cube())});await waitColor(portrait,c=>!!c?.lut);
  await expand('暗角与颗粒');await slider('暗角',-.15);await slider('颗粒',.12);await controls().getByLabel('颗粒种子',{exact:true}).fill('73');await controls().getByLabel('颗粒种子',{exact:true}).press('Tab');await waitColor(portrait,c=>c.grainSeed===73);
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await waitColor(portrait,c=>c.grainSeed===0);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await waitColor(portrait,c=>c.grainSeed===73);
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).focus();await page.keyboard.press('Control+z');await waitColor(portrait,c=>c.grainSeed===0);await page.keyboard.press('Control+y');await waitColor(portrait,c=>c.grainSeed===73);
  const enabled=await current(portrait);await controls().getByLabel('启用专业调色').uncheck();await waitColor(portrait,c=>c.enabled===false);await preview(portrait.id);const disabled=await save(portrait),disabledOut=await exported(portrait.id,disabled.currentRevisionId,path.join(runDir,'portrait-disabled.png'));imageCheck('identical',portraitOriginal.file,disabledOut.file);
  await controls().getByLabel('启用专业调色').check();await waitColor(portrait,c=>c.enabled);assert.deepEqual(await current(portrait),enabled);const p=await preview(portrait.id);assert.equal(p.ticket.request.previewQuality,'EXACT');const metricsResult=spawnSync(python,['-c','import sqlite3,json,sys; db=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True); row=db.execute("SELECT metrics_json FROM job_attempt WHERE job_id=? AND state=\'SUCCEEDED\'",(sys.argv[2],)).fetchone(); print(row[0])',path.join(runDir,'data/app.db'),p.job.id],{windowsHide:true,encoding:'utf8'});assert.equal(metricsResult.status,0,metricsResult.stderr);const metrics=JSON.parse(metricsResult.stdout);assert.equal(metrics.effectivePreviewQuality,'EXACT');assert.equal(metrics.workingWidth,portrait.width);assert.equal(metrics.workingHeight,portrait.height);report.previewMetrics=metrics;await shot('studio-color-controls');return{previewJob:p.job.id,sourceSize:[portrait.width,portrait.height]};
 });
 await check('双模式共享草稿，轻松模式隐藏专业参数，1024宽度可操作',async()=>{
  const before=await current(portrait);await page.getByRole('button',{name:'轻松创作',exact:true}).click();await expect(controls()).toHaveCount(0);assert.deepEqual(await current(portrait),before);await loaded();await shot('creative-preserved');await page.setViewportSize({width:1024,height:768});await shot('creative-1024');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.getByRole('button',{name:'专业工作室',exact:true}).click();await expect(controls()).toBeVisible();assert.deepEqual(await current(portrait),before);await shot('studio-1024');await page.setViewportSize({width:1440,height:900});return{shared:true,advancedHiddenInCreative:true};
 });
 await check('个人预设真实下载、全部重置、重新导入与撤销',async()=>{
  await expand('我的调色预设');const before=await current(portrait),download=page.waitForEvent('download');await controls().getByRole('button',{name:'保存调色预设文件',exact:true}).click();const file=await download;savedPreset=path.join(runDir,'color-preset.json');await file.saveAs(savedPreset);assert.equal(await file.failure(),null);const data=JSON.parse(fs.readFileSync(savedPreset,'utf8'));assert.deepEqual(data.advancedColor,before.advancedColor);assert.ok(!('source'in data));
  await controls().getByRole('button',{name:'全部重置',exact:true}).click();await waitColor(portrait,c=>c===undefined);await controls().getByLabel('载入调色预设',{exact:true}).setInputFiles(savedPreset);await waitColor(portrait,c=>c?.grainSeed===73);assert.deepEqual(await current(portrait),before);
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await waitColor(portrait,c=>c===undefined);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await waitColor(portrait,c=>c?.grainSeed===73);await preview(portrait.id);return{presetSha256:hash(savedPreset),lutEmbedded:true};
 });
 await check('读取预设期间改变草稿：迟到结果拒绝覆盖',async()=>{
  await page.evaluate(()=>{const original=File.prototype.text;window.__releasePreset=null;File.prototype.text=function(){const promise=original.call(this);if(this.name==='delayed.json')return new Promise(resolve=>{window.__releasePreset=()=>promise.then(resolve)});return promise;};});
  await controls().getByLabel('载入调色预设',{exact:true}).setInputFiles({name:'delayed.json',mimeType:'application/json',buffer:fs.readFileSync(savedPreset)});await page.getByLabel('曝光数值',{exact:true}).fill('.1');await page.getByLabel('曝光数值',{exact:true}).press('Tab');await until(async()=>(await current(portrait)).colorNodes[0].params.exposureEv===.1);await page.evaluate(()=>window.__releasePreset());await expect(controls().getByText('照片或草稿已变化，未应用预设，请重新导入。',{exact:true})).toBeVisible();assert.equal((await current(portrait)).colorNodes[0].params.exposureEv,.1);await preview(portrait.id);return{lateImportRejected:true};
 });
 await check('批量调色包含专业块、目标可撤销且不覆盖构图',async()=>{
  const source=await current(portrait);await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'批量调色',exact:true}).click();await page.getByRole('dialog',{name:'批量应用色彩调整',exact:true}).getByRole('button',{name:'确认应用',exact:true}).click();await waitColor(landscape,c=>c?.grainSeed===73);
  const thumbnail=page.locator('.filmstrip').getByRole('button',{name:'打开 '+landscape.displayName,exact:true});await thumbnail.click();await loaded();assert.deepEqual((await current(landscape)).advancedColor,source.advancedColor);await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await waitColor(landscape,c=>c===undefined);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await waitColor(landscape,c=>c?.grainSeed===73);await preview(landscape.id);await shot('landscape-synchronized');return{advancedCopied:true,undoRedo:true};
 });
 await check('正式保存、网页批量导出下载，重启后的完整配方与像素一致',async()=>{
  await page.locator('.filmstrip').getByRole('button',{name:'打开 '+portrait.displayName,exact:true}).click();await loaded();portraitSaved=await save(portrait);portraitOutput=await exported(portrait.id,portraitSaved.currentRevisionId,path.join(runDir,'portrait-color.png'));report.records.push({photo:portrait.id,recipe:portraitSaved.currentRevision.recipe,baseline:relative(portraitOriginal.file),output:relative(portraitOutput.file)});
  await page.getByRole('button',{name:'全选',exact:true}).click();await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await pending).json()).data;assert.equal(batch.items.length,3);await until(async()=>{const b=await api('/export-batches/'+batch.id);if(b.items.some(i=>i.state==='FAILED'))throw Error(JSON.stringify(b));return b.items.every(i=>i.state==='SUCCEEDED');},600000);
  const card=page.locator('[data-batch-id="'+batch.id+'"]'),link=card.getByRole('button',{name:/一键下载 ZIP/}).or(card.getByRole('link',{name:/一键下载 ZIP/}));await expect(link).toBeEnabled({timeout:30000});const download=page.waitForEvent('download');await link.click();const file=await download,zip=path.join(runDir,'batch.zip');await file.saveAs(zip);assert.equal(await file.failure(),null);const manifest=path.join(runDir,'zip-check.json');fs.writeFileSync(manifest,JSON.stringify({file:zip,batch:await api('/export-batches/'+batch.id)}));const checked=spawnSync(python,[path.join(root,'scripts/verify-export-zip.py'),manifest],{windowsHide:true,encoding:'utf8'});assert.equal(checked.status,0,checked.stderr);
  await stop();await start();await page.reload({waitUntil:'networkidle'});const restored=await api('/photos/'+portrait.id);assert.deepEqual(restored.currentRevision.recipe,portraitSaved.currentRevision.recipe);const replay=await exported(portrait.id,restored.currentRevisionId,path.join(runDir,'portrait-restarted.png'));imageCheck('identical',portraitOutput.file,replay.file);return{batch:batch.id,zipSha256:hash(zip),restartExact:true};
 });
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R32 acceptance failed');console.log(reportName+': passed');
