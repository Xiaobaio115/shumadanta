import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Run from studio-app with a successful isolated full-web build report.
assert.equal(process.argv.length, 3, 'Expected the isolated build report');
const rel = (p) => path.relative(root, p).replaceAll('\\', '/');
const hash = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function local(p) {
  const resolved = path.resolve(root, p),
    relative = path.relative(root, resolved);
  assert.ok(
    relative && !relative.startsWith('..') && !path.isAbsolute(relative),
    'Path must be inside project: ' + p,
  );
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (fs.existsSync(current))
      assert.ok(!fs.lstatSync(current).isSymbolicLink(), 'Linked path rejected: ' + current);
  }
  return resolved;
}

const buildFile = local(process.argv[2]);
assert.match(rel(buildFile), /^\.run\/r43-reliability-[0-9a-f-]{36}\/report\.json$/);
const buildDir = rel(path.dirname(buildFile));
const buildHash = hash(buildFile);
const build = JSON.parse(fs.readFileSync(buildFile, 'utf8'));
const pinned = build.webJar.sha256;
assert.match(pinned, /^[0-9a-f]{64}$/);
assert.equal(build.runDir, buildDir);
assert.equal(build.status, 'passed');
assert.equal(build.exitStatus, 0);
assert.ok(build.totals.tests > 0);
for (const counter of ['failures', 'errors', 'skipped']) assert.equal(build.totals[counter], 0);
assert.equal(build.webJar.path, buildDir + '/build/studio-backend-0.1.0.jar');
assert.equal(build.webJar.sha256, pinned);
const jar = local(build.webJar.path);
assert.equal(hash(jar), pinned);
// Read-only preservation witnesses. Only the candidate above can be started.
const pointer = local('releases/current-web-build.json');
const witnesses = [
  JSON.parse(fs.readFileSync(pointer,'utf8')).jar,
  'verification/R66-EVIDENCE.json',
  'verification/r66-easy/candidate/verify-r66-easy-ui.mjs',
  'verification/r66-easy/candidate/evidence.json',
];
const previousFiles = () => Object.fromEntries(witnesses.map((p) => [p, hash(local(p))]));
const run = local('.run/r67-easy-candidate-' + randomUUID());
fs.mkdirSync(run);
console.log(rel(run));
const data = path.join(run, 'data');
fs.mkdirSync(data);
Object.assign(process.env, { TEMP: run, TMP: run, TMPDIR: run, PYTHONDONTWRITEBYTECODE: '1' });
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const require = createRequire(path.join(root, 'frontend/package.json'));
const browserChildren = [],
  originalSpawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  const child = originalSpawn.call(this, command, args, { ...options, windowsHide: true });
  browserChildren.push(child);
  return child;
};
const { chromium, expect } = require('@playwright/test');

const REQUIRED_CHECKS = [
  'frozen-inputs',
  'actual-worker-import',
  'M2-04',
  'M2-06',
  'M2-07',
  'same-jar-restart-replay',
  'cleanup-and-preservation',
];
const report = {
  schemaVersion: 1,
  requiredChecks: REQUIRED_CHECKS,
  status: 'running',
  startedAt: new Date().toISOString(),
  runDir: rel(run),

  scope: 'Isolated candidate web JAR, creative mode, one licensed JPEG and three cumulative saved edits.',
  limits: [
    'Headless workflow only. No human usability or aesthetic acceptance.',
    'One radial blur, one STAR, one local rule preset. No font, concurrency or fault injection tests.',
  ],
  isolation: { data: rel(data), headless: true, windowsHide: true, noRecursiveRunDiscovery: true },

  build: { report: rel(buildFile), sha256: buildHash, jar: rel(jar), jarSha256: pinned },
  preservation: { pointer: rel(pointer), pointerSha256: hash(pointer), previousFiles: previousFiles() },
  runner: { file: rel(import.meta.filename), sha256: hash(import.meta.filename) },
  checks: [],
  lifecycle: [],
  records: [],
  screenshots: [],
  pageErrors: [],
  network: [],
  cases: [],
  capabilities: [],
};
const write = () => fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2) + '\n');
function sameManifest(actual, expected) {
  assert.deepEqual(actual, expected);
  return true;
}
function manifest(dir, accept = () => true) {
  const absolute = local(dir);
  assert.ok(!rel(absolute).startsWith('.run/'), 'Never recursively enumerate .run');
  const out = {};
  if (!fs.existsSync(absolute)) return out;
  function walk(d) {
    for (const f of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      assert.ok(!f.isSymbolicLink(), 'Linked input rejected');
      const p = path.join(d, f.name);
      if (f.isDirectory()) {
        assert.notEqual(f.name, '.run', 'No recursive .run discovery');
        walk(p);
      } else if (accept(rel(p))) out[rel(p)] = hash(p);
    }
  }
  walk(absolute);
  return out;
}
const bytecode = (p) => p.includes('/__pycache__/') || p.endsWith('.pyc');
const serviceHandles = [];
let generation = 0,
  browser,
  page,
  base,
  port;
const identities = [];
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
async function start() {
  assert.equal(hash(jar), report.build.jarSha256, 'Same candidate JAR at every start');
  assert.deepEqual(
    manifest('worker/studio_worker', (p) => !bytecode(p)),
    report.workerSources,
    'Same worker at every start',
  );
  for (const [n, h] of Object.entries(report.modelHashes))
    assert.equal(hash(path.join(root, 'worker/models', n)), h, 'Same model at every start');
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
  const child = await startService(
    'backend',
    'java',
    [
      '-XX:-UsePerfData',
      '-Djava.awt.headless=true',
      '-Djava.io.tmpdir=' + temp,
      '-Ddigitaltart.r67.runId=' + path.basename(run),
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
  const beforeWorker = await read('/system/capabilities');
  await startService(
    'worker',
    python,
    ['-B', '-X', 'utf8', '-m', 'studio_worker'],
    path.join(root, 'worker'),
    env,
  );
  await until('CPU worker', async () => {
    const h = await read('/system/health');
    return h.workerOnline && h.workerConfigured;
  });
  remember();
  const ready = await read('/system/capabilities');
  report.capabilities.push({
    generation,
    beforeWorker,
    afterActualWorker: ready,
    identities: structuredClone(identities),
  });
  report.lifecycle.push({
    event: 'ready',
    generation,
    jarSha256: hash(jar),
    port,
    backendPid: child.pid,
    workerOnline: true,
    workerConfigured: true,
    at: new Date().toISOString(),
  });
  write();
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
  try {
    const result = await fn();
    report.checks.push({ name, passed: true, at: new Date().toISOString(), result });
    write();
    console.log('passed: ' + name);
  } catch (e) {
    report.checks.push({ name, passed: false, at: new Date().toISOString(), error: String(e) });
    write();
    throw e;
  }
}
async function screenshot(name) {
  const file = path.join(run, 'ui-' + name + '.png');
  await page.screenshot({ path: file });
  report.screenshots.push({ file: rel(file), sha256: hash(file) });
  write();
}
async function preflight() {
  await check('frozen-inputs', async () => {
    report.workerSources = manifest('worker/studio_worker', (p) => !bytecode(p));
    report.workerBytecodeBefore = manifest('worker/studio_worker', bytecode);
    report.workerRuntime = {
      python: rel(python),
      pythonSha256: hash(python),
      cwd: 'worker',
      module: 'studio_worker',
      bytecodeDisabled: true,
    };
    report.modelHashes = Object.fromEntries(
      Object.entries(manifest('worker/models')).map(([p, h]) => [p.slice('worker/models/'.length), h]),
    );
    const manifestFile = local('verification/r25-samples/manifest.json'),
      sourceManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const sample = sourceManifest.samples.find(
      (s) => s.filename === 'closed-eyes-hat.jpg' && s.status === 'downloaded',
    );
    assert.ok(sample);
    assert.equal(hash(local(sample.localPath)), sample.sha256);
    report.sources = [
      {
        file: sample.localPath,
        sha256: sample.sha256,
        license: sample.license,
        author: sample.author,
        sourceUrl: sample.pageUrl,
        manifest: rel(manifestFile),
        manifestSha256: hash(manifestFile),
      },
    ];
    const modelNames = Object.keys(report.modelHashes);
    assert.ok(modelNames.length > 0);

    assert.equal(sample.sha256, '75f858866d81aafa81bc60b41a21d6e68e021a67fa81792dc321e9953f9732ae');
    return {
      jarSha256: hash(jar),
      workerFiles: Object.keys(report.workerSources).length,
      inputSha256: sample.sha256,
    };
  });
}
let photo,
  projectId,
  nonce,
  phase = 'setup';
const frame = () => page.locator('[data-testid="result-image-frame"] img').first();
const draft = () =>
  page.evaluate((id) => JSON.parse(localStorage.getItem('tart:draft:' + id) || 'null'), photo.id);
const formal = () => read('/photos/' + photo.id);
async function loaded() {
  await expect(frame()).toBeVisible({ timeout: 120000 });
  await expect
    .poll(() => frame().evaluate((i) => i.complete && i.naturalWidth > 0), { timeout: 120000 })
    .toBe(true);
}
async function terminal(id) {
  return until(
    'Worker job ' + id,
    async () => {
      const j = await read('/jobs/' + id);
      assert.ok(!['FAILED', 'CANCELLED'].includes(j.state), JSON.stringify(j));
      return j.state === 'SUCCEEDED' && j;
    },
    180000,
  );
}
async function api(route, body) {
  const response = await fetch(base + '/api/v1' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Nonce': nonce, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result.data;
}
function py(code, input) {
  const r = spawnSync(python, ['-B', '-X', 'utf8', '-c', code], {
    cwd: run,
    windowsHide: true,
    encoding: 'utf8',
    input: JSON.stringify(input),
    timeout: 20000,
  });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return JSON.parse(r.stdout);
}
function attempts(jobId) {
  const result = py(
    `import sys,json,sqlite3,pathlib
q=json.load(sys.stdin)
c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
print(json.dumps([dict(r) for r in c.execute('SELECT job_id,worker_id,state,attempt_no,started_at,finished_at FROM job_attempt WHERE job_id=?',(q['id'],))]))`,
    { db: path.join(data, 'app.db'), id: jobId },
  );
  assert.ok(
    result.some((x) => x.state === 'SUCCEEDED' && x.worker_id.startsWith('cpu-')),
    'Actual CPU attempt required',
  );
  return result;
}
async function capture(job, label, role = 'PREVIEW') {
  assert.equal(job.state, 'SUCCEEDED');
  assert.equal(job.photoId, photo.id);
  assert.deepEqual(job.request.recipe.source, report.initialRecipe.source);
  const artifact = job.artifacts.find((a) => a.role === role);
  assert.ok(artifact);
  const response = await fetch(base + '/api/v1/artifacts/' + artifact.id + '/content', {
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  const file = path.join(run, label + (artifact.mime === 'image/png' ? '.png' : '.jpg'));
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()), { flag: 'wx' });
  assert.equal(hash(file), artifact.sha256);
  const record = {
    file: rel(file),
    sha256: hash(file),
    artifact,
    jobId: job.id,
    photoId: job.photoId,
    revisionId: job.revisionId,
    request: job.request,
    attempts: attempts(job.id),
    generation,
  };
  report.records.push(record);
  write();
  return record;
}
function pixels(left, right) {
  const result = py(
    `import sys,json,hashlib
import numpy as np
from PIL import Image
paths=json.load(sys.stdin);images=[Image.open(p) for p in paths];arrays=[np.asarray(i.convert('RGBA')) for i in images]
a,b=arrays;assert a.shape==b.shape
icc=[i.info.get('icc_profile',b'') for i in images];diff=np.abs(a.astype('int16')-b.astype('int16'))
print(json.dumps({'decoder':'Pillow RGBA, no resize or tolerance','sizes':[list(i.size) for i in images],'pixelSha256':[hashlib.sha256(x.tobytes()).hexdigest() for x in arrays],'pixelsEqual':bool(np.array_equal(a,b)),'differentPixels':int(np.any(diff!=0,axis=2).sum()),'differentChannels':int((diff!=0).sum()),'maximumChannelDifference':int(diff.max()),'alphaEqual':bool(np.array_equal(a[:,:,3],b[:,:,3])),'alphaExtrema':[[int(x[:,:,3].min()),int(x[:,:,3].max())] for x in arrays],'icc':{'sha256':[hashlib.sha256(x).hexdigest() for x in icc],'lengths':[len(x) for x in icc],'differentByteOffsets':[i for i,(x,y) in enumerate(zip(*icc)) if x!=y],'equalExceptCreationDate':len(icc[0])==len(icc[1]) and icc[0][:24]+icc[0][36:]==icc[1][:24]+icc[1][36:]}}))`,
    [local(left.file), local(right.file)],
  );
  return {
    candidateFile: left.file,
    appliedFile: right.file,
    fileSha256: [left.sha256, right.sha256],
    fileBytesEqual: left.sha256 === right.sha256,
    ...result,
  };
}
function equalPixels(a, b) {
  const result = pixels(a, b);
  assert.equal(result.pixelsEqual, true, 'Decoded RGBA must be identical');
  assert.equal(result.differentChannels, 0);
  return result;
}
function differentPixels(a, b) {
  const result = pixels(a, b);
  assert.ok(
    result.differentPixels > 0 && result.maximumChannelDifference > 0,
    'Real operator pixel effect required',
  );
  assert.equal(result.alphaEqual, true, 'Alpha must be preserved');
  return result;
}
async function changed(label, action, expected) {
  const previous = await formal();
  const pending = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      new URL(r.url()).pathname === '/api/v1/photos/' + photo.id + '/draft-previews' &&
      expected(r.request().postDataJSON().recipe),
    { timeout: 30000 },
  );
  pending.catch(() => {});
  await action();
  const response = await pending;
  assert.equal(response.status(), 202);
  const ticket = (await response.json()).data,
    request = response.request().postDataJSON();
  assert.equal(request.basisRevisionId, previous.currentRevisionId);
  assert.equal(response.request().headers()['if-match'], JSON.stringify(String(previous.version)));
  const job = await terminal(ticket.jobId);
  assert.equal(ticket.previewQuality, 'EXACT');
  assert.equal(job.request.previewQuality, 'EXACT');
  assert.equal(job.request.renderKey, ticket.renderKey);
  assert.equal(job.request.draftHash, ticket.draftHash);
  assert.equal(job.revisionId, ticket.revisionId);
  assert.equal(job.request.basisRevisionId, ticket.revisionId);
  assert.deepEqual(job.request.recipe, request.recipe);
  assert.deepEqual(request.recipe.source, report.initialRecipe.source);
  const stored = await until('live draft persisted', async () => {
    const d = await draft();
    return d?.draftHash === ticket.draftHash && d;
  });
  assert.deepEqual(stored.recipe, request.recipe);
  const artifact = await capture(job, label);
  if (await button(tray(), '查看处理结果').isVisible()) await button(tray(), '查看处理结果').click();
  await until('canvas displays bound artifact', async () =>
    String(await frame().getAttribute('src')).includes(artifact.artifact.id),
  );
  await loaded();
  const after = await formal();
  assert.equal(after.currentRevisionId, previous.currentRevisionId);
  assert.equal(after.version, previous.version);
  return { label, ticket, request, artifact, draft: stored, formalUnchanged: true };
}
async function save(label, recipe) {
  const before = await formal(),
    revisions = await read('/photos/' + photo.id + '/revisions');
  const pending = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/photos/' + photo.id + '/revisions',
  );
  pending.catch(() => {});
  await page.getByRole('button', { name: '保存版本', exact: true }).click();
  const response = await pending;
  assert.ok(response.ok());
  const after = await formal();
  assert.equal(after.version, before.version + 1);
  assert.equal((await read('/photos/' + photo.id + '/revisions')).items.length, revisions.items.length + 1);
  assert.deepEqual(after.currentRevision.recipe, recipe);
  await until('saved draft cleared', async () => (await draft()) === null);
  return { label, before, after };
}
async function exportUi(label, revision) {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  const d = page.getByRole('dialog', { name: '导出照片', exact: true });
  await d.getByLabel('文件格式').selectOption('PNG');
  const pending = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/export-batches',
  );
  pending.catch(() => {});
  await d.getByRole('button', { name: '开始导出', exact: true }).click();
  const response = await pending;
  assert.ok(response.ok());
  const batch = (await response.json()).data;
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].revisionId, revision.id);
  const job = await terminal(batch.items[0].jobId);
  assert.equal(job.revisionId, revision.id);
  assert.deepEqual(job.request.recipe, revision.recipe);
  const artifact = await capture(job, label, 'EXPORT');
  const tasks = page.getByRole('dialog', { name: '任务中心', exact: true });
  await expect(tasks).toBeVisible();
  await tasks.getByRole('button', { name: '关闭对话框', exact: true }).click();
  await expect(tasks).toBeHidden();
  return artifact;
}
async function replay(label, revision, kind) {
  const request =
    kind === 'PREVIEW'
      ? { revisionId: revision.id, maxEdge: 1600, previewQuality: 'EXACT' }
      : {
          projectId,
          items: [{ photoId: photo.id, revisionId: revision.id }],
          options: { format: 'PNG', quality: 95 },
        };
  const response = await api(
    kind === 'PREVIEW' ? '/photos/' + photo.id + '/previews' : '/export-batches',
    request,
  );
  const job = await terminal(kind === 'PREVIEW' ? response.jobId : response.items[0].jobId);
  assert.equal(job.revisionId, revision.id);
  assert.deepEqual(job.request.recipe, revision.recipe);
  if (kind === 'PREVIEW') assert.equal(job.request.previewQuality, 'EXACT');
  return capture(job, label, kind);
}
function originalBlob() {
  const blob = py(
    `import sys,json,sqlite3,pathlib
q=json.load(sys.stdin);c=sqlite3.connect(pathlib.Path(q['db']).as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
print(json.dumps(dict(c.execute('SELECT b.storage_key,b.sha256,b.byte_size FROM photo_asset p JOIN file_blob b ON b.id=p.original_blob_id WHERE p.id=?',(q['id'],)).fetchone())))`,
    { db: path.join(data, 'app.db'), id: photo.id },
  );
  const file = local(path.join(data, blob.storage_key));
  assert.ok(file.startsWith(data + path.sep));
  assert.equal(hash(file), report.sources[0].sha256);
  assert.equal(blob.sha256, report.sources[0].sha256);
  assert.equal(fs.statSync(file).size, blob.byte_size);
  return { ...blob, file: rel(file) };
}
function formalIdentity(value) {
  const copy = structuredClone(value);
  delete copy.previewArtifactId;
  delete copy.previewQuality;
  return copy;
}

const tray = () => page.locator('.creative-tray');
const panel = () => page.locator('.assistant-panel');
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const revisions = async () => (await read('/photos/' + photo.id + '/revisions')).items;
async function canvas(label) {
  await expect(page.locator('.canvas-badges .spin')).toHaveCount(0, { timeout: 120000 });
  await loaded();
  const url = new URL(await frame().getAttribute('src'), base);
  assert.equal(url.origin, base);
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  assert.ok(response.ok);
  const file = path.join(run, label + (response.headers.get('content-type')?.includes('png') ? '.png' : '.jpg'));
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()), { flag: 'wx' });
  return { file: rel(file), sha256: hash(file), path: url.pathname };
}
async function clean(before) {
  assert.equal(await draft(), null);
  assert.deepEqual(formalIdentity(await formal()), formalIdentity(before));
  assert.equal((await revisions()).length, before.currentRevision.seq + 1);
}
async function assistantCandidate(item, before) {
  await button(page.locator('.app-header'), 'AI 助手').click();
  await panel().getByTestId('assistant-plan').selectOption('WARM_PORTRAIT');
  const wait = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      new URL(r.url()).pathname === '/api/v1/photos/' + photo.id + '/draft-previews',
  );
  wait.catch(() => {});
  await panel().getByTestId('assistant-generate').click();
  const response = await wait;
  assert.equal(response.status(), 202);
  const ticket = (await response.json()).data,
    request = response.request().postDataJSON();
  assert.equal(request.basisRevisionId, before.currentRevisionId);
  assert.equal(response.request().headers()['if-match'], JSON.stringify(String(before.version)));
  const job = await terminal(ticket.jobId);
  assert.equal(ticket.previewQuality, 'EXACT');
  assert.equal(job.request.previewQuality, 'EXACT');
  assert.equal(job.revisionId, before.currentRevisionId);
  assert.equal(job.request.draftHash, ticket.draftHash);
  assert.equal(job.request.renderKey, ticket.renderKey);
  assert.deepEqual(job.request.recipe, request.recipe);
  const artifact = await capture(job, 'assistant-candidate');
  await expect(panel().getByTestId('assistant-apply')).toBeEnabled({ timeout: 90000 });
  const preview = panel().getByTestId('assistant-preview');
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
  assert.ok((await preview.getAttribute('src')).includes(artifact.artifact.id));
  await clean(before);
  assert.equal((await frame().getAttribute('src')).includes(artifact.artifact.id), false);
  item.unconfirmedCanvas = await canvas('assistant-unconfirmed');
  item.unconfirmedPixels = equalPixels(item.baseline, item.unconfirmedCanvas);
  item.candidate = { plan: 'WARM_PORTRAIT', ticket, request, artifact, cleanBeforeConfirm: true };
  await screenshot('assistant-before-confirm');
}
function verifyDelta(tool, prior, recipe) {
  const expected = structuredClone(prior);
  if (tool === 'blur') {
    const id = recipe.localAdjustments[0].id;
    assert.ok(id);
    expected.localAdjustments.push({
      id,
      version: 1,
      enabled: true,
      kind: 'LOCAL_BLUR',
      params: { amount: 0.5, radius: 0.008 },
      mask: { kind: 'RADIAL', x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75, feather: 0.5, inverted: false },
    });
  } else if (tool === 'sticker') {
    const id = recipe.overlays[0].id;
    assert.ok(id);
    expected.overlays.push({
      id,
      version: 1,
      kind: 'STICKER',
      enabled: true,
      shape: 'STAR',
      color: '#FFFFFF',
      x: 0.5,
      y: 0.5,
      rotation: 0,
      size: 0.3,
      opacity: 1,
    });
  } else {
    expected.detail.denoise = 0.18;
    Object.assign(expected.colorNodes[0].params, {
      contrast: -0.06,
      exposureEv: 0.15,
      saturation: 0.06,
      temperatureOffset: 0.16,
    });
  }
  assert.deepEqual(recipe, expected);
  assert.notDeepEqual(recipe, prior);
}
async function exercise(id, tool, previous) {
  phase = id;
  const assistant = tool === 'assistant',
    scope = assistant ? panel() : tray();
  const item = { id, tool };
  report.cases.push(item);
  const before = await formal();
  assert.equal(before.currentRevisionId, previous.revisionId);
  await clean(before);
  await page.getByTestId('preview-quality').selectOption('EXACT');
  await expect(page.getByTestId('preview-quality')).toHaveValue('EXACT');
  item.baseline = await canvas(tool + '-before');
  if (assistant) await assistantCandidate(item, before);
  else {
    await page.locator('.creative-category-row [data-tool="' + tool + '"]').click();
    if (tool === 'blur') await expect(tray().getByTestId('creative-local-kind')).toHaveValue('LOCAL_BLUR');
  }
  const control = { blur: 'creative-add-RADIAL', sticker: 'overlay-add-STAR', assistant: 'assistant-apply' }[tool];
  const startIndex = report.network.length;
  item.edit = await changed(
    tool + '-edit',
    () => scope.getByTestId(control).click(),
    () => true,
  );
  let recipe = item.edit.request.recipe;
  verifyDelta(tool, before.currentRevision.recipe, recipe);
  if (assistant) {
    assert.ok(
      report.network.slice(startIndex).some((e) => e.method === 'GET' && e.path === '/api/v1/photos/' + photo.id),
    );
    assert.deepEqual(recipe, item.candidate.request.recipe);
    assert.equal(item.edit.ticket.draftHash, item.candidate.ticket.draftHash);
    await expect(panel().getByTestId('assistant-apply')).toBeDisabled();
    item.confirmPixels = equalPixels(item.candidate.artifact, item.edit.artifact);
  }
  await screenshot(tool + '-edit');
  const undo = button(scope, '撤销草稿操作'),
    redo = button(scope, '重做草稿操作');
  await undo.click();
  await until('undo clears draft', async () => (await draft()) === null);
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await until(
    'undo replaces edit',
    async () => !(await frame().getAttribute('src'))?.includes(item.edit.artifact.artifact.id),
  );
  item.undone = await canvas(tool + '-undo');
  await clean(before);
  item.undoPixels = equalPixels(item.baseline, item.undone);
  await screenshot(tool + '-undo');
  item.redo = await changed(
    tool + '-redo',
    () => redo.click(),
    () => true,
  );
  assert.deepEqual(item.redo.request.recipe, recipe);
  assert.equal(item.redo.ticket.draftHash, item.edit.ticket.draftHash);
  item.redoPixels = equalPixels(item.edit.artifact, item.redo.artifact);
  await expect(redo).toBeDisabled();
  if (!assistant) {
    const blur = tool === 'blur',
      field = blur ? 'blur-amount' : 'overlay-rotation',
      value = blur ? 0.85 : 27;
    const expected = structuredClone(recipe);
    if (blur) expected.localAdjustments[0].params.amount = value;
    else expected.overlays[0].rotation = value;
    // Reselect if the undo of layer insertion cleared the selection.
    if (!(await tray().getByTestId(field).isVisible())) await tray().locator('.mask-list button').first().click();
    item.adjust = await changed(
      tool + '-adjust',
      () => tray().getByTestId(field).fill(String(value)),
      () => true,
    );
    assert.deepEqual(item.adjust.request.recipe, expected);
    item.adjustEffect = differentPixels(item.redo.artifact, item.adjust.artifact);
    item.adjustUndo = await changed(
      tool + '-adjust-undo',
      () => undo.click(),
      () => true,
    );
    assert.deepEqual(item.adjustUndo.request.recipe, recipe);
    item.adjustUndoPixels = equalPixels(item.redo.artifact, item.adjustUndo.artifact);
    item.adjustRedo = await changed(
      tool + '-adjust-redo',
      () => redo.click(),
      () => true,
    );
    assert.deepEqual(item.adjustRedo.request.recipe, expected);
    item.adjustRedoPixels = equalPixels(item.adjust.artifact, item.adjustRedo.artifact);
    await screenshot(tool + '-adjusted');
    recipe = expected;
  }
  if (assistant) await button(page.getByRole('dialog', { name: 'AI 助手', exact: true }), '关闭对话框').click();
  else await button(tray(), '收起工具参数').click();
  item.saved = await save(tool, recipe);
  const revision = item.saved.after.currentRevision;
  assert.equal(revision.seq, before.currentRevision.seq + 1);
  item.export = await exportUi(tool + '-saved', revision);
  assert.equal(item.export.artifact.mime, 'image/png');
  item.effect = differentPixels(previous, item.export);
  assert.deepEqual(item.effect.sizes, [
    [1000, 667],
    [1000, 667],
  ]);
  await screenshot(tool + '-saved');
  return {
    tool,
    revision: revision.id,
    seq: revision.seq,
    undoPixelsEqual: item.undoPixels.pixelsEqual,
    redoPixelsEqual: item.redoPixels.pixelsEqual,
    differentPixels: item.effect.differentPixels,
  };
}

try {
  await preflight();
  port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const p = server.address().port;
      server.close((e) => (e ? reject(e) : resolve(p)));
    });
  });
  base = 'http://127.0.0.1:' + port;
  report.base = base;
  nonce = await start();
  const firstNonce = nonce;
  browser = await chromium.launch({ channel: 'msedge', headless: true, timeout: 30000 });
  report.browser = { version: browser.version(), channel: 'msedge', headless: true, windowsHide: true };
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(25000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', (e) => report.pageErrors.push(String(e)));
  page.on('request', (request) => {
    const u = new URL(request.url());
    if (u.origin === base && u.pathname.startsWith('/api/v1/'))
      report.network.push({
        phase,
        method: request.method(),
        path: u.pathname,
        event: ['GET', 'HEAD'].includes(request.method()) ? 'read' : 'mutation',
        at: new Date().toISOString(),
      });
  });
  await check('actual-worker-import', async () => {
    await page.goto(base + '/');
    await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('项目名称', { exact: true }).fill('轻松创作实测');
    await dialog.locator('input[type="file"]').setInputFiles(local(report.sources[0].file));
    const pending = page.waitForResponse(
      (r) =>
        /^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
    );
    pending.catch(() => {});
    await dialog.getByRole('button', { name: '导入照片', exact: true }).click();
    const response = await pending;
    assert.ok(response.ok());
    const imported = (await response.json()).data;
    assert.deepEqual(imported.rejected, []);
    assert.equal(imported.photoIds.length, 1);
    projectId = new URL(response.url()).pathname.split('/')[4];
    for (const id of imported.ingestJobIds) await terminal(id);
    const photos = (await read('/projects/' + projectId + '/photos')).items;
    assert.equal(photos.length, 1);
    photo = photos[0];
    assert.equal(photo.id, imported.photoIds[0]);
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.goto(base + '/#/creative/' + projectId + '?photoId=' + photo.id);
    await loaded();
    report.initialRecipe = (await formal()).currentRevision.recipe;
    assert.equal(report.initialRecipe.source.photoId, photo.id);
    assert.equal(report.initialRecipe.source.originalSha256, report.sources[0].sha256);
    report.originalBefore = originalBlob();
    assert.equal((await revisions()).length, 1);
    await expect(page.locator('.creative-category-row')).toBeVisible();
    report.baseline = await exportUi('initial', (await formal()).currentRevision);
    return {
      projectId,
      photoId: photo.id,
      ingestJobs: imported.ingestJobIds,
      attempts: imported.ingestJobIds.map(attempts),
      source: report.initialRecipe.source,
      capabilityGeneration: 1,
    };
  });

  for (const [id, tool] of [
    ['M2-04', 'blur'],
    ['M2-06', 'sticker'],
    ['M2-07', 'assistant'],
  ]) {
    const previous = report.cases.at(-1)?.export ?? report.baseline;
    await check(id, () => exercise(id, tool, previous));
  }
  phase = 'restart';
  await check('same-jar-restart-replay', async () => {
    const before = await formal();
    await stop();
    nonce = await start();
    assert.notEqual(nonce, firstNonce);
    await page.reload();
    await loaded();
    assert.deepEqual(formalIdentity(await formal()), formalIdentity(before));
    assert.equal(await draft(), null);
    report.restart = {
      sameJarSha256: hash(jar),
      restarts: 1,
      formalUnchanged: true,
      cleanDraft: true,
      replays: [],
    };

    const history = await revisions();
    assert.equal(history.length, 4);
    await expect(page.locator('.creative-category-row')).toBeVisible();
    for (const item of report.cases) {
      const revision = item.saved.after.currentRevision;
      const persisted = history.find((r) => r.id === revision.id);
      assert.deepEqual(persisted.recipe, revision.recipe);
      const exported = await replay(item.tool + '-restart', persisted, 'EXPORT');
      assert.notEqual(exported.jobId, item.export.jobId);
      report.restart.replays.push({
        id: item.id,
        revisionId: persisted.id,
        seq: persisted.seq,
        recipeEqual: true,
        exported,
        pixels: equalPixels(item.export, exported),
      });
    }
    const workers = (g) =>
      new Set(
        report.records
          .filter((r) => r.generation === g)
          .flatMap((r) => r.attempts.filter((a) => a.state === 'SUCCEEDED').map((a) => a.worker_id)),
      );
    assert.equal(workers(1).size, 1);
    assert.equal(workers(2).size, 1);
    assert.notDeepEqual(workers(1), workers(2));
    await screenshot('restart');
    await clean(before);
    assert.deepEqual(originalBlob(), report.originalBefore);
    assert.deepEqual(report.pageErrors, []);
    const mutations = report.network.filter((e) => e.event === 'mutation');
    assert.equal(mutations.filter((e) => e.path.endsWith('/revisions')).length, 3);
    assert.equal(mutations.filter((e) => e.path.endsWith('/export-batches')).length, 4);
    return { savedVersions: 3, uiPngExports: 4, restartedApiExports: 3, originalUnchanged: true };
  });
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack || String(error);
  if (page)
    try {
      await screenshot('failure');
    } catch {}
  console.error(report.error);
} finally {
  try {
    try {
      report.browserIdentities = processes({
        op: 'remember',
        parent: process.pid,
        pids: browserChildren.filter((c) => c.exitCode === null && c.signalCode === null).map((c) => c.pid),
        known: [],
      });
    } finally {
      if (browser) await browser.close();
    }
    report.browserCleanup = processes({ op: 'stop', known: report.browserIdentities });
  } catch (error) {
    report.status = 'failed';
    report.browserCleanupError = String(error);
  }
  childProcess.spawn = originalSpawn;
  try {
    await stop();
  } catch (error) {
    report.status = 'failed';
    report.cleanupError = String(error);
  }
  report.identities = identities;
  try {
    await check('cleanup-and-preservation', async () => {
      assert.ok(!report.cleanupError && !report.browserCleanupError, 'All owned process cleanup must complete');
      assert.deepEqual(report.browserCleanup.remaining, []);
      assert.ok(report.browserIdentities.length > 0);
      const covered = (known, cleaned) =>
        known.every((i) =>
          [...cleaned.stopped, ...cleaned.alreadyExited].some((c) => c.pid === i.pid && c.created === i.created),
        );
      assert.ok(covered(report.browserIdentities, report.browserCleanup));
      const stops = report.lifecycle.filter((e) => e.event === 'stopped');
      assert.equal(stops.length, generation);
      for (const event of stops) assert.deepEqual(event.remaining, []);
      assert.ok(
        covered(identities, {
          stopped: stops.flatMap((s) => s.stopped),
          alreadyExited: stops.flatMap((s) => s.alreadyExited),
        }),
      );
      report.workerSourcesUnchanged = sameManifest(
        manifest('worker/studio_worker', (p) => !bytecode(p)),
        report.workerSources,
      );
      report.workerBytecodeAfter = manifest('worker/studio_worker', bytecode);
      report.workerBytecodeUnchanged = sameManifest(report.workerBytecodeAfter, report.workerBytecodeBefore);
      report.modelHashesUnchanged = sameManifest(
        Object.fromEntries(
          Object.entries(manifest('worker/models')).map(([p, h]) => [p.slice('worker/models/'.length), h]),
        ),
        report.modelHashes,
      );
      report.workerRuntimeUnchanged = hash(python) === report.workerRuntime.pythonSha256;

      for (const record of [
        ...report.records,
        ...report.screenshots,
        ...report.cases.flatMap((c) => [c.baseline, c.undone, c.unconfirmedCanvas]).filter(Boolean),
      ]) {
        const file = local(record.file);
        assert.ok(file.startsWith(run + path.sep));
        assert.equal(hash(file), record.sha256);
      }
      report.outputsUnchanged = true;
      report.jarUnchanged = hash(jar) === pinned;
      report.pointerUnchanged = hash(pointer) === report.preservation.pointerSha256;
      report.buildReportUnchanged = hash(buildFile) === buildHash;
      report.previousFilesUnchanged = sameManifest(previousFiles(), report.preservation.previousFiles);
      report.runnerUnchanged =
        hash(import.meta.filename) === report.runner.sha256 &&
        hash(path.join(run, 'runner.mjs')) === report.runner.sha256;
      report.inputSampleUnchanged = report.sources.every(
        (s) => hash(local(s.file)) === s.sha256 && hash(local(s.manifest)) === s.manifestSha256,
      );
      for (const [key, value] of Object.entries(report))
        if (key.endsWith('Unchanged') && typeof value === 'boolean') assert.equal(value, true, key);
      return {
        serviceGenerations: generation,
        serviceRemaining: 0,
        browserRemaining: 0,
        jarAndWorkerUnchanged: true,
      };
    });
    assert.deepEqual(
      report.checks.map((c) => c.name),
      REQUIRED_CHECKS,
    );
    assert.ok(report.checks.every((c) => c.passed));
  } catch (error) {
    report.status = 'failed';
    report.protectionError = error.stack || String(error);
    console.error(report.protectionError);
  }
  report.finishedAt = new Date().toISOString();
  write();
  console.log(
    JSON.stringify({
      report: rel(path.join(run, 'report.json')),
      status: report.status,
      checks: report.checks.length,
      jarSha256: report.build.jarSha256,
      browserRemaining: report.browserCleanup?.remaining,
      cleanupError: report.cleanupError,
    }),
  );
}
process.exitCode = report.status === 'passed' ? 0 : 1;
