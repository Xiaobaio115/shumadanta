import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const {chromium,expect}=createRequire(path.resolve('frontend/package.json'))('@playwright/test');
const browser=await chromium.launch({channel:'msedge',headless:true});
const errors=[];
try{
 const page=await browser.newPage({offline:true,viewport:{width:1366,height:768}});
 page.on('pageerror',e=>errors.push(e.message));page.on('requestfailed',r=>errors.push(r.url()));
 const open=async p=>page.goto(pathToFileURL(path.resolve(p)).href);
 const snapshot=async()=>{
 const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#save').click()]);
 return JSON.parse(fs.readFileSync(await file.path()));};
 const load=async data=>page.locator('#file').setInputFiles({name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
 const legacy='.run/pre75-review.html';let fixture;
 if(fs.existsSync(legacy)){
  await open(legacy);await page.fill('#reviewer','TEST-ONLY');await page.fill('#version','R73');
  fixture=await snapshot();
 }
 await open('../阶段2-3验收.html');
 if(fixture){
  await load(fixture);await page.click('#confirm');await expect(page.locator('#reviewer')).toHaveValue('TEST-ONLY');
  const modern=await snapshot();assert.equal(fixture.schema,modern.schema);assert.deepEqual(fixture.profile,modern.profile);
  assert.deepEqual(fixture.items.filter((x,i)=>x.task!==modern.items[i].task).map(x=>x.id),['hair','loupe']);
  await load(modern);await page.click('#confirm');assert.deepEqual(await snapshot(),modern);
  modern.items.find(x=>x.id==='hair').task+='?';await load(modern);await expect(page.locator('#message')).toContainText('无法载入');
  await expect(page.locator('#reviewer')).toHaveValue('TEST-ONLY');console.log('legacy import, round trip and invalid description rejection passed');
 }
 const links=async()=>{
 const urls=await page.locator('a[href],img[src]').evaluateAll(els=>els.map(a=>a.href||a.src));
 for(const url of urls){if(!url.startsWith('file:')) continue;const u=new URL(url),f=fileURLToPath(u);assert.ok(fs.existsSync(f),f);
 if(u.hash)assert.ok(fs.readFileSync(f,'utf8').includes(`id="${u.hash.slice(1)}"`),url);}
 return urls.length;};
 const n=await links();
 for(let i=1;i<=7;i++){
 await page.click('#next');const active=page.locator('[data-source]:visible');
 if(i<=2)assert.deepEqual(await active.evaluateAll(els=>els.map(a=>a.dataset.source)),i===1?['first']:['eyes','blind']);
 if(i>=3&&i<=5)await expect(page.locator('a[data-source=r75]:visible')).toHaveCount(1);
 }
 await open('verification/R75-REVIEW.html');const m=await links();
 for(const width of [1366,375]){
  await page.setViewportSize({width,height:800});
  for(const bg of [128,0,255]){
    await page.click(`[data-bg="${bg}"]`);await page.locator('img').evaluateAll(els=>Promise.all(els.map(el=>el.decode())));
    assert.deepEqual(await page.locator('img').evaluateAll(els=>els.map(el=>el.naturalWidth)),[1304,636,1215]);
    assert.ok(await page.locator('.strip img').evaluateAll((els,v)=>els.every(e=>e.src.endsWith('-'+v+'.png')),bg));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
 }
 assert.deepEqual(errors,[]);console.log({status:'passed',links:n+m,errors});
}finally{await browser.close()}
