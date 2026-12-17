import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

async function openPortrait({page, expect, root, run, base, read, until, check, image, hash, python, report}, fullFrame = false) {
  const rgb = path.join(root,'verification/r34-edge/original-decoded.png');
  assert.equal(hash(rgb),'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6');
  const input = fullFrame ? rgb : path.join(run,'portrait-crop.png');
  if (!fullFrame) {
    const source = spawnSync(python,['-B','-c',"from PIL import Image;import sys;Image.open(sys.argv[1]).crop((1370,2080,2180,2900)).convert('RGB').save(sys.argv[2])",rgb,input],{encoding:'utf8',windowsHide:true});
  assert.equal(source.status,0,source.stderr);
  }
  const credits = 'Cinematic Portrait in Golden Hour, pu.photograph, CC BY-SA 4.0. Cropped and composited. https://discuss.pixls.us/t/cinematic-portrait-in-golden-hour/54881 https://creativecommons.org/licenses/by-sa/4.0/';
  fs.writeFileSync(path.join(run,'CREDIT.txt'),credits+'\n');
  report.inputs=[{file:fullFrame ? 'verification/r34-edge/original-decoded.png' : 'portrait-crop.png',sha256:hash(input),credits}];
  let photoId, draft;
  const button=name=>page.getByRole('button',{name,exact:true});
  const canvas=page.getByTestId('alpha-overlay');
  const view=page.getByTestId('alpha-inspection');
  const recipe=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe,photoId);
  await check('Import the RAW-derived portrait '+(fullFrame ? 'full frame' : 'crop')+' and open its model mask',async()=>{
    await page.goto(base+'/');await button('新建项目并导入').click();
    const dialog=page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('发丝检查');await dialog.locator('input[type=file]').setInputFiles(input);
    const post=page.waitForResponse(r=>r.url().endsWith('/imports')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'导入照片',exact:true}).click();const response=await post;
    assert.ok(response.ok());const imported=(await response.json()).data;[photoId]=imported.photoIds;
    for(const id of imported.ingestJobIds) await until('import',async()=>{const job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state));return job.state==='SUCCEEDED';});
    await dialog.getByRole('button',{name:'完成',exact:true}).click();
    const projectId=new URL(response.url()).pathname.split('/')[4];await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    const section=button('蒙版与图层');if(await section.getAttribute('aria-expanded')!=='true')await section.click();
    await button('AI 识别主体').click();await until('new alpha layer',async()=>(await recipe())?.localAdjustments?.some(l=>l.mask.kind==='ALPHA'));
    await page.locator('.inspector-panel .mask-list > button').first().click();await button('移动模型蒙版').click();
    await expect(canvas).toHaveAttribute('data-ready','true',{timeout:150000});draft=await recipe();
    return {photoId,projectId};
  });
  return {photoId, draft, button, canvas, view, recipe};
}

export async function verifyHairInspection(context) {
  const {page, expect, read, check, screenshot} = context;
  const {photoId, draft, button, canvas, view, recipe} = await openPortrait(context);
  const choose=async value=>{
    await view.selectOption(value);
    await expect(canvas).toHaveAttribute('data-inspection',value);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  let modelPosts=0;
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/draft-previews')&&JSON.stringify(r.postData()).includes('alpha-guide-'))modelPosts++;});
  await check('White, gray and black match the model matte and original RGB on every displayed pixel',async()=>{
    await choose('matte');
    const reference=await canvas.evaluateHandle(el=>{
      const {width,height}=el, ctx=el.getContext('2d');
      const src=document.createElement('canvas');src.width=width;src.height=height;
      const original=src.getContext('2d',{willReadFrequently:true});original.drawImage(document.querySelector('[data-testid="mask-image-frame"] img'),0,0,width,height);
      return {width,height,matte:ctx.getImageData(0,0,width,height).data,rgb:original.getImageData(0,0,width,height).data};
    });
    const results=[];
    try {
      for (const [mode,back] of [['on-white',255],['on-gray',128],['on-black',0]]) {
        await choose(mode);
        const stats=await page.evaluate(({r,back})=>{
          const el=document.querySelector('[data-testid="alpha-overlay"]');
          if(el.width!==r.width||el.height!==r.height)throw new Error('Inspection size changed');
          const frame=el.getContext('2d').getImageData(0,0,r.width,r.height).data;
          let maxError=0, translucent=0, foreground=0, background=0, nonOpaque=0;
          for(let p=0;p<frame.length;p+=4){
            const alpha=r.matte[p]/255;
            if(alpha===1)foreground++;else if(alpha===0)background++;else translucent++;
            if(frame[p+3]!==255)nonOpaque++;
            for(let k=0;k<3;k++)maxError=Math.max(maxError,Math.abs(frame[p+k]-Math.round(r.rgb[p+k]*alpha+back*(1-alpha))));
          }
          return {width:r.width,height:r.height,maxError,foreground,background,translucent,nonOpaque};
        },{r:reference,back});
        assert.ok(stats.maxError<=1,JSON.stringify(stats));assert.equal(stats.nonOpaque,0);
        assert.ok(Math.min(stats.foreground,stats.background,stats.translucent)>100,JSON.stringify(stats));
        results.push({mode,...stats});
        if(mode==='on-white') await screenshot('professional-white-inspection');
      }
    } finally {await reference.dispose();}
    assert.deepEqual(await recipe(),draft);assert.equal(modelPosts,0);
    return {results,extraGuideRequests:modelPosts};
  });
  await check('Easy mode hides the professional selector and returning restores the chosen view',async()=>{
    const nav=page.getByRole('navigation',{name:'工作模式'});
    await nav.getByRole('button',{name:'轻松创作',exact:true}).click();await expect(view).toHaveCount(0);
    await nav.getByRole('button',{name:'专业工作室',exact:true}).click();
    const section=button('蒙版与图层');if(await section.getAttribute('aria-expanded')!=='true')await section.click();
    await page.locator('.inspector-panel .mask-list > button').first().click();await button('移动模型蒙版').click();
    await expect(view).toHaveValue('on-black');await expect(canvas).toHaveAttribute('data-ready','true',{timeout:150000});
    assert.deepEqual(await recipe(),draft);assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,1);
    return {restored:'on-black',savedRevisions:1};
  });
}

async function exportForeground({page, expect, read, until, base, run, hash}, button, photoId, filename) {
  await button('保存版本').click();
  await expect(page.locator('.save-status')).toHaveText('已保存');
  const photo = await read('/photos/' + photoId);
  await button('导出').click();
  const dialog = page.getByRole('dialog', {name:'导出照片'});
  await dialog.getByLabel('文件格式').selectOption('PNG');
  const posted = page.waitForResponse(r => r.url().endsWith('/export-batches') && r.request().method() === 'POST');
  await dialog.getByRole('button', {name:'开始导出', exact:true}).click();
  const response = await posted;
  assert.ok(response.ok());
  const {items} = (await response.json()).data;
  assert.equal(items.length, 1);
  assert.equal(items[0].photoId, photoId);
  assert.equal(items[0].revisionId, photo.currentRevisionId);
  const job = await until('export PNG', async () => {
    const job = await read('/jobs/' + items[0].jobId);
    assert.ok(!['FAILED', 'CANCELLED'].includes(job.state), JSON.stringify(job.error));
    return job.state === 'SUCCEEDED' && job;
  });
  const artifact = job.artifacts.find(a => a.role === 'EXPORT');
  const bytes = await fetch(base + '/api/v1/artifacts/' + artifact.id + '/content');
  assert.ok(bytes.ok);
  const output = path.join(run, filename);
  fs.writeFileSync(output, Buffer.from(await bytes.arrayBuffer()), {flag:'wx'});
  assert.equal(hash(output), artifact.sha256);
  await page.getByRole('dialog', {name:'任务中心'}).getByRole('button', {name:'关闭对话框', exact:true}).click();
  return {revision:photo.currentRevisionId, source:photo.currentRevision.recipe.background.foregroundMaskId, sha256:artifact.sha256, filename};
}

export async function verifyManualHairExport(context, precise = false) {
  const {page, expect, root, run, check, base, hash, python, read, until} = context;
  const {photoId, draft, button, recipe} = await openPortrait(context);
  const guides = path.join(root, 'verification/r43-hair-guides');
  const trace = JSON.parse(fs.readFileSync(path.join(guides, 'manual-trace.json')));
  const modelLayer = draft.localAdjustments.find(layer => layer.mask.kind === 'ALPHA');
  const saveAndExport = (filename) => exportForeground(context, button, photoId, filename);
  await check('Export the model foreground as the baseline', async () => {
    const saved = await saveAndExport('model.png');
    assert.equal(saved.source, modelLayer.id);
    return saved;
  });
  let polygon;
  await check('Trace a separate foreground over the source photograph', async () => {
    await button('恢复原背景').click();
    await page.getByTestId('add-lasso').click();
    const strength = page.getByLabel('套索吸附强度数值', {exact:true});
    await strength.fill(precise ? '0' : '1'); await strength.press('Tab');
    const frame = await page.getByTestId('mask-image-frame').boundingBox();
    for (const [x,y] of trace.points) {
      await page.mouse.click(frame.x + frame.width*x/810, frame.y + frame.height*y/820);
    }
    await page.keyboard.press('Enter');
    const feather = page.getByLabel('套索羽化数值', {exact:true});
    await feather.fill(precise ? '0.1' : '0.5'); await feather.press('Tab');
    await page.getByLabel('背景模式', {exact:true}).selectOption('TRANSPARENT');
    polygon = await until('saved polygon draft', async () => {
      const layer = (await recipe())?.localAdjustments.find(l => l.mask.kind === 'POLYGON');
      return layer?.mask.points?.length > trace.points.length / 2 && layer.mask.feather === (precise ? .001 : .005) && layer;
    });
    if (precise) assert.equal(polygon.mask.points.length, trace.points.length);
    await page.getByLabel('背景保留区域', {exact:true}).selectOption(polygon.id);
    await until('foreground source', async () => (await recipe())?.background.foregroundMaskId === polygon.id);
    assert.deepEqual((await recipe()).localAdjustments.find(l => l.id === modelLayer.id), modelLayer);
    fs.writeFileSync(path.join(run, 'polygon.json'), JSON.stringify(polygon));
    return {traceSha256:hash(path.join(guides, 'manual-trace.json')), vertices:polygon.mask.points.length, feather:polygon.mask.feather};
  });
  await check('Export the new revision and measure alpha on the frozen reference disks', async () => {
    const saved = await saveAndExport('manual.png');
    assert.equal(saved.source, polygon.id);
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length, 3);
    const measurements = spawnSync(python, ['-B', path.join(run, 'r43-hair-manual-pixels.py'), guides, run], {encoding:'utf8', windowsHide:true});
    assert.equal(measurements.status, 0, measurements.stderr);
    return {...saved, ...JSON.parse(measurements.stdout)};
  });
}

export function verifyPreciseHairExport(context) {
  return verifyManualHairExport(context, true);
}

export function verifyCollarRepair(context) {
  return verifyLocalEarRepair(context, true);
}

export async function verifyLocalEarRepair(context, collar = false) {
  const {page, expect, root, run, check, hash, python, read, until} = context;
  const {photoId, button, recipe, canvas, view} = await openPortrait(context, true);
  const guides = path.join(root, 'verification/r43-hair-guides');
  const inputs = path.join(guides, collar ? 'collar-strokes.json' : 'local-ear-strokes.json');
  const spec = JSON.parse(fs.readFileSync(inputs, 'utf8').replace(/^\uFEFF/, ''));
  const strokes = collar ? spec.strokes : spec.strokes.map(points => ({mode:'ERASE', radiusPercent:spec.radiusPercent, hardnessPercent:spec.hardnessPercent, points}));
  fs.copyFileSync(inputs, path.join(run, path.basename(inputs)));
  await check('Save the full-frame model baseline at original resolution', () => exportForeground(context, button, photoId, 'model.png'));
  await check(collar ? 'Erase the connected dark fringe along the collar and shoulder' : 'Erase the photographed background immediately behind the ear', async () => {
    await page.locator('.inspector-panel .mask-list > button').first().click();
    await button('擦除模型蒙版').click();
    await view.selectOption('on-white');
    // Wheel zoom is anchored on the ear, keeping every intended stroke inside the stage.
    const frame = page.getByTestId('mask-image-frame');
    function screen(rect, [x,y]) {return [rect.x + (1370+x)/4024*rect.width, rect.y + (2080+y)/6024*rect.height];}
    const before = await frame.boundingBox();
    await page.mouse.move(...screen(before,spec.zoomAnchor ?? [300,610])); await page.mouse.wheel(0,-1100);
    await until('zoomed frame', async () => (await frame.boundingBox()).width > 4*before.width);
    await expect(canvas).toHaveAttribute('data-ready','true',{timeout:150000});
    let activeSettings = '';
    for (const [index, operation] of strokes.entries()) {
      const {points:stroke, mode, radiusPercent, hardnessPercent} = operation;
      const settings = JSON.stringify([mode, radiusPercent, hardnessPercent]);
      if (settings !== activeSettings) {
        await button(mode === 'ADD' ? '补选模型蒙版' : '擦除模型蒙版').click();
        for (const [key, value] of [['半径',radiusPercent], ['硬度',hardnessPercent], ['不透明度',100]]) {
          const field = page.getByLabel('画笔'+key+'数值', {exact:true});
          await field.fill(String(value));
          await field.press('Tab');
        }
        activeSettings = settings;
      }
      const rect = await frame.boundingBox();
      await page.mouse.move(...screen(rect,stroke[0])); await page.mouse.down();
      for (const point of stroke.slice(1)) await page.mouse.move(...screen(rect,point),{steps:2});
      await page.mouse.up();
      await until('committed stroke '+index, async () => (await recipe())?.localAdjustments[0]?.mask.strokes?.length === index+1);
    }
    const layer = (await recipe()).localAdjustments[0];
    fs.writeFileSync(path.join(run,'repairs.json'), JSON.stringify(layer.mask.strokes));
    return {strokes:layer.mask.strokes.length, protocol:hash(inputs)};
  });
  await check('Compare original-size PNGs inside and outside the repaired area', async () => {
    const saved = await exportForeground(context, button, photoId, 'manual.png');
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length, 3);
    const source = path.join(root,'verification/r34-edge/original-decoded.png');
    const measures = spawnSync(python, ['-B', path.join(run,'r43-hair-manual-pixels.py'), guides, run, source], {encoding:'utf8', windowsHide:true});
    assert.equal(measures.status,0,measures.stderr);
    const metrics = JSON.parse(measures.stdout);
    if (collar) {
      const result = spawnSync(python, ['-B', path.join(run, 'r43-collar-pixels.py'), run, source], {encoding:'utf8', windowsHide:true});
      assert.equal(result.status, 0, result.stderr);
      Object.assign(metrics, JSON.parse(result.stdout));
      if (spec.requireProbePass) assert.ok(metrics.collarProbeGroupsPassed, result.stdout);
    }
    return {...saved,...metrics};
  });
}


export async function verifySmallMaskFineBrush(context) { return verifyFineBrush(context,.25); }

export async function verifyFineBrush(context,alphaScale=1.5) {
  const {page,expect,root,run,check,hash,python,read,until,screenshot}=context;
  const {photoId,button,recipe,canvas,view}=await openPortrait(context,true);
  const fine=page.getByTestId('alpha-fine-overlay'), frame=page.getByTestId('mask-image-frame');
  let target, repaired, preview;
  await check('Export the transformed model baseline and choose an opaque original-pixel test patch',async()=>{
    const tools=await read('/system/capabilities');
    assert.ok(tools.tools.some(t=>t.toolId==='MASK_FINE_REFINE'&&t.availability==='READY'));
    for(const [label,value] of [['模型蒙版等比缩放',String(alphaScale*100)],['模型蒙版旋转','17']]){
      const field=page.getByLabel(label,{exact:true});await field.fill(value);await field.press('Tab');
    }
    await until('affine draft',async()=>{const m=(await recipe())?.localAdjustments[0].mask;return m?.scale===alphaScale&&m?.rotation===17;});
    const saved=await exportForeground(context,button,photoId,'model.png');
    const choose=spawnSync(python,['-B','-c',"from PIL import Image;import numpy as np,json,sys;a=np.array(Image.open(sys.argv[1]).getchannel('A'));y,x=np.where(a[2300:3500,1750:2200]>240);assert len(x);i=np.argmin((x+1750-1950)**2+(y+2300-2600)**2);print(json.dumps([float(x[i]+1750+.5),float(y[i]+2300+.5)]))",path.join(run,'model.png')],{encoding:'utf8',windowsHide:true});
    assert.equal(choose.status,0,choose.stderr);target=JSON.parse(choose.stdout);return {...saved,target};
  });
  await check('Paint a one-pixel eraser with a visible pending preview and commit the same footprint',async()=>{
    await page.locator('.inspector-panel .mask-list > button').first().click();await button('擦除模型蒙版').click();
    const radius=page.getByLabel('修边画笔原图像素半径',{exact:true});await expect(radius).toBeEnabled();await radius.fill('1');await radius.press('Tab');
    await page.getByLabel('画笔硬度数值',{exact:true}).fill('100');await page.getByLabel('画笔硬度数值',{exact:true}).press('Tab');
    await view.selectOption('matte');
    const initial=await frame.boundingBox();
    const screen=(rect,p)=>[rect.x+p[0]/4024*rect.width,rect.y+p[1]/6024*rect.height];
    await page.mouse.move(...screen(initial,target));await page.mouse.wheel(0,-2100);
    await until('original-pixel zoom',async()=>(await frame.boundingBox()).width>=4024);
    await expect(canvas).toHaveAttribute('data-ready','true',{timeout:150000});await expect(fine).toBeVisible();await expect(fine).toHaveAttribute('data-pixel-exact','true');
    await fine.evaluate(el=>{window.r43FineBefore={rect:JSON.parse(el.dataset.sourceRect),width:el.width,height:el.height,pixels:el.getContext('2d').getImageData(0,0,el.width,el.height).data};});
    const rect=await frame.boundingBox();
    await page.mouse.move(...screen(rect,target));await page.mouse.down();await page.mouse.move(...screen(rect,[target[0]+16,target[1]+6]),{steps:8});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const pending=await fine.evaluate(el=>{const a=window.r43FineBefore.pixels,b=el.getContext('2d').getImageData(0,0,el.width,el.height).data;window.r43FinePending=b;let changed=0;for(let i=0;i<a.length;i+=4)if(a[i]!==b[i])changed++;return changed;});
    assert.ok(pending>0,'Pending one-pixel stroke must be visible before mouse-up');
    await page.mouse.up();
    repaired=await until('one fine stroke',async()=>{const r=await recipe();return r?.localAdjustments[0]?.mask.strokes?.length===1&&r;});
    const m=repaired.localAdjustments[0].mask;assert.equal(m.version,4);assert.ok(Math.abs(m.strokes[0].radius*4024*alphaScale-1)<1e-12);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    preview=await fine.evaluate((el,mask)=>{
      const before=window.r43FineBefore,after=el.getContext('2d').getImageData(0,0,el.width,el.height).data;
      if(JSON.stringify(before.rect)!==el.dataset.sourceRect)throw new Error('Viewport moved during stroke');
      const s=mask.strokes[0],angle=mask.rotation*Math.PI/180,c=Math.cos(angle),sn=Math.sin(angle);
      const points=s.points.map(([x,y])=>{const px=(x-.5)*4024,py=(y-.5)*6024;return [(0.5+mask.offsetX)*4024+mask.scale*(c*px-sn*py),(0.5+mask.offsetY)*6024+mask.scale*(sn*px+c*py)];});
      const radius=s.radius*4024*mask.scale;let changed=0,outside=0,pendingMismatch=0;
      for(let i=0;i<after.length;i+=4){if(after[i]!==window.r43FinePending[i])pendingMismatch++;if(after[i]===before.pixels[i])continue;changed++;
        const x=before.rect[0]+i/4%el.width+.5,y=before.rect[1]+Math.floor(i/4/el.width)+.5;
        let distance=Infinity;for(let j=0;j<Math.max(1,points.length-1);j++){const a=points[j],b=points[Math.min(j+1,points.length-1)],vx=b[0]-a[0],vy=b[1]-a[1],len=vx*vx+vy*vy,t=len?Math.max(0,Math.min(1,((x-a[0])*vx+(y-a[1])*vy)/len)):0;distance=Math.min(distance,Math.hypot(x-a[0]-t*vx,y-a[1]-t*vy));}
        if(distance>radius+1e-6)outside++;
      }return {changed,outside,pendingMismatch,sourceRect:before.rect,width:el.width,height:el.height};
    },m);
    assert.ok(preview.changed>0);assert.equal(preview.outside,0);assert.equal(preview.pendingMismatch,0);
    fs.writeFileSync(path.join(run,'fine-preview.json'),JSON.stringify(preview,null,2));
    await screenshot('one-pixel-refine');return {pendingPixels:pending,...preview,radiusOriginalPixels:1};
  });
  await check('Undo and redo the fine stroke, then switch modes without losing the shared draft',async()=>{
    await button('撤销草稿操作').click();await until('undo stroke',async()=>!(await recipe())?.localAdjustments[0].mask.strokes?.length);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const mismatch=await fine.evaluate(el=>{const a=window.r43FineBefore.pixels,b=el.getContext('2d').getImageData(0,0,el.width,el.height).data;return a.reduce((n,v,i)=>n+Number(v!==b[i]),0);});assert.equal(mismatch,0);
    await button('重做草稿操作').click();await until('redo stroke',async()=>JSON.stringify(repaired)===JSON.stringify(await recipe()));
    const nav=page.getByRole('navigation',{name:'工作模式'});await nav.getByRole('button',{name:'轻松创作',exact:true}).click();
    await expect(page.getByLabel('修边画笔原图像素半径',{exact:true})).toHaveCount(0);assert.deepEqual(await recipe(),repaired);
    await nav.getByRole('button',{name:'专业工作室',exact:true}).click();assert.deepEqual(await recipe(),repaired);
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,2);
    return {undoPreviewMismatch:mismatch,creativeHidesFineControls:true,savedRevisionsBeforeSave:2};
  });
  await check('Save, export and reload the one-pixel repair without changing any pixels outside its footprint',async()=>{
    fs.writeFileSync(path.join(run,'fine-recipe.json'),JSON.stringify(repaired,null,2));
    const saved=await exportForeground(context,button,photoId,'manual.png');
    const result=spawnSync(python,['-B',path.join(run,'r43-fine-brush-pixels.py'),run],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);
    const pixels=JSON.parse(result.stdout);assert.equal(pixels.outsideBrushChanged,0);
    const photo=await read('/photos/'+photoId);assert.deepEqual(photo.currentRevision.recipe.localAdjustments,repaired.localAdjustments);
    await page.reload();await context.image();assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,3);
    const section=button('蒙版与图层');if(await section.getAttribute('aria-expanded')!=='true')await section.click();
    await page.locator('.inspector-panel .mask-list > button').first().click();await button('移动模型蒙版').click();
    await expect(canvas).toHaveAttribute('data-ready','true',{timeout:150000});await view.selectOption('matte');
    assert.ok(Number(await page.getByLabel('修边画笔原图像素半径',{exact:true}).inputValue())>8,'Reload resets the next brush, not the saved fine stroke');
    const rect=await frame.boundingBox();await page.mouse.move(rect.x+target[0]/4024*rect.width,rect.y+target[1]/6024*rect.height);await page.mouse.wheel(0,-2100);
    await until('reopened pixel zoom',async()=>(await frame.boundingBox()).width>=4024);
    await expect(fine).toBeVisible();await expect(fine).toHaveAttribute('data-pixel-exact','true');
    await screenshot('restored-one-pixel-refine');
    return {...saved,...pixels,reloaded:true,restoredFinePreview:true,maskScale:alphaScale};
  });
}
