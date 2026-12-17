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

const reportName = 'r30-parametric-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r30-parametric-' + Date.now());
const evidenceDir = path.join(root, 'verification/r30-web');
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
  scope:'R30 isolated production web: zero-default per-person facial/body controls, canvas anchors, immediate draft, mode distinction, full-size export and restart.', checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[]};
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
 fixtures=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8')).samples.filter(s=>['closed-eyes-event.jpg','profile-woman.jpg','group-four.jpg','profile-man.jpg'].includes(s.filename));assert.equal(fixtures.length,4);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);report.sources=fixtures;
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v])),
 ...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/models'))).map(([k,v])=>['worker/models/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{if(r.status()>=400){const u=new URL(r.url());if(r.status()===404&&r.request().method()==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(u.pathname))return;report.unexpectedHttpErrors.push({url:r.url(),status:r.status()});}
 if(r.url().endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url:r.url(),ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));});
 await check('网页导入4张实拍原件',async()=>{
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R30 五官与身体参数验收');await page.locator('input[type=file]').setInputFiles(fixtures.map(s=>path.join(root,s.localPath)));await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
  photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===4&&p.every(x=>x.importState==='READY')&&p;},420000);await page.getByRole('button',{name:'完成',exact:true}).click();report.imported=photos;return {count:photos.length};
 });
 const portrait=photos.find(p=>p.displayName==='closed-eyes-event.jpg'),body=photos.find(p=>p.displayName==='profile-woman.jpg'),group=photos.find(p=>p.displayName==='group-four.jpg'),profile=photos.find(p=>p.displayName==='profile-man.jpg');
 const currentRecipe=async p=>(await draft(p.id))?.recipe??(await api('/photos/'+p.id)).currentRevision.recipe;
 const controls=()=>page.getByRole('region',{name:'五官与身体参数',exact:true});
 const openPortrait=async()=>{const b=page.getByRole('button',{name:'人像精修',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();await expect(controls()).toBeVisible();};
 const field=async(name,value)=>{const el=page.getByLabel(name,{exact:true});await el.fill(String(value));await el.press('Tab');};
 const screenshot=async name=>{await page.screenshot({path:path.join(evidenceDir,name+'.png')});};
 const select=async(p,feature)=>{const t=(await currentRecipe(p)).geometry.targets.find(t=>t.feature===feature);assert.ok(t);await page.getByLabel('选择参数目标',{exact:true}).selectOption(t.id);return t;};
 const oracle=(p,saved,output,baseline)=>{const recipeFile=path.join(runDir,p.id+'-recipe.json');fs.writeFileSync(recipeFile,JSON.stringify(saved.currentRevision.recipe,null,2));const r=spawnSync(python,['-X','utf8',path.join(root,'scripts/r30-parametric-oracle.py'),baseline.file,recipeFile,output.file,path.join(evidenceDir,p.id)],{cwd:root,windowsHide:true,encoding:'utf8',timeout:180000});assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout);};
 let portraitBase,portraitOutput,portraitSaved,bodyBase,groupBase;
 await check('真实478点定位创建7个零强度目标，导出与原始基线完全一致',async()=>{
   await open(portrait,'studio');await openPortrait();assert.ok((await api('/system/capabilities')).tools.some(t=>t.toolId==='PARAMETRIC_RESHAPE'&&t.availability==='READY'));
   portraitBase=await exported(portrait.id,portrait.currentRevisionId,path.join(runDir,'portrait-baseline.png'));
   await page.getByRole('button',{name:'定位五官',exact:true}).click();await until(async()=> (await currentRecipe(portrait)).geometry.targets.length===7);const r=await currentRecipe(portrait);assert.ok(r.geometry.targets.every(t=>t.amount===0));
   await page.getByTestId('preview-quality').selectOption('EXACT');await preview(portrait.id);const saved=await save(portrait),out=await exported(portrait.id,saved.currentRevisionId,path.join(runDir,'portrait-zero.png'));return imageCheck('identical',portraitBase.file,out.file);
 });
 await check('脸宽和眼宽即时草稿、撤销重做并更新精确预览',async()=>{
   await select(portrait,'FACE_WIDTH');await field('脸宽数值',-35);await until(async()=> (await currentRecipe(portrait)).geometry.targets[0].amount===-.35);await preview(portrait.id);
   const eye=await select(portrait,'EYE_WIDTH');await field('眼睛宽度数值',25);await until(async()=> (await currentRecipe(portrait)).geometry.targets.find(t=>t.id===eye.id).amount===.25);
   await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=> (await currentRecipe(portrait)).geometry.targets.find(t=>t.id===eye.id).amount===0);
   await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await until(async()=> (await currentRecipe(portrait)).geometry.targets.find(t=>t.id===eye.id).amount===.25);await preview(portrait.id);await screenshot('studio-face-parameters');return {faceWidth:-.35,eyeWidth:.25};
 });
 await check('画布锚点拖动、键盘、Escape取消及原图坐标不变',async()=>{
   await select(portrait,'FACE_WIDTH');await page.getByRole('button',{name:'校准画布锚点',exact:true}).click();await expect(page.getByTestId('parametric-overlay')).toBeVisible();const recipeBefore=await currentRecipe(portrait),t=recipeBefore.geometry.targets[0],anchor=page.getByRole('button',{name:'调整锚点 1',exact:true});
   await anchor.focus();await anchor.press('ArrowRight');await until(async()=>Math.abs((await currentRecipe(portrait)).geometry.targets[0].anchors[0][0]-t.anchors[0][0]-1/(portrait.width-1))<1e-10);
   await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=>JSON.stringify((await currentRecipe(portrait)).geometry.targets[0].anchors)===JSON.stringify(t.anchors));
   const frame=await page.getByTestId('mask-image-frame').boundingBox(),a=await anchor.boundingBox();assert.ok(frame&&a);await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(a.x+a.width/2+frame.width*.012,a.y+a.height/2,{steps:6});await page.mouse.up();await until(async()=>Math.abs((await currentRecipe(portrait)).geometry.targets[0].anchors[0][0]-t.anchors[0][0]-.012)<.002);
   const after=await currentRecipe(portrait),b=await anchor.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+30,b.y+b.height/2);await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await currentRecipe(portrait),after);await screenshot('studio-anchor-calibration');
   await page.getByRole('button',{name:'完成锚点校准，查看结果',exact:true}).click();await preview(portrait.id);return {anchor:after.geometry.targets[0].anchors[0]};
 });
 await check('保存和全尺寸导出与独立几何参照一致',async()=>{
   portraitSaved=await save(portrait);portraitOutput=await exported(portrait.id,portraitSaved.currentRevisionId,path.join(runDir,'portrait-shaped.png'));const stats=oracle(portrait,portraitSaved,portraitOutput,portraitBase);report.records.push({photoId:portrait.id,recipe:portraitSaved.currentRevision.recipe,output:portraitOutput,baseline:portraitBase,stats});return stats;
 });
 await check('轻松创作仅显示自然微调，共享专业草稿',async()=>{
   await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作'}).click();await loaded();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByRole('region',{name:'自然微调',exact:true})).toBeVisible();await expect(page.getByLabel('脸宽强度',{exact:true})).toBeVisible();await expect(page.getByLabel('眼睛宽度强度',{exact:true})).toBeVisible();await expect(page.getByLabel('选择参数目标')).toHaveCount(0);await expect(page.getByLabel('身体调整部位')).toHaveCount(0);await expect(page.getByRole('button',{name:'校准画布锚点',exact:true})).toHaveCount(0);assert.deepEqual(await currentRecipe(portrait),portraitSaved.currentRevision.recipe);await page.getByLabel('脸宽强度',{exact:true}).fill('-30');await until(async()=> (await currentRecipe(portrait)).geometry.targets[0].amount===-.3);await preview(portrait.id);await screenshot('easy-natural-controls');await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=> (await currentRecipe(portrait)).geometry.targets[0].amount===-.35);return{distinct:true,sharedDraft:true};
 });
 await check('手动身体目标可定位、校准和独立导出',async()=>{
   await open(body,'studio');await openPortrait();bodyBase=await exported(body.id,body.currentRevisionId,path.join(runDir,'body-baseline.png'));await page.getByLabel('身体调整部位').selectOption('WAIST');await page.getByRole('button',{name:'添加手动身体目标',exact:true}).click();await expect(page.getByTestId('parametric-overlay')).toBeVisible();
   const frame=await page.getByTestId('mask-image-frame').boundingBox();for(const [i,x,y]of [[0,.25,.72],[1,.69,.72]]){const a=await page.getByRole('button',{name:'调整锚点 '+(i+1),exact:true}).boundingBox();await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(frame.x+frame.width*x,frame.y+frame.height*y,{steps:6});await page.mouse.up();}
   await field('腰宽数值',-30);await screenshot('studio-body-anchors');await page.getByRole('button',{name:'完成锚点校准，查看结果',exact:true}).click();await page.getByTestId('preview-quality').selectOption('EXACT');await preview(body.id);const saved=await save(body),output=await exported(body.id,saved.currentRevisionId,path.join(runDir,'body-shaped.png'));const stats=oracle(body,saved,output,bodyBase);report.records.push({photoId:body.id,recipe:saved.currentRevision.recipe,output,baseline:bodyBase,stats});await screenshot('studio-body-result');return stats;
 });
 await check('6人合照按人物添加，几何支持范围外像素不改变',async()=>{
   await open(group,'studio');await openPortrait();groupBase=await exported(group.id,group.currentRevisionId,path.join(runDir,'group-baseline.png'));await page.getByRole('button',{name:'定位五官',exact:true}).click();await expect(controls().getByRole('alert')).toContainText('32',{timeout:120000});assert.equal((await currentRecipe(group)).geometry.targets.length,0);const opts=await page.getByLabel('选择定位人物').locator('option').evaluateAll(nodes=>nodes.map(n=>({value:n.value,text:n.textContent})));assert.ok(opts.length>=5);await page.getByLabel('选择定位人物').selectOption(opts[0].value);await page.getByRole('button',{name:'添加此人物参数',exact:true}).click();await until(async()=> (await currentRecipe(group)).geometry.targets.length===7);await field('脸宽数值',-30);await page.getByTestId('preview-quality').selectOption('EXACT');await preview(group.id);const saved=await save(group),output=await exported(group.id,saved.currentRevisionId,path.join(runDir,'group-shaped.png'));const stats=oracle(group,saved,output,groupBase);report.records.push({photoId:group.id,recipe:saved.currentRevision.recipe,output,baseline:groupBase,stats});await screenshot('studio-group-selection');return{...stats,detectedPeople:opts.length,selectedPerson:opts[0].value};
 });
 await check('不可靠侧脸无自动改动，仍可手动定位身体',async()=>{
   await open(profile,'studio');await openPortrait();const before=await currentRecipe(profile);await page.getByRole('button',{name:'定位五官',exact:true}).click();await expect(controls().getByRole('status').filter({hasText:'没有可用的精细人脸锚点'})).toBeVisible({timeout:120000});assert.deepEqual(await currentRecipe(profile),before);return{unchanged:true};
 });
 await check('1100宽度布局可操作且无横向溢出',async()=>{
   await open(body,'studio');await openPortrait();await page.setViewportSize({width:1100,height:760});await page.getByLabel('腰宽数值').scrollIntoViewIfNeeded();await expect(page.getByLabel('腰宽数值')).toBeInViewport();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('studio-1100');await page.setViewportSize({width:1440,height:900});return{width:1100,height:760};
 });
 await check('服务重启后配方和全尺寸导出完全一致',async()=>{
   await stop();await start();await page.reload({waitUntil:'networkidle'});const p=await api('/photos/'+portrait.id);assert.equal(p.currentRevisionId,portraitSaved.currentRevisionId);assert.deepEqual(p.currentRevision.recipe,portraitSaved.currentRevision.recipe);const replay=await exported(p.id,p.currentRevisionId,path.join(runDir,'restarted.png'));return imageCheck('identical',portraitOutput.file,replay.file);
 });
 const resources=spawnSync(python,['-X','utf8',path.join(root,'scripts/r23-quality-images.py'),'resources',path.join(runDir,'data/app.db')],{cwd:root,windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(resources.status,0,resources.stderr);report.resources=JSON.parse(resources.stdout);
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R30 acceptance failed');console.log(reportName+': passed');
