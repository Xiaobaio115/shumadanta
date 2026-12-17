import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Build separately, then: node scripts/verify-r37-geometry-order.mjs
// Real UI mutations; read-only Pinia assertions. The sole API write is an explicitly
// labelled historical mixed revision, on a separately UI-imported photo/project.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Refuse linked .run');
fs.mkdirSync(runParent, { recursive: true });
const runDir = path.join(runParent, 'r37-geometry-order-' + Date.now() + '-' + randomUUID());
fs.mkdirSync(runDir); // Never reuse, delete or overwrite another run.
const dataDir = path.join(runDir, 'data'), reportFile = path.join(runDir, 'report.json');
const report = { startedAt: new Date().toISOString(), status: 'running', runDir, dataDir,
  scope: 'Single-face mixed geometry transition, repeated UI rollback, history, saved PNG and restart replay',
  boundary: 'Frontend editing guard only; source revision API still accepts historical mixed recipes. Not a backend security boundary.',
  exclusions: ['Multi-person/occlusion quality', 'Visual certification/screenshots', 'RAW', 'Desktop shell',
    'contact.jpg and unapproved/nude inputs', 'R36 same-page nonce recovery'],
  checks: [], lifecycle: [], previews: [], pageErrors: [], httpErrors: [], observerErrors: [] };
let launcher, logFd, browser, page, current, interrupted, before, sampleFile, generation = 0, owned = [];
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
    'scripts/environment.mjs', 'scripts/doctor.mjs', 'scripts/build.mjs', 'scripts/verify-r37-geometry-order.mjs',
    'scripts/verify-r37-png-replay.py',
    'package.json', 'package-lock.json', 'frontend/package.json', 'frontend/package-lock.json', 'backend/pom.xml'];
  return {
    production: fingerprint(path.join(root, 'data')),
    samples: Object.fromEntries(['astronaut.png', 'README.md', 'source-metadata.py'].map(name => [name, hash(path.join(root, 'assets/samples', name))])),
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
  report.build = { jarSha256: hash(jar), newestSourceMtime: new Date(newest).toISOString(), bundledWebMatchesDist: true };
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
    if (watchLauncher && launcher && (launcher.exitCode !== null || launcher.signalCode)) throw new Error('Owned launcher exited; see launcher log');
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
  const command = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress";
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
async function start() {
  assert.equal(launcher, undefined); await portFree();
  assert.ok(processSnapshot().some(p => p.ProcessId === process.pid && p.Started), 'CIM must work before spawn');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(STUDIO_|SPRING_|SERVER_|PYTHONPATH$|PYTHONHOME$)/.test(key)) delete env[key];
  for (const key of ['JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']) delete env[key];
  Object.assign(env, { STUDIO_DATA_DIR: dataDir, STUDIO_WORKER_MEMORY_MB: '2048', PYTHONDONTWRITEBYTECODE: '1', OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '1' });
  logFd = fs.openSync(path.join(runDir, 'launcher-' + (++generation) + '.log'), 'a');
  launcher = spawn(process.execPath, [path.join(root, 'scripts/start.mjs')], { cwd: root, env, windowsHide: true, stdio: ['ignore', logFd, logFd] });
  launcher.on('error', error => { report.launchError = String(error); });
  owned = processSnapshot().filter(p => p.ProcessId === launcher.pid);
  assert.equal(owned.length, 1, 'Must establish launcher PID + creation time');
  report.lifecycle.push({ event: 'launch', generation, dataDir, launcher: owned[0] }); writeReport();
  let lastCapture = 0;
  await until('backend and CPU worker', async () => {
    if (Date.now() - lastCapture > 1500) { rememberOwned(); lastCapture = Date.now(); }
    try { const h = await readApi('/system/health', 2500); return h.databaseVersion === 3 && h.workerOnline && h.workerConfigured; }
    catch (e) { if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(e.cause?.code) || e.name === 'TimeoutError') return false; throw e; }
  });
  rememberOwned();
  const served = await fetch(base + '/', { signal: AbortSignal.timeout(10000) });
  assert.equal(served.status, 200); assert.equal(sha(Buffer.from(await served.arrayBuffer())), before.runtime.web.files['index.html'].sha256);
}
async function stop() {
  if (!launcher) return;
  rememberOwned();
  const item = { event: 'stop', generation, owned }; report.lifecycle.push(item); writeReport();
  // Revalidate each PID's CreationDate inside PowerShell immediately before stopping it.
  // No process-name kills, no killing by port, and no unverified taskkill /T descendants.
  const manifest = path.join(runDir, 'owned-' + generation + '.json');
  fs.writeFileSync(manifest, JSON.stringify([...owned].reverse()));
  const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $items=Get-Content -LiteralPath '" + manifest.replaceAll("'", "''") + "' -Raw | ConvertFrom-Json; $results=@(foreach($item in $items){ $p=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$item.ProcessId); if($p -and $p.CreationDate.ToUniversalTime().ToString('o') -eq $item.Started){ try { Stop-Process -Id $item.ProcessId -Force -ErrorAction Stop; [pscustomobject]@{ProcessId=$item.ProcessId;Started=$item.Started;Stopped=$true} } catch { if($_.FullyQualifiedErrorId -notlike 'NoProcessFoundForGivenId,*'){ throw }; $again=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$item.ProcessId); if($again -and $again.CreationDate.ToUniversalTime().ToString('o') -eq $item.Started){ throw }; [pscustomobject]@{ProcessId=$item.ProcessId;Started=$item.Started;Stopped=$false;AlreadyExited=$true} } } }); ConvertTo-Json -InputObject $results -Compress";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, encoding: 'utf8', timeout: 30000 });
  item.status = result.status; item.stderr = result.stderr;
  assert.equal(result.status, 0, 'Identity-checked cleanup failed: ' + (result.stderr || result.error));
  item.stopped = JSON.parse(result.stdout.replace(/^\uFEFF/, '') || '[]');
  const keys = new Set(owned.map(pidKey));
  await until('owned processes gone', async () => !processSnapshot().some(p => keys.has(pidKey(p))), 30000, false);
  await portFree(); item.portFree = true; launcher = undefined; owned = [];
  fs.closeSync(logFd); logFd = undefined;
}
async function openBrowser() {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })).newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => report.pageErrors.push(e.stack || String(e)));
  page.on('dialog', dialog => { void dialog.accept(); }); // beforeunload on explicit navigation only
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname, request = response.request();
    if (response.status() >= 400 && !(response.status() === 404 && request.method() === 'GET' && /\/face-(detections|landmarks)$/.test(pathname)))
      report.httpErrors.push({ path: pathname, status: response.status() });
    if (!response.ok() || request.method() !== 'POST' || !/\/(draft-previews|previews)$/.test(pathname)) return;
    const task = response.json().then(json => report.previews.push({ generation, path: pathname, request: request.postDataJSON(), ticket: json.data }))
      .catch(e => report.observerErrors.push(String(e))).finally(() => pending.delete(task));
    pending.add(task);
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
  const ticket = await until('matching real preview ticket', async () => report.previews.findLast(p => p.generation === generation
    && p.path.includes('/photos/' + s.photoId + '/') && (s.dirty
      ? p.request.draftHash === s.hash && p.request.basisRevisionId === s.basisId
      : p.path.endsWith('/previews') && p.request.revisionId === s.basisId)));
  const job = await jobDone(ticket.ticket.jobId), artifact = job.artifacts.find(a => a.role === 'PREVIEW');
  assert.ok(artifact); assert.equal(job.photoId, s.photoId);
  if (s.dirty) assert.equal(job.request.draftHash, s.hash);
  await expect.poll(() => page.locator('.result-pane img').getAttribute('src')).toContain(artifact.id);
  await expect.poll(() => page.locator('.result-pane img').evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);
  return { jobId: job.id, artifactId: artifact.id, recipeHash: recipeHash(s.recipe), basisId: s.basisId };
}
const shape = () => page.locator('.parametric-controls');
const manual = () => page.locator('.reshape-controls');
async function panel(name) {
  const button = page.locator('.inspector-panel').getByRole('button', { name, exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}
async function portrait() { await panel('人像精修'); await expect(shape()).toBeVisible(); }
async function selectTarget(id) { await portrait(); await shape().getByLabel('选择参数目标', { exact: true }).selectOption(id); }
async function selectPoint() { await portrait(); await manual().getByRole('button', { name: '选择液化点 1', exact: true }).click(); }
async function history(direction, expected) {
  await portrait(); // Keep FaceDetectionControls mounted and its provenance current.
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
  assert.ok(value < 1, 'History sentinel must have room for another real UI step');
  return accepted(() => input.press('ArrowRight'), r => r.localAdjustments.find(l => l.id === id)?.params.exposureEv === value);
}
async function accepted(action, predicate) {
  const previous = await stable(); await action();
  const next = await until('UI mutation accepted', async () => { const s = await stable(); return predicate(s.recipe) && s; }, 30000);
  assert.notEqual(recipeHash(next.recipe), recipeHash(previous.recipe), 'Positive control must really change recipe'); return next;
}
async function rejectedTwice(name, prepare, action, dom) {
  return check(name, async () => {
    // Give both history stacks real contents. Geometry is identical across B/P/F.
    const sentinelId = await historySentinel();
    const b = await stable(), p = await advanceSentinel(sentinelId), f = await advanceSentinel(sentinelId);
    await history('undo', p); await rendered(); await prepare(); await Promise.all([...pending]);
    const frozen = await stable(), previewCount = report.previews.length;
    assert.ok(frozen.canUndo && frozen.canRedo, 'Both history stacks must be populated before rejecting');
    const attempts = [];
    for (let repetition = 1; repetition <= 2; repetition++) {
      await action();
      // No blur, remount, panel switch or error dismissal between repeated attempts.
      await dom();
      const message = (await shape().locator('[role="alert"]').allTextContents()).join(' ')
        + ' ' + (await manual().locator('[role="status"]').allTextContents()).join(' ');
      assert.match(message, /归零/); assert.match(message, /停用/);
      assert.deepEqual(await stable(), frozen, 'Rejected attempt changed recipe/hash/raw localStorage/generation/history flags');
      attempts.push({ repetition, domRestored: true, message: message.trim() });
    }
    await delay(800); await Promise.all([...pending]);
    assert.deepEqual(await stable(), frozen, 'No delayed persistence after rejection');
    assert.equal(report.previews.length, previewCount, 'No preview submission from rejected edits');
    // Actual UI traversal detects hidden history pushes or erased redo, not just button flags.
    await history('undo', b); await history('redo', p); await history('redo', f); await history('undo', p);
    const restored = await stable(); assert.ok(restored.canUndo && restored.canRedo);
    return { attempts, recipeHash: recipeHash(frozen.recipe), draftHash: frozen.hash,
      rawDraftSha256: sha(frozen.rawDraft), noPreviewSubmitted: true, historyTraversal: 'P -> B -> P -> F -> P' };
  });
}
async function numericDom(scope, numberLabel, rangeLabel, expected) {
  // Immediate DOM reads: a later reactive render must not conceal the second rollback bug.
  assert.equal(await scope.getByLabel(numberLabel, { exact: true }).inputValue(), String(expected));
  assert.equal(await scope.getByLabel(rangeLabel, { exact: true }).inputValue(), String(expected));
}
async function rejectNumberAndRange(prefix, prepare, scope, numberLabel, rangeLabel, value, original) {
  await rejectedTwice(prefix + ' / number repeated twice', prepare,
    () => scope().getByLabel(numberLabel, { exact: true }).fill(String(value)),
    () => numericDom(scope(), numberLabel, rangeLabel, original));
  await rejectedTwice(prefix + ' / range repeated twice', prepare,
    () => scope().getByLabel(rangeLabel, { exact: true }).press('ArrowRight'),
    () => numericDom(scope(), numberLabel, rangeLabel, original));
}
async function rejectCheckbox(prefix, prepare, scope, label) {
  await rejectedTwice(prefix + ' / checkbox repeated twice', prepare,
    () => scope().getByLabel(label, { exact: true }).click(), // check() incorrectly assumes it stays checked.
    async () => assert.equal(await scope().getByLabel(label, { exact: true }).isChecked(), false));
}
async function dragPoint() {
  const frame = page.getByTestId('mask-image-frame'); await expect(page.getByTestId('reshape-overlay')).toBeVisible();
  await expect.poll(() => frame.locator('img').evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);
  await frame.scrollIntoViewIfNeeded(); const box = await frame.boundingBox(); assert.ok(box && box.width > 50 && box.height > 50);
  await page.mouse.move(box.x + box.width * .40, box.y + box.height * .68); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .45, box.y + box.height * .68, { steps: 8 }); await page.mouse.up();
}
async function openPhoto() {
  await page.goto(base + '/#/studio/' + current.projectId + '?photoId=' + current.photoId, { waitUntil: 'domcontentloaded' });
  await stable(); await rendered(); await portrait();
}
async function importSafe(label) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('项目名称', { exact: true }).fill('R37 ' + label + ' ' + Date.now());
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
  const file = path.join(runDir, label + '.png'); fs.writeFileSync(file, bytes);
  const tasks = page.getByRole('dialog', { name: '任务中心', exact: true });
  if (await tasks.isVisible()) await tasks.getByRole('button', { name: '关闭对话框', exact: true }).click();
  return { file, sha256: artifact.sha256, jobId: job.id, revisionId: photo.currentRevisionId, batchId: batch.id };
}
async function saveAndReplay(label) {
  const photo = await saveUI(), first = await exportPNG(label + '-before-restart');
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
    note: 'Exact RGBA and ICC except creation timestamp; file hashes recorded separately. Renderer cache is not forcibly invalidated; no visual quality oracle' };
}
let normal, faceId, bodyId, pointId, legacyGeometry;
const target = (recipe, id) => recipe.geometry.targets.find(t => t.id === id);
const point = recipe => recipe.geometry.manualControlPoints.find(p => p.id === pointId);
async function targetAmount(id, label, amount) {
  await selectTarget(id);
  return accepted(() => shape().getByLabel(label + '数值', { exact: true }).fill(String(amount * 100)), r => target(r, id)?.amount === amount);
}
async function targetEnabled(id, enabled) {
  await selectTarget(id);
  return accepted(() => shape().getByLabel('启用参数目标', { exact: true }).setChecked(enabled), r => target(r, id)?.enabled === enabled);
}
async function manualStrength(strength) {
  await selectPoint();
  return accepted(() => manual().getByLabel('液化强度数值', { exact: true }).fill(String(strength * 100)), r => point(r)?.strength === strength);
}
async function manualEnabled(enabled) {
  await selectPoint();
  return accepted(() => manual().getByLabel('启用当前液化点', { exact: true }).setChecked(enabled), r => point(r)?.enabled === enabled);
}
try {
  await check('preflight: authorised metadata, immutable production/source/build/samples, isolated run', async () => {
    assert.equal(process.platform, 'win32', 'Requires Windows PID creation time and installed Edge');
    assert.equal(process.argv.length, 2, 'No headed/debug/alternate-sample options');
    assert.ok(!process.env.PWDEBUG || process.env.PWDEBUG === '0', 'PWDEBUG must be disabled; only headless Edge is permitted');
    await portFree(); assert.ok(processSnapshot().some(p => p.ProcessId === process.pid));
    assert.equal(fs.existsSync(dataDir), false); chooseSample(); before = identities(); report.before = before; verifyBuild();
    return { sample: report.sample, build: report.build };
  });
  await start(); await openBrowser();
  await check('UI import and real single-face landmark detection; activate automatic face width', async () => {
    normal = await importSafe('normal UI');
    const detect = shape().getByRole('button', { name: '定位五官', exact: true }); await expect(detect).toBeEnabled(); await detect.click();
    const detected = await until('real face targets', async () => {
      const s = await stable(), targets = s.recipe.geometry.targets;
      return targets.some(t => t.feature === 'FACE_WIDTH' && t.groupId.startsWith('face-shape-')) && s;
    });
    const faces = detected.recipe.geometry.targets.filter(t => t.groupId.startsWith('face-shape-'));
    assert.equal(new Set(faces.map(t => t.groupId)).size, 1, 'This acceptance is deliberately single-face');
    assert.ok(faces.every(t => t.amount === 0 && t.enabled)); faceId = faces.find(t => t.feature === 'FACE_WIDTH').id;
    const detectionJob = await readApi('/photos/' + current.photoId + '/face-landmarks');
    assert.equal(detectionJob.state, 'SUCCEEDED');
    const detection = detectionJob.detection;
    assert.equal(detection.faces.length, 1); assert.equal(detection.faces[0].mesh.length, 478);
    await targetAmount(faceId, '脸宽', .12); await rendered(); return { ...normal, faceId, detectedFaces: 1 };
  });
  await check('active auto allows dormant body and zero-strength nonzero-vector manual point', async () => {
    await portrait();
    await accepted(() => shape().getByRole('button', { name: '添加手动身体目标', exact: true }).click(), r => r.geometry.targets.some(t => t.feature === 'WAIST'));
    bodyId = (await stable()).recipe.geometry.targets.find(t => t.feature === 'WAIST').id;
    assert.equal(target((await stable()).recipe, bodyId).amount, 0);
    await manual().getByRole('button', { name: '添加液化点', exact: true }).click();
    await numericDom(manual(), '液化强度数值', '液化强度', 0);
    const s = await accepted(dragPoint, r => r.geometry.manualControlPoints.length === 1);
    const p = s.recipe.geometry.manualControlPoints[0]; pointId = p.id;
    assert.ok(p.enabled && p.strength === 0 && Math.hypot(p.dx, p.dy) > .01);
    return { bodyId, point: p, automaticAmount: target(s.recipe, faceId).amount };
  });
  await rejectNumberAndRange('auto -> body rejected', () => selectTarget(bodyId), shape, '腰宽数值', '腰宽强度', 20, 0);
  await rejectNumberAndRange('auto -> manual rejected', selectPoint, manual, '液化强度数值', '液化强度', 30, 0);
  await check('disable automatic target with amount retained: body becomes usable', async () => {
    await targetEnabled(faceId, false); await targetAmount(bodyId, '腰宽', .2);
    const s = await stable(); assert.equal(target(s.recipe, faceId).amount, .12); assert.equal(point(s.recipe).strength, 0);
    return { autoDisabled: true, bodyAmount: .2, manualInactive: true };
  });
  await rejectCheckbox('body -> auto re-enable rejected', () => selectTarget(faceId), shape, '启用参数目标');
  await check('zero auto while disabled, enable at zero, keep only body active', async () => {
    await targetAmount(faceId, '脸宽', 0); await targetEnabled(faceId, true);
    assert.equal(target((await stable()).recipe, bodyId).amount, .2);
  });
  await rejectNumberAndRange('body -> auto amount rejected', () => selectTarget(faceId), shape, '脸宽数值', '脸宽强度', 12, 0);
  await check('zero body: nonzero manual becomes usable with auto at zero', async () => {
    await targetAmount(bodyId, '腰宽', 0); await manualStrength(.3);
    const s = await stable(); assert.equal(target(s.recipe, faceId).amount, 0); assert.equal(target(s.recipe, bodyId).amount, 0);
  });
  await rejectNumberAndRange('manual -> auto amount rejected', () => selectTarget(faceId), shape, '脸宽数值', '脸宽强度', 12, 0);
  await check('inactive automatic target can retain nonzero amount', async () => {
    await targetEnabled(faceId, false); await targetAmount(faceId, '脸宽', .12);
  });
  await rejectCheckbox('manual -> auto re-enable rejected', () => selectTarget(faceId), shape, '启用参数目标');
  await check('disable manual, reactivate automatic, retain dormant body/manual amounts', async () => {
    await manualEnabled(false); await targetEnabled(faceId, true);
    await targetEnabled(bodyId, false); await targetAmount(bodyId, '腰宽', .2);
    const s = await stable();
    // Geometry template comes from actual UI-created controls; only this copy is made historically mixed later.
    legacyGeometry = structuredClone(s.recipe.geometry);
    legacyGeometry.targets.find(t => t.id === bodyId).enabled = true;
    legacyGeometry.manualControlPoints.find(p => p.id === pointId).enabled = true;
    return { autoActive: true, disabledBodyAmount: .2, disabledManualStrength: .3 };
  });
  await rejectCheckbox('auto -> body re-enable rejected', () => selectTarget(bodyId), shape, '启用参数目标');
  await rejectCheckbox('auto -> manual re-enable rejected', selectPoint, manual, '启用当前液化点');
  await rejectedTwice('auto -> adding new active manual point rejected twice', async () => {
    await selectPoint(); await manual().getByRole('button', { name: '添加液化点', exact: true }).click();
    await numericDom(manual(), '液化强度数值', '液化强度', 30);
  }, dragPoint, async () => {
    await numericDom(manual(), '液化强度数值', '液化强度', 30);
    assert.equal((await stable()).recipe.geometry.manualControlPoints.length, 1);
  });
  await check('disable auto: manual activation succeeds; save PNG and replay after restart', async () => {
    await targetEnabled(faceId, false); await manualEnabled(true); await rendered();
    return saveAndReplay('normal-ui');
  });

  await check('HISTORICAL API FIXTURE: separate UI project/photo, explicit mixed revision (not normal UI creation)', async () => {
    await importSafe('historical API fixture');
    assert.notEqual(current.projectId, normal.projectId); assert.notEqual(current.photoId, normal.photoId);
    const photo = await readApi('/photos/' + current.photoId), recipe = structuredClone(photo.currentRevision.recipe);
    recipe.geometry = structuredClone(legacyGeometry);
    const { nonce } = await readApi('/system/bootstrap');
    // The ONLY business API mutation in this verifier. Never used for normal-case edits/history.
    const response = await fetch(base + '/api/v1/photos/' + current.photoId + '/revisions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Nonce': nonce, 'If-Match': '"' + photo.version + '"' },
      body: JSON.stringify({ parentId: photo.currentRevisionId, recipe, label: 'R37 HISTORICAL API FIXTURE — intentionally mixed; not UI-created' }),
      signal: AbortSignal.timeout(30000),
    });
    const json = await response.json(); assert.ok(response.ok, JSON.stringify(json)); assert.deepEqual(json.data.revision.recipe, recipe);
    report.legacyFixture = { ...current, method: 'explicit POST revisions historical fixture', revisionId: json.data.revision.id, recipe };
    await Promise.all([...pending]); await browser.close(); browser = undefined; await openBrowser(); await openPhoto();
    assert.deepEqual((await stable()).recipe, recipe);
    const preview = await rendered(), png = await exportPNG('historical-original');
    return { revisionId: json.data.revision.id, preview, png, uiCreationClaim: false };
  });
  await rejectNumberAndRange('historical mixed: active body change rejected', () => selectTarget(bodyId), shape, '腰宽数值', '腰宽强度', 25, 20);
  await rejectNumberAndRange('historical mixed: active manual strength change rejected', selectPoint, manual, '液化强度数值', '液化强度', 40, 30);
  await rejectNumberAndRange('historical mixed: active manual radius change rejected', selectPoint, manual, '液化范围数值', '液化范围', 25, 20);
  await check('historical mixed: zero / disable / delete remain available, including when another mix survives', async () => {
    const initial = await stable(), outcomes = [];
    const cases = [
      ['body zero (auto+manual remain)', () => targetAmount(bodyId, '腰宽', 0), r => target(r, bodyId)?.amount === 0],
      ['manual zero (auto+body remain)', () => manualStrength(0), r => point(r)?.strength === 0],
      ['manual disable (auto+body remain)', () => manualEnabled(false), r => point(r)?.enabled === false],
      ['auto disable', () => targetEnabled(faceId, false), r => target(r, faceId)?.enabled === false],
      ['auto zero', () => targetAmount(faceId, '脸宽', 0), r => target(r, faceId)?.amount === 0],
      ['body delete (auto+manual remain)', async () => { await selectTarget(bodyId); await shape().getByRole('button', { name: '移除当前目标', exact: true }).click(); }, r => !target(r, bodyId)],
      ['manual delete (auto+body remain)', async () => { await selectPoint(); await manual().getByRole('button', { name: '删除液化点', exact: true }).click(); }, r => !point(r)],
      ['auto delete', async () => { await selectTarget(faceId); await shape().getByRole('button', { name: '移除当前目标', exact: true }).click(); }, r => !target(r, faceId)],
    ];
    for (const [name, action, predicate] of cases) {
      await action();
      const s = await until(name, async () => { const s = await stable(); return predicate(s.recipe) && s; }, 30000);
      assert.notEqual(recipeHash(s.recipe), recipeHash(initial.recipe)); outcomes.push({ name, recipeHash: recipeHash(s.recipe) });
      await history('undo', initial); // Explicit UI undo restores the legacy mix; no store mutation.
    }
    assert.deepEqual((await stable()).recipe.geometry, legacyGeometry);
    return outcomes;
  });
  await check('historical mixed: UI save and PNG restart replay remain compatible', () => saveAndReplay('historical-mixed'));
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
  if (interrupted) fail('interrupted', interrupted);
  report.finishedAt = new Date().toISOString(); writeReport();
}
console.log('R37 ' + report.status + ': ' + reportFile);
if (report.status !== 'passed') { console.error(report.error || JSON.stringify(report.cleanupErrors)); process.exitCode = 1; }
