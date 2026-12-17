import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export const verifyNightRaw = ctx => verifyRaw(ctx, 'night-landing.json');
export const verifyCanonIsoPair = ctx => verifyRaw(ctx, 'canon-iso-pair.json');

export const verifyCanonBasicDenoise = ctx => verifyRaw(ctx, 'canon-iso-pair.json', true);

export const verifyRawWorkerLoss = ctx => verifyRaw(ctx, 'canon-iso-pair.json', false, true);

export const verifyCompletedRawCancel = ctx => verifyRaw(ctx, 'canon-iso-pair.json', false, 'complete-first');

export const verifyCancelledRawWorkerLoss = ctx => verifyRaw(ctx, 'canon-iso-pair.json', false, 'cancel');

async function verifyRaw({page, expect, root, run, base, report, read, until, check, hash, image, python, replaceWorker, verifyRestartLimit}, protocolName, basicDenoise = false, interruptExport = false) {
  const protocol = path.join(root, 'verification/r43-raw-quality', protocolName);
  const spec = JSON.parse(fs.readFileSync(protocol, 'utf8'));
  const source = path.join(root, spec.file);
  assert.equal(hash(source), spec.sha256);
  fs.copyFileSync(protocol, path.join(run, 'protocol.json'));
  fs.writeFileSync(path.join(run,'CREDIT.txt'), `${spec.title} — ${spec.author}\n${spec.source}\n${spec.license}: ${spec.licenseUrl}\nOriginal camera RAW, sRGB conversion, denoised variant and comparison crops. Derivative images under the same licence.\n`);
  report.protocolSha256 = hash(protocol);
  const button = name => page.getByRole('button', {name, exact:true});
  let projectId, photoId, initial, edited, draftArtifact;
  const waitJob = id => until('RAW job '+id, async () => {
    const job = await read('/jobs/'+id);
    assert.ok(!['CANCELLED','FAILED'].includes(job.state), JSON.stringify(job.error));
    return job.state === 'SUCCEEDED' && job;
  }, 240000);
  async function queuePng(revisionId) {
    await button('导出').click();
    const dialog = page.getByRole('dialog', {name:'导出照片'});
    await dialog.getByLabel('文件格式').selectOption('PNG');
    const posted = page.waitForResponse(r => r.url().endsWith('/export-batches') && r.request().method()==='POST');
    await dialog.getByRole('button', {name:'开始导出', exact:true}).click();
    const response = await posted;
    assert.ok(response.ok());
    const batch = (await response.json()).data;
    const {items} = batch;
    assert.equal(items.length,1);
    assert.equal(items[0].photoId,photoId);
    assert.equal(items[0].revisionId,revisionId);
    return {jobId:items[0].jobId,batchId:batch.id};
  }
  async function exportPng(name, revisionId, onQueued) {
    const {jobId} = await queuePng(revisionId);
    if (onQueued) await onQueued(jobId);
    const job = await waitJob(jobId);
    const artifact = job.artifacts.find(a=>a.role==='EXPORT');
    assert.equal(artifact.mime,'image/png');
    const content = await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');
    assert.ok(content.ok);
    const file = path.join(run,name+'.png');
    fs.writeFileSync(file, Buffer.from(await content.arrayBuffer()),{flag:'wx'});
    assert.equal(hash(file),artifact.sha256);
    await page.getByRole('dialog',{name:'任务中心'}).getByRole('button',{name:'关闭对话框',exact:true}).click();
    return {revisionId,jobId:job.id,file:name+'.png',sha256:artifact.sha256};
  }
  async function importNeutral(input, name, title) {
    await page.goto(base+'/');
    await button('新建项目并导入').click();
    const dialog = page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill(title);
    await dialog.locator('input[type=file]').setInputFiles(input);
    const posted = page.waitForResponse(r=>r.url().endsWith('/imports') && r.request().method()==='POST');
    await dialog.getByRole('button',{name:'导入照片',exact:true}).click();
    const response = await posted;
    assert.ok(response.ok());
    const result = (await response.json()).data;
    assert.deepEqual(result.rejected,[]);
    assert.equal(result.photoIds.length,1);
    [photoId] = result.photoIds;
    projectId = new URL(response.url()).pathname.split('/')[4];
    for(const id of result.ingestJobIds) await waitJob(id);
    await dialog.getByRole('button',{name:'完成',exact:true}).click();
    await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);
    await image();
    initial = await read('/photos/'+photoId);
    assert.equal(initial.isRaw,true);
    assert.deepEqual([initial.width,initial.height],spec.dimensions);
    assert.equal(initial.currentRevision.recipe.detail.colorDenoise?.amount ?? 0,0);
    return exportPng(name,initial.currentRevisionId);
  }
  const runningExport = id => until('export compute progress', async () => {
          const job = await read('/jobs/'+id);
          assert.ok(!['SUCCEEDED','FAILED','CANCELLED'].includes(job.state), 'Missed interruption window');
          return job.state === 'RUNNING' && !['STARTING','QUEUED'].includes(job.stage) && job;
        });
  if (interruptExport) {
    await check('Export the original Canon RAW through the web interface', () => importNeutral(source,'baseline',spec.title));
    if (interruptExport === 'complete-first') {
      await check('Keep the published photo when a cancellation sent from the web arrives after completion', async () => {
        const {jobId,batchId} = await queuePng(initial.currentRevisionId);
        const routePattern = `**/api/v1/jobs/${jobId}/cancel`;
        const batch = page.locator(`[data-batch-id="${batchId}"]`);
        const running = await runningExport(jobId);
        let completed;
        const forwardAfterCompletion = async route => {
          completed = await waitJob(jobId);
          await route.continue();
        };
        await page.route(routePattern,forwardAfterCompletion);
        try {
          const posted = page.waitForResponse(r=>r.url().endsWith('/jobs/'+jobId+'/cancel') && r.request().method()==='POST',{timeout:90000});
          await batch.getByRole('button',{name:'取消任务',exact:true}).click();
          const response = await posted;
          assert.ok(response.ok());
          const returned = (await response.json()).data;
          assert.equal(returned.state,'SUCCEEDED');
          assert.equal(completed.artifacts.length,1);
          assert.deepEqual(returned.artifacts,completed.artifacts);
          const [artifact] = returned.artifacts;
          assert.equal(artifact.role,'EXPORT');
          await expect(batch.locator(`a[href*="${artifact.id}"]`)).toBeVisible();
          const bytes = await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');
          assert.ok(bytes.ok);
          const file = path.join(run,'completed-first.png');
          fs.writeFileSync(file,Buffer.from(await bytes.arrayBuffer()),{flag:'wx'});
          assert.equal(hash(file),artifact.sha256);
          const audit = spawnSync(python,['-B','-X','utf8','-c',`
import sqlite3,sys
from pathlib import Path
from PIL import Image,ImageChops
run=Path(sys.argv[1]); job=sys.argv[2]
with sqlite3.connect((run/'data/app.db').as_uri()+'?mode=ro',uri=True) as db:
    assert db.execute('SELECT attempt_no,state FROM job_attempt WHERE job_id=?',(job,)).fetchall()==[(1,'SUCCEEDED')]
assert len([p for p in (run/'data/exports'/job).rglob('*') if p.is_file()])==1
with Image.open(run/'baseline.png') as a, Image.open(run/'completed-first.png') as b:
    assert a.mode==b.mode=='RGB' and a.size==b.size==(5634,3752) and ImageChops.difference(a,b).getbbox() is None`,run,jobId],{encoding:'utf8',windowsHide:true,timeout:20000});
          assert.equal(audit.status,0,audit.stderr);
          assert.equal((await read('/photos/'+photoId)).currentRevisionId,initial.currentRevisionId);
          assert.equal(hash(source),spec.sha256);
          return {jobId,stageAtClick:running.stage,terminalState:returned.state,files:1,attempts:1,changedRgbPixels:0};
        } finally {
          await page.unroute(routePattern,forwardAfterCompletion);
        }
      });
      return;
    }
    if (interruptExport === 'cancel') {
      await check('Cancel a running web export before its worker is lost', async () => {
        const revisionId = initial.currentRevisionId;
        const before = await read('/photos/'+photoId+'/revisions');
        const {jobId,batchId} = await queuePng(revisionId);
        const batch = page.locator(`[data-batch-id="${batchId}"]`);
        const running = await runningExport(jobId);
        const interrupted = await replaceWorker(async () => {
          const posted = page.waitForResponse(r=>r.url().endsWith('/jobs/'+jobId+'/cancel') && r.request().method()==='POST');
          await batch.getByRole('button',{name:'取消任务',exact:true}).click();
          const response = await posted;
          assert.ok(response.ok());
          assert.equal((await response.json()).data.state,'CANCEL_REQUESTED');
        });
        const cancelled = await until('cancelled after losing worker',async()=>{
          const job = await read('/jobs/'+jobId);
          assert.ok(['CANCEL_REQUESTED','CANCELLED'].includes(job.state));
          return job.state === 'CANCELLED' && job;
        });
        assert.deepEqual(cancelled.artifacts,[]);
        await expect(batch.getByText('已取消，可重试此照片。')).toBeVisible({timeout:20000});
        await expect(batch.getByRole('link')).toHaveCount(0);
        const audit = spawnSync(python,['-B','-X','utf8','-c',`
import json, sqlite3, sys
from pathlib import Path
run=Path(sys.argv[1]); job=sys.argv[2]
with sqlite3.connect((run/'data/app.db').as_uri()+'?mode=ro',uri=True) as db:
    attempts=db.execute('SELECT attempt_no,state,error_code FROM job_attempt WHERE job_id=? ORDER BY attempt_no',(job,)).fetchall()
    assert attempts==[(1,'CANCELLED','LEASE_EXPIRED')],attempts
    assert db.execute('SELECT count(*) FROM artifact WHERE job_id=?',(job,)).fetchone()==(0,)
assert not any(p.is_file() for p in (run/'data/exports'/job).rglob('*'))
print(json.dumps({'attempts':attempts,'exportFiles':0}))`,run,jobId],{encoding:'utf8',windowsHide:true,timeout:10000});
        assert.equal(audit.status,0,audit.stderr);
        assert.equal(hash(source),spec.sha256);
        assert.equal((await read('/photos/'+photoId)).currentRevisionId,revisionId);
        assert.deepEqual((await read('/photos/'+photoId+'/revisions')).items.map(x=>x.id),before.items.map(x=>x.id));
        await button('关闭对话框').click();
        return {jobId,revisionId,stage:running.stage,interrupted,...JSON.parse(audit.stdout)};
      });
      await check('Leave the photo editor available after the fourth worker exit',verifyRestartLimit);
      return;
    }
    await check('Recover an interrupted frozen export and publish exactly one matching PNG', async () => {
      const revision = initial.currentRevisionId;
      const count = (await read('/photos/'+photoId+'/revisions')).items.length;
      const beforeNonce = (await read('/system/bootstrap')).nonce;
      let interrupted;
      const result = await exportPng('recovered', revision, async id => {
        const running = await runningExport(id);
        interrupted = {stage:running.stage, jobId:id, ...await replaceWorker()};
      });
      assert.equal(result.jobId, interrupted.jobId);
      assert.equal((await read('/system/bootstrap')).nonce, beforeNonce);
      assert.equal((await read('/photos/'+photoId)).currentRevisionId, revision);
      assert.equal((await read('/photos/'+photoId+'/revisions')).items.length, count);
      assert.equal(hash(source), spec.sha256);
      const audit = spawnSync(python, ['-B','-X','utf8','-c', `
import json, sqlite3, sys
from pathlib import Path
from PIL import Image,ImageChops
run=Path(sys.argv[1]); job=sys.argv[2]
with sqlite3.connect((run/'data/app.db').as_uri()+'?mode=ro',uri=True) as db:
    attempts=db.execute('SELECT attempt_no,state,error_code,id FROM job_attempt WHERE job_id=? ORDER BY attempt_no',(job,)).fetchall()
    assert [(n,s,e) for n,s,e,_ in attempts]==[(1,'EXPIRED','LEASE_EXPIRED'),(2,'SUCCEEDED',None)], attempts
    assert db.execute('SELECT role,attempt_id FROM artifact WHERE job_id=?',(job,)).fetchall()==[('EXPORT',attempts[1][3])]
files=list((run/'data/exports'/job).glob('*')); assert len(files)==1 and files[0].is_file()
with Image.open(run/'baseline.png') as a, Image.open(run/'recovered.png') as b:
    assert a.size==b.size==(5634,3752) and a.mode==b.mode=='RGB'
    assert ImageChops.difference(a,b).getbbox() is None
    iccs=[im.info['icc_profile'] for im in (a,b)]; assert iccs[0][:24]+iccs[0][36:]==iccs[1][:24]+iccs[1][36:]
print(json.dumps({'attempts':[s for _,s,_,_ in attempts],'exportFiles':len(files),'changedRgbPixels':0}))`,run,result.jobId], {encoding:'utf8',windowsHide:true,timeout:30000});
      assert.equal(audit.status,0,audit.stderr);
      return {result,interrupted,...JSON.parse(audit.stdout),versionCount:count};
    });
    return;
  }
  if (basicDenoise) {
    const settingsPath = path.join(root, 'verification/r43-raw-quality/canon-basic-denoise.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(settings.baseProtocol, protocolName);
    assert.equal(hash(path.join(root, settings.referenceExport)), settings.referenceSha256);
    fs.copyFileSync(settingsPath, path.join(run,'basic-protocol.json'));
    report.basicProtocolSha256 = hash(settingsPath);
    await check('Export neutral full-size ISO 6400 before basic denoise', () =>
      importNeutral(source, 'neutral', spec.title + ' basic denoise'));
    const detailGroup = page.locator('.inspector-panel').getByRole('button',{name:'细节增强',exact:true});
    if(await detailGroup.getAttribute('aria-expanded') !== 'true') await detailGroup.click();
    await check('Carry one live detail draft between precise inputs and accessible creative sliders', async () => {
      const mode = name => page.getByRole('navigation', {name:'工作模式'}).getByRole('button', {name, exact:true});
      const draftDetail = () => page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.detail, photoId);
      const img = page.locator('[data-testid="result-image-frame"] img').first();
      const previous = await img.getAttribute('src');
      await page.getByRole('spinbutton', {name:'基础降噪数值'}).fill('0.34');
      await mode('轻松创作').click();
      await page.getByRole('region', {name:'轻松创作工具'}).getByRole('button', {name:'细节', exact:true}).click();
      const detail = page.getByRole('region', {name:'细节增强'});
      await expect(detail.getByRole('spinbutton')).toHaveCount(0);
      const range = name => detail.getByRole('slider', {name, exact:true});
      await expect(range('减少颗粒')).toHaveAttribute('aria-valuetext', '34%');
      await expect(range('去除彩色噪点')).toHaveAttribute('aria-valuetext', '0%');
      const clarity = range('增强纹理');
      await clarity.scrollIntoViewIfNeeded();
      const box = await clarity.boundingBox();
      assert.ok(box && box.width > 10);
      await clarity.click({position:{x:Math.floor(box.width/2), y:Math.floor(box.height/2)}});
      const chosen = Number(await clarity.inputValue());
      assert.ok(chosen > 0 && chosen < 1);
      await expect(page.getByTestId('detail-clarity-value')).toHaveText(`${Math.round(chosen*100)}%`);
      await until('pointer adjusts draft texture', async () => (await draftDetail())?.clarity === chosen);
      await clarity.press('Home');
      await range('减少颗粒').press('ArrowRight');
      await expect(page.getByTestId('detail-denoise-value')).toHaveText('35%');
      await button('撤销草稿操作').click();
      await expect(range('减少颗粒')).toHaveAttribute('aria-valuetext', '34%');
      await button('重做草稿操作').click();
      await expect(range('减少颗粒')).toHaveAttribute('aria-valuetext', '35%');
      await until('final creative draft', async () => {
        const d = await draftDetail();
        return d?.denoise === settings.amount && d.clarity === 0;
      });
      await expect(page.locator('.canvas-badges .spin')).toHaveCount(0, {timeout:180000});
      await until('decoded draft preview on creative canvas', () => img.evaluate((i, prev) => i.getAttribute('src') !== prev && i.complete && i.naturalWidth > 0, previous), 240000);
      await mode('专业工作室').click();
      if (await detailGroup.getAttribute('aria-expanded') !== 'true') await detailGroup.click();
      await expect(page.getByTestId('detail-denoise')).toHaveValue(String(settings.amount));
      await expect(page.getByTestId('detail-clarity')).toHaveValue('0');
      assert.equal((await read('/photos/'+photoId+'/revisions')).items.length, 1);
      assert.equal((await read('/photos/'+photoId)).currentRevisionId, initial.currentRevisionId);
      return {professionalStart:.34, creativeFinal:settings.amount, pointerClarity:chosen, versionsBeforeSave:1, undoRedo:true};
    });
    let lastRevision = initial.currentRevisionId;
    for (const [value, name, versions] of [[settings.amount,'edited',2],[0,'restored',3]]) {
      await check('Save and export basic denoise at ' + value, async () => {
        const field = page.getByTestId('detail-denoise');
        await field.fill(String(value));
        await field.press('Tab');
        await until('basic denoise draft', () => page.evaluate(({id,value}) =>
          JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.detail?.denoise === value, {id:photoId,value}));
        assert.equal((await read('/photos/'+photoId)).currentRevisionId,lastRevision);
        await button('保存版本').click();
        await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:180000});
        const photo = await read('/photos/'+photoId);
        assert.notEqual(photo.currentRevisionId,lastRevision);
        assert.equal(photo.currentRevision.recipe.detail.denoise,value);
        assert.equal(photo.currentRevision.recipe.detail.colorDenoise?.amount ?? 0, 0);
        assert.equal((await read('/photos/'+photoId+'/revisions')).items.length, versions);
        lastRevision = photo.currentRevisionId;
        return {...await exportPng(name,lastRevision), value, versions};
      });
    }
    await check('Verify lossless reset and measure registered luminance noise and strong edges', async () => {
      const result = spawnSync(python, ['-B','-X','utf8',path.join(run,'r43-basic-denoise-crops.py'),run,root], {encoding:'utf8',windowsHide:true,timeout:120000});
      assert.equal(result.status,0,result.stderr);
      return JSON.parse(result.stdout);
    });
    return;
  }
  if (spec.reference) {
    const low = path.join(root, spec.reference.file);
    assert.equal(hash(low), spec.reference.sha256);
    await check('Export the low ISO reference with the same neutral web recipe', () =>
      importNeutral(low, 'reference', spec.title + ' ISO ' + spec.reference.iso));
  }
  await check('Import ' + spec.model + ' RAW and export the neutral full frame', () =>
    importNeutral(source, 'neutral', spec.title + ' ISO ' + spec.iso));
  await check('Adjust colour denoise in studio, preview and carry the live draft to creative mode',async()=>{
    const group = page.locator('.inspector-panel').getByRole('button',{name:'细节增强',exact:true});
    if(await group.getAttribute('aria-expanded')!=='true') await group.click();
    const img = page.locator('[data-testid="result-image-frame"] img').first();
    const previous = await img.getAttribute('src');
    const start = Date.now();
    const amount = spec.recipes.edited.colorDenoise.amount;
    const field = page.getByTestId('detail-color-denoise');
    await field.fill(String(amount));
    await field.press('Tab');
    await until('draft auto-updated',()=>page.evaluate(({id,amount})=>JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.detail?.colorDenoise?.amount===amount,{id:photoId,amount}));
    await until('new decoded preview',()=>img.evaluate((i,prev)=>i.getAttribute('src')!==prev && i.complete && i.naturalWidth>0,previous),240000);
    const timeToPreviewMs=Date.now()-start;
    const draftPath = new URL(await img.getAttribute('src'), base).pathname;
    draftArtifact = /^\/api\/v1\/artifacts\/([^/]+)\/content$/.exec(draftPath)?.[1];
    assert.ok(draftArtifact, draftPath);
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
    await expect(page.locator('.inspector-panel')).toHaveCount(0);
    await page.getByRole('region',{name:'轻松创作工具',exact:true}).getByRole('button',{name:'细节',exact:true}).click();
    await expect(page.getByTestId('detail-color-denoise-range')).toHaveValue(String(amount));
    const history = await read('/photos/'+photoId+'/revisions');
    assert.equal(history.items.length,1);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,initial.currentRevisionId);
    return {amount,timeToPreviewMs,versionCountBeforeSave:history.items.length};
  });
  await check('Save a single edited revision and export from creative mode',async()=>{
    const start = Date.now();
    await button('保存版本').click();
    await expect(page.locator('.save-status')).toHaveText('已保存',{timeout:180000});
    const saveToReadyMs = Date.now()-start;
    edited = await read('/photos/'+photoId);
    assert.notEqual(edited.currentRevisionId,initial.currentRevisionId);
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,2);
    assert.deepEqual(edited.currentRevision.recipe.detail.colorDenoise,spec.recipes.edited.colorDenoise);
    assert.equal(edited.previewArtifactId, draftArtifact);
    assert.equal(edited.previewQuality, 'EXACT');
    assert.equal(edited.processingState, 'READY');
    await page.reload();
    const img = page.locator('[data-testid="result-image-frame"] img').first();
    await until('restored exact draft pixels', () => img.evaluate((el, id) => el.src.endsWith('/'+id+'/content') && el.complete && el.naturalWidth===1600, draftArtifact));
    const afterReload = await read('/photos/'+photoId+'/revisions');
    assert.equal(afterReload.items.length,2);
    return {...await exportPng('edited',edited.currentRevisionId),saveToReadyMs,previewArtifact:draftArtifact,restoredAfterReload:true};
  });
  await check('Check camera metadata, full-frame pixel tolerances and nine native crops',async()=>{
    const result = spawnSync(python,['-B','-X','utf8',path.join(run,'r43-night-raw-crops.py'),run,source],{encoding:'utf8',windowsHide:true,timeout:90000});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  });
  if (spec.reference) {
    await check('Compare registered low and high ISO native crops', async () => {
      const result = spawnSync(python, ['-B', '-X', 'utf8', path.join(run, 'r43-iso-pair-crops.py'), run, path.join(root, spec.reference.file)], {encoding:'utf8', windowsHide:true, timeout:120000});
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    });
  }
}
