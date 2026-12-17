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
assert.ok(process.argv[2], 'Usage: node scripts/verify-r74-group-live.mjs <full-web report.json>');
assert.match(path.relative(root,buildReport).replaceAll('\\','/'),/^\.run\/r43-reliability-[0-9a-f-]{36}\/report\.json$/);
const build = JSON.parse(fs.readFileSync(buildReport, 'utf8'));
assert.equal(build.status, 'passed');
assert.equal(path.resolve(root,build.runDir),path.dirname(buildReport));
assert.ok(build.webJar, 'A successful --full-web build is required');
const jar = path.resolve(root, build.webJar.path);
assert.equal(jar,path.join(path.dirname(buildReport),'build','studio-backend-0.1.0.jar'));
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r74-group-live-' + randomUUID());
fs.mkdirSync(run); const data = path.join(run, 'data'); fs.mkdirSync(data);
Object.assign(process.env, { TEMP:run, TMP:run, TMPDIR:run, PYTHONDONTWRITEBYTECODE:'1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root,'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = p => path.relative(root,p).replaceAll('\\','/');
const report = {status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
  scope:'Studio first-face defaults, both orders, explicit opt-out, manual protection, saved PNG and cold replay',
  limits:['One licensed 3088x2316 group photograph','Measures exported pixels, not subjective quality'],
  runnerSha256:hash(path.join(run,'runner.mjs')),build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
  checks:[],screenshots:[],lifecycle:[],pageErrors:[],exports:{},projects:{}};
const write = () => fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir) {
  const out={}; if(!fs.existsSync(dir))return out;
  function walk(d) { for(const f of fs.readdirSync(d,{withFileTypes:true})) {
    assert.ok(!f.isSymbolicLink(),'Linked input rejected'); const p=path.join(d,f.name);
    if(f.isDirectory())walk(p); else {assert.notEqual(f.name.toLowerCase(),'contact.jpg');out[rel(p)]=hash(p);}
  }} walk(dir); return out;
}
report.isolation={dataDir:rel(data),headless:true,officialDataScanned:false};
const splitWorkerManifest=()=>{
  const all=manifest(path.join(root,'worker/studio_worker'));
  const isCache=p=>p.split('/').includes('__pycache__')||/\.py[co]$/.test(p);
  return {sources:Object.fromEntries(Object.entries(all).filter(([p])=>!isCache(p))),
    bytecode:Object.fromEntries(Object.entries(all).filter(([p])=>isCache(p)))};
};
const workerBefore=splitWorkerManifest();
report.workerSources=workerBefore.sources;report.workerBytecodeBefore=workerBefore.bytecode;
const serviceHandles=[]; let generation=0, browser, page, base, port;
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
  const child=await startService('backend','java',['-Djava.awt.headless=true','-Djava.io.tmpdir='+temp,'-Ddigitaltart.r43.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],run,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  await read('/system/bootstrap');
  if(withWorker) await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  if(withWorker) await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();

}
async function stop() {
  if(!serviceHandles.length)return;
  remember(); const result=processes({op:'stop',known:identities});
  for(const x of serviceHandles) {await until('child exit',()=>x.child.exitCode!==null||x.child.signalCode!==null,10000);fs.closeSync(x.fd);}
  serviceHandles.length=0;
  assert.deepEqual(processes({op:'owner',port}),[],'Isolated listening port released');
  report.lifecycle.push({event:'stopped',generation,at:new Date().toISOString(),...result});write();
}
async function check(name,fn) {report.activeCheck=name;write();const result=await fn();delete report.activeCheck;report.checks.push({name,passed:true,at:new Date().toISOString(),result});write();console.log('passed: '+name);}
async function screenshot(name) {const file=path.join(run,name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}
async function image(p=page) {await expect(p.locator('[data-testid="result-image-frame"] img').first()).toBeVisible({timeout:90000});await until('decoded canvas image',()=>p.locator('[data-testid="result-image-frame"] img').first().evaluate(i=>i.complete&&i.naturalWidth>0));}
async function exportPng(name){
  await page.locator('.export-button').click();const d=page.getByRole('dialog',{name:'导出照片',exact:true});await d.getByLabel('文件格式').selectOption('PNG');
  const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');await d.getByRole('button',{name:'开始导出',exact:true}).click();
  const response=await pending;assert.ok(response.ok());const batch=(await response.json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
  const job=await done(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.equal(artifact.mime,'image/png');
  const fetched=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(fetched.ok);const bytes=Buffer.from(await fetched.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const tasks=page.getByRole('dialog',{name:'任务中心',exact:true});await expect(tasks).toBeVisible();await tasks.getByRole('button',{name:'关闭对话框',exact:true}).click();await expect(tasks).not.toBeVisible();
  const file=path.join(run,name+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});return {file:rel(file),sha256:hash(file),photoId,projectId,jobId:job.id,artifactId:artifact.id,revisionId:batch.items[0].revisionId};
}

let photoId, projectId;
async function done(id) {let job;await until('job '+id,async()=>{job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';},180000);return job;}
const drafts=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('tart:draft:'))));
const measureScript='scripts/r74-group-measure.py';
fs.copyFileSync(path.join(root,measureScript),path.join(run,'measure.py'));
function measure() {
  const files=Object.fromEntries(Object.entries(report.exports).map(([key,value])=>[key,value.file]));
  const result=spawnSync(python,['-B','-X','utf8',measureScript],{cwd:root,windowsHide:true,
    input:JSON.stringify(files),encoding:'utf8',timeout:120000});
  assert.equal(result.status,0,result.stderr||String(result.error));return JSON.parse(result.stdout);
}
write();console.log('R74 group run: '+run);
try {
  port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});base='http://127.0.0.1:'+port;report.base=base;
  const fixture=path.join(root,'verification/r25-samples/group-four.jpg');
  const pinned={
    [rel(fixture)]:'a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c',
    [measureScript]:hash(path.join(run,'measure.py')),
    'verification/r72-group/recipes.json':'185976f03a4044746f22b86ad988ab1eb7aef0bcdfd06e329e12ce096ccdad54',
    'verification/r72-group/metrics.json':'5b977877b74568ebf2f27d5d70cd6dd152aa3142179cc884dcb2101299363420',
    'verification/r70-group/recipes.json':'d02577c5b3673e75f1f52228af899ee8ba428a98d127ee3076fd1855115dd274',
    'scripts/r70-group-measure.py':'f10cc208a5e32549a5dec93a6538c2fc0748b1d0fb69e2e9c8534c7792f38df2',
    'verification/r66-portrait/protocol.json':'372843052a9b48d8031010a2b8050c820e218f9a509fa90629f8c10b85464d16',
    'verification/r40-beauty-sampling-live/group-actual-face-landmarks.json':'bbefff123c85293fbb1b49487eecdcb583e18d743bf11d5d07c97d1a8fffd260'
  };
  const input=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
  const bind=([file,sha256])=>{assert.equal(hash(path.join(root,file)),sha256,file);return {file,sha256};};
  report.inputs=Object.entries(pinned).map(bind);
  const oracle=input('verification/r72-group/metrics.json');
  const [face1,face3]=input('verification/r72-group/recipes.json').cases.together.recipe.localAdjustments;
  const geometry={1:face1.mask,3:face3.mask};
  const openPage=async()=>{
    if(page && !page.isClosed())await page.close();
    page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(30000);
    page.on('pageerror',e=>report.pageErrors.push(String(e)));
    await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  };
  const launch=async()=>{browser=await chromium.launch({channel:'msedge',headless:true});await openPage();};
  await start();await launch();
  const recipe=async()=>{const d=await drafts();const raw=d['tart:draft:'+photoId];return raw?JSON.parse(raw).recipe:(await read('/photos/'+photoId)).currentRevision.recipe;};
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  const settle=async()=>{await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:150000});await image();};
  const flags=async()=>(await recipe()).localAdjustments.map(l=>!!l.params.sharedProtection?.enabled);
  async function detect(label) {
    if(Object.keys(report.projects).length)await openPage();
    await page.goto(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();const d=page.getByRole('dialog',{name:'导入照片',exact:true});await d.getByLabel('项目名称',{exact:true}).fill('R74 '+label);await d.locator('input[type=file]').setInputFiles(fixture);
    const pending=page.waitForResponse(r=>/^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');await d.getByRole('button',{name:'导入照片',exact:true}).click();const response=await pending;assert.ok(response.ok());const imported=(await response.json()).data;projectId=new URL(response.url()).pathname.split('/')[4];[photoId]=imported.photoIds;for(const id of imported.ingestJobIds)await done(id);
    await d.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    await expect(button('专业工作室')).toHaveAttribute('aria-current','page');
    assert.ok(!Object.values(report.projects).some(p=>p.photoId===photoId||p.projectId===projectId));
    assert.deepEqual(await drafts(),{});assert.deepEqual(await flags(),[]);
    assert.equal((await recipe()).source.originalSha256,pinned[rel(fixture)]);
    if(label==='control')await exportCurrent('base',await photo());
    await button('人像精修').click();await fine();
    report.projects[label]={projectId,photoId,faces:6,url:page.url()};await screenshot(label+'-six');
  }
  async function fine() {
    await page.getByLabel('人脸定位方式',{exact:true}).selectOption('FINE');
    await button('检测人脸').click();await expect(page.locator('.face-candidate-list input')).toHaveCount(6,{timeout:90000});
  }
  const shared={version:1,enabled:true};
  const copy=report.copy={toggle:'同时保护其他人脸五官',single:'目前只修一人。再添加人脸时，此层会自动避开对方的五官。',
    mutual:'已开启 2 个有效人脸层的相互保护。',missing:'还有 1 个有效人脸层未避开其他人的五官。',all:'为全部有效人脸层开启相互保护'};
  const panel=()=>page.locator('.shared-face-protection');
  const toggle=()=>panel().getByRole('checkbox',{name:copy.toggle,exact:true});
  const waitRecipe=target=>expect.poll(recipe,{timeout:15000}).toEqual(target);
  const photo=()=>read('/photos/'+photoId);
  const stripIds=layers=>layers.map(({id,...layer})=>layer);
  function validate(layers,order,states) {
    assert.equal(layers.length,order.length);assert.equal(new Set(layers.map(l=>l.id)).size,order.length);
    for(const [index,layer] of layers.entries()) {
      assert.equal(layer.kind,'LOCAL_RETOUCH');assert.equal(layer.enabled,true);assert.equal(layer.mask.kind,'PROTECTED_RADIAL');
      for(const k of ['x1','y1','x2','y2'])assert.ok(Math.abs(layer.mask[k]-geometry[order[index]][k])<1e-5,'Wrong face '+order[index]);
      if(states[index])assert.deepEqual(layer.params.sharedProtection,shared);
      else assert.ok(!Object.hasOwn(layer.params,'sharedProtection'),'Disabled sharing must remove the field');
    }
  }
  async function status(states,selected,label) {
    await expect(panel().locator('label')).toHaveText(copy.toggle);
    await expect(toggle()).toBeEnabled();await expect(toggle()).toBeChecked({checked:states[selected]});
    const missing=states.includes(false);
    if(states.length===1&&missing)await expect(panel().getByText(copy.single,{exact:true})).toHaveCount(0);
    else await expect(panel().getByRole('status')).toHaveText(states.length===1?copy.single:missing?copy.missing:copy.mutual);
    if(states.length===2&&missing)await expect(button(copy.all)).toBeEnabled();
    else await expect(button(copy.all)).toHaveCount(0);
    if(label){await toggle().scrollIntoViewIfNeeded();await screenshot(label);}
  }
  async function history(before,after) {
    await button('撤销草稿操作').click();await waitRecipe(before);
    await button('重做草稿操作').click();await waitRecipe(after);
  }
  async function add(indices,order,states,label) {
    const before=await recipe(),prior=before.localAdjustments;
    for(const i of indices)await page.getByLabel('选择人脸 '+i,{exact:true}).check();
    await button('创建柔肤选区').click();await expect.poll(flags,{timeout:15000}).toEqual(states);
    const after=await recipe(),layers=after.localAdjustments;
    validate(layers,order,states);assert.deepEqual(layers.slice(0,prior.length),prior);
    await status(states,prior.length,label);
    if(prior.length)await history(before,after);
    return after;
  }
  async function exportCurrent(name,snapshot) {
    await settle();const png=await exportPng(name);assert.equal(png.revisionId,snapshot.currentRevisionId);
    const layers=snapshot.currentRevision.recipe.localAdjustments;
    report.exports[name]={...png,layers,flags:layers.map(l=>!!l.params.sharedProtection?.enabled)};write();
    console.log('exported '+name+' '+png.revisionId);return report.exports[name];
  }
  async function save(name,target) {
    await waitRecipe(target);const previous=(await photo()).currentRevisionId;
    const finish=button('完成范围编辑，查看结果');if(await finish.isVisible())await finish.click();await settle();
    await button('保存版本').click();
    const saved=await until('new saved revision '+name,async()=>{const p=await photo();return p.currentRevisionId!==previous&&p;});
    assert.deepEqual(saved.currentRevision.recipe.localAdjustments,target.localAdjustments);
    await expect.poll(drafts,{timeout:15000}).toEqual({});return exportCurrent(name,saved);
  }
  async function reopen(name) {
    const saved=report.exports[name];({photoId,projectId}=saved);
    await openPage();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    await expect(button('专业工作室')).toHaveAttribute('aria-current','page');
    assert.deepEqual(await drafts(),{});const snapshot=await photo();
    assert.equal(snapshot.currentRevisionId,saved.revisionId);assert.deepEqual(snapshot.currentRevision.recipe.localAdjustments,saved.layers);
    await button('人像精修').click();
    const list=page.locator('.mask-controls .mask-list button');await expect(list).toHaveCount(saved.layers.length);
    for(let i=saved.layers.length-1;i>=0;i--) {
      await list.nth(i).click();await expect(list.nth(i)).toHaveAttribute('aria-pressed','true');await status(saved.flags,i);
    }
    await button('完成范围编辑，查看结果').click();assert.deepEqual(await drafts(),{});
    return snapshot;
  }
  async function restart(names) {
    await browser.close();await stop();await start();await launch();
    const revisions={};
    for(const name of names) {
      const snapshot=await reopen(name);const png=await exportCurrent(name+'Replay',snapshot);
      assert.equal(png.revisionId,report.exports[name].revisionId);revisions[name]=png.revisionId;
    }
    return {generation,emptyDraft:true,revisions};
  }
  await check('G01 real unedited export and simultaneous selection',async()=>{
    await detect('control');assert.deepEqual(report.exports.base.layers,[]);
    const both=await add([1,3],[1,3],[true,true],'together-default');
    const saved=await save('together',both);return {faces:6,order:[1,3],flags:saved.flags};
  });
  for(const [label,order,code] of [['forward',[1,3],'G02'],['reverse',[3,1],'G03']]) {
    await check(code+' default sharing '+order.join(' then ')+', undo and redo addition',async()=>{
      await detect(label);const first=await add([order[0]],[order[0]],[true],label+'-single');
      const pair=await add([order[1]],order,[true,true],label+'-mutual');
      const saved=await save(label,pair);const control=stripIds(report.exports.together.layers);
      assert.deepEqual(stripIds(saved.layers),order[0]===1?control:control.reverse());
      return {faces:6,order,first:first.localAdjustments[0],flags:saved.flags,preserved:true,undo:true,redo:true};
    });
  }
  await check('G04 single face 3 on, remove field, undo and redo, save off',async()=>{
    await detect('choice');const first=await add([3],[3],[true],'choice-on');await save('singleOn',first);
    await reopen('singleOn');const before=await recipe(),off=structuredClone(before);
    delete off.localAdjustments[0].params.sharedProtection;
    await toggle().uncheck();await waitRecipe(off);await status([false],0,'choice-off');await history(before,off);
    const saved=await save('singleOff',off);validate(saved.layers,[3],[false]);
    return {faces:6,fieldAbsent:true,sameLayerId:saved.layers[0].id,undo:true,redo:true};
  });
  await check('G05 reopen explicit opt-out, add face 1 without rewriting face 3',async()=>{
    await reopen('singleOff');await fine();const pair=await add([1],[3,1],[false,true],'opt-out-preserved');
    const saved=await save('optOut',pair);assert.deepEqual(saved.layers[0],report.exports.singleOff.layers[0]);
    return {flags:saved.flags,fieldAbsent:true,preserved:true,undo:true,redo:true};
  });
  await check('G06 cold replay both default orders and explicit opt-out',()=>restart(['forward','reverse','optOut']));
  await check('G07 explicitly enable all, undo and redo, save',async()=>{
    const before=await recipe(),after=structuredClone(before);after.localAdjustments[0].params.sharedProtection=shared;
    await button(copy.all).click();await waitRecipe(after);await status([true,true],0,'manual-all');
    await history(before,after);const saved=await save('manual',after);
    assert.deepEqual(stripIds(saved.layers),stripIds(report.exports.reverse.layers));
    return {flags:saved.flags,onlyFirstSharingChanged:true,undo:true,redo:true};
  });
  await check('G08 cold replay manual enable-all',()=>restart(['manual']));
  await check('G09 full-resolution live PNG comparisons and protected cores',async()=>{
    for(const entry of [...report.inputs,...Object.values(report.exports)])bind([entry.file,entry.sha256]);
    const m=report.pixels=measure();write();const pairs=m.comparisons,rows=m.versusBase;
    for(const [k,count] of Object.entries(m.areas))assert.equal(count,oracle.areas[k],k);
    for(const [k,v] of Object.entries(pairs))if(!['reverseVsTogether','manualVsOptOut'].includes(k))assert.equal(v.all.changed,0,k);
    const historical=oracle.comparisons['reverseAll vs together'];
    assert.deepEqual(pairs.reverseVsTogether.all,historical.all);
    assert.deepEqual(pairs.reverseVsTogether.samplesXYDelta,historical.samplesXYDelta);
    for(const [k,row] of Object.entries(rows)) {
      assert.ok(row.all.changed>0,k);assert.equal(row.outsideCount,0,k);
      if(k.startsWith('single')||k.startsWith('optOut')) {
        for(const area of ['3.eye-1','3.eye-2','3.mouth','otherCores'])assert.equal(row[area].changed,0,k+' '+area);
      } else for(const area of ['cores','cross','eye','brow','lips'])assert.equal(row[area].changed,0,k+' '+area);
    }
    assert.equal(rows.optOut.cores.changed,2424);assert.equal(pairs.manualVsOptOut.cores.changed,2424);
    const expected={base:'base',together:'together',forward:'forward',reverse:'reverseAll',singleOn:'forwardOff1',singleOff:'forwardOff1',optOut:'reverse',manual:'reverseAll'};
    for(const [name,key] of Object.entries(expected))assert.equal(m.rgbSha256[name],oracle.rgbSha256[key],name);
    return {exports:Object.keys(report.exports).length,corePixels:m.areas.cores,singleChanged:pairs.singleOnVsOff.all.changed,
      forwardChanged:pairs.forwardVsTogether.all.changed,reverseChanged:pairs.reverseVsTogether.all.changed,
      optOutCoreChanges:rows.optOut.cores.changed,manualCoreChanges:rows.manual.cores.changed,exactR72Match:true};
  });
  assert.deepEqual(report.pageErrors,[]);report.status='passed';
} catch(e) {report.status='failed';report.error=e.stack||String(e);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
  try{if(browser)await browser.close();}catch(e){report.status='failed';report.browserCleanupError=String(e);}
  try{await stop();}catch(e){report.status='failed';report.cleanupError=String(e);}
  report.identities=identities;
  report.buildUnchanged=hash(buildReport)===report.build.sha256 && hash(jar)===report.build.jarSha256;
  if(!report.buildUnchanged)report.status='failed';
  const workerAfter=splitWorkerManifest();
  report.workerSourcesUnchanged=JSON.stringify(workerAfter.sources)===JSON.stringify(report.workerSources);
  report.workerBytecodeAfter=workerAfter.bytecode;
  report.workerBytecodeUnchanged=JSON.stringify(workerAfter.bytecode)===JSON.stringify(report.workerBytecodeBefore);
  if(!report.workerSourcesUnchanged||!report.workerBytecodeUnchanged)report.status='failed';
  report.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
}
process.exitCode=report.status==='passed'?0:1;
