import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { root, python } from './environment.mjs';

export async function verifyManualMasks({ page, check, api, until, loaded, runDir, report, photoId, expect, closeDialog }) {
  const panel = page.getByRole('region', {name:'手动蒙版'});
  // Sections with an accessible name use the region role.
  const studio = () => page.getByRole('navigation', {name:'工作模式'}).getByRole('button',{name:'专业工作室'}).click();
  const creative = () => page.getByRole('navigation', {name:'工作模式'}).getByRole('button',{name:'轻松创作'}).click();
  async function draft() { return page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),photoId); }
  async function ready() { await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:60000}); await loaded(); }
  async function openMasks() { if (!(await panel.isVisible())) await page.getByRole('button',{name:'蒙版与图层',exact:true}).click(); await expect(panel).toBeVisible(); }
  async function save() {
    const old = (await api('/photos/'+photoId)).currentRevisionId;
    await page.getByRole('button',{name:'保存版本',exact:true}).click();
    const photo = await until(async()=>{const p=await api('/photos/'+photoId);return p.currentRevisionId!==old && p;});
    await expect(page.locator('.save-status')).toHaveText('已保存'); await ready(); return photo;
  }
  async function finishRange() {
    const button = page.getByRole('button', { name: '完成范围编辑，查看结果', exact: true });
    if (await button.isVisible()) await button.click();
  }
  async function dragHandle(name, dx, dy) {
    const image = await page.locator('.original-pane .image-transform').boundingBox();
    const handle = await page.getByRole('button', { name, exact: true }).boundingBox();
    assert.ok(image && handle, 'visible image and transform handle');
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + image.width * dx, y + image.height * dy, { steps: 8 });
    await page.mouse.up();
  }
  async function currentMask(index = 0) { return (await draft()).recipe.localAdjustments[index].mask; }
  function near(actual, expected) { assert.ok(Math.abs(actual - expected) < .006, `${actual} should equal ${expected}`); }
  let saved, previous, expected;
  await check('M3 椭圆蒙版即时预览且不改变全局调色与裁剪',async()=>{
    await studio(); await openMasks(); previous = await api('/photos/'+photoId);
    const image = await page.locator('.result-pane img').getAttribute('src');
    await panel.getByRole('button',{name:'添加椭圆蒙版',exact:true}).click();
    await until(async()=>(await draft())?.recipe.localAdjustments.length===1);
    const recipe=(await draft()).recipe;
    assert.deepEqual(recipe.colorNodes,previous.currentRevision.recipe.colorNodes);
    assert.deepEqual(recipe.framing,previous.currentRevision.recipe.framing);
    await expect(page.getByLabel('蒙版影响区域', {exact:true})).toBeVisible();
    await expect(page.getByRole('button', {name:'移动蒙版',exact:true})).toBeVisible();
    await expect(page.getByRole('button', {name:'右下缩放',exact:true})).toBeVisible();
    await finishRange();
    await expect.poll(()=>page.locator('.result-pane img').getAttribute('src'),{timeout:60000}).not.toBe(image);
    await ready(); assert.equal((await api('/photos/'+photoId)).currentRevisionId,previous.currentRevisionId);
  });
  await check('M3 在完整原图上拖拽蒙版、取消拖拽不写入草稿',async()=>{
    await panel.getByRole('button',{name:'定位并编辑蒙版',exact:true}).click();
    await expect(page.getByLabel('蒙版影响区域')).toBeVisible();
    await expect.poll(()=>page.locator('.original-pane img').evaluate(i=>i.complete&&i.naturalWidth>1)).toBe(true);
    await page.getByRole('button',{name:'重画范围',exact:true}).click();
    const rect=await page.locator('.original-pane .image-transform').boundingBox();
    await page.mouse.move(rect.x+rect.width*.15,rect.y+rect.height*.2); await page.mouse.down();
    await page.mouse.move(rect.x+rect.width*.68,rect.y+rect.height*.82,{steps:8}); await page.mouse.up();
    await until(async()=>Math.abs((await draft())?.recipe.localAdjustments[0].mask.x1-.15)<.005);
    const before=(await draft()).recipe;
    await page.mouse.move(rect.x+rect.width*.3,rect.y+rect.height*.3); await page.mouse.down();
    await page.mouse.move(rect.x+rect.width*.6,rect.y+rect.height*.6,{steps:4});
    await page.locator('.canvas-stage').dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    assert.deepEqual((await draft()).recipe,before);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'m3-mask-range.png')});
    await panel.getByRole('button',{name:'查看处理结果',exact:true}).click();
    await panel.getByLabel('蒙版曝光数值').fill('0.75');
    await panel.getByLabel('蒙版羽化数值').fill('70');
    await until(async()=>(await draft())?.recipe.localAdjustments[0].mask.feather===.7);
    await ready();
  });
  await check('M3.1 选中即定位，拖动平移保持尺寸与参数，边界限制有效', async()=>{
    await panel.getByLabel('蒙版列表').getByRole('button').first().click();
    await expect(page.getByLabel('蒙版影响区域',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'移动 / 缩放',exact:true})).toHaveAttribute('aria-pressed','true');
    const before=await currentMask();
    await dragHandle('移动蒙版', .08, -.06);
    await until(async()=>Math.abs((await currentMask()).x1-before.x1-.08)<.006);
    const moved=await currentMask(); near(moved.y1,before.y1-.06);
    near(moved.x2-moved.x1,before.x2-before.x1); near(moved.y2-moved.y1,before.y2-before.y1);
    assert.equal(moved.feather,before.feather); assert.equal(moved.inverted,before.inverted);
    assert.equal((await draft()).recipe.localAdjustments[0].exposureEv,.75);
    await dragHandle('移动蒙版', -.9, 0);
    await until(async()=>(await currentMask()).x1===0);
    near((await currentMask()).x2,before.x2-before.x1);
    await dragHandle('移动蒙版', .18, .03);
    await until(async()=>Math.abs((await currentMask()).x1-.18)<.006);
  });
  await check('M3.1 椭圆控制点缩放与放大后的拖动保持原图坐标', async()=>{
    const before=await currentMask();
    await dragHandle('右下缩放', .1, -.08);
    await until(async()=>Math.abs((await currentMask()).x2-before.x2-.1)<.006);
    const resized=await currentMask(); near(resized.y2,before.y2-.08); near(resized.x1,before.x1); near(resized.y1,before.y1);
    await page.getByRole('button',{name:'放大',exact:true}).click();
    await dragHandle('移动蒙版', -.04, .025);
    await until(async()=>Math.abs((await currentMask()).x1-resized.x1+.04)<.006);
    const moved=await currentMask(); near(moved.y1,resized.y1+.025);
    near(moved.x2-moved.x1,resized.x2-resized.x1);
    await page.getByRole('button',{name:'定位蒙版',exact:true}).click();
    await page.screenshot({animations:'disabled',path:path.join(runDir,'m3-mask-transform.png')});
  });
  await check('M3.1 叠加可隐藏，方向键可微调，取消拖动不写入草稿',async()=>{
    const before=await currentMask();
    await page.getByLabel('显示橙色叠加',{exact:true}).uncheck();
    await expect(page.getByRole('button',{name:'移动蒙版',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'移动蒙版',exact:true}).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await until(async()=>Math.abs((await currentMask()).x1-before.x1-.01)<.002);
    const committed=await currentMask();
    const handle=await page.getByRole('button',{name:'移动蒙版',exact:true}).boundingBox();
    await page.mouse.move(handle.x+13,handle.y+13); await page.mouse.down();
    await page.mouse.move(handle.x+35,handle.y+42,{steps:4});
    await page.locator('.canvas-stage').dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    assert.deepEqual(await currentMask(),committed);
    await page.getByLabel('显示橙色叠加',{exact:true}).check();
    await finishRange(); await ready();
  });
  await check('M3 多蒙版、反选、启停、旋转与保存版本',async()=>{
    await panel.getByLabel('启用当前蒙版').uncheck();
    await until(async()=>(await draft())?.recipe.localAdjustments[0].enabled===false);
    await panel.getByLabel('启用当前蒙版').check();
    await panel.getByRole('button',{name:'添加线性渐变',exact:true}).click();
    await panel.getByLabel('蒙版曝光数值').fill('-0.3');
    await panel.getByLabel('蒙版羽化数值').fill('80');
    await panel.getByLabel('反选当前蒙版').check();
    await dragHandle('渐变起点', -.07, -.1);
    await until(async()=>Math.abs((await currentMask(1)).x1-.18)<.006);
    await dragHandle('渐变终点', .03, .12);
    await until(async()=>Math.abs((await currentMask(1)).y2-.62)<.006);
    const before=await currentMask(1);
    await dragHandle('移动蒙版', .04, -.03);
    await until(async()=>Math.abs((await currentMask(1)).x1-before.x1-.04)<.006);
    const moved=await currentMask(1);
    near(moved.x2-moved.x1,before.x2-before.x1); near(moved.y2-moved.y1,before.y2-before.y1);
    assert.equal(moved.feather,.8); assert.equal(moved.inverted,true);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'m3-gradient-transform.png')});
    await finishRange();
    await page.getByRole('button',{name:'顺时针旋转照片90度',exact:true}).click();
    await until(async()=>(await draft())?.recipe.localAdjustments[1].mask.inverted===true);
    saved=await save(); expected=saved.currentRevision.recipe;
    assert.equal(expected.localAdjustments.length,2);
    assert.equal(expected.framing.rotateQuarterTurns,1);
    report.manualMasks={source:'assets/samples/astronaut.png',photoId,revisionId:saved.currentRevisionId,warmRecipe:expected};
    for (const width of [1440,1280]) {await page.setViewportSize({width,height:900});await page.screenshot({animations:'disabled',path:path.join(runDir,`m3-studio-${width}.png`)});}
  });
  await check('M3 轻松模式共享蒙版和历史，刷新后仍可编辑',async()=>{
    await creative(); await page.getByRole('button',{name:'局部光线',exact:true}).click();
    await expect(page.getByLabel('蒙版影响区域',{exact:true})).toBeVisible();
    await finishRange();
    await expect(panel.getByLabel('蒙版曝光数值')).toHaveValue('-0.3');
    assert.deepEqual((await api('/photos/'+photoId)).currentRevision.recipe,expected);
    for (const width of [1440,1280]) {await page.setViewportSize({width,height:900});await page.screenshot({animations:'disabled',path:path.join(runDir,`m3-creative-${width}.png`)});}
    await page.reload(); await ready();
    await page.getByRole('button',{name:'局部光线',exact:true}).click();
    await expect(page.getByLabel('当前画布蒙版').locator('option')).toHaveCount(2);
    await page.getByLabel('当前画布蒙版').selectOption(expected.localAdjustments[1].id);
    // R3 keeps mask parameters accessible while editing; collapse explicitly for canvas space.
    await expect(page.locator('.creative-tray')).toBeVisible();
    await expect(panel.getByLabel('蒙版曝光数值')).toBeEnabled();
    await page.getByRole('button',{name:'收起工具参数',exact:true}).click();
    await expect(page.locator('.creative-tray')).toBeHidden();
    await expect(page.getByLabel('蒙版影响区域')).toBeVisible();
    await page.getByRole('button',{name:'重画范围',exact:true}).click();
    const rect=await page.locator('.original-pane .image-transform').boundingBox();
    await page.mouse.move(rect.x+rect.width*.2,rect.y+rect.height*.3);await page.mouse.down();
    await page.mouse.move(rect.x+rect.width*.7,rect.y+rect.height*.7,{steps:8});await page.mouse.up();
    await until(async()=>Math.abs((await draft())?.recipe.localAdjustments[1].mask.x1-.2)<.005);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'m3-creative-range.png')});
    await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();
    await page.getByRole('button',{name:'局部光线',exact:true}).click();
    await expect(page.locator('.creative-tray')).toBeVisible();
    await panel.getByLabel('蒙版曝光数值').fill('-0.6');
    await until(async()=>(await draft())?.recipe.localAdjustments[1].exposureEv===-.6);
    await page.reload(); await page.getByRole('button',{name:'恢复草稿',exact:true}).click();
    await ready(); await page.getByRole('button',{name:'局部光线',exact:true}).click();
    await page.getByLabel('当前画布蒙版').selectOption(expected.localAdjustments[1].id);
    await finishRange();
    await expect(panel.getByLabel('蒙版曝光数值')).toHaveValue('-0.6');
    await page.getByRole('button',{name:'历史',exact:true}).click();
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await page.getByRole('button',{name:'恢复正式版本',exact:true}).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await until(async()=>(await api('/photos/'+photoId)).currentRevisionId===previous.currentRevisionId);
    await page.getByRole('button',{name:'重做',exact:true}).click();
    await until(async()=>(await api('/photos/'+photoId)).currentRevisionId===saved.currentRevisionId);
    assert.deepEqual((await api('/photos/'+photoId)).currentRevision.recipe,expected);
  });
  await check('M3 删除蒙版只改草稿，可恢复正式版本',async()=>{
    await page.getByRole('button',{name:'局部光线',exact:true}).click();
    await page.getByLabel('当前画布蒙版').selectOption(expected.localAdjustments[1].id);
    await finishRange();
    await panel.getByRole('button',{name:'删除蒙版',exact:true}).click();
    await until(async()=>(await draft())?.recipe.localAdjustments.length===1);
    assert.equal((await api('/photos/'+photoId)).currentRevision.recipe.localAdjustments.length,2);
    await page.getByRole('button',{name:'历史',exact:true}).click();
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await page.getByRole('button',{name:'恢复正式版本',exact:true}).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
  });
  await check('M3 原生PNG下载逐像素符合蒙版、滤镜及裁剪旋转',async()=>{
    await page.getByRole('button',{name:'清空',exact:true}).click();
    await page.getByRole('button',{name:'打开 astronaut.png',exact:true}).first().click();
    await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');
    const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'开始导出'}).click();
    const batch=(await (await pending).json()).data;assert.equal(batch.items.length,1);
    const job=await until(async()=>{const j=await api('/jobs/'+batch.items[0].jobId);return j.state==='SUCCEEDED'&&j;});
    const artifact=job.artifacts.find(a=>a.role==='EXPORT');
    const link=page.locator(`a[href*="${artifact.id}"]`);await expect(link).toBeVisible({timeout:30000});
    const waiting=page.waitForEvent('download');await link.click();const download=await waiting;assert.equal(await download.failure(),null);
    const target=path.join(runDir,'manual-masks.png');await download.saveAs(target);
    report.manualMasks.download={path:target,artifact};
    const evidence=path.join(runDir,'manual-masks-download.json');fs.writeFileSync(evidence,JSON.stringify(report.manualMasks));
    const checked=spawnSync(python,[path.join(root,'scripts/verify-mask-download.py'),evidence],{windowsHide:true,encoding:'utf8'});
    assert.equal(checked.status,0,checked.stderr);report.manualMasks.pixelValidation=JSON.parse(checked.stdout);
    const originals=path.join(runDir,'data','originals');
    const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.ok(fs.readdirSync(originals,{recursive:true}).some(file=>{const p=path.join(originals,file);return fs.statSync(p).isFile()&&hash(p)===hash(path.join(root,'assets/samples/astronaut.png'));}));
    await closeDialog();return report.manualMasks.pixelValidation;
  });
}
