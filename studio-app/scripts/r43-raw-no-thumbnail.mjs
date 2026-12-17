import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export async function verifyNoThumbnail({page, expect, root, run, base, read, until, check, hash, image, python}) {
  const fixture = path.join(run,'rowan-no-preview.rw2');
  function probe(action) {
    const result = spawnSync(python,['-B','-X','utf8',path.join(run,'r43-raw-no-thumbnail.py'),action,run],{cwd:root,windowsHide:true,encoding:'utf8',timeout:90000});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  }
  const button = name=>page.getByRole('button',{name,exact:true});
  const waitJob = id=>until('job '+id,async()=>{
    const job = await read('/jobs/'+id);
    assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job.error));
    return job.state==='SUCCEEDED' && job;
  },180000);
  async function download(artifact, filename) {
    assert.ok(artifact?.id);
    const response = await fetch(base+'/api/v1/artifacts/'+artifact.id+'/content');
    assert.ok(response.ok);
    const file = path.join(run,filename);
    fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()),{flag:'wx'});
    assert.equal(hash(file),artifact.sha256);
  }
  let photoId, revision;
  await check('Confirm EXIF against native RW2 tags, identical sensor and absence of an embedded thumbnail',async()=>probe('prepare'));
  await check('Import the previewless RAW and open the generated photo thumbnail',async()=>{
    await page.goto(base+'/');
    await button('新建项目并导入').click();
    const dialog = page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('无内嵌预览 RAW');
    await dialog.locator('input[type=file]').setInputFiles(fixture);
    const posted = page.waitForResponse(r=>r.url().endsWith('/imports') && r.request().method()==='POST');
    await dialog.getByRole('button',{name:'导入照片',exact:true}).click();
    const res = await posted;
    assert.ok(res.ok());
    const result = (await res.json()).data;
    assert.deepEqual(result.rejected,[]);
    assert.equal(result.photoIds.length,1);
    [photoId] = result.photoIds;
    const job = await waitJob(result.ingestJobIds[0]);
    const thumb = job.artifacts.find(a=>a.role==='THUMBNAIL');
    await download(thumb,'thumbnail.jpg');
    await download(job.artifacts.find(a=>a.role==='PROXY'),'proxy.jpg');
    await dialog.getByRole('button',{name:'完成',exact:true}).click();
    const projectId = new URL(res.url()).pathname.split('/')[4];
    await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);
    const cell = page.locator('.filmstrip').locator(`[data-photo-id="${photoId}"]`);
    await cell.click();
    const tile = cell.locator('img');
    await expect(tile).toBeVisible();
    await until('thumbnail decoded',()=>tile.evaluate(i=>i.complete && i.naturalWidth===240 && i.naturalHeight===320));
    await image();
    const photo = await read('/photos/'+photoId);
    assert.ok(photo.isRaw);
    assert.deepEqual([photo.width,photo.height],[3568,4752]);
    assert.equal(photo.thumbnailArtifactId,thumb.id);
    revision = photo.currentRevisionId;
    return {photoId,revision,width:photo.width,height:photo.height,thumbnailId:thumb.id};
  });
  await check('Export original size and compare thumbnail, proxy and PNG pixels with the unmodified camera file',async()=>{
    await button('导出').click();
    const dialog = page.getByRole('dialog',{name:'导出照片'});
    await dialog.getByLabel('文件格式').selectOption('PNG');
    const posted = page.waitForResponse(r=>r.url().endsWith('/export-batches') && r.request().method()==='POST');
    await dialog.getByRole('button',{name:'开始导出',exact:true}).click();
    const response = await posted;
    assert.ok(response.ok());
    const {items} = (await response.json()).data;
    assert.equal(items.length,1);
    assert.equal(items[0].revisionId,revision);
    assert.equal(items[0].photoId,photoId);
    const job = await waitJob(items[0].jobId);
    await download(job.artifacts.find(a=>a.role==='EXPORT'),'export.png');
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,1);
    return probe('compare');
  });
}
