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

const reportName = 'r34-repair-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r34-repair-' + Date.now());
const evidenceDir = path.join(root, 'verification/r34-web');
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
  scope:'R34 isolated production web: easy local clone repair, visible sample movement, draft/history, cancellation, mode separation, real export and restart.', checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[]};
let launcher, browser, page, logFd, nonce, projectId, run;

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



const current=async p=>(await draft(p.id))?.recipe??(await api('/photos/'+p.id)).currentRevision.recipe;
const layers=p=>current(p).then(r=>r.localAdjustments);
const spot=async p=>(await layers(p)).find(l=>l.kind==='LOCAL_HEAL');
const repair=()=>page.getByTestId('easy-repair');
const shot=async name=>page.screenshot({path:path.join(evidenceDir,name+'.png')});
async function framePoint(x,y) {const frame=page.getByTestId('mask-image-frame');await expect(frame).toBeVisible();const b=await frame.boundingBox();assert.ok(b);return {x:b.x+b.width*x,y:b.y+b.height*y};}
async function dragRange(a,b) {const start=await framePoint(...a),end=await framePoint(...b);await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:8});await page.mouse.up();}
async function clickPoint(x,y){const p=await framePoint(x,y);await page.mouse.click(p.x,p.y);}
async function undo(p,before){await repair().getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=>JSON.stringify(await current(p))===JSON.stringify(before));}
async function rangeValue(label,value){const el=repair().getByLabel(label,{exact:true});await expect(el).toBeEnabled();await el.evaluate((e,v)=>{e.value=String(v);e.dispatchEvent(new Event('input',{bubbles:true}));},value);}
async function enter(p){await open(p,'creative');if(!await repair().isVisible())await page.getByRole('button',{name:'消除',exact:true}).click();await expect(repair()).toBeVisible();}
let fixtures,photos,mark,other,portrait,baseline,edited,saved,exactRecipe;
try{
 fixtures=[JSON.parse(fs.readFileSync(path.join(root,'verification/r23-samples/manifest.json'),'utf8')).samples.find(s=>s.filename==='golden-hour.arw')];for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);report.sources=fixtures;
 const made=spawnSync(python,[path.join(root,'scripts/r34-repair-fixtures.py'),'generate',runDir],{windowsHide:true,encoding:'utf8'});assert.equal(made.status,0,made.stderr);report.generatedFixtures=JSON.parse(made.stdout);
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{if(r.status()>=400){const u=new URL(r.url());if(r.status()===404&&r.request().method()==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(u.pathname))return;report.unexpectedHttpErrors.push({url:r.url(),status:r.status()});}if(r.url().endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url:r.url(),ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));});
 await check('真实导入与轻松消除独立入口，无自动改图或专业参数',async()=>{
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R34 点状修补验收');await page.locator('input[type=file]').setInputFiles([path.join(root,fixtures[0].localPath),path.join(runDir,'repair-mark.png'),path.join(runDir,'repair-other.png')]);await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
  photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===3&&p.every(x=>x.importState==='READY')&&p;},420000);await page.getByRole('button',{name:'完成',exact:true}).click();mark=photos.find(p=>p.displayName==='repair-mark.png');other=photos.find(p=>p.displayName==='repair-other.png');portrait=photos.find(p=>p.displayName==='golden-hour.arw');report.imported=photos;
  baseline=await exported(mark.id,mark.currentRevisionId,path.join(runDir,'baseline.png'));await enter(mark);assert.equal((await layers(mark)).length,0);await expect(page.locator('.creative-category-row').getByRole('button',{name:'仿制修补',exact:true})).toHaveCount(0);await expect(repair().getByLabel('取样偏移 X',{exact:true})).toHaveCount(0);await expect(repair()).toContainText('不是生成式');await shot('easy-empty');return {singleEntry:true,enteredWithoutMutation:true};
 });
 await check('画布圈定小瑕疵、选择干净纹理与实时强度草稿',async()=>{
  await repair().getByTestId('repair-new').click();await until(async()=>!!(await spot(mark)));assert.equal((await spot(mark)).params.sourceOffsetX,0);assert.equal((await spot(mark)).params.sourceOffsetY,0);await dragRange([.46,.445],[.54,.555]);await until(async()=>Math.abs((await spot(mark)).mask.x1-.46)<.003);await expect(page.getByTestId('repair-source')).toBeVisible();await clickPoint(.65,.5);await until(async()=>Math.abs((await spot(mark)).params.sourceOffsetX-.15)<.003);await expect(page.getByTestId('repair-source-guide')).toBeVisible();await expect(page.getByLabel('画布蒙版工具',{exact:true})).toHaveCount(0);await shot('easy-sample');
  await repair().getByTestId('repair-result').click();await page.getByTestId('preview-quality').selectOption('EXACT');await preview(mark.id);const before=await current(mark);await rangeValue('修补强度',42);await until(async()=>(await spot(mark)).params.amount===.42);await preview(mark.id);const low=await current(mark);await undo(mark,before);await repair().getByRole('button',{name:'重做草稿操作',exact:true}).click();await until(async()=>JSON.stringify(await current(mark))===JSON.stringify(low));await rangeValue('修补强度',100);await until(async()=>(await spot(mark)).params.amount===1);await preview(mark.id);await shot('easy-result');return {immediateDraft:true,undoRedoExact:true};
 });
 await check('可移动取样点、键盘微调、Esc取消与空格平移隔离',async()=>{
  await repair().getByTestId('repair-sample').click();await clickPoint(.65,.5);const before=await current(mark),handle=page.getByTestId('repair-source');const b=await handle.boundingBox();assert.ok(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+55,b.y+25,{steps:5});await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await current(mark),before);
  await handle.focus();await page.keyboard.press('ArrowRight');await until(async()=>Math.abs((await spot(mark)).params.sourceOffsetX-before.localAdjustments[0].params.sourceOffsetX-1/800)<1e-8);await undo(mark,before);
  const center=await framePoint(.5,.5);await page.locator('.canvas-stage').focus();await page.keyboard.down('Space');await page.mouse.move(center.x,center.y);await page.mouse.down();await page.mouse.move(center.x+35,center.y+20,{steps:5});await page.mouse.up();await page.keyboard.up('Space');assert.deepEqual(await current(mark),before);await page.getByRole('button',{name:'适应',exact:true}).click();
  const source=await framePoint(.65,.5),dest=await framePoint(.68,.49);await page.mouse.move(source.x,source.y);await page.mouse.down();await page.mouse.move(dest.x,dest.y,{steps:5});await page.mouse.up();await until(async()=>Math.abs((await spot(mark)).params.sourceOffsetX-.18)<.003);await undo(mark,before);await repair().getByTestId('repair-result').click();await preview(mark.id);return {escapeUnchanged:true,arrowOneSourcePixel:true,spaceUnchanged:true,dragUndoExact:true};
 });
 await check('未完成取样切图不误写，删除新修补可撤销',async()=>{
  await repair().getByTestId('repair-sample').click();const before=await current(mark);const source=await framePoint(.65,.5),dest=await framePoint(.72,.52);await page.mouse.move(source.x,source.y);await page.mouse.down();await page.mouse.move(dest.x,dest.y,{steps:5});await page.goto(base+'/#/creative/'+projectId+'?photoId='+other.id,{waitUntil:'networkidle'});await page.mouse.up();await loaded();assert.deepEqual(await current(mark),before);assert.equal((await layers(other)).length,0);
  await enter(mark);await repair().getByTestId('repair-new').click();await until(async()=>(await layers(mark)).length===2);await repair().getByTestId('repair-remove').click();await until(async()=>(await layers(mark)).length===1);await repair().getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=>(await layers(mark)).length===2);await repair().getByRole('button',{name:'重做草稿操作',exact:true}).click();await until(async()=>(await layers(mark)).length===1);assert.deepEqual(await current(mark),before);return {lateGestureDiscarded:true,otherPhotoUntouched:true,deleteUndoRedo:true};
 });
 await check('双模式共享修补，专业保留图层和取样偏移',async()=>{
  const before=await current(mark);await open(mark,'studio');await page.getByRole('button',{name:'手动妆发与修补',exact:true}).click();await page.getByRole('button',{name:/选择仿制修补.*蒙版 1/}).click();
  await expect(page.getByLabel('取样偏移 X',{exact:true})).toBeVisible();assert.deepEqual(await current(mark),before);await shot('studio-shared-repair');await enter(mark);assert.deepEqual(await current(mark),before);await repair().getByTestId('repair-result').click();await preview(mark.id);return {recipeShared:true,professionalOffsetsVisible:true,easyOffsetsHidden:true};
 });
 await check('保存版本与真实PNG像素：瑕疵消除、范围外保持不变',async()=>{
  exactRecipe=await current(mark);saved=await save(mark);assert.deepEqual(saved.currentRevision.recipe,exactRecipe);edited=await exported(mark.id,saved.currentRevisionId,path.join(runDir,'repaired.png'));const recipeFile=path.join(runDir,'repair-recipe.json');fs.writeFileSync(recipeFile,JSON.stringify(exactRecipe));const checked=spawnSync(python,[path.join(root,'scripts/r34-repair-fixtures.py'),'check',baseline.file,edited.file,recipeFile,evidenceDir],{windowsHide:true,encoding:'utf8'});assert.equal(checked.status,0,checked.stderr||checked.stdout);report.pixelCheck=JSON.parse(checked.stdout);report.records.push({photoId:mark.id,recipe:exactRecipe,output:relative(edited.file)});
  await page.setViewportSize({width:1100,height:760});await expect(repair().getByTestId('repair-new')).toBeVisible();await expect(repair().getByLabel('修补强度',{exact:true})).toBeVisible();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));await shot('easy-narrow');await page.setViewportSize({width:1440,height:900});return report.pixelCheck;
 });
 await check('真实RAW新建主体无额外羽化，轻松模式说明边缘限制',async()=>{
  await open(portrait,'creative');await page.getByRole('button',{name:'换背景',exact:true}).click();await page.getByRole('button',{name:'一键抠出人像'}).click();await until(async()=>(await current(portrait)).background.mode==='TRANSPARENT');assert.equal((await layers(portrait)).find(l=>l.mask.kind==='ALPHA').mask.feather,0);await preview(portrait.id);await shot('easy-new-subject');const p=await save(portrait),output=await exported(portrait.id,p.currentRevisionId,path.join(runDir,'raw-zero-feather.png'));report.records.push({photoId:portrait.id,recipe:p.currentRevision.recipe,output:relative(output.file)});return {newSubjectExtraFeather:0,rawExact:true};
 });
 await check('网页实际下载与重启后的修补历史逐像素一致',async()=>{
  await enter(mark);await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await pending).json()).data;for(const item of batch.items)await finished(item.jobId);
  const card=page.locator('[data-batch-id="'+batch.id+'"]'),link=card.getByRole('button',{name:/一键下载 ZIP/}).or(card.getByRole('link',{name:/一键下载 ZIP/}));await expect(link).toBeEnabled({timeout:30000});const download=page.waitForEvent('download');await link.click();const file=await download,zip=path.join(runDir,'repair-export.zip');await file.saveAs(zip);assert.equal(await file.failure(),null);const manifest=path.join(runDir,'zip-check.json');fs.writeFileSync(manifest,JSON.stringify({file:zip,batch:await api('/export-batches/'+batch.id)}));const checked=spawnSync(python,[path.join(root,'scripts/verify-export-zip.py'),manifest],{windowsHide:true,encoding:'utf8'});assert.equal(checked.status,0,checked.stderr);
  await stop();await start();await page.reload({waitUntil:'networkidle'});const restored=await api('/photos/'+mark.id);assert.deepEqual(restored.currentRevision.recipe,exactRecipe);const replay=await exported(mark.id,restored.currentRevisionId,path.join(runDir,'repair-restarted.png'));imageCheck('identical',edited.file,replay.file);return {zipSha256:hash(zip),restartExact:true};
 });
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R34 acceptance failed');console.log(reportName+': passed');
