import assert from 'node:assert/strict';
import path from 'node:path';

// Production-browser acceptance. No store mutation, mock routes, or synthetic image results.
export async function verifyBrushUi(ctx) {
  const {page,check,api,until,loaded,runDir,photoId,projectId,evidence,source,expect,closeDialog}=ctx;
  const panel=page.getByRole('region',{name:'手动蒙版'});
  const overlay=page.locator('.original-pane [data-testid="brush-overlay"]');
  const background=page.getByRole('region',{name:'手动背景',exact:true});
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),photoId);
  // A recipe equal to the saved version intentionally removes its local recovery entry.
  const recipe=async()=>(await draft())?.recipe ?? structuredClone(start.currentRevision.recipe);
  const layers=async()=>(await recipe()).localAdjustments;
  const first=async()=>(await layers())[0];
  const tickets=new Map();
  const track=response=>{if(response.url().endsWith('/photos/'+photoId+'/draft-previews')&&response.ok())void response.json().then(body=>{if(body.data?.draftHash)tickets.set(body.data.draftHash,body.data);}).catch(()=>{});};
  page.on('response',track);
  const ready=async()=>{
    const recovery=await draft();
    if(recovery){
      await until(async()=>{
        // Returning to an earlier recipe may queue a new job with the same hash.
        // Re-read the ticket on every poll; never pin an earlier artifact ID.
        const ticket=tickets.get(recovery.draftHash);if(!ticket)return false;
        const job=await api('/jobs/'+ticket.jobId);
        if(job.state==='FAILED')throw Error(JSON.stringify(job.errorDetails||job.errorCode));
        if(job.state!=='SUCCEEDED')return false;
        const artifact=job.artifacts.find(a=>a.role==='PREVIEW');assert.ok(artifact);
        return (await page.locator('.result-pane img').getAttribute('src'))?.includes(artifact.id);
      },60000);
    }
    await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:60000});await loaded();
  };
  const finish=async()=>{const b=page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true});if(await b.isVisible())await b.click();await ready();};
  const open=async()=>{if(!(await panel.isVisible()))await page.getByRole('button',{name:'蒙版与图层',exact:true}).click();};
  const locate=async()=>{await open();const b=panel.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();await expect(overlay).toBeVisible();};
  const field=async(label,value)=>{await panel.getByLabel(label,{exact:true}).fill(String(value));await panel.getByLabel(label,{exact:true}).press('Tab');};
  const tool=async(name)=>page.getByRole('button',{name,exact:true}).first().click();
  async function gesture(points,{end=true,cancel}={}) {
    const box=await page.locator('.original-pane .image-transform').boundingBox();assert.ok(box);
    const at=p=>[box.x+box.width*p[0],box.y+box.height*p[1]];
    await page.mouse.move(...at(points[0]));await page.mouse.down();
    for(const p of points.slice(1))await page.mouse.move(...at(p),{steps:5});
    if(cancel==='pointer')await page.locator('.canvas-stage').dispatchEvent('pointercancel',{pointerId:1});
    if(cancel==='escape')await page.keyboard.press('Escape');
    if(cancel==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    if(end)await page.mouse.up();
  }
  function near(a,b,epsilon=.008){assert.ok(Math.abs(a-b)<epsilon,`${a} != ${b}`);}
  const start=await api('/photos/'+photoId);let id,saved,expected;
  await check('R3 画笔显示真实覆盖，松手写草稿且调整参数不创建正式历史',async()=>{
    await open();await panel.getByRole('button',{name:'添加画笔蒙版',exact:true}).click();
    await until(async()=>(await recipe())?.localAdjustments.length===1);id=(await first()).id;
    assert.equal((await first()).kind,'LOCAL_COLOR');assert.deepEqual((await first()).mask.strokes,[]);
    await field('画笔半径数值',12);await field('画笔硬度数值',50);await field('画笔不透明度数值',80);
    await tool('画笔添加');
    await gesture([[.25,.28],[.5,.45]],{end:false});assert.equal((await first()).mask.strokes.length,0);
    await page.mouse.up();await until(async()=>(await first()).mask.strokes.length===1);
    const s=(await first()).mask.strokes[0];assert.equal(s.mode,'ADD');near(s.radius,.12);near(s.hardness,.5);near(s.opacity,.8);
    near(s.points[0][0],.25);near(s.points[0][1],.28);near(s.points.at(-1)[0],.5);near(s.points.at(-1)[1],.45);
    await expect(overlay).toBeVisible();
    assert.equal((await api('/photos/'+photoId)).currentRevisionId,start.currentRevisionId);
    await expect.poll(()=>overlay.evaluate(c=>{const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=3;i<a.length;i+=4)if(a[i])n++;return n;})).toBeGreaterThan(0);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r3-brush-overlay.png')});return {layerId:id,points:s.points.length};
  });
  await check('R3 橡皮擦按顺序减选，撤回末笔与草稿撤销可恢复',async()=>{
    await tool('橡皮擦');await field('画笔半径数值',5);await gesture([[.38,.33],[.42,.43]]);
    await until(async()=>(await first()).mask.strokes.length===2);const before=await recipe();assert.equal(before.localAdjustments[0].mask.strokes[1].mode,'ERASE');
    await panel.getByRole('button',{name:'撤回最后一笔',exact:true}).click();await until(async()=>(await first()).mask.strokes.length===1);
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=>(await first()).mask.strokes.length===2);assert.deepEqual(await recipe(),before);
  });
  await check('R3 指针取消、Esc和窗口失焦不留下半笔草稿',async()=>{
    await tool('画笔添加');const before=await recipe();
    for(const cancel of ['pointer','escape','blur']){await locate();await tool('画笔添加');await gesture([[.55,.55],[.65,.65]],{cancel});assert.deepEqual(await recipe(),before);}
  });
  await check('R3 缩放不改变源坐标，Space平移不误画，整层移动保留笔刷参数',async()=>{
    await locate();await tool('画笔添加');await page.getByLabel('预览缩放百分比',{exact:true}).fill('125');await page.getByLabel('预览缩放百分比',{exact:true}).press('Enter');
    await gesture([[.45,.5],[.55,.5]]);await until(async()=>(await first()).mask.strokes.length===3);
    const s=(await first()).mask.strokes[2];near(s.points[0][0],.45);near(s.points[0][1],.5);near(s.points.at(-1)[0],.55);assert.equal(s.radius,.05);
    const before=await recipe();await page.locator('.canvas-stage').focus();await page.keyboard.down('Space');await gesture([[.45,.5],[.48,.52]]);await page.keyboard.up('Space');assert.deepEqual(await recipe(),before);
    await page.getByRole('button',{name:'适应',exact:true}).click();await tool('移动画笔蒙版');
    await gesture([[.4,.4],[.45,.46]]);await until(async()=>Math.abs((await first()).mask.strokes[0].points[0][0]-before.localAdjustments[0].mask.strokes[0].points[0][0])>.02);
    const after=(await first()).mask.strokes;
    for(let i=0;i<after.length;i++){const old=before.localAdjustments[0].mask.strokes[i];assert.equal(after[i].radius,old.radius);assert.equal(after[i].hardness,old.hardness);assert.equal(after[i].opacity,old.opacity);for(let p=0;p<after[i].points.length;p++){near(after[i].points[p][0]-old.points[p][0],.05);near(after[i].points[p][1]-old.points[p][1],.06);}}
  });
  await check('R3 局部七项调色实时预览，透明与纯色背景随手动蒙版更新',async()=>{
    await finish();const previous=await page.locator('.result-pane img').getAttribute('src');
    const values={'蒙版曝光数值':.35,'局部色温数值':.12,'局部色调数值':-.08,'局部对比度数值':.1,'局部高光数值':-.15,'局部阴影数值':.2,'局部饱和度数值':.18};
    for(const [label,value]of Object.entries(values))await field(label,value);
    await until(async()=>(await first()).params.saturation===.18);await expect.poll(()=>page.locator('.result-pane img').getAttribute('src'),{timeout:60000}).not.toBe(previous);await ready();
    await panel.getByLabel('背景模式',{exact:true}).selectOption('TRANSPARENT');await until(async()=>(await recipe()).background.mode==='TRANSPARENT');await ready();assert.equal((await recipe()).background.foregroundMaskId,id);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r3-transparent.png')});
    await panel.getByLabel('背景模式',{exact:true}).selectOption('SOLID');await panel.getByLabel('背景颜色',{exact:true}).fill('#336699');await until(async()=>(await recipe()).background.color?.toUpperCase()==='#336699');await ready();
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r3-solid.png')});
    await panel.getByLabel('背景模式',{exact:true}).selectOption('TRANSPARENT');await until(async()=>(await recipe()).background.mode==='TRANSPARENT');await ready();
  });
  await check('R3 复制排序不篡改背景来源，删除来源同时恢复原背景且可撤销',async()=>{
    await panel.getByRole('button',{name:'复制蒙版',exact:true}).click();await until(async()=>(await layers()).length===2);
    const copy=(await layers())[1];assert.notEqual(copy.id,id);assert.equal((await recipe()).background.foregroundMaskId,id);
    await panel.getByRole('button',{name:'上移蒙版',exact:true}).click();await until(async()=>(await layers())[0].id===copy.id);
    await panel.getByRole('button',{name:'下移蒙版',exact:true}).click();await until(async()=>(await layers())[1].id===copy.id);
    await panel.getByRole('button',{name:'删除蒙版',exact:true}).click();await until(async()=>(await layers()).length===1);assert.equal((await recipe()).background.foregroundMaskId,id);
    const before=await recipe();await panel.getByRole('button',{name:'删除蒙版',exact:true}).click();await until(async()=>(await layers()).length===0);
    assert.deepEqual((await recipe()).background,{mode:'KEEP',foregroundMaskId:null,backgroundBlobId:null});
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await until(async()=>(await layers()).length===1);assert.deepEqual(await recipe(),before);await finish();
  });
  await check('R3 双模式共用画笔草稿，刷新恢复后可保存正式历史',async()=>{
    expected=await recipe();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
    await page.getByRole('button',{name:'换背景',exact:true}).click();await expect(page.getByTestId('easy-background')).toBeVisible();await expect(background).toHaveCount(0);await expect(page.getByLabel('背景保留区域',{exact:true})).toHaveCount(0);await finish();assert.deepEqual(await recipe(),expected);
    await page.reload();await page.getByRole('button',{name:'恢复草稿',exact:true}).click();await ready();assert.deepEqual(await recipe(),expected);
    await page.getByRole('button',{name:'局部光线',exact:true}).click();await finish();
    for(const width of [1440,1024]){await page.setViewportSize({width,height:900});await page.screenshot({animations:'disabled',path:path.join(runDir,`r3-creative-${width}.png`)});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
    await page.setViewportSize({width:1440,height:900});await page.getByRole('button',{name:'保存版本',exact:true}).click();
    saved=await until(async()=>{const p=await api('/photos/'+photoId);return p.currentRevisionId!==start.currentRevisionId&&p;});await expect(page.locator('.save-status')).toHaveText('已保存');await ready();assert.deepEqual(saved.currentRevision.recipe,expected);
  });
  await check('R3 原生PNG下载包含透明度，导出前明确JPEG白底',async()=>{
    await page.getByRole('button',{name:'清空',exact:true}).click();await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();
    await page.locator('.export-button').click();await expect(page.getByRole('dialog')).toContainText('白');
    await page.getByLabel('文件格式').selectOption('PNG');const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await pending).json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].photoId,photoId);
    const job=await until(async()=>{const j=await api('/jobs/'+batch.items[0].jobId);return j.state==='SUCCEEDED'&&j;},60000);const artifact=job.artifacts.find(a=>a.role==='EXPORT');
    const link=page.locator(`a[href*="${artifact.id}"]`);await expect(link).toBeVisible({timeout:30000});const downloading=page.waitForEvent('download');await link.click();const download=await downloading;assert.equal(await download.failure(),null);
    const target=path.join(runDir,'r3-native-brush.png');await download.saveAs(target);evidence.cases.push({name:'r3-native-brush',source,recipe:saved.currentRevision.recipe,path:target,artifact,format:'PNG'});await closeDialog();return {revisionId:saved.currentRevisionId,artifact};
  });
  page.off('response',track);
  return saved;
}
