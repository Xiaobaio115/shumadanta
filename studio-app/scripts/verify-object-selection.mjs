import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';

// Production web + Java + Python, isolated data, headless browser only.
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium, expect } = require('@playwright/test');
const base = 'http://127.0.0.1:8080';
const runDir = path.join(root, '.run', 'object-selection-' + Date.now());
fs.mkdirSync(runDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: 'running', runDirectory: path.relative(root, runDir), checks: [], pageErrors: [] };
let launcher, browser, page, logFd, nonce;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function api(route, method = 'GET', body, headers = {}) {
  const response = await fetch(base + '/api/v1' + route, {
    method, headers: { ...(nonce ? { 'X-Studio-Nonce': nonce } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(data)}`);
  return data.data;
}
async function until(fn, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await fn(); if (value) return value; await delay(200); }
  throw new Error('等待条件超时');
}
async function check(name, fn) {
  const details = await fn(); report.checks.push({ name, passed: true, ...(details ? { details } : {}) });
  console.log('通过 · ' + name);
}
const active = job => ['QUEUED', 'RUNNING', 'RETRY_WAIT', 'CANCEL_REQUESTED'].includes(job.state);
async function waitSelection(photoId, jobId) {
  let last;
  try { return await until(async () => { last = await api(`/photos/${photoId}/object-selections/${jobId}`); return !active(last) && last; }); }
  catch (error) { throw new Error(`${error.message}: ${JSON.stringify(last)}`); }
}
const area = points => Math.abs(points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - p[1] * q[0]; }, 0)) / 2;
try {
  await new Promise((resolve, reject) => {
    const server = net.createServer(); server.once('error', () => reject(new Error('8080 已占用，保留现有服务并终止验收')));
    server.listen(8080, '127.0.0.1', () => server.close(resolve));
  });
  const fixture = spawnSync(python, ['-c', 'from PIL import Image,ImageDraw; import sys; from pathlib import Path; p=Path(sys.argv[1]); i=Image.new("RGB",(300,300),(245,245,245)); ImageDraw.Draw(i).ellipse((70,70,230,230),fill=(40,60,220)); i.save(p/"circle.png"); Image.new("RGB",(300,300),(245,245,245)).save(p/"blank.png")', runDir], { windowsHide: true, encoding: 'utf8' });
  assert.equal(fixture.status, 0, fixture.stderr);
  const sourceHash = hash(fs.readFileSync(path.join(runDir, 'circle.png')));
  const runtimeFiles = ['backend/target/studio-backend-0.1.0.jar', 'worker/requirements.txt', 'worker/requirements-face.txt', 'worker/requirements-landmarks.txt',
    ...fs.readdirSync(path.join(root, 'worker/studio_worker')).filter(n => n.endsWith('.py')).map(n => 'worker/studio_worker/' + n),
    ...fs.readdirSync(path.join(root, 'worker/models')).map(n => 'worker/models/' + n)];
  report.runtimeFileHashes = Object.fromEntries(runtimeFiles.map(f => [f, hash(fs.readFileSync(path.join(root, f)))]));
  logFd = fs.openSync(path.join(runDir, 'launcher.log'), 'a');
  launcher = spawn(process.execPath, [path.join(root, 'scripts/start.mjs')], {
    cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd], env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data') },
  });
  await until(async () => {
    if (launcher.exitCode !== null) throw new Error('测试服务启动失败，请查看 ' + path.join(runDir, 'launcher.log'));
    try { return (await api('/system/health')).workerOnline; } catch { return false; }
  });
  nonce = (await api('/system/bootstrap')).nonce;
  await check('真实 Worker 提供 OBJECT_REFINE READY', async () => {
    const tool = (await api('/system/capabilities')).tools.find(t => t.toolId === 'OBJECT_REFINE');
    assert.equal(tool?.availability, 'READY'); return tool;
  });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(20000); page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(base, { waitUntil: 'networkidle' });
  let photoId, projectId;
  const draft = () => page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:' + id) || 'null'), photoId);
  const points = async () => (await draft())?.recipe.localAdjustments[0].mask.points;
  const panel = page.getByRole('region', { name: '手动蒙版' });
  await check('网页导入圆形样片与空白失败样片', async () => {
    await page.getByRole('button', { name: '新建项目并导入' }).click();
    await page.getByLabel('项目名称').fill('R15 物体贴合验收');
    await page.locator('input[type=file]').setInputFiles([path.join(runDir, 'circle.png')]);
    await page.getByRole('dialog').getByRole('button', { name: '导入照片', exact: true }).click();
    await expect(page.getByRole('button', { name: '完成', exact: true })).toBeVisible({ timeout: 60000 });
    projectId = (await api('/projects')).items[0].id;
    photoId = (await until(async () => { const p = (await api(`/projects/${projectId}/photos`)).items[0]; return p?.importState === 'READY' && p; })).id;
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await expect(page.locator('.result-pane img')).toBeVisible({ timeout: 45000 });
    const form = new FormData(); form.append('files', new Blob([fs.readFileSync(path.join(runDir, 'blank.png'))], { type: 'image/png' }), 'blank.png');
    const imported = await fetch(base + `/api/v1/projects/${projectId}/imports`, { method: 'POST', headers: { 'X-Studio-Nonce': nonce, 'Idempotency-Key': randomUUID() }, body: form });
    assert.ok(imported.ok, await imported.text());
    return { photoId, projectId, sourceSha256: sourceHash };
  });
  await check('真实 API 粗矩形贴合圆形且分析不创建编辑版本', async () => {
    const before = await api('/photos/' + photoId);
    const body = { version: 'grabcut-object-v1', points: [[.1,.1],[.9,.1],[.9,.9],[.1,.9]] };
    const [a, b] = await Promise.all([api(`/photos/${photoId}/object-selections`, 'POST', body), api(`/photos/${photoId}/object-selections`, 'POST', body)]);
    assert.equal(a.jobId, b.jobId, '活动重复请求去重');
    const job = await waitSelection(photoId, a.jobId);
    assert.equal(job.state, 'SUCCEEDED', JSON.stringify(job));
    assert.equal(job.selection.sourceSha256, sourceHash);
    assert.ok(area(job.selection.points) > .18 && area(job.selection.points) < .26);
    assert.equal((await api('/photos/' + photoId)).currentRevisionId, before.currentRevisionId);
    return { jobId: job.jobId, contourPoints: job.selection.points.length, areaRatio: area(job.selection.points), deduplicated: true };
  });
  await check('空白图返回 OBJECT_NOT_FOUND', async () => {
    const blank = await until(async () => (await api(`/projects/${projectId}/photos`)).items.find(p => p.displayName === 'blank.png' && p.importState === 'READY'));
    const job = await api(`/photos/${blank.id}/object-selections`, 'POST', { version: 'grabcut-object-v1', points: [[.1,.1],[.9,.1],[.9,.9],[.1,.9]] });
    const result = await waitSelection(blank.id, job.jobId);
    assert.equal(result.state, 'FAILED'); assert.equal(result.errorCode, 'OBJECT_NOT_FOUND');
  });
  let rough, refined;
  await check('专业画布粗圈后贴合结果直接进入草稿与可见轮廓', async () => {
    await page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '专业工作室' }).click();
    await page.getByRole('button', { name: '蒙版与图层', exact: true }).click();
    await panel.getByRole('button', { name: '添加智能套索选区', exact: true }).click();
    await expect(page.getByTestId('polygon-selection')).toBeVisible();
    const f = await page.locator('.original-pane .image-transform').boundingBox();
    assert.ok(f);
    await page.mouse.move(f.x + f.width * .1, f.y + f.height * .1); await page.mouse.down();
    for (const [x,y] of [[.9,.1],[.9,.9],[.1,.9],[.1,.1]]) await page.mouse.move(f.x + f.width * x, f.y + f.height * y, { steps: 12 });
    await page.mouse.up(); rough = await until(points);
    assert.ok(area(rough) > .4, '初始为粗圈');
    await expect(page.getByTestId('object-refine')).toBeEnabled();
    await expect(panel.getByLabel('蒙版羽化数值', { exact: true })).toHaveCount(0);
    await expect(panel.locator('.mask-coordinates')).toHaveCount(0);
    await page.getByTestId('object-refine').click();
    refined = await until(async () => { const p = await points(); return p && area(p) > .18 && area(p) < .26 && p; });
    await expect(page.getByTestId('object-refine-error')).toHaveCount(0);
    await expect(page.getByTestId('polygon-move')).toBeVisible();
    await page.screenshot({ path: path.join(runDir, 'professional-refined.png'), animations: 'disabled' });
    return { roughArea: area(rough), refinedArea: area(refined), vertices: refined.length };
  });
  await check('贴合一次撤销恢复粗圈，重做恢复轮廓', async () => {
    await panel.getByRole('button', { name: '撤销草稿操作', exact: true }).click();
    await expect.poll(points).toEqual(rough);
    await panel.getByRole('button', { name: '重做草稿操作', exact: true }).click();
    await expect.poll(points).toEqual(refined);
  });
  await check('贴合后的轮廓仍可在画布整体移动', async () => {
    const f = await page.locator('.original-pane .image-transform').boundingBox();
    const h = await page.getByTestId('polygon-move').boundingBox();
    await page.mouse.move(h.x + h.width/2, h.y + h.height/2); await page.mouse.down();
    await page.mouse.move(h.x + h.width/2 + f.width * .04, h.y + h.height/2, { steps: 8 }); await page.mouse.up();
    const moved = await until(async () => { const p = await points(); return Math.abs(p[0][0] - refined[0][0] - .04) < .015 && p; });
    assert.equal(moved.length, refined.length);
  });
  let revisionId;
  await check('局部调整实时预览，保存版本保留轮廓', async () => {
    await panel.getByLabel('蒙版曝光数值').fill('0.8'); await panel.getByLabel('蒙版曝光数值').press('Tab');
    await until(async () => (await draft())?.recipe.localAdjustments[0].exposureEv === .8);
    const savedPoints = await points();
    await page.getByRole('button', { name: '完成范围编辑，查看结果', exact: true }).click();
    await expect(page.locator('.canvas-badges .spin')).toHaveCount(0, { timeout: 60000 });
    await expect.poll(() => page.locator('.result-pane img').evaluate(i => i.complete && i.naturalWidth > 1)).toBe(true);
    const previous = (await api('/photos/' + photoId)).currentRevisionId;
    await page.getByRole('button', { name: '保存版本', exact: true }).click();
    const photo = await until(async () => { const p = await api('/photos/' + photoId); return p.currentRevisionId !== previous && p; });
    revisionId = photo.currentRevisionId;
    assert.deepEqual(photo.currentRevision.recipe.localAdjustments[0].mask.points, savedPoints);
    assert.equal(photo.currentRevision.recipe.localAdjustments[0].exposureEv, .8);
    return { revisionId };
  });
  await check('正式 PNG 导出包含局部调整且原文件不变', async () => {
    const batch = await api('/export-batches', 'POST', { projectId, items: [{ photoId, revisionId }], options: { format: 'PNG', quality: 95 } }, { 'Idempotency-Key': randomUUID() });
    const item = await until(async () => { const b = await api('/export-batches/' + batch.id); const i = b.items[0]; if (i?.state === 'FAILED') throw new Error(JSON.stringify(i)); return i?.state === 'SUCCEEDED' && i; });
    const response = await fetch(base + '/api/v1/artifacts/' + item.artifacts[0].id + '/content'); assert.ok(response.ok);
    const bytes = Buffer.from(await response.arrayBuffer());
    const exported = path.join(runDir, 'refined-export.png'); fs.writeFileSync(exported, bytes);
    const compare = spawnSync(python, ['-c', 'from PIL import Image; import sys; a=Image.open(sys.argv[1]).convert("RGB"); b=Image.open(sys.argv[2]).convert("RGB"); assert a.size==b.size==(300,300); assert sum(b.getpixel((150,150)))>sum(a.getpixel((150,150)))+20; assert a.getpixel((10,10))==b.getpixel((10,10)); print("center changed; outside unchanged")', path.join(runDir, 'circle.png'), exported], { windowsHide: true, encoding: 'utf8' });
    assert.equal(compare.status, 0, compare.stderr); assert.equal(hash(fs.readFileSync(path.join(runDir, 'circle.png'))), sourceHash);
    return { artifactId: item.artifacts[0].id, sha256: hash(bytes), pixelCheck: compare.stdout.trim() };
  });
  await check('刷新保留版本，轻松模式隐藏专业贴合控件', async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('.result-pane img')).toBeVisible({ timeout: 45000 });
    assert.equal((await api('/photos/' + photoId)).currentRevisionId, revisionId);
    await page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '轻松创作' }).click();
    await page.getByRole('button', { name: '圈选', exact: true }).click();
    await expect(page.getByTestId('easy-selection')).toBeVisible();
    await expect(page.getByTestId('object-refine')).toHaveCount(0);
    await expect(page.getByTestId('easy-brighten')).toBeVisible();
    await page.screenshot({ path: path.join(runDir, 'easy-mode.png'), animations: 'disabled' });
  });
  for (const [file, digest] of Object.entries(report.runtimeFileHashes)) assert.equal(hash(fs.readFileSync(path.join(root, file))), digest, file + ' changed during acceptance');
  report.runtimeFilesUnchanged = true;
  assert.deepEqual(report.pageErrors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = error.stack;
  if (page) await page.screenshot({ path: path.join(runDir, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (launcher && launcher.exitCode === null) spawnSync('taskkill', ['/PID', String(launcher.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
  if (logFd !== undefined) fs.closeSync(logFd);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(root, 'verification/r15-object-selection-e2e.json'), JSON.stringify(report, null, 2));
}
console.log('R15 物体贴合真实网页验收：passed');
