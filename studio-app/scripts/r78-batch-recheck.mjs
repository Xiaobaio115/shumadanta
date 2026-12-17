import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';
// Adapted from verify-r43-export-recovery (isolated processes, gate and ledger)
// and verify-r35-workflow (mixed inputs, UI and ZIP checks). No launcher or build.
const selected = path.join(root, 'releases/current-web-build.json');
const pinned = 'ce1063b03c3a4962ac056d932951a927138933117cbb514dfe2a4fbf95f1f170';
const buildDir = '.run/r43-reliability-7ea3378d-d771-4803-9a51-92b008778f14';
const candidateReceipt = buildDir + '/report.json';
const r77Hash = '0cc20dd9bc3a47417dff3c9f19d92f5c6b616301be9410ae08af55291c145cae';
const history = path.join(root, 'verification/r35-workflow/results.json');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const run = path.join(root, '.run', 'r78-batch-recheck-' + randomUUID());
const hash = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.mkdirSync(run);
const data = path.join(run, 'data');
fs.mkdirSync(data);
Object.assign(process.env, { TEMP: run, TMP: run, TMPDIR: run, PYTHONDONTWRITEBYTECODE: '1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const rel = (p) => path.relative(root, p).replaceAll('\\', '/');
const report = {
  status: 'running',
  startedAt: new Date().toISOString(),
  runDir: rel(run),
  scope:
    'R78 isolated 20-file PNG export: missing original, partial ZIP, retry, cancellations, worker lease recovery, restart',
  checks: [],
  screenshots: [],
  lifecycle: [],
  pageErrors: [],
  expectedFailures: [],
};
const runDir = run;
let nonce, projectId, photos, sourceDimensions, jar;
console.log(rel(run));
const write = () => fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2) + '\n');
function manifest(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  function walk(d) {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      assert.ok(!f.isSymbolicLink(), 'Linked input rejected');
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else {
        assert.notEqual(f.name.toLowerCase(), 'contact.jpg');
        out[rel(p)] = hash(p);
      }
    }
  }
  walk(dir);
  return out;
}
report.frontendSources = manifest(path.join(root, 'frontend/src'));
const protectedBefore = {};
for (const d of ['data', 'backend/target', 'frontend/dist'])
  protectedBefore[d] = manifest(path.join(root, d));
const splitWorkerManifest = () => {
  const all = manifest(path.join(root, 'worker/studio_worker'));
  const isCache = (p) => p.split('/').includes('__pycache__') || /\.py[co]$/.test(p);
  return {
    sources: Object.fromEntries(Object.entries(all).filter(([p]) => !isCache(p))),
    bytecode: Object.fromEntries(Object.entries(all).filter(([p]) => isCache(p))),
  };
};
const workerBefore = splitWorkerManifest();
report.workerSources = workerBefore.sources;
report.workerBytecodeBefore = workerBefore.bytecode;
const serviceHandles = [];
let generation = 0,
  browser,
  page,
  base,
  port;
const identities = [];
let serviceEnv;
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
  const r = spawnSync(python, ['-B', '-X', 'utf8', '-c', processCode], {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    input: JSON.stringify(input),
    timeout: 15000,
  });
  assert.equal(r.status, 0, 'Process identity check: ' + (r.stderr || r.error));
  return JSON.parse(r.stdout);
}
function remember() {
  const found = processes({
    op: 'remember',
    parent: process.pid,
    pids: serviceHandles
      .filter((x) => x.child.exitCode === null && x.child.signalCode === null)
      .map((x) => x.child.pid),
    known: identities,
  });
  for (const i of found)
    if (!identities.some((x) => x.pid === i.pid && x.created === i.created)) identities.push(i);
}
async function until(label, fn, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(180);
  }
  throw new Error('Timed out: ' + label);
}
async function read(route) {
  const response = await fetch(base + '/api/v1' + route, { signal: AbortSignal.timeout(10000) });
  const result = await response.json();
  assert.ok(response.ok && 'data' in result, route + ': ' + JSON.stringify(result));
  return result.data;
}
async function startService(role, command, args, cwd, env) {
  const fd = fs.openSync(path.join(run, `${role}-${generation}.log`), 'wx');
  const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ['ignore', fd, fd] });
  serviceHandles.push({ role, child, fd });
  child.on('error', (e) => {
    report.serviceError = String(e);
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  remember();
  report.lifecycle.push({ event: 'started', role, generation, pid: child.pid, at: new Date().toISOString() });
  write();
  return child;
}
async function start(withWorker = true) {
  assert.equal(hash(jar), pinned);
  assert.equal(hash(selected), report.build.selectorSha256);
  generation++;
  const temp = path.join(run, 'services-' + generation);
  fs.mkdirSync(temp);
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (
      /^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(k) ||
      ['JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS'].includes(k)
    )
      delete env[k];
  Object.assign(env, {
    STUDIO_DATA_DIR: data,
    STUDIO_WORKER_TOKEN: randomUUID() + randomUUID(),
    STUDIO_API_URL: base,
    STUDIO_WORKER_MEMORY_MB: '2048',
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    OMP_NUM_THREADS: '4',
    OPENBLAS_NUM_THREADS: '1',
  });
  serviceEnv = env;
  const child = await startService(
    'backend',
    'java',
    [
      '-Djava.awt.headless=true',
      '-XX:-UsePerfData',
      '-Djava.io.tmpdir=' + temp,
      '-Ddigitaltart.r78.runId=' + path.basename(run),
      '-jar',
      jar,
      '--server.address=127.0.0.1',
      '--server.port=' + port,
      '--studio.data-dir=' + data,
    ],
    root,
    env,
  );
  await until(
    'backend schema4',
    async () => {
      assert.equal(child.exitCode, null, 'Owned backend exited');
      try {
        return (await read('/system/health')).databaseVersion === 4;
      } catch (e) {
        if (e.cause?.code === 'ECONNREFUSED') return false;
        throw e;
      }
    },
    60000,
  );
  assert.deepEqual(processes({ op: 'owner', port }), [child.pid], 'Port is owned by this isolated backend');
  const nonce = (await read('/system/bootstrap')).nonce;
  if (withWorker)
    await startService(
      'worker',
      python,
      ['-B', '-X', 'utf8', '-m', 'studio_worker'],
      path.join(root, 'worker'),
      env,
    );
  if (withWorker)
    await until('CPU worker', async () => {
      const h = await read('/system/health');
      return h.workerOnline && h.workerConfigured;
    });
  remember();
  return nonce;
}
async function stop() {
  if (!serviceHandles.length) return;
  remember();
  const result = processes({ op: 'stop', known: identities });
  for (const x of serviceHandles) {
    await until('child exit', () => x.child.exitCode !== null || x.child.signalCode !== null, 10000);
    fs.closeSync(x.fd);
  }
  serviceHandles.length = 0;
  assert.deepEqual(processes({ op: 'owner', port }), [], 'Isolated listening port released');
  report.lifecycle.push({ event: 'stopped', generation, at: new Date().toISOString(), ...result });
  write();
}
async function check(name, fn) {
  const startedAt = new Date().toISOString();
  report.activeCheck = name;
  write();
  try {
    const result = await fn();
    report.checks.push({ name, passed: true, startedAt, at: new Date().toISOString(), result });
    console.log('passed: ' + name);
  } catch (e) {
    report.checks.push({
      name,
      passed: false,
      startedAt,
      at: new Date().toISOString(),
      error: e.stack || String(e),
    });
    throw e;
  } finally {
    delete report.activeCheck;
    write();
  }
}
async function screenshot(name) {
  await expect(page.locator('.canvas-badges .spin')).toHaveCount(0, { timeout: 90000 });
  const file = path.join(run, name + '.png');
  await page.screenshot({ path: file, animations: 'disabled' });
  report.screenshots.push({ file: rel(file), sha256: hash(file) });
  write();
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
const tasks = () => page.getByRole('dialog', { name: '任务中心', exact: true });
const exportPanel = (id) => tasks().locator(`.export-batch[data-batch-id="${id}"]`);
const exportItem = (id) => exportPanel(id).locator('.batch-item');
async function showTasks() {
  const home = page.getByRole('button', { name: '任务中心', exact: true });
  if (await home.count()) await home.click();
  else await page.locator('.status-bar').getByRole('button', { name: /^任务/ }).click();
  await expect(tasks()).toBeVisible();
}
async function closeTasks() {
  await tasks().getByRole('button', { name: '关闭对话框', exact: true }).click();
}
async function refresh() {
  await tasks().getByRole('button', { name: '刷新状态', exact: true }).click();
  await expect(tasks().getByRole('button', { name: '刷新状态', exact: true })).toBeEnabled();
}
let gateway,
  gatewayPort,
  activeGate,
  worker,
  workerNumber = 0;
const gates = [],
  sockets = new Set(),
  completions = [],
  completionResponses = [],
  workerRegistrations = [],
  workerClaims = [],
  heartbeats = [];
let registeredWorkerId;
function arm(mode) {
  assert.ok(['hold', 'drop-request', 'lose-receipt'].includes(mode));
  const ready = deferred(),
    release = deferred(),
    done = deferred();
  const gate = {
    mode,
    ready: ready.promise,
    release: release.resolve,
    done: done.promise,
    used: false,
    seen: ready.resolve,
    unblock: release.promise,
    finish: done.resolve,
  };
  gates.push(gate);
  activeGate = gate;
  return gate;
}
async function startGateway() {
  gateway = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.ok(req.url.startsWith('/internal/v1/'));
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      assert.ok(body.length < 2 * 1024 * 1024);
      let gate;
      if (req.url.endsWith('/heartbeat')) {
        const p = JSON.parse(body);
        heartbeats.push({
          jobId: req.url.split('/')[4],
          attemptId: p.attemptId,
          stage: p.stage,
          progress: p.progress,
          at: new Date().toISOString(),
        });
      }
      if (req.url.endsWith('/complete')) {
        const payload = JSON.parse(body);
        completions.push({
          path: req.url,
          attemptId: payload.attemptId,
          bodySha256: createHash('sha256').update(body).digest('hex'),
        });
        // A worker may retry the identical completion after a 1.5 s read timeout.
        // Hold that attempt too, even if the next job's fault is already armed.
        const held = gates.find((g) => g.mode === 'hold' && g.path === req.url &&
          g.payload?.attemptId === payload.attemptId);
        if (held) {
          assert.ok(held.body.equals(body));
          await held.unblock;
        } else if (activeGate && !activeGate.used && payload.outputs?.some((output) => output.role === 'EXPORT')) {
          gate = activeGate;
          gate.used = true;
          gate.path = req.url;
          gate.body = body;
          gate.payload = payload;
          gate.seen();
          if (gate.mode !== 'lose-receipt') await gate.unblock;
        }
      }
      if (gate?.mode === 'drop-request') {
        res.destroy();
        gate.finish();
        return;
      }
      const upstream = await fetch(base + req.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization },
        body,
        signal: AbortSignal.timeout(10000),
      });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (req.url === '/internal/v1/workers/register' && upstream.ok) {
        registeredWorkerId = JSON.parse(body).workerId;
        workerRegistrations.push({ workerId: registeredWorkerId, status: upstream.status });
      }
      if (req.url === '/internal/v1/jobs/claim' && upstream.ok) {
        workerClaims.push({
          workerId: JSON.parse(body).workerId,
          jobId: JSON.parse(bytes).data?.job?.id ?? null,
        });
      }
      if (req.url.endsWith('/complete'))
        completionResponses.push({
          path: req.url,
          attemptId: JSON.parse(body).attemptId,
          status: upstream.status,
          errorCode: JSON.parse(bytes).error?.code ?? null,
        });
      if (gate) {
        gate.response = { status: upstream.status, body: JSON.parse(bytes) };
      }
      if (gate?.mode === 'lose-receipt') res.destroy();
      else {
        res.writeHead(upstream.status, {
          'Content-Type': 'application/json',
          'Content-Length': bytes.length,
        });
        res.end(bytes);
      }
      gate?.finish();
    } catch (e) {
      report.gatewayError = String(e);
      res.destroy();
      activeGate?.finish();
    }
  });
  gateway.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    gateway.once('error', reject);
    gateway.listen(0, '127.0.0.1', resolve);
  });
  gatewayPort = gateway.address().port;
  report.gatewayPort = gatewayPort;
}
async function bootWorker() {
  workerNumber++;
  const registrationsBefore = workerRegistrations.length;
  worker = await startService(
    'worker-' + workerNumber,
    python,
    ['-B', '-X', 'utf8', '-m', 'studio_worker'],
    path.join(root, 'worker'),
    { ...serviceEnv, STUDIO_API_URL: 'http://127.0.0.1:' + gatewayPort },
  );
  await until('actual worker registration', () => workerRegistrations.length === registrationsBefore + 1);
  return worker;
}
async function crashWorker(reason = 'worker-crashed-before-publication') {
  remember();
  const identity = identities.find((i) => i.pid === worker.pid);
  assert.ok(identity, 'Owned worker identity recorded');
  const result = processes({ op: 'stop', known: [identity] });
  await until('crashed worker exit', () => worker.exitCode !== null || worker.signalCode !== null, 10000);
  report.lifecycle.push({ event: reason, pid: worker.pid, ...result, at: new Date().toISOString() });
  write();
  return result;
}
function ledger(photoId) {
  const code = `import sys,json,sqlite3,pathlib
r=json.load(sys.stdin)
c=sqlite3.connect(pathlib.Path(r['database']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
queries={'photos':('SELECT id,current_revision_id,import_state FROM photo_asset WHERE id=?',(r['photoId'],)), 'revisions':('SELECT id,seq,recipe_hash FROM edit_revision WHERE photo_id=? ORDER BY seq',(r['photoId'],)), 'attempts':('SELECT a.id,a.job_id,a.attempt_no,a.state,a.error_code FROM job_attempt a JOIN job j ON j.id=a.job_id WHERE j.photo_id=? ORDER BY a.started_at,a.attempt_no',(r['photoId'],)), 'artifacts':('SELECT a.id,a.job_id,a.attempt_id,a.role,b.sha256,b.storage_key FROM artifact a JOIN job j ON j.id=a.job_id JOIN file_blob b ON b.id=a.blob_id WHERE j.photo_id=? ORDER BY a.role,a.id',(r['photoId'],))}
print(json.dumps({k:[dict(x) for x in c.execute(sql,args)] for k,(sql,args) in queries.items()}))
c.close()`;
  const result = spawnSync(python, ['-B', '-X', 'utf8', '-c', code], {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    input: JSON.stringify({ database: path.join(data, 'app.db'), photoId }),
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
async function retry(id, jobId) {
  const waiting = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/api/v1/jobs/' + jobId + '/retry' && r.request().method() === 'POST',
  );
  await exportItem(id).getByRole('button', { name: '重试', exact: true }).click();
  const response = await waiting;
  assert.ok(response.ok());
  return (await response.json()).data;
}

async function image() {
  const img = page.locator('[data-testid="result-image-frame"] img').first();
  await expect(img).toBeVisible({ timeout: 90000 });
  await until('decoded image', () => img.evaluate((i) => i.complete && i.naturalWidth > 0));
  await expect(page.locator('.canvas-badges .spin')).toHaveCount(0, { timeout: 90000 });
}
async function done(id) {
  let job;
  await until(
    'finished job ' + id,
    async () => {
      job = await read('/jobs/' + id);
      assert.ok(!['FAILED', 'CANCELLED'].includes(job.state), JSON.stringify(job));
      return job.state === 'SUCCEEDED';
    },
    90000,
  );
  return job;
}
const exportArtifacts = (entry) => entry.artifacts.filter((a) => a.role === 'EXPORT');
const pngComparator = path.join(root, 'scripts/verify-r37-png-replay.py');
report.pngComparator = { file: rel(pngComparator), sha256: hash(pngComparator) };
function preserveStaged(output, name) {
  assert.equal(output.mime, 'image/png');
  const file = path.resolve(data, output.tempKey),
    relative = path.relative(data, file);
  assert.ok(
    relative && !relative.startsWith('..') && !path.isAbsolute(relative),
    'Staged output must stay inside isolated data',
  );
  let cursor = data;
  for (const part of relative.split(path.sep)) {
    cursor = path.join(cursor, part);
    assert.ok(!fs.lstatSync(cursor).isSymbolicLink(), 'Linked staged output rejected');
  }
  assert.equal(hash(file), output.sha256);
  assert.equal(fs.statSync(file).size, output.size);
  const copy = path.join(run, name + '.png');
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  assert.equal(hash(copy), output.sha256);
  return { file: rel(copy), sha256: hash(copy), bytes: output.size };
}
function comparePng(first, second) {
  for (const item of [first, second]) assert.equal(hash(path.join(root, item.file)), item.sha256);
  const result = spawnSync(
    python,
    ['-B', '-X', 'utf8', pngComparator, path.join(root, first.file), path.join(root, second.file)],
    { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const compared = JSON.parse(result.stdout);
  assert.equal(compared.passed, true);
  assert.equal(compared.changedPixels, 0);
  assert.deepEqual(compared.dimensions, sourceDimensions);
  assert.deepEqual(compared.fileSha256, [first.sha256, second.sha256]);
  return compared;
}
async function content(id, name) {
  const job = await done(id);
  const artifact = job.artifacts.find((a) => a.role === 'EXPORT');
  assert.ok(artifact);
  assert.equal(artifact.mime, 'image/png');
  const r = await fetch(base + '/api/v1/artifacts/' + artifact.id + '/content');
  assert.ok(r.ok);
  const bytes = Buffer.from(await r.arrayBuffer());
  const file = path.join(run, name + '.png');
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  assert.equal(hash(file), artifact.sha256);
  assert.equal(bytes.length, artifact.size);
  return { file: rel(file), sha256: hash(file), artifactId: artifact.id, bytes: bytes.length };
}
async function refusedArchive(id, code) {
  const response = await fetch(base + '/api/v1/export-batches/' + id + '/download');
  const body = await response.json();
  assert.equal(response.status, 409);
  assert.equal(body.error.code, code);
  return { status: response.status, code };
}
function downloadTempFiles() {
  const dir = path.join(data, 'tmp/batch-downloads');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}
async function api(route, method = 'GET', body, version, key = randomUUID()) {
  const response = await fetch(base + '/api/v1' + route, {
    method,
    headers: {
      ...(nonce ? { 'X-Studio-Nonce': nonce } : {}),
      ...(version === undefined ? {} : { 'If-Match': '"' + version + '"' }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const json = await response.json();
  assert.ok(response.ok, route + ': ' + response.status + ' ' + JSON.stringify(json));
  return json.data;
}
function py(code, args = [], timeout = 180000) {
  const result = spawnSync(python, ['-X', 'utf8', '-c', code, ...args], {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
  return JSON.parse(result.stdout);
}
async function exportSelected() {
  await page.locator('.filmstrip').getByRole('button', { name: '全选', exact: true }).click();
  await expect(page.locator('.filmstrip-info')).toContainText('已选 20 / 20');
  await page.locator('.export-button').click();
  await page.getByLabel('文件格式').selectOption('PNG');
  const waiting = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/export-batches') && r.request().method() === 'POST',
    { timeout: 180000 },
  );
  await page.getByRole('button', { name: '开始导出', exact: true }).click();
  const response = await waiting;
  assert.ok(response.ok(), await response.text());
  const batch = (await response.json()).data;
  assert.equal(batch.items.length, 20);
  return batch;
}
async function zip(batch, name, photos) {
  if (!(await tasks().isVisible())) await showTasks();
  const card = page.locator('[data-batch-id="' + batch.id + '"]');
  const link = card
    .getByRole('button', { name: /一键下载 ZIP/ })
    .or(card.getByRole('link', { name: /一键下载 ZIP/ }));
  await expect(link).toBeEnabled({ timeout: 60000 });
  const waiting = page.waitForEvent('download');
  await link.click();
  const download = await waiting;
  const file = path.join(runDir, name + '.zip');
  await download.saveAs(file);
  assert.equal(await download.failure(), null);
  const evidence = path.join(runDir, name + '-zip.json');
  fs.writeFileSync(evidence, JSON.stringify({ file, batch }));
  const verified = spawnSync(
    python,
    ['-X', 'utf8', path.join(root, 'scripts/verify-export-zip.py'), evidence],
    { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 180000 },
  );
  assert.equal(verified.status, 0, verified.stderr || String(verified.error));
  const dimensions = Object.fromEntries(photos.map((p) => [p.id, [p.width, p.height]]));
  const images = py(
    'import sys,json,zipfile\nfrom io import BytesIO\nfrom PIL import Image,ImageCms\ninfo=json.load(open(sys.argv[1],encoding="utf-8")); sizes=json.loads(sys.argv[2]); result=[]\nwith zipfile.ZipFile(info["file"]) as z:\n for item in info["batch"]["items"]:\n  if item["state"]!="SUCCEEDED": continue\n  with Image.open(BytesIO(z.read(item["outputName"]))) as im:\n   im.load(); assert im.format=="PNG"; assert list(im.size)==sizes[item["photoId"]]\n   profile=im.info.get("icc_profile"); assert profile; assert "srgb" in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(profile))).lower()\n   result.append(dict(photoId=item["photoId"],size=list(im.size)))\nprint(json.dumps(result))',
    [evidence, JSON.stringify(dimensions)],
  );
  const exceptions = py(
    'import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: print(json.dumps([i for i in json.loads(z.read("manifest.json"))["items"] if i["state"]!="SUCCEEDED"]))',
    [file],
  );
  assert.equal(images.length + exceptions.length, 20);
  await closeTasks();
  return { file: rel(file), sha256: hash(file), archive: JSON.parse(verified.stdout), images, exceptions };
}
async function importApi(project, files, key = randomUUID(), groupName = 'R78 workflow') {
  const form = new FormData();
  for (const file of files) form.append('files', new Blob([fs.readFileSync(file)]), path.basename(file));
  form.append('groupName', groupName);
  const response = await fetch(base + '/api/v1/projects/' + project + '/imports', {
    method: 'POST',
    headers: { 'X-Studio-Nonce': nonce, 'Idempotency-Key': key },
    body: form,
    signal: AbortSignal.timeout(90000),
  });
  const json = await response.json();
  assert.ok(response.ok, JSON.stringify(json));
  return json.data;
}
function inputFiles() {
  const h = readJson(history);
  assert.equal(h.status, 'passed');
  assert.equal(h.checks.length, 9);
  assert.equal(h.inputs.length, 20);
  report.inputCounts = h.inputCounts;
  report.inputs = h.inputs;
  return h.inputs.map(({ file, sha256 }) => {
    assert.ok(
      [
        'verification/r23-samples/nikon-d90.nef',
        'assets/samples/astronaut.png',
        'assets/samples/coffee.png',
      ].includes(file) ||
        /^\.run\/r35-workflow-1795856373591-89ebd636\/fixtures\/(derived-\d\d\.(jpg|png)|duplicate\/coffee.png)$/.test(
          file,
        ),
    );
    const input = path.join(root, file);
    assert.equal(hash(input), sha256, file);
    return input;
  });
}
const batchRead = (id) => read('/export-batches/' + id);
async function terminal(id, successes) {
  let current;
  await until(
    'batch ' + id,
    async () => {
      current = await batchRead(id);
      return current.items.every((i) => ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(i.state));
    },
    420000,
  );
  assert.equal(current.items.length, 20);
  assert.equal(new Set(current.items.map((i) => i.photoId)).size, 20);
  assert.equal(
    current.items.filter((i) => i.state === 'SUCCEEDED').length,
    successes,
    JSON.stringify(current.items.map((i) => [i.jobId, i.state])),
  );
  for (const i of current.items) {
    assert.equal(i.revisionId, photos.find((p) => p.id === i.photoId).currentRevisionId);
    assert.equal(exportArtifacts(i).length, Number(i.state === 'SUCCEEDED'));
  }
  return current;
}
function retained(previous, next, replacements) {
  for (const i of previous.items) {
    const result = next.items.find((j) => j.photoId === i.photoId);
    assert.equal(i.revisionId, result.revisionId);
    if (i.state === 'SUCCEEDED') assert.deepEqual(result, i);
    else {
      assert.notEqual(result.jobId, i.jobId);
      assert.equal(result.jobId, replacements[i.jobId]);
    }
  }
}
async function expectTasks(id) {
  if (!(await tasks().isVisible())) await showTasks();
  await refresh();
  await expect(exportItem(id)).toHaveCount(20);
}
async function action(batch, jobId, verb) {
  const index = batch.items.findIndex((i) => i.jobId === jobId);
  assert.ok(index >= 0);
  const row = exportItem(batch.id).nth(index);
  await expect(row.locator('.batch-output')).toHaveText(batch.items[index].outputName);
  const [result] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/jobs/' + jobId + '/' + verb) && r.request().method() === 'POST',
    ),
    row.getByRole('button', { name: verb === 'retry' ? '重试' : '取消任务', exact: true }).click(),
  ]);
  assert.ok(result.ok());
  return (await result.json()).data;
}
async function restart(...batches) {
  await page.goto('about:blank');
  await stop();
  assert.deepEqual(processes({ op: 'remember', pids: [], parent: process.pid }), []);
  nonce = await start(false);
  await bootWorker();
  await until('idle restarted worker', () =>
    workerClaims.some((c) => c.workerId === registeredWorkerId && c.jobId === null),
  );
  for (const batch of batches) assert.deepEqual(await batchRead(batch.id), batch);
  const saved = (await read('/projects/' + projectId + '/photos?limit=50')).items;
  assert.equal(saved.length, 20);
  for (const photo of photos)
    assert.equal(saved.find((p) => p.id === photo.id).currentRevisionId, photo.currentRevisionId);
  await page.goto(base + '/#/studio/' + projectId + '?photoId=' + photos[1].id);
  await image();
  await expectTasks(batches.at(-1).id);
}
try {
  assert.equal(hash(path.join(root, candidateReceipt)), '515c902a966a7c331cfe31398e55de90b6d78bffe02a61964bf07405ed3ea6ee');
  const choice = readJson(selected);
  assert.equal(choice.sha256, r77Hash);
  assert.equal(choice.databaseVersion, 4);
  assert.equal(choice.jar, `releases/r77-web/${r77Hash}/studio-backend-0.1.0.jar`);
  assert.equal(hash(path.join(root, choice.jar)), r77Hash);
  const build = readJson(path.join(root, candidateReceipt));
  assert.equal(build.status, 'passed');
  assert.equal(build.webJar.path, buildDir + '/build/studio-backend-0.1.0.jar');
  assert.equal(build.webJar.sha256, pinned);
  jar = path.join(root, build.webJar.path);
  assert.equal(hash(jar), pinned);
  report.build = {
    candidate: 'R78', sourceReceipt: candidateReceipt, jar: rel(jar), sha256: pinned,
    actualJarSha256: hash(jar), selectorSha256: hash(selected), defaultAtStart: choice,
  };
  report.dependencies = Object.fromEntries(
    [
      history,
      import.meta.filename,
      'scripts/verify-r35-workflow.mjs',
      'scripts/verify-r43-export-recovery.mjs',
      'scripts/verify-export-zip.py',
      candidateReceipt,
      'scripts/r71-batch-recheck.mjs',
    ].map((f) => [rel(path.resolve(root, f)), hash(path.resolve(root, f))]),
  );
  const files = inputFiles();
  write();
  const invalid = path.join(run, 'invalid.txt'),
    empty = path.join(run, 'empty.png'),
    broken = path.join(run, 'corrupt.nef');
  fs.writeFileSync(invalid, 'invalid');
  fs.writeFileSync(empty, '');
  fs.writeFileSync(broken, 'R35 intentionally invalid RAW\0');
  port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close((e) => (e ? reject(e) : resolve(p)));
    });
  });
  base = 'http://127.0.0.1:' + port;
  report.base = base;
  assert.deepEqual(processes({ op: 'remember', pids: [], parent: process.pid }), []);
  nonce = await start(false);
  await startGateway();
  await bootWorker();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  report.browser = { version: browser.version(), headless: true };
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => report.pageErrors.push(String(e)));
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
  );
  await check('B01 bad RAW isolated from valid import', async () => {
    const p = await api('/projects', 'POST', { name: 'R78 single and corrupt import' });
    const one = await importApi(p.id, [files[2]]);
    assert.equal(one.photoIds.length, 1);
    await done(one.ingestJobIds[0]);
    const good = await api('/photos/' + one.photoIds[0]);
    assert.equal(good.importState, 'READY');
    const bad = await importApi(p.id, [broken]);
    let failure;
    await until('bad RAW terminal', async () => {
      failure = await read('/jobs/' + bad.ingestJobIds[0]);
      return failure.state === 'FAILED';
    });
    assert.equal(failure.errorCode, 'RAW_DECODE_FAILED');
    const badPhoto = await api('/photos/' + bad.photoIds[0]);
    assert.equal(badPhoto.importState, 'FAILED');
    assert.ok(!badPhoto.previewArtifactId);
    report.expectedFailures.push({ photoId: badPhoto.id, jobId: failure.id, errorCode: failure.errorCode });
    return {
      singlePhoto: good.id,
      corruptPhoto: badPhoto.id,
      errorCode: failure.errorCode,
      channel: 'real API/worker',
    };
  });
  await check('B02 A01/A14 UI 非法、空文件、21图拒绝；20图含重复文件真实导入', async () => {
    await page.goto(base);
    await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await page.getByLabel('项目名称').fill('R78 batch recheck');
    const input = dialog.locator('input[type=file]');
    let importRequests = 0;
    const listener = (request) => {
      if (/\/projects\/[^/]+\/imports$/.test(new URL(request.url()).pathname) && request.method() === 'POST')
        importRequests++;
    };
    page.on('request', listener);
    for (const [inputFiles, message] of [
      [[invalid], '格式不支持'],
      [[empty], '文件为空'],
      [[...files, files[1]], '每次请选择 1–20 张'],
    ]) {
      await input.setInputFiles(inputFiles);
      await dialog.getByRole('button', { name: '导入照片', exact: true }).click();
      await expect(dialog).toContainText(message);
      assert.equal(importRequests, 0);
    }
    await input.setInputFiles(files);
    const waiting = page.waitForResponse(
      (r) => /\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: '导入照片', exact: true }).click();
    const response = await waiting;
    assert.ok(response.ok(), await response.text());
    const imported = (await response.json()).data;
    projectId = new URL(response.url()).pathname.match(/\/projects\/([^/]+)\/imports$/)[1];
    assert.equal(importRequests, 1);
    page.off('request', listener);
    assert.equal(imported.photoIds.length, 20);
    assert.equal(imported.ingestJobIds.length, 20);
    assert.deepEqual(imported.rejected, []);
    await expect(dialog.locator('.import-results p')).toHaveCount(20);
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    for (const id of imported.ingestJobIds) await done(id);
    photos = [];
    for (const id of imported.photoIds) photos.push(await api('/photos/' + id));
    for (const p of photos) {
      assert.equal(p.importState, 'READY');
      assert.ok(p.thumbnailArtifactId && p.previewArtifactId && p.currentRevisionId);
    }
    assert.equal(new Set(imported.photoIds).size, 20);
    assert.equal(new Set(imported.ingestJobIds).size, 20);
    await page.goto(base + '/#/studio/' + projectId + '?photoId=' + photos[1].id);
    await image();
    return { projectId, imported, ready: 20, invalidImportRequests: 0 };
  });
  let failed, repaired, cancelled, recovered, stable;
  await check('B03 A13 missing original, 19 PNGs and failure reason', async () => {
    const originals = path.join(data, 'originals');
    const candidates = Object.entries(manifest(originals)).filter(([, v]) => v === report.inputs[3].sha256);
    assert.equal(candidates.length, 1);
    const source = path.join(root, candidates[0][0]);
    const hidden = source + '.r78-fault';
    assert.ok(fs.realpathSync(source).startsWith(fs.realpathSync(originals) + path.sep));
    assert.ok(!fs.existsSync(hidden));
    fs.renameSync(source, hidden);
    try {
      const batch = await exportSelected();
      failed = await terminal(batch.id, 19);
    } finally {
      fs.renameSync(hidden, source);
    }
    assert.equal(hash(source), report.inputs[3].sha256);
    const item = failed.items.find((i) => i.state === 'FAILED');
    assert.equal(item.photoId, photos[3].id);
    const job = await read('/jobs/' + item.jobId);
    assert.equal(job.errorCode, 'INPUT_MISSING');
    await expectTasks(failed.id);
    await screenshot('missing');
    const partial = await zip(failed, 'partial-19', photos);
    assert.equal(partial.exceptions[0].errorCode, job.errorCode);
    assert.equal(partial.exceptions[0].photoId, item.photoId);
    return { batchId: failed.id, item, restoredSha256: hash(source), partial };
  });
  await check('B04 A13 retry failed item only', async () => {
    await expectTasks(failed.id);
    const old = failed.items.find((i) => i.state === 'FAILED');
    const replacement = await retry(failed.id, old.jobId);
    repaired = await terminal(failed.id, 20);
    retained(failed, repaired, { [old.jobId]: replacement.id });
    await refresh();
    return {
      oldId: old.jobId,
      newId: replacement.id,
      unchangedSuccesses: 19,
      archive: await zip(repaired, 'retry-20', photos),
    };
  });
  let batch, crashGate, running, queued, crashItem;
  await check('B05 A12 queued and running cancellations, late completion rejected', async () => {
    const gate = arm('hold');
    batch = await exportSelected();
    await expectTasks(batch.id);
    const early = await refusedArchive(batch.id, 'BATCH_NOT_READY');
    await until('completion held', () => gate.used);
    await gate.ready;
    running = batch.items.find((i) => gate.path.endsWith('/' + i.jobId + '/complete'));
    assert.ok(running);
    const active = await batchRead(batch.id);
    queued = active.items.findLast((i) => i.state === 'QUEUED');
    assert.ok(queued);
    assert.equal((await read('/jobs/' + running.jobId)).state, 'RUNNING');
    const q = await action(active, queued.jobId, 'cancel');
    assert.equal(q.state, 'CANCELLED');
    const r = await action(active, running.jobId, 'cancel');
    assert.equal(r.state, 'CANCEL_REQUESTED');
    crashGate = arm('drop-request');
    gate.release();
    await gate.done;
    assert.equal(gate.response.status, 409);
    assert.equal(gate.response.body.error.code, 'CANCEL_REQUESTED');
    await until('cancel confirmed', async () => (await read('/jobs/' + running.jobId)).state === 'CANCELLED');
    return {
      batchId: batch.id,
      early,
      queued: queued.jobId,
      running: running.jobId,
      queuedResponse: q.state,
      runningResponse: r.state,
      lateCompletion: gate.response.status,
      code: gate.response.body.error.code,
    };
  });
  await check('B06 A12 worker death before publish, lease expiry, stale completion', async () => {
    await until('next completion held', () => crashGate.used);
    await crashGate.ready;
    crashItem = batch.items.find((i) => crashGate.path.endsWith('/' + i.jobId + '/complete'));
    assert.ok(crashItem);
    const photo = photos.find((p) => p.id === crashItem.photoId);
    sourceDimensions = [photo.width, photo.height];
    const staged = preserveStaged(crashGate.payload.outputs[0], 'crash-staged');
    const crashed = await crashWorker();
    crashGate.release();
    await crashGate.done;
    const pending = await refusedArchive(batch.id, 'BATCH_NOT_READY');
    const started = Date.now();
    await bootWorker();
    await done(crashItem.jobId);
    const elapsedMs = Date.now() - started;
    const after = ledger(photo.id);
    const attempts = after.attempts.filter((a) => a.job_id === crashItem.jobId);
    assert.deepEqual(
      attempts.map((a) => a.state),
      ['EXPIRED', 'SUCCEEDED'],
    );
    assert.equal(attempts[0].error_code, 'LEASE_EXPIRED');
    assert.equal(attempts[0].id, crashGate.payload.attemptId);
    const published = exportArtifacts(after).filter((a) => a.job_id === crashItem.jobId);
    assert.equal(published.length, 1);
    assert.equal(published[0].attempt_id, attempts[1].id);
    const comparison = comparePng(staged, await content(crashItem.jobId, 'recovered'));
    const stale = await fetch(base + crashGate.path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + serviceEnv.STUDIO_WORKER_TOKEN,
      },
      body: crashGate.body,
    });
    const code = (await stale.json()).error.code;
    assert.equal(stale.status, 409);
    assert.equal(code, 'STALE_ATTEMPT');
    assert.deepEqual(ledger(photo.id), after);
    return { crashed, pending, elapsedMs, attempts, published, comparison, stale: stale.status, code };
  });
  await check('B07 18 PNGs and two cancellations, restart without replay', async () => {
    cancelled = await terminal(batch.id, 18);
    const ids = [queued.jobId, running.jobId].sort();
    assert.deepEqual(
      cancelled.items
        .filter((i) => i.state === 'CANCELLED')
        .map((i) => i.jobId)
        .sort(),
      ids,
    );
    for (const i of [queued, running]) {
      const log = ledger(i.photoId);
      assert.equal(exportArtifacts(log).filter((a) => a.job_id === i.jobId).length, 0);
      assert.deepEqual(
        log.attempts.filter((a) => a.job_id === i.jobId).map((a) => a.state),
        i === queued ? [] : ['CANCELLED'],
      );
    }
    await expectTasks(batch.id);
    await screenshot('cancelled');
    const archive = await zip(cancelled, 'cancelled-18', photos);
    assert.ok(archive.exceptions.every((i) => i.errorCode === 'CANCELLED'));
    await restart(repaired, cancelled);
    await expect(exportPanel(batch.id).getByRole('button', { name: '重试', exact: true })).toHaveCount(2);
    return { ids, archive, persistedPhotos: 20, batchesUnchanged: 2 };
  });
  await check('B08 retry only two cancelled jobs', async () => {
    const replacements = {};
    for (const i of [queued, running]) {
      const current = await batchRead(batch.id);
      await refresh();
      const next = await action(current, i.jobId, 'retry');
      replacements[i.jobId] = next.id;
      await done(next.id);
    }
    recovered = await terminal(batch.id, 20);
    retained(cancelled, recovered, replacements);
    await refresh();
    stable = await zip(recovered, 'recovered-20', photos);
    return { replacements, unchangedSuccesses: 18, stable };
  });
  await check('B09 restart and redownload identical ZIP', async () => {
    await restart(repaired, recovered);
    await screenshot('restarted');
    const restored = await zip(recovered, 'restarted-20', photos);
    assert.equal(restored.sha256, stable.sha256);
    for (const i of [queued, running]) assert.equal((await read('/jobs/' + i.jobId)).state, 'CANCELLED');
    await until('no ZIP temporaries', () => downloadTempFiles().length === 0);
    return { persistedPhotos: 20, batchesUnchanged: 2, identicalZip: true, restored };
  });
  assert.equal(report.checks.length, 9);
  assert.deepEqual(report.pageErrors, []);
  assert.equal(report.gatewayError, undefined);
  report.status = 'passed';
} catch (e) {
  report.status = 'failed';
  report.error = e.stack || String(e);
  for (const gate of gates) gate.release();
  if (page)
    try {
      await page.screenshot({ path: path.join(run, 'failure.png'), timeout: 5000 });
    } catch {}
  console.error(report.error);
} finally {
  for (const gate of gates) gate.release();
  try {
    if (browser) await browser.close();
  } catch (e) {
    report.status = 'failed';
    report.browserCleanupError = String(e);
  }
  try {
    await stop();
  } catch (e) {
    report.status = 'failed';
    report.cleanupError = String(e);
  }
  if (gateway)
    try {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => gateway.close(resolve));
      assert.deepEqual(processes({ op: 'owner', port: gatewayPort }), []);
      report.gatewayPortReleased = true;
    } catch (e) {
      report.status = 'failed';
      report.gatewayCleanupError = String(e);
    }
  report.identities = identities;
  report.completions = completions;
  report.completionResponses = completionResponses;
  report.workerRegistrations = workerRegistrations;
  report.workerClaims = workerClaims;
  report.heartbeats = heartbeats;
  report.protectedUnchanged = {};
  for (const [d, m] of Object.entries(protectedBefore)) {
    report.protectedUnchanged[d] = JSON.stringify(manifest(path.join(root, d))) === JSON.stringify(m);
    if (!report.protectedUnchanged[d]) report.status = 'failed';
  }
  const workerAfter = splitWorkerManifest();
  report.workerSourcesUnchanged =
    JSON.stringify(workerAfter.sources) === JSON.stringify(report.workerSources);
  report.workerBytecodeAfter = workerAfter.bytecode;
  report.workerBytecodeUnchanged =
    JSON.stringify(workerAfter.bytecode) === JSON.stringify(report.workerBytecodeBefore);
  if (!report.workerSourcesUnchanged || !report.workerBytecodeUnchanged) report.status = 'failed';
  report.frontendSourcesUnchanged =
    JSON.stringify(manifest(path.join(root, 'frontend/src'))) === JSON.stringify(report.frontendSources);
  if (!report.frontendSourcesUnchanged) report.status = 'failed';
  try {
    report.defaultUnchanged = hash(selected) === report.build.selectorSha256 &&
      hash(path.join(root, report.build.defaultAtStart.jar)) === r77Hash;
    report.candidateUnchanged = hash(jar) === pinned &&
      hash(path.join(root, candidateReceipt)) === report.dependencies[candidateReceipt];
    assert.ok(report.candidateUnchanged);
    inputFiles();
    report.inputsUnchanged = true;
    if (!report.defaultUnchanged) report.status = 'failed';
  } catch (e) {
    report.status = 'failed';
    report.integrityError = String(e);
  }
  report.finishedAt = new Date().toISOString();
  write();
  console.log(
    JSON.stringify({
      report: rel(path.join(run, 'report.json')),
      status: report.status,
      checks: report.checks.length,
      passed: report.checks.filter((c) => c.passed).length,
    }),
  );
}
process.exitCode = report.status === 'passed' ? 0 : 1;


