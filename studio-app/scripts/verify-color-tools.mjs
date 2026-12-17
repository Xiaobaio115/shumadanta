import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root, python } from './environment.mjs';

export async function verifyColorTools({ page, context, check, api, until, loaded, runDir, report, photoId, expect, closeDialog }) {
  const panel = page.locator('.color-looks-panel');
  const studio = () => page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '专业工作室' }).click();
  const creative = () => page.getByRole('navigation', { name: '工作模式' }).getByRole('button', { name: '轻松创作' }).click();
  async function openLooks() {
    if (!(await panel.isVisible())) await page.getByText('调色建议与滤镜', { exact: true }).click();
    await expect(panel).toBeVisible();
  }
  async function draft() {
    return await page.evaluate(id => {
      const value = localStorage.getItem('tart:draft:' + id);
      return value ? JSON.parse(value) : null;
    }, photoId);
  }
  async function save() {
    const previous = (await api('/photos/' + photoId)).currentRevisionId;
    await page.getByRole('button', { name: '保存版本', exact: true }).click();
    return await until(async () => {
      const photo = await api('/photos/' + photoId);
      return photo.currentRevisionId !== previous && photo;
    });
  }
  let baseline, cropped, warmRevision, warmRecipe;
  await check('M2 选择预设立即写草稿、调强度不累加、零强度恢复基线', async () => {
    await studio();
    if (!(await page.getByLabel('曝光数值').isVisible())) await page.getByRole('button', { name: '基础调色', exact: true }).click();
    await expect(page.getByLabel('曝光数值')).toBeVisible();
    baseline = await api('/photos/' + photoId);
    await openLooks();
    await panel.getByRole('button', { name: '暖调日光', exact: true }).click();
    await expect(panel.getByText('七项参数差异', { exact: true })).toBeVisible();
    await until(async () => (await draft())?.recipe.colorNodes[0].params.temperatureOffset === 0.25);
    await panel.getByLabel('滤镜强度数值').fill('50');
    await until(async () => (await draft())?.recipe.colorNodes[0].params.temperatureOffset === 0.125);
    await panel.getByLabel('滤镜强度数值').fill('100');
    await until(async () => (await draft())?.recipe.colorNodes[0].params.temperatureOffset === 0.25);
    assert.equal((await api('/photos/' + photoId)).currentRevisionId, baseline.currentRevisionId);
    await panel.getByLabel('滤镜强度数值').fill('0');
    await expect(page.locator('.save-status')).toHaveText('已保存');
    await until(async () => (await draft()) === null);
    assert.deepEqual((await api('/photos/' + photoId)).currentRevision.recipe, baseline.currentRevision.recipe);
  });
  await check('M2 部分强度应用保留裁剪并生成真实预览', async () => {
    await page.getByRole('button', { name: '裁剪', exact: true }).click();
    await page.getByLabel('宽度 %', { exact: true }).fill('80');
    await page.getByLabel('宽度 %', { exact: true }).press('Tab');
    await page.getByRole('button', { name: '完成裁剪', exact: true }).click();
    cropped = await save();
    const before = await page.locator('.result-pane img').getAttribute('src');
    await openLooks();
    await panel.getByRole('button', { name: '暖调日光', exact: true }).click();
    await panel.getByLabel('滤镜强度数值').fill('50');
    await until(async () => Math.abs((await draft())?.recipe.colorNodes[0].params.temperatureOffset - 0.125) < 1e-9);
    const current = await draft();
    assert.equal(current.recipe.framing.crop.width, 0.8);
    assert.ok(Math.abs(current.recipe.colorNodes[0].params.exposureEv - (-0.425)) < 1e-9);
    await expect.poll(() => page.locator('.result-pane img').getAttribute('src'), { timeout: 45000 }).not.toBe(before);
    await loaded();
    const saved = await save(); warmRevision = saved.currentRevisionId; warmRecipe = saved.currentRevision.recipe;
    report.colorTools = { source: 'assets/samples/astronaut.png', photoId, warmRevision, warmRecipe };
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'm2-studio.png') });
  });
  await check('M2 轻松模式复用滤镜且切图会清除候选', async () => {
    await creative();
    await page.getByRole('button', { name: '滤镜', exact: true }).click();
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: '冷调静谧', exact: true }).click();
    await page.getByRole('button', { name: '打开 coffee.jpg', exact: true }).first().click();
    await loaded();
    await expect(panel.locator('.looks-candidate')).toHaveCount(0);
    await page.getByRole('button', { name: '打开 astronaut.png', exact: true }).first().click();
    await loaded();
    await expect(panel.locator('.looks-candidate')).toHaveCount(0);
    await page.getByRole('button', { name: '历史', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '恢复正式版本', exact: true }).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    await page.getByRole('button', { name: '滤镜', exact: true }).click();
    await until(async () => (await draft()) === null);
    assert.equal((await api('/photos/' + photoId)).currentRevisionId, warmRevision);
  });
  await check('M2 真实原图分析给出原因且取消不会修改照片', async () => {
    await expect(panel.getByRole('button', { name: '分析原图', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: '分析原图', exact: true }).click();
    await expect(panel.locator('.looks-reasons')).toBeVisible();
    await expect(panel).toContainText('不代表美学评分');
    await expect(panel).toContainText('夜景');
    assert.equal(await draft(), null);
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'm2-creative.png') });
    await panel.getByRole('button', { name: '取消候选', exact: true }).click();
    assert.equal(await draft(), null);
  });
  await check('M2 异步分析晚到不会覆盖切换后的照片', async () => {
    // A delayed real response tests the race; no synthetic image or business response is used.
    const cdp = await context.newCDPSession(page);
    let held;
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    const paused = new Promise(resolve => { held = resolve; });
    cdp.on('Fetch.requestPaused', async event => {
      held(); await gate;
      await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*api/v1/artifacts/*/content', resourceType: 'Fetch', requestStage: 'Response' }] });
    try {
      await panel.getByRole('button', { name: '分析原图', exact: true }).click();
      await Promise.race([paused, new Promise((_, reject) => setTimeout(() => reject(new Error('未捕获真实分析读取')), 10000))]);
      await page.getByRole('button', { name: '打开 coffee.jpg', exact: true }).first().click();
      resume();
      await expect(panel.locator('.looks-candidate')).toHaveCount(0);
    } finally {
      resume(); await cdp.send('Fetch.disable'); await cdp.detach();
    }
    await page.getByRole('button', { name: '打开 astronaut.png', exact: true }).first().click();
    await loaded();
    await expect(panel.locator('.looks-candidate')).toHaveCount(0);
    assert.equal(await draft(), null);
  });
  await check('M2 候选在手工编辑后失效，原有草稿保留', async () => {
    await studio();
    if (!(await page.getByLabel('曝光数值').isVisible())) await page.getByRole('button', { name: '基础调色', exact: true }).click();
    await openLooks();
    await panel.getByRole('button', { name: '自然通透', exact: true }).click();
    await page.getByLabel('曝光数值').fill('-0.2');
    await page.getByLabel('曝光数值').press('Tab');
    await expect(panel.locator('.looks-candidate')).toHaveCount(0);
    await until(async () => (await draft())?.recipe.colorNodes[0].params.exposureEv === -0.2);
    await page.getByRole('button', { name: '编辑历史', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('button', { name: '恢复正式版本', exact: true }).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    assert.equal((await api('/photos/' + photoId)).currentRevisionId, warmRevision);
  });
  await check('M2 PNG 下载像素符合已保存的滤镜参数与裁剪', async () => {
    await page.getByRole('button', { name: '清空', exact: true }).click();
    await page.getByRole('button', { name: '打开 astronaut.png', exact: true }).first().click();
    await page.locator('.export-button').click();
    await page.getByLabel('文件格式').selectOption('PNG');
    const pending = page.waitForResponse(r => r.url().endsWith('/api/v1/export-batches') && r.request().method() === 'POST');
    await page.getByRole('button', { name: '开始导出' }).click();
    const batch = (await (await pending).json()).data;
    assert.equal(batch.items.length, 1);
    const job = await until(async () => {
      const value = await api('/jobs/' + batch.items[0].jobId); return value.state === 'SUCCEEDED' && value;
    });
    const artifactId = job.artifacts.find(a => a.role === 'EXPORT').id;
    const link = page.locator(`a[href*="${artifactId}"]`);
    await expect(link).toBeVisible({ timeout: 30000 });
    const waiting = page.waitForEvent('download'); await link.click();
    const download = await waiting; assert.equal(await download.failure(), null);
    const target = path.join(runDir, 'color-look.png'); await download.saveAs(target);
    report.colorTools.download = { path: target, artifact: job.artifacts.find(a => a.role === 'EXPORT') };
    const evidence = path.join(runDir, 'color-tools-download.json');
    fs.writeFileSync(evidence, JSON.stringify(report.colorTools));
    const checked = spawnSync(python, [path.join(root, 'scripts/verify-color-download.py'), evidence], { windowsHide: true, encoding: 'utf8' });
    assert.equal(checked.status, 0, checked.stderr);
    report.colorTools.pixelValidation = JSON.parse(checked.stdout);
    await closeDialog();
    return report.colorTools.pixelValidation;
  });
  await check('M2 刷新后滤镜历史和构图保持一致', async () => {
    await page.reload(); await loaded();
    const photo = await api('/photos/' + photoId);
    assert.equal(photo.currentRevisionId, warmRevision);
    assert.deepEqual(photo.currentRevision.recipe, warmRecipe);
    await expect(page.locator('.save-status')).toHaveText('已保存');
    if (!(await page.getByLabel('曝光数值').isVisible())) await page.getByRole('button', { name: '基础调色', exact: true }).click();
    await openLooks();
    await panel.getByRole('button', { name: '暖调日光', exact: true }).click();
    await page.screenshot({ animations: 'disabled', path: path.join(runDir, 'm2-studio.png') });
    await panel.getByRole('button', { name: '撤销本次滤镜', exact: true }).click();
  });
}
