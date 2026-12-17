import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { root, python } from './environment.mjs';
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const landmarksOnly = process.argv.includes('--landmarks-only');
const includeLandmarks = process.argv.includes('--r11') || landmarksOnly;
const skinOnly = process.argv.includes('--skin-only');
const includeSkin = process.argv.includes('--r10') || skinOnly || (includeLandmarks && !landmarksOnly);
const protectionOnly = process.argv.includes('--protection-only') || skinOnly;
const includeProtection = process.argv.includes('--r9') || protectionOnly || includeSkin || landmarksOnly;
const facesOnly = process.argv.includes('--faces-only') || protectionOnly || landmarksOnly;
const includeFaces = process.argv.includes('--r8') || facesOnly || includeProtection;
const interactionOnly = process.argv.includes('--interaction-only');
const includeInteraction = process.argv.includes('--r7') || interactionOnly || (includeFaces && !facesOnly);
const creativeOnly = process.argv.includes('--creative-only');
const includeCreative = process.argv.includes('--r6') || creativeOnly || (includeInteraction && !interactionOnly);
const reshapeOnly = process.argv.includes('--reshape-only');
const includeReshape = process.argv.includes('--r5') || reshapeOnly || (includeCreative && !creativeOnly);
const retouchOnly = process.argv.includes('--retouch-only');
const includeRetouch = process.argv.includes('--r4') || retouchOnly || (includeReshape && !reshapeOnly);
const brushOnly = process.argv.includes('--brush-only');
const includeBrush = process.argv.includes('--r3') || brushOnly || (includeRetouch && !retouchOnly);
const cullingOnly = process.argv.includes('--culling-only');
const includeCulling = process.argv.includes('--culling') || cullingOnly || (includeBrush && !brushOnly);
const includeRelease = includeFaces || includeInteraction || includeCreative || process.argv.includes('--release') || includeCulling || includeBrush || includeRetouch || includeReshape;
const includeMasks = process.argv.includes('--manual-masks') || includeRelease;
const includeColorTools = process.argv.includes('--color-tools') || includeMasks;
const runs = path.join(root, '.run');
fs.mkdirSync(runs, { recursive: true });
const runDir = fs.mkdtempSync(path.join(runs, includeLandmarks ? 'release-r11-e2e-' : includeSkin ? 'release-r10-e2e-' : includeProtection ? 'release-r9-e2e-' : includeFaces ? 'release-r8-e2e-' : includeInteraction ? 'release-r7-e2e-' : includeCreative ? 'release-r6-e2e-' : includeReshape ? 'release-r5-e2e-' : includeRetouch ? 'release-r4-e2e-' : includeBrush ? 'release-r3-e2e-' : includeCulling ? 'release-r2-e2e-' : includeRelease ? 'release-r1-e2e-' : includeMasks ? 'manual-masks-e2e-' : includeColorTools ? 'color-tools-e2e-' : 'app-e2e-'));
const report = { startedAt: new Date().toISOString(), status: 'running', scope: 'Real production JAR + Python worker + Edge browser; no mocked API', runDirectory: path.relative(root, runDir).replaceAll('\\', '/'), checks: [], downloads: [], pageErrors: [], failedResponses: [] };
let launcher, browser, page, logFd;
const responseChecks=[];
report.expectedMissingFaceRecords=[];
async function check(name, fn) {
  try { const details = await fn(); report.checks.push({ name, passed: true, ...(details ? { details } : {}) }); console.log(`通过 · ${name}`); }
  catch (e) { report.checks.push({ name, passed: false, error: e.message }); throw e; }
}
async function api(route) {
  const response = await fetch(base + '/api/v1' + route, { signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200, route);
  return (await response.json()).data;
}
async function until(fn, timeout = 45000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    if (launcher && launcher.exitCode !== null) throw new Error('统一启动器退出，查看 launcher.log');
    await delay(250);
  }
  throw new Error('等待超时' + (last ? ': ' + last.message : ''));
}
async function loaded() {
  await expect(page.locator('.result-pane img')).toBeVisible({ timeout: 45000 });
  await expect.poll(() => page.locator('.result-pane img').evaluate(img => img.complete && img.naturalWidth > 0), { timeout: 45000 }).toBe(true);
}
async function setExposure(value) {
  await page.getByLabel('曝光数值').fill(String(value));
  await page.getByLabel('曝光数值').press('Tab');
}
async function closeDialog() {
  await page.getByRole('dialog').getByRole('button', { name: '关闭对话框' }).click();
}
async function stopLauncher() {
  if (launcher && launcher.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(launcher.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
    else launcher.kill('SIGTERM');
    const deadline = Date.now() + 10000;
    while (launcher.exitCode === null && launcher.signalCode === null && Date.now() < deadline) await delay(100);
  }
}
    const restart = async (noWorker = false) => {
      await stopLauncher();
      launcher = spawn(process.execPath, noWorker ? [path.join(root, 'scripts/dev.mjs'), '--production', '--no-worker'] : [path.join(root, 'scripts/start.mjs')], {
        cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd],
        env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data') },
      });
      launcher.on('error', error => { report.launchError = error.message; });
      await until(async () => { const h = await api('/system/health'); return noWorker ? !h.workerConfigured : h.workerOnline; });
    };
try {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('8080 已占用；不会连接或停止已有服务。')));
    server.listen(8080, '127.0.0.1', () => server.close(resolve));
  });
  const jar = path.join(root, 'backend/target/studio-backend-0.1.0.jar');
  report.sourceHashes = Object.fromEntries(['assets/samples/astronaut.png', 'assets/samples/coffee.png'].map(name => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
  report.jarSha256 = createHash('sha256').update(fs.readFileSync(jar)).digest('hex');
  if (includeRelease) {
    const files = ['backend/target/studio-backend-0.1.0.jar', 'worker/requirements.txt', ...['start.mjs','dev.mjs','environment.mjs','doctor.mjs','setup-runtime.ps1'].map(n=>'scripts/'+n), ...fs.readdirSync(path.join(root,'worker/studio_worker')).filter(n=>n.endsWith('.py')).map(n=>'worker/studio_worker/'+n)];
    if (includeLandmarks) files.push('worker/requirements-landmarks.txt');
    if (includeFaces) files.push('worker/requirements-face.txt', ...fs.readdirSync(path.join(root,'worker/models')).map(n=>'worker/models/'+n));
    report.runtimeFileHashes = Object.fromEntries(files.map(file=>[file,createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')]));
  }
  logFd = fs.openSync(path.join(runDir, 'launcher.log'), 'a');
  launcher = spawn(process.execPath, [path.join(root, includeRelease ? 'scripts/start.mjs' : 'scripts/dev.mjs'), ...(includeRelease ? [] : ['--production'])], {
    cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd],
    env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data') },
  });
  launcher.on('error', error => { report.launchError = error.message; });
  await check('统一生产启动器启动 Java 和真实 worker', async () => {
    const health = await until(async () => { const h = await api('/system/health'); return h.workerOnline && h.databaseVersion === 4 && h; });
    return health;
  });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => report.pageErrors.push(e.message));
  page.on('response', response => {
    if(response.status()<400)return;
    const item={status:response.status(),url:response.url()};
    if(includeFaces && response.status()===404 && response.request().method()==='GET' && /^\/api\/v1\/photos\/[a-f0-9-]{36}\/(face-detections|face-landmarks)$/.test(new URL(response.url()).pathname)) {
      responseChecks.push(response.json().then(body=>{
        if(body.error?.code==='NOT_FOUND')report.expectedMissingFaceRecords.push({...item,reason:'No previous face detection record'});
        else report.failedResponses.push(item);
      }).catch(()=>report.failedResponses.push(item)));
    } else report.failedResponses.push(item);
  });
  if (!facesOnly && !cullingOnly && !brushOnly && !retouchOnly && !reshapeOnly && !creativeOnly && !interactionOnly) {
  await check('JAR 同源提供首页和前端静态资源', async () => {
    await page.goto(base, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: '开始一段新的创作' })).toBeVisible();
    await expect(page.locator('.connection-banner')).toHaveCount(0);
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'home.png') });
  });
  let projectId, photos, photoId, baselineId, savedId, exportBatch;
  await check('浏览器创建项目并上传真实 PNG/JPEG', async () => {
    const coffee = path.join(runDir, 'coffee.jpg');
    const made = spawnSync(python, ['-c', 'from PIL import Image; import sys; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2],quality=95)', path.join(root, 'assets/samples/coffee.png'), coffee], { windowsHide: true, encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    await page.getByRole('button', { name: '新建项目并导入' }).click();
    await page.getByLabel('项目名称').fill('主 Agent 真实界面验收');
    await page.locator('input[type=file]').setInputFiles([path.join(root, 'assets/samples/astronaut.png'), coffee]);
    await page.getByRole('dialog').getByRole('button', { name: '导入照片', exact: true }).click();
    await expect(page.getByRole('button', { name: '完成', exact: true })).toBeVisible({ timeout: 45000 });
    projectId = (await api('/projects')).items[0].id;
    photos = await until(async () => { const p = (await api(`/projects/${projectId}/photos`)).items; return p.length === 2 && p.every(x => x.importState === 'READY') && p; });
    const active = photos.find(p => p.displayName === 'astronaut.png');
    photoId = active.id; baselineId = active.currentRevisionId;
    report.projectId = projectId; report.photoId = photoId;
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await loaded();
    if (!page.url().includes(photoId)) { await page.getByRole('button', { name: '打开 astronaut.png', exact: true }).first().click(); await loaded(); }
    return photos.map(p => ({ id: p.id, name: p.displayName, width: p.width, height: p.height, state: p.importState }));
  });
  await check('画布加载真实缩略图和实时调色结果', async () => {
    await expect(page.getByLabel('曝光数值')).toBeEnabled();
    const original = await page.locator('.result-pane img').getAttribute('src');
    await setExposure(0.5); await setExposure(1);
    await expect.poll(() => page.locator('.result-pane img').getAttribute('src'), { timeout: 45000 }).not.toBe(original);
    await loaded();
    await page.getByLabel('对比布局').selectOption('split');
    assert.notEqual(await page.locator('.result-pane img').getAttribute('src'), await page.locator('.original-pane img').getAttribute('src'));
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'studio.png') });
  });
  await check('两个模式保留真实草稿和多选', async () => {
    await page.getByRole('button', { name: '全选', exact: true }).click();
    await page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '轻松创作' }).click();
    await page.getByRole('button', { name: '调色', exact: true }).click();
    await expect(page.getByLabel('曝光数值')).toHaveValue('1');
    await expect(page.locator('.filmstrip-info')).toContainText('已选 2 / 2');
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'creative.png') });
    await page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '专业工作室' }).click();
    await expect(page.getByLabel('曝光数值')).toHaveValue('1');
  });
  await check('刷新深链后显式恢复未保存草稿', async () => {
    await expect.poll(() => page.evaluate(id => localStorage.getItem('tart:draft:' + id), photoId)).toContain('exposureEv');
    await page.reload();
    await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
    await expect(page.getByLabel('曝光数值')).toHaveValue('1');
    await loaded();
  });
  await check('保存草稿产生真实不可变版本', async () => {
    await page.getByRole('button', { name: '保存版本', exact: true }).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    const photo = await api('/photos/' + photoId); savedId = photo.currentRevisionId;
    assert.notEqual(savedId, baselineId);
    assert.equal(photo.currentRevision.recipe.colorNodes[0].params.exposureEv, 1);
    return { baselineId, savedId };
  });
  await check('批量 PNG 导出固定版本，提交后继续编辑', async () => {
    // Reload resets selection to the active photo; explicitly select both again.
    await page.getByRole('button', { name: '全选', exact: true }).click();
    await page.locator('.export-button').click();
    await page.getByLabel('文件格式').selectOption('PNG');
    const response = page.waitForResponse(r => r.url().endsWith('/api/v1/export-batches') && r.request().method() === 'POST');
    await page.getByRole('button', { name: '开始导出' }).click();
    exportBatch = (await (await response).json()).data;
    assert.equal(exportBatch.items.length, 2);
    assert.equal(exportBatch.items.find(i => i.photoId === photoId).revisionId, savedId);
    await expect(page.getByRole('dialog', { name: '任务中心' })).toBeVisible();
    await closeDialog();
    await setExposure(-1);
    await page.getByRole('button', { name: '保存版本', exact: true }).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    assert.notEqual((await api('/photos/' + photoId)).currentRevisionId, savedId);
    return { batchId: exportBatch.id, pinnedRevision: savedId };
  });
  await check('真实原生下载 PNG 并校验登记产物哈希', async () => {
    for (const item of exportBatch.items) {
      await until(async () => { const job = await api('/jobs/' + item.jobId); if (job.state === 'FAILED') throw new Error(JSON.stringify(job)); return job.state === 'SUCCEEDED' && job; });
    }
    await page.getByRole('button', { name: /^任务/ }).first().click();
    await expect(page.getByRole('link', { name: '下载 PNG' })).toHaveCount(2, { timeout: 30000 });
    for (let i = 0; i < 2; i++) {
      const link = page.getByRole('link', { name: '下载 PNG' }).nth(i);
      const href = await link.getAttribute('href');
      const pending = page.waitForEvent('download');
      await link.click();
      const download = await pending;
      assert.equal(await download.failure(), null);
      const target = path.join(runDir, 'download-' + i + '.png');
      await download.saveAs(target);
      let job;
      for (const item of exportBatch.items) { const j = await api('/jobs/' + item.jobId); if (j.artifacts.some(a => href.includes(a.id))) job = j; }
      assert.ok(job);
      const artifact = job.artifacts.find(a => href.includes(a.id));
      assert.equal(createHash('sha256').update(fs.readFileSync(target)).digest('hex'), artifact.sha256);
      report.downloads.push({ path: target, photoId: job.photoId, revisionId: job.revisionId, artifact, suggestedFilename: download.suggestedFilename() });
    }
    await closeDialog();
  });
  await check('历史撤销和重做切换已保存版本', async () => {
    await page.getByRole('button', { name: '编辑历史', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await until(async () => (await api('/photos/' + photoId)).currentRevisionId === savedId);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await until(async () => (await api('/photos/' + photoId)).currentRevisionId !== savedId);
    const revisions = (await api(`/photos/${photoId}/revisions`)).items;
    assert.equal(revisions.length, 3);
    return { versionsRetained: revisions.length };
  });
  await check('真实 JPEG 批量导出与原生下载', async () => {
    const photo = await api('/photos/' + photoId);
    assert.equal(photo.currentRevision.recipe.colorNodes[0].params.exposureEv, -1);
    await page.locator('.export-button').click();
    await page.getByLabel('文件格式').selectOption('JPEG');
    await page.getByLabel('JPEG 质量').fill('95');
    const response = page.waitForResponse(r => r.url().endsWith('/api/v1/export-batches') && r.request().method() === 'POST');
    await page.getByRole('button', { name: '开始导出' }).click();
    const batch = (await (await response).json()).data;
    assert.equal(batch.items.length, 2);
    for (const item of batch.items) await until(async () => (await api('/jobs/' + item.jobId)).state === 'SUCCEEDED');
    await expect(page.getByRole('link', { name: '下载 JPEG' })).toHaveCount(2, { timeout: 30000 });
    for (let i = 0; i < 2; i++) {
      const link = page.getByRole('link', { name: '下载 JPEG' }).nth(i);
      const href = await link.getAttribute('href');
      const pending = page.waitForEvent('download');
      await link.click();
      const download = await pending;
      assert.equal(await download.failure(), null);
      const target = path.join(runDir, 'download-' + i + '.jpg');
      await download.saveAs(target);
      let job;
      for (const item of batch.items) { const j = await api('/jobs/' + item.jobId); if (j.artifacts.some(a => href.includes(a.id))) job = j; }
      assert.ok(job);
      const artifact = job.artifacts.find(a => href.includes(a.id));
      assert.equal(createHash('sha256').update(fs.readFileSync(target)).digest('hex'), artifact.sha256);
      report.downloads.push({ path: target, photoId: job.photoId, revisionId: job.revisionId, artifact, suggestedFilename: download.suggestedFilename() });
    }
    await closeDialog();
  });
  await check('独立逐像素核验 PNG/JPEG、sRGB、原分辨率及原图未变', async () => {
    const interim = path.join(runDir, 'downloads.json');
    fs.writeFileSync(interim, JSON.stringify(report));
    const result = spawnSync(python, [path.join(root, 'scripts/verify-downloads.py'), interim], { windowsHide: true, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    report.pixelValidation = JSON.parse(result.stdout);
    return report.pixelValidation;
  });
  await check('停止并重启完整应用后，深链、历史和图片仍可读取', async () => {
    const previousNonce = (await api('/system/bootstrap')).nonce;
    const previousRevision = (await api('/photos/' + photoId)).currentRevisionId;
    await stopLauncher();
    launcher = spawn(process.execPath, [path.join(root, includeRelease ? 'scripts/start.mjs' : 'scripts/dev.mjs'), ...(includeRelease ? [] : ['--production'])], {
      cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd],
      env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data') },
    });
    launcher.on('error', error => { report.launchError = error.message; });
    await until(async () => (await api('/system/health')).workerOnline);
    assert.notEqual((await api('/system/bootstrap')).nonce, previousNonce);
    assert.equal((await api('/photos/' + photoId)).currentRevisionId, previousRevision);
    assert.equal((await api(`/photos/${photoId}/revisions`)).items.length, 3);
    await page.reload(); await loaded();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    await page.getByRole('button', { name: '适应', exact: true }).click();
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'after-restart.png') });
  });
  if (includeColorTools) {
    const { verifyColorTools } = await import('./verify-color-tools.mjs');
    await verifyColorTools({ page, context, check, api, until, loaded, runDir, report, photoId, expect, closeDialog });
  }
  if (includeMasks) {
    const { verifyManualMasks } = await import('./verify-manual-masks.mjs');
    await verifyManualMasks({ page, context, check, api, until, loaded, runDir, report, photoId, expect, closeDialog });
    await check('M3 完整重启后蒙版版本、真实预览与导出产物保持一致', async () => {
      const previousNonce = (await api('/system/bootstrap')).nonce;
      const savedMask = report.manualMasks;
      await stopLauncher();
      launcher = spawn(process.execPath, [path.join(root, includeRelease ? 'scripts/start.mjs' : 'scripts/dev.mjs'), ...(includeRelease ? [] : ['--production'])], {
        cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd],
        env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data') },
      });
      launcher.on('error', error => { report.launchError = error.message; });
      await until(async () => (await api('/system/health')).workerOnline);
      assert.notEqual((await api('/system/bootstrap')).nonce, previousNonce);
      const document = await api('/photos/' + photoId);
      assert.equal(document.currentRevisionId, savedMask.revisionId);
      assert.deepEqual(document.currentRevision.recipe, savedMask.warmRecipe);
      await page.reload(); await loaded();
      await expect(page.locator('.save-status')).toHaveText('已保存');
      await page.getByRole('button', { name: '局部光线', exact: true }).click();
      await expect(page.getByLabel('当前画布蒙版').locator('option')).toHaveCount(2);
      await expect(page.getByLabel('蒙版影响区域', {exact:true})).toBeVisible();
      const artifact = savedMask.download.artifact;
      const response = await fetch(base + artifact.url);
      assert.equal(response.status, 200);
      assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), artifact.sha256);
      await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'm3-after-restart.png') });
      return { revisionId: document.currentRevisionId, maskCount: document.currentRevision.recipe.localAdjustments.length, artifactSha256: artifact.sha256 };
    });
  }
  if (includeRelease) {
    const { verifyRelease } = await import('./verify-release.mjs');
    await verifyRelease({page, context, check, api, until, loaded, runDir, report, projectId, photoId, exportBatch, expect, closeDialog, restart});
  }
  }
  if (includeCulling) {
    const { verifyCulling } = await import('./verify-culling.mjs');
    await verifyCulling({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if (includeBrush) {
    const { verifyBrush } = await import('./verify-brush.mjs');
    await verifyBrush({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if (includeRetouch) {
    const { verifyRetouch } = await import('./verify-retouch.mjs');
    await verifyRetouch({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if (includeReshape) {
    const { verifyReshape } = await import('./verify-reshape.mjs');
    await verifyReshape({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if (includeInteraction) {
    const { verifyInteraction } = await import('./verify-interaction.mjs');
    await verifyInteraction({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if (includeCreative) {
    const { verifyCreative } = await import('./verify-creative.mjs');
    await verifyCreative({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if (includeFaces) {
    const { verifyFaces } = await import('./verify-faces.mjs');
    const faceContext = await verifyFaces({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart, protection: includeProtection});
    if (includeProtection) {
      const { verifyProtection } = await import('./verify-protection.mjs');
      await verifyProtection({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart, ...faceContext});
      if (includeSkin) {
        const { verifySkinRange } = await import('./verify-skin-range.mjs');
        await verifySkinRange({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart, ...faceContext});
      }
    }
  }
  if(includeLandmarks) {
    const { verifyLandmarks } = await import('./verify-landmarks.mjs');
    await verifyLandmarks({page, context, check, api, until, loaded, runDir, report, expect, closeDialog, restart});
  }
  if(includeRelease) await check('验收期间生产运行文件保持一致',async()=>{
    const currentWorker=fs.readdirSync(path.join(root,'worker/studio_worker')).filter(n=>n.endsWith('.py')).map(n=>'worker/studio_worker/'+n).sort();
    assert.deepEqual(currentWorker,Object.keys(report.runtimeFileHashes).filter(n=>n.startsWith('worker/studio_worker/')).sort());
    for(const [file,digest] of Object.entries(report.runtimeFileHashes))assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex'),digest,file+' changed during acceptance');
    report.runtimeFilesUnchanged=true;return {files:Object.keys(report.runtimeFileHashes).length};
  });
  await check('真实界面无脚本异常或非预期 HTTP 失败', async () => {
    await Promise.all(responseChecks);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.failedResponses, []);
  });
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = error.stack;
  console.error(error.stack);
  if (page) {
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'failure.png') }).catch(() => {});
    report.lastPageText = await page.locator('body').innerText().catch(() => '');
  }
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stopLauncher();
  if (logFd !== undefined) fs.closeSync(logFd);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(root, includeLandmarks ? (landmarksOnly ? 'verification/r11-landmarks-e2e.json' : 'verification/r11-release-e2e.json') : includeSkin ? (skinOnly ? 'verification/r10-skin-e2e.json' : 'verification/r10-release-e2e.json') : includeProtection ? (protectionOnly ? 'verification/r9-protection-e2e.json' : 'verification/r9-release-e2e.json') : includeFaces ? (facesOnly ? 'verification/r8-faces-e2e.json' : 'verification/r8-release-e2e.json') : includeInteraction ? (interactionOnly ? 'verification/r7-interaction-e2e.json' : 'verification/r7-release-e2e.json') : includeCreative ? (creativeOnly ? 'verification/r6-creative-e2e.json' : 'verification/r6-release-e2e.json') : includeReshape ? (reshapeOnly ? 'verification/r5-reshape-e2e.json' : 'verification/r5-release-e2e.json') : includeRetouch ? (retouchOnly ? 'verification/r4-retouch-e2e.json' : 'verification/r4-release-e2e.json') : includeBrush ? (brushOnly ? 'verification/r3-brush-e2e.json' : 'verification/r3-release-e2e.json') : includeCulling ? (cullingOnly ? 'verification/r2-culling-e2e.json' : 'verification/r2-release-e2e.json') : includeRelease ? 'verification/r1-release-e2e.json' : includeMasks ? 'verification/m3-mask-interaction-e2e.json' : includeColorTools ? 'verification/m2-live-e2e.json' : 'verification/app-e2e.json'), JSON.stringify(report, null, 2));
  console.log(`真实界面联调：${report.status}，${runDir}`);
}
