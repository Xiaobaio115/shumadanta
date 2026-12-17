// Headless, offline smoke test. Intercept the download in memory, never save a ballot.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const base = new URL('../verification/r67-culling/',import.meta.url);
const evidence = JSON.parse(readFileSync(new URL('evidence.json',base)));
const temp = mkdtempSync(fileURLToPath(new URL('headless-',base)));
Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp});
const require=createRequire(new URL('../frontend/package.json',import.meta.url));
const {chromium}=require('@playwright/test');
let browser;
try {
  browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--disable-crash-reporter']});
  const page=await browser.newPage({offline:true,viewport:{width:1280,height:800}});
  const problems=[];
  page.on('pageerror',e=>problems.push(e.message));
  page.on('request',r=>{if(!r.url().startsWith(base.href))problems.push('external request')});
  page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{
    HTMLAnchorElement.prototype.click=async function(){window.simulated=JSON.parse(await window.lastBlob.text())};
    const native=URL.createObjectURL;
    URL.createObjectURL=blob=>{window.lastBlob=blob;return native(blob)};
  });
  await page.goto(new URL('reader/index.html',base).href);
  assert.equal(await page.locator('input:checked').count(),0);
  assert(await page.isDisabled('#save'));
  await page.click('#face');assert(await page.isVisible('#zoom'));await page.keyboard.press('Escape');
  await page.click('#find');assert.equal(await page.inputValue('#jump'),'A02');await page.click('#prev');
  const checkLayout=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  for(const [j,r] of evidence.rows.entries()){
    if(j===12)await page.setViewportSize({width:390,height:844});
    await checkLayout();
    assert.equal(await page.inputValue('#jump'),r.id);
    await page.waitForFunction(([w,h])=>{const c=document.querySelector('#scene');return c.width===w&&c.height===h},r.scene.size);
    const pics=await page.locator('main img').evaluateAll(async imgs=>Promise.all(imgs.map(async im=>{
      await im.decode();return [im.getAttribute('src'),im.naturalWidth,im.naturalHeight];
    })));
    assert.deepEqual(pics,[r.face,...r.eyes.map(e=>e.detail).filter(Boolean)].map(i=>[i.src,...i.size]));
    assert.deepEqual(await page.locator('article h2').allTextContents(),r.eyes.map(e=>e.position));
    assert.equal(await page.locator('input:checked').count(),0);
    await page.check('input[name=eye0][value=UNKNOWN]');
    assert(await page.isDisabled('#save'));
    await page.check('input[name=eye1][value=OPEN]');
    if(j===0)await page.locator('textarea').first().fill('模拟测试，不是人工结论');
    if(j+1<evidence.rows.length)await page.click('#next');
  }
  await page.selectOption('#jump','A01');
  assert(await page.isChecked('input[name=eye0][value=UNKNOWN]'));
  await page.check('input[name=eye0][value=CLOSED]');await page.click('#save');
  await page.waitForFunction(()=>window.simulated);
  const data=await page.evaluate(()=>window.simulated);
  assert.equal(data.pack,evidence.pack);assert.equal(data.entries.length,24);
  for(const [j,entry] of data.entries.entries()){
    assert.equal(entry.id,evidence.rows[j].id);assert.deepEqual(entry.eyes,[j?'UNKNOWN':'CLOSED','OPEN']);
  }
  assert.equal(data.entries[0].notes[0],'模拟测试，不是人工结论');
  assert.doesNotMatch(JSON.stringify(data),/file:|[a-z]:[\\/]|\.jpg|faceId|\.png|\.run|hint/i);
  await page.goto(new URL('compare.html',base).href);
  await checkLayout();assert.match(await page.textContent('#status'),/尚未/);
  const load=async obj=>page.setInputFiles('#file',{name:'simulation.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});
  await load(data);await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('48'));
  assert.match(await page.textContent('#eyes'),/模拟测试/);
  await page.click('#find');assert.notEqual(await page.inputValue('#jump'),'A01');
  for(const r of evidence.rows){
    await page.selectOption('#jump',r.id);await checkLayout();
    assert((await page.textContent('#source')).includes(r.file));
    for(const [i,e] of r.eyes.entries()){
      const panel=await page.locator('article').nth(i).textContent();assert(panel.includes(e.signal+' / '+e.hint));
    }
  }
  for(const edit of [d=>d.pack='wrong',d=>d.entries.pop(),d=>d.entries[1].id='A01',d=>d.entries[0].eyes[1]='',d=>d.entries[0].notes=null]){
    const bad=structuredClone(data);edit(bad);await load(bad);
    await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('未载入'));
    assert.match(await page.textContent('#eyes'),/未载入/);
  }
  assert.deepEqual(problems,[]);
  console.log('PASS',browser.version(),'24 targets, 48 empty slots, 2 viewports, in-memory round trip, 5 invalid forms rejected, zero external page requests.');
} finally {
  await browser?.close();
  if(temp.startsWith(fileURLToPath(base)+'headless-'))rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
