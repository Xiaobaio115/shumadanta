import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyTabRecovery({ page, expect, root, base, report, check, image, read, until }) {
  const button = (tab, name) => tab.getByRole('button', {name, exact:true});
  let photoId, projectId, firstRevision, savedA;
  const exposure = tab => tab.getByLabel('曝光数值', {exact:true});
  const versions = async () => (await read(`/photos/${photoId}/revisions`)).items;
  const exposureOf = revision => revision.recipe.colorNodes[0].params.exposureEv;
  await check('Import photograph and establish original revision', async () => {
    await page.goto(base+'/');
    await button(page,'新建项目并导入').click();
    const dialog=page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('双窗口草稿');
    await dialog.locator('input[type=file]').setInputFiles(path.join(root,'frontend/public/samples/coffee.png'));
    const imported=page.waitForResponse(r=>r.url().endsWith('/imports') && r.request().method()==='POST');
    await button(dialog,'导入照片').click();
    const res=await imported;
    assert.ok(res.ok());
    const batch=(await res.json()).data;
    assert.equal(batch.photoIds.length,1);
    [photoId]=batch.photoIds;
    projectId=new URL(res.url()).pathname.split('/')[4];
    await until('ingest complete',async()=> (await read('/jobs/'+batch.ingestJobIds[0])).state==='SUCCEEDED');
    await button(dialog,'完成').click();
    [firstRevision]=await versions();
    return {photoId, original:firstRevision.id};
  });
  const peer=await page.context().newPage();
  peer.on('pageerror', error=>report.pageErrors.push(String(error)));
  async function openTab(tab,mode) {
    await tab.goto(`${base}/#/${mode}/${projectId}?photoId=${photoId}`);
    await image(tab);
    if(mode==='creative') await tab.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true}).click();
    await expect(exposure(tab)).toBeVisible();
  }
  async function edit(tab, value) {
    const requested = tab.waitForResponse(res => res.url().endsWith(`/photos/${photoId}/draft-previews`) &&
      res.request().method() === 'POST' && res.request().postDataJSON()?.recipe?.colorNodes[0]?.params.exposureEv === value);
    await exposure(tab).fill(String(value));
    await exposure(tab).press('Tab');
    await expect(tab.locator('.save-status')).toHaveText('未保存');
    assert.ok((await requested).ok());
  }
  try {
    await check('Open one photo in studio and creative before editing',async()=>{
      await openTab(page,'studio'); await openTab(peer,'creative');
      assert.equal((await versions()).length,1);
      return {photoId};
    });
    await check('Edit different exposures and explicitly save studio only',async()=>{
      await edit(page,0.4); await edit(peer,-0.7);
      assert.equal((await versions()).length,1);
      await button(page,'保存版本').click();
      await expect(page.locator('.save-status')).toHaveText('已保存');
      savedA=(await read('/photos/'+photoId)).currentRevision;
      assert.equal(exposureOf(savedA),0.4);
      assert.equal((await versions()).length,2);
      return {savedRevision:savedA.id,studioEV:0.4,creativeEV:-0.7};
    });
    await check('Reload creative and confirm recovery on changed baseline',async()=>{
      await peer.reload(); await image(peer);
      await expect(button(peer,'恢复草稿')).toBeVisible({timeout:6000});
      await button(peer,'恢复草稿').click();
      const dialog=peer.getByRole('dialog',{name:'草稿基线已变化'});
      await button(dialog,'取消').click();
      await expect(button(peer,'恢复草稿')).toBeVisible();
      await button(peer,'恢复草稿').click(); await button(dialog,'使用这份草稿').click();
      if(!await exposure(peer).isVisible()) await peer.locator('.creative-category-row').getByRole('button',{name:'调色',exact:true}).click();
      await expect(exposure(peer)).toHaveValue('-0.7');
      assert.equal((await versions()).length,2);
      return {restoredEV:-0.7,versionsBeforeExplicitSave:2};
    });
    await check('Save recovered creative draft once and keep studio revision',async()=>{
      await button(peer,'保存版本').click();
      await expect(peer.locator('.save-status')).toHaveText('已保存');
      const history=await versions();
      assert.equal(history.length,3);
      const last=(await read('/photos/'+photoId)).currentRevision;
      assert.equal(last.parentId,savedA.id);
      assert.equal(exposureOf(last),-0.7);
      assert.equal(exposureOf(history.find(r=>r.id===savedA.id)),0.4);
      await peer.reload(); await image(peer); await expect(button(peer,'恢复草稿')).toHaveCount(0);
      return {versions:history.length,parent:savedA.id,recoveredRevision:last.id};
    });
  } finally { await peer.close(); }
}
