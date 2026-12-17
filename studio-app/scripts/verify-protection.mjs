import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {root, python} from './environment.mjs';
const base='http://127.0.0.1:8080';
export async function verifyProtection(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,restart,projectId,pair,fixtures}=ctx;
  const evidence=report.protection={scope:'Five-point approximate eye/brow and lip holes; real CPU processing, no skin segmentation',downloads:[]};
  let protectedPhoto, unprotectedPhoto;
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null')?.recipe??null,pair.id);
  const recipe=async()=>await draft()??(await api('/photos/'+pair.id)).currentRevision.recipe;
  const first=async()=> (await recipe()).localAdjustments[0].mask;
  async function request(route,body,{method='POST',version}={}) {
    const {nonce}=await api('/system/bootstrap');
    const response=await fetch(base+'/api/v1'+route,{method,headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':'"'+version+'"'})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const payload=await response.json();assert.ok(response.ok,route+': '+JSON.stringify(payload));return payload.data;
  }
  const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},90000);
  async function exported(photo,name) {
    const batch=await request('/export-batches',{projectId,items:[{photoId:pair.id,revisionId:photo.currentRevisionId}],options:{format:'PNG',quality:95}});
    const job=await finished(batch.items[0].jobId), artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact);
    const response=await fetch(base+artifact.url);assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
    const output=path.join(runDir,name+'.png');fs.writeFileSync(output,bytes);evidence.downloads.push({path:output,artifact,revisionId:photo.currentRevisionId});return output;
  }
  const control=name=>page.locator('.original-pane').getByRole('button',{name,exact:true});
  async function locate(){const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();}
  async function positions(mask) {
    const frame=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(frame);
    for(const [i,label] of ['左侧眼眉','右侧眼眉','嘴唇'].entries()) {
      const f=mask.features[i], box=await control('移动'+label+'保护点').boundingBox();assert.ok(box);
      const expected={x:frame.x+(mask.x1+f.x*(mask.x2-mask.x1))*frame.width,y:frame.y+(mask.y1+f.y*(mask.y2-mask.y1))*frame.height};
      assert.ok(Math.abs(box.x+box.width/2-expected.x)<2,label+' X');assert.ok(Math.abs(box.y+box.height/2-expected.y)<2,label+' Y');
    }
  }
  await check('R9 两张真实人脸具有独立保护孔，画布手柄与原图坐标一致',async()=>{
    assert.equal((await api('/system/capabilities')).tools.find(t=>t.toolId==='FACE_PROTECTION')?.availability,'READY');
    await page.goto(base+'/#/studio/'+projectId+'?photoId='+pair.id,{waitUntil:'networkidle'});await loaded();await page.getByRole('button',{name:'人像精修',exact:true}).click();await locate();
    const r=await recipe();assert.equal(r.localAdjustments.length,2);for(const l of r.localAdjustments){assert.equal(l.mask.kind,'PROTECTED_RADIAL');assert.equal(l.mask.features.length,3);assert.equal(l.mask.protection,1);}
    await expect(page.locator('.original-pane [data-feature-id]')).toHaveCount(3);await positions(await first());
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r9-studio-protection.png')});evidence.initialRecipe=r;
  });
  await check('R9 单孔移动与Esc取消，外框移动缩放带动保护孔，撤销完整恢复',async()=>{
    const before=await first();await control('移动左侧眼眉保护点').press('ArrowRight');await expect.poll(async()=> (await first()).features[0].x).toBeGreaterThan(before.features[0].x);assert.deepEqual((await first()).features.slice(1),before.features.slice(1));
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(first).toEqual(before);await locate();
    const b=await control('移动嘴唇保护点').boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+25,b.y+20,{steps:4});await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await first(),before);
    await control('移动蒙版').press('ArrowRight');await expect.poll(async()=> (await first()).x1).toBeGreaterThan(before.x1);assert.deepEqual((await first()).features,before.features);await positions(await first());
    await control('右下缩放').press('Shift+ArrowRight');await expect.poll(async()=> (await first()).x2).toBeGreaterThan(before.x2+.005);assert.deepEqual((await first()).features,before.features);await positions(await first());
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(first).toEqual(before);
  });
  await check('R9 双模式实时共享保护强度和范围，刷新恢复完整草稿',async()=>{
    await page.getByLabel('五官保护强度数值',{exact:true}).fill('45');await expect.poll(async()=> (await first()).protection).toBe(.45);
    await page.getByText('左侧眼眉保护范围',{exact:true}).click();await page.getByLabel('左侧眼眉保护横向半径',{exact:true}).fill('22');await expect.poll(async()=> (await first()).features[0].rx).toBe(.22);await page.getByLabel('保护左侧眼眉',{exact:true}).uncheck();await expect.poll(async()=> (await first()).features[0].enabled).toBe(false);
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByLabel('五官保护强度数值',{exact:true})).toHaveValue('45');
    const before=await recipe();await page.reload({waitUntil:'networkidle'});await page.getByRole('button',{name:'恢复草稿',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect.poll(recipe).toEqual(before);
    await page.getByText('左侧眼眉保护范围',{exact:true}).click();await page.getByLabel('保护左侧眼眉',{exact:true}).check();await page.getByLabel('五官保护强度数值',{exact:true}).fill('100');await expect.poll(async()=> (await first()).protection).toBe(1);
    await expect.poll(()=>page.locator('.original-pane img').evaluate(img=>img.complete&&img.naturalWidth>0),{timeout:90000}).toBe(true);await positions(await first());
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r9-creative-protection.png')});
  });
  await check('R9 保存保护参数后真实导出PNG，与保护0参考配方逐项一致',async()=>{
    const finish=page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true});if(await finish.isVisible())await finish.click();await expect.poll(async()=>page.locator('.canvas-badges .spin').count(),{timeout:90000}).toBe(0);await loaded();
    const r=await recipe();await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存');protectedPhoto=await api('/photos/'+pair.id);assert.deepEqual(protectedPhoto.currentRevision.recipe,r);evidence.recipe=r;
    evidence.protectedOutput=await exported(protectedPhoto,'r9-protected');
    const reference=structuredClone(r);for(const l of reference.localAdjustments)l.mask.protection=0;
    unprotectedPhoto=(await request('/photos/'+pair.id+'/revisions',{parentId:protectedPhoto.currentRevisionId,recipe:reference,label:'验收参考：关闭五官保护'},{version:protectedPhoto.version})).photo;
    assert.deepEqual(unprotectedPhoto.currentRevision.recipe,reference);evidence.unprotectedOutput=await exported(unprotectedPhoto,'r9-unprotected-reference');
  });
  await check('R9 独立像素验算：保护核心和选区外不变，五官变化少于保护0',async()=>{
    const source=fixtures['face-pair.png'];const manifest={source:source.path,sourceSha256:source.sha256,recipe:evidence.recipe,protectedOutput:evidence.protectedOutput,unprotectedOutput:evidence.unprotectedOutput,comparisonOutput:path.join(runDir,'r9-protection-comparison.png')};
    const manifestPath=path.join(runDir,'r9-protection-pixels.json');fs.writeFileSync(manifestPath,JSON.stringify(manifest));
    const checked=spawnSync(python,[path.join(root,'scripts/verify-protection-download.py'),manifestPath],{encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(checked.status,0,checked.stderr+checked.stdout);evidence.pixels=JSON.parse(checked.stdout);return evidence.pixels;
  });
  await check('R9 从正式历史恢复保护版本，重启仍一致且原图不变',async()=>{
    await page.reload({waitUntil:'networkidle'});await loaded();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'编辑历史',exact:true}).click();
    await page.locator('.history-tree button').filter({has:page.locator('strong',{hasText:new RegExp('^版本 '+protectedPhoto.currentRevision.seq+' ·')})}).click();await expect.poll(async()=> (await api('/photos/'+pair.id)).currentRevisionId).toBe(protectedPhoto.currentRevisionId);
    await restart();assert.deepEqual((await api('/photos/'+pair.id)).currentRevision.recipe,evidence.recipe);await page.reload({waitUntil:'networkidle'});await loaded();await page.getByRole('button',{name:'人像精修',exact:true}).click();await locate();await expect(page.getByLabel('五官保护强度数值',{exact:true})).toHaveValue('100');await positions(await first());
    assert.equal(createHash('sha256').update(fs.readFileSync(fixtures['face-pair.png'].path)).digest('hex'),fixtures['face-pair.png'].sha256);await page.screenshot({animations:'disabled',path:path.join(runDir,'r9-final-protection.png')});return {revisionId:protectedPhoto.currentRevisionId,referenceRevisionId:unprotectedPhoto.currentRevisionId,restored:true};
  });
}
