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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r43-accessibility-live.mjs <full-web report.json>');
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-accessibility-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Production web keyboard navigation, focus restoration, shared draft invariance, inherited UI states and real worker outage',
  limits:['One generated geometric PNG; no portrait or RAW quality claim','Keyboard and semantic assertions, no screen-reader user study','U01-U12 subsets only; no original-resolution tile implementation'],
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
for (const [file, digest] of Object.entries(build.frontendInputs)) assert.equal(hash(path.resolve(root,file)),digest,'Build input: '+file);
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
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function openDetails(label,p=page) {const summary=p.locator('summary').filter({hasText:label});if(!await summary.locator('..').getAttribute('open').then(v=>v!==null))await summary.click();}
async function library(p=page) {if(!await p.locator('.library-panel').isVisible())await p.getByRole('button',{name:'显示图库',exact:true}).click();await expect(p.locator('.library-grid')).toBeVisible();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function gridCount(n,p=page) {await expect(p.locator('.library-grid .thumbnail-cell')).toHaveCount(n,{timeout:15000});}
async function saveOrganization(p=page) {const response=p.waitForResponse(r=>r.url().endsWith('/organization-batches')&&r.request().method()==='POST');await p.getByRole('button',{name:/^保存整理 ·/}).click();const r=await response;assert.ok(r.ok(),await r.text());await expect(p.getByRole('button',{name:/^保存整理 ·/})).toBeVisible();}


write();console.log('R43 accessibility run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(run,'canvas.png');const generated=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,ImageDraw;import sys;im=Image.new('RGB',(1200,800),'#dad5cc');d=ImageDraw.Draw(im);d.ellipse((300,100,900,700),fill='#be5036');im.save(sys.argv[1])",fixture],{windowsHide:true,encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);report.inputs=[{file:rel(fixture),sha256:hash(fixture),kind:'generated nonportrait'}];
  await start();browser=await chromium.launch({channel:'msedge',headless:true});page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);page.on('pageerror',e=>report.pageErrors.push(String(e)));
  let projectId,photoId,savedRevision;
  await check('U01 empty home has two entries and explicit licensed samples',async()=>{
    await page.goto(base+'/');await expect(page.getByRole('heading',{name:'开始一段新的创作'})).toBeVisible();await expect(page.locator('.mode-entry')).toHaveCount(2);await expect(page.locator('.recent-projects .project-card')).toHaveCount(0);assert.equal((await read('/projects')).items.length,0);
    await until('sample images decoded',()=>page.locator('.mode-entry img').evaluateAll(xs=>xs.length===2&&xs.every(i=>i.complete&&i.naturalWidth>0)));await screenshot('empty-home');return {projects:0,modeEntries:2};
  });
  await check('U01 U08 U12 empty editors have actionable imports and disabled export',async()=>{
    await page.locator('.creative-entry').click();await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.getByRole('button',{name:'导出',exact:true})).toBeDisabled();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.getByRole('button',{name:'导入',exact:true})).toBeEnabled();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await expect(page.locator('.editor-page.studio')).toBeVisible();await expect(page.locator('.inspector-panel')).toBeVisible();await expect(page.getByRole('button',{name:'导出',exact:true})).toBeDisabled();assert.equal((await read('/projects')).items.length,0);await screenshot('empty-studio');return {noImplicitProjects:true};
  });
  await check('U12 import validation, modal keyboard containment and focus return',async()=>{
    await page.getByRole('link',{name:'数码蛋挞首页'}).click();const trigger=page.getByRole('button',{name:'新建项目并导入',exact:true});await trigger.focus();await trigger.press('Enter');const d=page.getByRole('dialog',{name:'导入照片',exact:true});await expect(d).toBeVisible();await d.getByRole('button',{name:'导入照片',exact:true}).click();await expect(d.locator('.inline-error').first()).toBeVisible();
    const tabbables=d.locator('button:not([disabled]),input:not([disabled]),select:not([disabled])');await tabbables.last().focus();await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('dialog')),true);await tabbables.first().focus();await page.keyboard.press('Shift+Tab');assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('dialog')),true);await page.keyboard.press('Escape');await expect(d).toHaveCount(0);await expect(trigger).toBeFocused();assert.equal((await read('/projects')).items.length,0);return {validationBeforeCreation:true,focusRestored:true};
  });
  await check('U01 U03 real import, preview aspect ratio and recent photo',async()=>{
    await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R43 界面状态验收');await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;
    for(const id of imported.ingestJobIds)await until('ingest',async()=>{const j=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(j.state));return j.state==='SUCCEEDED';});await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();savedRevision=(await read('/photos/'+photoId)).currentRevisionId;
    const box=await page.locator('[data-testid="result-image-frame"] img').first().boundingBox();assert.ok(Math.abs(box.width/box.height-1.5)<0.01);await page.getByRole('link',{name:'数码蛋挞首页'}).click();await expect(page.getByRole('heading',{name:'最近编辑照片',exact:true})).toBeVisible();await page.locator('.recent-photo-list button').first().click();await image();return {projectId,photoId,width:box.width,height:box.height};
  });

  await check('A11Y-01 first Tab exposes jumps and every workspace destination receives focus',async()=>{
    await page.reload();await image();await page.keyboard.press('Tab');
    const jumps=page.getByRole('navigation',{name:'工作区快捷跳转'});
    await expect(jumps.getByRole('button',{name:'跳到画布',exact:true})).toBeFocused();
    assert.ok((await jumps.boundingBox()).y>=0);await screenshot('keyboard-jumps');
    for(const [name,region] of [['跳到画布','canvas'],['跳到编辑工具','tools'],['跳到图库','library'],['跳到胶片栏','filmstrip']]){
      await jumps.getByRole('button',{name,exact:true}).focus();await page.keyboard.press('Enter');
      await expect(page.locator(`[data-workspace-region="${region}"]`)).toBeFocused();
    }
    await expect(page.locator('.save-status')).toHaveText('已保存');
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    return {firstTabJump:true,regions:4,revisionUnchanged:true};
  });
  await check('A11Y-02 closing sidebars returns focus; Home End widths persist after reload',async()=>{
    await page.getByRole('button',{name:'收起图库',exact:true}).focus();await page.keyboard.press('Enter');
    await expect(page.getByRole('button',{name:'显示图库',exact:true})).toBeFocused();
    const jump=page.getByRole('button',{name:'跳到图库',exact:true});await jump.focus();await jump.press('Enter');
    await expect(page.locator('.library-panel')).toBeFocused();
    await page.getByRole('button',{name:'收起编辑面板',exact:true}).focus();await page.keyboard.press('Enter');
    await expect(page.getByRole('button',{name:'显示编辑面板',exact:true})).toBeFocused();
    await page.getByRole('button',{name:'跳到编辑工具',exact:true}).focus();await page.keyboard.press('Enter');
    const left=page.getByRole('separator',{name:'图库面板宽度',exact:true});
    const right=page.getByRole('separator',{name:'编辑面板宽度',exact:true});
    await left.focus();await left.press('Home');await expect(left).toHaveAttribute('aria-valuenow','192');
    await left.press('End');await expect(left).toHaveAttribute('aria-valuenow','280');
    await right.focus();await right.press('End');await expect(right).toHaveAttribute('aria-valuenow','360');
    await right.press('ArrowRight');await expect(right).toHaveAttribute('aria-valuenow','352');
    await page.reload();await image();await expect(left).toHaveAttribute('aria-valuenow','280');await expect(right).toHaveAttribute('aria-valuenow','352');
    await left.focus();for(let i=0;i<7;i++)await left.press('ArrowLeft');
    await right.focus();for(let i=0;i<6;i++)await right.press('ArrowRight');
    await expect(left).toHaveAttribute('aria-valuenow','224');await expect(right).toHaveAttribute('aria-valuenow','304');
    return {returnedFocus:2,persisted:{left:280,right:352},restored:{left:224,right:304}};
  });
  await check('A11Y-03 dialog Tab includes details summary and returns to its opener',async()=>{
    const trigger=page.getByRole('button',{name:'键盘操作',exact:true});await trigger.focus();await trigger.press('Enter');
    const dialog=page.getByRole('dialog',{name:'键盘操作',exact:true});await expect(dialog).toBeVisible();
    const close=dialog.getByRole('button',{name:'关闭对话框',exact:true});const summary=dialog.locator('summary');
    await expect(close).toBeFocused();await page.keyboard.press('Tab');await expect(summary).toBeFocused();
    await page.keyboard.press('Enter');await expect(dialog.locator('details')).toHaveAttribute('open','');
    await page.keyboard.press('Tab');await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');await expect(summary).toBeFocused();
    await page.keyboard.press('Control+s');assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    await screenshot('keyboard-help-studio');await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
    return {summaryInBothTabDirections:true,saveShortcutIgnoredInDialog:true,returnedFocus:true};
  });
  await check('A11Y-04 canvas pan keys and split endpoints change only the view',async()=>{
    const canvas=page.locator('.canvas-stage');const frame=page.locator('[data-testid="result-image-frame"]');
    await canvas.focus();await canvas.press('0');const initial=await frame.boundingBox();
    await canvas.press('ArrowRight');const first=await frame.boundingBox();assert.ok(Math.abs(first.x-initial.x-40)<1);
    await canvas.press('Shift+ArrowDown');const second=await frame.boundingBox();assert.ok(Math.abs(second.y-first.y-120)<1);
    await canvas.press('Control+ArrowLeft');const ignored=await frame.boundingBox();assert.ok(Math.abs(ignored.x-second.x)<1);
    await canvas.press('0');const fit=await frame.boundingBox();assert.ok(Math.abs(fit.x-initial.x)<1&&Math.abs(fit.y-initial.y)<1);
    await page.getByLabel('对比布局',{exact:true}).selectOption('split');const divider=page.getByRole('slider',{name:'原图与结果分割线'});
    await divider.focus();await divider.press('Home');await expect(divider).toHaveAttribute('aria-valuenow','0');
    await divider.press('PageUp');await expect(divider).toHaveAttribute('aria-valuenow','20');
    await divider.press('End');await expect(divider).toHaveAttribute('aria-valuenow','100');
    await divider.press('PageDown');await expect(divider).toHaveAttribute('aria-valuetext','原图 80%，当前结果 20%');
    await divider.press('Control+ArrowLeft');await expect(divider).toHaveAttribute('aria-valuenow','80');
    await page.getByLabel('对比布局',{exact:true}).selectOption('result');await expect(page.locator('.save-status')).toHaveText('已保存');
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    return {panPixels:[40,120],splitRange:[0,100],modifiedArrowIgnored:true,recipeUntouched:true};
  });
  await check('A11Y-05 original hold works with Enter and Space and clears on release or blur',async()=>{
    const button=page.getByRole('button',{name:'按住原图',exact:true});
    for(const key of ['Enter','Space']){
      await button.focus();await page.keyboard.down(key);
      await expect(page.locator('[data-testid="result-image-frame"]')).toHaveCount(0);
      await page.keyboard.up(key);await image();
    }
    await button.focus();await page.keyboard.down('Enter');await page.keyboard.press('Tab');await page.keyboard.up('Enter');await image();
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    return {holdKeys:2,blurClears:true,revisionUnchanged:true};
  });
  await check('A11Y-06 creative tools retain simple layout and collapse returns to selected category',async()=>{
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
    await expect(page.locator('.inspector-panel')).toHaveCount(0);
    const tool=page.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true});await tool.focus();await tool.press('Enter');
    await page.getByRole('button',{name:'收起工具参数',exact:true}).focus();await page.keyboard.press('Enter');await expect(tool).toBeFocused();await expect(tool).toHaveAttribute('aria-expanded','false');
    const jump=page.getByRole('button',{name:'跳到编辑工具',exact:true});await jump.focus();await jump.press('Enter');await expect(page.locator('.creative-category-row')).toBeFocused();
    await page.getByRole('button',{name:'键盘操作',exact:true}).click();const dialog=page.getByRole('dialog',{name:'键盘操作',exact:true});await expect(dialog.locator('summary')).toHaveText('轻松创作操作');await expect(dialog).not.toContainText('侧栏分隔线');
    await screenshot('keyboard-help-creative');await page.keyboard.press('Escape');await expect(page.locator('.save-status')).toHaveText('已保存');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await image();
    return {differentHelp:true,noProfessionalInspector:true,categoryFocusRestored:true};
  });
  await check('A11Y-07 narrow workspaces open hidden panels and keep help within viewport',async()=>{
    for(const width of [800,480]){
      await page.setViewportSize({width,height:900});
      const jump=page.getByRole('button',{name:'跳到图库',exact:true});await jump.focus();await jump.press('Enter');await expect(page.locator('.library-panel')).toBeFocused();
      await page.getByRole('button',{name:'收起图库',exact:true}).click();await expect(page.getByRole('button',{name:'显示图库',exact:true})).toBeFocused();
      await page.getByRole('button',{name:'键盘操作',exact:true}).focus();await page.keyboard.press('Enter');
      const d=page.getByRole('dialog',{name:'键盘操作',exact:true});const box=await d.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);
      assert.equal(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await screenshot('keyboard-help-'+width);await page.keyboard.press('Escape');
    }
    await page.setViewportSize({width:1440,height:900});
    for(const region of ['library','tools']){const jump=page.getByRole('button',{name:region==='library'?'跳到图库':'跳到编辑工具',exact:true});await jump.focus();await jump.press('Enter');}
    return {widths:[800,480],noDialogHorizontalOverflow:true};
  });

  await check('U02 U07 panel keyboard resizing and required tool categories',async()=>{
    const panel=page.getByRole('complementary',{name:'编辑面板'});for(const name of ['调色','人像精修','AI 工具','蒙版与图层','编辑历史'])await expect(panel.locator('.accordion-heading').filter({has:page.locator('strong',{hasText:new RegExp('^'+name+'$')})})).toBeVisible();
    const separator=page.getByRole('separator',{name:'图库面板宽度',exact:true});const before=Number(await separator.getAttribute('aria-valuenow'));await separator.focus();await separator.press('ArrowRight');const after=Number(await separator.getAttribute('aria-valuenow'));assert.ok(after>before);await separator.press('ArrowLeft');assert.equal(Number(await separator.getAttribute('aria-valuenow')),before);assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);await screenshot('studio-keyboard');return {before,after,noSavedRevisionCreated:true};
  });
  await check('U05 U11 split keyboard control and focus Escape do not edit history',async()=>{
    await page.getByLabel('对比布局',{exact:true}).selectOption('split');const divider=page.getByRole('slider',{name:'原图与结果分割线'});await expect(divider).toBeVisible();const before=Number(await divider.getAttribute('aria-valuenow'));await divider.focus();await divider.press('ArrowRight');assert.equal(Number(await divider.getAttribute('aria-valuenow')),before+2);await page.getByLabel('对比布局',{exact:true}).selectOption('result');
    await page.getByRole('button',{name:'全屏专注预览',exact:true}).click();await expect(page.locator('.editor-page')).toHaveClass(/focused/);await page.keyboard.press('Escape');await expect(page.locator('.editor-page')).not.toHaveClass(/focused/);assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);return {splitMoved:2,escaped:true,noSavedRevisionCreated:true};
  });
  await check('U10 assistant uses real candidate before explicit draft application',async()=>{
    await page.locator('.app-header').getByRole('button',{name:'AI 助手',exact:true}).click();const assistant=page.getByRole('region',{name:'本地规则助手'});await expect(assistant).toContainText('不是大模型');await page.getByTestId('assistant-generate').click();await expect(page.getByTestId('assistant-preview')).toBeVisible({timeout:90000});await expect(page.getByTestId('assistant-apply')).toBeEnabled();await expect(page.locator('.save-status')).toHaveText('已保存');assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    await page.getByTestId('assistant-apply').click();await expect(page.locator('.save-status')).toHaveText('未保存');await image();await screenshot('assistant-confirmed');return {realCandidate:true,onlyConfirmedDraftChanged:true};
  });
  await check('U08 U09 U12 creative tools keep draft and disclose unavailable generation',async()=>{
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await expect(page.locator('.editor-page.creative')).toBeVisible();await expect(page.locator('.inspector-panel')).toHaveCount(0);await expect(page.locator('.save-status')).toHaveText('未保存');
    if(await page.getByRole('dialog').isVisible())await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await page.locator('.creative-category-row').getByRole('button',{name:'AI 写真',exact:true}).click();await expect(page.locator('.creative-unavailable')).toContainText('尚未接入');await expect(page.locator('.creative-category-row')).toBeVisible();await page.locator('.app-header').getByRole('button',{name:'云空间：尚未启用',exact:true}).click();await expect(page.getByText('云空间尚未启用，照片与编辑版本保存在本机。',{exact:true})).toBeVisible();await screenshot('creative-unavailable');return {noProfessionalInspector:true,unsavedDraftRetained:true,generationNotClaimed:true};
  });

  await check('A11Y-08 navigation and dialog shortcuts preserve dirty recipe and undo redo',async()=>{
    const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.includes('draft'))));
    const before=await drafts();assert.ok(Object.keys(before).length>0);
    const trigger=page.getByRole('button',{name:'键盘操作',exact:true});await trigger.focus();await trigger.press('Enter');
    await page.keyboard.press('Control+s');await page.keyboard.press('Control+z');await page.keyboard.press('Escape');
    assert.deepEqual(await drafts(),before);await expect(page.locator('.save-status')).toHaveText('未保存');
    for(const name of ['跳到画布','跳到编辑工具','跳到胶片栏']){
      const jump=page.getByRole('button',{name,exact:true});await jump.focus();await jump.press('Enter');
    }
    assert.deepEqual(await drafts(),before);
    await page.locator('.canvas-stage').focus();await page.keyboard.press('Control+z');await expect(page.locator('.save-status')).toHaveText('已保存');
    await page.keyboard.press('Control+y');await expect(page.locator('.save-status')).toHaveText('未保存');
    // Draft persistence includes timestamps; compare the recipe, not a time field.
    const after=await drafts();const values=Object.values(after).map(v=>JSON.parse(v));
    const old=Object.values(before).map(v=>JSON.parse(v));
    for(let i=0;i<values.length;i++)assert.deepEqual(values[i].recipe,old[i].recipe);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);
    return {dirtyNavigationUnchanged:true,dialogDoesNotSaveOrUndo:true,undoRedo:true,revisionUnchanged:true};
  });
  await check('U12 real service outage preserves draft; unavailable beauty is explicit',async()=>{
    const stored=await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.includes('draft'))));assert.ok(Object.keys(stored).length>0,'persistent draft exists');await stop();await expect(page.locator('.editor-banner')).toContainText('本机服务连接中断',{timeout:30000});await expect(page.locator('.save-status')).toHaveText('未保存');assert.deepEqual(await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.includes('draft')))),stored);
    await start(false);const reconnect=page.getByRole('button',{name:'重新连接',exact:true});if(await reconnect.isVisible())await reconnect.click();await expect(page.locator('.editor-banner').filter({hasText:'本机服务连接中断'})).toHaveCount(0);await page.locator('.creative-category-row').getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByTestId('beauty-natural')).toBeDisabled();await expect(page.getByTestId('beauty-presets')).toContainText('不可用');assert.equal((await read('/photos/'+photoId)).currentRevisionId,savedRevision);await screenshot('worker-offline');return {realBackendRestart:true,workerNotStarted:true,persistedDraftUnchanged:true};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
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
