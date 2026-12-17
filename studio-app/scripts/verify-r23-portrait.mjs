import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Sequential production UI -> CPU worker -> saved revision -> lossless export.
// No desktop app, visible browser, network image upload or production user data.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const { values: options } = parseArgs({ options: { only: { type: 'string', multiple: true }, 'report-name': { type: 'string', default: 'r23-portrait-quality.json' } } });
assert.match(options['report-name'], /^r23-[a-z0-9-]+\.json$/, 'Unsafe report filename');
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'r23-portrait-' + Date.now());
const evidenceDir = path.join(root, 'verification/r23-portrait-quality');
const imageScript = path.join(root, 'scripts/r23-quality-images.py');
fs.mkdirSync(runDir, { recursive: true });
fs.mkdirSync(evidenceDir, { recursive: true });
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fingerprint(directory) {
  if (!fs.existsSync(directory)) return {};
  const files = {};
  function walk(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files[path.relative(directory, file).replaceAll('\\', '/')] = hash(file);
    }
  }
  walk(directory);
  return files;
}
const userDataBefore = fingerprint(path.join(root, 'data'));
const relative = file => path.relative(root, file).replaceAll('\\', '/');
const report = {
  startedAt: new Date().toISOString(), status: 'running', runDirectory: relative(runDir),
  scope: 'Real high-resolution licensed portraits in both modes; finite-scene evaluation, not complete M2 quality signoff',
  checks: [], records: [], pageErrors: [], unexpectedHttpErrors: [],
};
let launcher, browser, page, logFd, nonce, projectId;
const tickets = [];
const writeReport = () => fs.writeFileSync(path.join(root, 'verification', options['report-name']), JSON.stringify(report, null, 2) + '\n');
async function api(route, method = 'GET', body, headers = {}) {
  const response = await fetch(base + '/api/v1' + route, {
    method, headers: { ...(nonce ? { 'X-Studio-Nonce': nonce } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30000),
  });
  const json = await response.json();
  assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(json)}`);
  return json.data;
}
const post = (route, body, version) => api(route, 'POST', body, {
  'Idempotency-Key': randomUUID(), ...(version === undefined ? {} : { 'If-Match': '"' + version + '"' }),
});
async function until(fn, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (launcher && launcher.exitCode !== null) throw new Error('Isolated service stopped; inspect launcher.log');
    const value = await fn();
    if (value) return value;
    await delay(200);
  }
  throw new Error('Timed out waiting for condition');
}
const finished = id => until(async () => {
  const job = await api('/jobs/' + id);
  if (['FAILED', 'CANCELLED'].includes(job.state)) throw new Error(JSON.stringify(job));
  return job.state === 'SUCCEEDED' && job;
}, 420000);
function images(...args) {
  const result = spawnSync(python, [imageScript, ...args], { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 240000 });
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
  return JSON.parse(result.stdout.trim());
}
async function download(artifact, destination) {
  const response = await fetch(base + artifact.url, { signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200);
  fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
  assert.equal(hash(destination), artifact.sha256, 'Artifact hash mismatch');
  return destination;
}
async function exported(photoId, revisionId, destination) {
  const batch = await post('/export-batches', { projectId, items: [{ photoId, revisionId }], options: { format: 'PNG', quality: 95 } });
  const job = await finished(batch.items[0].jobId);
  const artifact = job.artifacts.find(item => item.role === 'EXPORT');
  assert.ok(artifact, 'Missing export artifact');
  return download(artifact, destination);
}
const draft = id => page.evaluate(photoId => JSON.parse(localStorage.getItem('tart:draft:' + photoId) || 'null'), id);
async function loaded() {
  await expect(page.locator('.result-pane img')).toBeVisible({ timeout: 60000 });
  await expect.poll(() => page.locator('.result-pane img').evaluate(image => image.complete && image.naturalWidth > 1), { timeout: 60000 }).toBe(true);
}

try {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('Port 8080 occupied; existing service preserved')));
    server.listen(8080, '127.0.0.1', () => server.close(resolve));
  });
  report.oracleSelftest = images('selftest');
  const prepared = images('prepare', path.join(runDir, 'fixtures'));
  const allFixtures = JSON.parse(fs.readFileSync(prepared.manifest, 'utf8')).fixtures;
  const fixtures = allFixtures.filter(item => !options.only || options.only.includes(path.basename(item.file)));
  assert.ok(fixtures.length, 'No requested portrait fixtures');
  if (options.only) assert.ok(options.only.every(name => fixtures.some(item => path.basename(item.file) === name)), 'Unknown portrait fixture');
  report.independentSourceCount = new Set(fixtures.map(item => item.sourceId)).size;
  report.syntheticVariantCount = fixtures.filter(item => item.synthetic).length;
  const runtimeFiles = ['backend/target/studio-backend-0.1.0.jar', 'worker/requirements.txt', 'worker/requirements-face.txt', 'worker/requirements-landmarks.txt',
    ...fs.readdirSync(path.join(root, 'worker/studio_worker')).filter(name => name.endsWith('.py')).map(name => 'worker/studio_worker/' + name),
    ...fs.readdirSync(path.join(root, 'worker/models')).filter(name => fs.statSync(path.join(root, 'worker/models', name)).isFile()).map(name => 'worker/models/' + name)];
  report.runtimeFileHashes = Object.fromEntries(runtimeFiles.map(file => [file, hash(path.join(root, file))]));
  logFd = fs.openSync(path.join(runDir, 'launcher.log'), 'a');
  const workerEnv = { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data'), STUDIO_WORKER_MEMORY_MB: '2048', OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '1' };
  for (const key of ['STUDIO_MAX_PIXELS', 'STUDIO_MAX_FILE_MB', 'STUDIO_JOB_TIMEOUT_SECONDS']) delete workerEnv[key];
  report.resourceOverrides = { STUDIO_WORKER_MEMORY_MB: 2048 };
  launcher = spawn(process.execPath, [path.join(root, 'scripts/start.mjs')], {
    cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd], env: workerEnv,
  });
  await until(async () => {
    try { return (await api('/system/health')).workerOnline; } catch (error) { if (error.cause?.code === 'ECONNREFUSED') return false; throw error; }
  }, 90000);
  ({ nonce } = await api('/system/bootstrap'));
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('response', response => {
    const url = response.url();
    // Only an empty latest-record GET may legitimately return 404.
    if (response.status() >= 400) {
      const item = { url, status: response.status(), method: response.request().method() };
      const emptyLatest = item.status === 404 && item.method === 'GET' && /^\/api\/v1\/photos\/[a-f0-9-]+\/face-(detections|landmarks)$/.test(new URL(url).pathname);
      if (emptyLatest) report.expectedCacheMisses = [...(report.expectedCacheMisses ?? []), item];
      else report.unexpectedHttpErrors.push(item);
    }
    if (/\/draft-previews$/.test(url) && response.ok()) {
      void response.json().then(body => tickets.push({ url, ticket: body.data, request: response.request().postDataJSON() })).catch(error => report.pageErrors.push(error.message));
    }
  });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '新建项目并导入' }).click();
  await page.getByLabel('项目名称').fill('R23 自然美颜有限质量矩阵');
  await page.locator('input[type=file]').setInputFiles(fixtures.map(item => item.file));
  await page.getByRole('dialog').getByRole('button', { name: '导入照片', exact: true }).click();
  await expect(page.getByRole('button', { name: '完成', exact: true })).toBeVisible({ timeout: 420000 });
  projectId = (await api('/projects')).items[0].id;
  const photos = await until(async () => {
    const items = (await api('/projects/' + projectId + '/photos')).items;
    return items.length === fixtures.length && items.every(item => item.importState === 'READY') && items;
  });
  await page.getByRole('button', { name: '完成', exact: true }).click();
  report.projectId = projectId;
  const cases = fixtures.flatMap(fixture => ['studio', 'creative'].map(mode => ({ ...fixture, id: fixture.id + '-' + mode, mode })));
  for (const [index, fixture] of cases.entries()) {
    const started = Date.now();
    const photo = photos.find(item => item.displayName === path.basename(fixture.file));
    assert.ok(photo, fixture.id);
    const mode = fixture.mode;
    console.log(`检查 ${index + 1}/${cases.length} · ${fixture.id} · ${mode}`);
    await page.goto(base + '/#/' + mode + '/' + projectId + '?photoId=' + photo.id, { waitUntil: 'networkidle' });
    // The previous case creates a reference revision through the API; reload
    // to refresh the editor's revision basis instead of reusing its SPA store.
    if (index > 0) await page.reload({ waitUntil: 'networkidle' });
    await loaded();
    if (mode === 'studio') {
      const portrait = page.getByRole('button', { name: '人像精修', exact: true });
      if (await portrait.getAttribute('aria-expanded') !== 'true') await portrait.click();
    } else {
      await page.getByRole('button', { name: '美颜', exact: true }).first().click();
    }
    await expect(page.getByTestId('beauty-natural')).toBeEnabled({ timeout: 60000 });
    await page.getByTestId('beauty-natural').click();
    const value = await until(async () => {
      const current = await draft(photo.id);
      return current?.recipe.localAdjustments?.length === 1 && current.recipe.localAdjustments[0].params?.amount === .26 && current;
    }, 420000);
    const recipe = value.recipe;
    const layer = recipe.localAdjustments[0];
    assert.equal(layer.mask.kind, 'PROTECTED_RADIAL');
    assert.equal(layer.mask.features.length, 3);
    await page.getByTestId('preview-quality').selectOption('EXACT');
    const preview = await until(async () => {
      const candidate = tickets.findLast(item => item.url.includes('/photos/' + photo.id + '/') && item.request.draftHash === value.draftHash && item.ticket.previewQuality === 'EXACT');
      if (!candidate) return false;
      const job = await api('/jobs/' + candidate.ticket.jobId);
      if (job.state === 'FAILED') throw new Error(JSON.stringify(job));
      const artifact = job.artifacts.find(item => item.role === 'PREVIEW');
      if (job.state !== 'SUCCEEDED' || !artifact || !(await page.locator('.result-pane img').getAttribute('src'))?.includes(artifact.id)) return false;
      return { artifact, jobId: job.id, quality: candidate.ticket.previewQuality };
    }, 420000);
    await loaded();
    await expect(page.getByTestId('preview-quality-current')).toContainText('精确');
    assert.deepEqual((await draft(photo.id)).recipe, recipe, 'Preview quality switch changed recipe');
    const detection = await api('/photos/' + photo.id + '/face-landmarks');
    assert.equal(detection.detection.faces.length, 1, fixture.id + ': expected one face');
    const sample = layer.params.skinRange;
    assert.ok([205, 425].some(index => {
      const point = detection.detection.faces[0].mesh[index];
      return point[0] === sample.sampleX && point[1] === sample.sampleY;
    }), 'Expected the sample on an actual cheek, not the midpoint');
    const previous = (await api('/photos/' + photo.id)).currentRevisionId;
    await page.getByRole('button', { name: '保存版本', exact: true }).click();
    const saved = await until(async () => {
      const current = await api('/photos/' + photo.id);
      return current.currentRevisionId !== previous && current;
    });
    assert.deepEqual(saved.currentRevision.recipe, recipe, 'Saved recipe differs from draft');
    const reference = structuredClone(recipe);
    reference.localAdjustments = [];
    const plain = (await post('/photos/' + photo.id + '/revisions', { parentId: saved.currentRevisionId, recipe: reference, label: 'R23 reference without beauty' }, saved.version)).photo;
    const record = {
      fixture, photoId: photo.id, mode, recipe, face: detection.detection.faces[0],
      savedRevisionId: saved.currentRevisionId, referenceRevisionId: plain.currentRevisionId,
      exactPreview: { jobId: preview.jobId, quality: preview.quality, sha256: preview.artifact.sha256 },
      output: await exported(photo.id, saved.currentRevisionId, path.join(runDir, fixture.id + '-beauty.png')),
      reference: await exported(photo.id, plain.currentRevisionId, path.join(runDir, fixture.id + '-reference.png')),
    };
    await page.screenshot({ path: path.join(evidenceDir, fixture.id + '-ui.png') });
    const recordFile = path.join(runDir, fixture.id + '-record.json');
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2));
    record.metrics = images('inspect', recordFile, evidenceDir);
    record.elapsedMs = Date.now() - started;
    report.records.push(record);
    report.checks.push({ name: fixture.id, passed: true, details: { mode, synthetic: fixture.synthetic, elapsedMs: record.elapsedMs, ...record.metrics } });
    writeReport();
    console.log(`通过 · ${fixture.id} · 脸外/眼唇核心变化均为0 · 面部变化像素 ${record.metrics.insideChangedPixels}`);
  }
  report.resources = images('resources', path.join(runDir, 'data/app.db'));
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.unexpectedHttpErrors, []);
  for (const [file, digest] of Object.entries(report.runtimeFileHashes)) assert.equal(hash(path.join(root, file)), digest, file + ' changed');
  for (const fixture of fixtures) {
    assert.equal(hash(fixture.source), fixture.sourceSha256);
    assert.equal(hash(fixture.file), fixture.sha256);
  }
  report.runtimeFilesUnchanged = true;
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack || error.message;
  if (page) await page.screenshot({ path: path.join(runDir, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close().catch(error => { report.status = 'failed'; report.cleanupError = String(error); });
  if (launcher && launcher.exitCode === null) spawnSync('taskkill', ['/PID', String(launcher.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
  if (logFd !== undefined) fs.closeSync(logFd);
  launcher = undefined;
  try {
    await until(async () => new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(8080, '127.0.0.1', () => server.close(() => resolve(true)));
    }), 20000);
    report.ownedServicesStopped = true;
  } catch (error) { report.status = 'failed'; report.cleanupError = String(error); }
  try {
    assert.deepEqual(fingerprint(path.join(root, 'data')), userDataBefore);
    report.userDataUnchanged = true;
  } catch (error) { report.status = 'failed'; report.userDataUnchanged = false; report.dataError = String(error); }
  report.finishedAt = new Date().toISOString();
  writeReport();
}
if (report.status !== 'passed') throw new Error(report.cleanupError || 'Portrait acceptance failed');
console.log('R23 real portrait quality matrix: passed');
