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

const reportName = 'r29-alpha-affine-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r29-alpha-affine-' + Date.now());
const evidenceDir = path.join(root, 'verification/r29-web');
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
  scope:'R29 isolated production web: affine model mask, physical source aspect, repairs, immediate drafts, undo/redo, both modes, saved export and restart.', checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[]};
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
let fixtures,photos;
try{
 fixtures=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8')).samples.filter(s=>['closed-eyes-event.jpg','closed-eyes-hat.jpg'].includes(s.filename));assert.equal(fixtures.length,2);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);report.sources=fixtures;report.resourceOverrides={STUDIO_WORKER_MEMORY_MB:2048};
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v])),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/models'))).map(([k,v])=>['worker/models/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{if(r.status()>=400){const u=new URL(r.url());if(r.status()===404&&r.request().method()==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(u.pathname))return;report.unexpectedHttpErrors.push({url:r.url(),status:r.status()});}
 if(r.url().endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url:r.url(),ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));});
 await check('真实网页导入2张实拍原件',async()=>{
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R29 蒙版旋转缩放验收');await page.locator('input[type=file]').setInputFiles(fixtures.map(s=>path.join(root,s.localPath)));await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
  photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===2&&p.every(x=>x.importState==='READY')&&p;},420000);await page.getByRole('button',{name:'完成',exact:true}).click();report.imported=photos;return {count:photos.length};
 });

 const portrait=photos.find(p=>p.displayName==='closed-eyes-event.jpg'),wide=photos.find(p=>p.displayName==='closed-eyes-hat.jpg');
 const currentRecipe=async p=>(await draft(p.id))?.recipe??(await api('/photos/'+p.id)).currentRevision.recipe;
 const currentMask=async p=>(await currentRecipe(p)).localAdjustments.find(l=>l.mask.kind==='ALPHA').mask;
 const openMasks=async()=>{const b=page.getByRole('button',{name:'蒙版与图层',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(page.getByRole('region',{name:'手动蒙版'})).toBeVisible();};
 const ready=async()=>{await expect(page.locator('[data-testid="alpha-overlay"][data-ready="true"]')).toBeVisible({timeout:150000});await expect(page.getByTestId('alpha-overlay-status')).toHaveCount(0);};
 const locate=async()=>{const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();await ready();};
 const finish=()=>page.getByRole('button',{name:'完成范围编辑，查看结果'}).click();
 const field=async(name,value)=>{const el=page.getByLabel(name,{exact:true});await el.fill(String(value));await el.press('Tab');};
 const dot=async(x,y)=>{const box=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(box);await page.mouse.click(box.x+box.width*x,box.y+box.height*y);};
 const overlayPixel=async(x,y)=>page.getByTestId('alpha-overlay').evaluate((canvas,[x,y])=>canvas.getContext('2d').getImageData(Math.floor(x*canvas.width),Math.floor(y*canvas.height),1,1).data[3],[x,y]);
 const screenshot=async name=>{await page.getByLabel('模型蒙版旋转',{exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:path.join(evidenceDir,name+'.png')});};
 const oracle=(p,saved,output,baseline)=>{
   const recipeFile=path.join(runDir,p.id+'-recipe.json');fs.writeFileSync(recipeFile,JSON.stringify(saved.currentRevision.recipe,null,2));
   const source=path.join(root,fixtures.find(s=>s.filename===p.displayName).localPath);
   const r=spawnSync(python,['-X','utf8',path.join(root,'scripts/r29-alpha-oracle.py'),source,recipeFile,output.file,baseline?.file??'',path.join(evidenceDir,p.id)],{cwd:root,windowsHide:true,encoding:'utf8',timeout:180000});assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout);
 };
 let baseOutput, savedPortrait, transformedOutput, initialRepairs;
 await check('模型主体与两笔修边，保存透明背景基线',async()=>{
   await open(portrait,'studio');await openMasks();assert.ok((await api('/system/capabilities')).tools.some(t=>t.toolId==='MASK_AFFINE'&&t.availability==='READY'));
   await page.getByRole('button',{name:'AI 识别主体',exact:true}).click();await until(async()=> (await draft(portrait.id))?.recipe.localAdjustments.length);await locate();
   await field('画笔半径数值',3);await field('画笔硬度数值',100);await field('画笔不透明度数值',100);
   await page.getByRole('button',{name:'补选模型蒙版',exact:true}).click();await dot(.08,.25);await until(async()=> (await currentMask(portrait)).strokes?.length===1);
   await page.getByRole('button',{name:'擦除模型蒙版',exact:true}).click();await dot(.5,.5);await until(async()=> (await currentMask(portrait)).strokes?.length===2);
   initialRepairs=structuredClone((await currentMask(portrait)).strokes);await finish();await page.getByTestId('preview-quality').selectOption('EXACT');await preview(portrait.id);
   const saved=await save(portrait);assert.equal(saved.currentRevision.recipe.background.mode,'TRANSPARENT');baseOutput=await exported(portrait.id,saved.currentRevisionId,path.join(runDir,'baseline.png'));return{revisionId:saved.currentRevisionId,strokes:2};
 });
 await check('旋转和缩放即时草稿、覆盖随动、撤销重做',async()=>{
   await locate();await field('模型蒙版旋转',30);await until(async()=> (await currentMask(portrait)).rotation===30);await ready();
   await field('模型蒙版等比缩放',75);await until(async()=> (await currentMask(portrait)).scale===.75);await ready();
   const m=await currentMask(portrait);assert.equal(m.version,4);assert.deepEqual(m.strokes,initialRepairs);
   const a=portrait.width/portrait.height,theta=Math.PI/6;const x=.5+.75*(Math.cos(theta)*(-.42*a)-Math.sin(theta)*(-.25))/a,y=.5+.75*(Math.sin(theta)*(-.42*a)+Math.cos(theta)*(-.25));
   await expect.poll(()=>overlayPixel(x,y)).toBe(112);await expect.poll(()=>overlayPixel(.5,.5)).toBe(0);
   await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=> (await currentMask(portrait)).scale===1);
   await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await until(async()=> (await currentMask(portrait)).scale===.75);await ready();
   await screenshot('studio-rotation-scale');return{mask:await currentMask(portrait),visibleRepairPoint:[x,y]};
 });
 await check('变换后继续补选、移动、恢复范围和归零均可撤销',async()=>{
   await field('模型蒙版水平位移',12);await field('模型蒙版垂直位移',-6);await ready();
   await page.getByRole('button',{name:'补选模型蒙版',exact:true}).click();await dot(.15,.85);await until(async()=> (await currentMask(portrait)).strokes?.length===3);await expect.poll(()=>overlayPixel(.15,.85)).toBe(112);
   const m=structuredClone(await currentMask(portrait));assert.ok(Math.abs(m.strokes[2].radius-.04)<1e-12);
   await page.getByRole('button',{name:'恢复模型范围',exact:true}).click();await until(async()=> (await currentMask(portrait)).strokes.length===0);assert.equal((await currentMask(portrait)).rotation,30);
   await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=> (await currentMask(portrait)).strokes.length===3);
   await page.getByRole('button',{name:'模型蒙版变换归零',exact:true}).click();await until(async()=> (await currentMask(portrait)).scale===1&&(await currentMask(portrait)).rotation===0);assert.deepEqual((await currentMask(portrait)).strokes,m.strokes);
   await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=> (await currentMask(portrait)).rotation===30);assert.deepEqual(await currentMask(portrait),m);
   await ready();await screenshot('studio-refined-affine');return{repairs:3,mask:m};
 });
 await check('精确预览、保存、全尺寸PNG与独立像素判定',async()=>{
   await finish();await preview(portrait.id);savedPortrait=await save(portrait);transformedOutput=await exported(portrait.id,savedPortrait.currentRevisionId,path.join(runDir,'affine-export.png'));
   const stats=oracle(portrait,savedPortrait,transformedOutput,baseOutput);report.records.push({photoId:portrait.id,recipe:savedPortrait.currentRevision.recipe,...transformedOutput,stats});
   await page.screenshot({path:path.join(evidenceDir,'studio-export-result.png')});return stats;
 });
 await check('轻松模式共享同一配方并隐藏专业变换参数',async()=>{
   await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作'}).click();await loaded();await page.getByRole('button',{name:'换背景',exact:true}).click();await expect(page.getByTestId('easy-background')).toBeVisible();
   await expect(page.getByLabel('模型蒙版旋转',{exact:true})).toHaveCount(0);await expect(page.getByLabel('模型蒙版等比缩放',{exact:true})).toHaveCount(0);assert.deepEqual(await currentRecipe(portrait),savedPortrait.currentRevision.recipe);
   await page.screenshot({path:path.join(evidenceDir,'easy-shared.png')});return{shared:true,professionalControlsHidden:true};
 });
 await check('专业窄窗口可操作且横向不溢出',async()=>{
   await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室'}).click();await openMasks();await locate();await page.setViewportSize({width:1100,height:760});await ready();
   await page.getByLabel('模型蒙版旋转',{exact:true}).scrollIntoViewIfNeeded();await expect(page.getByLabel('模型蒙版旋转',{exact:true})).toBeInViewport();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('studio-1100');await page.setViewportSize({width:1440,height:900});await finish();return{width:1100,height:760};
 });
 await check('横幅实拍90度旋转与50%缩放的全尺寸验收',async()=>{
   await open(wide,'studio');await openMasks();await page.getByRole('button',{name:'AI 识别主体',exact:true}).click();await until(async()=> (await draft(wide.id))?.recipe.localAdjustments.length);await locate();await field('模型蒙版旋转',90);await field('模型蒙版等比缩放',50);await ready();await screenshot('wide-90deg');await finish();await page.getByTestId('preview-quality').selectOption('EXACT');await preview(wide.id);const saved=await save(wide),output=await exported(wide.id,saved.currentRevisionId,path.join(runDir,'wide-affine.png'));
   const stats=oracle(wide,saved,output);report.records.push({photoId:wide.id,recipe:saved.currentRevision.recipe,...output,stats});return stats;
 });
 await check('重启恢复保存配方，导出逐像素一致',async()=>{
   await stop();await start();await page.reload({waitUntil:'networkidle'});const p=await api('/photos/'+portrait.id);assert.equal(p.currentRevisionId,savedPortrait.currentRevisionId);assert.deepEqual(p.currentRevision.recipe,savedPortrait.currentRevision.recipe);const replay=await exported(p.id,p.currentRevisionId,path.join(runDir,'restarted.png'));return imageCheck('identical',transformedOutput.file,replay.file);
 });
 const resources=spawnSync(python,['-X','utf8',path.join(root,'scripts/r23-quality-images.py'),'resources',path.join(runDir,'data/app.db')],{cwd:root,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(resources.status,0,resources.stderr);report.resources=JSON.parse(resources.stdout);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R29 acceptance failed');console.log(reportName+': passed');
