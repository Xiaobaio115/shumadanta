import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export async function verifyLinearColor({page, expect, root, run, base, check, image, read, until, hash, python}) {
  const button = name => page.getByRole('button', {name, exact:true});
  function probe(action) {
    const result = spawnSync(python, ['-B', path.join(run,'r43-linear-color.py'), root, run, action], {cwd:root, windowsHide:true, encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const samples = probe('prepare');
  let photoId, projectId, revisionId;
  const waitJob = id => until('chart job '+id, async () => {
    const job = await read('/jobs/'+id);
    assert.ok(!['CANCELLED','FAILED'].includes(job.state));
    return job.state === 'SUCCEEDED' && job;
  }, 120000);
  await check('Import oriented linear RGB chart with straight alpha', async () => {
    await page.goto(base+'/');
    await button('新建项目并导入').click();
    const dialog = page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('线性色卡');
    await dialog.locator('input[type=file]').setInputFiles(path.join(run,'linear.png'));
    const pending=page.waitForResponse(r=>r.url().endsWith('/imports') && r.request().method()==='POST');
    await dialog.getByRole('button',{name:'导入照片',exact:true}).click();
    const res = await pending;
    assert.ok(res.ok());
    const batch=(await res.json()).data;
    assert.deepEqual(batch.rejected,[]);
    assert.equal(batch.photoIds.length,1);
    [photoId]=batch.photoIds;
    projectId=new URL(res.url()).pathname.split('/')[4];
    await waitJob(batch.ingestJobIds[0]);
    await dialog.getByRole('button',{name:'完成',exact:true}).click();
    const photo=await read('/photos/'+photoId);
    assert.deepEqual([photo.width,photo.height],[32,128]);
    revisionId=photo.currentRevisionId;
    return {photoId,revisionId,sourceSha256:hash(path.join(run,'linear.png'))};
  });
  for (const mode of ['studio','creative']) {
    await check('Check chart patches against black and white in '+mode, async () => {
      await page.goto(`${base}/#/${mode}/${projectId}?photoId=${photoId}`);
      await image();
      await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});
      const results=await page.locator('[data-testid="result-image-frame"] img').first().evaluate((img,samples)=> {
        const canvas=document.createElement('canvas');
        canvas.width=img.naturalWidth;
        canvas.height=img.naturalHeight;
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        return [0,255].map(bg=>{
          ctx.fillStyle=bg?'white':'black';
          ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(img,0,0);
          let maxError=0;
          for(const {x,y,rgba} of samples){
            const pixel=ctx.getImageData(x,y,1,1).data;
            for(let c=0;c<3;c++){
              const expected=Math.round((rgba[c]*rgba[3]+bg*(255-rgba[3]))/255);
              maxError=Math.max(maxError,Math.abs(pixel[c]-expected));
            }
          }
          return {width:canvas.width,height:canvas.height,patches:samples.length,bg,maxError};
        });
      },samples);
      for (const r of results) {
        assert.deepEqual([r.width,r.height],[32,128]);
        assert.ok(r.maxError<=2,JSON.stringify(r));
      }
      return results;
    });
  }
  await check('Export PNG and compare every channel and orientation',async()=>{
    await button('导出').click();
    const dialog=page.getByRole('dialog',{name:'导出照片'});
    await dialog.getByLabel('文件格式').selectOption('PNG');
    const pending=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'开始导出',exact:true}).click();
    const res=await pending;
    assert.ok(res.ok());
    const {items}= (await res.json()).data;
    assert.equal(items.length,1);
    assert.equal(items[0].revisionId,revisionId);
    const job=await waitJob(items[0].jobId);
    const artifact=job.artifacts.find(a=>a.role==='EXPORT');
    const content=await fetch(`${base}/api/v1/artifacts/${artifact.id}/content`);
    assert.ok(content.ok);
    const file=path.join(run,'export.png');
    fs.writeFileSync(file,Buffer.from(await content.arrayBuffer()),{flag:'wx'});
    assert.equal(hash(file),artifact.sha256);
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,1);
    return {...probe('export'),sha256:artifact.sha256};
  });
}
