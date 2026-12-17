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

const reportName = 'r35-portrait-e2e.json';
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r35-portrait-' + Date.now());
const evidenceDir = path.join(root, 'verification/r35-web');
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
  scope:'R35 isolated production web: manual portrait details, empty coverage, immediate drafts, brush scope, shared modes, export and restart.', checks:[], records:[], pageErrors:[], unexpectedHttpErrors:[]};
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
  ownedProcesses=captureOwned();assert.ok(ownedProcesses.some(p=>p.ProcessId===launcher.pid));
}
// Capture only process identity fields, never command lines or environment secrets.
function processSnapshot() {
  const command = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress";
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,'Cannot verify owned process identities: '+result.stderr);
  return JSON.parse(result.stdout.replace(/^\uFEFF/,''));
}
let ownedProcesses=[];
function captureOwned() {
  const all=processSnapshot(),parent=all.find(p=>p.ProcessId===launcher.pid);
  const original=ownedProcesses.find(p=>p.ProcessId===launcher.pid);
  if(!parent||(original&&parent.Started!==original.Started))return [];
  const found=new Map([[parent.ProcessId,parent]]);
  // Parent PID values outlive their original parent and can later be reused.
  // A child must have started at or after this specific parent's creation.
  for(let changed=true;changed;){changed=false;for(const p of all){const parent=found.get(p.ParentProcessId);if(parent&&p.Started>=parent.Started&&!found.has(p.ProcessId)){found.set(p.ProcessId,p);changed=true;}}}
  return [...found.values()];
}
async function stop() {
  if(!launcher)return;
  const active=launcher;
  const currentTree=captureOwned();
  const owned=new Map([...ownedProcesses,...currentTree].map(p=>[p.ProcessId+':'+p.Started,p]));
  const ended=currentTree.some(p=>p.ProcessId===active.pid)?spawnSync('taskkill',['/PID',String(active.pid),'/T','/F'],{windowsHide:true,encoding:'utf8',timeout:15000}):{status:0,stderr:'',skippedAlreadyExited:true};
  // Windows tree termination can report 128 after a descendant exits. Verify
  // every captured identity and the port instead of accepting that code alone.
  launcher=undefined;
  const deadline=Date.now()+20000;let remaining=[];
  do {
    remaining=processSnapshot().filter(p=>owned.has(p.ProcessId+':'+p.Started));
    if(!remaining.length)break;
    await delay(200);
  }while(Date.now()<deadline);
  report.serviceCleanup??=[];
  report.serviceCleanup.push({launcherPid:active.pid,taskkillExitCode:ended.status,ownedProcesses:[...owned.values()],remaining});
  assert.equal(remaining.length,0,'Owned service processes still running');
  assert.ok([0,128].includes(ended.status),'Unexpected taskkill failure: '+ended.stderr);
  await until(async()=>{try{await portFree();return true;}catch{return false;}},20000);
  ownedProcesses=[];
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
const details=()=>page.getByTestId('portrait-details');
const shot=async name=>{if(name.startsWith('professional-'))await details().evaluate(el=>el.scrollIntoView({block:'start'}));return page.screenshot({path:path.join(evidenceDir,name+'.png')});};
async function enter(p){await open(p,'studio');if(!await details().isVisible())await page.getByRole('button',{name:'人像精修',exact:true}).click();await expect(details()).toBeVisible();}
async function setRange(key,value){await details().getByTestId('portrait-detail-'+key).evaluate((e,v)=>{e.value=String(v);e.dispatchEvent(new Event('input',{bubbles:true}));},value);}
async function paint(a,b,radius){await page.getByLabel('画笔半径数值',{exact:true}).fill(String(radius*100));const frame=page.getByTestId('mask-image-frame');await expect(frame).toBeVisible();const box=await frame.boundingBox();assert.ok(box);await page.mouse.move(box.x+box.width*a[0],box.y+box.height*a[1]);await page.mouse.down();await page.mouse.move(box.x+box.width*b[0],box.y+box.height*b[1],{steps:8});await page.mouse.up();const selected=await details().getByTestId('portrait-detail-layer').inputValue();const id=new URL(page.url()).hash.match(/photoId=([^&]+)/)?.[1];assert.ok(id);await until(async()=>{const l=(await draft(id))?.recipe.localAdjustments.find(l=>l.id===selected);const s=l?.mask.strokes.at(-1);return s&&s.mode==='ADD'&&Math.abs(s.radius-radius)<1e-6&&s.opacity>0&&Math.hypot(s.points[0][0]-a[0],s.points[0][1]-a[1])<.004&&Math.hypot(s.points.at(-1)[0]-b[0],s.points.at(-1)[1]-b[1])<.004;});}
async function view(p){await details().getByTestId('portrait-detail-view').click();await preview(p.id);}
async function select(p,kind){const layer=(await layers(p)).find(l=>l.id.startsWith('manual-portrait-'+kind+'-'));assert.ok(layer);await details().getByTestId('portrait-detail-layer').selectOption(layer.id);return layer;}
function checkPixels(before,after,recipe,mode){const recipeFile=path.join(runDir,mode+'-recipe.json');fs.writeFileSync(recipeFile,JSON.stringify(recipe));const result=spawnSync(python,[path.join(root,'scripts/r35-detail-images.py'),'check',before,after,recipeFile,evidenceDir,mode],{windowsHide:true,encoding:'utf8',timeout:120000});assert.equal(result.status,0,result.stderr||result.stdout);return JSON.parse(result.stdout);}
let fixtures,photos,target,portrait,baseline,realBaseline,edited,realEdited,exactRecipe,realRecipe;
try{
 fixtures=[{localPath:'verification/r25-samples/group-four.jpg',sha256:'a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c'}];for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);report.sources=fixtures;
 const made=spawnSync(python,[path.join(root,'scripts/r35-detail-images.py'),'generate',runDir],{windowsHide:true,encoding:'utf8'});assert.equal(made.status,0,made.stderr);report.generatedFixtures=JSON.parse(made.stdout);
 report.runtimeFileHashes={'backend/target/studio-backend-0.1.0.jar':hash(path.join(root,'backend/target/studio-backend-0.1.0.jar')),...Object.fromEntries(Object.entries(fingerprint(path.join(root,'worker/studio_worker'))).filter(([k])=>k.endsWith('.py')).map(([k,v])=>['worker/studio_worker/'+k,v]))};
 logFd=fs.openSync(path.join(runDir,'launcher.log'),'a');await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await(await browser.newContext({viewport:{width:1440,height:900}})).newPage();page.setDefaultTimeout(20000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('response',r=>{if(r.status()>=400){const u=new URL(r.url());if(r.status()===404&&r.request().method()==='GET'&&/\/photos\/[^/]+\/face-(detections|landmarks)$/.test(u.pathname))return;report.unexpectedHttpErrors.push({url:r.url(),status:r.status()});}if(r.url().endsWith('/draft-previews')&&r.ok())void r.json().then(b=>tickets.push({url:r.url(),ticket:b.data,request:r.request().postDataJSON()})).catch(e=>report.pageErrors.push(e.message));});
 await check('真实导入、专业入口及轻松模式差异',async()=>{
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R35 人像细节验收');await page.locator('input[type=file]').setInputFiles([path.join(runDir,'detail-targets.png'),path.join(root,fixtures[0].localPath)]);await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:420000});projectId=(await api('/projects')).items[0].id;
  photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===2&&p.every(x=>x.importState==='READY')&&p;},420000);await page.getByRole('button',{name:'完成',exact:true}).click();target=photos.find(p=>p.displayName==='detail-targets.png');portrait=photos.find(p=>p.displayName==='group-four.jpg');report.imported=photos;
  baseline=await exported(target.id,target.currentRevisionId,path.join(runDir,'baseline.png'));realBaseline=await exported(portrait.id,portrait.currentRevisionId,path.join(runDir,'real-baseline.png'));await open(target,'creative');await expect(details()).toHaveCount(0);await enter(target);await expect(details()).toContainText('手工涂选');assert.equal((await layers(target)).length,0);await shot('professional-empty');return {professionalOnly:true,enteredWithoutMutation:true};
 });
 await check('三个空白区域保存和导出均不改变任何像素',async()=>{
  for(const kind of ['teeth','eyes','blush']){await details().getByTestId('portrait-detail-add-'+kind).click();await expect(details().getByTestId('portrait-detail-empty')).toBeVisible();}
  assert.equal((await layers(target)).length,3);assert.ok((await layers(target)).every(l=>l.mask.strokes.length===0));await view(target);const p=await save(target),empty=await exported(target.id,p.currentRevisionId,path.join(runDir,'empty.png'));const equal=imageCheck('identical',baseline.file,empty.file);return {emptyLayers:3,pixelCheck:equal};
 });
 await check('绘制牙齿眼睛腮红、参数即时草稿与撤销重做',async()=>{
  for(const [kind,a,b,radius] of [['teeth',[.28,.5],[.32,.5],.035],['eyes',[.48,.5],[.52,.5],.035],['blush',[.68,.5],[.72,.5],.045]]){await select(target,kind);await paint(a,b,radius);await until(async()=>(await layers(target)).find(l=>l.id.startsWith('manual-portrait-'+kind+'-')).mask.strokes.length===1);}
  const before=await current(target);await setRange('amount',.35);await until(async()=>(await layers(target))[2].params.amount===.35);const after=await current(target);await page.getByLabel('撤销草稿操作',{exact:true}).click();await until(async()=>JSON.stringify(await current(target))===JSON.stringify(before));await page.getByLabel('重做草稿操作',{exact:true}).click();await until(async()=>JSON.stringify(await current(target))===JSON.stringify(after));await view(target);await shot('professional-painted');return {immediateDraft:true,undoRedoExact:true};
 });
 await check('涂选取消与跨照片草稿隔离',async()=>{
  await select(target,'teeth');const before=await current(target);const f=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(f);await page.mouse.move(f.x+f.width*.1,f.y+f.height*.2);await page.mouse.down();await page.mouse.move(f.x+f.width*.2,f.y+f.height*.25,{steps:3});await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await current(target),before);await details().getByTestId('portrait-detail-view').click();await preview(target.id);await enter(portrait);assert.equal((await layers(portrait)).length,0);await enter(target);assert.deepEqual(await current(target),before);await select(target,'blush');await view(target);return {escapePreservesDraft:true,photoIsolation:true};
 });
 await check('合成样张真实PNG方向正确、笔画范围外零变化',async()=>{
  exactRecipe=await current(target);const saved=await save(target);assert.deepEqual(saved.currentRevision.recipe,exactRecipe);edited=await exported(target.id,saved.currentRevisionId,path.join(runDir,'edited.png'));report.syntheticPixels=checkPixels(baseline.file,edited.file,exactRecipe,'synthetic');report.records.push({photoId:target.id,recipe:exactRecipe,output:relative(edited.file)});return report.syntheticPixels;
 });
 await check('实拍多人照片小范围人工精修及原生裁切',async()=>{
  await enter(portrait);for(const [kind,a,b,radius] of [['teeth',[.480,.448],[.493,.448],.003],['eyes',[.489,.383],[.498,.381],.003],['blush',[.520,.420],[.535,.425],.02]]){await details().getByTestId('portrait-detail-add-'+kind).click();await paint(a,b,radius);}
  await view(portrait);realRecipe=await current(portrait);const saved=await save(portrait);realEdited=await exported(portrait.id,saved.currentRevisionId,path.join(runDir,'real-edited.png'));report.realPixels=checkPixels(realBaseline.file,realEdited.file,realRecipe,'real');report.records.push({photoId:portrait.id,recipe:realRecipe,output:relative(realEdited.file)});await shot('professional-real');await page.setViewportSize({width:1100,height:760});await expect(details()).toBeVisible();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));await shot('professional-narrow');await page.setViewportSize({width:1440,height:900});return report.realPixels;
 });
 await check('双模式共享结果、实际ZIP下载与重启后逐像素一致',async()=>{
  await open(target,'creative');await expect(details()).toHaveCount(0);assert.deepEqual(await current(target),exactRecipe);await shot('easy-shared-result');await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await pending).json()).data;for(const item of batch.items)await finished(item.jobId);
  const card=page.locator('[data-batch-id="'+batch.id+'"]'),link=card.getByRole('button',{name:/一键下载 ZIP/}).or(card.getByRole('link',{name:/一键下载 ZIP/}));await expect(link).toBeEnabled({timeout:30000});const download=page.waitForEvent('download');await link.click();const file=await download,zip=path.join(runDir,'portrait-export.zip');await file.saveAs(zip);assert.equal(await file.failure(),null);const manifest=path.join(runDir,'zip-check.json');fs.writeFileSync(manifest,JSON.stringify({file:zip,batch:await api('/export-batches/'+batch.id)}));const checked=spawnSync(python,[path.join(root,'scripts/verify-export-zip.py'),manifest],{windowsHide:true,encoding:'utf8'});assert.equal(checked.status,0,checked.stderr);
  await stop();await start();await page.reload({waitUntil:'networkidle'});for(const [p,recipe,output]of [[target,exactRecipe,edited],[portrait,realRecipe,realEdited]]){const restored=await api('/photos/'+p.id);assert.deepEqual(restored.currentRevision.recipe,recipe);const replay=await exported(p.id,restored.currentRevisionId,path.join(runDir,p.id+'-restarted.png'));imageCheck('identical',output.file,replay.file);}return {zipSha256:hash(zip),twoPhotosRestartExact:true,easyProfessionalControlsHidden:true};
 });
 await check('真实多人定位后，跨脸校准目标被拒绝且草稿保持',async()=>{
  await enter(portrait);const before=await current(portrait);assert.deepEqual(before,realRecipe);await page.getByRole('button',{name:'定位五官',exact:true}).click();
  const controls=page.getByRole('region',{name:'五官与身体参数',exact:true});let detectionEdits=1;
  await until(async()=>((await current(portrait)).geometry.targets.length>=14)||(await controls.getByRole('alert').textContent().catch(()=>''))?.includes('32'),120000);
  if((await current(portrait)).geometry.targets.length===0){
   assert.deepEqual(await current(portrait),before,'Capacity refusal must not mutate the recipe');
   const candidates=await page.getByLabel('选择定位人物',{exact:true}).locator('option').evaluateAll(nodes=>nodes.map(n=>n.value));assert.ok(candidates.length>=2);
   for(let i=0;i<2;i++){await page.getByLabel('选择定位人物',{exact:true}).selectOption(candidates[i]);await page.getByRole('button',{name:'添加此人物参数',exact:true}).click();await until(async()=>(await current(portrait)).geometry.targets.length===(i+1)*7,120000);}
   detectionEdits=2;
  }
  const targets=(await current(portrait)).geometry.targets,first=targets.find(t=>t.feature==='FACE_WIDTH'),neighbor=targets.find(t=>t.feature==='FACE_WIDTH'&&t.groupId!==first.groupId);assert.ok(first&&neighbor);await page.getByLabel('选择参数目标',{exact:true}).selectOption(first.id);await page.getByRole('button',{name:'校准画布锚点',exact:true}).click();await expect(page.getByTestId('parametric-overlay')).toBeVisible();
  const frame=await page.getByTestId('mask-image-frame').boundingBox(),anchor=await page.getByRole('button',{name:'调整锚点 1',exact:true}).boundingBox();assert.ok(frame&&anchor);const point=neighbor.anchors[0];await page.mouse.move(anchor.x+anchor.width/2,anchor.y+anchor.height/2);await page.mouse.down();await page.mouse.move(frame.x+frame.width*point[0],frame.y+frame.height*point[1],{steps:8});await page.mouse.up();await page.getByRole('button',{name:'完成锚点校准，查看结果',exact:true}).click();const calibrated=await current(portrait);assert.ok(Math.abs(calibrated.geometry.targets.find(t=>t.id===first.id).anchors[0][0]-point[0])<.003);const stored=await draft(portrait.id);
  await page.getByLabel('脸宽数值',{exact:true}).fill('50');const alert=page.getByRole('region',{name:'五官与身体参数',exact:true}).getByRole('alert');await expect(alert).toBeVisible();await expect(alert).toContainText(/拒绝|无法确认邻脸安全/);assert.deepEqual(await draft(portrait.id),stored);await shot('guard-rejected');const reason=await alert.textContent();await page.getByLabel('撤销草稿操作',{exact:true}).click();await until(async()=>JSON.stringify((await current(portrait)).geometry.targets)===JSON.stringify(targets));for(let i=0;i<detectionEdits;i++){await page.getByLabel('撤销草稿操作',{exact:true}).click();await until(async()=>(await current(portrait)).geometry.targets.length===targets.length-(i+1)*(targets.length/detectionEdits));}await until(async()=>JSON.stringify(await current(portrait))===JSON.stringify(before));return {detectionEdits,detectedGroups:new Set(targets.map(t=>t.groupId)).size,reason,declinedWriteUnchanged:true,undoHistoryUnpolluted:true};
 });
 for(const s of fixtures)assert.equal(hash(path.join(root,s.localPath)),s.sha256);for(const [f,h]of Object.entries(report.runtimeFileHashes))assert.equal(hash(path.join(root,f)),h,f+' changed');assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedHttpErrors,[]);report.status='passed';
}catch(e){report.status='failed';report.error=e.stack||e.message;if(page)await page.screenshot({path:path.join(runDir,'failure.png')}).catch(()=>{});throw e;}
finally{
 await browser?.close().catch(e=>{report.status='failed';report.cleanupError=String(e);});try{await stop();report.ownedServicesStopped=true;}catch(e){report.status='failed';report.cleanupError=String(e);}if(logFd!==undefined)fs.closeSync(logFd);
 try{assert.deepEqual(fingerprint(path.join(root,'data')),userDataBefore);report.userDataUnchanged=true;}catch(e){report.status='failed';report.userDataUnchanged=false;report.dataError=String(e);}report.finishedAt=new Date().toISOString();writeReport();
}
if(report.status!=='passed')throw Error(report.cleanupError||'R35 acceptance failed');console.log(reportName+': passed');
