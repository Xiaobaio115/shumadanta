import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
const base=fs.readFileSync(new URL('./verify-r75-first-use.mjs',import.meta.url));
assert.equal(createHash('sha256').update(base).digest('hex'),'80e18e1f75988c5c2d6d114a5f4da7f02aa5d32161803f4348f7bd66debf021d');
const cases=`
  const detail=page.getByTestId('portrait-details'),summary=page.getByTestId('creative-portrait-summary');
  const button=id=>detail.getByTestId('portrait-detail-'+id);
  let baseline, blush;
  await check('D02 Manual blush, untouched teeth and eye masks',async()=>{
    baseline=await exportPng('baseline');await mode('专业工作室');
    const heading=page.locator('.inspector-panel').getByRole('button',{name:'人像精修',exact:true});
    if(await heading.getAttribute('aria-expanded')!=='true')await heading.click();
    await button('add-blush').click();await page.getByLabel('画笔半径数值',{exact:true}).fill('1.6');
    const frame=page.getByTestId('mask-image-frame');await expect(frame).toBeVisible();
    const box=await frame.boundingBox();
    await page.mouse.move(box.x+box.width*.502,box.y+box.height*.636);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.538,box.y+box.height*.643,{steps:8});await page.mouse.up();
    await button('view').click();await settled();blush=(await recipe()).localAdjustments[0];
    assert.equal(blush.mask.strokes.length,1);
    for(const kind of ['teeth','eyes']){await button('add-'+kind).click();await expect(button('empty')).toBeVisible();await button('view').click();await settled()}
    const layers=(await recipe()).localAdjustments;assert.deepEqual(layers.map(x=>x.mask.strokes.length),[1,0,0]);
    assert.deepEqual(layers[0],blush);return {baseline,layers};
  });
  await check('D03 Simple mode summary returns to chosen professional layer with focus',async()=>{
    const before=await recipe();await mode('轻松创作');await expect(detail).toHaveCount(0);
    await expect(summary).toContainText('3');await expect(summary).toContainText('尚未涂选');await screenshot('summary');
    await summary.getByRole('combobox').selectOption(blush.id);
    await summary.getByRole('button',{name:'到专业模式调整'}).press('Enter');
    await expect(button('layer')).toHaveValue(blush.id);await expect(button('layer')).toBeFocused();
    await settled();assert.deepEqual(await recipe(),before);return {layer:blush.id};
  });
  await check('D04 Keyboard adjustment, zero, restore, no implicit save',async()=>{
    const amount=button('amount');await amount.press('Home');await settled();assert.equal((await recipe()).localAdjustments[0].params.amount,0);
    for(let i=0;i<27;i++)await amount.press('ArrowRight');await settled();savedRecipe=await recipe();
    assert.equal(savedRecipe.localAdjustments[0].params.amount,.27);assert.deepEqual(savedRecipe.localAdjustments[0].mask,blush.mask);
    assert.equal((await read('/photos/'+photoId)).currentRevisionId,initialRevision);await screenshot('studio');return {savedRecipe};
  });
`;
const pixels=`
  await check('D06 Full PNG changes restricted to cheek envelope, including empty detail layers',async()=>{
    const checkPixels=spawnSync(python,['-B','-X','utf8','-c',
      'import sys,json,numpy as np;from PIL import Image;a,b=[np.asarray(Image.open(p).convert("RGBA")) for p in sys.argv[1:]];changed=np.any(a!=b,axis=2);y,x=np.where(changed);h,w=changed.shape;assert len(x)>0 and x.min()>.47*w and x.max()<.57*w and y.min()>.59*h and y.max()<.69*h;assert np.array_equal(a[:,:,3],b[:,:,3]);print(json.dumps(dict(count=len(x),box=list(map(int,[x.min(),y.min(),x.max(),y.max()])),dimensions=[w,h])))',path.join(root,baseline.file),path.join(root,edited.file)],{windowsHide:true,encoding:'utf8'});
    assert.equal(checkPixels.status,0,checkPixels.stderr);return JSON.parse(checkPixels.stdout);
  });
`;
const source=base.toString().replace('r75-first-use-','r82-portrait-details-').replace('R75 首用流程','R82 人像细节').replace('Automated replay of the supplied M2 summer-portrait card.','Manual portrait controls on a licensed photo, two modes.').replace(/  let filtered;[\s\S]*?(?=  await check\('M05)/,cases).replace('M01 Import','D01 Import').replace('M05 Final','D05 Final').replace('  assert.deepEqual(report.pageErrors,[]);',pixels+'  assert.deepEqual(report.pageErrors,[]);');
assert.ok(source.includes(cases)&&source.includes(pixels));
const temp=new URL(`.r82-portrait-${randomUUID()}.mjs`,import.meta.url);
fs.writeFileSync(temp,source,{flag:'wx'});
try{await import(temp.href)}finally{fs.unlinkSync(temp)}
