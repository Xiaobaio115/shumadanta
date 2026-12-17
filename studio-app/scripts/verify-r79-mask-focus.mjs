// R79 bundled web assets, headless Edge and the existing HTTP fixture. No local server.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
const base=fs.readFileSync(new URL('./verify-r78-mask-focus.mjs',import.meta.url));
assert.equal(createHash('sha256').update(base).digest('hex'),'b22ed2119b51e330976aaf531d8c5ec408c5b2823b12a4af311f5971c963dc5a');
async function verifyProbe(page, result, backend) {
  const stage=page.locator('.canvas-stage'), frame=page.getByTestId('mask-image-frame');
  const probe=page.getByTestId('alpha-probe'), bar=page.getByTestId('alpha-probe-readout');
  await page.getByRole('button',{name:'AI 识别主体',exact:true}).click();
  const locate=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});
  if(await locate.isVisible())await locate.click();
  await expect(probe).toBeEnabled();
  await expect.poll(async()=> (await draft(page)).previewReady).toBe(true);
  await settle(page);
  const before=await draft(page), count=backend.writes.length;
  await probe.click(); await expect(bar).toBeVisible();
  await page.getByTestId('alpha-inspection').selectOption('partial');
  const zoom=page.getByLabel('预览缩放百分比');
  await zoom.fill('400'); await zoom.press('Enter'); await stage.focus(); await settle(page);
  const box=await stage.boundingBox(), x=box.x+box.width/2, y=box.y+box.height/2;
  assert.ok(box.height>100 && box.width>150);
  await page.mouse.move(x-25,y-25); await page.mouse.down(); await page.mouse.move(x+25,y+25);await page.mouse.up();
  const stats=page.getByTestId('alpha-probe-stats');
  await expect(stats).toContainText('非零');
  const oldText=await stats.textContent();
  for(const button of ['left','middle']) {
    const start=await frame.boundingBox();await stage.focus();
    if(button==='left') await page.keyboard.down('Space');
    await page.mouse.move(x,y);await page.mouse.down({button});await page.mouse.move(x,y+18,{steps:4});await page.mouse.up({button});
    if(button==='left')await page.keyboard.up('Space');
    await settle(page);const after=await frame.boundingBox();
    assert.ok(Math.abs(after.y-start.y-18)<1,`Pan ${button} moved ${after.y-start.y}`);
    await expect(probe).toHaveAttribute('aria-pressed','true');await expect(stats).toHaveText(oldText);
  }
  assert.deepEqual(await draft(page),before);assert.equal(backend.writes.length,count);
  await page.getByRole('button',{name:'画布擦除模型蒙版',exact:true}).click();
  await expect(bar).toBeHidden();await expect(probe).toHaveAttribute('aria-pressed','false');
  await probe.click();await expect(bar).toBeVisible();await expect(stats).toHaveCount(0);
  await page.goto(origin+'/#/studio/project?photoId=p2');
  await expect.poll(()=>page.evaluate(()=>document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('editor').active?.draft.source.photoId)).toBe('p2');
  await expect(bar).toBeHidden();await expect(probe).toHaveCount(0);
  Object.assign(result,{viewport:page.viewportSize(),spacePan:true,middlePan:true,stableSelection:true,toolExit:true,photoExit:true,draftUnchanged:true,viewWrites:[]});
}
let source=base.toString().replace('7ea3378d-d771-4803-9a51-92b008778f14','1ebbe264-cdf1-433b-8a2a-6d4d0019414a')
  .replace('const backend = await mockBackend(page);', `const backend = await mockBackend(page); await page.route(origin+'/api/v1/system/capabilities',route=>route.fulfill({json:{data:{tools:[{toolId:'MASK_REFINE',availability:'READY'}],worker:{}}}}));`)
  .replaceAll('import.meta.filename',"path.join(frontend,'../scripts/verify-r79-mask-focus.mjs')")
  .replace('let browser;',verifyProbe.toString()+'\nlet browser;')
  .replace("'BRUSH', 'POLYGON']", "'BRUSH', 'POLYGON', 'PROBE_SMALL', 'PROBE_LARGE']")
  .replace('viewport: { width: 1600',"viewport: kind==='PROBE_SMALL'?{width:1152,height:720}:{ width: 1600")
  .replace('await verify(page, result, backend);',"await (kind.startsWith('PROBE')?verifyProbe:verify)(page, result, backend);");
const tmp=new URL(`./.r79-focus-${randomUUID()}.mjs`,import.meta.url);
fs.writeFileSync(tmp,source,{flag:'wx'});
try {await import(tmp.href);} finally {fs.unlinkSync(tmp);}

