import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const base='http://127.0.0.1:8080';
const copy=x=>structuredClone(x);
export async function verifyCreativeUi(ctx) {
  const {page,check,api,until,loaded,runDir,expect,portrait,fixtures,finished,recordJob,exported,closeDialog}=ctx;
  const source=fixtures['portrait.png'].path;
  const start=await api('/photos/'+portrait.id);let saved;
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),portrait.id);
  const recipe=async()=>{const d=await draft();return d?.recipe??(await api('/photos/'+portrait.id)).currentRevision.recipe;};
  const tickets=new Map();
  const track=response=>{if(response.url().endsWith('/photos/'+portrait.id+'/draft-previews')&&response.ok())void response.json().then(body=>{if(body.data?.draftHash)tickets.set(body.data.draftHash,body.data);}).catch(()=>{});};
  page.on('response',track);
  const ready=async()=>{const d=await draft();if(d)await until(async()=>{const ticket=tickets.get(d.draftHash);if(!ticket)return false;const j=await api('/jobs/'+ticket.jobId);if(j.state==='FAILED')throw Error(JSON.stringify(j));const a=j.artifacts.find(a=>a.role==='PREVIEW');return j.state==='SUCCEEDED'&&a&&(await page.locator('.result-pane img').getAttribute('src'))?.includes(a.id);},120000);await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:120000});await loaded();};
  const set=async(label,value)=>{const input=page.getByLabel(label,{exact:true});await input.fill(String(value));await input.press('Tab');};
  const click=async label=>page.getByRole('button',{name:label,exact:true}).click();
  const mode=async label=>page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:label,exact:true}).click();
  try {
    await check('R6 手动妆发可见选区、位置调整及强度立即更新真实草稿',async()=>{
      await click('手动妆发与修补');
      await page.getByTestId('creative-local-kind').selectOption('LOCAL_TINT');
      await page.getByTestId('creative-add-RADIAL').click();
      await expect(page.getByLabel('蒙版影响区域',{exact:true})).toBeVisible();
      await page.locator('.mask-coordinates summary').click();
      await set('蒙版起点 X',30);await set('蒙版起点 Y',8);await set('蒙版终点 X',60);await set('蒙版终点 Y',40);
      await page.getByTestId('tint-preset').selectOption('#70452E');await set('妆发强度',.65);
      const r=await recipe();const l=r.localAdjustments.at(-1);assert.equal(l.kind,'LOCAL_TINT');assert.equal(l.params.amount,.65);assert.equal(l.mask.x1,.3);
      await page.screenshot({animations:'disabled',path:path.join(runDir,'r6-professional-tint-mask.png')});
      await click('查看处理结果');await ready();return {kind:l.kind,mask:l.mask,params:l.params};
    });
    await check('R6 局部模糊和仿制修补参数直接进入草稿、可撤销重做',async()=>{
      await page.getByTestId('creative-local-kind').selectOption('LOCAL_BLUR');await page.getByTestId('creative-add-RADIAL').click();await set('模糊强度',.35);await set('模糊半径',.012);await click('查看处理结果');await ready();
      await page.getByTestId('creative-local-kind').selectOption('LOCAL_HEAL');await page.getByTestId('creative-add-RADIAL').click();await set('修补强度',.2);await set('取样偏移 X',.08);await set('取样偏移 Y',-.05);
      const changed=copy(await recipe());await click('撤销草稿操作');assert.notDeepEqual(await recipe(),changed);await click('重做草稿操作');assert.deepEqual(await recipe(),changed);
      await click('查看处理结果');await ready();return {kinds:changed.localAdjustments.map(l=>l.kind)};
    });
    await check('R6 基础细节与可编辑文字贴纸真实预览、顺序开关删除',async()=>{
      await click('细节增强');await set('基础降噪数值',.2);await set('清晰度数值',.15);await ready();
      await click('文字与贴纸');await page.getByTestId('overlay-add-text').click();await page.getByTestId('overlay-text').fill('数码蛋挞');await set('位置 X',.5);await set('位置 Y',.85);await set('图层大小',.55);await set('图层角度',-8);await set('图层透明度',.9);
      await page.getByTestId('overlay-add-STAR').click();await set('位置 X',.82);await set('位置 Y',.16);await set('图层大小',.18);await set('图层角度',20);await set('图层透明度',.75);
      const originalOrder=(await recipe()).overlays.map(l=>l.id);await page.getByTestId('overlay-up').click();assert.deepEqual((await recipe()).overlays.map(l=>l.id),copy(originalOrder).reverse());await page.getByTestId('overlay-down').click();assert.deepEqual((await recipe()).overlays.map(l=>l.id),originalOrder);
      await page.getByTestId('overlay-enabled').uncheck();assert.equal((await recipe()).overlays[1].enabled,false);await page.getByTestId('overlay-enabled').check();
      await page.getByTestId('overlay-add-RING').click();assert.equal((await recipe()).overlays.length,3);await page.getByTestId('overlay-remove').click();assert.equal((await recipe()).overlays.length,2);await ready();
      await page.screenshot({animations:'disabled',path:path.join(runDir,'r6-professional-overlays.png')});return {layers:(await recipe()).overlays};
    });
    let beforeAssistant;
    await check('R6 规则助手生成独立候选，确认前当前草稿与画布保持',async()=>{
      beforeAssistant=copy(await recipe());const d=await draft(),url=await page.locator('.result-pane img').getAttribute('src');
      await page.locator('.inspector-tabs').getByRole('button',{name:'AI 助手',exact:true}).click();await page.getByTestId('assistant-plan').selectOption('NATURAL_BRIGHT');
      await page.getByTestId('assistant-generate').click();await expect(page.getByTestId('assistant-apply')).toBeEnabled({timeout:120000});await expect(page.getByTestId('assistant-preview')).toBeVisible();
      await expect.poll(()=>page.getByTestId('assistant-preview').evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true);
      assert.deepEqual(await recipe(),beforeAssistant);assert.equal((await draft()).draftHash,d.draftHash);assert.equal(await page.locator('.result-pane img').getAttribute('src'),url);assert.ok(await page.getByTestId('assistant-step').count()>=2);
      const image=await page.getByTestId('assistant-preview').getAttribute('src');assert.notEqual(image,url);await page.screenshot({animations:'disabled',path:path.join(runDir,'r6-assistant-candidate.png')});return {draftUnchanged:true,candidateUrl:image};
    });
    await check('R6 助手确认后一次写草稿，单次撤销可恢复整个方案',async()=>{
      await page.getByTestId('assistant-apply').click();await expect(page.getByTestId('assistant-status')).toContainText('方案已写入草稿');const applied=copy(await recipe());assert.notDeepEqual(applied,beforeAssistant);await ready();
      await click('撤销草稿操作');assert.deepEqual(await recipe(),beforeAssistant);await click('重做草稿操作');assert.deepEqual(await recipe(),applied);await ready();return {atomicUndo:true};
    });
    await check('R6 助手旧候选在手动改参后失效，重新规划方可应用',async()=>{
      await page.getByTestId('assistant-plan').selectOption('WARM_PORTRAIT');await page.getByTestId('assistant-generate').click();await expect(page.getByTestId('assistant-apply')).toBeEnabled({timeout:120000});
      await page.locator('.inspector-tabs').getByRole('button',{name:'编辑',exact:true}).click();await click('基础调色');await set('曝光数值',.23);await ready();
      await page.locator('.inspector-tabs').getByRole('button',{name:'AI 助手',exact:true}).click();await expect(page.getByTestId('assistant-conflict')).toBeVisible();await expect(page.getByTestId('assistant-apply')).toBeDisabled();
      await page.getByTestId('assistant-generate').click();await expect(page.getByTestId('assistant-apply')).toBeEnabled({timeout:120000});await page.getByTestId('assistant-apply').click();await expect(page.getByTestId('assistant-status')).toContainText('方案已写入草稿');await ready();return {staleBlocked:true,regenerated:true};
    });
    await check('R6 轻松与专业共享全部编辑参数，轻松文字修改即时预览',async()=>{
      const before=copy(await recipe());await mode('轻松创作');await expect(page.getByRole('dialog')).toBeVisible();await closeDialog();await click('文字');assert.deepEqual(await recipe(),before);await expect(page.getByTestId('overlay-list').getByRole('button')).toHaveCount(2);
      await page.getByTestId('overlay-list').getByRole('button').first().click();await page.getByTestId('overlay-text').fill('数码蛋挞 · 创作');await ready();const d=await draft();await recordJob(await finished(tickets.get(d.draftHash).jobId),source,d.recipe,'r6-ui-preview');
      await click('收起工具参数');await page.screenshot({animations:'disabled',path:path.join(runDir,'r6-creative-preview.png')});return {localLayers:d.recipe.localAdjustments.length,overlays:d.recipe.overlays.length};
    });
    await check('R6 刷新恢复完整配方、正式保存及浏览器原生PNG下载',async()=>{
      const r=copy(await recipe());await page.reload();await click('恢复草稿');await loaded();assert.deepEqual(await recipe(),r);await click('保存版本');saved=await until(async()=>{const p=await api('/photos/'+portrait.id);return p.currentRevisionId!==start.currentRevisionId&&p;});assert.deepEqual(saved.currentRevision.recipe,r);await expect(page.locator('.save-status')).toHaveText('已保存');await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:120000});
      await click('清空');await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await click('开始导出');const batch=(await(await pending).json()).data;assert.equal(batch.items[0].revisionId,saved.currentRevisionId);const job=await finished(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact);
      const link=page.locator('a[href*="'+artifact.id+'"]');await expect(link).toBeVisible({timeout:30000});const downloaded=page.waitForEvent('download');await link.click();const download=await downloaded;assert.equal(await download.failure(),null);const output=path.join(runDir,'r6-ui-export.png');await download.saveAs(output);ctx.report.creative.cases.push({name:'r6-ui-export',source,recipe:saved.currentRevision.recipe,path:output,artifact,format:'PNG'});await closeDialog();return {revisionId:saved.currentRevisionId,artifact:artifact.id};
    });
    await check('R6 正式历史恢复原图和完整创作版本，配方及分支保持',async()=>{
      await mode('专业工作室');await click('编辑历史');await page.locator('.history-tree button').filter({hasText:'版本 0 · 原始照片'}).click();await until(async()=>(await api('/photos/'+portrait.id)).currentRevisionId===start.currentRevisionId);await loaded();const r=(await api('/photos/'+portrait.id)).currentRevision.recipe;assert.equal(r.localAdjustments.length,0);assert.equal(r.overlays.length,0);
      await page.locator('.history-tree button').filter({hasText:'版本 1 ·'}).click();await until(async()=>(await api('/photos/'+portrait.id)).currentRevisionId===saved.currentRevisionId);await loaded();assert.deepEqual((await api('/photos/'+portrait.id)).currentRevision.recipe,saved.currentRevision.recipe);return {versions:(await api('/photos/'+portrait.id+'/revisions')).items.length};
    });
  } finally { page.off('response',track); }
}
