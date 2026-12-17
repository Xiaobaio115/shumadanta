// Local UI regression only. Never fill or export any of the independent reader forms.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const {chromium,expect} = createRequire(new URL('../frontend/package.json',import.meta.url))('@playwright/test');
const root = fileURLToPath(new URL('../../',import.meta.url));
const entry = pathToFileURL(path.join(root,'阶段2-3验收.html')).href;
const packages = {
  first:'fbd800dbec12c74b832630c083f19dd4e39ae8f7d165813f0061afae82ae389d',
  blind:'b0250095bde27cdb09eaa20eb95b7fb3dcb923d28f60cfc0bac4daf2a010d82a'
};
const versions = {first:43,eyes:67,blind:43,r66:66,r67:67,r68:68,r70:70,r73:73,original:34,hair:61,object:46,
  clarity:61,detail:59,sr:67,keyboard:43,usage:69,guide:61,matrix:59};
function localFile(url) {
  assert.equal(new URL(url).protocol,'file:');
  const file = fs.realpathSync(fileURLToPath(url));
  const rel = path.relative(root,file);
  assert.ok(!path.isAbsolute(rel) && !rel.startsWith('..'));
  const stat = fs.statSync(file);
  assert.ok(stat.isFile() && stat.size > 0,rel);
  return rel.split(path.sep).join('/');
}
async function inspectLinks(page) {
  const links = await page.locator('a:not(.skip)').evaluateAll(els => els.map(a => ({
    id:a.dataset.source, title:a.textContent, href:a.href, host:!!a.closest('#hostLinks'),
    section:a.closest('#work>div')?.querySelector('fieldset')?.id,
    isolated:a.target === '_blank' && a.relList.contains('noopener') && a.relList.contains('noreferrer'),
    download:a.download
  })));
  const paths = new Map();
  for(const {id,title,href,host,section,isolated,download} of links) {
    assert.ok(title.startsWith(`R${versions[id]} · `),id);
    assert.equal(host,['usage','guide','matrix'].includes(id));
    const file = localFile(href);
    if(paths.has(id)) assert.equal(file,paths.get(id));
    paths.set(id,file);
    if(section === 'item-eyeA') assert.ok(['eyes','blind'].includes(id));
    if(id === 'eyes') assert.equal(file,'studio-app/verification/r67-culling/reader/index.html');
    else assert.doesNotMatch(file,/culling|compare\.html|credits/i);
    if(packages[id]) assert.equal(download,path.basename(file));
    else assert.ok(isolated);
  }
  assert.deepEqual([...paths.keys()].sort(),Object.keys(versions).sort());
  assert.equal(await page.locator('#hostLinks').evaluate(el => el.open),false);
  assert.doesNotMatch(await page.content(),/file:\/\/\/|[a-z]:\\|compare\.html|A0[1-8]-\d|B\d\d-\d/i);
  console.log(`PASS ${links.length} links, ${paths.size} local sources with version labels`);
}
async function inspectReader(tab,key) {
  await tab.waitForLoadState('load');
  if(key === 'eyes') {
    assert.equal(await tab.evaluate(() => reference === null),true);
    await expect(tab.locator('#jump option')).toHaveCount(24);
    assert.equal(await tab.evaluate(() => slides.flatMap(s=>s.details).filter(Boolean).length),45);
    for(let i=0;i<24;i++) {
      await tab.locator('#jump').selectOption({index:i});
      await tab.waitForFunction(n => {
        const images = [...document.querySelectorAll('#face,#eyes img')];
        const sources = [slides[n].face,...slides[n].details.filter(Boolean)];
        return images.length === sources.length && images.every((img,j) => img.complete && img.naturalWidth > 0 &&
          img.getAttribute('src') === sources[j]);
      },i);
      await expect(tab.locator('#eyes article')).toHaveCount(2);
      await expect(tab.locator('#eyes .detail')).toHaveCount(2);
      await tab.evaluate(async n => {
        const scene = new Image(); scene.src = slides[n].scene; await scene.decode();
      },i);
      await expect(tab.locator('#error')).toBeEmpty();
      await expect(tab.locator('#save')).toBeDisabled();
      assert.equal(await tab.locator('input:checked').count(),0);
    }
    console.log('PASS R67 blind reader, 24 faces / 48 eyes, no reference or answers');
    return;
  }
  const count = {r66:18,r67:5,r68:6,r70:6,r73:10}[key];
  await expect(tab.locator('#topic option')).toHaveCount(count);
  let images = 0;
  for(let i=0;i<count;i++) {
    await tab.locator('#topic').selectOption(String(i));
    await expect(tab.locator('#verdict')).toBeEnabled({timeout:15000});
    await expect(tab.locator('#verdict')).toHaveValue('未测');
    await expect(tab.locator('#error')).toBeEmpty();
    const widths = await tab.locator('#strip img').evaluateAll(els => els.map(el => el.naturalWidth));
    // R66 includes single-file composite comparisons as well as separate image pairs/triples.
    const expected = key === 'r66' ? [1,1,1,3,3,2,2,2,2,1,1,1,1,1,1,1,1,1][i] : 2;
    assert.ok(widths.length === expected && widths.every(w => w > 0),`${key} group ${i+1}`);
    if (key==='r70'||key==='r73') {
      const current = key==='r73';
      const manifest=JSON.parse(fs.readFileSync(path.join(root,current?'studio-app/verification/R73-CHECKS.json':'studio-app/verification/R70-EVIDENCE.json')));
      const receipt=manifest.receipts[current?['skin','skin','creative','creative','sr','sr','reverse','hair','fine','glass'][i]:['skin','creative','detail'][Math.floor(i/2)]];
      const bytes=fs.readFileSync(path.join(root,'studio-app',receipt.file));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),receipt.sha256);
      const report=JSON.parse(bytes);
      assert.equal(await tab.evaluate(()=>jar),report.build.jarSha256??report.build.sha256);
      assert.equal(localFile(await tab.locator('#source a').evaluate(a=>a.href)),'studio-app/'+receipt.file);
      assert.deepEqual(widths, Array(2).fill((current?[256,713,92,3088,256,2048,3088,1800,1800,2048]:[256,713,92,3088,256,1552])[i]));
      if (current) {
        for(const src of await tab.locator('#strip img').evaluateAll(els=>els.map(im=>im.src))) {
          const relative = localFile(src).slice('studio-app/'.length);
          assert.ok(relative.startsWith(report.runDir+'/'));
          assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,'studio-app',relative))).digest('hex'),manifest.images[relative]);
        }
      }
      const buttons=tab.locator('#variants button');
      for (const [idx,n] of [[1,1],[2,1],[0,2]]) {
        await buttons.nth(idx).press('Enter');
        await expect(tab.locator('#strip img')).toHaveCount(n);
        await expect(buttons.nth(idx)).toBeFocused();
        await expect(buttons.nth(idx)).toHaveAttribute('aria-pressed','true');
      }
      await tab.locator('#scale').selectOption('1');
      assert.equal(await tab.locator('#strip img').first().evaluate(im=>Math.round(im.width*devicePixelRatio)),widths[0]);
      await tab.locator('#scale').selectOption('0');
    }
    images += widths.length;
    localFile(await tab.locator('#source a').evaluate(a => a.href));
  }
  console.log(`PASS ${key} ${count} groups, ${images} decoded images and source links`);
}
async function inspectMaterials(page,go) {
  for(const [i,key] of [[1,'first'],[2,'blind'],[2,'eyes'],[3,'r66'],[3,'r67'],[3,'r70'],[3,'r73'],[5,'r68']]) {
    await go(i);
    const link = page.locator(`a[data-source="${key}"]:visible`);
    if(packages[key]) {
      const [download] = await Promise.all([page.waitForEvent('download'),link.press('Enter')]);
      assert.equal(createHash('sha256').update(fs.readFileSync(await download.path())).digest('hex'),packages[key]);
      await download.delete();
      console.log(`PASS ${key} ZIP download and SHA-256`);
    } else {
      const [tab] = await Promise.all([page.waitForEvent('popup'),link.press('Enter')]);
      try { await inspectReader(tab,key); } finally { await tab.close(); }
    }
  }
}
async function readExport(page) {
  const [download] = await Promise.all([page.waitForEvent('download'),page.locator('#save').press('Enter')]);
  const text = fs.readFileSync(await download.path(),'utf8');
  await download.delete();
  assert.doesNotMatch(text,/file:\/\/\/|[a-z]:\\/i);
  return JSON.parse(text);
}
function loadFile(page,data) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  return page.locator('#file').setInputFiles({name:'AUTOMATION-ONLY.json',mimeType:'application/json',buffer});
}
async function checkForm(page,go) {
  const el = id => page.locator('#'+id);
  await go(0);
  const blank = await readExport(page);
  assert.equal(blank.schema,'r70-review-notes/1');
  assert.match(blank.scope,/未经签收/);
  assert.deepEqual(blank.profile,{reviewer:'',date:'',involved:'',experience:'',version:'',jar:'',receipt:''});
  assert.equal(blank.firstUse.length,6);
  assert.ok(blank.firstUse.every(row => row.outcome === '未测' && !row.notes));
  assert.equal(new Set(blank.items.map(row=>row.id)).size,25);
  assert.ok(blank.items.every(row => row.status === '未测' && !row.notes && !row.evidence && row.task));
  await expect(el('count')).toHaveText('已评 0 / 25');
  const synthetic = {reviewer:'AUTOMATION ONLY',date:'2000-01-01',experience:'隔离测试',version:'TEST',jar:'a'.repeat(64),receipt:'TEST ONLY'};
  for(const [key,value] of Object.entries(synthetic)) await el(key).fill(value);
  await el('involved').selectOption('参与过');
  await page.locator('[data-go="1"]').press('Enter');
  await expect(el('heading')).toBeFocused();
  await el('step0').press('ArrowDown'); await el('step0').press('ArrowDown');
  await expect(el('step0')).toHaveValue('提示后完成');
  await el('detail0').fill('AUTOMATION ONLY');
  const note = '仅为测试\n<img id="inert"> & 文字';
  await el('notes-first').fill(note);
  await el('evidence-first').fill('test/示例');
  await expect(el('count')).toHaveText('已评 0 / 25');
  await page.locator('#item-first input:checked').press('ArrowRight');
  await el('next').press('Enter'); await expect(el('jump')).toHaveValue('2');
  await el('back').press('Enter'); await expect(el('jump')).toHaveValue('1');
  await go(4);
  await page.locator('#item-glass input:checked').press('ArrowLeft');
  await expect(el('count')).toHaveText('已评 2 / 25');
  await expect(el('memory')).toContainText('未导出');
  const data = await readExport(page);
  assert.deepEqual(data.profile,{...synthetic,involved:'参与过'});
  assert.equal(data.firstUse[0].outcome,'提示后完成');
  assert.equal(data.firstUse[0].notes,'AUTOMATION ONLY');
  assert.equal(data.items[0].notes,note);
  assert.equal(data.items[0].evidence,'test/示例');
  assert.deepEqual(data.items.filter(it=>it.status!=='未测').map(it=>[it.id,it.status]),[['first','通过'],['glass','不通过']]);
  await page.reload();
  assert.deepEqual(await readExport(page),blank);
  await el('reviewer').fill('保留原值');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),el('load').press('Enter')]);
  await picker.setFiles({name:'AUTOMATION-ONLY.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await expect(el('cancel')).toBeFocused();
  await page.keyboard.press('Escape'); await expect(el('load')).toBeFocused();
  await expect(el('reviewer')).toHaveValue('保留原值');
  await loadFile(page,data); await expect(el('cancel')).toBeFocused();
  await page.keyboard.press('Tab'); await expect(el('confirm')).toBeFocused();
  await page.keyboard.press('Enter'); await expect(el('load')).toBeFocused();
  await expect(el('count')).toHaveText('已评 2 / 25');
  await expect(el('inert')).toHaveCount(0);
  assert.deepEqual(await readExport(page),data);
  const invalid = [Buffer.from('{'),Buffer.alloc(1024*1024+1),{...data,schema:'other'}, {...data,signed:true},
    {...data,items:data.items.slice(1)}, {...data,items:[data.items[1],...data.items.slice(1)]},
    {...data,profile:{...data.profile,date:'invalid'}}, {...data,firstUse:[]},
    ...[{status:'签收'},{task:'改动'},{notes:'A'.repeat(3001)}].map(change => ({...data,items:[{...data.items[0],...change},...data.items.slice(1)]}))];
  for(const bad of invalid) {
    await el('message').evaluate(el => el.textContent='');
    await loadFile(page,bad);
    await expect(el('message')).toContainText('无法载入');
    await expect(el('replace')).toBeHidden();
  }
  assert.deepEqual(await readExport(page),data);
  console.log(`PASS blank form, 25 items + six steps, JSON round trip, Escape, ${invalid.length} invalid imports rejected`);
}
async function checkLayout(page,go) {
  const fit = async () => assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  await expect(page.locator('#jump option')).toHaveCount(8);
  await page.keyboard.press('Tab'); await expect(page.locator('.skip')).toBeFocused();
  await page.keyboard.press('Enter'); await expect(page.locator('#heading')).toBeFocused();
  for(let i=0;i<8;i++) {
    await go(i); await fit();
    if(i===6) {
      await page.locator('summary').press('Space');
      await expect(page.locator('#hostLinks a').first()).toBeVisible();
    }
  }
  await page.locator('#next').press('Enter');
  await expect(page.locator('#jump')).toHaveValue('0');
  assert.equal(await page.locator('#hostLinks').evaluate(el=>el.open),false);
  await page.setViewportSize({width:375,height:780});
  await fit();
  for(let i=1;i<8;i++) {
    await page.locator('#jump').press('ArrowDown');
    await expect(page.locator('#jump')).toHaveValue(String(i));
    await expect(page.locator('#heading')).toBeFocused(); await fit();
  }
  await page.setViewportSize({width:1366,height:820});
  console.log('PASS 8 panels, desktop + narrow layout, keyboard navigation and host disclosure');
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'r73-review-'));
let browser;
try {
  browser = await chromium.launch({channel:'msedge',headless:true, downloadsPath:temp,env:{...process.env,TMP:temp,TEMP:temp}});
  const context = await browser.newContext({viewport:{width:1366,height:820},offline:true,acceptDownloads:true,serviceWorkers:'block'});
  context.setDefaultTimeout(10000);
  const errors = [];
  context.on('page',p => p.on('pageerror',err => errors.push(err.message)));
  context.on('request',r => {if(!/^(file|blob|data):/.test(r.url())) errors.push('external request')});
  const page = await context.newPage();
  await page.goto(entry);
  const go = async i => {
    await page.locator(`button[data-section="${i}"]`).press('Enter');
    await expect(page.locator('#heading')).toBeFocused();
    await expect(page.locator('#jump')).toHaveValue(String(i));
  };
  await inspectLinks(page);
  await checkLayout(page,go);
  await checkForm(page,go);
  await page.reload();
  await inspectMaterials(page,go);
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('PASS offline headless Edge, no page errors or external requests. No review retained.');
} finally {
  try { await browser?.close(); }
  finally { fs.rmSync(temp,{recursive:true,force:true,maxRetries:4}); }
}
