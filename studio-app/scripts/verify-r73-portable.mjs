import {createRequire} from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const {chromium}=createRequire(new URL('../frontend/package.json',import.meta.url))('@playwright/test');
const root=pathToFileURL(path.resolve(process.argv[2])+path.sep).href;
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
  const ctx=await browser.newContext({offline:true}), page=await ctx.newPage(),errors=[],sources=new Set();
  page.on('pageerror',e=>errors.push(String(e)));page.on('request',r=>{if(!r.url().startsWith(root))errors.push(r.url())});
  await page.goto(root+'index.html');assert.equal(await page.locator('#topic option').count(),16);
  for(let i=0;i<16;i++) {
    await page.locator('#topic').selectOption(String(i));
    await page.waitForFunction(i=>document.querySelector('#strip').querySelectorAll('img').length===(i<10?2:1)&&!document.querySelector('#notes').disabled,i,{timeout:5000});
    assert.equal(await page.locator('#verdict').inputValue(),'未测');assert.equal(await page.locator('#notes').inputValue(),'');
    for(const src of await page.locator('#strip img').evaluateAll(imgs=>imgs.map(img=>img.naturalWidth&&img.src))){assert.ok(src.startsWith(root+'images/'));sources.add(src)}
    assert.equal(await page.locator('#source a').getAttribute('href'),'credits.txt');
  }
  assert.equal(sources.size,26);await page.locator('#save').click();assert.match(await page.locator('#message').textContent(),/还没有记录/);
  await page.locator('#notes').fill('TEMPORARY TEST ONLY');const pending=page.waitForEvent('download');await page.locator('#save').click();const dl=await pending;
  const data=JSON.parse(fs.readFileSync(await dl.path(),'utf8'));assert.equal(data.items.length,16);assert.ok(data.items.every(i=>i.verdict==='未测'));assert.equal(data.items.at(-1).notes,'TEMPORARY TEST ONLY');assert.doesNotMatch(JSON.stringify(data),/file:|\.run\/|[a-z]:\\/i);await dl.delete();await ctx.close();assert.deepEqual(errors,[]);
  console.log('PASS 16 groups, 26 decoded images, offline, empty form, temporary export discarded');
} finally {await browser.close()}
