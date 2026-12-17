import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// node scripts/verify-r68-mixed-import.mjs [project-relative R68 build report]
// One real multipart submission. The data store, temporary files and browser profile are isolated.
const buildPath='.run/r43-reliability-3b2888cb-8bb8-432b-8e5b-07b219c49d0b/report.json';
if(process.argv.length>3 || (process.argv[2] && path.resolve(root,process.argv[2])!==path.resolve(root,buildPath)))
  throw new Error('Expected '+buildPath);
const rel = p => path.relative(root,p).replaceAll('\\','/');
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const REQUIRED_CHECKS=['frozen-inputs','one-web-batch','before-restart','same-jar-cold-restart','cleanup-and-preservation'];
function local(p) {
  const resolved=path.resolve(root,p), relative=path.relative(root,resolved);
  assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'Path must be inside project: '+p);
  let current=root;
  for(const part of relative.split(path.sep)) {current=path.join(current,part);if(fs.existsSync(current))assert.ok(!fs.lstatSync(current).isSymbolicLink(),'Linked path rejected: '+current);}
  return resolved;
}
const buildReport=local(buildPath), build=JSON.parse(fs.readFileSync(buildReport,'utf8'));
assert.equal(build.status,'passed');assert.equal(build.exitStatus,0);assert.ok(build.totals.tests>0);for(const key of ['failures','errors','skipped'])assert.equal(build.totals[key],0);
for(const flag of ['frontendInputsUnchanged','sourceCopyUnchanged','protectedBuildsUnchanged','officialDataUnchanged'])assert.equal(build[flag],true,flag);
assert.ok(build.webJar?.path&&build.webJar.sha256,'Full-web JAR identity required');
const jar=local(build.webJar.path);assert.equal(hash(jar),build.webJar.sha256);
assert.equal(build.runDir+'/report.json',buildPath);
assert.equal(build.webJar.path,build.runDir+'/build/studio-backend-0.1.0.jar');
assert.equal(build.webJar.sha256,'69cb4ced2261bd6e681a9c42e0e7ccf9d6de1fd475dbe483acbb3afbbc3a8667');
const run=local('.run/r68-mixed-import-'+randomUUID());fs.mkdirSync(run);
const data=path.join(run,'data');fs.mkdirSync(data);
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run,PYTHONDONTWRITEBYTECODE:'1'});
fs.copyFileSync(import.meta.filename,path.join(run,'runner.mjs'));
const require=createRequire(path.join(root,'frontend/package.json'));
const browserChildren=[],originalSpawn=childProcess.spawn;
childProcess.spawn=function(command,args,options){const child=originalSpawn.call(this,command,args,{...options,windowsHide:true});browserChildren.push(child);return child;};
const {chromium,expect}=require('@playwright/test');
console.log(rel(run));
const report={schemaVersion:1,requiredChecks:REQUIRED_CHECKS,status:'running',startedAt:new Date().toISOString(),runDir:rel(run),
 scope:'A01 one web batch, 8 JPEG + 9 PNG + Nikon D90 NEF + 2 truncated files. Cold browser and backend/Worker restart.',
 limits:['One local NEF decoder and two header-preserving truncations. No claim on all RAW formats.'],
 isolation:{data:rel(data),headless:true,windowsHide:true,noRecursiveRunDiscovery:true},
 build:{report:rel(buildReport),sha256:hash(buildReport),jar:rel(jar),jarSha256:hash(jar)},
 runner:{file:rel(import.meta.filename),sha256:hash(import.meta.filename)},
 checks:[],lifecycle:[],snapshots:[],screenshots:[],pageErrors:[],network:[],capabilities:[]};
const write=()=>fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function manifest(dir,accept=()=>true) {
  const absolute=local(dir);assert.ok(!rel(absolute).startsWith('.run/'),'Never recursively enumerate .run');
  const out={};if(!fs.existsSync(absolute))return out;
  function walk(d){for(const f of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    assert.ok(!f.isSymbolicLink(),'Linked input rejected');const p=path.join(d,f.name);
    if(f.isDirectory()){assert.notEqual(f.name,'.run','No recursive .run discovery');walk(p);}else if(accept(rel(p)))out[rel(p)]=hash(p);
  }}walk(absolute);return out;
}
const bytecode=p=>p.includes('/__pycache__/')||p.endsWith('.pyc');
const protectedBefore={};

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
   if p.create_time()==created:
    saved=identity(p);p.terminate();stopped.append(saved)
  except psutil.NoSuchProcess:pass
 gone,alive=psutil.wait_procs([p for p,c in targets.values()],timeout=5)
 if alive:raise RuntimeError('Owned processes remain: '+str([p.pid for p in alive]))
 alreadyExited=[i for i in request['known'] if not any(s['pid']==i['pid'] and s['created']==i['created'] for s in stopped) and matches(i) is None]
 print(json.dumps({'stopped':stopped,'alreadyExited':alreadyExited,'remaining':[]}))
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
async function start() {
  assert.equal(hash(jar),report.build.jarSha256,'Same final JAR at every start');
  assert.deepEqual(manifest('worker/studio_worker',p=>!bytecode(p)),report.workerSources,'Same worker at every start');
  for(const [n,h] of Object.entries(report.modelHashes))assert.equal(hash(path.join(root,'worker/models',n)),h,'Same model at every start');
  generation++; const temp=path.join(run,'services-'+generation);fs.mkdirSync(temp);
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k)||['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(k))delete env[k];
  Object.assign(env,{STUDIO_DATA_DIR:data,STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),STUDIO_API_URL:base,
    STUDIO_WORKER_MEMORY_MB:'2048',PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',TEMP:temp,TMP:temp,TMPDIR:temp,OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1'});
  const child=await startService('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r68.runId='+path.basename(run),'-jar',jar,
    '--server.address=127.0.0.1','--server.port='+port,'--studio.data-dir='+data],root,env);
  await until('backend schema4',async()=>{
    assert.equal(child.exitCode,null,'Owned backend exited');
    try{return (await read('/system/health')).databaseVersion===4;}catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
  },60000);
  assert.deepEqual(processes({op:'owner',port}),[child.pid],'Port is owned by this isolated backend');
  const nonce=(await read('/system/bootstrap')).nonce;
  const beforeWorker=await read('/system/capabilities');

  await startService('worker',python,['-B','-X','utf8','-m','studio_worker'],path.join(root,'worker'),env);
  await until('CPU worker',async()=>{const h=await read('/system/health');return h.workerOnline&&h.workerConfigured;});remember();
  const ready=await read('/system/capabilities');
  report.capabilities.push({generation,beforeWorker,afterActualWorker:ready,identities:structuredClone(identities)});
  report.lifecycle.push({event:'ready',generation,jarSha256:hash(jar),port,backendPid:child.pid,workerOnline:true,workerConfigured:true,at:new Date().toISOString()});write();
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
async function check(name,fn) {try{const result=await fn();report.checks.push({name,passed:true,at:new Date().toISOString(),result});write();console.log('passed: '+name);}catch(e){report.checks.push({name,passed:false,at:new Date().toISOString(),error:String(e)});write();throw e;}}
async function screenshot(name) {const file=path.join(run,'ui-'+name+'.png');await page.screenshot({path:file});report.screenshots.push({file:rel(file),sha256:hash(file)});write();}


function py(code,input){const r=spawnSync(python,['-B','-X','utf8','-c',code],{cwd:run,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),timeout:20000});assert.equal(r.status,0,r.stderr||String(r.error));return JSON.parse(r.stdout);}
function workerInputsNow() {
 return {...manifest('worker/studio_worker',p=>!bytecode(p)),...manifest('worker/models'),
   ...Object.fromEntries(fs.readdirSync(local('worker')).filter(n=>/^requirements.*\.txt$/.test(n)).map(n=>['worker/'+n,hash(local('worker/'+n))]))};
}
function sameManifest(a,b){assert.deepEqual(a,b);return true;}


function inputs(){
 const rawManifest='verification/r23-samples/manifest.json';
 const raw=JSON.parse(fs.readFileSync(local(rawManifest),'utf8')).samples.find(x=>x.filename==='nikon-d90.nef'&&x.status==='downloaded');
 assert.equal(raw.sha256,'9eb3daa4e3d1c1614bccc4c6d136c4166960f936f17c437cc4d11a5786b2df06');
 assert.equal(hash(local(raw.localPath)),raw.sha256);
 report.raw={manifest:rawManifest,manifestSha256:hash(local(rawManifest)),id:raw.id,license:raw.license,sha256:raw.sha256};
 const a='verification/r10-samples/',b='verification/r25-samples/';
 const face=n=>b+'group-four-studio-face-'+n+'-native.png';
 const jpg=a+'NHQ202009150002.jpg',png='assets/samples/chelsea.png';
 function truncate(src,ext){
   const file=path.join(run,'broken-'+ext+'.'+ext);
   fs.writeFileSync(file,fs.readFileSync(local(src)).subarray(0,18),{flag:'wx'});
   return rel(file);
 }
 const files=[jpg,png,b+'closed-eyes-hat.jpg',face(1),truncate(jpg,'jpg'),
   a+'NHQ202009150003.jpg',face(2),b+'contact.jpg',face(3),raw.localPath,
   b+'profile-woman.jpg',face(4),a+'koichi-wakata-portrait_52232657212_o.jpg',face(5),truncate(png,'png'),
   b+'closed-eyes-event-creative-overview.jpg',face(6),b+'creative-1024.png',b+'group-four-studio-overview.jpg',b+'closed-eyes-color-studio-face-1-native.png'];
 const items=files.map((file,i)=>({position:i+1,file,name:path.basename(file),bytes:fs.statSync(local(file)).size,sha256:hash(local(file)),
   format:file.endsWith('.nef')?'RAW':file.endsWith('.png')?'PNG':'JPEG',corrupt:[4,14].includes(i)}));
 for(const key of ['name','sha256'])assert.equal(new Set(items.map(x=>x[key])).size,20,key);
 for(const [fmt,n] of Object.entries({JPEG:8,PNG:9,RAW:1}))assert.equal(items.filter(x=>!x.corrupt&&x.format===fmt).length,n);
 return items;
}
async function preflight(){
 await check('frozen-inputs',async()=>{
   for(const d of ['data','backend/target','frontend/dist'])protectedBefore[d]=manifest(d);report.protectedBefore=protectedBefore;
   report.pointerSha256=hash(local('releases/current-web-build.json'));
   assert.equal(JSON.parse(fs.readFileSync(local('releases/current-web-build.json'),'utf8')).sha256,report.build.jarSha256);
   report.workerSources=manifest('worker/studio_worker',p=>!bytecode(p));report.workerBytecodeBefore=manifest('worker/studio_worker',bytecode);
   report.workerRuntime={python:rel(python),pythonSha256:hash(python),cwd:'worker',module:'studio_worker',bytecodeDisabled:true};
   report.modelHashes=Object.fromEntries(Object.entries(manifest('worker/models')).map(([p,h])=>[p.slice('worker/models/'.length),h]));
   report.workerInputs=workerInputsNow();report.sources=inputs();
   return {jarSha256:hash(jar),bytes:report.sources.reduce((n,x)=>n+x.bytes,0),files:report.sources.length,raw:report.raw.id};
 });
}
let projectId,receipt,phase='setup';
const importPath=/^\/api\/v1\/projects\/[^/]+\/imports$/;
async function openPage(url){
 page=await browser.newPage({viewport:{width:1600,height:1040},serviceWorkers:'block'});
 page.setDefaultTimeout(25000);page.setDefaultNavigationTimeout(30000);
 page.on('pageerror',e=>report.pageErrors.push(String(e)));
 page.on('request',r=>{const u=new URL(r.url());if(u.origin===base&&u.pathname.startsWith('/api/v1/')&&r.method()!=='GET')report.network.push({phase,method:r.method(),path:u.pathname});});
 await page.goto(url);
}
async function submit(){
 await openPage(base+'/');await page.getByRole('button',{name:'新建项目并导入',exact:true}).click();
 const dialog=page.getByRole('dialog'),input=dialog.locator('input[type=file]');
 await dialog.getByLabel('项目名称',{exact:true}).fill('A01 同批混合导入 R68');
 await input.setInputFiles(report.sources.map(x=>local(x.file)));
 assert.deepEqual(await input.evaluate(el=>Array.from(el.files,f=>[f.name,f.size])),report.sources.map(x=>[x.name,x.bytes]));
 const [response]=await Promise.all([page.waitForResponse(r=>importPath.test(new URL(r.url()).pathname)&&r.request().method()==='POST',{timeout:60000}),dialog.getByRole('button',{name:'导入照片',exact:true}).click()]);
 assert.ok(response.ok(),String(response.status()));projectId=report.projectId=new URL(response.url()).pathname.split('/')[4];
 receipt=report.receipt=(await response.json()).data;write();
 assert.ok(receipt.importGroupId);assert.deepEqual(receipt.rejected,[]);
 for(const ids of [receipt.photoIds,receipt.ingestJobIds]){assert.equal(ids.length,20);assert.equal(new Set(ids).size,20);}
 await until('20 terminal ingests',async()=>{
   const photos=(await read('/projects/'+projectId+'/photos')).items;
   if(photos.length!==20||photos.some(p=>p.importState==='PENDING')){await delay(500);return false;}
   return true;
 },240000);
 const rows=dialog.locator('.import-results p');await expect(rows).toHaveCount(20);
 const ready=()=>rows.allTextContents().then(lines=>lines.every(x=>/解码完成|解码失败/.test(x)));
 await until('dialog statuses',ready,15000).catch(e=>{report.dialogTimeout=String(e);});
 report.dialog=await rows.allTextContents();report.dialogMismatches=report.sources.filter((s,i)=>!report.dialog[i]?.trim().startsWith(s.name+'：'+(s.corrupt?'解码失败':'解码完成'))).map(x=>x.name);
 await screenshot('batch');write();
 await dialog.getByRole('button',{name:'完成',exact:true}).click();await expect(dialog).toHaveCount(0);
 return {submitted:20,accepted:20,group:receipt.importGroupId,dialogMismatches:report.dialogMismatches};
}
// Read-only corroboration of the import membership, actual original bytes and Worker attempts.
function database(){return py(`import sys,json,sqlite3,pathlib
q=json.load(sys.stdin);c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
c.execute('PRAGMA query_only=ON')
def rows(query):return [dict(r) for r in c.execute(query)]
print(json.dumps(dict(groups=rows('SELECT id,project_id FROM import_group'),
 originals=rows('SELECT p.id,p.project_id,p.display_name,p.import_state,s.group_id,b.storage_key,b.sha256,b.byte_size,b.kind,b.state FROM photo_asset p JOIN file_blob b ON p.original_blob_id=b.id JOIN photo_import_source s ON s.photo_id=p.id'),
 attempts=rows("SELECT j.id,j.photo_id,a.attempt_no,a.state,a.error_code,a.worker_id,a.finished_at FROM job j LEFT JOIN job_attempt a ON a.job_id=j.id WHERE j.type='INGEST' ORDER BY j.id,a.attempt_no"))))`,{db:path.join(data,'app.db')});}
async function snapshot(){
 const db=database(),photos=(await read('/projects/'+projectId+'/photos')).items;
 const saved={generation,records:[],db};report.snapshots.push(saved);write();
 assert.deepEqual(db.groups,[{id:receipt.importGroupId,project_id:projectId}]);
 assert.equal(db.originals.length,20);assert.equal(new Set(db.originals.map(x=>x.storage_key)).size,20);
 assert.equal(photos.length,20);assert.equal(new Set(db.attempts.map(x=>x.id)).size,20);
 const cells=page.locator('.filmstrip .thumbnail-image');await expect(cells).toHaveCount(20,{timeout:30000});
 const thumbnails=new Set();
 for(const [i,s] of report.sources.entries()){
   const id=receipt.photoIds[i],jobId=receipt.ingestJobIds[i],file=db.originals.find(x=>x.id===id),state=s.corrupt?'FAILED':'READY';
   const job=await read('/jobs/'+jobId),p=await read('/photos/'+id),attempts=db.attempts.filter(x=>x.id===jobId);
   const record={position:i+1,name:s.name,id,jobId,format:p.format,state:p.importState,jobState:job.state,error:job.errorCode,revision:p.currentRevisionId,attempts,
     width:p.width,height:p.height,thumbnail:p.thumbnailArtifactId,preview:p.previewArtifactId,source:file.storage_key};
   saved.records.push(record);write();
   assert.deepEqual([file.display_name,file.group_id,file.project_id,file.kind,file.state,file.import_state],[s.name,receipt.importGroupId,projectId,'ORIGINAL','READY',state]);
   assert.match(file.storage_key,/^originals\/[\w.-]+$/);const original=local(rel(data)+'/'+file.storage_key);
   record.originalSha256=hash(original);assert.deepEqual([record.originalSha256,file.sha256,file.byte_size,fs.statSync(original).size],[s.sha256,s.sha256,s.bytes,s.bytes]);
   const listItem=photos.find(x=>x.id===id);
   for(const a of [p,listItem])assert.deepEqual([a.id,a.projectId,a.displayName,a.format,a.isRaw,a.importState,a.thumbnailArtifactId],[id,projectId,s.name,s.format,s.format==='RAW',state,record.thumbnail]);
   assert.deepEqual([job.id,job.photoId,job.type,job.state,job.errorCode],[jobId,id,'INGEST',s.corrupt?'FAILED':'SUCCEEDED',s.corrupt?'IMAGE_DECODE_FAILED':null]);
   assert.ok(attempts.length&&attempts.every(a=>a.worker_id.startsWith('cpu-')&&a.photo_id===id&&a.finished_at));
   assert.deepEqual([attempts.at(-1).state,attempts.at(-1).error_code],[job.state,job.errorCode]);
   const cell=page.locator(`.filmstrip .thumbnail-image[data-photo-id="${id}"]`);
   await expect(cell).toHaveAttribute('aria-label','打开 '+s.name);
   if(s.corrupt){
     assert.deepEqual([p.processingState,p.currentRevision,p.thumbnailArtifactId,p.previewArtifactId,job.artifacts],['FAILED',null,null,null,[]]);
     await expect(cell.locator('img')).toHaveCount(0);await expect(cell.locator('.thumbnail-pending small')).toHaveText('失败');record.ui='失败';
   }else{
     const source=p.currentRevision.recipe.source;assert.deepEqual([source.photoId,source.originalSha256],[id,s.sha256]);
     assert.ok(p.width>0&&p.height>0);assert.deepEqual(job.artifacts.map(a=>a.role).sort(),['PROXY','THUMBNAIL']);
     const thumb=job.artifacts.find(a=>a.role==='THUMBNAIL');record.artifacts=job.artifacts;
     assert.equal(thumb.id,p.thumbnailArtifactId);assert.ok(!thumbnails.has(thumb.id));thumbnails.add(thumb.id);
     assert.equal(thumb.url,'/api/v1/artifacts/'+thumb.id+'/content');assert.ok(thumb.width>0&&thumb.height>0&&Math.max(thumb.width,thumb.height)<=320);
     const img=cell.locator('img');await expect(img).toHaveAttribute('src',thumb.url);
     record.ui=await img.evaluate(async el=>{await el.decode();return [el.alt,el.naturalWidth,el.naturalHeight];});
     assert.deepEqual(record.ui,[s.name,thumb.width,thumb.height]);
     const response=await fetch(base+thumb.url,{signal:AbortSignal.timeout(10000)});assert.ok(response.ok);
     const body=Buffer.from(await response.arrayBuffer());record.thumbnailSha256=createHash('sha256').update(body).digest('hex');
     assert.deepEqual([body.length,record.thumbnailSha256],[thumb.size,thumb.sha256]);
     if(s.format==='RAW'){
       await expect(cell.locator('.format-badge')).toHaveText('RAW');record.raw=p.metadata;
       assert.equal(record.raw.colorPolicy,'camera-wb-linear-srgb16');await cell.scrollIntoViewIfNeeded();await screenshot('raw-'+generation);
     }
   }
 }
 assert.equal(thumbnails.size,18);assert.equal(new Set(saved.records.filter(r=>r.thumbnail).map(r=>r.thumbnailSha256)).size,18);
 await page.locator(`.filmstrip .thumbnail-image[data-photo-id="${receipt.photoIds[14]}"]`).scrollIntoViewIfNeeded();await screenshot('mixed-'+generation);
 saved.summary={originalHashes:20,thumbnails:thumbnails.size,failed:saved.records.filter(x=>x.state==='FAILED').map(x=>[x.name,x.error]),raw:saved.records.find(x=>x.format==='RAW').name};
 write();return saved.summary;
}
try {
 await preflight();
 port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(e=>e?reject(e):resolve(p));});});
 base='http://127.0.0.1:'+port;report.base=base;const firstNonce=await start();
 browser=await chromium.launch({channel:'msedge',headless:true,timeout:30000});report.browser={version:browser.version(),channel:'msedge',headless:true,windowsHide:true};
 phase='import';await check('one-web-batch',submit);
 phase='first';await check('before-restart',snapshot);
 await check('same-jar-cold-restart',async()=>{
   phase='restart';await page.context().close();await stop();assert.notEqual(await start(),firstNonce);
   await openPage(base+'/#/studio/'+projectId+'?photoId='+receipt.photoIds[0]);
   const result=await snapshot();const [before,after]=report.snapshots;
   assert.deepEqual(after.records,before.records);assert.deepEqual(after.db.attempts,before.db.attempts);
   assert.equal(report.network.filter(x=>x.method==='POST'&&importPath.test(x.path)).length,1);
   assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.dialogMismatches,[]);
   return {...result,identical:true,secondImport:false,newBrowserContext:true};
 });
 report.status='passed';
} catch(error){report.status='failed';report.error=error.stack||String(error);if(page)try{await screenshot('failure');}catch{}console.error(report.error);}
finally {
 try {
   report.browserIdentities=processes({op:'remember',parent:process.pid,pids:browserChildren.filter(c=>c.exitCode===null&&c.signalCode===null).map(c=>c.pid),known:[]});
   if(browser)await browser.close();report.browserCleanup=processes({op:'stop',known:report.browserIdentities});
 }catch(error){report.status='failed';report.browserCleanupError=String(error);}
 childProcess.spawn=originalSpawn;
 try{await stop();}catch(error){report.status='failed';report.cleanupError=String(error);}report.identities=identities;
 try {
   await check('cleanup-and-preservation',async()=>{
     assert.ok(!report.cleanupError&&!report.browserCleanupError,'All owned process cleanup must complete');
     assert.deepEqual(report.browserCleanup.remaining,[]);assert.ok(report.browserIdentities.length>0);
     const covered=(known,cleaned)=>known.every(i=>[...cleaned.stopped,...cleaned.alreadyExited].some(c=>c.pid===i.pid&&c.created===i.created));
     assert.ok(covered(report.browserIdentities,report.browserCleanup));
     const stops=report.lifecycle.filter(e=>e.event==='stopped');assert.equal(stops.length,generation);for(const event of stops)assert.deepEqual(event.remaining,[]);
     assert.ok(covered(identities,{stopped:stops.flatMap(s=>s.stopped),alreadyExited:stops.flatMap(s=>s.alreadyExited)}));
     report.protectedUnchanged={};for(const [directory,before] of Object.entries(protectedBefore))report.protectedUnchanged[directory]=sameManifest(manifest(directory),before);assert.equal(Object.keys(report.protectedUnchanged).length,3);
     report.pointerUnchanged=hash(local('releases/current-web-build.json'))===report.pointerSha256;
     report.workerSourcesUnchanged=sameManifest(manifest('worker/studio_worker',p=>!bytecode(p)),report.workerSources);
     report.workerInputsUnchanged=sameManifest(workerInputsNow(),report.workerInputs);
     report.workerBytecodeAfter=manifest('worker/studio_worker',bytecode);report.workerBytecodeUnchanged=sameManifest(report.workerBytecodeAfter,report.workerBytecodeBefore);
     report.modelHashesUnchanged=sameManifest(Object.fromEntries(Object.entries(manifest('worker/models')).map(([p,h])=>[p.slice('worker/models/'.length),h])),report.modelHashes);
     report.workerRuntimeUnchanged=hash(python)===report.workerRuntime.pythonSha256;
     report.jarUnchanged=hash(jar)===report.build.jarSha256;report.buildReportUnchanged=hash(buildReport)===report.build.sha256;report.runnerUnchanged=hash(import.meta.filename)===report.runner.sha256;
     report.inputSampleUnchanged=report.sources.every(s=>hash(local(s.file))===s.sha256)&&hash(local(report.raw.manifest))===report.raw.manifestSha256;
     for(const [key,value] of Object.entries(report))if(key.endsWith('Unchanged')&&typeof value==='boolean')assert.equal(value,true,key);
     return {serviceGenerations:generation,serviceRemaining:0,browserRemaining:0,protectedUnchanged:report.protectedUnchanged,sourceAndWorkerUnchanged:true};
   });
   assert.deepEqual(report.checks.map(c=>c.name),REQUIRED_CHECKS);assert.ok(report.checks.every(c=>c.passed));
 }catch(error){report.status='failed';report.protectionError=error.stack||String(error);}
 report.finishedAt=new Date().toISOString();write();
 console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length,jarSha256:report.build.jarSha256,browserRemaining:report.browserCleanup?.remaining,cleanupError:report.cleanupError}));
}
process.exitCode=report.status==='passed'?0:1;
