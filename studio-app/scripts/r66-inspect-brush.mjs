import assert from 'node:assert/strict';

export async function inspectBrush({page,expect,frame,recipe,screenshot,button}) {
  const picker=page.getByTestId('brush-inspection'), reading=page.getByTestId('brush-coverage');
  const layer=frame.getByTestId('brush-overlay');
  const before=await recipe();
  await expect(picker).toHaveValue('overlay');
  const sample=async(x,y)=>{
    const rect=await frame.boundingBox();
    await page.mouse.move(rect.x+x/640*rect.width,rect.y+y/480*rect.height);
    await expect(reading).toHaveText(/^覆盖 [0-9]+\.[0-9]%$/);
    return parseFloat((await reading.textContent()).split(' ')[1]);
  };
  const at=async(x,y)=>layer.evaluate(async(c,[x,y])=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    return Array.from(c.getContext('2d').getImageData(Math.floor(x*c.width/640),Math.floor(y*c.height/480),1,1).data);
  },[x,y]);
  const probes=[];
  for(const [x,y] of [[170,126],[209,122],[221,330],[422,170],[80,120]])probes.push({x,y,percent:await sample(x,y)});
  assert.equal(probes[0].percent,21);assert.ok(probes[1].percent>80);assert.equal(probes[2].percent,50);
  assert.equal(probes[3].percent,0);assert.equal(probes[4].percent,0);
  const colors={};
  for(const [mode,code] of [['matte',0],['on-white',255],['on-gray',128],['on-black',0]]){
    await picker.selectOption(mode);const outside=await at(420,160),inside=await at(170,126);
    assert.deepEqual(outside,[code,code,code,255]);assert.equal(inside[3],255);
    if(mode==='matte')assert.deepEqual(inside,[54,54,54,255]);
    colors[mode]={inside,outside};await sample(170,126);await screenshot('inspection-'+mode);
  }
  assert.ok(colors['on-white'].inside[0]>colors['on-gray'].inside[0] && colors['on-gray'].inside[0]>colors['on-black'].inside[0]);
  const visible=page.getByRole('checkbox',{name:'显示黑底检查',exact:true});
  await visible.uncheck();assert.deepEqual(await at(170,126),[0,0,0,0]);await visible.check();
  assert.deepEqual(await at(170,126),colors['on-black'].inside);assert.deepEqual(await recipe(),before);
  await button('撤销草稿操作').click();await expect.poll(async()=> (await recipe()).localAdjustments[0].mask.strokes.length).toBe(10);
  await picker.selectOption('matte');await button('重做草稿操作').click();await expect.poll(recipe).toEqual(before);
  const nav=page.getByRole('navigation',{name:'工作模式'});await nav.getByRole('button',{name:'轻松创作',exact:true}).click();
  await expect(page.locator('.creative-category-row')).toBeVisible();await expect(picker).toHaveCount(0);await expect(reading).toHaveCount(0);assert.deepEqual(await recipe(),before);
  await nav.getByRole('button',{name:'专业工作室',exact:true}).click();
  const panel=button('蒙版与图层');await expect(panel).toBeVisible();if(await panel.getAttribute('aria-expanded')!=='true')await panel.click();
  await button('定位并编辑蒙版').click();await expect(picker).toHaveValue('matte');await expect(frame).toBeVisible();
  assert.deepEqual(await at(170,126),colors.matte.inside);assert.deepEqual(await recipe(),before);
  return {probes,colors,draftPreserved:true,undoRedo:true,simpleMode:true,restoredView:true};
}
