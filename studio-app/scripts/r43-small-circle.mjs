import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export async function verifySmallCircle({page,check,root,run,python,base,read,until,image,hash,report,screenshot}) {
  const fixture=path.join(run,'small-circle.png');
  const make=spawnSync(python,['-B','-c',"from PIL import Image,ImageDraw;import sys;im=Image.new('RGB',(1200,800),'#dedbd4');d=ImageDraw.Draw(im);d.ellipse((580,380,620,420),fill='#263746');im.save(sys.argv[1])",fixture],{cwd:root,windowsHide:true,encoding:'utf8'});
  assert.equal(make.status,0,make.stderr);
  report.inputs=[{file:path.basename(fixture),sha256:hash(fixture),kind:'synthetic 41-pixel disk'}];
  const button=name=>page.getByRole('button',{name,exact:true});
  let photoId,projectId;
  await check('Import a small dark disk on a plain background',async()=>{
    await page.goto(base);await button('新建项目并导入').click();
    const dialog=page.getByRole('dialog',{name:'导入照片'});
    await dialog.getByLabel('项目名称',{exact:true}).fill('小圆圈精细圈选');
    await dialog.locator('input[type=file]').setInputFiles(fixture);
    const response=page.waitForResponse(r=>r.url().endsWith('/imports')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'导入照片',exact:true}).click();const r=await response;assert.ok(r.ok());
    const imported=(await r.json()).data;assert.deepEqual(imported.rejected,[]);[photoId]=imported.photoIds;
    for(const id of imported.ingestJobIds) await until('ingest',async()=>{const job=await read('/jobs/'+id);assert.ok(!['FAILED','CANCELLED'].includes(job.state));return job.state==='SUCCEEDED';});
    projectId=new URL(r.url()).pathname.split('/')[4];await dialog.getByRole('button',{name:'完成',exact:true}).click();
    await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
    const section=button('蒙版与图层');if(await section.getAttribute('aria-expanded')!=='true')await section.click();
    return {photoId,projectId};
  });
  const polygon=page.getByTestId('polygon-selection');
  const open=polygon.locator('svg.capturing');
  await check('Place eight distinct points before explicitly returning to the starting point',async()=>{
    await page.getByTestId('add-lasso').click();
    const frame=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(frame);
    const points=Array.from({length:8},(_,i)=>{
      const angle=(i/4-.5)*Math.PI;
      return [frame.x+frame.width*(600+21*Math.cos(angle))/1200, frame.y+frame.height*(400+21*Math.sin(angle))/800];
    });
    for(const [i,p] of points.entries()){
      await page.mouse.click(...p);
      const active=await open.count();
      assert.equal(active,1,`Lasso closed on point ${i+1}/8, before returning to the start`);
    }
    const count=await polygon.locator('polyline').evaluate(line=>line.points.numberOfItems);assert.equal(count,8);
    await page.mouse.click(...points[0]);await until('intentional close',async()=>await open.count()===0);
    assert.equal(await polygon.locator('[data-vertex]').count(),8);
    await screenshot('closed-circle');return {frame,points,count};
  });
  await check('Fit the 41-pixel disk and measure its original-resolution overlap',async()=>{
    const current=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.localAdjustments?.[0]?.mask?.points,photoId);
    const rough=await until('rough disk',current);
    const posted=page.waitForResponse(r=>r.url().endsWith('/object-selections')&&r.request().method()==='POST');
    await page.getByTestId('object-refine').click();
    const response=await posted;assert.ok(response.ok());const {jobId}=(await response.json()).data;
    await until('disk job',async()=>{const job=await read('/jobs/'+jobId);assert.ok(!['FAILED','CANCELLED'].includes(job.state),JSON.stringify(job));return job.state==='SUCCEEDED';});
    const points=await until('fitted disk',async()=>{const fit=await current();return fit&&JSON.stringify(fit)!==JSON.stringify(rough)&&fit;});
    const measured=spawnSync(python,['-B','-c',"from PIL import Image,ImageDraw;import numpy as np,json,sys;ref=np.asarray(Image.open(sys.argv[1]))[:,:,0]<100;m=Image.new('L',(1200,800));ImageDraw.Draw(m).polygon([(round(1199*x),round(799*y)) for x,y in json.load(sys.stdin)],fill=255);sel=np.asarray(m)>0;print((sel&ref).sum()/(sel|ref).sum())",fixture],{input:JSON.stringify(points),windowsHide:true,encoding:'utf8'});
    assert.equal(measured.status,0,measured.stderr);const iou=Number(measured.stdout);assert.ok(iou>=.85,`Disk IoU ${iou}`);
    return {iou,vertices:points.length};
  });
  await check('Trace literal click positions with studio snapping off and a 0.1% feather', async () => {
    await page.getByLabel('套索吸附强度数值', {exact:true}).fill('0');
    await page.getByLabel('套索羽化数值', {exact:true}).fill('0.1');
    await page.getByTestId('relasso').click();
    const frame = await open.boundingBox();
    assert.ok(frame);
    // Record the coordinates delivered by the browser (fractional CSS pixels may round).
    await open.evaluate(svg => {
      window.r43Trace = [];
      svg.addEventListener('pointerdown', event => {
        const r = svg.getBoundingClientRect();
        window.r43Trace.push([(event.clientX-r.x)/r.width, (event.clientY-r.y)/r.height]);
      });
    });
    // Includes a collinear vertex and clicks beside the dark disk's actual edge.
    for (const [x,y] of [[580,377],[600,377],[620,377],[622,418],[578,417]]) {
      await page.mouse.click(frame.x+frame.width*x/1200, frame.y+frame.height*y/800);
    }
    await page.keyboard.press('Enter');
    const delivered = await page.evaluate(() => window.r43Trace);
    assert.equal(delivered.length, 5);
    const mask = await until('literal polygon persisted', async () => {
      const stored = await page.evaluate(id => JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.localAdjustments?.[0]?.mask, photoId);
      return stored?.points.length === delivered.length && stored;
    });
    const maxError = Math.max(...mask.points.flatMap(([x,y],i) => [Math.abs(x-delivered[i][0])*1200, Math.abs(y-delivered[i][1])*800]));
    assert.ok(maxError < .001, `Click positions moved by ${maxError} original pixels`);
    assert.equal(mask.feather, .001);
    return {vertices:delivered.length, maxErrorOriginalPixels:maxError, feather:mask.feather};
  });
  await check('Creative mode closes a single stroke and previews a one-click adjustment',async()=>{
    const layers=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id))?.recipe?.localAdjustments,photoId);
    const [studioLayer]=await layers();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();
    const category=button('圈选');if(await category.getAttribute('aria-expanded')!=='true')await category.click();
    await page.getByRole('button',{name:/圈选另一处|圈出要调整的地方/}).click();
    const frame=await page.getByTestId('mask-image-frame').boundingBox();
    const position=i=>[frame.x+frame.width*(600+24*Math.cos(i/16*Math.PI))/1200,frame.y+frame.height*(400+24*Math.sin(i/16*Math.PI))/800];
    await page.mouse.move(...position(0));await page.mouse.down();
    for(let step=1;step<=31;step++)await page.mouse.move(...position(step));
    await page.mouse.up();
    const added=await until('creative stroke',async()=>{const items=await layers();return items?.length===2&&items.find(l=>l.id!==studioLayer.id);});
    assert.deepEqual((await layers()).find(l=>l.id===studioLayer.id),studioLayer);
    assert.equal(added.mask.feather,.02);
    assert.equal(await page.getByLabel('套索吸附强度数值',{exact:true}).count(),0);
    assert.equal(await polygon.locator('[data-vertex]').count(),0);
    await page.getByTestId('easy-brighten').click();
    await until('creative exposure',async()=>(await layers()).find(l=>l.id===added.id)?.exposureEv===.7);
    assert.equal((await read('/photos/'+photoId+'/revisions')).items.length,1);
    await screenshot('creative-circle');return {exposureEv:.7,vertices:added.mask.points.length,savedRevisions:1};
  });
}
