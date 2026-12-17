import assert from 'node:assert/strict';
import path from 'node:path';
const base='http://127.0.0.1:8080';
export async function verifyInteractionUi(ctx){
  const {page,check,api,until,loaded,runDir,expect,large,alpha,request,finished,record,projectId,evidence}=ctx;
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),large.id);
  const recipe=async()=>{const d=await draft();return d?.recipe??(await api('/photos/'+large.id)).currentRevision.recipe;};
  const layer=async()=>(await recipe()).overlays[0];
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const mode=name=>page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name,exact:true}).click();
  const tickets=[];
  const track=response=>{if(response.url().endsWith('/photos/'+large.id+'/draft-previews')&&response.ok())void response.json().then(b=>tickets.push({ticket:b.data,body:response.request().postDataJSON()})).catch(()=>{});};
  page.on('response',track);
  const ready=async(quality)=>{await until(async()=>{const d=await draft();const t=tickets.findLast(t=>t.body.draftHash===d?.draftHash&&(!quality||t.ticket.previewQuality===quality));if(!t)return false;const job=await api('/jobs/'+t.ticket.jobId);if(job.state==='FAILED')throw Error(JSON.stringify(job));const artifact=job.artifacts.find(a=>a.role==='PREVIEW');return job.state==='SUCCEEDED'&&artifact&&(await page.locator('.result-pane img').getAttribute('src'))?.includes(artifact.id);},180000);await loaded();};
  const start=async()=>{if(!await page.getByTestId('overlay-transform-box').isVisible())await page.getByTestId('overlay-canvas-start').click();await expect(page.getByTestId('overlay-transform-box')).toBeVisible({timeout:45000});};
  async function drag(handle,dx,dy,{cancel=false,assertDeferred=false}={}){const box=await page.getByTestId(handle).boundingBox();assert.ok(box,handle);const before=await recipe();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+dx,box.y+box.height/2+dy,{steps:6});if(assertDeferred)assert.deepEqual(await recipe(),before,'drag should commit only on pointerup');if(cancel)await page.keyboard.press('Escape');await page.mouse.up();return before;}
  try{
    await check('R7 草稿默认快速预览，精确切换不改变参数与历史',async()=>{
      await click('文字与贴纸');await page.getByTestId('overlay-add-STAR').click();await ready('FAST');const before=await recipe();
      await expect(page.getByTestId('preview-quality-current')).toContainText('快速');await page.getByTestId('preview-quality').selectOption('EXACT');await ready('EXACT');assert.deepEqual(await recipe(),before);await expect(page.getByTestId('preview-quality-current')).toContainText('精确');
      await page.getByTestId('preview-quality').selectOption('FAST');await ready('FAST');assert.deepEqual(await recipe(),before);return {fast:true,exact:true,recipeUnchanged:true};
    });
    await check('R7 画布拖动文字贴纸一次提交，可一次撤销与重做',async()=>{
      await start();const before=await layer(),frame=await page.getByTestId('result-image-frame').boundingBox();assert.ok(frame);await drag('overlay-move-handle',frame.width*.10,frame.height*.07,{assertDeferred:true});
      await until(async()=>Math.abs((await layer()).x-before.x-.10)<.01);const moved=await layer();assert.ok(Math.abs(moved.y-before.y-.07)<.01);await click('撤销草稿操作');await until(async()=>Math.abs((await layer()).x-before.x)<1e-8);await click('重做草稿操作');await until(async()=>Math.abs((await layer()).x-moved.x)<1e-8);await ready('FAST');return {before,moved};
    });
    await check('R7 画布角点缩放和旋转更新实际草稿',async()=>{
      await start();const before=await layer();await drag('overlay-scale-se',24,24);await until(async()=>(await layer()).size>before.size+.005);const sized=await layer();await ready('FAST');await start();
      const c=await page.getByTestId('overlay-move-handle').boundingBox(),r=await page.getByTestId('overlay-rotate-handle').boundingBox();assert.ok(c&&r);const cx=c.x+c.width/2,cy=c.y+c.height/2,rx=r.x+r.width/2,ry=r.y+r.height/2;
      await page.mouse.move(rx,ry);await page.mouse.down();await page.mouse.move(cx+(cy-ry),cy+(rx-cx),{steps:8});await page.mouse.up();await until(async()=>Math.abs((await layer()).rotation-sized.rotation)>40);await ready('FAST');const changed=await layer();await page.screenshot({animations:'disabled',path:path.join(runDir,'r7-overlay-transform.png')});return {size:changed.size,rotation:changed.rotation};
    });
    await check('R7 Esc取消拖动，空格平移不修改图层',async()=>{
      await start();const before=await recipe();await drag('overlay-move-handle',30,20,{cancel:true,assertDeferred:true});assert.deepEqual(await recipe(),before);await start();
      await page.keyboard.down('Space');await drag('overlay-move-handle',28,18);await page.keyboard.up('Space');assert.deepEqual(await recipe(),before);await click('适应');return {cancelled:true,spacePanning:true};
    });
    await check('R7 放大后按图像坐标移动，轻松模式共享同一配方',async()=>{
      await click('放大');await start();const before=await layer(),frame=await page.getByTestId('result-image-frame').boundingBox();await drag('overlay-move-handle',frame.width*.025,0);await until(async()=>Math.abs((await layer()).x-before.x-.025)<.01);await ready('FAST');const current=await recipe();await mode('轻松创作');await click('贴纸');assert.deepEqual(await recipe(),current);await start();await expect(page.getByTestId('overlay-transform-box')).toBeVisible();await page.screenshot({animations:'disabled',path:path.join(runDir,'r7-creative-transform.png')});await mode('专业工作室');return {shared:true};
    });
    await check('R7 快速与精确交替时仅显示最后一次请求结果',async()=>{
      await page.getByTestId('preview-quality').selectOption('EXACT');await page.getByTestId('preview-quality').selectOption('FAST');await page.getByTestId('preview-quality').selectOption('EXACT');await ready('EXACT');await expect(page.getByTestId('preview-quality-current')).toContainText('精确');const latest=tickets.findLast(t=>t.ticket.previewQuality==='EXACT');evidence.latestUiPreview=latest.ticket;return {quality:'EXACT',jobId:latest.ticket.jobId};
    });
    let saved;
    await check('R7 画布变换保存历史、刷新与原尺寸导出',async()=>{
      const expected=await recipe();await click('保存版本');await until(async()=>{const p=await api('/photos/'+large.id);return p.currentRevision.recipe.overlays.length===1&&(saved=p);});assert.deepEqual(saved.currentRevision.recipe.overlays,expected.overlays);
      await page.reload({waitUntil:'networkidle'});await loaded();await click('文字与贴纸');await expect(page.getByTestId('overlay-list')).toContainText('星形');assert.deepEqual((await api('/photos/'+large.id)).currentRevision.recipe.overlays,expected.overlays);
      const b=await request('/export-batches',{projectId,items:[{photoId:large.id,revisionId:saved.currentRevisionId}],options:{format:'PNG'}});await record(await finished(b.items[0].jobId),'r7-transformed-export',{expectedSize:[2400,1600]});return {revisionId:saved.currentRevisionId};
    });
    await check('R7 裁剪旋转后的控制框使用最终构图坐标',async()=>{
      const p=await api('/photos/'+large.id),r=structuredClone(p.currentRevision.recipe);r.framing.crop={x:.1,y:.15,width:.7,height:.7};r.framing.rotateQuarterTurns=1;
      await request('/photos/'+p.id+'/revisions',{parentId:p.currentRevisionId,recipe:r,label:'R7 最终构图坐标'},{version:p.version});await page.reload({waitUntil:'networkidle'});await loaded();await click('文字与贴纸');await start();const before=await layer(),frame=await page.getByTestId('result-image-frame').boundingBox();assert.ok(frame.height>frame.width,'rotated final image is portrait');await drag('overlay-move-handle',0,frame.height*.03);await until(async()=>Math.abs((await layer()).y-before.y-.03)<.01);assert.ok(Math.abs((await layer()).x-before.x)<.01);return {finalAspect:frame.width/frame.height};
    });
    await check('R7 换图取消文字贴纸交互，旧图层不写入另一张照片',async()=>{
      await page.getByRole('button',{name:'打开 interaction-alpha.png',exact:true}).first().click();await loaded();await expect(page.getByTestId('overlay-transform-box')).toHaveCount(0);assert.equal((await api('/photos/'+alpha.id)).currentRevision.recipe.overlays.length,0);return {newPhotoUnchanged:true};
    });
  }finally{page.off('response',track);}
}
