import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export async function verifyOverlapCheek({page, expect, root, run, base, report, read, until, check, hash, image, python}) {
  const protocol = path.join(root,'verification/r43-overlap-cheek.json');
  const plan = JSON.parse(fs.readFileSync(protocol,'utf8').replace(/^\uFEFF/,''));
  fs.copyFileSync(protocol,path.join(run,'protocol.json'));
  const source = path.join(root,plan.source);
  assert.equal(hash(source),plan.sourceSha256);
  const oldRecipeFile=path.join(root,plan.archive,'group-full-six-beauty-balanced-saved-recipe.json');
  const old=JSON.parse(fs.readFileSync(oldRecipeFile,'utf8'));
  report.inputs={source:plan.source,sourceSha256:hash(source),protocolSha256:hash(protocol),oldRecipeSha256:hash(oldRecipeFile)};
  const button = name => page.getByRole('button',{name,exact:true});
  const getJob = id => until('job '+id, async()=>{
    const j=await read('/jobs/'+id);assert.ok(!['CANCELLED','FAILED'].includes(j.state),JSON.stringify(j.error));return j.state==='SUCCEEDED'&&j;
  },150000);
  let photoId, initial;
  async function exportPng(revisionId, name) {
    await button('导出').click();const dialog=page.getByRole('dialog',{name:'导出照片'});
    await dialog.getByLabel('文件格式').selectOption('PNG');
    const posted=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'开始导出',exact:true}).click();const response=await posted;
    assert.ok(response.ok());const items=(await response.json()).data.items;assert.equal(items.length,1);assert.equal(items[0].revisionId,revisionId);
    const job=await getJob(items[0].jobId);const artifact=job.artifacts.find(a=>a.role==='EXPORT');
    const bytes=await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');assert.ok(bytes.ok);
    const out=path.join(run,name);fs.writeFileSync(out,Buffer.from(await bytes.arrayBuffer()),{flag:'wx'});assert.equal(hash(out),artifact.sha256);
    await page.getByRole('dialog',{name:'任务中心'}).getByRole('button',{name:'关闭对话框',exact:true}).click();return {name,sha256:hash(out),revisionId};
  }
  await check('Import the licensed group portrait and export its untouched pixels',async()=>{
    await page.goto(base+'/');await button('新建项目并导入').click();const dialog=page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('合影肤色取样');await dialog.locator('input[type=file]').setInputFiles(source);
    const posted=page.waitForResponse(r=>/\/imports$/.test(r.url())&&r.request().method()==='POST');await dialog.getByRole('button',{name:'导入照片',exact:true}).click();
    const result=await posted;assert.ok(result.ok());const imp=(await result.json()).data;assert.deepEqual(imp.rejected,[]);[photoId]=imp.photoIds;
    for(const id of imp.ingestJobIds)await getJob(id);await dialog.getByRole('button',{name:'完成',exact:true}).click();
    const projectId=new URL(result.url()).pathname.split('/')[4];await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    initial=await read('/photos/'+photoId);assert.deepEqual([initial.width,initial.height],plan.size);return exportPng(initial.currentRevisionId,'neutral.png');
  });
  await check('Create six real retouch layers in Easy mode and preserve the five control samples',async()=>{
    await button('轻松创作').click();await page.locator('.creative-tools').getByRole('button',{name:'美颜',exact:true}).click();
    await page.getByTestId('beauty-balanced').click();
    const draft=await until('six layer beauty draft',()=>page.evaluate(id=>{
      const r=JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe;return r?.localAdjustments?.length===6 && r;
    },photoId),180000);
    for(const [i,l] of draft.localAdjustments.entries()) {
      const prev=old.localAdjustments[i];assert.deepEqual(l.mask,prev.mask);const params=structuredClone(l.params);
      if(i===plan.targetLayerIndex) {
        assert.notDeepEqual(params.skinRange,prev.params.skinRange);params.skinRange.sampleX=prev.params.skinRange.sampleX;params.skinRange.sampleY=prev.params.skinRange.sampleY;
      }
      assert.deepEqual(params,prev.params);
    }
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,initial.currentRevisionId);
    await button('专业工作室').click();await image();await button('保存版本').click();await expect(page.locator('.save-status')).toHaveText('已保存');
    const saved=await read('/photos/'+photoId);assert.deepEqual(saved.currentRevision.recipe.localAdjustments,draft.localAdjustments);
    fs.writeFileSync(path.join(run,'recipe.json'),JSON.stringify(saved.currentRevision.recipe,null,2));return exportPng(saved.currentRevisionId,'beauty.png');
  });
  await check('Compare protected lens cores and the entire sample square at native resolution',async()=>{
    const measured=spawnSync(python,['-B',path.join(run,'r43-overlap-cheek-pixels.py'),root,run],{encoding:'utf8',windowsHide:true});
    assert.equal(measured.status,0,measured.stderr);return JSON.parse(measured.stdout);
  });
  await check('Protect the rim in Studio without suppressing cheek retouch',async()=>{
    const heading=page.locator('.inspector-panel').getByRole('button',{name:'人像精修',exact:true});
    if(await heading.getAttribute('aria-expanded')!=='true') await heading.click();
    const layers=page.getByRole('region',{name:'局部柔肤',exact:true});
    await layers.getByLabel('蒙版列表',{exact:true}).getByRole('button').nth(plan.targetLayerIndex).click();
    const feature=layers.getByRole('region',{name:'五官保护',exact:true});
    await feature.locator('summary').filter({hasText:'右侧眼眉保护范围'}).click();
    const radius=feature.getByLabel('右侧眼眉保护纵向半径',{exact:true});
    const before=await read('/photos/'+photoId);
    const expected=structuredClone(before.currentRevision.recipe.localAdjustments);
    expected[plan.targetLayerIndex].mask.features.find(f=>f.id==='eye-2').ry=.42;
    await radius.fill('42');await radius.press('Tab');
    await button('保存版本').click();await expect(page.locator('.save-status')).toHaveText('已保存');
    const after=await read('/photos/'+photoId);
    assert.notEqual(after.currentRevisionId,before.currentRevisionId);
    assert.deepEqual(after.currentRevision.recipe.localAdjustments,expected);
    const exported=await exportPng(after.currentRevisionId,'manual.png');
    const measured=spawnSync(python,['-B',path.join(run,'r43-overlap-cheek-pixels.py'),root,run,'manual'],{encoding:'utf8',windowsHide:true});
    assert.equal(measured.status,0,measured.stderr);
    return {...exported,...JSON.parse(measured.stdout)};
  });
}
