import {createRequire} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(path.join(root,'frontend/package.json'));
const {chromium,expect}=require('@playwright/test');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1366,height:820}}); const errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(!/^(file|blob):/.test(r.url())) errors.push(r.url())});
 await page.goto(pathToFileURL(path.join(root,'verification/R66-REVIEW.html')).href);
 const loc=id=>page.locator('#'+id), count=await page.locator('#topic option').count(); assert.equal(count,18);
 await loc('save').click();await expect(loc('message')).toContainText('还没有记录');
 for(let i=0;i<count;i++){
   await loc('topic').selectOption(String(i));await expect(loc('verdict')).toBeEnabled();await expect(loc('error')).toBeEmpty();
   await expect(page.locator('figure')).toHaveCount(i<3||i>=9?1:i<5?3:2);
   assert.ok(fs.existsSync(fileURLToPath(await page.locator('#source a').evaluate(el=>el.href))));
   await loc('scale').selectOption('1');assert.equal(await page.locator('img').evaluateAll(els=>els.every(e=>e.naturalWidth>0&&e.width===e.naturalWidth)),true);
   if(i===3){await page.getByRole('button',{name:'保护细节',exact:true}).click();await expect(page.locator('figure')).toHaveCount(1);await expect(page.locator('img')).toHaveAttribute('src',/studio-protected-export/);await loc('verdict').selectOption({label:'无法判断'});await loc('notes').fill('AUTOMATION ONLY');}
   await loc('scale').selectOption('0');
 }
 await loc('next').click();await expect(loc('topic')).toHaveValue('0');await loc('prev').click();await expect(loc('topic')).toHaveValue('17');
 await loc('topic').selectOption('3');await expect(loc('notes')).toHaveValue('AUTOMATION ONLY');await expect(loc('verdict')).toHaveValue('无法判断');
 await page.setViewportSize({width:390,height:780});await expect(loc('verdict')).toBeEnabled();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 const [download]=await Promise.all([page.waitForEvent('download'),loc('save').click()]);const result=JSON.parse(fs.readFileSync(await download.path(),'utf8'));await download.delete();
 assert.equal(result.items.filter(x=>x.verdict!=='未测').length,1);assert.equal(result.items[3].notes,'AUTOMATION ONLY');assert.deepEqual(errors,[]);
 assert.equal(result.items.length,18);assert.equal(result.items.filter(it=>it.webJar).length,8);
 for (const [i,it] of result.items.entries()) {
   assert.ok(it.seen);assert.equal(it.webJar,i<5||i>=13&&i<16?result.webJarForR66Only:null);
   if (it.webJar) assert.ok(fs.readFileSync(path.join(root,'verification',i>=13?'r66-glass/results.json':it.report),'utf8').includes(it.webJar));
 }
 console.log('PASS 18 local groups, native width, switching, records, JSON, narrow window, no external requests. No review retained.');
}finally{await browser.close()}
