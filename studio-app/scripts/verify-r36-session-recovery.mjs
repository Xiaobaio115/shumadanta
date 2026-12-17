import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Run after the production build, with 8080 free:
// node scripts/verify-r36-session-recovery.mjs
// Business writes use the UI/client exclusively; Node HTTP is GET-only.
// One page, one initial goto, no reload, nonce injection, or mocked API.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Refuse linked .run');
fs.mkdirSync(runParent, { recursive: true });
const runDir = path.join(runParent, 'r36-session-recovery-' + Date.now() + '-' + randomUUID());
fs.mkdirSync(runDir); // Never reuse or remove old evidence.
const dataDir = path.join(runDir, 'data');
const reportFile = path.join(runDir, 'report.json');
const sampleNames = ['coffee.png', 'astronaut.png'];
const sampleFiles = sampleNames.map(name => path.join(root, 'assets/samples', name));
const report = {
  startedAt: new Date().toISOString(), status: 'running', runDir, dataDir,
  scope: 'Same-page/JS-realm nonce recovery: one save and one two-photo export across two real restarts',
  exclusions: ['Abort during bootstrap', 'Reordered concurrent 403 responses', 'Non-NONCE_REQUIRED errors and repeated-403 retry ceiling',
    'HEAD requests (UI exercises GET)', 'Portrait/face tools', 'RAW, ZIP, pixel oracle, desktop shell, multi-tab'],
  checks: [], lifecycle: [], network: [], networkReadErrors: [], requestFailures: [],
  pageErrors: [], consoleErrors: [], navigations: [], readNonceViolations: [], getRequests: 0,
};
const writeReport = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
let browser, context, page, realm, launcher, owned = [], logFd, generation = 0;
let interrupted, sequence = 0, lockedRealm = false, lastWriteActivity = 0;
let dataBefore, samplesBefore, runtimeBefore, target, other, projectId;
const pending = new Set(), requestEntries = new Map(), replayCases = [];
process.once('SIGINT', () => { interrupted = new Error('Interrupted by SIGINT'); });
process.once('SIGTERM', () => { interrupted = new Error('Interrupted by SIGTERM'); });

function hash(file) {
  // Never open contact.jpg, even for fingerprinting; fail closed if encountered.
  assert.notEqual(path.basename(file).toLowerCase(), 'contact.jpg', 'Excluded private input');
  assert.ok(!fs.lstatSync(file).isSymbolicLink(), 'Refuse linked file: ' + file);
  const digest = createHash('sha256'), fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(1024 * 1024);
  try { for (let size; (size = fs.readSync(fd, buffer)) > 0;) digest.update(buffer.subarray(0, size)); }
  finally { fs.closeSync(fd); }
  return digest.digest('hex');
}
function fingerprint(directory, filter = () => true) {
  if (!fs.existsSync(directory)) return { exists: false, directories: [], files: {} };
  assert.ok(!fs.lstatSync(directory).isSymbolicLink(), 'Refuse linked fingerprint root');
  const result = { exists: true, directories: [], files: {} };
  function walk(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(folder, entry.name), relative = path.relative(directory, file).replaceAll('\\', '/');
      assert.ok(!entry.isSymbolicLink(), 'Refuse linked fingerprint path: ' + file);
      if (entry.isDirectory()) { result.directories.push(relative); walk(file); }
      else if (entry.isFile() && filter(file)) result.files[relative] = { bytes: fs.statSync(file).size, sha256: hash(file) };
    }
  }
  walk(directory); return result;
}
const sampleIdentity = () => Object.fromEntries(sampleFiles.map(file => [path.basename(file), hash(file)]));
function runtimeIdentity() {
  const files = ['backend/target/studio-backend-0.1.0.jar', 'scripts/start.mjs', 'scripts/dev.mjs',
    'scripts/environment.mjs', 'scripts/doctor.mjs', 'frontend/src/api/client.ts', 'scripts/verify-r36-session-recovery.mjs'];
  return { files: Object.fromEntries(files.map(file => [file, hash(path.join(root, file))])),
    web: fingerprint(path.join(root, 'frontend/dist')), worker: fingerprint(path.join(root, 'worker/studio_worker'), file => file.endsWith('.py')) };
}
async function check(name, action) {
  const item = { name, startedAt: new Date().toISOString() }; report.checks.push(item); writeReport();
  console.log('检查 · ' + name);
  try { item.details = await action(); item.passed = true; }
  catch (error) { item.passed = false; item.error = error.stack || String(error); throw error; }
  finally { item.finishedAt = new Date().toISOString(); writeReport(); }
}
async function until(label, predicate, timeout = 120000, watch = true) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (watch && interrupted) throw interrupted;
    if (watch && launcher && (launcher.exitCode !== null || launcher.signalCode !== null))
      throw new Error('Owned launcher exited during ' + label + '; inspect launcher-' + generation + '.log');
    const value = await predicate(); if (value) return value;
    await delay(250);
  }
  throw new Error(label + ' timed out after ' + timeout + 'ms');
}
async function portFree() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => reject(new Error('8080 unavailable; never stop a pre-existing service: ' + error.message)));
    server.listen(8080, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}
function processSnapshot() {
  const command = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, 'Cannot inspect process identities: ' + (result.stderr || result.error));
  const parsed = JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
  return Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
}
const identity = process => process.ProcessId + ':' + process.Started;
function captureOwned(all, seeds) {
  const expected = new Set(seeds.map(identity));
  const tree = new Map(all.filter(p => expected.has(identity(p))).map(p => [p.ProcessId, p]));
  for (let changed = true; changed;) {
    changed = false;
    for (const child of all) {
      const parent = tree.get(child.ParentProcessId);
      if (parent && !tree.has(child.ProcessId) && Date.parse(child.Started) >= Date.parse(parent.Started)) {
        tree.set(child.ProcessId, child); changed = true;
      }
    }
  }
  return [...tree.values()];
}
function rememberOwned() {
  owned = [...new Map([...owned, ...captureOwned(processSnapshot(), owned)].map(p => [identity(p), p])).values()];
}
async function readApi(route, timeout = 30000) {
  assert.ok(route.startsWith('/') && !route.startsWith('//'), 'API observer requires local relative path');
  const response = await fetch(base + '/api/v1' + route, { method: 'GET', signal: AbortSignal.timeout(timeout) });
  const envelope = await response.json();
  assert.ok(response.ok && envelope && 'data' in envelope, route + ': ' + response.status + ' ' + JSON.stringify(envelope));
  return envelope.data;
}
async function start() {
  assert.equal(launcher, undefined); await portFree();
  const preSpawn = processSnapshot(); // Fail before spawn if CIM inspection is denied.
  assert.ok(preSpawn.some(p => p.ProcessId === process.pid && p.Started), 'CIM must identify this verifier before spawn');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('STUDIO_')) delete env[key];
  for (const key of ['JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS', 'SPRING_APPLICATION_JSON', 'SPRING_CONFIG_LOCATION', 'SPRING_CONFIG_ADDITIONAL_LOCATION']) delete env[key];
  Object.assign(env, { STUDIO_DATA_DIR: dataDir, STUDIO_WORKER_MEMORY_MB: '2048', PYTHONDONTWRITEBYTECODE: '1',
    OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '1' });
  generation++;
  logFd = fs.openSync(path.join(runDir, 'launcher-' + generation + '.log'), 'a');
  launcher = spawn(process.execPath, [path.join(root, 'scripts/start.mjs')],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', logFd, logFd] });
  launcher.on('error', error => { report.launchError = String(error); });
  owned = processSnapshot().filter(p => p.ProcessId === launcher.pid);
  assert.equal(owned.length, 1, 'Cannot establish owned launcher PID + CreationDate');
  report.lifecycle.push({ event: 'launching', generation, dataDir, root: owned[0] }); writeReport();
  let captureAt = 0;
  const health = await until('backend and worker ready', async () => {
    if (Date.now() - captureAt > 2000) { rememberOwned(); captureAt = Date.now(); }
    try {
      const value = await readApi('/system/health', 2500);
      return value.databaseVersion === 3 && value.workerConfigured && value.workerOnline && value;
    } catch (error) {
      if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(error.cause?.code) || error.name === 'TimeoutError') return false;
      throw error;
    }
  }, 120000);
  rememberOwned();
  report.lifecycle.push({ event: 'started', generation, health, processes: owned, at: new Date().toISOString() }); writeReport();
  // No bootstrap here: the original page must discover the new nonce itself.
}
async function stop() {
  if (!launcher) return;
  const active = launcher, all = processSnapshot();
  const remembered = new Map([...owned, ...captureOwned(all, owned)].map(p => [identity(p), p]));
  owned = [...remembered.values()];
  const rootIdentity = owned.find(p => p.ProcessId === active.pid);
  const matching = all.filter(p => remembered.has(identity(p)));
  const candidates = rootIdentity && matching.some(p => identity(p) === identity(rootIdentity)) ? [rootIdentity] : matching;
  const item = { event: 'stopping', generation, processes: owned, results: [] }; report.lifecycle.push(item); writeReport();
  for (const candidate of candidates) {
    if (!processSnapshot().some(p => identity(p) === identity(candidate))) continue;
    const result = spawnSync('taskkill', ['/PID', String(candidate.ProcessId), '/T', '/F'],
      { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    item.results.push({ pid: candidate.ProcessId, started: candidate.Started, status: result.status, error: result.error?.message });
  }
  await until('owned processes gone and 8080 free', async () => {
    item.remaining = processSnapshot().filter(p => remembered.has(identity(p)));
    if (item.remaining.length) return false;
    try { await portFree(); return true; } catch { return false; }
  }, 30000, false);
  item.event = 'stopped'; item.port8080Free = true; item.finishedAt = new Date().toISOString();
  launcher = undefined; owned = [];
  if (logFd !== undefined) { fs.closeSync(logFd); logFd = undefined; }
  assert.ok(item.results.every(r => [0, 128].includes(r.status) && !r.error), 'Unexpected process cleanup error'); writeReport();
}

// Independent read-only SQLite cardinality oracle, restricted to this run.
function inventory() {
  const database = path.join(dataDir, 'app.db');
  assert.ok(fs.existsSync(database) && !fs.lstatSync(database).isSymbolicLink(), 'Missing isolated database');
  const code = `import sys,json,sqlite3,pathlib
p=pathlib.Path(sys.argv[1]).resolve()
c=sqlite3.connect(p.as_uri()+"?mode=ro",uri=True,timeout=10)
c.row_factory=sqlite3.Row
c.execute("PRAGMA query_only=ON")
c.execute("BEGIN")
def rows(sql): return [dict(r) for r in c.execute(sql)]
r={
 "photos":rows("SELECT id,project_id,display_name,current_revision_id,version FROM photo_asset ORDER BY id"),
 "revisions":rows("SELECT id,photo_id,parent_id,seq,recipe_hash FROM edit_revision ORDER BY photo_id,seq"),
 "batches":rows("SELECT id,project_id,idempotency_key,options_json FROM export_batch ORDER BY id"),
 "items":rows("SELECT id,batch_id,photo_id,revision_id,job_id FROM export_item ORDER BY id"),
 "exportJobs":rows("SELECT id,photo_id,revision_id,state,request_json FROM job WHERE type='EXPORT' ORDER BY id"),
 "exportAttempts":rows("SELECT a.job_id,a.attempt_no,a.state FROM job_attempt a JOIN job j ON j.id=a.job_id WHERE j.type='EXPORT' ORDER BY a.job_id,a.attempt_no"),
 "activeJobs":rows("SELECT id,type,state FROM job WHERE state NOT IN ('SUCCEEDED','FAILED','CANCELLED') ORDER BY id")
}
c.rollback(); c.close()
print(json.dumps(r))`;
  const result = spawnSync(python, ['-X', 'utf8', '-c', code, database],
    { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || String(result.error)); return JSON.parse(result.stdout);
}

function track(task) {
  const watched = task.catch(error => report.networkReadErrors.push(String(error))).finally(() => pending.delete(watched));
  pending.add(watched);
}
const isWrite = method => !['GET', 'HEAD', 'OPTIONS'].includes(method);
function observe() {
  page.on('pageerror', error => report.pageErrors.push(error.stack || String(error)));
  page.on('console', message => {
    if (message.type() === 'error') report.consoleErrors.push({ text: message.text(), at: new Date().toISOString() });
  });
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) report.navigations.push({ url: frame.url(), lockedRealm, at: new Date().toISOString() });
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base || !url.pathname.startsWith('/api/v1/')) return;
    const method = request.method(), headers = request.headers();
    if (method === 'GET' || method === 'HEAD') {
      report.getRequests++;
      if ('x-studio-nonce' in headers) report.readNonceViolations.push({ method, path: url.pathname, headers });
    }
    if (!isWrite(method) && url.pathname !== '/api/v1/system/bootstrap') return;
    const bytes = request.postDataBuffer();
    const entry = { id: report.network.length + 1, requestOrder: ++sequence, generation, method,
      path: url.pathname, url: request.url(), headers, at: new Date().toISOString(),
      body: headers['content-type']?.includes('application/json') ? request.postData() : null,
      bodyBytes: bytes?.length ?? 0, bodySha256: createHash('sha256').update(bytes ?? '').digest('hex') };
    report.network.push(entry); requestEntries.set(request, entry);
    if (isWrite(method)) lastWriteActivity = Date.now();
    track(request.allHeaders().then(value => { entry.headers = value; }));
  });
  page.on('response', response => {
    const entry = requestEntries.get(response.request()); if (!entry) return;
    entry.responseOrder = ++sequence; entry.status = response.status();
    track((async () => {
      try { entry.response = await response.json(); }
      catch (error) { entry.responseReadError = String(error); }
      finally { entry.complete = true; if (isWrite(entry.method)) lastWriteActivity = Date.now(); }
    })());
  });
  page.on('requestfailed', request => {
    if (!request.url().startsWith(base + '/api/v1/')) return;
    const failure = { url: request.url(), method: request.method(), error: request.failure()?.errorText, generation };
    report.requestFailures.push(failure);
    const entry = requestEntries.get(request);
    if (entry) { entry.failure = failure.error; entry.complete = true; entry.failedOrder = ++sequence; }
    if (isWrite(request.method())) lastWriteActivity = Date.now();
  });
}
async function drain() { while (pending.size) await Promise.all([...pending]); }
async function loaded() {
  await expect(page.locator('.result-pane img')).toBeVisible({ timeout: 120000 });
  await expect.poll(() => page.locator('.result-pane img').evaluate(img => img.complete && img.naturalWidth > 1),
    { timeout: 120000 }).toBe(true);
}
async function idle() {
  await until('preview requests and isolated jobs settled', async () => {
    await drain();
    if (report.network.some(entry => isWrite(entry.method) && !entry.complete) || Date.now() - lastWriteActivity < 1500) return false;
    return inventory().activeJobs.length === 0;
  }, 300000);
  await loaded();
}
const undoButton = () => page.getByRole('button', { name: '撤销草稿操作', exact: true });
const redoButton = () => page.getByRole('button', { name: '重做草稿操作', exact: true });
const saveButton = () => page.getByRole('button', { name: '保存版本', exact: true });
const draft = () => page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:' + id) || 'null'), target.id);
async function exposureIs(value) {
  await expect.poll(async () => (await draft())?.recipe.colorNodes[0]?.params.exposureEv, { timeout: 15000 }).toBe(value);
}
async function setExposure(value) {
  const input = page.getByLabel('曝光数值', { exact: true });
  await input.fill(String(value)); await input.press('Tab'); await exposureIs(value);
}
async function currentPreview() {
  return until('current draft rendered on the existing canvas', async () => {
    await drain();
    const current = await draft(); if (!current) return false;
    const entry = report.network.findLast(item => item.path === '/api/v1/photos/' + target.id + '/draft-previews'
      && item.status >= 200 && item.status < 300 && item.response?.data?.draftHash === current.draftHash);
    if (!entry) return false;
    const ticket = entry.response.data, job = await readApi('/jobs/' + ticket.jobId);
    assert.ok(!['FAILED', 'CANCELLED'].includes(job.state), JSON.stringify(job));
    if (job.state !== 'SUCCEEDED') return false;
    assert.equal(job.photoId, target.id); assert.equal(job.request.draftHash, current.draftHash);
    assert.equal(job.revisionId, current.basisRevisionId); assert.equal(job.request.renderKey, ticket.renderKey);
    const artifact = job.artifacts.find(item => item.role === 'PREVIEW');
    return artifact && (await page.locator('.result-pane img').getAttribute('src'))?.includes(artifact.id)
      && { draftHash: current.draftHash, renderKey: ticket.renderKey, artifactId: artifact.id };
  }, 300000);
}
async function state() {
  return page.evaluate(() => {
    const labels = selector => [...document.querySelectorAll(selector)].map(node => node.getAttribute('aria-label')).sort();
    const enabled = name => {
      const button = [...document.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === name);
      return !!button && !button.disabled;
    };
    return { url: location.href, photoId: new URLSearchParams(location.hash.split('?')[1] || '').get('photoId'),
      timeOrigin: performance.timeOrigin, current: labels('.filmstrip .thumbnail-cell.current .thumbnail-image'),
      selected: labels('.filmstrip .thumbnail-cell.selected .thumbnail-image'),
      drafts: Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith('tart:draft:')).sort().map(key => [key, localStorage.getItem(key)])),
      canUndo: enabled('撤销草稿操作'), canRedo: enabled('重做草稿操作'),
      exposure: document.querySelector('input[aria-label="曝光数值"]')?.value };
  });
}
async function assertRealm() {
  assert.equal(context.pages().length, 1, 'Exactly one page throughout acceptance');
  assert.equal(context.pages()[0], page); assert.equal(page.isClosed(), false);
  assert.equal(await realm.evaluate(witness => witness.window === window && witness.document === document
    && witness.root !== null && witness.root === document.getElementById('app') && witness.fetch === window.fetch), true,
  'The original Window, Document, app root and native fetch must survive');
  const current = await state();
  assert.equal(current.timeOrigin, report.realm.timeOrigin); assert.equal(current.url, report.realm.url);
  assert.equal(await realm.evaluate(witness => witness.token), report.realm.token);
  assert.deepEqual(report.navigations.filter(item => item.lockedRealm), [], 'No navigation after locking the realm');
}
function cachedNonce() {
  const entry = report.network.findLast(item => item.path === '/api/v1/system/bootstrap' && item.status === 200 && item.response?.data?.nonce);
  assert.ok(entry, 'Observe the frontend bootstrap before restart'); return entry.response.data.nonce;
}
async function restartWithState(expected) {
  await idle(); await assertRealm(); assert.deepEqual(await state(), expected);
  const boundary = sequence, oldNonce = cachedNonce();
  await stop(); assert.deepEqual(await state(), expected); await assertRealm();
  await start(); assert.deepEqual(await state(), expected); await assertRealm();
  assert.deepEqual(report.network.filter(item => item.requestOrder > boundary), [],
    'No background write or bootstrap may consume the stale nonce before the intended button');
  return { boundary, oldNonce, generation };
}
async function clickSuccess(button, pathname) {
  const [response] = await Promise.all([
    page.waitForResponse(value => new URL(value.url()).pathname === pathname && value.request().method() === 'POST' && value.ok(), { timeout: 90000 }),
    button.click({ timeout: 45000 }),
  ]);
  const envelope = await response.json(); assert.ok(envelope && 'data' in envelope); await drain(); return envelope.data;
}
function assertReplay(test) {
  const attempts = report.network.filter(item => item.requestOrder > test.boundary && item.method === 'POST' && item.path === test.path);
  assert.equal(attempts.length, 2, test.name + ': exactly one rejected request and one retry');
  const [first, second] = attempts;
  assert.equal(first.status, 403); assert.equal(first.response?.error?.code, 'NONCE_REQUIRED');
  assert.ok(second.status >= 200 && second.status < 300); assert.ok(second.response && 'data' in second.response);
  assert.ok(!first.failure && !second.failure && !first.responseReadError && !second.responseReadError);
  assert.equal(first.generation, test.generation); assert.equal(second.generation, test.generation);
  assert.equal(first.headers['x-studio-nonce'], test.oldNonce);
  assert.ok(second.headers['x-studio-nonce']); assert.notEqual(second.headers['x-studio-nonce'], test.oldNonce);
  assert.ok(first.body); assert.equal(first.body, second.body); assert.equal(first.bodyBytes, second.bodyBytes);
  assert.equal(first.bodySha256, second.bodySha256);
  const withoutNonce = headers => Object.fromEntries(Object.entries(headers).filter(([key]) => key !== 'x-studio-nonce'));
  assert.deepEqual(withoutNonce(first.headers), withoutNonce(second.headers), 'All headers except nonce survive retry');
  const bootstraps = report.network.filter(item => item.requestOrder > test.boundary && item.requestOrder < second.requestOrder
    && item.path === '/api/v1/system/bootstrap');
  assert.equal(bootstraps.length, 1); const bootstrap = bootstraps[0];
  assert.equal(bootstrap.method, 'GET'); assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.headers['x-studio-nonce'], undefined);
  assert.equal(bootstrap.response?.data?.nonce, second.headers['x-studio-nonce']);
  assert.ok(first.responseOrder < bootstrap.requestOrder && bootstrap.responseOrder < second.requestOrder,
    'Observe old-nonce 403 -> bootstrap -> new-nonce retry in order');
  assert.equal(report.network.find(item => item.requestOrder > test.boundary && isWrite(item.method))?.id, first.id,
    'The intended button must be the first write after restart');
  if (test.ifMatch !== undefined) assert.equal(first.headers['if-match'], '"' + test.ifMatch + '"');
  if (test.export) assert.ok(first.headers['idempotency-key'], 'Export retains its client-generated idempotency key');
  return { rejected: first.id, bootstrap: bootstrap.id, retried: second.id, bodySha256: first.bodySha256, sameHeadersExceptNonce: true,
    oldNonceSha256: createHash('sha256').update(test.oldNonce).digest('hex'),
    newNonceSha256: createHash('sha256').update(second.headers['x-studio-nonce']).digest('hex'),
    ifMatch: first.headers['if-match'], idempotencyKey: first.headers['idempotency-key'] };
}
async function jobDone(id) {
  return until('job ' + id, async () => {
    const job = await readApi('/jobs/' + id);
    if (!['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(job.state)) return false;
    assert.equal(job.state, 'SUCCEEDED', JSON.stringify(job)); return job;
  }, 300000);
}

try {
  assert.equal(process.platform, 'win32', 'This acceptance uses Windows PID + CreationDate and headless Edge');
  await check('preflight: free port, inspectable identities, isolated data and input fingerprints', async () => {
    await portFree();
    const snapshot = processSnapshot(); // Required before any service process exists.
    assert.ok(snapshot.some(item => item.ProcessId === process.pid && item.Started), 'CIM must identify the verifier');
    assert.ok(fs.existsSync(python), 'Project Python is required for read-only SQLite verification');
    assert.equal(fs.existsSync(dataDir), false, 'Each run starts with a new database');
    dataBefore = fingerprint(path.join(root, 'data'));
    samplesBefore = sampleIdentity(); runtimeBefore = runtimeIdentity();
    report.isolation = { productionBefore: dataBefore, samplesBefore, runtimeBefore, port8080InitiallyFree: true };
    return { processInspectionAvailable: true, samples: sampleNames, dataDir };
  });
  await start();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page = await context.newPage(); page.setDefaultTimeout(30000); observe();

  await check('two safe samples imported through the UI; one page and realm locked', async () => {
    await page.goto(base, { waitUntil: 'domcontentloaded' }); // The only navigation in this verifier.
    await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('项目名称', { exact: true }).fill('R36 session recovery ' + Date.now());
    await dialog.locator('input[type="file"]').setInputFiles(sampleFiles);
    const [response] = await Promise.all([
      page.waitForResponse(value => /^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(value.url()).pathname)
        && value.request().method() === 'POST' && value.ok(), { timeout: 120000 }),
      dialog.getByRole('button', { name: '导入照片', exact: true }).click(),
    ]);
    const imported = (await response.json()).data;
    assert.equal(imported.photoIds.length, 2); assert.equal(imported.ingestJobIds.length, 2); assert.deepEqual(imported.rejected, []);
    projectId = new URL(response.url()).pathname.split('/')[4];
    for (const id of imported.ingestJobIds) await jobDone(id);
    await dialog.getByRole('button', { name: '完成', exact: true }).click(); await loaded();
    const photos = await Promise.all(imported.photoIds.map(id => readApi('/photos/' + id)));
    target = photos.find(photo => photo.displayName === 'coffee.png');
    other = photos.find(photo => photo.displayName === 'astronaut.png');
    assert.ok(target && other); assert.equal(target.projectId, projectId); assert.equal(other.projectId, projectId);
    await page.locator('.filmstrip').getByRole('button', { name: '打开 coffee.png', exact: true }).click(); await loaded();
    await page.locator('.filmstrip').getByRole('button', { name: '全选', exact: true }).click();
    await expect(page.locator('.filmstrip-info')).toContainText('已选 2 / 2');
    if (!(await page.getByLabel('曝光数值', { exact: true }).isVisible()))
      await page.locator('.inspector-panel').getByRole('button', { name: '调色', exact: true }).click();
    await expect(page.getByLabel('曝光数值', { exact: true })).toBeVisible(); await idle();
    const initial = await state();
    assert.equal(initial.photoId, target.id); assert.deepEqual(initial.current, ['打开 coffee.png']);
    assert.deepEqual(initial.selected, ['打开 astronaut.png', '打开 coffee.png']);
    const token = randomUUID();
    realm = await page.evaluateHandle(token => ({ window, document, root: document.getElementById('app'), fetch: window.fetch, token }), token);
    report.realm = { token, url: initial.url, timeOrigin: initial.timeOrigin }; lockedRealm = true; await assertRealm();
    const baseline = inventory();
    assert.equal(baseline.photos.length, 2); assert.equal(baseline.revisions.length, 2);
    assert.equal(baseline.batches.length, 0); assert.equal(baseline.exportJobs.length, 0);
    report.imported = { imported, targetId: target.id, otherId: other.id, projectId, state: initial, baseline };
    return { sampleNames, targetId: target.id, otherId: other.id, realm: report.realm };
  });

  await check('restart one: original save button retries stale nonce once and creates one revision', async () => {
    await setExposure(0.25); await setExposure(0.5);
    await undoButton().click(); await exposureIs(0.25);
    await expect(undoButton()).toBeEnabled(); await expect(redoButton()).toBeEnabled();
    const preview = await currentPreview(); await idle();
    const beforeState = await state(), before = inventory(), photoBefore = await readApi('/photos/' + target.id), savedDraft = await draft();
    assert.equal(savedDraft.basisRevisionId, photoBefore.currentRevisionId);
    const restart = await restartWithState(beforeState);
    // No parameter, selection, route, storage or nonce mutation after the restart.
    const pathname = '/api/v1/photos/' + target.id + '/revisions';
    const result = await clickSuccess(saveButton(), pathname);
    await expect.poll(draft, { timeout: 30000 }).toBe(null);
    await idle(); await assertRealm();
    await expect(saveButton()).toBeDisabled(); await expect(undoButton()).toBeDisabled(); await expect(redoButton()).toBeDisabled();
    const replay = { name: 'save', path: pathname, ifMatch: photoBefore.version, ...restart };
    replayCases.push(replay); const wire = assertReplay(replay);
    const after = inventory(), photoAfter = await readApi('/photos/' + target.id), afterState = await state();
    assert.equal(after.revisions.length, before.revisions.length + 1);
    const previousIds = new Set(before.revisions.map(item => item.id));
    const added = after.revisions.filter(item => !previousIds.has(item.id)); assert.equal(added.length, 1);
    assert.equal(added[0].photo_id, target.id); assert.equal(added[0].parent_id, photoBefore.currentRevisionId);
    assert.equal(added[0].id, result.revision.id); assert.equal(photoAfter.currentRevisionId, result.revision.id);
    assert.equal(photoAfter.version, photoBefore.version + 1);
    assert.deepEqual(result.revision.recipe, savedDraft.recipe); assert.deepEqual(photoAfter.currentRevision.recipe, savedDraft.recipe);
    assert.deepEqual(after.photos.find(item => item.id === other.id), before.photos.find(item => item.id === other.id));
    assert.deepEqual(after.batches, before.batches); assert.deepEqual(after.exportJobs, before.exportJobs);
    assert.equal(afterState.photoId, beforeState.photoId); assert.deepEqual(afterState.current, beforeState.current);
    assert.deepEqual(afterState.selected, beforeState.selected); assert.deepEqual(afterState.drafts, {});
    report.saved = { preview, beforeState, afterState, before, after, wire, revisionId: result.revision.id };
    return { revisionId: result.revision.id, revisionDelta: 1, wire, draftAndHistoryClearedBySuccessfulSave: true };
  });

  await check('restart two: original export button retries once; one batch and one job per selected photo', async () => {
    await setExposure(0.75); await setExposure(1); await setExposure(1.25);
    await undoButton().click(); await exposureIs(1);
    await expect(undoButton()).toBeEnabled(); await expect(redoButton()).toBeEnabled();
    const preview = await currentPreview(); await idle();
    await page.locator('.export-button').click();
    const dialog = page.getByRole('dialog', { name: '导出照片', exact: true });
    await dialog.getByLabel('文件格式').selectOption('PNG');
    await dialog.getByLabel('只导出正式版本，保留草稿', { exact: true }).check();
    const beforeState = await state(), before = inventory();
    const restart = await restartWithState(beforeState);
    const batch = await clickSuccess(dialog.getByRole('button', { name: '开始导出', exact: true }), '/api/v1/export-batches');
    await expect(dialog).toBeHidden();
    const replay = { name: 'export', path: '/api/v1/export-batches', export: true, ...restart };
    replayCases.push(replay); const wire = assertReplay(replay);
    assert.equal(batch.items.length, 2); assert.equal(batch.options.format, 'PNG');
    assert.deepEqual(batch.items.map(item => item.photoId).sort(), [target.id, other.id].sort());
    const completed = await until('two exported photos complete', async () => {
      const value = await readApi('/export-batches/' + batch.id);
      for (const item of value.items) assert.ok(!['FAILED', 'CANCELLED'].includes(item.state), JSON.stringify(value));
      return value.items.length === 2 && value.items.every(item => item.state === 'SUCCEEDED') && value;
    }, 300000);
    const artifacts = [];
    for (const item of completed.items) {
      const job = await jobDone(item.jobId); assert.equal(job.type, 'EXPORT');
      assert.equal(job.photoId, item.photoId); assert.equal(job.revisionId, item.revisionId);
      const outputs = job.artifacts.filter(artifact => artifact.role === 'EXPORT'); assert.equal(outputs.length, 1);
      const artifact = outputs[0]; assert.equal(artifact.mime, 'image/png');
      const response = await fetch(base + '/api/v1/artifacts/' + artifact.id + '/content', { method: 'GET', signal: AbortSignal.timeout(60000) });
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer()); assert.equal(bytes.length, artifact.size);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
      artifacts.push({ photoId: item.photoId, revisionId: item.revisionId, jobId: job.id, artifact });
    }
    await idle(); await assertRealm();
    const afterState = await state(), after = inventory();
    assert.deepEqual(afterState, beforeState, 'Exporting saved revisions preserves raw draft storage, history, selection and current photo');
    assert.deepEqual(after.photos, before.photos); assert.deepEqual(after.revisions, before.revisions);
    assert.equal(after.batches.length, before.batches.length + 1);
    assert.equal(after.items.length, before.items.length + 2); assert.equal(after.exportJobs.length, before.exportJobs.length + 2);
    const addedBatches = after.batches.filter(item => !before.batches.some(previous => previous.id === item.id));
    assert.equal(addedBatches.length, 1); assert.equal(addedBatches[0].id, batch.id);
    assert.equal(addedBatches[0].idempotency_key, 'export:' + projectId + ':' + wire.idempotencyKey);
    const jobIds = completed.items.map(item => item.jobId).sort(); assert.equal(new Set(jobIds).size, 2);
    assert.deepEqual(after.exportJobs.map(item => item.id).sort(), jobIds);
    assert.equal(after.exportAttempts.length, 2);
    for (const attempt of after.exportAttempts) { assert.equal(attempt.attempt_no, 1); assert.equal(attempt.state, 'SUCCEEDED'); }
    for (const item of completed.items) {
      assert.equal(item.revisionId, before.photos.find(photo => photo.id === item.photoId).current_revision_id);
      const row = after.items.find(row => row.job_id === item.jobId);
      assert.ok(row); assert.equal(row.batch_id, batch.id); assert.equal(row.photo_id, item.photoId); assert.equal(row.revision_id, item.revisionId);
    }
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('tart:batchIds') || '[]')), [batch.id]);
    report.exported = { preview, beforeState, afterState, before, after, wire, batch: completed, artifacts };
    return { batchId: batch.id, batchesAdded: 1, jobsAdded: 2, attempts: 2, draftAndHistoryPreserved: true, wire };
  });

  await check('surviving undo/redo works; no delayed duplicate save or export', async () => {
    // Export opens the task center. Close it through its real UI before editing.
    const taskCenter = page.getByRole('dialog', { name: '任务中心', exact: true });
    await expect(taskCenter).toBeVisible();
    await taskCenter.getByRole('button', { name: '关闭对话框', exact: true }).click();
    await expect(taskCenter).toBeHidden();
    const original = await draft();
    await redoButton().click(); await exposureIs(1.25);
    await undoButton().click(); await exposureIs(1);
    await undoButton().click(); await exposureIs(0.75);
    await redoButton().click(); await exposureIs(1);
    await currentPreview(); await idle(); await assertRealm(); await drain();
    const restored = await draft();
    assert.deepEqual(restored.recipe, original.recipe); assert.equal(restored.draftHash, original.draftHash);
    assert.equal(restored.basisRevisionId, original.basisRevisionId);
    await expect(undoButton()).toBeEnabled(); await expect(redoButton()).toBeEnabled();
    const finalInventory = inventory();
    for (const field of ['photos', 'revisions', 'batches', 'items', 'exportJobs', 'exportAttempts'])
      assert.deepEqual(finalInventory[field], report.exported.after[field], 'No late duplicate effects: ' + field);
    assert.deepEqual(finalInventory.activeJobs, []);
    const replays = replayCases.map(assertReplay);
    const forbidden = report.network.filter(item => item.status === 403);
    assert.equal(forbidden.length, 2); assert.ok(forbidden.every(item => item.response?.error?.code === 'NONCE_REQUIRED'));
    assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.readNonceViolations, []); assert.deepEqual(report.networkReadErrors, []);
    assert.ok(report.getRequests > 0); assert.equal(generation, 3);
    report.finalInventory = finalInventory;
    return { replays, getRequestsWithoutNonce: report.getRequests, realRestarts: generation - 1, undoRedoFunctional: true };
  });
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = error.stack || String(error);
  fs.writeFileSync(path.join(runDir, 'failure.log'), report.error + '\n');
  if (page && !page.isClosed()) {
    try { report.failureState = await state(); } catch (failure) { report.failureStateError = String(failure); }
    try { await page.screenshot({ path: path.join(runDir, 'failure.png'), fullPage: true, timeout: 15000 }); }
    catch (failure) { report.screenshotError = String(failure); }
  }
} finally {
  const finalError = (step, error) => {
    report.status = 'failed'; (report.cleanupErrors ??= []).push({ step, error: error.stack || String(error) });
    fs.appendFileSync(path.join(runDir, 'failure.log'), step + ': ' + (error.stack || String(error)) + '\n');
  };
  try { if (browser) await browser.close(); } catch (error) { finalError('close headless Edge', error); }
  try { await stop(); } catch (error) { finalError('stop only owned service processes', error); }
  if (logFd !== undefined) { try { fs.closeSync(logFd); } catch (error) { finalError('close launcher log', error); } logFd = undefined; }
  try { await portFree(); report.port8080FinallyFree = true; }
  catch (error) { report.port8080FinallyFree = false; finalError('port 8080 must be free', error); }
  report.isolation ??= {};
  if (dataBefore) {
    try {
      report.isolation.productionAfter = fingerprint(path.join(root, 'data'));
      assert.deepEqual(report.isolation.productionAfter, dataBefore, 'Production data content must remain unchanged');
      report.isolation.productionUnchanged = true;
    } catch (error) { report.isolation.productionUnchanged = false; finalError('production data fingerprint', error); }
  }
  if (samplesBefore) {
    try { assert.deepEqual(sampleIdentity(), samplesBefore); report.isolation.samplesUnchanged = true; }
    catch (error) { finalError('safe sample fingerprints', error); }
  }
  if (runtimeBefore) {
    try { assert.deepEqual(runtimeIdentity(), runtimeBefore); report.isolation.runtimeUnchanged = true; }
    catch (error) { finalError('runtime fingerprints', error); }
  }
  if (interrupted) finalError('interrupted', interrupted);
  report.finishedAt = new Date().toISOString(); writeReport();
}
console.log('R36 ' + report.status + ': ' + reportFile);
if (report.status !== 'passed') {
  console.error(report.error || JSON.stringify(report.cleanupErrors)); process.exitCode = 1;
}
