// node scripts/verify-r78-sr-live.mjs <successful full-web report.json>
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { compileFunction } from 'node:vm';
import { root, python } from './environment.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = file => digest(fs.readFileSync(file));
const rel = file => path.relative(root, file).replaceAll('\\', '/');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const helperFile = path.join(root, 'scripts/verify-r68-detail-sr.mjs');

// Reuse the reviewed R68 service and UI helpers in memory; never execute its CLI.
function bindHelpers(context) {
  const source = fs.readFileSync(helperFile, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(digest(source), '93b808e6b8f37ab265910828a8df569578da5a5223df116510c9c163bef74636',
    'Review the R68 helper boundaries after a source change');
  function section(begin, end) {
    const i = source.indexOf('\n' + begin), j = source.indexOf('\n' + end, i + 1);
    assert.ok(i >= 0 && j > i, 'Missing R68 helper section ' + begin);
    return source.slice(i, j);
  }
  const body = [
    '"use strict";',
    section('function local(', 'const buildReport='),
    section('function manifest(', 'const protectedBefore='),
    section('const serviceHandles=', '// Scenario helpers'),
    section('let photo,', 'async function api('),
    section('function py(', 'function pixels('),
    section('async function openMode(', 'async function save('),
    section('async function save(', 'async function replay('),
    section('function originalBlob(', 'function workerInputsNow('),
    'return { local, manifest, frontendInputsNow, bytecode, start, stop, check, screenshot, processes,',
    'read, loaded, terminal, originalBlob, formal, openMode, controls, draft, changed, save, exportUi, py, attempts,',
    'connect(url, number) { base=url; port=number; }, attach(tab, item) { page=tab; photo=item; } };',
  ].join('\n');
  return compileFunction(body, Object.keys(context), { filename: helperFile })(...Object.values(context));
}

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/verify-r78-sr-live.mjs <successful full-web report.json>');
  process.exit(2);
}
const buildReport = path.resolve(process.argv[2]);
const buildBytes = fs.readFileSync(buildReport);
const build = JSON.parse(buildBytes.toString('utf8').replace(/^\uFEFF/, ''));
assert.equal(build.status, 'passed', 'A successful full-web build report is required');
assert.equal(build.exitStatus, 0, 'Full-web build must exit successfully');
assert.ok(build.totals?.tests > 0, 'Full-web report must contain test results');
for (const key of ['failures', 'errors', 'skipped']) assert.equal(build.totals[key], 0, 'Build ' + key);
for (const key of ['frontendInputsUnchanged', 'sourceCopyUnchanged', 'protectedBuildsUnchanged', 'officialDataUnchanged'])
  assert.equal(build[key], true, 'Build preservation check: ' + key);
assert.ok(build.webJar?.path && build.webJar.sha256, 'Missing full-web JAR identity');
assert.ok(build.frontendInputs && Object.keys(build.frontendInputs).length, 'Missing frozen frontend inputs');

// Resolve all immutable inputs and runtime dependencies before creating an isolated run.
const require = createRequire(path.join(root, 'frontend/package.json'));
// Install the hidden-window hook before Playwright imports its process launcher.
const browserChildren = [];
const originalSpawn = childProcess.spawn;
function hiddenSpawn(command, args, options) {
  const child = originalSpawn(command, args, { ...options, windowsHide: true });
  browserChildren.push(child);
  return child;
}
function loadPlaywright() {
  childProcess.spawn = hiddenSpawn;
  try { return require('@playwright/test'); }
  finally { childProcess.spawn = originalSpawn; }
}
const { chromium, expect } = loadPlaywright();
const report = {};
const run = path.join(root, '.run', 'r78-sr-live-' + randomUUID());
const data = path.join(run, 'data');
const output = path.join(run, 'report.json');
const write = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
const jar = path.resolve(root, build.webJar.path);
const helpers = bindHelpers({ fs, path, root, python, spawn, spawnSync, delay, randomUUID, assert,
  rel, hash, report, write, run, data, jar, METHOD: 'SUPER_RESOLUTION', expect });
const checkedBuildReport = helpers.local(buildReport);
helpers.local(jar);
assert.equal(hash(jar), build.webJar.sha256, 'Build JAR hash mismatch');
const frontendInputs = helpers.frontendInputsNow();
assert.deepEqual(frontendInputs, build.frontendInputs, 'Build must match the frontend under test');
const sourceRecord = json(helpers.local('verification/r25-samples/manifest.json')).samples
  .find(s => s.filename === 'group-four.jpg' && s.status === 'downloaded');
assert.ok(sourceRecord);
assert.equal(sourceRecord.localPath, 'verification/r25-samples/group-four.jpg');
assert.equal(sourceRecord.sha256, 'a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c');
assert.deepEqual([sourceRecord.width, sourceRecord.height], [3088, 2316]);
const original = helpers.local(sourceRecord.localPath);
assert.equal(hash(original), sourceRecord.sha256, 'R77 source photo hash mismatch');

const protectedBefore = {
  officialData: helpers.manifest('data'),
  backendTarget: helpers.manifest('backend/target'),
  frontendDist: helpers.manifest('frontend/dist'),
  frontendInputs,
  backendSources: helpers.manifest('backend/src'),
  workerSources: helpers.manifest('worker/studio_worker', p => !helpers.bytecode(p)),
  workerBytecode: helpers.manifest('worker/studio_worker', helpers.bytecode),
  models: helpers.manifest('worker/models'),
};
const runParent = helpers.local('.run');
fs.mkdirSync(runParent, { recursive: true });
fs.mkdirSync(helpers.local(run));
fs.mkdirSync(helpers.local(data));
const input = path.join(run, sourceRecord.filename);
fs.copyFileSync(original, input, fs.constants.COPYFILE_EXCL);
assert.equal(hash(input), sourceRecord.sha256);
Object.assign(process.env, { TEMP: run, TMP: run, TMPDIR: run, PYTHONDONTWRITEBYTECODE: '1' });

Object.assign(report, {
  schemaVersion: 1, status: 'running', startedAt: new Date().toISOString(), runDir: rel(run),
  scope: 'R77 3088×2316 group photo; both editing modes, live SR budget warning and center fit, draft undo/redo, save and PNG export dimensions.',
  limits: ['Real UI and isolated local services; dimensions and recipe identity only, no visual quality rating.',
    'No desktop app, visible browser, build, packaging, production data, or original-photo writes.'],
  build: { report: rel(checkedBuildReport), sha256: digest(buildBytes), jar: rel(jar), jarSha256: build.webJar.sha256 },
  runner: { file: rel(import.meta.filename), sha256: hash(import.meta.filename) },
  helpers: { file: rel(helperFile), sha256: hash(helperFile) },
  sources: [{ ...sourceRecord, file: rel(input) }],
  isolation: { data: rel(data), headless: true, windowsHide: true, randomPort: true },
  checks: [], capabilities: [], lifecycle: [], records: [], screenshots: [], pageErrors: [], network: [], modes: [],
  protectedBefore: Object.fromEntries(Object.entries(protectedBefore).map(([key, value]) => [key, Object.keys(value).length])),
  workerSources: protectedBefore.workerSources,
  modelHashes: Object.fromEntries(Object.entries(protectedBefore.models)
    .map(([file, sha256]) => [file.slice('worker/models/'.length), sha256])),
});
write();

let browser, page, base, port;
let runError = null;
const fitSummary = {};
const sizeValues = async () => {
  const size = page.getByTestId('super-resolution-size');
  await expect(size).toBeVisible();
  const text = await size.innerText();
  const values = [...text.matchAll(/\d+/g)].map(match => Number(match[0]));
  assert.ok(values.length === 4, 'Could not parse the displayed SR source/output dimensions: ' + text);
  return { text, source: { width: values[0], height: values[1] }, output: { width: values[2], height: values[3] } };
};
const srToggle = () => page.getByTestId('super-resolution-toggle');
const srWarning = () => page.getByTestId('super-resolution-warning');
const srFit = () => page.getByTestId('super-resolution-fit');

try {
  port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const selected = server.address().port;
      server.close(error => error ? reject(error) : resolve(selected));
    });
  });
  base = 'http://127.0.0.1:' + port;
  report.base = base;
  helpers.connect(base, port);
  await helpers.start();
  childProcess.spawn = hiddenSpawn;
  try { browser = await chromium.launch({ channel: 'msedge', headless: true, timeout: 30000 }); }
  finally { childProcess.spawn = originalSpawn; }
  report.browser = { version: browser.version(), channel: 'msedge', headless: true, windowsHide: true };
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  helpers.attach(page, null);
  page.setDefaultTimeout(25000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === base && url.pathname.startsWith('/api/v1/'))
      report.network.push({ phase: 'live-ui', method: request.method(), path: url.pathname,
        kind: ['GET', 'HEAD'].includes(request.method()) ? 'read' : 'mutation', at: new Date().toISOString() });
  });

  await helpers.check('isolated-import-and-live-worker', async () => {
    await page.goto(base + '/');
    await page.getByRole('button', { name: '新建项目并导入', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('项目名称', { exact: true }).fill('R78 超分尺寸预算验证');
    await dialog.locator('input[type="file"]').setInputFiles(input);
    const pending = page.waitForResponse(response => /^\/api\/v1\/projects\/[^/]+\/imports$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST');
    pending.catch(() => {});
    await dialog.getByRole('button', { name: '导入照片', exact: true }).click();
    const response = await pending;
    assert.ok(response.ok());
    const imported = (await response.json()).data;
    assert.deepEqual(imported.rejected, []);
    assert.equal(imported.photoIds.length, 1);
    const projectId = new URL(response.url()).pathname.split('/')[4];
    for (const id of imported.ingestJobIds) await helpers.terminal(id);
    const photos = (await helpers.read('/projects/' + projectId + '/photos')).items;
    assert.equal(photos.length, 1);
    const photo = photos[0];
    assert.equal(photo.id, imported.photoIds[0]);
    assert.ok(imported.ingestJobIds.length > 0);
    assert.deepEqual([photo.width, photo.height], [3088, 2316]);
    helpers.attach(page, photo);
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.goto(base + '/#/studio/' + projectId + '?photoId=' + photo.id);
    await helpers.loaded();
    report.projectId = projectId;
    report.photoId = photo.id;
    report.initialRecipe = (await helpers.formal()).currentRevision.recipe;
    assert.equal(report.initialRecipe.source.photoId, photo.id);
    assert.equal(report.initialRecipe.source.originalSha256, sourceRecord.sha256);
    assert.equal(report.initialRecipe.detail.superResolution.enabled, false);
    assert.deepEqual(report.initialRecipe.framing.crop, { x: 0, y: 0, width: 1, height: 1 });
    report.originalStoredBlob = helpers.originalBlob();
    return { projectId, photoId: photo.id, dimensions: [photo.width, photo.height], sourceSha256: sourceRecord.sha256,
      ingestJobs: imported.ingestJobIds, cpuAttempts: imported.ingestJobIds.map(helpers.attempts) };
  });

  await helpers.check('pre-crop-budget-warning-in-both-modes', async () => {
    const workers = report.capabilities[0].afterActualWorker.worker.workers;
    const limits = workers.find(w => w.capabilities.includes('SUPER_RESOLUTION')).runtime.limits;
    assert.equal(limits.max_pixels, 25_000_000, 'R77 default output budget');
    report.maxPixels = limits.max_pixels;
    for (const mode of ['studio', 'creative']) {
      await helpers.openMode(mode);
      await expect(srWarning()).toBeVisible();
      await expect(srToggle()).toBeVisible();
      await expect(srToggle()).toHaveAttribute('aria-pressed', 'false');
      await expect(srToggle()).toBeDisabled();
      const size = await sizeValues();
      assert.deepEqual(size.source, { width: 3088, height: 2316 });
      assert.deepEqual(size.output, { width: 6176, height: 4632 });
      assert.ok(size.output.width * size.output.height > report.maxPixels);
      const warning = await srWarning().innerText();
      if (mode === 'studio') {
        await expect(srFit()).toBeVisible();
        await expect(srFit()).toBeEnabled();
        const suggestion = warning.match(/居中裁至\s*(\d+)\s*×\s*(\d+)/);
        assert.ok(suggestion, 'Expected a center-fit pixel suggestion in the budget warning');
        report.suggested = { width: Number(suggestion[1]), height: Number(suggestion[2]) };
        assert.match(warning, /像素上限/);
      } else {
        assert.match(warning, /裁剪/);
        await expect(srFit()).toHaveCount(0);
      }
      assert.equal(await helpers.draft(), null, 'Inspecting the warning must not create a draft');
      report.modes.push({ mode, warning, size, toggleDisabled: true, fitAvailable: mode === 'studio' });
      await srWarning().scrollIntoViewIfNeeded();
      await helpers.screenshot(mode + '-budget-warning');
    }
    return { modes: report.modes.map(m => m.mode), suggested: report.suggested, maxPixels: report.maxPixels };
  });

  await helpers.check('fit-only-crop-and-preserve-other-detail-settings', async () => {
    await helpers.openMode('studio');
    const changedSettings = await helpers.changed('detail-parameters', async () => {
      await page.getByTestId('detail-denoise').fill('0.32');
      await page.getByTestId('detail-color-denoise').fill('0.28');
    }, recipe => recipe.detail.denoise === 0.32 && recipe.detail.colorDenoise?.amount === 0.28);
    const beforeFit = changedSettings.request.recipe;
    fitSummary.beforeFit = beforeFit;
    await expect(srToggle()).toBeDisabled();
    await expect(srFit()).toBeEnabled();
    assert.equal(beforeFit.detail.superResolution.enabled, false);
    const cropResult = await helpers.changed('center-fit-crop', () => srFit().click(), recipe =>
      !recipe.detail.superResolution.enabled && recipe.detail.denoise === 0.32 && recipe.detail.colorDenoise?.amount === 0.28 &&
      !same(recipe.framing.crop, beforeFit.framing.crop));
    const fitted = cropResult.request.recipe;
    const expectedOnlyCrop = structuredClone(beforeFit);
    expectedOnlyCrop.framing.crop = fitted.framing.crop;
    assert.deepEqual(fitted, expectedOnlyCrop, 'Fit must only change framing.crop');
    assert.equal(fitted.detail.superResolution.enabled, false, 'Fit must not enable SR');
    assert.equal(fitted.detail.denoise, 0.32);
    assert.equal(fitted.detail.colorDenoise.amount, 0.28);
    await expect(srWarning()).toHaveCount(0);
    await expect(srToggle()).toBeEnabled();
    await expect(srToggle()).toHaveAttribute('aria-pressed', 'false');
    const sizes = await sizeValues();
    const crop = fitted.framing.crop;
    const left = Math.floor(crop.x * 3088), top = Math.floor(crop.y * 2316);
    const right = Math.min(3088, Math.ceil((crop.x + crop.width) * 3088));
    const bottom = Math.min(2316, Math.ceil((crop.y + crop.height) * 2316));
    const croppedWidth = right - left, croppedHeight = bottom - top;
    assert.deepEqual(sizes.source, { width: croppedWidth, height: croppedHeight });
    assert.ok(Math.abs(left - (3088 - right)) <= 2, 'Fit crop is not centered horizontally');
    assert.ok(Math.abs(top - (2316 - bottom)) <= 2, 'Fit crop is not centered vertically');
    assert.ok(croppedWidth < 3088 && croppedHeight < 2316);
    assert.deepEqual(sizes.source, report.suggested, 'Applied crop must match the displayed suggestion');
    assert.ok(sizes.output.width * sizes.output.height <= report.maxPixels);
    assert.ok(Math.abs(croppedWidth - croppedHeight * 4 / 3) <= 3, 'Preserve the photo aspect ratio');
    assert.deepEqual(sizes.output, { width: croppedWidth * 2, height: croppedHeight * 2 });
    fitSummary.crop = crop;
    fitSummary.source = sizes.source;
    fitSummary.output = sizes.output;
    fitSummary.recipe = fitted;
    report.fit = { crop, source: sizes.source, output: sizes.output, centerPixelMargins: { left, top, right: 3088 - right, bottom: 2316 - bottom }, onlyCropChanged: true, srStillDisabled: true };
    await helpers.screenshot('fitted-crop-sr-still-off');
    return { crop, source: sizes.source, proposed2x: sizes.output, otherDetailSettingsPreserved: true, srStillDisabled: true };
  });

  async function history(label, action, recipe) {
    const button = helpers.controls().getByRole('button', { name: action + '草稿操作', exact: true });
    const result = await helpers.changed(label, () => button.click(), () => true);
    assert.deepEqual(result.request.recipe, recipe, label + ' must restore the entire draft');
  }
  async function checkFittedState(enabled) {
    await expect(srWarning()).toHaveCount(0);
    await expect(srFit()).toHaveCount(0);
    await expect(srToggle()).toBeEnabled();
    await expect(srToggle()).toHaveAttribute('aria-pressed', String(enabled));
    const sizes = await sizeValues();
    assert.deepEqual(sizes.source, fitSummary.source);
    assert.deepEqual(sizes.output, fitSummary.output);
    return sizes;
  }

  await helpers.check('fit-crop-undo-redo', async () => {
    await history('fit-undo', '撤销', fitSummary.beforeFit);
    await expect(srWarning()).toBeVisible();
    await expect(srToggle()).toBeDisabled();
    await expect(srToggle()).toHaveAttribute('aria-pressed', 'false');
    assert.deepEqual((await sizeValues()).source, { width: 3088, height: 2316 });
    await history('fit-redo', '重做', fitSummary.recipe);
    await checkFittedState(false);
    await helpers.screenshot('fit-redone');
    return { undoRestoredOriginalCropAndWarning: true, redoRestoredFitOnlyCrop: true };
  });

  await helpers.check('toggle-undo-redo-and-cross-mode-draft', async () => {
    const enabledRecipe = structuredClone(fitSummary.recipe);
    enabledRecipe.detail.superResolution = { enabled: true, scale: 2, modelId: 'fsrcnn-x2-v1' };
    const enabled = await helpers.changed('sr-enabled', () => srToggle().click(), () => true);
    assert.deepEqual(enabled.request.recipe, enabledRecipe, 'Only SR should change');
    await checkFittedState(true);
    await history('sr-undo', '撤销', fitSummary.recipe);
    await checkFittedState(false);
    await history('sr-redo', '重做', enabledRecipe);
    await checkFittedState(true);

    await helpers.openMode('creative');
    const easySize = await checkFittedState(true);
    await expect(page.getByTestId('detail-denoise-value')).toHaveText('32%');
    await expect(page.getByTestId('detail-color-denoise-value')).toHaveText('28%');
    assert.deepEqual((await helpers.draft()).recipe, enabledRecipe);
    for (const [label, state, recipe] of [['creative-off', false, fitSummary.recipe], ['creative-on', true, enabledRecipe]]) {
      const result = await helpers.changed(label, () => srToggle().click(), () => true);
      assert.deepEqual(result.request.recipe, recipe, label + ' must retain the fitted crop and parameters');
      await checkFittedState(state);
    }
    report.crossMode = { enabledShared: true, creativeOffOn: true, detailValues: { denoise: 0.32, colorDenoise: 0.28 }, size: easySize };
    await helpers.openMode('studio');
    await checkFittedState(true);
    assert.deepEqual((await helpers.draft()).recipe, enabledRecipe);
    fitSummary.enabledRecipe = enabledRecipe;
    await srToggle().scrollIntoViewIfNeeded();
    await helpers.screenshot('enabled-after-cross-mode-undo-redo');
    return { toggleUndoRedo: true, creativeModeSharedDraftAndSettings: true, finalRecipe: enabledRecipe };
  });

  await helpers.check('save-and-real-png-export-dimensions', async () => {
    const saved = await helpers.save('sr-saved-revision', fitSummary.enabledRecipe);
    const revision = saved.after.currentRevision;
    assert.equal(revision.recipe.detail.superResolution.enabled, true);
    assert.deepEqual(revision.recipe.framing.crop, fitSummary.crop);
    const artifact = await helpers.exportUi('sr-export', revision);
    assert.deepEqual([artifact.artifact.width, artifact.artifact.height], [fitSummary.output.width, fitSummary.output.height]);
    const decoded = helpers.py(`import json,sys\nfrom PIL import Image\np=json.load(sys.stdin)['file']\nim=Image.open(p)\nim.verify()\nim=Image.open(p)\nim.load()\nprint(json.dumps({'format':im.format,'size':list(im.size),'mode':im.mode}))`,
      { file: path.join(root, artifact.file) });
    assert.equal(decoded.format, 'PNG');
    assert.deepEqual(decoded.size, [fitSummary.output.width, fitSummary.output.height], 'Decoded exported PNG dimensions');
    assert.equal(artifact.artifact.mime, 'image/png');
    report.export = { file: artifact.file, sha256: artifact.sha256, mime: artifact.artifact.mime,
      decoded, dimensions: [fitSummary.output.width, fitSummary.output.height], jobId: artifact.jobId,
      revisionId: artifact.revisionId, attempts: artifact.attempts };
    await helpers.screenshot('saved-sr-exported');
    return { revisionId: revision.id, savedRecipeMatchesDraft: true, exportedPng: decoded, expected2x: fitSummary.output };
  });

  await helpers.check('no-page-errors-and-original-preserved', async () => {
    assert.deepEqual(report.pageErrors, []);
    assert.equal(hash(original), sourceRecord.sha256);
    const stored = helpers.originalBlob();
    assert.equal(stored.sha256, report.originalStoredBlob.sha256);
    assert.equal(stored.byte_size, report.originalStoredBlob.byte_size);
    assert.equal(hash(checkedBuildReport), report.build.sha256);
    assert.equal(hash(jar), report.build.jarSha256);
    return { pageErrors: [], originalPhotoUnchanged: true, isolatedStoredOriginalUnchanged: true, buildIdentityUnchanged: true };
  });
} catch (error) {
  runError = error;
  report.status = 'failed';
  report.error = String(error);
  report.stack = error?.stack;
  write();
} finally {
  try {
    if (browserChildren.length) {
      report.browserIdentities = helpers.processes({ op: 'remember', parent: process.pid,
        pids: browserChildren.filter(child => child.exitCode === null && child.signalCode === null).map(child => child.pid), known: [] });
    } else report.browserIdentities = [];
  } catch (error) { report.browserIdentityError = String(error); runError ??= error; }
  try {
    if (browser) await browser.close();
  } catch (error) { report.browserCloseError = String(error); runError ??= error; }
  try {
    if (report.browserIdentities?.length) report.browserCleanup = helpers.processes({ op: 'stop', known: report.browserIdentities });
    else report.browserCleanup = { stopped: [], alreadyExited: [], remaining: [] };
  } catch (error) { report.browserCleanupError = String(error); runError ??= error; }
  try { await helpers.stop(); }
  catch (error) { report.serviceCleanupError = String(error); runError ??= error; }
  childProcess.spawn = originalSpawn;
  try {
    await helpers.check('cleanup-and-preservation', async () => {
      assert.deepEqual(report.browserCleanup?.remaining, []);
      assert.deepEqual(report.lifecycle.find(event => event.event === 'stopped')?.remaining, []);
      if (port) assert.deepEqual(helpers.processes({ op: 'owner', port }), [], 'Random port must be released');
      assert.deepEqual(helpers.manifest('data'), protectedBefore.officialData);
      assert.deepEqual(helpers.manifest('backend/target'), protectedBefore.backendTarget);
      assert.deepEqual(helpers.manifest('frontend/dist'), protectedBefore.frontendDist);
      assert.deepEqual(helpers.frontendInputsNow(), protectedBefore.frontendInputs);
      assert.deepEqual(helpers.manifest('backend/src'), protectedBefore.backendSources);
      assert.deepEqual(helpers.manifest('worker/studio_worker', p => !helpers.bytecode(p)), protectedBefore.workerSources);
      assert.deepEqual(helpers.manifest('worker/studio_worker', helpers.bytecode), protectedBefore.workerBytecode);
      assert.deepEqual(helpers.manifest('worker/models'), protectedBefore.models);
      assert.equal(hash(original), sourceRecord.sha256);
      assert.equal(hash(checkedBuildReport), report.build.sha256);
      assert.equal(hash(jar), report.build.jarSha256);
      assert.equal(hash(import.meta.filename), report.runner.sha256);
      assert.equal(hash(helperFile), report.helpers.sha256);
      return { browserRemaining: 0, serviceRemaining: 0, randomPortReleased: true, protectedInputsUnchanged: true };
    });
  } catch (error) { report.cleanupCheckError = String(error); runError ??= error; }
  report.finishedAt = new Date().toISOString();
  report.status = runError ? 'failed' : 'passed';
  report.error ??= runError ? String(runError) : null;
  write();
}

console.log(JSON.stringify({ report: rel(output), status: report.status, checks: report.checks.filter(c => c.passed).length,
  dimensions: report.export?.dimensions, browserRemaining: report.browserCleanup?.remaining ?? null,
  cleanupError: report.browserCleanupError ?? report.serviceCleanupError ?? report.cleanupCheckError ?? null }, null, 2));
if (runError) {
  console.error(runError.stack || runError);
  process.exitCode = 1;
}
