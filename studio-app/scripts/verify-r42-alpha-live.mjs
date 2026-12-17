import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Standalone R42 acceptance. Reuses reviewed lifecycle code, never imports/runs old verifiers.
// Business changes/import/save/export use real UI. page.evaluate is read-only.
// No product builds, production data mutations, model mocks or legacy API recipe seeding.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent=path.join(root,'.run');
assert.ok(!fs.lstatSync(runParent).isSymbolicLink());
const arg=process.argv.indexOf('--run-root');
const runRoot=arg<0?path.join(runParent,'r42-alpha-live-'+Date.now()+'-'+randomUUID()):path.resolve(root,process.argv[arg+1]);
assert.equal(path.dirname(runRoot),runParent);assert.match(path.basename(runRoot),/^r42-alpha-live-/);
if(!fs.existsSync(runRoot))fs.mkdirSync(runRoot);
assert.ok(!fs.lstatSync(runRoot).isSymbolicLink());
const receiptSnapshot=path.join(runRoot,'r42-validation.snapshot.json');
if(!fs.existsSync(receiptSnapshot))fs.copyFileSync(path.join(root,'verification/r42-validation.json'),receiptSnapshot,fs.constants.COPYFILE_EXCL);
const runDir=path.join(runRoot,'attempt-'+Date.now()+'-'+randomUUID());fs.mkdirSync(runDir);
Object.assign(process.env,{TEMP:runDir,TMP:runDir,TMPDIR:runDir,PYTHONDONTWRITEBYTECODE:'1'});
fs.copyFileSync(path.join(root,'scripts/verify-r42-alpha-live.mjs'),path.join(runDir,'runner.mjs'));
fs.copyFileSync(path.join(root,'scripts/r42-alpha-live-oracle.py'),path.join(runDir,'oracle.py'));
fs.copyFileSync(receiptSnapshot,path.join(runDir,'r42-validation.snapshot.json'));
const pngReplaySource=path.join(root,'scripts/verify-r37-png-replay.py');
const pngReplaySnapshot=path.join(runDir,'r42-alpha-live-png-replay.py');
fs.copyFileSync(pngReplaySource,pngReplaySnapshot,fs.constants.COPYFILE_EXCL);
const dataDir=path.join(runDir,'data'),reportFile=path.join(runDir,'report.json');
const report={startedAt:new Date().toISOString(),status:'running',runDir,dataDir,
 scope:'Saved v3 clipped ALPHA recovery; fixed source transparency under v3 translation and v4 rotation; real UI/Worker, save/export/restart replay',
 boundary:'NASA astronaut public-domain sample with UI-authored circular ERASE hole, plus same RGB with synthetic alpha gap. No hair-naturalness claim. No simulated segmentation or API recipe fixtures.',
 checks:[],lifecycle:[],previews:[],previewSubmissions:[],pageErrors:[],httpErrors:[],observerErrors:[],captures:[],exports:[]};
let launcher,logFd,browser,page,current,interrupted,before,sampleFile,generation=0,owned=[];
let roots=[],serverNonce;const runIdentity=randomUUID(),pending=new Set();
const writeReport=()=>fs.writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');
process.once('SIGINT',()=>{interrupted=new Error('SIGINT');});process.once('SIGTERM',()=>{interrupted=new Error('SIGTERM');});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function hash(file) {
  assert.notEqual(path.basename(file).toLowerCase(), 'contact.jpg', 'Excluded input: never open contact.jpg, even to hash');
  assert.ok(!fs.lstatSync(file).isSymbolicLink(), 'Refuse linked file: ' + file);
  const digest = createHash('sha256'), fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(1024 * 1024);
  try { for (let n; (n = fs.readSync(fd, buffer)) > 0;) digest.update(buffer.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return digest.digest('hex');
}
function fingerprint(directory, filter = () => true) {
  if (!fs.existsSync(directory)) return { exists: false, directories: [], files: {} };
  assert.ok(!fs.lstatSync(directory).isSymbolicLink(), 'Refuse linked root: ' + directory);
  const out = { exists: true, directories: [], files: {} };
  function walk(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(folder, item.name), rel = path.relative(directory, file).replaceAll('\\', '/');
      assert.ok(!item.isSymbolicLink(), 'Refuse linked path: ' + file);
      if (item.isDirectory()) { out.directories.push(rel); walk(file); }
      else if (item.isFile() && filter(file)) out.files[rel] = { bytes: fs.statSync(file).size, sha256: hash(file) };
    }
  }
  walk(directory); return out;
}
function identities(){
 const receipt=JSON.parse(fs.readFileSync(receiptSnapshot,'utf8'));
 return {pngReplayComparator:hash(pngReplaySource),production:fingerprint(path.join(root,'data')),
  samples:Object.fromEntries(['assets/samples/astronaut.png','assets/samples/README.md','assets/samples/source-metadata.py'].map(p=>[p,hash(path.join(root,p))])),
  runtime:{files:Object.fromEntries(['backend/target/studio-backend-0.1.0.jar',...Object.keys(receipt.sourceInputs)].map(p=>[p,hash(path.join(root,p))])),
   web:fingerprint(path.join(root,'frontend/dist')),frontend:fingerprint(path.join(root,'frontend/src')),
   backend:fingerprint(path.join(root,'backend/src')),worker:fingerprint(path.join(root,'worker/studio_worker'),p=>p.endsWith('.py')),
   models:fingerprint(path.join(root,'worker/models'))}};
}
function verifyBuild(){
 const receipt=JSON.parse(fs.readFileSync(receiptSnapshot,'utf8')),jar=path.join(root,'backend/target/studio-backend-0.1.0.jar');
 report.buildReceiptSnapshot={file:path.join(runDir,'r42-validation.snapshot.json'),sha256:hash(receiptSnapshot),status:receipt.status};
 assert.equal(receipt.build.status,'passed');assert.equal(receipt.sourceInputsUnchangedDuringValidation,true);
 assert.equal(Object.keys(receipt.sourceInputs).length,327);
 const expected='8ea93b99344af772383bca4cea2191bfab09d6d6789fa312429a26f3d3c4f10d';
 assert.equal(hash(jar),expected);assert.equal(receipt.build.jarSha256,expected);
 for(const [p,digest]of Object.entries(receipt.sourceInputs))assert.equal(hash(path.join(root,p)),digest,'Validated input changed: '+p);
 const dist=Object.fromEntries(Object.entries(before.runtime.web.files).map(([p,v])=>[p,v.sha256]));assert.deepEqual(dist,receipt.build.webFiles);
 const bundled=runPython(['jar',jar]);assert.deepEqual(bundled,dist);
 report.build={jarSha256:expected,sourceInputsVerified:327,embeddedWebMatches:true};
}
function runPython(args){const result=spawnSync(python,['-B','-X','utf8',path.join(runDir,'oracle.py'),...args],{cwd:root,windowsHide:true,encoding:'utf8',timeout:90000});assert.equal(result.status,0,result.stderr||String(result.error)||result.stdout);return JSON.parse(result.stdout);}
function compareExport(first,second){
 assert.equal(hash(pngReplaySnapshot),before.pngReplayComparator,'Replay comparator snapshot changed');
 const result=spawnSync(python,['-B','-X','utf8',pngReplaySnapshot,first,second],{cwd:root,windowsHide:true,encoding:'utf8',timeout:90000});
 assert.equal(result.status,0,result.stderr||String(result.error)||result.stdout);
 return {...JSON.parse(result.stdout),comparator:{source:'scripts/verify-r37-png-replay.py',snapshot:pngReplaySnapshot,sha256:before.pngReplayComparator}};
}
async function verifyModeControls(){
 const nav=page.getByRole('navigation',{name:'工作模式',exact:true});
 for(const name of ['轻松创作','专业工作室'])await expect(nav.getByRole('button',{name,exact:true})).toBeVisible();
}
async function check(name, action) {
  const item = { name, startedAt: new Date().toISOString() }; report.checks.push(item); writeReport(); console.log('检查 · ' + name);
  try { if (interrupted) throw interrupted; item.details = await action(); item.passed = true; }
  catch (error) { item.passed = false; item.error = error.stack || String(error); throw error; }
  finally { item.finishedAt = new Date().toISOString(); writeReport(); }
}
async function until(label, fn, timeout = 120000, watchLauncher = true) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (watchLauncher && interrupted) throw interrupted;
    if (watchLauncher && launcher && (launcher.exitCode !== null || launcher.signalCode)) throw new Error('Owned backend exited; see services log');
    const value = await fn(); if (value) return value; await delay(150);
  }
  throw new Error(label + ' timed out');
}
async function portFree() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => reject(new Error('8080 unavailable; preserve existing service: ' + error.message)));
    server.listen(8080, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}
function processSnapshot() {
  const command = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,CommandLine,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, 'Cannot verify process identities: ' + (result.stderr || result.error));
  const value = JSON.parse(result.stdout.replace(/^\uFEFF/, '')); return Array.isArray(value) ? value : value ? [value] : [];
}
const pidKey = p => p.ProcessId + ':' + p.Started;
function rememberOwned() {
  const all = processSnapshot(), known = new Set(owned.map(pidKey));
  const tree = new Map(all.filter(p => known.has(pidKey(p))).map(p => [p.ProcessId, p]));
  for (let changed = true; changed;) {
    changed = false;
    for (const p of all) {
      const parent = tree.get(p.ParentProcessId);
      if (parent && !tree.has(p.ProcessId) && Date.parse(p.Started) >= Date.parse(parent.Started)) { tree.set(p.ProcessId, p); changed = true; }
    }
  }
  owned = [...new Map([...owned, ...tree.values()].map(p => [pidKey(p), p])).values()];
}
async function readApi(route, timeout = 30000) {
  assert.ok(route.startsWith('/') && !route.startsWith('//'));
  const response = await fetch(base + '/api/v1' + route, { signal: AbortSignal.timeout(timeout) });
  const json = await response.json(); assert.ok(response.ok && 'data' in json, route + ': ' + JSON.stringify(json)); return json.data;
}
function listeningPids() {
  const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $items=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object {$_.LocalPort -eq 8080} | Select-Object -ExpandProperty OwningProcess -Unique); ConvertTo-Json -InputObject $items -Compress";
  const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',command], {windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,'Cannot verify listening process: '+(result.stderr || result.error));
  const value=JSON.parse(result.stdout.replace(/^\uFEFF/,'') || '[]');
  return Array.isArray(value) ? value : [value];
}
function assertServerOwner() {
  const backend=roots.find(item=>item.role==='backend');
  assert.ok(backend?.identity && backend.child.exitCode===null && backend.child.signalCode===null,'Owned backend is not alive');
  const actual=processSnapshot().find(p=>pidKey(p)===pidKey(backend.identity));
  assert.ok(actual && actual.ParentProcessId===process.pid,'Backend process identity changed');
  assert.ok(actual.CommandLine?.includes('-Ddigitaltart.r42alpha.runId='+runIdentity),'Wrong run identity');
  assert.ok(actual.CommandLine.includes('--studio.data-dir='+dataDir),'Wrong explicit data directory');
  assert.deepEqual(listeningPids(),[backend.identity.ProcessId],'8080 must belong only to the isolated backend');
}
async function verifyServerBinding() {
  assertServerOwner();
  const bootstrap=await readApi('/system/bootstrap');
  assert.ok(typeof bootstrap.nonce==='string' && bootstrap.nonce.length>10,'Missing server nonce');
  assertServerOwner(); // Bracket the response with the same process identity.
  if (serverNonce) assert.equal(bootstrap.nonce,serverNonce,'Server instance changed');
  else serverNonce=bootstrap.nonce;
}
async function launchDirect(role, command, args, cwd, env) {
  const child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore',logFd,logFd]});
  const entry={role,child,identity:null,error:null};
  roots.push(entry); // Keep the live ChildProcess handle before any fallible CIM lookup.
  child.on('error',error=>{entry.error=String(error); report.launchError=entry.error;});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  const identity=processSnapshot().find(p=>p.ProcessId===child.pid && p.ParentProcessId===process.pid);
  assert.ok(identity?.Started,'Must establish direct '+role+' PID + creation time');
  entry.identity=identity;owned.push(identity);
  report.lifecycle.push({event:'launch-direct',generation,role,dataDir,identity});writeReport();
  return child;
}
async function start() {
  assert.equal(roots.length,0); await portFree();
  assert.ok(processSnapshot().some(p=>p.ProcessId===process.pid && p.Started),'CIM must work before spawn');
  assert.deepEqual(listeningPids(),[],'Preserve any existing listener');
  const env={...process.env};
  for(const key of Object.keys(env)) if(/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(key)) delete env[key];
  for(const key of ['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS']) delete env[key];
  const temp=path.join(runDir,'service-temp-'+(++generation));fs.mkdirSync(temp);
  Object.assign(env,{STUDIO_DATA_DIR:dataDir,STUDIO_WORKER_MEMORY_MB:'2048',STUDIO_WORKER_TOKEN:randomUUID()+randomUUID(),
    STUDIO_API_URL:base,PYTHONUNBUFFERED:'1',PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'4',OPENBLAS_NUM_THREADS:'1',
    TEMP:temp,TMP:temp,TMPDIR:temp,NODE_COMPILE_CACHE:path.join(temp,'node-cache')});
  logFd=fs.openSync(path.join(runDir,'services-'+generation+'.log'),'wx');serverNonce=undefined;
  launcher=await launchDirect('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r42alpha.runId='+runIdentity,
    '-jar',path.join(root,'backend/target/studio-backend-0.1.0.jar'),'--server.address=127.0.0.1','--server.port=8080','--studio.data-dir='+dataDir],root,env);
  await until('owned backend listening',async()=>{
    const pids=listeningPids();if(!pids.length)return false;
    assertServerOwner();
    try{return (await readApi('/system/health',2500)).databaseVersion===3;}
    catch(e){if(['ECONNREFUSED','ECONNRESET','EPIPE','UND_ERR_SOCKET'].includes(e.cause?.code)||e.name==='TimeoutError')return false;throw e;}
  },60000);
  await verifyServerBinding();
  await launchDirect('worker',python,['-m','studio_worker'],path.join(root,'worker'),env);
  await until('owned CPU worker',async()=>{
    assertServerOwner();rememberOwned();
    assert.ok(roots.every(p=>!p.error && p.child.exitCode===null && p.child.signalCode===null),'Owned service exited');
    const h=await readApi('/system/health',2500);return h.workerOnline && h.workerConfigured;
  });
  await verifyServerBinding();
  report.lifecycle.push({event:'service-bound',generation,runIdentity,dataDir,nonceSha256:sha(serverNonce)});
  const served=await fetch(base+'/',{signal:AbortSignal.timeout(10000)});
  assert.equal(served.status,200);assert.equal(sha(Buffer.from(await served.arrayBuffer())),before.runtime.web.files['index.html'].sha256);
}
async function stop() {
  if(!roots.length)return;
  const item={event:'stop-direct',generation,owned:[],errors:[]};report.lifecycle.push(item);
  for(const entry of roots) if(entry.child.pid && !entry.identity)
    item.errors.push('Initial identity missing for '+entry.role+'; direct handle recovery attempted, descendant cleanup cannot be certified');
  try{
    rememberOwned();item.owned=owned;
    // Sort actual parent/child relationships rather than depending on CIM enumeration order.
    const byPid=new Map(owned.map(p=>[p.ProcessId,p]));
    const depth=p=>{let n=0,seen=new Set();while(byPid.has(p.ParentProcessId)&&!seen.has(p.ParentProcessId)){seen.add(p.ParentProcessId);p=byPid.get(p.ParentProcessId);n++;}return n;};
    const manifest=path.join(runDir,'owned-'+generation+'.json');
    fs.writeFileSync(manifest,JSON.stringify([...owned].sort((a,b)=>depth(b)-depth(a))));
    const command="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $items=Get-Content -LiteralPath '"+manifest.replaceAll("'","''")+"' -Raw | ConvertFrom-Json; foreach($item in $items){ $p=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$item.ProcessId) -ErrorAction Stop; if($p -and $p.CreationDate.ToUniversalTime().ToString('o') -eq $item.Started){ try{Stop-Process -Id $item.ProcessId -Force -ErrorAction Stop}catch{if($_.FullyQualifiedErrorId -notlike 'NoProcessFoundForGivenId,*'){throw}} } }";
    const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,'Identity-checked cleanup failed: '+(result.stderr||result.error));
  }catch(e){item.errors.push(e.stack||String(e));}
  // These are original spawn handles, not a PID lookup or taskkill tree. This also
  // handles failure of the first post-spawn identity lookup before roots are captured.
  for(const entry of [...roots].reverse()){
    if(entry.child.exitCode===null && entry.child.signalCode===null){
      try{
        // A previous identity-checked stop may already have terminated it while
        // Node's exit callback is still queued. A false return is not proof of failure;
        // require the actual child exit below before reporting successful cleanup.
        const requested=entry.child.kill();
        (item.handleCleanup??=[]).push({role:entry.role,pid:entry.child.pid,requested});
      }catch(e){item.errors.push(e.stack||String(e));}
    }
  }
  try{
    await until('direct child handles closed',async()=>roots.every(p=>(!p.child.pid && p.error) || p.child.exitCode!==null || p.child.signalCode!==null),15000,false);
    const keys=new Set(owned.map(pidKey));
    assert.ok(!processSnapshot().some(p=>keys.has(pidKey(p))),'An observed owned process remains');
    await portFree();item.portFree=true;
  }catch(e){item.errors.push(e.stack||String(e));}
  writeReport();
  if(logFd!==undefined){fs.closeSync(logFd);logFd=undefined;}
  launcher=undefined;roots=[];owned=[];serverNonce=undefined;
  assert.deepEqual(item.errors,[],'Cleanup not fully verified; see lifecycle report (no external process was terminated)');
}
async function openBrowser() {
  const browserTemp = path.join(runDir, 'browser-temp-' + randomUUID());
  fs.mkdirSync(browserTemp);
  browser = await chromium.launch({ channel: 'msedge', headless: true,
    env: { ...process.env, TEMP: browserTemp, TMP: browserTemp, TMPDIR: browserTemp } });
  const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
  await context.route(base+'/**',async route=>{
    if(!['GET','HEAD','OPTIONS'].includes(route.request().method())){
      try{await verifyServerBinding();}
      catch(e){report.observerErrors.push('Service identity guard: '+String(e));await route.abort('blockedbyclient');return;}
    }
    await route.continue();
  });
  await verifyServerBinding();
  page=await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => report.pageErrors.push(e.stack || String(e)));
  page.on('dialog', dialog => {
    if (dialog.type() === 'beforeunload') void dialog.accept();
    else { report.observerErrors.push('Unexpected dialog: ' + dialog.type() + ' ' + dialog.message()); void dialog.dismiss(); }
  });
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'POST' && /\/(draft-previews|previews)$/.test(pathname))
      report.previewSubmissions.push({generation, path: pathname, request: request.postDataJSON()});
  });
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname, request = response.request();
    if (response.status() >= 400 && !(response.status() === 404 && request.method() === 'GET' && /\/face-(detections|landmarks)$/.test(pathname)))
      report.httpErrors.push({ path: pathname, status: response.status() });
  });
  // A response event only means headers arrived. Rapid undo/redo can abort a
  // preview before its body completes; observe successful bodies at completion.
  page.on('requestfinished', request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== 'POST' || !/\/(draft-previews|previews)$/.test(pathname)) return;
    const requestGeneration = generation;
    const task = (async () => {
      const response = await request.response();
      assert.ok(response, 'Completed preview request has no response');
      if (!response.ok()) return; // HTTP status is recorded by the response observer.
      const json = await response.json();
      report.previews.push({ generation: requestGeneration, path: pathname, request: request.postDataJSON(), ticket: json.data });
    })().catch(e => report.observerErrors.push({ path: pathname, request: request.postDataJSON(), error: String(e) }))
      .finally(() => pending.delete(task));
    pending.add(task);
  });
  page.on('requestfailed', request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== 'POST' || !/\/(draft-previews|previews)$/.test(pathname)) return;
    const failure = request.failure();
    const entry = { generation, path: pathname, request: request.postDataJSON(), failure };
    if (failure?.errorText === 'net::ERR_ABORTED') (report.cancelledPreviewRequests ??= []).push(entry);
    else report.observerErrors.push(entry);
  });
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
const recipeHash = recipe => sha(canonical(recipe));
async function state() {
  return page.evaluate(() => {
    // READ ONLY: no store action, setter, synthetic event, storage write or API call here.
    const editor = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('editor');
    const doc = editor?.active; if (!doc) return null;
    const masks = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('masks');
    const selection = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('object-selection');
    return JSON.parse(JSON.stringify({ photoId: doc.photo.id, basisId: doc.basisId, recipe: doc.draft,
      hash: doc.hash, dirty: doc.dirty, canEdit: editor.canEdit, canUndo: editor.canUndoDraft, canRedo: editor.canRedoDraft,
      generation: doc.generation, previewGeneration: doc.previewGeneration,
      previewTicket: doc.ticket, previewState: doc.previewState, previewError: doc.previewError,
      previewUrl: doc.previewUrl, previewQuality: doc.previewQuality, originalUrl: doc.originalUrl,
      mode: document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace')?.mode,
      masks: masks ? {pendingId:masks.pendingLassoId,selectedId:masks.selectedId,drawing:masks.drawingLasso,editing:masks.editing,tool:masks.tool} : null,
      selection: selection ? {busy:selection.busy,error:selection.error,job:selection.job,message:selection.message} : null,
      rawDraft: localStorage.getItem('tart:draft:' + doc.photo.id) }));
  });
}
async function stable() {
  return until('current draft/hash persisted', async () => {
    const s = await state(); if (!s || !s.canEdit || s.photoId !== current.photoId) return false;
    if (!s.dirty) return s;
    const raw = JSON.parse(s.rawDraft || 'null'), digest = recipeHash(s.recipe);
    return s.hash === digest && raw?.draftHash === digest && raw.basisRevisionId === s.basisId
      && canonical(raw.recipe) === canonical(s.recipe) && s;
  }, 30000);
}
async function jobDone(id) {
  return until('job ' + id, async () => {
    const job = await readApi('/jobs/' + id);
    if (['FAILED', 'CANCELLED'].includes(job.state)) throw new Error(JSON.stringify(job));
    return job.state === 'SUCCEEDED' && job;
  }, 300000);
}
async function rendered() {
  // Original-only editing modes hide the result pane; exit through actual canvas UI.
  for (const name of ['结束候选查看', '完成液化，查看结果', '完成锚点校准，查看结果', '完成范围编辑，查看结果']) {
    const button = page.locator('.canvas-badges').getByRole('button', { name, exact: true });
    if (await button.isVisible()) await button.click();
  }
  const s = await stable();
  if (!s.dirty) {
    // Catalog binds this artifact to the current revision; revision zero may
    // legitimately reuse the ingest PROXY without issuing a new preview POST.
    const photo = await until('published saved/ingest preview', async () => {
      const p = await readApi('/photos/' + s.photoId);
      return p.currentRevisionId === s.basisId && p.previewQuality === 'EXACT' && p.previewArtifactId && p;
    });
    assert.deepEqual(photo.currentRevision.recipe, s.recipe);
    const image = page.locator('.result-pane img');
    await expect.poll(() => image.getAttribute('src')).toContain(photo.previewArtifactId);
    await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);
    const response = await fetch(base + '/api/v1/artifacts/' + photo.previewArtifactId + '/content', { signal: AbortSignal.timeout(30000) });
    assert.equal(response.status, 200); const bytes = Buffer.from(await response.arrayBuffer()); assert.ok(bytes.length > 0);
    return { source: 'catalog current-revision artifact (including ingest proxy)', artifactId: photo.previewArtifactId,
      sha256: sha(bytes), recipeHash: recipeHash(s.recipe), basisId: s.basisId };
  }
  // Undo/redo may revisit the same hash while a new preview request is pending.
  // Bind the observed HTTP response to the current store ticket, never a historic
  // same-hash request. All store access here is read-only.
  const ticket = await until('current generation real preview ticket', async () => {
    const live = await state();
    assert.equal(live.photoId, s.photoId); assert.equal(live.basisId, s.basisId);
    assert.equal(live.hash, s.hash); assert.equal(live.previewGeneration, s.previewGeneration);
    assert.equal(live.previewError, '', 'Current preview failed');
    const currentTicket = live.previewTicket;
    if (!currentTicket || currentTicket.draftHash !== s.hash || currentTicket.revisionId !== s.basisId) return false;
    return report.previews.findLast(p => p.generation === generation
      && p.path.includes('/photos/' + s.photoId + '/')
      && p.request.draftHash === s.hash && p.request.basisRevisionId === s.basisId
      && p.ticket.jobId === currentTicket.jobId && p.ticket.renderKey === currentTicket.renderKey
      && p.ticket.previewQuality === currentTicket.previewQuality);
  });
  const job = await jobDone(ticket.ticket.jobId), artifact = job.artifacts.find(a => a.role === 'PREVIEW');
  assert.ok(artifact); assert.equal(job.photoId, s.photoId); assert.equal(job.revisionId, s.basisId);
  assert.equal(job.request.previewQuality ?? 'EXACT', ticket.ticket.previewQuality);
  assert.equal(job.request.draftHash, s.hash); assert.equal(job.request.basisRevisionId, s.basisId);
  assert.equal(job.request.renderKey, ticket.ticket.renderKey);
  const displayed = await until('current result artifact displayed', async () => {
    const live = await state();
    assert.equal(live.photoId, s.photoId); assert.equal(live.basisId, s.basisId);
    assert.equal(live.hash, s.hash); assert.equal(live.previewGeneration, s.previewGeneration);
    assert.equal(live.previewError, '', 'Current preview failed');
    assert.equal(live.previewTicket?.jobId, job.id);
    assert.equal(live.previewTicket?.renderKey, ticket.ticket.renderKey);
    assert.equal(live.previewTicket?.revisionId, s.basisId);
    assert.equal(live.previewTicket?.draftHash, s.hash);
    assert.equal(live.previewTicket?.previewQuality, ticket.ticket.previewQuality);
    if (live.previewState !== '' || live.previewQuality !== ticket.ticket.previewQuality) return false;
    const image = page.locator('.result-pane img');
    if (!live.previewUrl?.includes(artifact.id) || await image.count() !== 1) return false;
    if (!(await image.getAttribute('src'))?.includes(artifact.id)) return false;
    return await image.evaluate(img => img.complete && img.naturalWidth > 1) && live;
  }, 30000);
  const evidence = { jobId: job.id, artifactId: artifact.id, recipeHash: recipeHash(s.recipe), basisId: s.basisId,
    previewGeneration: displayed.previewGeneration, matchedCurrentTicket: true,
    previewState: displayed.previewState, previewQuality: displayed.previewQuality,
    jobRevisionId: job.revisionId, jobPreviewQuality: job.request.previewQuality ?? 'EXACT' };
  (report.renderedPreviews ??= []).push(evidence);
  return evidence;

}



async function openPhoto() {
  await page.goto(base + '/#/studio/' + current.projectId + '?photoId=' + current.photoId, { waitUntil: 'domcontentloaded' });
  await stable(); await rendered(); await masksPanel();
}
async function importSafe(label) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await verifyModeControls();
  await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('项目名称', { exact: true }).fill('R42 ' + label + ' ' + Date.now());
  await dialog.locator('input[type="file"]').setInputFiles(sampleFile);
  const [response] = await Promise.all([
    page.waitForResponse(r => /^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST' && r.ok(), { timeout: 120000 }),
    dialog.getByRole('button', { name: '导入照片', exact: true }).click(),
  ]);
  const result = (await response.json()).data;
  assert.deepEqual(result.rejected, []); assert.equal(result.photoIds.length, 1); assert.equal(result.ingestJobIds.length, 1);
  await jobDone(result.ingestJobIds[0]); await dialog.getByRole('button', { name: '完成', exact: true }).click();
  current = { projectId: new URL(response.url()).pathname.split('/')[4], photoId: result.photoIds[0] };
  const photo = await readApi('/photos/' + current.photoId);
  assert.equal(photo.displayName, path.basename(sampleFile)); assert.equal(photo.projectId, current.projectId);
  assert.equal(photo.width, 512); assert.equal(photo.height, 512); await openPhoto(); return { ...current };
}
async function saveUI() {
  const s = await stable(), old = (await readApi('/photos/' + current.photoId)).currentRevisionId;
  assert.ok(s.dirty, 'Save requires a real UI draft');
  await page.getByRole('button', { name: '保存版本', exact: true }).click();
  const photo = await until('saved revision', async () => { const p = await readApi('/photos/' + current.photoId); return p.currentRevisionId !== old && p; });
  assert.deepEqual(photo.currentRevision.recipe, s.recipe);
  await until('saved UI settled', async () => { const x = await stable(); return !x.dirty && x.basisId === photo.currentRevisionId && x.rawDraft === null; });
  await rendered(); return photo;
}
async function exportPNG(label) {
  const photo = await readApi('/photos/' + current.photoId);
  await page.locator('.filmstrip').getByRole('button', { name: '全选', exact: true }).click();
  await page.locator('.export-button').click();
  const dialog = page.getByRole('dialog', { name: '导出照片', exact: true });
  await dialog.getByLabel('文件格式').selectOption('PNG');
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/export-batches' && r.request().method() === 'POST' && r.ok()),
    dialog.getByRole('button', { name: '开始导出', exact: true }).click(),
  ]);
  const batch = (await response.json()).data; assert.equal(batch.items.length, 1); assert.equal(batch.options.format, 'PNG');
  const item = batch.items[0]; assert.equal(item.photoId, current.photoId); assert.equal(item.revisionId, photo.currentRevisionId);
  const job = await jobDone(item.jobId), artifact = job.artifacts.find(a => a.role === 'EXPORT');
  assert.equal(job.revisionId, photo.currentRevisionId); assert.equal(artifact?.mime, 'image/png');
  const responseFile = await fetch(base + '/api/v1/artifacts/' + artifact.id + '/content', { signal: AbortSignal.timeout(60000) });
  assert.equal(responseFile.status, 200); const bytes = Buffer.from(await responseFile.arrayBuffer());
  assert.equal(bytes.length, artifact.size); assert.equal(sha(bytes), artifact.sha256);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a'); assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  assert.equal(bytes.readUInt32BE(16), 512); assert.equal(bytes.readUInt32BE(20), 512);
  const file = path.join(runDir, label + '.png'); fs.writeFileSync(file, bytes, { flag: 'wx' });
  const tasks = page.getByRole('dialog', { name: '任务中心', exact: true });
  if (await tasks.isVisible()) await tasks.getByRole('button', { name: '关闭对话框', exact: true }).click();
  const evidence={file,sha256:artifact.sha256,jobId:job.id,revisionId:photo.currentRevisionId,batchId:batch.id};report.exports.push(evidence);return evidence;
}
const panel = () => page.locator('.inspector-panel');
async function masksPanel() {
  if ((await state())?.mode !== 'studio') await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();
  if (!(await panel().isVisible())) await page.getByRole('button',{name:'显示编辑器',exact:true}).click();
  const section = page.getByRole('button',{name:'蒙版与图层',exact:true});
  if (await section.getAttribute('aria-expanded') !== 'true') await section.click();
}

const alphaLayer=s=>s.recipe.localAdjustments.find(l=>l.mask.kind==='ALPHA');
async function ready(){
 await expect(page.locator('[data-testid="alpha-overlay"][data-ready="true"]')).toBeVisible({timeout:160000});
 await expect(page.getByTestId('alpha-overlay-status')).toHaveCount(0);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}
async function locateAlpha(){
 await masksPanel();
 const select=panel().locator('.mask-list > button').first();await select.click();
 await page.getByRole('button',{name:'移动模型蒙版',exact:true}).click();await ready();
}
async function input(label,value){const el=panel().getByLabel(label,{exact:true});await el.fill(String(value));await el.press('Tab');await stable();await ready();}
async function position(x,y=0){
 await input('模型蒙版水平位移',x);await input('模型蒙版垂直位移',y);
 assert.equal(alphaLayer(await stable()).mask.offsetX,x/100);assert.equal(alphaLayer(await stable()).mask.offsetY,y/100);
}
async function makeAlpha({hole=false}={}){
 await masksPanel();await page.getByRole('button',{name:'AI 识别主体',exact:true}).click();
 await until('real ALPHA recipe',async()=>alphaLayer(await stable()));
 await locateAlpha();
 for(const label of ['主体蒙版羽化数值','模型蒙版水平位移','模型蒙版垂直位移','模型蒙版旋转','画笔半径数值','画笔硬度数值','画笔不透明度数值'])await expect(page.getByLabel(label,{exact:true})).toHaveCount(1);
 await input('主体蒙版羽化数值',1);
 if(hole){
  for(const [label,value] of [['画笔半径数值',4],['画笔硬度数值',100],['画笔不透明度数值',100]]){
   const field=page.getByLabel(label,{exact:true});await field.fill(String(value));await field.press('Tab');
  }
  await page.getByRole('button',{name:'擦除模型蒙版',exact:true}).click();await ready();
  const box=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(box);
  await page.mouse.click(box.x+.5*box.width,box.y+.64*box.height);
  await until('one real UI circular erase stroke',async()=>alphaLayer(await stable()).mask.strokes?.length===1);
  await page.getByRole('button',{name:'移动模型蒙版',exact:true}).click();
 }
 await position(12.5);await position(0); // Produce and save a genuine v3 through UI.
 const s=await stable(),mask=alphaLayer(s).mask;assert.equal(mask.version,3);assert.equal(mask.feather,.01);
 assert.equal(s.recipe.background.mode,'TRANSPARENT');return mask;
}
async function capture(label){
 await ready();const s=await stable();
 const canvas=await page.getByTestId('alpha-overlay').evaluate(el=>({width:el.width,height:el.height,png:el.toDataURL('image/png')}));
 const overlay=path.join(runDir,label+'-overlay.png');fs.writeFileSync(overlay,Buffer.from(canvas.png.split(',')[1],'base64'),{flag:'wx'});
 await page.getByLabel('模型蒙版水平位移',{exact:true}).scrollIntoViewIfNeeded();
 const screenshot=path.join(runDir,label+'-professional.png');await page.screenshot({path:screenshot});
 const isTransparent=sampleFile?.endsWith('fixed-gap.png');
 const m=alphaLayer(s).mask;
 const guide=await until('matching real Worker guide response',async()=>report.previews.findLast(p=>
  p.generation===generation && p.path.includes('/photos/'+s.photoId+'/') && p.request.basisRevisionId===s.basisId
  && p.request.draftHash?.startsWith('alpha-guide-') && (!isTransparent ||
   (p.request.recipe.localAdjustments[0].mask.version===m.version && p.request.recipe.localAdjustments[0].mask.offsetX===m.offsetX && p.request.recipe.localAdjustments[0].mask.offsetY===m.offsetY && (p.request.recipe.localAdjustments[0].mask.rotation??0)===(m.rotation??0)))));
 const job=await jobDone(guide.ticket.jobId);assert.equal(job.photoId,s.photoId);assert.equal(job.revisionId,s.basisId);
 assert.equal(job.request.renderKey,guide.ticket.renderKey);assert.equal(job.request.draftHash,guide.request.draftHash);
 assert.equal(guide.ticket.previewQuality,'EXACT');
 const artifact=job.artifacts.find(a=>a.role==='PREVIEW');assert.ok(artifact);
 const r=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.equal(r.status,200);
 const bytes=Buffer.from(await r.arrayBuffer());assert.equal(sha(bytes),artifact.sha256);
 const guideFile=path.join(runDir,label+'-worker-guide.png');fs.writeFileSync(guideFile,bytes,{flag:'wx'});
 const savedRecipeFile=path.join(runDir,label+'-recipe.json');fs.writeFileSync(savedRecipeFile,JSON.stringify(s.recipe,null,2)+'\n',{flag:'wx'});
 const item={label,overlay,screenshot,width:canvas.width,height:canvas.height,photoId:s.photoId,basisId:s.basisId,mask:m,
  recipeHash:recipeHash(s.recipe),savedRecipeFile,guide:{jobId:job.id,artifactId:artifact.id,sha256:artifact.sha256,file:guideFile,mask:guide.request.recipe.localAdjustments[0].mask}};
 report.captures.push(item);writeReport();return item;
}
async function saveExport(label){
 await rendered();if((await stable()).dirty)await saveUI();return exportPNG(label);
}
async function restartCurrent(){
 const saved=await readApi('/photos/'+current.photoId);await Promise.all([...pending]);await browser.close();browser=undefined;
 await stop();await start();await openBrowser();await openPhoto();
 const s=await stable();assert.equal(s.dirty,false);assert.equal(s.rawDraft,null);assert.equal(s.basisId,saved.currentRevisionId);
 assert.deepEqual(s.recipe,saved.currentRevision.recipe);await locateAlpha();return {generation,basisId:s.basisId,freshBrowser:true,rawDraft:null};
}
async function easyScreenshot(label){
 await rendered();const prior=await stable();
 await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
 await rendered();const after=await stable();assert.equal(after.mode,'creative');assert.deepEqual(after.recipe,prior.recipe);
 const screenshot=path.join(runDir,label+'-easy.png');await page.screenshot({path:screenshot});
 report.captures.push({label:label+' easy shared result',screenshot,recipeHash:recipeHash(after.recipe),basisId:after.basisId,sharedRecipeUnchanged:true});
 await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await masksPanel();
 return {screenshot,sharedRecipeUnchanged:true};
}
let opaqueProject,opaqueBaseline,opaqueOverlay,clipped,clippedOverlay,recovered,recoveredOverlay,control,transparentProject,transparentBase,translated,rotated,rotatedOverlay;
try{
 await check('01 pinned R42 production build, isolated services and permitted fixtures',async()=>{
  assert.equal(fs.existsSync(dataDir),false);before=identities();report.before=before;verifyBuild();
  report.fixture=runPython(['fixtures',path.join(root,'assets/samples/astronaut.png'),runDir]);
  report.fixture.files=Object.fromEntries(['astronaut-opaque.png','astronaut-fixed-gap.png','astronaut-matte-control.png'].map(f=>[f,hash(path.join(runDir,f))]));
  await start();await openBrowser();return {build:report.build,fixture:report.fixture};
 });
 await check('02 UI-created saved v3 ALPHA baseline with a circular erase hole',async()=>{
  sampleFile=path.join(runDir,'astronaut-opaque.png');opaqueProject=await importSafe('opaque v3 recovery');await makeAlpha({hole:true});
  opaqueOverlay=await capture('opaque-baseline');opaqueBaseline=await saveExport('opaque-baseline-export');
  return {project:opaqueProject,mask:opaqueOverlay.mask,export:opaqueBaseline,overlayOracle:runPython(['overlay',opaqueOverlay.overlay,opaqueBaseline.file])};
 });
 await check('03 saved v3 translation clipped at +75 percent survives a full service restart',async()=>{
  await locateAlpha();await position(75);clippedOverlay=await capture('opaque-clipped');clipped=await saveExport('opaque-clipped-export');
  const replay=await restartCurrent();const reopened=await capture('opaque-clipped-reopened');
  assert.equal(alphaLayer(await stable()).mask.version,3);assert.equal(alphaLayer(await stable()).mask.offsetX,.75);
  return {replay,overlay:runPython(['equal',clippedOverlay.overlay,reopened.overlay]),export:clipped};
 });
 await check('04 returning the saved clipped v3 mask restores original regions and the hole',async()=>{
  await position(0);recoveredOverlay=await capture('opaque-restored');recovered=await saveExport('opaque-restored-export');
  const pixel=runPython(['recovery',opaqueBaseline.file,clipped.file,recovered.file]);
  const overlay=runPython(['equal',opaqueOverlay.overlay,recoveredOverlay.overlay]);
  return {pixel,png:compareExport(opaqueBaseline.file,recovered.file),overlay,workerOverlay:runPython(['overlay',recoveredOverlay.overlay,recovered.file]),easy:await easyScreenshot('opaque-restored')};
 });
 await check('05 saved restored mask replays from disk in another clean browser and Worker',async()=>{
  const replay=await restartCurrent();const image=await capture('opaque-restored-replayed');const output=await saveExport('opaque-restored-replayed-export');
  return {replay,overlay:runPython(['equal',recoveredOverlay.overlay,image.overlay]),png:compareExport(recovered.file,output.file)};
 });
 await check('06 real Worker opaque matte control computes the unclipped model alpha',async()=>{
  sampleFile=path.join(runDir,'astronaut-matte-control.png');const project=await importSafe('matte control');await makeAlpha();
  const image=await capture('matte-control');control=await saveExport('matte-control-export');
  return {project,export:control,overlay:runPython(['overlay',image.overlay,control.file]),purpose:'Independent comparison basis: same white-composited model input as transparent sample; all output generated by real Worker jobs'};
 });
 await check('07 transparent source gap stays fixed in a saved v3 baseline',async()=>{
  sampleFile=path.join(runDir,'astronaut-fixed-gap.png');transparentProject=await importSafe('fixed source gap');await makeAlpha();
  const image=await capture('transparent-baseline');transparentBase=await saveExport('transparent-baseline-export');
  return {project:transparentProject,oracle:runPython(['transparent',control.file,sampleFile,transparentBase.file,image.overlay,'identity'])};
 });
 await check('08 v3 translation leaves the source gap fixed and has no translated ghost hole',async()=>{
  await locateAlpha();await position(12.5);const image=await capture('transparent-translated');translated=await saveExport('transparent-translated-export');
  assert.equal(image.mask.version,3);
  return {mask:image.mask,oracle:runPython(['transparent',control.file,sampleFile,translated.file,image.overlay,'translate64'])};
 });
 await check('09 v4 clockwise rotation leaves source transparency in image coordinates',async()=>{
  await locateAlpha();await position(0);await input('模型蒙版旋转',90);rotatedOverlay=await capture('transparent-rotated');rotated=await saveExport('transparent-rotated-export');
  assert.equal(rotatedOverlay.mask.version,4);
  return {mask:rotatedOverlay.mask,oracle:runPython(['transparent',control.file,sampleFile,rotated.file,rotatedOverlay.overlay,'rotate90']),easy:await easyScreenshot('transparent-rotated')};
 });
 await check('10 rotated transparency replays with fresh services, identical PNG and overlay',async()=>{
  const replay=await restartCurrent();const image=await capture('transparent-rotated-replayed');const output=await saveExport('transparent-rotated-replayed-export');
  return {replay,overlay:runPython(['equal',rotatedOverlay.overlay,image.overlay]),png:compareExport(rotated.file,output.file),
   oracle:runPython(['transparent',control.file,sampleFile,output.file,image.overlay,'rotate90'])};
 });
 await Promise.all([...pending]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.httpErrors,[]);assert.deepEqual(report.observerErrors,[]);report.status='passed';
}catch(error){
 report.status='failed';report.error=error.stack||String(error);
 if(page&&!page.isClosed()){
  try{report.failureState=await state();fs.writeFileSync(path.join(runDir,'failure-dom.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(runDir,'failure.png')});}catch(e){report.failureEvidenceError=String(e);}
 }
}finally{
 const fail=(step,error)=>{report.status='failed';(report.cleanupErrors??=[]).push({step,error:error.stack||String(error)});};
 try{if(browser)await browser.close();}catch(e){fail('close headless Edge',e);}
 try{await stop();}catch(e){fail('stop only owned PID + CreationDate',e);}
 report.port8080FinallyFree=false;try{await portFree();report.port8080FinallyFree=true;}catch(e){fail('final port availability',e);}
 if(logFd!==undefined)try{fs.closeSync(logFd);}catch(e){fail('log close',e);}
 if(before)try{
  report.after=identities();assert.deepEqual(report.after,before,'Formal data, samples, sources, model files, JAR or frontend/dist changed');report.isolationUnchanged=true;
 }catch(e){report.isolationUnchanged=false;fail('formal data and runtime fingerprints',e);}
 if(report.buildReceiptSnapshot)try{assert.equal(hash(report.buildReceiptSnapshot.file),report.buildReceiptSnapshot.sha256);report.buildReceiptSnapshot.unchanged=true;}catch(e){fail('receipt snapshot',e);}
 if(interrupted)fail('interrupted',interrupted);
 report.finishedAt=new Date().toISOString();writeReport();
}
console.log('R42 ALPHA '+report.status+': '+reportFile);
if(report.status!=='passed'){console.error(report.error||JSON.stringify(report.cleanupErrors));process.exitCode=1;}
