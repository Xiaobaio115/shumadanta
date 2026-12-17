import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Units in this fixture are original-photo pixels. The target is the whole place setting.
const roughOutline = [[42,147],[95,66],[179,29],[242,4],[346,4],[435,41],[457,100],
  [502,162],[509,263],[470,340],[410,385],[330,398],[195,398],[118,367],[60,307],[36,222]];

export function verifyCoffeeSelection(context) {
  return verifySelection(context, {
    file:'assets/samples/coffee.png', sha256:'cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7', credit:'Rachel Michetti, CC0',
    name:'实拍咖啡杯与托盘', size:[600,400], rough:roughOutline.map(([x,y])=>[x/600,y/400]),
    helper:'r43-coffee-selection-pixels.py', output:'coffee-export.png',
  });
}

export function verifyGroupLens(context) {
  const {root,run,hash,report}=context;
  const protocolFile=path.join(root,'verification/r43-group-lens.json');
  const protocolHash='0712fbbdd9244f5e6f27d352b184bc0ed4862d22824faf55a6a03bd117880e3d';
  assert.equal(hash(protocolFile),protocolHash);
  fs.copyFileSync(protocolFile,path.join(run,'protocol.json'));
  report.protocolSha256=protocolHash;
  const protocol=JSON.parse(fs.readFileSync(protocolFile,'utf8').replace(/^\uFEFF/,''));
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'verification/r25-samples/manifest.json'),'utf8').replace(/^\uFEFF/,''));
  const asset=manifest.samples.find(item=>item.localPath===protocol.source);
  fs.writeFileSync(path.join(run,'CREDIT.txt'),[asset.title,asset.author,asset.pageUrl,asset.license,asset.licenseUrl,'Edited exposure, annotated contours and cropped details.', ''].join('\n'));
  const v=protocol.referenceView;
  return verifySelection(context, {
    file:asset.localPath, sha256:asset.sha256, credit:asset.author+', '+asset.license,
    name:'合影中的墨镜镜片', size:[asset.width,asset.height], helper:'r43-group-lens-pixels.py', output:'edited.png',
    rough:protocol.rough.map(([x,y])=>[(v.cropX+x/v.magnification)/v.width,(v.cropY+y/v.magnification)/v.height]),
    compareNeutral:true,
  });
}

async function verifySelection({ page, expect, root, run, base, report, read, until, check, hash, screenshot, image, python }, fixture) {
  const source=path.join(root,fixture.file);
  const sourceHash=fixture.sha256;
  assert.equal(hash(source),sourceHash);
  report.inputs=[{file:fixture.file,sha256:sourceHash,credit:fixture.credit}];
  let photoId, projectId, initial, rough, fitted, manual;
  const button = name => page.getByRole('button', {name,exact:true});
  const draftLayer = async () => page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.localAdjustments?.find(layer=>layer.mask.kind==='POLYGON'), photoId);
  const waitJob = id => until('job '+id, async () => {
    const job = await read('/jobs/'+id);
    assert.ok(!['FAILED','CANCELLED'].includes(job.state), JSON.stringify(job.error));
    return job.state==='SUCCEEDED' && job;
  },90000);
  async function exportPng(revisionId,filename) {
    await button('导出').click();const dialog=page.getByRole('dialog',{name:'导出照片'});await dialog.getByLabel('文件格式').selectOption('PNG');
    const posted=page.waitForResponse(r=>r.url().endsWith('/export-batches')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'开始导出',exact:true}).click();const res=await posted;assert.ok(res.ok());const batch=(await res.json()).data;
    assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);assert.equal(batch.items[0].revisionId,revisionId);const job=await waitJob(batch.items[0].jobId);const out=job.artifacts.find(a=>a.role==='EXPORT');
    const response=await fetch(base+'/api/v1/artifacts/'+out.id+'/content');assert.ok(response.ok);const file=path.join(run,filename);
    fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()),{flag:'wx'});assert.equal(hash(file),out.sha256);
    await page.getByRole('dialog',{name:'任务中心'}).getByRole('button',{name:'关闭对话框',exact:true}).click();
    return {job:job.id,sha256:out.sha256,file:filename};
  }
  await check('Import '+fixture.name,async()=>{
    await page.goto(base+'/'); await button('新建项目并导入').click();
    const dialog=page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill(fixture.name);
    await dialog.locator('input[type=file]').setInputFiles(source);
    const posted=page.waitForResponse(r=>/\/imports$/.test(r.url())&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'导入照片',exact:true}).click(); const res=await posted;
    assert.ok(res.ok()); const imported=(await res.json()).data; assert.deepEqual(imported.rejected,[]);
    [photoId]=imported.photoIds; projectId=new URL(res.url()).pathname.split('/')[4];
    for(const jobId of imported.ingestJobIds) await waitJob(jobId);
    await dialog.getByRole('button',{name:'完成',exact:true}).click();
    await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    initial=await read('/photos/'+photoId);assert.deepEqual([initial.width,initial.height],fixture.size);
    return {projectId,photoId,revision:initial.currentRevisionId};
  });
  if(fixture.compareNeutral) await check('Export untouched revision in production output colour space',()=>exportPng(initial.currentRevisionId,'neutral.png'));
  await check('Draw a loose outline and snap it to the photograph with the CPU worker',async()=>{
    const section=button('蒙版与图层');if(await section.getAttribute('aria-expanded')!=='true') await section.click();
    await page.getByTestId('add-lasso').click();const frame=await page.getByTestId('mask-image-frame').boundingBox();
    for(const [x,y] of fixture.rough) await page.mouse.click(frame.x+frame.width*x,frame.y+frame.height*y);
    await page.keyboard.press('Enter');rough=await until('rough draft',draftLayer);
    assert.ok(rough.mask.points.length>=8);
    await page.getByTestId('object-refine').click();
    fitted=await until('fitted draft',async()=>{const layer=await draftLayer();return layer && JSON.stringify(layer.mask.points)!==JSON.stringify(rough.mask.points) && layer;});
    await screenshot('fitted');return {rough:rough.mask.points,fitted:fitted.mask.points};
  });
  await check('Move a fitted vertex and verify undo and redo on the same photo',async()=>{
    const frame=await page.getByTestId('mask-image-frame').boundingBox();
    const handles=page.locator('[data-testid="polygon-selection"] [data-vertex]');
    const target=await handles.evaluateAll(nodes=>{
      for(const node of nodes){
        const bounds=node.getBoundingClientRect();
        const x=bounds.left+bounds.width/2,y=bounds.top+bounds.height/2;
        if(document.elementFromPoint(x,y)===node) return {x,y,index:Number(node.getAttribute('data-vertex'))};
      }
      return null;
    });
    assert.ok(target,'Expected an accessible fitted handle');
    const {x,y,index}=target;
    const points=fitted.mask.points;
    const center=points.reduce(([sx,sy],[px,py])=>[sx+px/points.length,sy+py/points.length],[0,0]);
    const dx=frame.x+frame.width*center[0]-x, dy=frame.y+frame.height*center[1]-y;
    const distance=Math.hypot(dx,dy);assert.ok(distance>1);
    const scale=Math.min(fixture.compareNeutral?3:10,distance)/distance;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+scale*dx,y+scale*dy,{steps:5});await page.mouse.up();
    manual=await until('vertex draft',async()=>{const l=await draftLayer();return l&&JSON.stringify(l.mask.points)!==JSON.stringify(fitted.mask.points)&&l;});
    assert.deepEqual(manual.mask.points.filter((_,i)=>i!==index),fitted.mask.points.filter((_,i)=>i!==index));
    for(const [action,expected] of [['撤销草稿操作',fitted],['重做草稿操作',manual]]){
      await page.locator('.inspector-panel').getByRole('button',{name:action,exact:true}).click();
      await until(action,async()=>JSON.stringify((await draftLayer())?.mask.points)===JSON.stringify(expected.mask.points));
    }
    for(const [label,value] of [['套索羽化数值','0'],['蒙版曝光数值','0.8']]){
      const field=page.getByLabel(label,{exact:true});await field.fill(value);await field.press('Tab');
    }
    const changed=await until('local exposure draft',async()=>{const l=await draftLayer();return l?.exposureEv===.8&&l.mask.feather===0&&l;});
    assert.deepEqual(changed.mask.points,manual.mask.points);assert.equal((await read('/photos/'+photoId)).currentRevisionId,initial.currentRevisionId);
    return {index,before:fitted.mask.points[index],after:manual.mask.points[index],unsaved:true};
  });
  await check('Save once, export the corrected selection, and compare the PNG with the source pixels',async()=>{
    await button('保存版本').click();await expect(page.locator('.save-status')).toHaveText('已保存');
    const saved=await read('/photos/'+photoId);assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,2);
    const layer=saved.currentRevision.recipe.localAdjustments[0];assert.deepEqual(layer.mask.points,manual.mask.points);assert.equal(layer.exposureEv,.8);
    const exported=await exportPng(saved.currentRevisionId,fixture.output);
    fs.writeFileSync(path.join(run,'contours.json'),JSON.stringify({rough:rough.mask.points,fitted:fitted.mask.points,manual:manual.mask.points}));
    const compare=spawnSync(python,['-B',path.join(run,fixture.helper),source,run],{windowsHide:true,encoding:'utf8'});
    assert.equal(compare.status,0,compare.stderr);assert.equal(hash(source),sourceHash);
    return {revision:saved.currentRevisionId,...exported,...JSON.parse(compare.stdout)};
  });
}
