import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID, createHash} from 'node:crypto';
import {root, python} from './environment.mjs';
const base = 'http://127.0.0.1:8080/api/v1';

export async function verifyRelease({page, check, api, until, loaded, runDir, report, projectId, exportBatch, expect, closeDialog, restart}) {
  report.release = {zipDownloads: []};
  const url = id => `${base}/export-batches/${id}/download`;
  const card = id => page.locator(`[data-batch-id="${id}"]`);
  const zipControl = id => card(id).getByRole('button',{name:/一键下载 ZIP/}).or(card(id).getByRole('link',{name:/一键下载 ZIP/}));
  async function post(route, body = {}) {
    const {nonce} = await api('/system/bootstrap');
    const response = await fetch(base+route, {method:'POST', headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID()}, body:JSON.stringify(body)});
    assert.ok(response.ok, `${route}: ${response.status} ${await response.clone().text()}`);
    return (await response.json()).data;
  }
  async function downloadZip(batch, name) {
    const waiting=page.waitForEvent('download');
    await zipControl(batch.id).click();
    const download=await waiting;
    assert.equal(await download.failure(),null);
    assert.ok(download.suggestedFilename().endsWith('.zip'));
    const file=path.join(runDir,name+'.zip');
    await download.saveAs(file);
    const evidence=path.join(runDir,name+'.json');
    fs.writeFileSync(evidence,JSON.stringify({file,batch}));
    const validation=spawnSync(python,[path.join(root,'scripts/verify-export-zip.py'),evidence],{windowsHide:true,encoding:'utf8'});
    assert.equal(validation.status,0,validation.stderr);
    const result={file,suggestedFilename:download.suggestedFilename(),validation:JSON.parse(validation.stdout)};
    report.release.zipDownloads.push(result);
    return result;
  }
  await check('R1 已完成批次在刷新后恢复，原生 ZIP 下载与登记产物哈希一致',async()=>{
    await page.reload(); await loaded();
    await page.getByRole('button',{name:/^任务/}).first().click();
    await expect(card(exportBatch.id)).toBeVisible();
    await expect(zipControl(exportBatch.id)).toBeEnabled({timeout:30000});
    const batch=await api('/export-batches/'+exportBatch.id);
    const checked=await downloadZip(batch,'release-complete');
    for (const width of [1440,1024]) {await page.setViewportSize({width,height:900});await page.screenshot({animations:'disabled',path:path.join(runDir,`r1-batches-${width}.png`)});}
    await page.setViewportSize({width:1440,height:900});
    await closeDialog();return checked.validation;
  });
  let failedBatch;
  await check('R1 隔离数据缺失原图时仅一项失败，成功照片仍可打包',async()=>{
    // Fault injection only in this run's generated data. Always restore in finally.
    const originals=path.join(runDir,'data','originals');
    const files=fs.readdirSync(originals,{recursive:true}).map(name=>path.join(originals,name)).filter(file=>fs.statSync(file).isFile());
    const source=files.find(file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')===report.sourceHashes['assets/samples/astronaut.png']);
    assert.ok(source && path.relative(originals,source) && !path.relative(originals,source).startsWith('..'));
    const hidden=source+'.r1-fault';
    assert.equal(fs.existsSync(hidden),false);
    fs.renameSync(source,hidden);
    try {
      await page.getByRole('button',{name:'全选',exact:true}).click();
      await page.getByRole('button',{name:'导出',exact:true}).click();
      await page.getByLabel('文件格式').selectOption('PNG');
      const waiting=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');
      await page.getByRole('button',{name:'开始导出'}).click();
      failedBatch=(await (await waiting).json()).data;
      failedBatch=await until(async()=>{const b=await api('/export-batches/'+failedBatch.id);return b.items.every(i=>['SUCCEEDED','CANCELLED','FAILED'].includes(i.state))&&b;});
      assert.equal(failedBatch.items.filter(i=>i.state==='FAILED').length,1);
      assert.equal(failedBatch.items.filter(i=>i.state==='SUCCEEDED').length,1);
    } finally { fs.renameSync(hidden,source); }
    assert.equal(createHash('sha256').update(fs.readFileSync(source)).digest('hex'),report.sourceHashes['assets/samples/astronaut.png']);
    await expect(zipControl(failedBatch.id)).toBeEnabled({timeout:30000});
    const result=await downloadZip(failedBatch,'release-failure');
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r1-partial-failure.png')});
    return result.validation;
  });
  await check('R1 修复输入后仅重试失败项，同批次恢复为全部成功',async()=>{
    const failed=failedBatch.items.find(i=>i.state==='FAILED');
    const successful=failedBatch.items.find(i=>i.state==='SUCCEEDED');
    await card(failedBatch.id).getByRole('button',{name:'重试',exact:true}).click();
    const retried=await until(async()=>{const b=await api('/export-batches/'+failedBatch.id);return b.items.every(i=>i.state==='SUCCEEDED')&&b;});
    assert.notEqual(retried.items.find(i=>i.photoId===failed.photoId).jobId,failed.jobId);
    assert.equal(retried.items.find(i=>i.photoId===successful.photoId).jobId,successful.jobId);
    await expect(zipControl(failedBatch.id)).toBeEnabled({timeout:30000});
    const result=await downloadZip(retried,'release-retried');
    await closeDialog();return result.validation;
  });
  let partial;
  await check('R1 排队批次禁止打包，全取消批次返回明确错误',async()=>{
    await restart(true); await page.reload(); await loaded();
    await page.getByRole('button',{name:'全选',exact:true}).click();
    await page.getByRole('button',{name:'导出',exact:true}).click();
    await page.getByLabel('文件格式').selectOption('PNG');
    const waiting=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'开始导出'}).click();
    partial=(await (await waiting).json()).data;
    assert.equal(partial.items.length,2);
    await expect(card(partial.id)).toBeVisible();
    await expect(zipControl(partial.id)).toBeDisabled();
    const early=await fetch(url(partial.id));assert.equal(early.status,409);assert.equal((await early.json()).error.code,'BATCH_NOT_READY');
    await post('/jobs/'+partial.items[1].jobId+'/cancel');
    const cancelled=await post('/export-batches',{projectId,items:partial.items.map(i=>({photoId:i.photoId,revisionId:i.revisionId})),options:{format:'PNG',quality:95}});
    for(const item of cancelled.items) await post('/jobs/'+item.jobId+'/cancel');
    const empty=await fetch(url(cancelled.id));assert.equal(empty.status,409);assert.equal((await empty.json()).error.code,'NO_SUCCESSFUL_EXPORTS');
    await closeDialog();
    return {partialBatch:partial.id,cancelledBatch:cancelled.id,errors:['BATCH_NOT_READY','NO_SUCCESSFUL_EXPORTS']};
  });
  await check('R1 恢复引擎后部分取消批次可取成功文件，清单保留取消项',async()=>{
    await restart();
    const batch=await until(async()=>{const b=await api('/export-batches/'+partial.id);return b.items.every(i=>['SUCCEEDED','CANCELLED','FAILED'].includes(i.state))&&b;});
    assert.equal(batch.items.filter(i=>i.state==='SUCCEEDED').length,1);
    assert.equal(batch.items.filter(i=>i.state==='CANCELLED').length,1);
    await page.reload();await loaded();await page.getByRole('button',{name:/^任务/}).first().click();
    await expect(zipControl(partial.id)).toBeEnabled({timeout:30000});
    const result=await downloadZip(batch,'release-partial');
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r1-partial-export.png')});
    await closeDialog();return result.validation;
  });
  await check('R1 ZIP 下载接口保留本机访问约束',async()=>{
    const crossOrigin=await fetch(url(partial.id),{headers:{Origin:'https://example.invalid'}});
    assert.equal(crossOrigin.status,403);assert.equal((await crossOrigin.json()).error.code,'ORIGIN_REJECTED');
    const crossSite=await fetch(url(partial.id),{headers:{'Sec-Fetch-Site':'cross-site'}});
    assert.equal(crossSite.status,403);
    return {crossOrigin:403,crossSite:403};
  });
}
