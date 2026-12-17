import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export async function verifyOverlapBatch({page,expect,root,run,base,report,read,until,check,hash,image}) {
  const plan=JSON.parse(fs.readFileSync(path.join(root,'verification/r43-overlap-cheek.json'),'utf8').replace(/^\uFEFF/,''));
  const source=path.join(root,plan.source);
  const referenceFile=path.join(root,'.run/r43-overlap-cheek-ddf1d2f2-3c07-4d44-97d5-82a26f5f7230/recipe.json');
  const reference=JSON.parse(fs.readFileSync(referenceFile,'utf8'));
  assert.equal(hash(source),plan.sourceSha256);
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8'));
  const single=manifest.samples.find(s=>s.filename==='closed-eyes-hat.jpg'&&s.status==='downloaded');
  assert.equal(hash(path.join(root,single.localPath)),single.sha256);
  report.inputs={group:plan.sourceSha256,control:single.sha256,referenceSha256:hash(referenceFile)};
  const button=name=>page.getByRole('button',{name,exact:true});let project,photos;
  await check('Import separate full-size group and single-person originals',async()=>{
    await page.goto(base+'/');await button('新建项目并导入').click();const dialog=page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('批量人像取样核对');await dialog.locator('input[type=file]').setInputFiles([source,path.join(root,single.localPath)]);
    const posted=page.waitForResponse(r=>/\/imports$/.test(r.url())&&r.request().method()==='POST');await dialog.getByRole('button',{name:'导入照片',exact:true}).click();
    const response=await posted;assert.ok(response.ok());const imp=(await response.json()).data;assert.equal(imp.photoIds.length,2);assert.deepEqual(imp.rejected,[]);
    for(const id of imp.ingestJobIds) await until('ingest',async()=>{const job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state));return job.state==='SUCCEEDED';});
    project=new URL(response.url()).pathname.split('/')[4];photos=(await read('/projects/'+project+'/photos?limit=10')).items;assert.equal(photos.length,2);
    await dialog.getByRole('button',{name:'完成',exact:true}).click();await page.goto(base+'/#/studio/'+project+'?photoId='+imp.photoIds[0]);await image();
    await page.locator('.filmstrip').getByRole('button',{name:'全选',exact:true}).click();return photos.map(p=>({id:p.id,name:p.displayName}));
  });
  await check('Compare native batch layers to the Easy result and isolate the control portrait',async()=>{
    await page.getByTestId('open-batch-beauty').click();const dialog=page.getByRole('dialog',{name:'批量人像精修',exact:true});
    await dialog.getByLabel('批量美颜档位',{exact:true}).selectOption('BALANCED');await dialog.getByLabel('批量美颜强度',{exact:true}).fill('100');
    await page.getByTestId('batch-beauty-start').click();
    const receipt=await until('both original files terminal',()=>page.evaluate(project=>{const r=JSON.parse(localStorage.getItem('tart:batch-beauty:'+project));return r?.finishedAt&&r;},project),240000);
    assert.equal(receipt.items.length,2);const ids=new Set();const rows=[];
    for(const item of receipt.items){assert.equal(item.status,'APPLIED',item.message);const d=await page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)),item.photoId);const layers=d.recipe.localAdjustments;
      const original=await read('/photos/'+item.photoId);assert.equal(original.currentRevisionId,item.basisId);assert.equal((await read('/photos/'+item.photoId+'/revisions')).items.length,1);
      const group=item.sourceSha256===plan.sourceSha256;assert.equal(layers.length,group?6:1);if(!group)assert.equal(item.sourceSha256,single.sha256);
      for(const [i,layer] of layers.entries()){assert.ok(!ids.has(layer.id));ids.add(layer.id);if(group){assert.deepEqual(layer.mask,reference.localAdjustments[i].mask);assert.deepEqual(layer.params,reference.localAdjustments[i].params);}}
      rows.push({photoId:item.photoId,source:item.sourceSha256,layers:layers.length,sample:group?layers[2].params.skinRange:layers[0].params.skinRange});
    }
    assert.equal(ids.size,7);fs.writeFileSync(path.join(run,'batch-samples.json'),JSON.stringify(rows,null,2));return rows;
  });
}
