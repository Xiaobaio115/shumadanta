import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Main agent builds first; then: node scripts/verify-r42-selection-live.mjs
// R42 bounded acceptance, retaining the reviewed R42 PID/time/nonce lifecycle.
// All business mutations use UI; synthetic interruption events are identified separately.
// All subsequent mutations use actual UI; evaluate callbacks are read-only.
// No imports of old runners (their top-level bodies start services). No build performed here.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Refuse linked .run');
fs.mkdirSync(runParent, { recursive: true });
const runDir = path.join(runParent, 'r42-selection-live-' + Date.now() + '-' + randomUUID());
fs.mkdirSync(runDir); // Never reuse, delete or overwrite another run.
// Playwright creates its profile/artifact directories in this Node process's temp root.
// Child env alone would leave those paths in the user's ordinary temporary folder.
Object.assign(process.env, { TEMP: runDir, TMP: runDir, TMPDIR: runDir, PYTHONDONTWRITEBYTECODE: '1' });
fs.copyFileSync(path.join(root, 'scripts/verify-r42-selection-live.mjs'), path.join(runDir, 'runner.mjs'));
const dataDir = path.join(runDir, 'data'), reportFile = path.join(runDir, 'report.json');
const report = { startedAt: new Date().toISOString(), status: 'running', runDir, dataDir,
  scope: 'R42 pending lasso, pointer interruption, real GrabCut, manual contour edits and PNG replay',
  boundary: 'Generated circle and flat images; actual production UI + Java + CPU Worker. No semantic/object-name or hair-quality claim.',
  exclusions: ['Portrait/hair visual quality', 'RAW', 'Desktop shell',
    'contact.jpg and unapproved/nude inputs', 'R36 same-page nonce recovery'],
  checks: [], lifecycle: [], previews: [], previewSubmissions: [], pageErrors: [], httpErrors: [], observerErrors: [] };
let launcher, logFd, browser, page, current, interrupted, before, sampleFile, generation = 0, owned = [];
let roots = [], serverNonce;
const runIdentity = randomUUID();
const pending = new Set();
const writeReport = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
process.once('SIGINT', () => { interrupted = new Error('SIGINT'); });
process.once('SIGTERM', () => { interrupted = new Error('SIGTERM'); });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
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
function identities() {
  const files = ['backend/target/studio-backend-0.1.0.jar', 'scripts/start.mjs', 'scripts/dev.mjs',
    'scripts/environment.mjs', 'scripts/doctor.mjs', 'scripts/build.mjs', 'scripts/verify-r42-selection-live.mjs',
    'scripts/verify-r37-png-replay.py', 'scripts/verify-r37-geometry-order.mjs',
    'scripts/verify-r40-beauty-sampling-live.mjs', 'scripts/validate-r40.mjs',
    'frontend/tests/r41-face-provenance.test.ts', 'verification/r40-validation.json', 'verification/r40-final-consistency.json',
    'package.json', 'package-lock.json', 'frontend/package.json', 'frontend/package-lock.json', 'backend/pom.xml',
    'releases/digitaltart-r39-local-web.zip', 'verification/r39-package.json', 'verification/r39-integration.json'];
  return {
    production: fingerprint(path.join(root, 'data')),
    samples: Object.fromEntries(['assets/samples/astronaut.png', 'assets/samples/README.md', 'assets/samples/source-metadata.py'].map(name => [name, hash(path.join(root, name))])),
    runtime: { files: Object.fromEntries(files.map(file => [file, hash(path.join(root, file))])),
      web: fingerprint(path.join(root, 'frontend/dist')), frontend: fingerprint(path.join(root, 'frontend/src')),
      backend: fingerprint(path.join(root, 'backend/src')), worker: fingerprint(path.join(root, 'worker/studio_worker'), file => file.endsWith('.py')) },
  };
}
function chooseSample() {
  const fixture = spawnSync(python, ['-B','-X','utf8','-c',
    'from PIL import Image,ImageDraw; import sys; from pathlib import Path; p=Path(sys.argv[1]); i=Image.new("RGB",(512,512),(245,245,245)); ImageDraw.Draw(i).ellipse((120,120,392,392),fill=(40,60,220)); i.save(p/"circle.png"); Image.new("RGB",(512,512),(245,245,245)).save(p/"blank.png")',runDir],
    {cwd:root,windowsHide:true,encoding:'utf8'});
  assert.equal(fixture.status,0,fixture.stderr || String(fixture.error));
  sampleFile = path.join(runDir,'circle.png');
  report.sample = {file:sampleFile,sha256:hash(sampleFile),kind:'synthetic high-contrast circle',boundary:'Coordinates and real GrabCut/output only; no portrait/hair quality claim'};
}
function verifyBuild() {
  const jar = path.join(root, 'backend/target/studio-backend-0.1.0.jar');
  const sources = ['frontend', 'backend', 'worker'].flatMap(key => Object.keys(before.runtime[key].files)
    .map(file => path.join(root, key === 'worker' ? 'worker/studio_worker' : key + '/src', file)));
  const newest = Math.max(...sources.map(file => fs.statSync(file).mtimeMs));
  assert.ok(fs.statSync(jar).mtimeMs >= newest, 'Build is older than source: main agent must finish a full npm run build first');
  const code = 'import sys,json,zipfile,hashlib\nwith zipfile.ZipFile(sys.argv[1]) as z:\n print(json.dumps({n[len("BOOT-INF/classes/static/"):]:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("BOOT-INF/classes/static/") and not n.endswith("/")}))';
  const result = spawnSync(python, ['-X', 'utf8', '-c', code, jar], { windowsHide: true, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const bundled = JSON.parse(result.stdout), dist = Object.fromEntries(Object.entries(before.runtime.web.files).map(([k, v]) => [k, v.sha256]));
  assert.ok(dist['index.html']); assert.deepEqual(bundled, dist, 'Production JAR must contain the exact current frontend/dist');
  const receiptPath = path.join(root, 'verification/r42-validation.json');
  // Pin the exact receipt before services/browser start. The main agent can
  // later update the aggregate receipt without losing this run's build evidence.
  const receiptSha256 = hash(receiptPath), receiptSnapshot = path.join(runDir, 'r42-validation.json');
  fs.copyFileSync(receiptPath, receiptSnapshot, fs.constants.COPYFILE_EXCL);
  assert.equal(hash(receiptSnapshot), receiptSha256, 'Receipt changed while copying its run snapshot');
  assert.equal(hash(receiptPath), receiptSha256, 'Receipt changed during preflight');
  report.buildReceiptSnapshot = { source: receiptPath, file: receiptSnapshot, sha256: receiptSha256 };
  writeReport();
  const receipt = JSON.parse(fs.readFileSync(receiptSnapshot, 'utf8'));
  assert.equal(receipt.sourceInputsUnchangedDuringValidation, true, 'Build inputs were not frozen');
  assert.equal(receipt.build.status, 'passed');
  assert.equal(receipt.build.jarSha256, hash(jar), 'JAR differs from the validated R42 build');
  assert.deepEqual(receipt.build.webFiles, dist, 'Web files differ from the validated R42 build');
  assert.ok(receipt.sourceInputs && typeof receipt.sourceInputs === 'object' && !Array.isArray(receipt.sourceInputs), 'Missing source input inventory');
  const sourceInputCount = Object.keys(receipt.sourceInputs).length;
  assert.ok(sourceInputCount > 300, 'R42 receipt must contain more than 300 validated source inputs');
  for (const [file, expected] of Object.entries(receipt.sourceInputs)) {
    const resolved = path.resolve(root, file), relative = path.relative(root, resolved);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Build input must stay inside this project');
    assert.match(expected, /^[a-f0-9]{64}$/, 'Invalid receipt input digest: ' + file);
    assert.equal(hash(resolved), expected, 'Input changed since the R42 build: ' + file);
  }
  for (const file of ['frontend/src/stores/masks.ts', 'frontend/src/components/PolygonSelectionOverlay.vue',
    'frontend/tests/r42-lasso-draft.test.ts']) assert.ok(receipt.sourceInputs[file], 'R42 receipt omits required input: ' + file);
  // The verifier may be finalized after the product build; pin its own run copy independently.
  report.runnerSha256 = hash(path.join(runDir, 'runner.mjs'));
  assert.equal(report.runnerSha256, hash(path.join(root, 'scripts/verify-r42-selection-live.mjs')));
  report.build = { jarSha256: hash(jar), newestSourceMtime: new Date(newest).toISOString(), bundledWebMatchesDist: true,
    validatedBuildReceipt: receiptSnapshot, validatedBuildReceiptSource: receiptPath, validatedBuildReceiptSha256: receiptSha256, validatedSourceInputs: sourceInputCount };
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
  assert.ok(actual.CommandLine?.includes('-Ddigitaltart.r42.runId='+runIdentity),'Wrong run identity');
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
  launcher=await launchDirect('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r42.runId='+runIdentity,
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
  return { file, sha256: artifact.sha256, jobId: job.id, revisionId: photo.currentRevisionId, batchId: batch.id };
}
async function saveAndReplay(label) {
  const photo = await saveUI();
  const savedRecipeFile = path.join(runDir, label + '-saved-recipe.json');
  fs.writeFileSync(savedRecipeFile, JSON.stringify(photo.currentRevision.recipe, null, 2) + '\n', { flag: 'wx' });
  const savedRecipeSha256 = hash(savedRecipeFile), first = await exportPNG(label + '-before-restart');
  await Promise.all([...pending]); await browser.close(); browser = undefined;
  await stop(); await start(); await openBrowser(); await openPhoto(); // Fresh browser context, no draft/storage injection.
  const replay = await stable(); assert.equal(replay.basisId, photo.currentRevisionId);
  assert.deepEqual(replay.recipe, photo.currentRevision.recipe); assert.equal(replay.dirty, false); assert.equal(replay.rawDraft, null);
  const preview = await rendered(), second = await exportPNG(label + '-after-restart');
  const compared = spawnSync(python, [path.join(root, 'scripts/verify-r37-png-replay.py'), first.file, second.file],
    { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 30000 });
  assert.equal(compared.status, 0, 'Lossless PNG replay failed: ' + (compared.stderr || compared.error));
  const pixelComparison = JSON.parse(compared.stdout); assert.equal(pixelComparison.passed, true);
  return { first, second, preview, pixelComparison, freshBrowserContext: true,
    savedRecipe: photo.currentRevision.recipe, savedRecipeFile, savedRecipeSha256, savedRecipeHash: recipeHash(photo.currentRevision.recipe),
    note: 'Exact RGBA and ICC except creation timestamp; file hashes recorded separately. Renderer cache is not forcibly invalidated; no visual quality oracle' };
}

const panel = () => page.locator('.inspector-panel');
const polygon = s => s.recipe.localAdjustments.find(layer => layer.mask.kind === 'POLYGON');
const area = points => Math.abs(points.reduce((sum,p,i) => {const q=points[(i+1)%points.length];return sum+p[0]*q[1]-p[1]*q[0];},0))/2;
async function masksPanel() {
  if (!(await panel().isVisible())) await page.getByRole('button',{name:'显示编辑器',exact:true}).click();
  const section = page.getByRole('button',{name:'蒙版与图层',exact:true});
  if (await section.getAttribute('aria-expanded') !== 'true') await section.click();
}
async function locate() {
  if (!await page.getByTestId('polygon-selection').isVisible()) await panel().locator('.mask-list > button').first().click();
  await expect(page.getByTestId('polygon-selection')).toBeVisible();
}
async function frame() { return page.getByTestId('mask-image-frame').boundingBox(); }
async function clickPoints(points) {
  const f=await frame(); assert.ok(f && f.width>100);
  for(const [x,y] of points) await page.mouse.click(f.x+f.width*x,f.y+f.height*y);
}
async function handDraw(points) {
  const f=await frame(), [first,...rest]=points;
  await page.mouse.move(f.x+f.width*first[0],f.y+f.height*first[1]); await page.mouse.down();
  for(const [x,y] of rest) await page.mouse.move(f.x+f.width*x,f.y+f.height*y,{steps:8});
  await page.mouse.up();
}
async function dragHandle(locator,dx=.035,dy=.015,release=true,button='left') {
  const f=await frame(), box=await locator.boundingBox(); assert.ok(box && f);
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y); await page.mouse.down({button});
  await page.mouse.move(x+f.width*dx,y+f.height*dy,{steps:8});
  if(release) await page.mouse.up({button});
}
async function history(direction,expected) {
  await panel().getByRole('button',{name:direction==='undo'?'撤销草稿操作':'重做草稿操作',exact:true}).click();
  await until('one-step history',async()=>canonical((await stable()).recipe)===canonical(expected.recipe),30000);
}
async function unchanged(before,label) {
  const after=await stable(); assert.deepEqual(after.recipe,before.recipe,label); assert.equal(after.generation,before.generation,label+' generation');
  assert.equal(after.canUndo,before.canUndo,label+' undo'); assert.equal(after.canRedo,before.canRedo,label+' redo');
  return after;
}
async function input(label,value) {const el=panel().getByLabel(label,{exact:true});await el.fill(String(value));await el.press('Tab');}
let rough,refined,circleProject;
try {
  await check('01 isolated production build and generated input',async()=>{
    assert.equal(fs.existsSync(dataDir),false); chooseSample(); before=identities(); verifyBuild(); report.before=before;
    await start(); await openBrowser(); return {sample:report.sample,build:report.build};
  });
  await check('02 actual UI import and clean preview',async()=>{circleProject=await importSafe('circle');return {...circleProject,preview:await rendered()};});
  await check('03 unfinished clicks + Escape do not persist geometry or create undo',async()=>{
    await masksPanel(); const before=await stable(); await page.getByTestId('add-lasso').click();
    await expect(page.getByTestId('object-refine')).toBeDisabled(); await clickPoints([[.1,.1],[.9,.1]]);
    await unchanged(before,'unfinished lasso'); assert.ok((await state()).masks.pendingId);
    await page.keyboard.press('Escape'); const after=await unchanged(before,'cancelled lasso'); assert.equal(after.masks.pendingId,'');
    return {dirty:after.dirty,canUndo:after.canUndo,placeholderPersisted:false};
  });
  await check('04 click contour closes with Enter and creates one undo step',async()=>{
    const before=await stable(); await page.getByTestId('add-lasso').click();
    await clickPoints([[.1,.1],[.9,.1],[.9,.9],[.1,.9]]); assert.equal((await state()).recipe.localAdjustments.length,0);
    await page.keyboard.press('Enter'); rough=await until('committed rough contour',async()=>{const s=await stable();return polygon(s) && s;});
    assert.ok(area(polygon(rough).mask.points)>.5); await history('undo',before); assert.equal((await state()).canUndo,false);
    await history('redo',rough); await locate(); return {vertices:polygon(rough).mask.points.length,area:area(polygon(rough).mask.points)};
  });
  await check('05 real CPU GrabCut follows the circle; undo/redo preserves both contours',async()=>{
    await page.getByTestId('object-refine').click();
    refined=await until('refined circle',async()=>{const s=await stable(),p=polygon(s);if(s.selection?.error)throw new Error(s.selection.error);return p && area(p.mask.points)>.18 && area(p.mask.points)<.26 && s;});
    const result=refined.selection?.job; assert.equal(result?.state,'SUCCEEDED');
    await history('undo',rough); await history('redo',refined); await locate();
    return {job:result,roughArea:area(polygon(rough).mask.points),refinedArea:area(polygon(refined).mask.points),vertices:polygon(refined).mask.points.length};
  });
  await check('06 cancelled move/vertex gestures leave recipe and history unchanged',async()=>{
    const evidence=[];
    for(const kind of ['move','vertex']) for(const reason of ['Escape','pointercancel','lostpointercapture','blur','resize','wheel','Space']) {
      await locate(); const before=await stable();
      const handle=kind==='move'?page.getByTestId('polygon-move'):page.locator('[data-testid="polygon-selection"] [data-vertex="0"]');
      await dragHandle(handle,.025,.02,false);
      if(reason==='Escape')await page.keyboard.press('Escape');
      else if(reason==='pointercancel'||reason==='lostpointercapture')await page.getByTestId('polygon-selection').locator('svg').dispatchEvent(reason,{pointerId:1});
      else if(reason==='blur')await page.locator('body').dispatchEvent('blur',{bubbles:true});
      else if(reason==='resize')await page.setViewportSize({width:1380,height:960});
      else if(reason==='wheel')await page.mouse.wheel(0,100);
      else await page.keyboard.down('Space');
      await page.mouse.up(); if(reason==='Space')await page.keyboard.up('Space');
      await unchanged(before,kind+'/'+reason); await page.setViewportSize({width:1440,height:1000});
      await page.getByRole('button',{name:'适应',exact:true}).click();
      evidence.push({kind,reason,passed:true,syntheticInterruption:['pointercancel','lostpointercapture','blur'].includes(reason)});
    }
    return evidence;
  });
  await check('07 Space and middle-button pan from selection handles without editing geometry',async()=>{
    for(const button of ['space','middle']) {
      await locate(); const before=await stable(),f=await frame();
      if(button==='space') {await page.locator('.canvas-stage').focus();await page.keyboard.down('Space');}
      await dragHandle(page.getByTestId('polygon-move'),.04,.02,true,button==='middle'?'middle':'left');
      if(button==='space')await page.keyboard.up('Space');
      await unchanged(before,button+' pan'); const moved=await frame();assert.ok(Math.abs(moved.x-f.x)>5,'pan must actually move the viewport');
      await page.getByRole('button',{name:'适应',exact:true}).click();
    }
    return {space:true,middle:true};
  });
  await check('08 accepted vertex and whole-selection moves are each one undo step',async()=>{
    const evidence=[];
    for(const kind of ['vertex','move']) {
      await locate(); const before=await stable(),handle=kind==='move'?page.getByTestId('polygon-move'):page.locator('[data-testid="polygon-selection"] [data-vertex="0"]');
      await dragHandle(handle,.035,0); const after=await stable(); assert.notDeepEqual(polygon(after).mask.points,polygon(before).mask.points);
      if(kind==='move')for(let i=0;i<polygon(before).mask.points.length;i++)assert.ok(Math.abs(polygon(after).mask.points[i][0]-polygon(before).mask.points[i][0]-.035)<.003);
      await history('undo',before); await history('redo',after); evidence.push({kind,before:polygon(before).mask.points,after:polygon(after).mask.points});
    }
    return evidence;
  });
  await check('09 redrawing can be cancelled; freehand commits one replacement',async()=>{
    await locate(); const before=await stable(); await panel().getByRole('button',{name:'重新圈选',exact:true}).click();
    await clickPoints([[.12,.12],[.8,.12]]); await page.keyboard.press('Escape'); await unchanged(before,'cancel redraw');
    await panel().getByRole('button',{name:'重新圈选',exact:true}).click();
    await handDraw([[.18,.18],[.85,.18],[.85,.85],[.18,.85],[.18,.18]]);
    const redrawn=await stable();assert.notDeepEqual(polygon(redrawn).mask.points,polygon(before).mask.points);
    await history('undo',before);await history('redo',redrawn);await history('undo',before);return {cancelled:true,freehandOneStep:true};
  });
  await check('10 exposure/feather update the real draft and preview without saving a version',async()=>{
    const version=(await readApi('/photos/'+current.photoId)).currentRevisionId;
    await input('套索羽化数值',0);await input('蒙版曝光数值',.8);const s=await stable();
    assert.equal(polygon(s).mask.feather,0);assert.equal(polygon(s).exposureEv,.8);
    const preview=await rendered();assert.equal((await readApi('/photos/'+current.photoId)).currentRevisionId,version);return {preview,recipeHash:recipeHash(s.recipe),unsaved:true};
  });
  await check('11 easy mode exposes effect presets and hides professional contour controls',async()=>{
    const before=await stable();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
    await page.getByRole('button',{name:'圈选',exact:true}).click();await expect(page.getByTestId('easy-selection')).toBeVisible();
    await expect(page.getByTestId('object-refine')).toHaveCount(0);await expect(page.locator('[data-vertex]')).toHaveCount(0);
    await page.getByTestId('easy-brighten').click();assert.equal(polygon(await stable()).exposureEv,.7);
    await page.getByTestId('easy-darken').click();const dark=await stable();assert.equal(polygon(dark).mask.inverted,true);assert.equal(polygon(dark).exposureEv,-.6);
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await masksPanel();
    await panel().getByLabel('反选当前蒙版',{exact:true}).uncheck();await input('蒙版曝光数值',.8);assert.deepEqual((await stable()).recipe,before.recipe);
    return {sharedRecipe:true,presetsImmediate:true,professionalVerticesHidden:true};
  });
  await check('12 actual UI save/PNG and fresh-browser service restart replay',async()=>{
    report.finalReplay=await saveAndReplay('r42-selection');return report.finalReplay;
  });
  await check('13 decoded PNG changes the selected center and preserves distant background',async()=>{
    const result=spawnSync(python,['-B','-X','utf8','-c',
      'from PIL import Image; import sys,json; import numpy as np; a=np.array(Image.open(sys.argv[1]).convert("RGBA")); b=np.array(Image.open(sys.argv[2]).convert("RGBA")); assert a.shape==b.shape==(512,512,4); delta=np.abs(a.astype(int)-b.astype(int)); outside=np.zeros((512,512),dtype=bool); outside[:32,:]=True;outside[-32:,:]=True;outside[:,:32]=True;outside[:,-32:]=True; assert int(delta[outside].max())==0; assert int(b[256,256,:3].sum())>int(a[256,256,:3].sum())+20; print(json.dumps({"outsideMaximumDifference":int(delta[outside].max()),"changedPixels":int(np.any(delta>0,axis=2).sum()),"centerBefore":a[256,256].tolist(),"centerAfter":b[256,256].tolist()}))',
      sampleFile,report.finalReplay.first.file],{cwd:root,windowsHide:true,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr||String(result.error));return JSON.parse(result.stdout);
  });
  await check('14 low-contrast failure is explicit and leaves the rough contour intact',async()=>{
    sampleFile=path.join(runDir,'blank.png');const project=await importSafe('blank');await page.getByTestId('add-lasso').click();
    await clickPoints([[.1,.1],[.9,.1],[.9,.9],[.1,.9]]);await page.keyboard.press('Enter');const before=await stable();
    await page.getByTestId('object-refine').click();await until('explicit GrabCut failure',async()=>{const s=await state();return !s.selection?.busy && !!s.selection?.error;});
    const after=await unchanged(before,'failed selection');await expect(page.getByTestId('object-refine-error')).toBeVisible();
    return {...project,error:after.selection.error,job:after.selection.job,unchanged:true};
  });
  await Promise.all([...pending]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.httpErrors,[]);assert.deepEqual(report.observerErrors,[]);report.status='passed';
} catch (error) {
  report.status = 'failed'; report.error = error.stack || String(error);
  if (page && !page.isClosed()) { try { report.failureState = await state(); } catch (e) { report.failureStateError = String(e); } }
} finally {
  const fail = (step, error) => { report.status = 'failed'; (report.cleanupErrors ??= []).push({ step, error: error.stack || String(error) }); };
  try { if (browser) await browser.close(); } catch (e) { fail('close headless Edge', e); }
  try { await stop(); } catch (e) { fail('stop only owned processes by PID + CreationDate', e); }
  // Unconditional, including preflight failures with no launcher. Never kill an existing listener.
  report.port8080FinallyFree = false;
  try { await portFree(); report.port8080FinallyFree = true; } catch (e) { fail('final port 8080 availability', e); }
  if (logFd !== undefined) { try { fs.closeSync(logFd); } catch (e) { fail('close log', e); } }
  if (before) {
    try {
      report.after = identities();
      for (const key of ['production', 'samples', 'runtime']) assert.deepEqual(report.after[key], before[key], key + ' must remain byte-identical');
      report.isolationUnchanged = true;
    } catch (e) { report.isolationUnchanged = false; fail('production/sample/source/build fingerprints', e); }
  }
  if (report.buildReceiptSnapshot) {
    try { assert.equal(hash(report.buildReceiptSnapshot.file), report.buildReceiptSnapshot.sha256); report.buildReceiptSnapshot.unchanged = true; }
    catch (e) { fail('immutable run build receipt snapshot', e); }
  }
  if (interrupted) fail('interrupted', interrupted);
  report.finishedAt = new Date().toISOString(); writeReport();
}
console.log('R42 ' + report.status + ': ' + reportFile);
if (report.status !== 'passed') { console.error(report.error || JSON.stringify(report.cleanupErrors)); process.exitCode = 1; }
