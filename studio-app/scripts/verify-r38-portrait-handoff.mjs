import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Build separately, then: node scripts/verify-r38-portrait-handoff.mjs
// Real UI mutations and read-only assertions. No direct business API writes.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runParent = path.join(root, '.run');
if (fs.existsSync(runParent)) assert.ok(!fs.lstatSync(runParent).isSymbolicLink(), 'Refuse linked .run');
fs.mkdirSync(runParent, { recursive: true });
const runDir = path.join(runParent, 'r38-portrait-handoff-' + Date.now() + '-' + randomUUID());
fs.mkdirSync(runDir); // Never reuse, delete or overwrite another run.
const dataDir = path.join(runDir, 'data'), reportFile = path.join(runDir, 'report.json');
const report = { startedAt: new Date().toISOString(), status: 'running', runDir, dataDir,
  scope: 'Professional detail to creative-mode handoff, continuous filter/repair/text editing, saved PNG restart replay',
  boundary: 'UI navigation and continuity only; no automatic portrait segmentation or subjective image-quality certification.',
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
    'scripts/environment.mjs', 'scripts/doctor.mjs', 'scripts/build.mjs', 'scripts/verify-r38-portrait-handoff.mjs',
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
  const browserTemp = path.join(runDir, 'browser-temp-' + randomUUID());
  fs.mkdirSync(browserTemp);
  browser = await chromium.launch({ channel: 'msedge', headless: true,
    env: { ...process.env, TEMP: browserTemp, TMP: browserTemp, TMPDIR: browserTemp } });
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

const details = () => page.getByTestId('portrait-details');
const summary = () => page.getByTestId('creative-portrait-summary');
async function portrait() {
  const heading = page.locator('.inspector-panel').getByRole('button', {name:'人像精修',exact:true});
  if(await heading.getAttribute('aria-expanded') !== 'true') await heading.click();
  await expect(details()).toBeVisible();
}
async function creative() { await page.getByRole('button',{name:'轻松创作',exact:true}).click(); await expect(page.locator('.creative-tools')).toBeVisible(); await stable(); }
async function paint(a,b) {
  await page.getByLabel('画笔半径数值',{exact:true}).fill('3.5');
  const box=await page.getByTestId('mask-image-frame').boundingBox(); assert.ok(box);
  await page.mouse.move(box.x+box.width*a[0],box.y+box.height*a[1]); await page.mouse.down();
  await page.mouse.move(box.x+box.width*b[0],box.y+box.height*b[1],{steps:8}); await page.mouse.up();
  await until('painted blush',async()=> (await stable()).recipe.localAdjustments.some(l=>l.id===blushId&&l.mask.strokes?.length>0));
}
async function handoff(id) {
  const before=await stable(), previews=report.previews.length;
  await summary().getByLabel('待调整的专业人像细节',{exact:true}).selectOption(id);
  await summary().getByRole('button',{name:'到专业模式调整',exact:true}).click();
  await expect(details()).toBeVisible();
  await expect(details().getByTestId('portrait-detail-layer')).toHaveValue(id);
  await expect(details().getByTestId('portrait-detail-layer')).toBeFocused();
  assert.equal(new URLSearchParams(page.url().split('?')[1]).get('photoId'),current.photoId);
  assert.deepEqual(await stable(),before,'Navigation must preserve draft/hash/history/generations/persistence');
  assert.equal(await page.evaluate(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('masks').editing), false);
  await expect(page.locator('.result-pane img')).toBeVisible();
  assert.equal(report.previews.length,previews,'Navigation must not submit a preview');
  return {selectedId:id,recipeHash:before.hash,pureNavigation:true};
}
async function range(control,value) { await control.evaluate((e,v)=>{e.value=String(v);e.dispatchEvent(new Event('input',{bubbles:true}));},value); }
async function openPhoto() {
  await page.goto(base + '/#/studio/' + current.projectId + '?photoId=' + current.photoId, { waitUntil: 'domcontentloaded' });
  await stable(); await rendered(); await portrait();
}
async function importSafe(label) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('项目名称', { exact: true }).fill('R38 ' + label + ' ' + Date.now());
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
let blushId, teethId, originalRevision;
try {
 await check('preflight: isolated data, authorized source, exact embedded web build',async()=>{
  assert.equal(process.platform,'win32'); assert.equal(process.argv.length,2);
  assert.ok(!process.env.PWDEBUG||process.env.PWDEBUG==='0');
  await portFree(); assert.ok(processSnapshot().some(p=>p.ProcessId===process.pid));
  assert.equal(fs.existsSync(dataDir),false); chooseSample(); before=identities(); report.before=before; verifyBuild();
  return {sample:report.sample,build:report.build};
 });
 await start(); await openBrowser();
 await check('UI import, hand-painted blush and empty teeth retained independently',async()=>{
  await importSafe('portrait continuity'); originalRevision=(await readApi('/photos/'+current.photoId)).currentRevisionId;
  await details().getByTestId('portrait-detail-add-blush').click();
  blushId=(await stable()).recipe.localAdjustments.at(-1).id;
  await paint([.40,.37],[.43,.39]);
  await details().getByTestId('portrait-detail-view').click(); await rendered();
  await details().getByTestId('portrait-detail-add-teeth').click(); teethId=(await stable()).recipe.localAdjustments.at(-1).id;
  await details().getByTestId('portrait-detail-view').click(); await rendered();
  await page.getByRole('button',{name:'收起编辑面板',exact:true}).click(); await creative();
  await expect(summary()).toContainText('2'); await expect(summary()).toContainText('尚未涂选');
  await expect(details()).toHaveCount(0); return {blushId,teethId,originalRevision};
 });
 await check('creative return opens collapsed inspector and selects exact layer without writes',async()=>handoff(blushId));
 await check('adjust professional amount, return to creative, select second layer, preserve history',async()=>{
  await range(details().getByTestId('portrait-detail-amount'),.27); await until('blush amount',async()=>(await stable()).recipe.localAdjustments.find(l=>l.id===blushId)?.params.amount===.27); await rendered();
  await creative(); const result=await handoff(teethId);
  await creative(); await expect(summary().getByLabel('待调整的专业人像细节')).toHaveCount(1);
  assert.equal((await readApi('/photos/'+current.photoId)).currentRevisionId,originalRevision); return result;
 });
 await check('creative filter intensity writes live draft and retains professional details',async()=>{
  const initial=(await stable()).recipe.localAdjustments;
  await page.locator('.creative-category-row').getByRole('button',{name:'滤镜',exact:true}).click();
  await page.locator('.looks-preset').first().click();
  await page.getByLabel('滤镜强度数值',{exact:true}).fill('48');
  await rendered(); assert.deepEqual((await stable()).recipe.localAdjustments,initial);
  await expect(summary()).toBeVisible(); return {recipeHash:(await stable()).hash};
 });
 await check('creative small repair with actual canvas range and sample point',async()=>{
  await page.locator('.creative-category-row').getByRole('button',{name:'消除',exact:true}).click();
  await page.getByTestId('repair-new').click();
  const frame=await page.getByTestId('mask-image-frame').boundingBox(); assert.ok(frame);
  await page.mouse.move(frame.x+frame.width*.15,frame.y+frame.height*.45); await page.mouse.down();
  await page.mouse.move(frame.x+frame.width*.19,frame.y+frame.height*.49,{steps:8}); await page.mouse.up();
  await page.mouse.click(frame.x+frame.width*.25,frame.y+frame.height*.47);
  await page.getByTestId('repair-result').click(); await rendered();
  const s=await stable(), repair=s.recipe.localAdjustments.find(l=>l.kind==='LOCAL_HEAL'); assert.ok(repair&&repair.params.sourceOffsetX!==0);
  assert.ok(s.recipe.localAdjustments.some(l=>l.id===blushId)); return {repairId:repair.id,hash:s.hash};
 });
 await check('creative text continues the same draft with exact undo/redo',async()=>{
  await page.locator('.creative-category-row').getByRole('button',{name:'文字',exact:true}).click();
  await page.getByTestId('overlay-add-text').click(); await page.getByLabel('文字内容',{exact:true}).fill('Portrait R38'); await rendered();
  const before=await stable(); await page.getByLabel('文字内容',{exact:true}).fill('Portrait R38 ready'); await rendered(); const after=await stable();
  await page.getByRole('region',{name:'文字与内置贴纸',exact:true}).getByRole('button',{name:'撤销草稿操作',exact:true}).click();
  await until('undo text',async()=>canonical((await stable()).recipe)===canonical(before.recipe));
  await page.getByRole('region',{name:'文字与内置贴纸',exact:true}).getByRole('button',{name:'重做草稿操作',exact:true}).click();
  await until('redo text',async()=>canonical((await stable()).recipe)===canonical(after.recipe)); await rendered();
  assert.equal((await readApi('/photos/'+current.photoId)).currentRevisionId,originalRevision);
  return {beforeHash:before.hash,afterHash:after.hash,undoRedoExact:true,noImplicitSave:true};
 });
 await check('explicit save, PNG export and fresh-browser service restart retain recipe and pixels',async()=>{
  const result=await saveAndReplay('portrait-handoff');
  await creative(); await expect(summary()).toContainText('2');
  assert.ok((await stable()).recipe.overlays.some(l=>l.kind==='TEXT'&&l.text==='Portrait R38 ready'));
  return result;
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
  if (interrupted) fail('interrupted', interrupted);
  report.finishedAt = new Date().toISOString(); writeReport();
}
console.log('R38 ' + report.status + ': ' + reportFile);
if (report.status !== 'passed') { console.error(report.error || JSON.stringify(report.cleanupErrors)); process.exitCode = 1; }
