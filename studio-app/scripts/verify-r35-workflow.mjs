import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Apply this file to scripts/ before running. Never import another verifier's entry point.
// Only this run's data is mutated. Existing samples and production data are hashed read-only.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r35-workflow-' + Date.now() + '-' + randomUUID().slice(0, 8));
fs.mkdirSync(runDir, { recursive: true });
const reportFile = path.join(runDir, 'report.json');
const report = { startedAt: new Date().toISOString(), status: 'running', runDir,
  scope: 'F01/F02 bounded final-build regression; see REVIEW.md for exclusions',
  checks: [], lifecycle: [], pageErrors: [], expectedFailures: [], previewTickets: [] };
let launcher, owned = [], logFd, browser, page, nonce, projectId;
let dataBefore, sourceBefore, runtimeBefore, fixtureBefore;
const sourceFiles = ['verification/r23-samples/nikon-d90.nef', 'assets/samples/astronaut.png', 'assets/samples/coffee.png'];
const runtimeFiles = ['scripts/verify-r35-workflow.mjs', 'verification/r23-samples/manifest.json', 'assets/samples/README.md', 'assets/samples/source-metadata.py', 'backend/target/studio-backend-0.1.0.jar', 'frontend/dist/index.html',
  'scripts/start.mjs', 'scripts/dev.mjs', 'scripts/environment.mjs', 'scripts/doctor.mjs',
  'scripts/verify-r23-raw.py', 'scripts/verify-export-zip.py', 'worker/requirements.txt'];
const relative = file => path.relative(root, file).replaceAll('\\', '/');
const writeReport = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
function hash(file) {
  const state = createHash('sha256'), fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(1024 * 1024);
  try { for (let n; (n = fs.readSync(fd, buffer)) > 0;) state.update(buffer.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return state.digest('hex');
}
function fingerprint(directory, filter = () => true) {
  const result = {};
  if (!fs.existsSync(directory)) return result;
  function walk(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(folder, item.name);
      assert.ok(!item.isSymbolicLink(), 'Refuse linked fingerprint path: ' + file);
      if (item.isDirectory()) walk(file);
      else if (item.isFile() && filter(file)) result[path.relative(directory, file).replaceAll('\\', '/')] = hash(file);
    }
  }
  walk(directory); return result;
}
const hashes = names => Object.fromEntries(names.map(name => [name, hash(path.join(root, name))]));
function runtimeIdentity() {
  return { files: hashes(runtimeFiles), worker: fingerprint(path.join(root, 'worker/studio_worker'), file => file.endsWith('.py')),
    web: fingerprint(path.join(root, 'frontend/dist')) };
}
async function until(fn, timeout = 120000, watchLauncher = true) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (watchLauncher && launcher && (launcher.exitCode !== null || launcher.signalCode !== null)) throw Error('Owned launcher exited; inspect launcher.log');
    const value = await fn(); if (value) return value; await delay(250);
  }
  throw Error('Condition timed out after ' + timeout + 'ms');
}
async function check(name, fn) {
  console.log('检查 · ' + name); const started = Date.now();
  try { const details = await fn(); report.checks.push({ name, passed: true, elapsedMs: Date.now() - started, details }); }
  catch (error) { report.checks.push({ name, passed: false, error: String(error) }); throw error; }
  finally { writeReport(); }
}
async function portFree() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(Error('8080 已占用；拒绝连接或停止现有服务。')));
    server.listen(8080, '127.0.0.1', () => server.close(resolve));
  });
}
function processSnapshot() {
  const command = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, 'Cannot inspect process identities: ' + result.stderr);
  const parsed = JSON.parse(result.stdout.replace(/^\uFEFF/, '')); return Array.isArray(parsed) ? parsed : [parsed];
}
const identity = p => p.ProcessId + ':' + p.Started;
function captureOwned(all, seeds) {
  const expected = new Set(seeds.map(identity));
  const tree = new Map(all.filter(p => expected.has(identity(p))).map(p => [p.ProcessId, p]));
  for (let changed = true; changed;) {
    changed = false;
    for (const child of all) {
      const parent = tree.get(child.ParentProcessId);
      // ParentPID may refer to a PID reused months later. Never adopt an older process.
      if (parent && !tree.has(child.ProcessId) && Date.parse(child.Started) >= Date.parse(parent.Started)) {
        tree.set(child.ProcessId, child); changed = true;
      }
    }
  }
  return [...tree.values()];
}
async function api(route, method = 'GET', body, version, key = randomUUID()) {
  const response = await fetch(base + '/api/v1' + route, { method,
    headers: { ...(nonce ? { 'X-Studio-Nonce': nonce } : {}),
      ...(version === undefined ? {} : { 'If-Match': '"' + version + '"' }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000) });
  const json = await response.json(); assert.ok(response.ok, route + ': ' + response.status + ' ' + JSON.stringify(json)); return json.data;
}
async function start(noWorker = false) {
  assert.equal(launcher, undefined); await portFree(); nonce = undefined;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('STUDIO_')) delete env[key];
  Object.assign(env, { STUDIO_DATA_DIR: path.join(runDir, 'data'), STUDIO_WORKER_MEMORY_MB: '2048', OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '1' });
  const args = noWorker ? [path.join(root, 'scripts/dev.mjs'), '--production', '--no-worker'] : [path.join(root, 'scripts/start.mjs')];
  launcher = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd], env });
  launcher.on('error', error => { report.launchError = String(error); });
  owned = processSnapshot().filter(p => p.ProcessId === launcher.pid);
  assert.equal(owned.length, 1, 'Cannot establish owned launcher identity');
  await until(async () => {
    try { const h = await api('/system/health'); return h.databaseVersion === 3 && (noWorker ? !h.workerConfigured : h.workerOnline) && h; }
    catch (error) { if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(error.cause?.code)) return false; throw error; }
  }, 90000);
  owned = captureOwned(processSnapshot(), owned);
  ({ nonce } = await api('/system/bootstrap'));
  report.lifecycle.push({ event: 'started', noWorker, processes: owned, at: new Date().toISOString() }); writeReport();
}
async function stop() {
  if (!launcher) return;
  const active = launcher, snapshot = processSnapshot();
  const remembered = new Map([...owned, ...captureOwned(snapshot, owned)].map(p => [identity(p), p]));
  const rootIdentity = owned.find(p => p.ProcessId === active.pid);
  const matches = snapshot.filter(p => remembered.has(identity(p)));
  const results = [];
  // Only signal a root whose PID AND creation time still match. If it exited,
  // only recorded, still-matching descendants may be stopped (never a reused PID).
  const roots = rootIdentity && matches.some(p => identity(p) === identity(rootIdentity)) ? [rootIdentity] : matches;
  for (const candidate of roots) {
    if (!processSnapshot().some(p => identity(p) === identity(candidate))) continue;
    const ended = spawnSync('taskkill', ['/PID', String(candidate.ProcessId), '/T', '/F'], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    results.push({ pid: candidate.ProcessId, started: candidate.Started, status: ended.status, error: ended.error?.message });
  }
  let remaining = [];
  await until(async () => {
    remaining = processSnapshot().filter(p => remembered.has(identity(p)));
    if (remaining.length) return false;
    try { await portFree(); return true; } catch { return false; }
  }, 25000, false);
  report.lifecycle.push({ event: 'stopped', launcherPid: active.pid, results, processes: [...remembered.values()], remaining, port8080Free: true });
  launcher = undefined; owned = [];
  assert.ok(results.every(r => [0, 128].includes(r.status) && !r.error), 'Unexpected taskkill error despite verified cleanup');
  writeReport();
}
function py(code, args = [], timeout = 180000) {
  const result = spawnSync(python, ['-X', 'utf8', '-c', code, ...args], { cwd: root, windowsHide: true, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error)); return JSON.parse(result.stdout);
}
const imageInfo = file => py('import sys,json,hashlib\nfrom PIL import Image,ImageCms\nfrom io import BytesIO\nwith Image.open(sys.argv[1]) as im:\n im.load(); profile=im.info.get("icc_profile"); assert profile,"Missing ICC"\n icc=ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(profile))).strip(); assert "srgb" in icc.lower()\n print(json.dumps(dict(size=list(im.size),format=im.format,icc=icc,pixels=hashlib.sha256(im.convert("RGBA").tobytes()).hexdigest())))', [file]);
const done = (id, expected = 'SUCCEEDED') => until(async () => {
  const j = await api('/jobs/' + id);
  if (!['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(j.state)) return false;
  assert.equal(j.state, expected, JSON.stringify(j)); return j;
}, 600000);
async function batchDone(batch, successes = batch.items.length) {
  const current = await until(async () => { const b = await api('/export-batches/' + batch.id); return b.items.every(i => ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(i.state)) && b; }, 900000);
  assert.equal(current.items.filter(i => i.state === 'SUCCEEDED').length, successes, JSON.stringify(current)); return current;
}
async function artifact(item, name) {
  const job = await done(item.jobId), a = job.artifacts.find(x => x.role === 'EXPORT'); assert.ok(a);
  const response = await fetch(base + '/api/v1/artifacts/' + a.id + '/content', { signal: AbortSignal.timeout(60000) }); assert.equal(response.status, 200);
  const file = path.join(runDir, name), bytes = Buffer.from(await response.arrayBuffer()); fs.writeFileSync(file, bytes);
  assert.equal(hash(file), a.sha256); assert.equal(bytes.length, a.size);
  const image = imageInfo(file); assert.equal(image.format, 'PNG'); assert.deepEqual(image.size, [a.width, a.height]);
  return { file, artifact: a, image, revisionId: item.revisionId };
}
async function exportOne(photo, name) {
  const batch = await api('/export-batches', 'POST', { projectId: photo.projectId, items: [{ photoId: photo.id, revisionId: photo.currentRevisionId }], options: { format: 'PNG', quality: 95 } });
  return artifact(batch.items[0], name);
}
const draft = id => page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:' + id) || 'null'), id);
async function loaded() {
  await expect(page.locator('.result-pane img')).toBeVisible({ timeout: 60000 });
  await expect.poll(() => page.locator('.result-pane img').evaluate(i => i.complete && i.naturalWidth > 1), { timeout: 60000 }).toBe(true);
}
async function open(photo, mode = 'studio') {
  // A hash-only goto keeps the old SPA and its nonce alive after a server restart.
  // This scenario reopens the web app; live-tab nonce recovery is a separate case.
  await page.goto('about:blank');
  await page.goto(base + '/#/' + mode + '/' + photo.projectId + '?photoId=' + photo.id); await loaded();
}
async function closeDialog() { await page.getByRole('dialog').getByRole('button', { name: '关闭对话框' }).click(); }
async function setExposure(value) {
  if (!(await page.getByLabel('曝光数值').isVisible())) await page.locator('.inspector-panel').getByRole('button', { name: '调色', exact: true }).click();
  await page.getByLabel('曝光数值').fill(String(value)); await page.getByLabel('曝光数值').press('Tab');
}
async function save(photo) {
  const previous = (await api('/photos/' + photo.id)).currentRevisionId;
  await page.getByRole('button', { name: '保存版本', exact: true }).click();
  return until(async () => { const p = await api('/photos/' + photo.id); return p.currentRevisionId !== previous && p; });
}
async function waitDraftPreview(photo) {
  return until(async () => {
    const d = await draft(photo.id); if (!d) return false;
    const t = report.previewTickets.findLast(t => t.photoId === photo.id && t.request.draftHash === d.draftHash);
    if (!t) return false;
    const j = await api('/jobs/' + t.ticket.jobId);
    if (j.state === 'FAILED') throw Error(JSON.stringify(j)); if (j.state !== 'SUCCEEDED') return false;
    assert.equal(j.photoId, photo.id); assert.equal(j.request.draftHash, d.draftHash); assert.equal(j.request.renderKey, t.ticket.renderKey);
    assert.equal(j.revisionId, d.basisRevisionId); assert.equal(t.ticket.previewQuality, 'EXACT');
    const a = j.artifacts.find(x => x.role === 'PREVIEW');
    return a && (await page.locator('.result-pane img').getAttribute('src'))?.includes(a.id) && { draftHash: d.draftHash, renderKey: t.ticket.renderKey, artifactId: a.id };
  }, 600000);
}
async function exportSelected() {
  await page.locator('.filmstrip').getByRole('button', { name: '全选', exact: true }).click();
  await expect(page.locator('.filmstrip-info')).toContainText('已选 20 / 20');
  await page.locator('.export-button').click(); await page.getByLabel('文件格式').selectOption('PNG');
  const waiting = page.waitForResponse(r => r.url().endsWith('/api/v1/export-batches') && r.request().method() === 'POST', { timeout: 180000 });
  await page.getByRole('button', { name: '开始导出', exact: true }).click();
  const response = await waiting; assert.ok(response.ok(), await response.text());
  const batch = (await response.json()).data; assert.equal(batch.items.length, 20); return batch;
}
async function showTasks() {
  if (!(await page.getByRole('dialog', { name: '任务中心', exact: true }).isVisible())) await page.getByRole('button', { name: /^任务/ }).first().click();
}
async function zip(batch, name, photos) {
  await showTasks();
  const card = page.locator('[data-batch-id="' + batch.id + '"]');
  const link = card.getByRole('button', { name: /一键下载 ZIP/ }).or(card.getByRole('link', { name: /一键下载 ZIP/ }));
  await expect(link).toBeEnabled({ timeout: 60000 });
  const waiting = page.waitForEvent('download'); await link.click(); const download = await waiting;
  const file = path.join(runDir, name + '.zip'); await download.saveAs(file); assert.equal(await download.failure(), null);
  const evidence = path.join(runDir, name + '-zip.json'); fs.writeFileSync(evidence, JSON.stringify({ file, batch }));
  const verified = spawnSync(python, ['-X', 'utf8', path.join(root, 'scripts/verify-export-zip.py'), evidence], { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 180000 });
  assert.equal(verified.status, 0, verified.stderr || String(verified.error));
  const dimensions = Object.fromEntries(photos.map(p => [p.id, [p.width, p.height]]));
  const images = py('import sys,json,zipfile\nfrom io import BytesIO\nfrom PIL import Image,ImageCms\ninfo=json.load(open(sys.argv[1],encoding="utf-8")); sizes=json.loads(sys.argv[2]); result=[]\nwith zipfile.ZipFile(info["file"]) as z:\n for item in info["batch"]["items"]:\n  if item["state"]!="SUCCEEDED": continue\n  with Image.open(BytesIO(z.read(item["outputName"]))) as im:\n   im.load(); assert im.format=="PNG"; assert list(im.size)==sizes[item["photoId"]]\n   profile=im.info.get("icc_profile"); assert profile; assert "srgb" in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(profile))).lower()\n   result.append(dict(photoId=item["photoId"],size=list(im.size)))\nprint(json.dumps(result))', [evidence, JSON.stringify(dimensions)]);
  await closeDialog(); return { file: relative(file), sha256: hash(file), archive: JSON.parse(verified.stdout), images };
}
async function importApi(project, files, key = randomUUID(), groupName = 'R35 workflow') {
  const form = new FormData();
  for (const file of files) form.append('files', new Blob([fs.readFileSync(file)]), path.basename(file));
  form.append('groupName', groupName);
  const response = await fetch(base + '/api/v1/projects/' + project + '/imports', { method: 'POST', headers: { 'X-Studio-Nonce': nonce, 'Idempotency-Key': key }, body: form, signal: AbortSignal.timeout(90000) });
  const json = await response.json(); assert.ok(response.ok, JSON.stringify(json)); return json.data;
}
const ticketsPending = new Set();
let photos, target, initial, referenceBatch, frozen, revisionA, revisionB, revisionC, referenceA;
try {
  assert.equal(process.platform, 'win32', 'This bounded harness uses Windows Edge/CIM lifecycle verification');
  await portFree(); // Reject the occupied port before reading state or contacting an existing service.
  dataBefore = fingerprint(path.join(root, 'data')); sourceBefore = hashes(sourceFiles); runtimeBefore = runtimeIdentity();
  const rawManifest = JSON.parse(fs.readFileSync(path.join(root, 'verification/r23-samples/manifest.json'), 'utf8'));
  const rawSource = rawManifest.samples.find(x => x.localPath === sourceFiles[0]);
  assert.equal(rawSource?.status, 'downloaded'); assert.equal(rawSource.license, 'CC0 1.0');
  assert.equal(sourceBefore[sourceFiles[0]], rawSource.sha256); assert.equal(rawSource.sha256, rawSource.expectedSha256);
  report.fixtures = { raw: rawSource, ordinary: [{ path: sourceFiles[1], author: 'NASA / Eileen Collins', license: 'public domain / no known copyright restrictions' }, { path: sourceFiles[2], author: 'Rachel Michetti / Pikolo Espresso Bar', license: 'CC0' }], licenseEvidence: 'assets/samples/README.md' };
  report.isolation = { productionBefore: dataBefore, sourceBefore, runtimeBefore, workerMemoryMB: 2048, ompThreads: 4, openblasThreads: 1 };
  const fixtures = path.join(runDir, 'fixtures'); fs.mkdirSync(fixtures);
  const generated = py('import sys,json,shutil\nfrom pathlib import Path\nfrom PIL import Image,ImageDraw,ImageOps\nout=Path(sys.argv[1]); sources=[Path(sys.argv[2]),Path(sys.argv[3])]; rows=[]\nfor i in range(16):\n with Image.open(sources[i%2]) as src:\n  im=src.convert("RGB"); im.thumbnail((320,220)); ImageDraw.Draw(im).rectangle((i*3,0,i*3+12,12),fill=(i*13,40,90))\n  p=out/("derived-%02d"%i+(".jpg" if i%2 else ".png")); options={}\n  if i==1:\n   exif=Image.Exif(); exif[274]=6; options["exif"]=exif\n  im.save(p,**options); rows.append(str(p))\ndup=out/"duplicate"; dup.mkdir(); shutil.copyfile(sources[1],dup/sources[1].name)\nprint(json.dumps(dict(derived=rows,duplicate=str(dup/sources[1].name))))', [fixtures, path.join(root, sourceFiles[1]), path.join(root, sourceFiles[2])]);
  const files = [path.join(root, sourceFiles[0]), path.join(root, sourceFiles[1]), path.join(root, sourceFiles[2]), ...generated.derived, generated.duplicate];
  assert.equal(files.length, 20);
  const invalid = path.join(fixtures, 'invalid.txt'), empty = path.join(fixtures, 'empty.png'), broken = path.join(fixtures, 'corrupt.nef');
  fs.writeFileSync(invalid, 'R35 unsupported format'); fs.writeFileSync(empty, ''); fs.writeFileSync(broken, 'R35 intentionally invalid RAW\0');
  fixtureBefore = fingerprint(fixtures);
  report.inputs = files.map((file, i) => ({ index: i, file: relative(file), sha256: hash(file) }));
  report.inputCounts = { total: 20, raw: 1, builtinPng: 2, derivedJpeg: 8, derivedPng: 8, duplicatePng: 1, independentPhotographs: 3 };
  logFd = fs.openSync(path.join(runDir, 'launcher.log'), 'a'); await start();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  // The test may use only loopback HTTP, local browser URLs and local files supplied above.
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort('blockedbyclient'));
  page = await context.newPage(); page.setDefaultTimeout(30000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('response', response => {
    const match = new URL(response.url()).pathname.match(/\/photos\/([^/]+)\/draft-previews$/);
    if (!match || !response.ok()) return;
    const work = response.json().then(json => report.previewTickets.push({ photoId: match[1], request: response.request().postDataJSON(), ticket: json.data })).catch(error => report.pageErrors.push('Preview response parse: ' + error));
    ticketsPending.add(work); work.finally(() => ticketsPending.delete(work));
  });
  await check('A01 单张导入与坏 RAW 的明确失败（独立辅助项目）', async () => {
    const p = await api('/projects', 'POST', { name: 'R35 single and corrupt import' });
    const one = await importApi(p.id, [path.join(root, sourceFiles[2])]); assert.equal(one.photoIds.length, 1); await done(one.ingestJobIds[0]);
    const good = await api('/photos/' + one.photoIds[0]); assert.equal(good.importState, 'READY');
    const bad = await importApi(p.id, [broken]); const failure = await done(bad.ingestJobIds[0], 'FAILED');
    assert.equal(failure.errorCode, 'RAW_DECODE_FAILED'); const badPhoto = await api('/photos/' + bad.photoIds[0]);
    assert.equal(badPhoto.importState, 'FAILED'); assert.ok(!badPhoto.previewArtifactId);
    report.expectedFailures.push({ photoId: badPhoto.id, jobId: failure.id, errorCode: failure.errorCode });
    return { singlePhoto: good.id, corruptPhoto: badPhoto.id, errorCode: failure.errorCode, channel: 'real API/worker' };
  });
  await check('A01/A14 UI 非法、空文件、21图拒绝；20图含重复文件真实导入', async () => {
    await page.goto(base); await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
    const dialog = page.getByRole('dialog'); await page.getByLabel('项目名称').fill('R35 final-build workflow');
    const input = dialog.locator('input[type=file]'); let importRequests = 0;
    const listener = request => { if (/\/projects\/[^/]+\/imports$/.test(new URL(request.url()).pathname) && request.method() === 'POST') importRequests++; };
    page.on('request', listener);
    for (const [inputFiles, message] of [[[invalid], '格式不支持'], [[empty], '文件为空'], [[...files, path.join(root, sourceFiles[1])], '每次请选择 1–20 张']]) {
      await input.setInputFiles(inputFiles); await dialog.getByRole('button', { name: '导入照片', exact: true }).click();
      await expect(dialog).toContainText(message); assert.equal(importRequests, 0);
    }
    await input.setInputFiles(files);
    const waiting = page.waitForResponse(r => /\/projects\/[^/]+\/imports$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: '导入照片', exact: true }).click();
    const response = await waiting; assert.ok(response.ok(), await response.text()); const imported = (await response.json()).data;
    projectId = new URL(response.url()).pathname.match(/\/projects\/([^/]+)\/imports$/)[1];
    assert.equal(importRequests, 1); page.off('request', listener);
    assert.equal(imported.photoIds.length, 20); assert.equal(imported.ingestJobIds.length, 20); assert.deepEqual(imported.rejected, []);
    await expect(dialog.locator('.import-results p')).toHaveCount(20); await dialog.getByRole('button', { name: '完成', exact: true }).click();
    for (const id of imported.ingestJobIds) await done(id);
    photos = []; for (const id of imported.photoIds) photos.push(await api('/photos/' + id));
    for (const p of photos) { assert.equal(p.importState, 'READY'); assert.ok(p.thumbnailArtifactId && p.previewArtifactId && p.currentRevisionId); }
    const duplicate = photos.filter(p => p.displayName === 'coffee.png'); assert.equal(duplicate.length, 2); assert.notEqual(duplicate[0].id, duplicate[1].id);
    const repeat = await importApi(projectId, files, response.request().headers()['idempotency-key'], '本次导入');
    assert.deepEqual(repeat, imported); assert.equal((await api('/projects/' + projectId + '/photos')).items.length, 20);
    initial = structuredClone(photos); target = photos[1]; await open(target);
    const thumbs = page.locator('.filmstrip .thumbnail-image img'); await expect(thumbs).toHaveCount(20);
    await expect.poll(() => thumbs.evaluateAll(imgs => imgs.every(i => i.complete && i.naturalWidth > 1)), { timeout: 60000 }).toBe(true);
    return { count: 20, duplicatePolicy: 'accepted as two independent photos; no content deduplication', idempotentReplaySameIds: true, invalidInputsNoRequest: true };
  });
  await check('A02 真 RAW 全分辨率独立核对；普通 JPEG EXIF6 方向', async () => {
    const raw = photos[0]; assert.equal(raw.isRaw, true); assert.equal(raw.metadata.colorPolicy, 'camera-wb-linear-srgb16');
    const output = await exportOne(raw, 'raw-baseline.png');
    const oracle = py('import sys,json,importlib.util\nspec=importlib.util.spec_from_file_location("r23",sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\nprint(json.dumps(m.Acceptance.oracle(None,sys.argv[2],sys.argv[3])))', [path.join(root, 'scripts/verify-r23-raw.py'), files[0], output.file]);
    assert.deepEqual(output.image.size, [raw.width, raw.height]);
    const rotated = photos.find(p => p.displayName === 'derived-01.jpg'); assert.ok(rotated);
    const expectedSize = py('import sys,json\nfrom PIL import Image,ImageOps\nwith Image.open(sys.argv[1]) as im:\n assert im.getexif().get(274)==6\n print(json.dumps(list(ImageOps.exif_transpose(im).size)))', [generated.derived[1]]);
    assert.deepEqual([rotated.width, rotated.height], expectedSize);
    return { raw: oracle, rawExport: output.image, jpegExif6: expectedSize, cameraCount: 1 };
  });
  await check('A04/A18 预设即时草稿、连续调色、切图隔离、最后精确预览身份', async () => {
    if (!(await page.getByLabel('曝光数值').isVisible())) await page.getByRole('button', { name: '基础调色', exact: true }).click();
    await page.getByText('调色建议与滤镜', { exact: true }).click(); const panel = page.locator('.color-looks-panel');
    await panel.getByRole('button', { name: '暖调日光', exact: true }).click(); await panel.getByLabel('滤镜强度数值').fill('50');
    await until(async () => (await draft(target.id))?.recipe.colorNodes[0].params.temperatureOffset === 0.125);
    await panel.getByRole('button', { name: '收起调色建议与滤镜', exact: true }).click();
    await page.getByLabel('草稿预览质量').selectOption('EXACT');
    for (const value of [.35, .55, .65]) await setExposure(value);
    await until(async () => (await draft(target.id))?.recipe.colorNodes[0].params.exposureEv === .65);
    const intended = structuredClone((await draft(target.id)).recipe);
    await page.locator('.filmstrip').getByRole('button', { name: '打开 derived-00.png', exact: true }).click(); await loaded();
    assert.equal(await draft(photos[3].id), null);
    await page.locator('.filmstrip').getByRole('button', { name: '打开 astronaut.png', exact: true }).click(); await loaded();
    assert.deepEqual((await draft(target.id)).recipe, intended); const preview = await waitDraftPreview(target);
    assert.equal((await api('/photos/' + target.id + '/revisions')).items.length, 1);
    return { preview, automaticFormalHistory: false, forcedOutOfOrderResponses: false };
  });
  await check('A18 20图批量调色、保留每图source/构图、导出时统一保存', async () => {
    const desired = (await draft(target.id)).recipe;
    await page.locator('.filmstrip').getByRole('button', { name: '全选', exact: true }).click();
    await page.locator('.filmstrip').getByRole('button', { name: '批量调色', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认应用', exact: true }).click();
    await until(async () => { for (const p of photos) if (!(await draft(p.id))) return false; return true; }, 240000);
    for (const p of photos) {
      const d = await draft(p.id); assert.deepEqual(d.recipe.colorNodes, desired.colorNodes);
      assert.deepEqual(d.recipe.source, p.currentRevision.recipe.source); assert.deepEqual(d.recipe.framing, p.currentRevision.recipe.framing);
      assert.deepEqual(d.recipe.localAdjustments, p.currentRevision.recipe.localAdjustments);
    }
    referenceBatch = await batchDone(await exportSelected());
    for (const item of referenceBatch.items) {
      const p = await api('/photos/' + item.photoId); assert.equal(item.revisionId, p.currentRevisionId);
      assert.deepEqual(p.currentRevision.recipe.colorNodes, desired.colorNodes); assert.equal(await draft(p.id), null);
      assert.equal((await api('/photos/' + p.id + '/revisions')).items.length, 2);
    }
    revisionA = await api('/photos/' + target.id); referenceA = await artifact(referenceBatch.items.find(i => i.photoId === target.id), 'reference-A.png');
    const archive = await zip(referenceBatch, 'reference-20', photos);
    return { saved: 20, perPhotoSourceAndFramingPreserved: true, archive };
  });
  await check('A11/A12 队列无worker时编辑B；重启执行冻结A的20图导出', async () => {
    await stop(); await start(true); await open(revisionA);
    frozen = await exportSelected(); for (const item of frozen.items) assert.equal(item.state, 'QUEUED');
    const originalRevisions = Object.fromEntries(referenceBatch.items.map(i => [i.photoId, i.revisionId]));
    for (const item of frozen.items) assert.equal(item.revisionId, originalRevisions[item.photoId]);
    const early = await fetch(base + '/api/v1/export-batches/' + frozen.id + '/download'); assert.equal(early.status, 409); assert.equal((await early.json()).error.code, 'BATCH_NOT_READY');
    await closeDialog(); await setExposure(-.8); revisionB = await save(target);
    assert.equal(revisionB.currentRevision.parentId, revisionA.currentRevisionId);
    const waiting = await api('/export-batches/' + frozen.id);
    for (const item of waiting.items) {
      assert.equal(item.state, 'QUEUED'); assert.equal(item.revisionId, originalRevisions[item.photoId]);
      const j = await api('/jobs/' + item.jobId); assert.equal(j.revisionId, item.revisionId);
      const original = await api('/photos/' + item.photoId + '/revisions');
      assert.deepEqual(j.request.recipe, original.items.find(r => r.id === item.revisionId).recipe);
    }
    const queuedEvidence = waiting.items.map(i => ({ photoId: i.photoId, revisionId: i.revisionId, jobId: i.jobId, state: i.state }));
    await stop(); await start(); frozen = await batchDone(frozen); await open(revisionB);
    assert.equal((await api('/photos/' + target.id)).currentRevisionId, revisionB.currentRevisionId);
    const resultA = await artifact(frozen.items.find(i => i.photoId === target.id), 'frozen-A.png');
    assert.equal(resultA.image.pixels, referenceA.image.pixels);
    const resultB = await exportOne(revisionB, 'current-B.png'); assert.notEqual(resultB.image.pixels, referenceA.image.pixels);
    const archive = await zip(frozen, 'frozen-20', photos);
    return { queuedEvidence, editedRevisionB: revisionB.currentRevisionId, frozenPixelEqualsReferenceA: true, currentBHasDifferentPixels: true, archive };
  });
  await check('A03 历史A→B→撤销A→C，保留分支并显式恢复B/C', async () => {
    if (!(await page.locator('.history-panel').isVisible())) await page.getByRole('button', { name: '编辑历史', exact: true }).click();
    await page.locator('.history-panel').getByRole('button', { name: '撤销', exact: true }).click();
    await until(async () => (await api('/photos/' + target.id)).currentRevisionId === revisionA.currentRevisionId);
    await setExposure(.15); revisionC = await save(target);
    assert.equal(revisionC.currentRevision.parentId, revisionA.currentRevisionId);
    const history = (await api('/photos/' + target.id + '/revisions')).items;
    for (const p of [initial[1], revisionA, revisionB, revisionC]) assert.ok(history.some(r => r.id === p.currentRevisionId));
    assert.equal(history.find(r => r.id === revisionB.currentRevisionId).parentId, revisionA.currentRevisionId);
    for (const p of [revisionB, revisionC]) {
      if (!(await page.locator('.history-panel').isVisible())) await page.getByRole('button', { name: '编辑历史', exact: true }).click();
      await page.locator('.history-tree').getByRole('button').filter({ hasText: '版本 ' + p.currentRevision.seq + ' ·' }).click();
      await until(async () => (await api('/photos/' + target.id)).currentRevisionId === p.currentRevisionId);
      assert.deepEqual((await api('/photos/' + target.id)).currentRevision.recipe, p.currentRevision.recipe);
    }
    return { history: history.map(r => ({ id: r.id, seq: r.seq, parentId: r.parentId, recipeHash: r.recipeHash })), branchCParent: revisionA.currentRevisionId };
  });
  await check('A13 20项隔离缺图故障：19成功可ZIP，仅重试失败项', async () => {
    // R1 release verifier's fault injection, restricted to this generated data root.
    const originals = path.join(runDir, 'data/originals'), wanted = report.inputs[3].sha256;
    const candidates = Object.entries(fingerprint(originals)).filter(([, sha]) => sha === wanted).map(([name]) => path.resolve(originals, name));
    assert.equal(candidates.length, 1); const source = candidates[0], hidden = source + '.r35-fault';
    const rel = path.relative(path.resolve(originals), source); assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel)); assert.ok(!fs.existsSync(hidden));
    let failed;
    fs.renameSync(source, hidden);
    try { failed = await batchDone(await exportSelected(), 19); }
    finally { fs.renameSync(hidden, source); }
    assert.equal(hash(source), wanted);
    const failedItems = failed.items.filter(i => i.state === 'FAILED'); assert.equal(failedItems.length, 1); assert.equal(failedItems[0].photoId, photos[3].id);
    const failedJob = await api('/jobs/' + failedItems[0].jobId); assert.ok(failedJob.errorCode); report.expectedFailures.push({ jobId: failedJob.id, errorCode: failedJob.errorCode });
    const partial = await zip(failed, 'partial-19', photos);
    await showTasks(); await page.locator('[data-batch-id="' + failed.id + '"]').getByRole('button', { name: '重试', exact: true }).click();
    const retried = await until(async () => { const b = await api('/export-batches/' + failed.id); return b.items.every(i => i.state === 'SUCCEEDED') && b; }, 900000);
    for (const item of failed.items) {
      const next = retried.items.find(i => i.photoId === item.photoId);
      assert.equal(next.revisionId, item.revisionId);
      if (item.state === 'FAILED') assert.notEqual(next.jobId, item.jobId); else assert.equal(next.jobId, item.jobId);
    }
    const complete = await zip(retried, 'retry-20', photos);
    return { failureCode: failedJob.errorCode, partial, complete, retainedSuccessfulJobs: 19 };
  });
  await check('A03/A17 当前v3数据重启一致、双模式共用版本、最终像素一致', async () => {
    const before = await api('/photos/' + target.id), history = await api('/photos/' + target.id + '/revisions');
    const image = await exportOne(before, 'history-C.png');
    const states = []; for (const p of photos) { const q = await api('/photos/' + p.id); states.push({ id: q.id, revision: q.currentRevisionId, recipe: q.currentRevision.recipe }); }
    await stop(); await start(); await open(before, 'creative');
    assert.equal((await api('/projects/' + projectId + '/photos')).items.length, 20);
    for (const prior of states) { const now = await api('/photos/' + prior.id); assert.equal(now.currentRevisionId, prior.revision); assert.deepEqual(now.currentRevision.recipe, prior.recipe); }
    assert.deepEqual(await api('/photos/' + target.id + '/revisions'), history);
    await page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '专业工作室', exact: true }).click(); await loaded();
    assert.equal((await api('/photos/' + target.id)).currentRevisionId, before.currentRevisionId);
    const after = await exportOne(await api('/photos/' + target.id), 'history-C-restarted.png'); assert.equal(after.image.pixels, image.image.pixels);
    const recoveredBatch = await api('/export-batches/' + frozen.id); assert.deepEqual(recoveredBatch.items.map(i => [i.photoId, i.revisionId, i.jobId, i.state]), frozen.items.map(i => [i.photoId, i.revisionId, i.jobId, i.state]));
    return { persistedPhotos: 20, historyVersions: history.items.length, pixelsIdentical: true, frozenBatchRecovered: true, databaseMigrationTested: false };
  });
  await Promise.all([...ticketsPending]); assert.deepEqual(report.pageErrors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = error.stack || String(error);
  if (page && !page.isClosed()) try { await page.screenshot({ path: path.join(runDir, 'failure.png') }); } catch {}
} finally {
  try { if (browser) await browser.close(); } catch (error) { report.status = 'failed'; report.browserCleanupError = String(error); }
  try { await stop(); } catch (error) { report.status = 'failed'; report.serviceCleanupError = String(error); }
  if (logFd !== undefined) fs.closeSync(logFd);
  for (const [name, before, after] of [
    ['productionDataUnchanged', dataBefore, () => fingerprint(path.join(root, 'data'))],
    ['sourcesUnchanged', sourceBefore, () => hashes(sourceFiles)],
    ['runtimeUnchanged', runtimeBefore, runtimeIdentity],
    ['generatedFixturesUnchanged', fixtureBefore, () => fingerprint(path.join(runDir, 'fixtures'))],
  ]) {
    if (before === undefined) continue;
    try { assert.deepEqual(after(), before); report[name] = true; }
    catch (error) { report[name] = false; report.status = 'failed'; (report.integrityErrors ??= []).push({ name, error: String(error) }); }
  }
  report.finishedAt = new Date().toISOString(); writeReport();
}
console.log('R35 workflow: ' + report.status + '\n' + reportFile);
if (report.status !== 'passed') process.exitCode = 1;
