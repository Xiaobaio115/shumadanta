import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {root} from './environment.mjs';
const {chromium, expect}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:1366,height:900}});
 const errors=[],requests=[];
 page.on('pageerror',e=>errors.push(String(e)));
 page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
 await page.context().setOffline(true);
 await page.goto(pathToFileURL(path.resolve(root,process.argv[2] || '../outputs/人像轮廓补修-R79.html')).href);
 const pick=(key,value)=>page.locator(`[data-${key}="${value}"]`).click();
 await expect(page.locator('#after')).toHaveText('补修后 · 18 笔');
 await page.screenshot({path:path.join(root,'.run/r79-contour-desktop.png'),fullPage:true});
 const canvas=page.locator('canvas').last();
 const pixel=()=>canvas.evaluate(c=>[...c.getContext('2d').getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data]);
 await page.click('#preset');await expect(page.locator('#stats')).toContainText('222 → 0');
 await pick('z','4');await expect(page.locator('#stats')).toContainText('222 → 0');await page.click('#clear');
 let states=0;
 for(const [area,name,total] of [['temple','鬓角',45],['cheek','脸颊',222],['neck','颈侧',195],['head','全貌',0]]){
  await pick('area',area);await expect(page.locator('#guide')).toContainText(name);
  if(total){await page.click('#preset');await expect(page.locator('#stats')).toContainText(`${total} → 0`);await page.click('#clear');}
  else await expect(page.locator('#preset')).toBeHidden();
  for(const [ref,label] of [['auto','自动识别'],['source','原始照片'],['prior','补修前 · 15 笔']]){
   await page.selectOption('#ref',ref);await expect(page.locator('#before')).toHaveText(label);
   for(const mode of ['0','128','255','alpha','trace']){
    await pick('bg',mode);assert.equal((await pixel())[3],255);states++;
   }
  }
 }
 await pick('area','head');await expect(page.locator('#guide')).toContainText('全貌');
 for(const z of ['1','2','4']){await pick('z',z);await expect(page.locator('#size')).toContainText(`${+z*100}%`);}
 const bbox=await canvas.boundingBox();const x=Math.floor(bbox.x+bbox.width/2),y=Math.floor(bbox.y+bbox.height/2);
 await page.mouse.move(x,y);await expect(page.locator('#readout')).toContainText('→ 255');
 const coords=async()=>Number((await page.locator('#readout').innerText()).match(/X (\d+)/)[1]);
 const start=await coords();await page.mouse.down();await page.mouse.move(x+80,y,{steps:4});await page.mouse.up();await page.mouse.move(x,y);
 assert.equal(start-await coords(),20);await canvas.press('ArrowRight');await page.mouse.move(x,y+1);assert.equal(await coords(),start+12);
 const valid=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=60;const ctx=c.getContext('2d');ctx.fillStyle='rgba(0,0,0,.5)';ctx.fillRect(0,0,60,60);return c.toDataURL().split(',')[1];}),'base64');
 const upload=buffer=>page.setInputFiles('#file',{name:'check.png',mimeType:'image/png',buffer});
 await upload(valid);await expect(page.locator('#after')).toHaveText('check.png');await expect(page.locator('#left')).toBeHidden();
 await pick('z','1');await canvas.hover();await expect(page.locator('#readout')).toContainText('α 128');
 for(const [mode,color] of [['alpha',[128,128,128]],['trace',[255,133,48]],['255',[187,187,187]],['0',[0,0,0]],['128',[92,92,92]]]){
  await pick('bg',mode);assert.deepEqual((await pixel()).slice(0,3),color);
 }
 await page.click('#mark');await canvas.hover();const box=await canvas.boundingBox();
 const px=Math.floor(box.x+box.width/2),py=Math.floor(box.y+box.height/2);
 await page.mouse.move(px,py);await page.mouse.down();await page.mouse.move(px-9,py-14);await page.mouse.up();
 await expect(page.locator('#stats')).toContainText('10 × 15 px');await expect(page.locator('#stats')).toContainText('150');
 await page.click('#mark');await page.mouse.move(px,py);await page.mouse.down();await page.mouse.move(px+18,py+4);await page.keyboard.press('Escape');await page.mouse.up();await expect(page.locator('#stats')).toContainText('150');
 await page.click('#clear');await expect(page.locator('#clear')).toBeHidden();
 for(const offset of [0,16,20,37]){
  const invalid=Buffer.from(valid);invalid.writeUInt32BE(offset===37?0x6163544c:0xffffffff,offset);
  await upload(invalid);await expect(page.locator('#error')).toBeVisible();await expect(page.locator('#after')).toHaveText('check.png');
  await upload(valid);await expect(page.locator('#error')).toBeHidden();
 }
 const full=path.join(root,'.run/r79-contour-ui-d9e20915-6fa0-4ee4-8a09-c458cd497449/repaired.png');
 await page.setInputFiles('#file',full);await expect(page.locator('#size')).toContainText('4024 × 6024',{timeout:15000});
 await page.click('#mark');const bounds=await canvas.boundingBox();
 await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.mouse.down();
 await page.mouse.move(bounds.x+bounds.width/2+64,bounds.y+bounds.height/2+68);await page.mouse.up();
 const sizeInfo=await page.locator('#stats').innerText();const match=sizeInfo.match(/\((\d+), (\d+)\).*?(\d+) × (\d+) px.*?像素\s+([0-9,]+)/);
 assert.ok(match,sizeInfo);const [l,t,w,h,count]=match.slice(1).map(v=>Number(v.replaceAll(',','')));assert.ok(w>512 && h>512 && count>0);
 const expected=await page.evaluate(async ([l,t,w,h])=>{
  const target=document.createElement('canvas');target.width=w;target.height=h;const context=target.getContext('2d');
  context.drawImage(state.images[1],l,t,w,h,0,0,w,h);const data=context.getImageData(0,0,w,h).data;let n=0;
  for(let i=3;i<data.length;i+=4)if(data[i])n++;return n;
 },[l,t,w,h]);assert.equal(count,expected);
 await pick('area','head');await expect(page.locator('#left')).toBeVisible();await pick('bg','255');
 for(const width of [1440,1024,760,390,320]){
  await page.setViewportSize({width,height:800});await pick('z','fit');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`width ${width}`);
  if(width===390)await page.screenshot({path:path.join(root,'.run/r79-contour-narrow.png'),fullPage:true});
 }
 assert.deepEqual(requests,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'passed',browser:browser.version(),states,layouts:5,localPngModes:5,invalidFiles:4,dragAndKeys:true,boxCountsAndEscape:true,fullSizeBox:{l,t,w,h,count},requests,errors}));
}finally{await browser.close();}