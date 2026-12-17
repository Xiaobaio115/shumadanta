import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Build separately, then: node scripts/verify-r40-beauty-sampling-live.mjs
// Derived from R39 continuity checks; inherited release evidence remains R39.
// Real UI mutations and read-only assertions. No direct business API writes.
// This is a LIVE runner: syntax-check with node --check; execute only after the R40 receipt is frozen.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Refuse linked .run');
fs.mkdirSync(runParent, { recursive: true });
const runDir = path.join(runParent, 'r40-beauty-sampling-live-' + Date.now() + '-' + randomUUID());
fs.mkdirSync(runDir); // Never reuse, delete or overwrite another run.
// Playwright creates its profile/artifact directories in this Node process's temp root.
// Child env alone would leave those paths in the user's ordinary temporary folder.
Object.assign(process.env, { TEMP: runDir, TMP: runDir, TMPDIR: runDir, PYTHONDONTWRITEBYTECODE: '1' });
fs.copyFileSync(path.join(root, 'scripts/verify-r40-beauty-sampling-live.mjs'), path.join(runDir, 'runner.mjs'));
const dataDir = path.join(runDir, 'data'), reportFile = path.join(runDir, 'report.json');
const report = { startedAt: new Date().toISOString(), status: 'running', runDir, dataDir,
  scope: 'Real browser cheek-sampling concordance, overlap consensus, batch continuity and full-six-layer saved PNG replay',
  boundary: 'One licensed group photo and six actual detected faces; sampling/lifecycle evidence, not a general detection, aesthetic or protected-core pixel certification.',
  exclusions: ['Broader multi-person/occlusion visual quality and protected-core pixel audit (main agent)', 'Visual certification/screenshots', 'RAW', 'Desktop shell',
    'contact.jpg and unapproved/nude inputs', 'R36 same-page nonce recovery'],
  checks: [], lifecycle: [], previews: [], pageErrors: [], httpErrors: [], observerErrors: [] };
let launcher, logFd, browser, page, current, interrupted, before, sampleFile, generation = 0, owned = [];
let roots = [], serverNonce, validatedSourceInputs;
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
    'scripts/environment.mjs', 'scripts/doctor.mjs', 'scripts/build.mjs', 'scripts/verify-r40-beauty-sampling-live.mjs',
    'scripts/verify-r37-png-replay.py', 'scripts/verify-r39-beauty-continuity.mjs',
    'package.json', 'package-lock.json', 'frontend/package.json', 'frontend/package-lock.json', 'backend/pom.xml',
    'releases/digitaltart-r39-local-web.zip', 'verification/r39-package.json', 'verification/r39-integration.json'];
  return {
    production: fingerprint(path.join(root, 'data')),
    samples: Object.fromEntries(['verification/r25-samples/group-four.jpg', 'verification/r25-samples/manifest.json', 'verification/R25-SOURCES.md'].map(name => [name, hash(path.join(root, name))])),
    runtime: { files: Object.fromEntries(files.map(file => [file, hash(path.join(root, file))])),
      web: fingerprint(path.join(root, 'frontend/dist')), frontend: fingerprint(path.join(root, 'frontend/src')),
      backend: fingerprint(path.join(root, 'backend/src')), worker: fingerprint(path.join(root, 'worker/studio_worker'), file => file.endsWith('.py')) },
  };
}
function chooseSample() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'verification/r25-samples/manifest.json'), 'utf8'));
  const sample = manifest.samples.find(s => s.filename === 'group-four.jpg');
  assert.equal(sample.license, 'CC BY 4.0'); assert.equal(sample.author, 'Abiba Pauline');
  assert.equal(sample.localPath, 'verification/r25-samples/group-four.jpg');
  sampleFile = path.join(root, sample.localPath);
  const expected = 'a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c';
  assert.equal(sample.sha256, expected); assert.equal(hash(sampleFile), expected);
  report.sample = { file: sample.localPath, sha256: expected, author: sample.author, license: sample.license,
    source: sample.pageUrl, dimensions: [3088, 2316], policy: 'Authorized local source; no downloads, other images or GUI' };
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
  const receiptPath = path.join(root, 'verification/r40-validation.json');
  // Pin the exact receipt before services/browser start. The main agent can
  // later update the aggregate receipt without losing this run's build evidence.
  const receiptSha256 = hash(receiptPath), receiptSnapshot = path.join(runDir, 'r40-validation.json');
  fs.copyFileSync(receiptPath, receiptSnapshot, fs.constants.COPYFILE_EXCL);
  assert.equal(hash(receiptSnapshot), receiptSha256, 'Receipt changed while copying its run snapshot');
  assert.equal(hash(receiptPath), receiptSha256, 'Receipt changed during preflight');
  report.buildReceiptSnapshot = { source: receiptPath, file: receiptSnapshot, sha256: receiptSha256 };
  writeReport();
  const receipt = JSON.parse(fs.readFileSync(receiptSnapshot, 'utf8'));
  assert.equal(receipt.sourceInputsUnchangedDuringValidation, true, 'Build inputs were not frozen');
  assert.equal(receipt.build.status, 'passed');
  assert.equal(receipt.build.jarSha256, hash(jar), 'JAR differs from the validated R40 build');
  assert.deepEqual(receipt.build.webFiles, dist, 'Web files differ from the validated R40 build');
  assert.ok(receipt.sourceInputs && typeof receipt.sourceInputs === 'object' && !Array.isArray(receipt.sourceInputs), 'Missing source input inventory');
  const sourceInputCount = Object.keys(receipt.sourceInputs).length;
  assert.ok(sourceInputCount > 300, 'R40 receipt must contain more than 300 validated source inputs');
  for (const [file, expected] of Object.entries(receipt.sourceInputs)) {
    const resolved = path.resolve(root, file), relative = path.relative(root, resolved);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Build input must stay inside this project');
    assert.match(expected, /^[a-f0-9]{64}$/, 'Invalid receipt input digest: ' + file);
    assert.equal(hash(resolved), expected, 'Input changed since the R40 build: ' + file);
  }
  validatedSourceInputs = receipt.sourceInputs;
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
  assert.ok(actual.CommandLine?.includes('-Ddigitaltart.r40.runId='+runIdentity),'Wrong run identity');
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
  launcher=await launchDirect('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r40.runId='+runIdentity,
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
  page.on('dialog', dialog => { void dialog.accept(); }); // beforeunload on explicit navigation only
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
    return JSON.parse(JSON.stringify({ photoId: doc.photo.id, basisId: doc.basisId, recipe: doc.draft,
      hash: doc.hash, dirty: doc.dirty, canEdit: editor.canEdit, canUndo: editor.canUndoDraft, canRedo: editor.canRedoDraft,
      generation: doc.generation, previewGeneration: doc.previewGeneration,
      previewTicket: doc.ticket, previewState: doc.previewState, previewError: doc.previewError,
      previewUrl: doc.previewUrl, previewQuality: doc.previewQuality, originalUrl: doc.originalUrl,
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


// Load only pure product-domain TS, in memory. No emitted JS or frontend store execution.
function samplingFunctions() {
  const names = ['domain/beauty-sampling.ts', 'domain/beauty.ts', 'domain/face-landmarks.ts'];
  const sourceHashes = {};
  for (const relative of [...names, 'services/beauty-raster.ts', 'stores/face-detection.ts']) {
    const file = 'frontend/src/' + relative, digest = hash(path.join(root, file));
    assert.equal(digest, validatedSourceInputs[file], 'Sampling source must match the R40 build receipt: ' + file);
    sourceHashes[file] = digest;
  }
  const ts = require('typescript'), allowed = new Set(names.map(file => path.resolve(root, 'frontend/src', file)));
  const previous = require.extensions['.ts'];
  require.extensions['.ts'] = (mod, file) => {
    assert.ok(allowed.has(path.resolve(file)), 'Unexpected runtime TS dependency: ' + file);
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, sourceMap: false, inlineSourceMap: false } });
    assert.deepEqual((compiled.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error), [], 'Cannot transpile product sampling source');
    mod._compile(compiled.outputText, file);
  };
  try {
    const sampling = require(path.join(root, 'frontend/src/domain/beauty-sampling.ts'));
    const { cheekSample } = require(path.join(root, 'frontend/src/domain/beauty.ts'));
    const { landmarkFaceMask, LANDMARK_MODEL_SHA256 } = require(path.join(root, 'frontend/src/domain/face-landmarks.ts'));
    return { ...sampling, cheekSample, landmarkFaceMask, LANDMARK_MODEL_SHA256, sourceHashes };
  } finally {
    if (previous) require.extensions['.ts'] = previous;
    else delete require.extensions['.ts'];
  }
}
async function browserBeautyRaster(expected) {
  const captured = await page.evaluate(async expected => {
    // READ ONLY application access. The detached canvas never enters the UI.
    const pinia = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia;
    const editor = pinia?._s.get('editor'), faces = pinia?._s.get('face-detection');
    const checkDocument = () => {
      const doc = editor?.active;
      if (!doc || doc.photo.id !== expected.photoId || doc.basisId !== expected.basisId || doc.hash !== expected.hash
          || doc.originalUrl !== expected.originalUrl || doc.generation !== expected.generation
          || JSON.stringify(doc.draft) !== JSON.stringify(expected.recipe)) throw new Error('Document changed during read-only raster capture');
      return doc;
    };
    const doc = checkDocument(), url = new URL(doc.originalUrl, location.href);
    if (url.origin !== location.origin || !/^\/api\/v1\/artifacts\/[^/]+\/content$/.test(url.pathname) || url.search || url.hash)
      throw new Error('Original raster must be the current local artifact URL');
    if (!faces?.detection || faces.beautifying || faces.finePreparing || faces.beautySampling || faces.error)
      throw new Error('Actual face detection/beauty has not settled');
    const detection = JSON.parse(JSON.stringify(faces.detection));
    const samplingMessage = faces.beautySamplingMessage;
    // Match services/beauty-raster.ts: actual originalUrl, 1600px cap, round,
    // browser sRGB decoding/resizing and the same getImageData RGBA layout.
    const raster = await new Promise((resolve, reject) => {
      const image = new Image();
      const cleanup = () => { clearTimeout(timer); image.onload = null; image.onerror = null; image.removeAttribute('src'); };
      const fail = message => { cleanup(); reject(new Error(message)); };
      const timer = setTimeout(() => fail('Original browser raster unavailable after 5000ms'), 5000);
      image.onerror = () => fail('Original browser raster decode failed');
      image.onload = () => {
        try {
          if (!image.naturalWidth || !image.naturalHeight) throw new Error('Empty original image');
          const naturalWidth = image.naturalWidth, naturalHeight = image.naturalHeight;
          const scale = Math.min(1, 1600 / Math.max(naturalWidth, naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(naturalHeight * scale));
          const context = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
          if (!context) throw new Error('sRGB 2D canvas is unavailable');
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          if (pixels.colorSpace && pixels.colorSpace !== 'srgb') throw new Error('Unexpected canvas color space');
          const chunks = [];
          for (let offset = 0; offset < pixels.data.length; offset += 32768)
            chunks.push(String.fromCharCode(...pixels.data.subarray(offset, offset + 32768)));
          cleanup();
          resolve({ width: pixels.width, height: pixels.height, naturalWidth, naturalHeight,
            colorSpace: pixels.colorSpace ?? 'srgb', rgbaBase64: btoa(chunks.join('')) });
        } catch (error) { fail(String(error)); }
      };
      image.src = doc.originalUrl;
    });
    checkDocument();
    if (JSON.stringify(faces.detection) !== JSON.stringify(detection)) throw new Error('Actual detection changed during raster capture');
    return { ...raster, originalUrl: doc.originalUrl, absoluteUrl: url.href, detection, samplingMessage };
  }, expected);
  const after = await stable();
  for (const key of ['photoId', 'basisId', 'hash', 'generation', 'originalUrl', 'rawDraft'])
    assert.equal(after[key], expected[key], 'Raster read changed document identity: ' + key);
  assert.deepEqual(after.recipe, expected.recipe, 'Raster read must not edit the recipe');
  return captured;
}
async function verifyNaturalSampling(initialState, detectionResponse) {
  const product = samplingFunctions(), captured = await browserBeautyRaster(initialState);
  const detection = detectionResponse.detection;
  assert.deepEqual(captured.detection, detection, 'API detection must equal the actual browser detection used by beauty');
  assert.equal(detection.version, 'mediapipe-landmarks-v1');
  assert.equal(detection.modelSha256, product.LANDMARK_MODEL_SHA256);
  assert.equal(detection.sourceSha256, report.sample.sha256);
  assert.deepEqual([detection.width, detection.height], report.sample.dimensions);
  assert.equal(detection.skippedFaces, 0); assert.equal(detection.truncated, false);
  assert.equal(detection.faces.length, 6); assert.equal(new Set(detection.faces.map(face => face.id)).size, 6);
  assert.equal(initialState.recipe.localAdjustments.length, 6);
  assert.equal(new Set(initialState.recipe.localAdjustments.map(layer => layer.id)).size, 6);
  assert.ok(Number.isInteger(captured.width) && Number.isInteger(captured.height) && captured.width > 0 && captured.height > 0);
  assert.ok(Math.max(captured.width, captured.height) <= 1600);
  assert.ok(Math.abs(captured.width / captured.height / (detection.width / detection.height) - 1) <= .02);
  const bytes = Buffer.from(captured.rgbaBase64, 'base64');
  assert.equal(bytes.length, captured.width * captured.height * 4);
  const raster = { width: captured.width, height: captured.height, data: new Uint8ClampedArray(bytes) };
  const proxyUrl = new URL(captured.absoluteUrl);
  assert.equal(proxyUrl.origin, base);
  const proxyMatch = /^\/api\/v1\/artifacts\/([^/]+)\/content$/.exec(proxyUrl.pathname);
  assert.ok(proxyMatch); assert.equal(proxyUrl.search, ''); assert.equal(proxyUrl.hash, '');
  const photo = await readApi('/photos/' + current.photoId);
  assert.equal(photo.currentRevisionId, initialState.basisId);
  assert.equal(photo.currentRevision.seq, 0, 'Natural sampling must use the imported original revision');
  assert.equal(photo.previewArtifactId, proxyMatch[1], 'originalUrl must be the imported original preview artifact');
  const response = await fetch(proxyUrl, { signal: AbortSignal.timeout(30000), redirect: 'error' });
  assert.equal(response.status, 200);
  const proxyBytes = Buffer.from(await response.arrayBuffer()); assert.ok(proxyBytes.length > 0);
  const rgbaFile = path.join(runDir, 'group-original-browser-srgb.rgba');
  const proxyFile = path.join(runDir, 'group-original-proxy.bin');
  const detectionFile = path.join(runDir, 'group-actual-face-landmarks.json');
  fs.writeFileSync(rgbaFile, bytes, { flag: 'wx' });
  fs.writeFileSync(proxyFile, proxyBytes, { flag: 'wx' });
  fs.writeFileSync(detectionFile, JSON.stringify(detectionResponse, null, 2) + '\n', { flag: 'wx' });
  const overlapping = product.overlappingBeautyFaces(detection.faces), seen = new Set();
  const evidence = { photoId: current.photoId, basisId: initialState.basisId, recipeHash: initialState.hash,
    sourceSha256: detection.sourceSha256, sourceDimensions: [detection.width, detection.height],
    detectionFile, detectionSha256: hash(detectionFile), productSourceHashes: product.sourceHashes,
    proxy: { originalUrl: captured.originalUrl, absoluteUrl: captured.absoluteUrl, artifactId: proxyMatch[1],
      file: proxyFile, sha256: sha(proxyBytes), bytes: proxyBytes.length, mime: response.headers.get('content-type'),
      decodedDimensions: [captured.naturalWidth, captured.naturalHeight] },
    raster: { file: rgbaFile, sha256: sha(bytes), bytes: bytes.length, width: raster.width, height: raster.height,
      colorSpace: captured.colorSpace, layout: 'row-major RGBA uint8; detached browser canvas; product 1600px resize rule' },
    overlappingFaceIds: [...overlapping], samplingMessage: captured.samplingMessage, faces: [], passed: false };
  report.sampling = evidence; writeReport(); // Keep diagnostics even if a later concordance assertion fails.
  for (const face of detection.faces) {
    assert.equal(face.mesh?.length, 478);
    const expectedMask = product.landmarkFaceMask(face);
    // Exact oval bounds identify the face without assuming layer/face array order.
    // Avoid comparing recomputed trig-derived feature ellipses across V8 versions.
    const matches = initialState.recipe.localAdjustments.filter(layer =>
      ['kind', 'version', 'x1', 'y1', 'x2', 'y2'].every(key => layer.mask[key] === expectedMask[key]));
    assert.equal(matches.length, 1, 'One actual layer must match detector oval ' + face.id);
    const layer = matches[0]; assert.ok(!seen.has(layer.id)); seen.add(layer.id);
    assert.equal(layer.kind, 'LOCAL_RETOUCH'); assert.equal(layer.enabled, true);
    assert.deepEqual(layer.params.sharedProtection, { version: 1, enabled: true });
    assert.equal(layer.mask.protection, 1); assert.equal(layer.mask.features.length, 3);
    assert.ok(layer.mask.features.every(feature => feature.enabled));
    assert.equal(layer.params.skinRange.enabled, true);
    const selected = product.representativeCheek(face, raster, detection.width, detection.height);
    const geometry = product.cheekSample(face);
    const actual = { x: layer.params.skinRange.sampleX, y: layer.params.skinRange.sampleY };
    const point = selected.sample;
    const detail = { faceId: face.id, layerId: layer.id, overlapping: overlapping.has(face.id), method: selected.method,
      selected: point, actual, geometry, differentFromGeometry: point.x !== geometry.x || point.y !== geometry.y,
      sourcePoint: { x: point.x * detection.width, y: point.y * detection.height },
      rasterPixel: { x: Math.min(raster.width - 1, Math.floor(point.x * raster.width)), y: Math.min(raster.height - 1, Math.floor(point.y * raster.height)) },
      geometrySourcePoint: { x: geometry.x * detection.width, y: geometry.y * detection.height } };
    evidence.faces.push(detail); writeReport();
    assert.deepEqual(actual, point, 'UI skin sampling must equal current representativeCheek for ' + face.id);
  }
  assert.equal(seen.size, 6);
  evidence.consensusCount = evidence.faces.filter(face => face.method === 'consensus').length;
  evidence.overlapConsensusCount = evidence.faces.filter(face => face.overlapping && face.method === 'consensus').length;
  evidence.overlapChangedFromGeometryCount = evidence.faces.filter(face => face.overlapping && face.method === 'consensus' && face.differentFromGeometry).length;
  assert.ok(evidence.overlapConsensusCount >= 2, 'At least two actual overlapping faces must use consensus');
  assert.ok(evidence.overlapChangedFromGeometryCount >= 1, 'At least one overlapping consensus point must differ from old forced geometry');
  await expect(page.getByTestId('beauty-sampling-status')).toHaveText(captured.samplingMessage);
  assert.ok(captured.samplingMessage, 'Actual UI must expose its sampling result');
  evidence.passed = true; writeReport(); return evidence;
}
function assertFullSampling(recipe) {
  assert.equal(recipe.localAdjustments.length, 6, 'Final pixel review requires all six protected face layers');
  assert.deepEqual(recipe.localAdjustments.map(layer => layer.id), initial.recipe.localAdjustments.map(layer => layer.id));
  for (const detail of report.sampling.faces) {
    const layer = recipe.localAdjustments.find(item => item.id === detail.layerId);
    const original = initial.recipe.localAdjustments.find(item => item.id === detail.layerId);
    assert.ok(layer); assert.equal(layer.kind, 'LOCAL_RETOUCH'); assert.equal(layer.enabled, true);
    assert.deepEqual(layer.mask, original.mask, 'Full-batch masks must survive UI history and persistence');
    assert.deepEqual(layer.params.sharedProtection, { version: 1, enabled: true });
    assert.equal(layer.params.skinRange.enabled, true);
    assert.deepEqual({ x: layer.params.skinRange.sampleX, y: layer.params.skinRange.sampleY }, detail.selected);
  }
}

async function portrait() {
  const heading = page.locator('.inspector-panel').getByRole('button', {name:'人像精修',exact:true});
  if(await heading.getAttribute('aria-expanded') !== 'true') await heading.click();
  await expect(page.getByTestId('beauty-presets')).toBeVisible();
}
async function creative() {
  await page.getByRole('button',{name:'轻松创作',exact:true}).click();
  await expect(page.locator('.creative-tools')).toBeVisible();
  await page.locator('.creative-tools').getByRole('button',{name:'美颜',exact:true}).click();
  await expect(page.getByTestId('beauty-presets')).toBeVisible(); await stable();
}
async function studio() {
  await page.getByRole('button',{name:'专业工作室',exact:true}).click(); await portrait(); await stable();
}
async function preset(level) {
  await page.getByTestId('beauty-'+level).click();
  const outcome=await until('beauty settled', async () => {
    const result = await page.evaluate(() => {
      const f=document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('face-detection');
      return {busy:f.beautifying || f.finePreparing, error:f.error, state:JSON.parse(JSON.stringify(f.beautyState))};
    });
    assert.equal(result.error,''); return !result.busy && result;
  },180000);
  const expected={natural:{amount:.26,radius:.008,detailProtection:.86,tolerance:.07,softness:.6},balanced:{amount:.42,radius:.01,detailProtection:.7,tolerance:.09,softness:.5},polished:{amount:.58,radius:.012,detailProtection:.58,tolerance:.11,softness:.45}}[level];
  assert.ok(expected,'Known preset');assert.equal(outcome.state.level,level.toUpperCase());
  await expect(page.getByTestId('beauty-'+level)).toHaveAttribute('aria-pressed','true');
  const result=await stable();
  for(const layer of result.recipe.localAdjustments){
    assert.equal(layer.kind,'LOCAL_RETOUCH');assert.equal(layer.enabled,true);
    assert.deepEqual(layer.params.sharedProtection,{version:1,enabled:true});assert.equal(layer.params.skinRange?.enabled,true);
    const p=layer.params;
    assert.deepEqual({amount:p.amount,radius:p.radius,detailProtection:p.detailProtection,tolerance:p.skinRange.tolerance,softness:p.skinRange.softness},expected);
  }
  assert.equal(outcome.state.count,result.recipe.localAdjustments.length);
  return result;
}
const locals = () => page.getByRole('region',{name:'局部柔肤',exact:true});
async function openPhoto() {
  await page.goto(base + '/#/studio/' + current.projectId + '?photoId=' + current.photoId, { waitUntil: 'domcontentloaded' });
  await stable(); await rendered(); await portrait();
}
async function importSafe(label) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('项目名称', { exact: true }).fill('R40 ' + label + ' ' + Date.now());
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
  assert.equal(photo.displayName, 'group-four.jpg'); assert.equal(photo.projectId, current.projectId);
  assert.equal(photo.width, 3088); assert.equal(photo.height, 2316); await openPhoto(); return { ...current };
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
  assert.equal(bytes.readUInt32BE(16), 3088); assert.equal(bytes.readUInt32BE(20), 2316);
  const file = path.join(runDir, label + '.png'); fs.writeFileSync(file, bytes);
  const tasks = page.getByRole('dialog', { name: '任务中心', exact: true });
  if (await tasks.isVisible()) await tasks.getByRole('button', { name: '关闭对话框', exact: true }).click();
  return { file, sha256: artifact.sha256, jobId: job.id, revisionId: photo.currentRevisionId, batchId: batch.id };
}
async function saveAndReplay(label) {
  const photo = await saveUI();
  assertFullSampling(photo.currentRevision.recipe);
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
let originalRevision, initial, fullBalanced, partial, polished, deletedId, survivingIds;
try {
 await check('preflight: isolated data, licensed group source, exact embedded web build',async()=>{
  assert.equal(process.platform,'win32'); assert.equal(process.argv.length,2);
  assert.ok(!process.env.PWDEBUG||process.env.PWDEBUG==='0');
  await portFree(); assert.ok(processSnapshot().some(p=>p.ProcessId===process.pid));
  assert.equal(fs.existsSync(dataDir),false); chooseSample(); before=identities(); report.before=before; verifyBuild();
  return {sample:report.sample,build:report.build};
 });
 await start(); await openBrowser();
 await check('real group import and natural beauty through creative UI',async()=>{
  await importSafe('group beauty sampling'); originalRevision=(await readApi('/photos/'+current.photoId)).currentRevisionId;
  await creative(); await expect(page.getByRole('region',{name:'局部柔肤',exact:true})).toHaveCount(0);
  initial=await preset('natural'); assert.equal(initial.recipe.localAdjustments.length,6);
  assert.ok(initial.recipe.localAdjustments.every(l=>l.kind==='LOCAL_RETOUCH'&&l.params.amount===.26));
  const detection=await readApi('/photos/'+current.photoId+'/face-landmarks');
  assert.equal(detection.detection.sourceSha256,report.sample.sha256);
  assert.equal(initial.recipe.localAdjustments.length,detection.detection.faces.length);
  const sampling=await verifyNaturalSampling(initial,detection);
  await rendered(); return { ...current, originalRevision, faces:detection.detection.faces.length, skipped:detection.detection.skippedFaces,
    detection, sampling, recipe:initial.recipe, hash:initial.hash };
 });
 await check('mode round trip retains original batch; no repeated face layers',async()=>{
  const ids=initial.recipe.localAdjustments.map(l=>l.id);
  await studio(); assert.deepEqual((await stable()).recipe,initial.recipe);
  await expect(locals()).toBeVisible(); await creative();
  const next=await preset('balanced'); assert.deepEqual(next.recipe.localAdjustments.map(l=>l.id),ids);
  assert.ok(next.recipe.localAdjustments.every(l=>l.params.amount===.42));
  next.recipe.localAdjustments.forEach((layer,i)=>assert.deepEqual(layer.mask,initial.recipe.localAdjustments[i].mask));
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click(); assert.deepEqual((await stable()).recipe,initial.recipe);
  await page.getByRole('button',{name:'重做草稿操作',exact:true}).click(); assert.deepEqual((await stable()).recipe,next.recipe);
  await rendered(); return {ids,hash:next.hash,preservedMasks:next.recipe.localAdjustments.every((l,i)=>canonical(l.mask)===canonical(initial.recipe.localAdjustments[i].mask))};
 });
 await check('delete one face in professional UI then change level in creative without restoring or duplicating',async()=>{
  await studio(); const beforeDelete=await stable(); fullBalanced=beforeDelete; assertFullSampling(beforeDelete.recipe); deletedId=beforeDelete.recipe.localAdjustments[0].id;
  await locals().getByLabel('蒙版列表',{exact:true}).getByRole('button').nth(0).click();
  await locals().getByRole('button',{name:'删除蒙版',exact:true}).click(); partial=await stable();
  assert.equal(partial.recipe.localAdjustments.length,beforeDelete.recipe.localAdjustments.length-1);
  survivingIds=partial.recipe.localAdjustments.map(l=>l.id); assert.ok(!survivingIds.includes(deletedId));
  await creative(); polished=await preset('polished');
  assert.deepEqual(polished.recipe.localAdjustments.map(l=>l.id),survivingIds);
  for(let i=0;i<survivingIds.length;i++) {
    const old=partial.recipe.localAdjustments[i], next=polished.recipe.localAdjustments[i];
    assert.deepEqual(next.mask,old.mask); assert.equal(next.enabled,old.enabled);
    assert.deepEqual(next.params.sharedProtection,old.params.sharedProtection);
    assert.equal(next.params.skinRange.sampleX,old.params.skinRange.sampleX); assert.equal(next.params.skinRange.sampleY,old.params.skinRange.sampleY);
    assert.deepEqual({amount:next.params.amount,radius:next.params.radius,detailProtection:next.params.detailProtection},{amount:.58,radius:.012,detailProtection:.58});
  }
  await expect(page.getByTestId('beauty-status')).toContainText('剩余'); await rendered();
  return {deletedId,survivingIds,before:partial.recipe,after:polished.recipe,hash:polished.hash};
 });
 await check('undo/redo restores exact partial pass and deletion; explicit save remains required',async()=>{
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click(); assert.deepEqual((await stable()).recipe,partial.recipe);
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click(); assert.equal((await stable()).recipe.localAdjustments[0].id,deletedId);
  await page.getByRole('button',{name:'重做草稿操作',exact:true}).click(); assert.deepEqual((await stable()).recipe,partial.recipe);
  await page.getByRole('button',{name:'重做草稿操作',exact:true}).click(); assert.deepEqual((await stable()).recipe,polished.recipe);
  assert.equal((await readApi('/photos/'+current.photoId)).currentRevisionId,originalRevision);
  await studio(); assert.deepEqual((await stable()).recipe,polished.recipe); await rendered();
  return {hash:polished.hash,noAutoSave:true,undoRedoExact:true};
 });
 await check('restore full six-layer batch, explicit save, lossless export and service restart replay',async()=>{
  // Keep all R39 deletion/redo coverage, then recover the entire balanced batch
  // with real UI undo before any final save/export. No recipe injection.
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();
  assert.deepEqual((await stable()).recipe,partial.recipe);
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();
  const complete=await stable(); assert.deepEqual(complete.recipe,fullBalanced.recipe);
  assertFullSampling(complete.recipe); assert.ok(complete.dirty);
  assert.equal((await readApi('/photos/'+current.photoId)).currentRevisionId,originalRevision);
  await rendered();
  const recipeFile=path.join(runDir,'group-full-six-balanced-recipe.json');
  fs.writeFileSync(recipeFile,JSON.stringify(complete.recipe,null,2)+'\n',{flag:'wx'});
  report.finalBatch={level:'BALANCED',layers:6,layerIds:complete.recipe.localAdjustments.map(layer=>layer.id),
    recipeFile,recipeSha256:hash(recipeFile),recipeHash:recipeHash(complete.recipe),recipe:complete.recipe,
    detectionFile:report.sampling.detectionFile,sourceSha256:report.sample.sha256,
    faceToLayer:report.sampling.faces.map(face=>({faceId:face.faceId,layerId:face.layerId,sample:face.selected})),
    purpose:'Complete six-layer inputs for the separate protected-core pixel audit; no pixel-quality pass claimed here'};
  writeReport();
  const replay=await saveAndReplay('group-full-six-beauty-balanced');
  const restored=await stable(); assertFullSampling(restored.recipe);
  assert.deepEqual(restored.recipe,complete.recipe);
  const saved=await readApi('/photos/'+current.photoId);
  assertFullSampling(saved.currentRevision.recipe); assert.deepEqual(saved.currentRevision.recipe,complete.recipe);
  assert.equal(saved.currentRevisionId,replay.first.revisionId); assert.equal(replay.second.revisionId,replay.first.revisionId);
  report.finalBatch.revisionId=saved.currentRevisionId; report.finalBatch.replay=replay;
  report.finalBatch.savedRecipeFile=replay.savedRecipeFile; report.finalBatch.savedRecipeSha256=replay.savedRecipeSha256;
  return {restoredByUIUndo:true,finalBatch:report.finalBatch,...replay};
 });
 await Promise.all([...pending]); assert.deepEqual(report.pageErrors,[]); assert.deepEqual(report.httpErrors,[]); assert.deepEqual(report.observerErrors,[]); report.status='passed';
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
console.log('R40 ' + report.status + ': ' + reportFile);
if (report.status !== 'passed') { console.error(report.error || JSON.stringify(report.cleanupErrors)); process.exitCode = 1; }
