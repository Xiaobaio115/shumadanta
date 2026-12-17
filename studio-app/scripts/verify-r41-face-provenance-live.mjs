import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Main agent builds first; then: node scripts/verify-r41-face-provenance-live.mjs
// R41 bounded live acceptance; R40 PID/nonce isolation and R37 historical fixture/history/export.
// Only installHistoricalFixture() writes business API data, explicitly as historical setup.
// All subsequent mutations use actual UI; evaluate callbacks are read-only.
// No imports of old runners (their top-level bodies start services). No build performed here.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Refuse linked .run');
fs.mkdirSync(runParent, { recursive: true });
const runDir = path.join(runParent, 'r41-face-provenance-live-' + Date.now() + '-' + randomUUID());
fs.mkdirSync(runDir); // Never reuse, delete or overwrite another run.
// Playwright creates its profile/artifact directories in this Node process's temp root.
// Child env alone would leave those paths in the user's ordinary temporary folder.
Object.assign(process.env, { TEMP: runDir, TMP: runDir, TMPDIR: runDir, PYTHONDONTWRITEBYTECODE: '1' });
fs.copyFileSync(path.join(root, 'scripts/verify-r41-face-provenance-live.mjs'), path.join(runDir, 'runner.mjs'));
const dataDir = path.join(runDir, 'data'), reportFile = path.join(runDir, 'report.json');
const report = { startedAt: new Date().toISOString(), status: 'running', runDir, dataDir,
  scope: 'R41 feature-based provenance and unique target-instance undo/redo; 13 bounded live check groups',
  boundary: 'One allowlisted astronaut image, two isolated UI imports, one labeled historical API fixture. Structural/UI/lifecycle acceptance, not a multi-person visual-quality certification.',
  exclusions: ['Six-face beauty chain', 'Visual certification/screenshots', 'RAW', 'Desktop shell',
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
    'scripts/environment.mjs', 'scripts/doctor.mjs', 'scripts/build.mjs', 'scripts/verify-r41-face-provenance-live.mjs',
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
  const dir = path.join(root, 'assets/samples');
  assert.ok(!fs.lstatSync(dir).isSymbolicLink(), 'Refuse linked samples directory');
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const metadata = fs.readFileSync(path.join(dir, 'source-metadata.py'), 'utf8');
  const entry = metadata.match(/def astronaut\(\):([\s\S]*?)(?=\ndef |$)/)?.[1];
  assert.ok(readme.includes('| astronaut.png | NASA / Eileen Collins') && entry?.includes('public domain')
    && entry.includes('_load("data/astronaut.png")'), 'Allowlist requires checked-in astronaut provenance');
  sampleFile = path.join(dir, 'astronaut.png');
  const expected = '88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5';
  assert.equal(hash(sampleFile), expected, 'Only the authorised astronaut bytes are allowed; no fallback sample');
  report.sample = { file: 'assets/samples/astronaut.png', sha256: expected, source: 'NASA / Eileen Collins via scikit-image',
    metadata: 'assets/samples/source-metadata.py:astronaut', policy: 'Internal technical acceptance only; single face; no image search/download' };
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
  const receiptPath = path.join(root, 'verification/r41-validation.json');
  // Pin the exact receipt before services/browser start. The main agent can
  // later update the aggregate receipt without losing this run's build evidence.
  const receiptSha256 = hash(receiptPath), receiptSnapshot = path.join(runDir, 'r41-validation.json');
  fs.copyFileSync(receiptPath, receiptSnapshot, fs.constants.COPYFILE_EXCL);
  assert.equal(hash(receiptSnapshot), receiptSha256, 'Receipt changed while copying its run snapshot');
  assert.equal(hash(receiptPath), receiptSha256, 'Receipt changed during preflight');
  report.buildReceiptSnapshot = { source: receiptPath, file: receiptSnapshot, sha256: receiptSha256 };
  writeReport();
  const receipt = JSON.parse(fs.readFileSync(receiptSnapshot, 'utf8'));
  assert.equal(receipt.sourceInputsUnchangedDuringValidation, true, 'Build inputs were not frozen');
  assert.equal(receipt.build.status, 'passed');
  assert.equal(receipt.build.jarSha256, hash(jar), 'JAR differs from the validated R41 build');
  assert.deepEqual(receipt.build.webFiles, dist, 'Web files differ from the validated R41 build');
  assert.ok(receipt.sourceInputs && typeof receipt.sourceInputs === 'object' && !Array.isArray(receipt.sourceInputs), 'Missing source input inventory');
  const sourceInputCount = Object.keys(receipt.sourceInputs).length;
  assert.ok(sourceInputCount > 300, 'R41 receipt must contain more than 300 validated source inputs');
  for (const [file, expected] of Object.entries(receipt.sourceInputs)) {
    const resolved = path.resolve(root, file), relative = path.relative(root, resolved);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Build input must stay inside this project');
    assert.match(expected, /^[a-f0-9]{64}$/, 'Invalid receipt input digest: ' + file);
    assert.equal(hash(resolved), expected, 'Input changed since the R41 build: ' + file);
  }
  for (const file of ['frontend/src/stores/parametric-geometry.ts', 'frontend/src/components/ParametricControls.vue',
    'frontend/tests/r41-face-provenance.test.ts']) assert.ok(receipt.sourceInputs[file], 'R41 receipt omits required input: ' + file);
  // The verifier may be finalized after the product build; pin its own run copy independently.
  report.runnerSha256 = hash(path.join(runDir, 'runner.mjs'));
  assert.equal(report.runnerSha256, hash(path.join(root, 'scripts/verify-r41-face-provenance-live.mjs')));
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
  assert.ok(actual.CommandLine?.includes('-Ddigitaltart.r41.runId='+runIdentity),'Wrong run identity');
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
  launcher=await launchDirect('backend','java',['-Djava.io.tmpdir='+temp,'-Ddigitaltart.r41.runId='+runIdentity,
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
    return JSON.parse(JSON.stringify({ photoId: doc.photo.id, basisId: doc.basisId, recipe: doc.draft,
      hash: doc.hash, dirty: doc.dirty, canEdit: editor.canEdit, canUndo: editor.canUndoDraft, canRedo: editor.canRedoDraft,
      generation: doc.generation, previewGeneration: doc.previewGeneration,
      previewTicket: doc.ticket, previewState: doc.previewState, previewError: doc.previewError,
      previewUrl: doc.previewUrl, previewQuality: doc.previewQuality, originalUrl: doc.originalUrl,
      mode: document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace')?.mode,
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



const shape = () => page.locator('.parametric-controls');
const labels = { FACE_WIDTH: '脸宽', EYE_WIDTH: '眼睛宽度', WAIST: '腰宽' };
const target = (recipe, id) => recipe.geometry.targets.find(t => t.id === id);
async function portrait() {
  if (!(await page.locator('.inspector-panel').isVisible()))
    await page.getByRole('button', { name: '专业工作室', exact: true }).click();
  const button = page.locator('.inspector-panel').getByRole('button', { name: '人像精修', exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(shape()).toBeVisible();
  assert.equal((await stable()).mode, 'studio');
}
async function creative(groupId) {
  if (!(await page.locator('.creative-tools').isVisible()))
    await page.getByRole('button', { name: '轻松创作', exact: true }).click();
  const beauty = page.locator('.creative-tools').getByRole('button', { name: '美颜', exact: true });
  if (await beauty.getAttribute('aria-expanded') !== 'true') await beauty.click();
  await expect(shape()).toBeVisible();
  assert.equal((await stable()).mode, 'creative');
  const groups = shape().getByLabel('选择微调人物', { exact: true });
  if (await groups.count()) await groups.selectOption(groupId);
  // Read only: group selection must actually choose the intended target group.
  assert.equal(await page.evaluate(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    ._s.get('parametric-geometry').selected?.groupId), groupId);
}
async function selectTarget(id) {
  await portrait(); await shape().getByLabel('选择参数目标', { exact: true }).selectOption(id);
}
async function accepted(action, predicate) {
  const previous = await stable(); await action();
  const next = await until('UI mutation accepted', async () => { const s = await stable(); return predicate(s.recipe) && s; }, 30000);
  assert.notEqual(recipeHash(next.recipe), recipeHash(previous.recipe), 'Positive control must change recipe');
  return next;
}
async function history(direction, expected) {
  await portrait(); // Keep the detection component mounted during studio history operations.
  await page.getByRole('button', { name: direction === 'undo' ? '撤销草稿操作' : '重做草稿操作', exact: true }).click();
  await until('history recipe restored', async () => canonical((await stable()).recipe) === canonical(expected.recipe), 30000);
  const s = await stable(); assert.equal(s.hash, expected.hash); assert.deepEqual(s.recipe, expected.recipe); return s;
}
async function historySentinel() {
  await portrait();
  let layer = (await stable()).recipe.localAdjustments.find(l => l.id.startsWith('manual-portrait-teeth-'));
  if (!layer) {
    await page.getByTestId('portrait-detail-add-teeth').click();
    layer = (await stable()).recipe.localAdjustments.find(l => l.id.startsWith('manual-portrait-teeth-'));
  }
  assert.ok(layer && layer.mask.kind === 'BRUSH' && layer.mask.strokes.length === 0);
  await page.getByTestId('portrait-detail-layer').selectOption(layer.id);
  await page.getByTestId('portrait-detail-view').click();
  return layer.id;
}
async function advanceSentinel(id) {
  const input = page.getByTestId('portrait-detail-exposureEv');
  const value = Math.round((Number(await input.inputValue()) + .01) * 100) / 100;
  assert.ok(value < 1, 'Empty-mask history sentinel must have room for another UI step');
  return accepted(() => input.press('ArrowRight'), r => r.localAdjustments.find(l => l.id === id)?.params.exposureEv === value);
}
async function numericDom(feature, expected, number = true) {
  const label = labels[feature];
  if (number) assert.equal(await shape().getByLabel(label + '数值', { exact: true }).inputValue(), String(expected));
  assert.equal(await shape().getByLabel(label + '强度', { exact: true }).inputValue(), String(expected));
}
function numberAttempt(feature, original, value = 20) {
  return { name: 'number', action: () => shape().getByLabel(labels[feature] + '数值', { exact: true }).fill(String(value)),
    dom: () => numericDom(feature, original) };
}
function rangeAttempt(feature, original, number = true) {
  return { name: 'range', action: () => shape().getByLabel(labels[feature] + '强度', { exact: true }).press('ArrowRight'),
    dom: () => numericDom(feature, original, number) };
}
const anchorControl = () => page.getByTestId('parametric-overlay').getByRole('button', { name: '调整锚点 1', exact: true });
async function anchorXY() { return { cx: await anchorControl().getAttribute('cx'), cy: await anchorControl().getAttribute('cy') }; }
async function startAnchor() {
  const button = shape().getByRole('button', { name: '校准画布锚点', exact: true });
  if (await button.isVisible()) await button.click();
  await expect(page.getByTestId('parametric-overlay')).toBeVisible();
  await expect.poll(() => page.getByTestId('mask-image-frame').locator('img').evaluate(img => img.complete && img.naturalWidth === 512)).toBe(true);
}
async function rejectFrozen(attempts) {
  await Promise.all([...pending]);
  const frozen = await stable(), previewCount = report.previewSubmissions.length;
  assert.ok(frozen.canUndo && frozen.canRedo, 'Rejection requires populated undo AND redo');
  const evidence = [];
  for (const attempt of attempts) {
    for (let repetition = 1; repetition <= 2; repetition++) {
      await attempt.action();
      // Immediate reads, without blur/remount/error dismissal between repetitions.
      await attempt.dom();
      const message = (await shape().locator('[role="alert"]').allTextContents()).join(' ');
      assert.match(message, /对应关系/); assert.match(message, /草稿未变/);
      assert.deepEqual(await stable(), frozen, 'Refusal changed recipe/hash/storage/generation/preview/history flags');
      evidence.push({ input: attempt.name, repetition, domRestored: true, message });
    }
  }
  await delay(800); await Promise.all([...pending]);
  assert.deepEqual(await stable(), frozen, 'Delayed draft/preview mutation after refusal');
  assert.equal(report.previewSubmissions.length, previewCount, 'Refusal submitted a preview request');
  return { attempts: evidence, recipeHash: recipeHash(frozen.recipe), draftHash: frozen.hash,
    rawDraftSha256: sha(frozen.rawDraft ?? ''), mode: frozen.mode, noPreviewSubmitted: true };
}
async function rejectWithHistory(prepare, makeAttempts) {
  const sentinel = await historySentinel(), b = await stable(), p = await advanceSentinel(sentinel), f = await advanceSentinel(sentinel);
  await history('undo', p); await rendered(); await prepare();
  const evidence = await rejectFrozen(await makeAttempts());
  await history('undo', b); await history('redo', p); await history('redo', f); await history('undo', p);
  assert.ok((await stable()).canRedo, 'Real redo traversal must remain available');
  return { ...evidence, historyTraversal: 'P -> B -> P -> F -> P' };
}
async function amount(id, feature, value) {
  await selectTarget(id);
  return accepted(() => shape().getByLabel(labels[feature] + '数值', { exact: true }).fill(String(value * 100)),
    r => target(r, id)?.amount === value);
}
async function enabled(id, value) {
  await selectTarget(id);
  return accepted(() => shape().getByLabel('启用参数目标', { exact: true }).setChecked(value), r => target(r, id)?.enabled === value);
}
async function zero(id) {
  await selectTarget(id);
  return accepted(() => shape().getByRole('button', { name: '当前参数归零', exact: true }).click(), r => target(r, id)?.amount === 0);
}
async function remove(id) {
  await selectTarget(id);
  return accepted(() => shape().getByRole('button', { name: '移除当前目标', exact: true }).click(), r => !target(r, id));
}
async function detectionState() {
  return page.evaluate(() => {
    // READ ONLY: public observable state, not the private provenance map.
    const faces = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('face-detection');
    return JSON.parse(JSON.stringify({ busy: faces.busy, preparing: faces.finePreparing, precision: faces.precision,
      job: faces.job, detection: faces.detection, error: faces.error }));
  });
}
async function actualDetection() {
  const result = await until('actual 478-point UI detection ready', async () => {
    const s = await detectionState();
    if (s.error) throw new Error(s.error);
    return !s.busy && !s.preparing && s.job?.state === 'SUCCEEDED' && s.detection && s;
  });
  assert.equal(result.precision, 'FINE'); assert.equal(result.detection.faces.length, 1);
  assert.equal(result.detection.faces[0].mesh.length, 478);
  const server = await readApi('/photos/' + current.photoId + '/face-landmarks/' + result.job.jobId);
  assert.equal(server.state, 'SUCCEEDED'); assert.deepEqual(server.detection, result.detection);
  return result;
}
async function detectAdditions(expected) {
  await portrait();
  const old = new Set((await stable()).recipe.geometry.targets.map(t => t.id));
  const button = shape().getByRole('button', { name: '定位五官', exact: true });
  await expect(button).toBeEnabled(); await button.click();
  const s = await until('new automatic target instances', async () => {
    const s = await stable(); return s.recipe.geometry.targets.filter(t => !old.has(t.id)).length === expected && s;
  });
  await expect(button).toBeEnabled();
  const detection = await actualDetection(), additions = s.recipe.geometry.targets.filter(t => !old.has(t.id));
  assert.equal(new Set(additions.map(t => t.id)).size, expected);
  assert.ok(additions.every(t => t.enabled && t.amount === 0));
  assert.ok(additions.every(t => t.groupId === 'face-shape-' + detection.detection.faces[0].id));
  return { additions, detection };
}
async function redetectUI() {
  await portrait();
  const controls = page.locator('.face-detection-controls');
  await expect(controls).toBeVisible();
  assert.equal(await controls.getByLabel('人脸定位方式', { exact: true }).inputValue(), 'FINE');
  const before = await stable();
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/photos/' + current.photoId + '/face-landmarks'
      && r.request().method() === 'POST' && r.ok()),
    controls.getByRole('button', { name: '检测人脸', exact: true }).click(),
  ]);
  const submitted = (await response.json()).data;
  const completed = await actualDetection(); assert.equal(completed.job.jobId, submitted.jobId);
  const after = await stable(); assert.deepEqual(after.recipe, before.recipe); assert.equal(after.hash, before.hash);
  assert.equal(after.rawDraft, before.rawDraft); assert.equal(after.generation, before.generation);
  assert.equal(after.canUndo, before.canUndo); assert.equal(after.canRedo, before.canRedo);
  return { jobId: submitted.jobId, detectionSha256: sha(canonical(completed.detection)),
    note: 'A real UI POST starts a new client detection generation; identical cached coordinates/job IDs are allowed.' };
}
async function optionLabel(id) {
  await selectTarget(id);
  return shape().getByLabel('选择参数目标', { exact: true }).locator('option:checked').innerText();
}
async function installHistoricalFixture(templates, normalProject) {
  await importSafe('HISTORICAL API FIXTURE');
  assert.notEqual(current.projectId, normalProject.projectId); assert.notEqual(current.photoId, normalProject.photoId);
  const photo = await readApi('/photos/' + current.photoId), recipe = structuredClone(photo.currentRevision.recipe);
  const targets = [];
  for (const groupId of ['legacy-person', 'body-imported', 'body-disabled']) {
    for (const feature of ['FACE_WIDTH', 'EYE_WIDTH']) {
      const t = structuredClone(templates.find(t => t.feature === feature)); assert.ok(t);
      targets.push({ ...t, id: 'historical-' + groupId + '-' + feature, groupId, amount: .12, enabled: groupId !== 'body-disabled' });
    }
  }
  targets.push({ id: 'historical-manual-waist', groupId: 'face-shape-manual-body', kind: 'PAIRED_RESHAPE', version: 1,
    feature: 'WAIST', anchors: [[.4, .65], [.6, .65]], amount: 0, enabled: true });
  recipe.geometry.targets = targets; recipe.geometry.manualControlPoints = [];
  await verifyServerBinding();
  // The ONLY direct business mutation. Imported image/project were created through UI.
  // These are deliberately restored historical targets, NEVER claimed to be normal UI creation.
  const response = await fetch(base + '/api/v1/photos/' + current.photoId + '/revisions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Nonce': serverNonce, 'If-Match': '"' + photo.version + '"' },
    body: JSON.stringify({ parentId: photo.currentRevisionId, recipe, label: 'R41 HISTORICAL API FIXTURE — not UI-created' }),
    signal: AbortSignal.timeout(30000),
  });
  await verifyServerBinding();
  const json = await response.json(); assert.ok(response.ok, JSON.stringify(json)); assert.deepEqual(json.data.revision.recipe, recipe);
  report.historicalFixture = { ...current, method: 'explicit isolated POST revisions historical fixture', uiCreationClaim: false,
    revisionId: json.data.revision.id, recipe, note: 'Anchors copied from the allowlisted photo actual detection; group IDs and saved states explicitly seeded.' };
  writeReport();
  await Promise.all([...pending]); await browser.close(); browser = undefined;
  await openBrowser(); await openPhoto();
  assert.deepEqual((await stable()).recipe, recipe);
  return targets;
}

async function openPhoto() {
  await page.goto(base + '/#/studio/' + current.projectId + '?photoId=' + current.photoId, { waitUntil: 'domcontentloaded' });
  await stable(); await rendered(); await portrait();
}
async function importSafe(label) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('项目名称', { exact: true }).fill('R41 ' + label + ' ' + Date.now());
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
  assert.equal(photo.displayName, 'astronaut.png'); assert.equal(photo.projectId, current.projectId);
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

let normalProject, templates, historicalTargets, freshTargets, replacement;
const historical = (group, feature) => historicalTargets.find(t => t.groupId === group && t.feature === feature);
try {
  await check('01 preflight: R41 build receipt, astronaut allowlist, exclusive isolated lifecycle', async () => {
    assert.equal(process.platform, 'win32', 'Windows CIM identity and installed headless Edge required');
    assert.equal(process.argv.length, 2, 'No headed/debug/alternate-sample switches');
    assert.ok(!process.env.PWDEBUG || process.env.PWDEBUG === '0');
    await portFree(); assert.ok(processSnapshot().some(p => p.ProcessId === process.pid));
    assert.equal(fs.existsSync(dataDir), false); chooseSample(); before = identities(); report.before = before; verifyBuild();
    return { sample: report.sample, build: report.build };
  });
  await start(); await openBrowser();
  await check('02 UI import, real single-face localization and fresh FACE_WIDTH/EYE_WIDTH editing', async () => {
    normalProject = await importSafe('real detection template');
    const result = await detectAdditions(7); templates = structuredClone(result.additions);
    const changes = [];
    for (const feature of ['FACE_WIDTH', 'EYE_WIDTH']) {
      const t = templates.find(t => t.feature === feature); assert.ok(t);
      const initial = await stable(), changed = await amount(t.id, feature, .08);
      await history('undo', initial); await history('redo', changed); await zero(t.id);
      changes.push({ feature, id: t.id, accepted: true, undoRedo: true });
    }
    await rendered();
    return { ...normalProject, actualDetectionJob: result.detection.job.jobId, meshPoints: 478, changes };
  });
  await check('03 HISTORICAL API FIXTURE and feature-based target labels', async () => {
    historicalTargets = await installHistoricalFixture(templates, normalProject);
    const bodyPrefixedFace = historical('body-imported', 'FACE_WIDTH');
    const faceLabel = await optionLabel(bodyPrefixedFace.id);
    assert.match(faceLabel, /人物/); assert.match(faceLabel, /脸宽/); assert.doesNotMatch(faceLabel, /手动身体/);
    const waist = historical('face-shape-manual-body', 'WAIST'), bodyLabel = await optionLabel(waist.id);
    assert.match(bodyLabel, /手动身体/); assert.match(bodyLabel, /腰宽/); assert.doesNotMatch(bodyLabel, /人物/);
    return { uiCreationClaim: false, fixture: report.historicalFixture.revisionId,
      face: { id: bodyPrefixedFace.id, label: faceLabel }, body: { id: waist.id, label: bodyLabel } };
  });
  await check('04 studio: arbitrary/body-prefixed FACE_WIDTH and EYE_WIDTH number/range rollback', async () => {
    const results = [];
    for (const group of ['legacy-person', 'body-imported']) for (const feature of ['FACE_WIDTH', 'EYE_WIDTH']) {
      const t = historical(group, feature);
      results.push({ id: t.id, ...await rejectWithHistory(() => selectTarget(t.id),
        async () => [numberAttempt(feature, 12), rangeAttempt(feature, 12)]) });
    }
    return results;
  });
  await check('05 creative: both arbitrary groups and both facial ranges reject twice without remount', async () => {
    const results = [];
    for (const group of ['legacy-person', 'body-imported']) {
      results.push({ groupId: group, ...await rejectWithHistory(() => creative(group),
        async () => ['FACE_WIDTH', 'EYE_WIDTH'].map(feature => rangeAttempt(feature, 12, false))) });
    }
    return results;
  });
  await check('06 studio: nonzero disabled FACE_WIDTH/EYE_WIDTH cannot be enabled; checkbox rolls back', async () => {
    const results = [];
    for (const feature of ['FACE_WIDTH', 'EYE_WIDTH']) {
      const t = historical('body-disabled', feature);
      results.push({ id: t.id, ...await rejectWithHistory(() => selectTarget(t.id), async () => [{ name: 'checkbox',
        action: () => shape().getByLabel('启用参数目标', { exact: true }).click(),
        dom: async () => assert.equal(await shape().getByLabel('启用参数目标', { exact: true }).isChecked(), false) }]) });
    }
    return results;
  });
  await check('07 studio: active restored FACE_WIDTH/EYE_WIDTH anchor calibration rejected', async () => {
    const results = [];
    for (const feature of ['FACE_WIDTH', 'EYE_WIDTH']) {
      const t = historical('body-imported', feature);
      results.push({ id: t.id, ...await rejectWithHistory(async () => { await selectTarget(t.id); await startAnchor(); }, async () => {
        const xy = await anchorXY();
        return [{ name: 'anchor-keyboard', action: () => anchorControl().press('ArrowRight'),
          dom: async () => assert.deepEqual(await anchorXY(), xy, 'Rejected anchor must stay at its original DOM coordinates') }];
      }) });
    }
    return results;
  });
  await check('08 actual new localization cannot bypass another active arbitrary-group historical face', async () => {
    const result = await detectAdditions(7); freshTargets = result.additions;
    const t = freshTargets.find(t => t.feature === 'FACE_WIDTH');
    const refusal = await rejectWithHistory(() => selectTarget(t.id), async () => [numberAttempt('FACE_WIDTH', 0)]);
    return { currentDetectionJob: result.detection.job.jobId, newInstanceId: t.id, refusal };
  });
  await check('09 historical zero/disable/remove remain available with real undo/redo', async () => {
    const results = [];
    for (const [operation, t] of [['zero', historical('legacy-person', 'FACE_WIDTH')],
      ['disable', historical('legacy-person', 'EYE_WIDTH')], ['remove', historical('body-imported', 'FACE_WIDTH')]]) {
      const before = await stable();
      const after = operation === 'zero' ? await zero(t.id) : operation === 'disable' ? await enabled(t.id, false) : await remove(t.id);
      await history('undo', before); await history('redo', after);
      results.push({ operation, id: t.id, before: recipeHash(before.recipe), after: recipeHash(after.recipe), undoRedo: true });
    }
    // Finish remediation solely via UI, keeping the explicit manual WAIST for the next control.
    for (const t of historicalTargets.filter(t => t.feature !== 'WAIST'))
      if (target((await stable()).recipe, t.id)) await remove(t.id);
    assert.ok((await stable()).recipe.geometry.targets.every(t => t.feature === 'WAIST' || freshTargets.some(f => f.id === t.id)));
    await rendered(); return results;
  });
  await check('10 genuine face-prefixed WAIST and UI-created manual body remain editable', async () => {
    const t = historical('face-shape-manual-body', 'WAIST');
    const before = await stable(), changed = await amount(t.id, 'WAIST', .15);
    await history('undo', before); await history('redo', changed);
    await selectTarget(t.id); await startAnchor();
    const anchors = target((await stable()).recipe, t.id).anchors;
    await accepted(() => anchorControl().press('ArrowRight'), r => target(r, t.id).anchors[0][0] !== anchors[0][0]);
    await enabled(t.id, false); await enabled(t.id, true); await zero(t.id);
    const known = new Set((await stable()).recipe.geometry.targets.map(t => t.id));
    await shape().getByLabel('身体调整部位', { exact: true }).selectOption('WAIST');
    const added = await accepted(() => shape().getByRole('button', { name: '添加手动身体目标', exact: true }).click(),
      r => r.geometry.targets.some(t => !known.has(t.id) && t.feature === 'WAIST'));
    const manual = added.recipe.geometry.targets.find(t => !known.has(t.id));
    assert.match(await optionLabel(manual.id), /手动身体/);
    await amount(manual.id, 'WAIST', .12); await zero(manual.id); await rendered();
    return { historicalManualId: t.id, actualUiCreatedManualId: manual.id, amountAnchorEnableAccepted: true };
  });
  await check('11 after historical remediation, current detected FACE_WIDTH/EYE_WIDTH edit normally', async () => {
    const results = [];
    for (const feature of ['FACE_WIDTH', 'EYE_WIDTH']) {
      const t = freshTargets.find(t => t.feature === feature), before = await stable();
      const changed = await amount(t.id, feature, .08);
      await history('undo', before); await history('redo', changed); await zero(t.id);
      results.push({ feature, id: t.id, accepted: true, undoRedo: true });
    }
    await rendered(); return results;
  });
  await check('12 remove -> real redetect -> rebuild -> undo old instance: refusal and both redo entries survive', async () => {
    const old = freshTargets.find(t => t.feature === 'FACE_WIDTH');
    const original = await stable(); assert.equal(target(original.recipe, old.id).amount, 0);
    const removed = await remove(old.id); await rendered();
    const detection = await redetectUI();
    const rebuilt = await detectAdditions(1); replacement = rebuilt.additions[0];
    assert.equal(replacement.groupId, old.groupId); assert.equal(replacement.feature, old.feature);
    assert.notEqual(replacement.id, old.id, 'A recreated automatic target must have a unique instance ID');
    const recreated = await stable();
    assert.equal(recreated.recipe.geometry.targets.filter(t => t.groupId === old.groupId && t.feature === old.feature).length, 1);
    await history('undo', removed); await history('undo', original); await rendered(); await selectTarget(old.id);
    // Do not insert a history sentinel here: the actual remove/rebuild future must stay intact.
    const refusal = await rejectFrozen([numberAttempt('FACE_WIDTH', 0), rangeAttempt('FACE_WIDTH', 0)]);
    await history('redo', removed); await history('redo', recreated);
    assert.ok(!target((await stable()).recipe, old.id)); assert.ok(target((await stable()).recipe, replacement.id));
    await amount(replacement.id, 'FACE_WIDTH', .10); await rendered();
    return { oldId: old.id, newId: replacement.id, groupId: old.groupId, detection, refusal,
      actualHistory: 'original -> removed -> recreated -> removed -> original -> removed -> recreated',
      newInstancePositiveControl: true };
  });
  await check('13 UI save + PNG export + owned-service restart + fresh-context replay', async () => {
    assert.equal(target((await stable()).recipe, replacement.id).amount, .10);
    const replay = await saveAndReplay('r41-face-provenance');
    assert.equal(target(replay.savedRecipe, replacement.id).amount, .10);
    report.finalReplay = replay; return replay;
  });
  await Promise.all([...pending]);
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.httpErrors, []); assert.deepEqual(report.observerErrors, []);
  report.status = 'passed';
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
console.log('R41 ' + report.status + ': ' + reportFile);
if (report.status !== 'passed') { console.error(report.error || JSON.stringify(report.cleanupErrors)); process.exitCode = 1; }
