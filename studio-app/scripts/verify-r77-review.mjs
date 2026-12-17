// Offline only. No independent responses are created or rated.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..');
const {chromium,expect}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const file=p=>path.resolve(root,p);
const hash=p=>createHash('sha256').update(fs.readFileSync(file(p))).digest('hex');
const pointer=JSON.parse(fs.readFileSync(file('releases/current-web-build.json')));
assert.equal(hash(pointer.jar),pointer.sha256);
const evidence=JSON.parse(fs.readFileSync(file('verification/R77-EVIDENCE.json')));
const brush=JSON.parse(fs.readFileSync(file(evidence.receipts.brush.file)));
assert.equal(hash(evidence.receipts.brush.file),evidence.receipts.brush.sha256);
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
  const page=await browser.newPage({offline:true,viewport:{width:1366,height:768}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('requestfailed',r=>errors.push(r.url()));
  const open=p=>page.goto(pathToFileURL(file(p)).href);
  const el=id=>page.locator('#'+id);
  await open('../阶段2-3验收.html');
  const load=async data=>el('buildFile').setInputFiles({name:'current-web-build.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  const initial=await el('memory').textContent();
  await load(pointer);
  await expect(el('applyBuild')).toBeFocused();await el('dismissBuild').click();
  await expect(el('version')).toHaveValue('');await expect(el('memory')).toHaveText(initial);
  await el('version').fill('TEST-ONLY');
  for(const invalid of [{...pointer,sha256:'0'.repeat(64)},{...pointer,sourceReceipt:'wrong'},{...pointer,jar:'broken'},{}]){
    await load(invalid);await expect(el('message')).toContainText('无法读取');await expect(el('buildPreview')).toBeHidden();
    await expect(el('version')).toHaveValue('TEST-ONLY');
  }
  await load(pointer);await expect(el('buildSummary')).toContainText(pointer.sha256);
  await expect(el('version')).toHaveValue('TEST-ONLY');await el('applyBuild').press('Enter');
  await expect(el('version')).toHaveValue('R'+pointer.jar.split('/')[1].slice(1,-4));
  await expect(el('receipt')).toHaveValue(pointer.sourceReceipt);await expect(el('jar')).toHaveValue(pointer.sha256);
  await expect(el('memory')).toHaveText('有未导出的修改');
  const [download]=await Promise.all([page.waitForEvent('download'),el('save').click()]);
  const snapshot=JSON.parse(fs.readFileSync(await download.path()));
  assert.equal(snapshot.profile.jar,pointer.sha256);assert.ok(snapshot.items.every(row=>row.status==='未测'));
  assert.ok(snapshot.firstUse.every(row=>row.outcome==='未测'));
  await expect(page.locator('a[data-source="r77"]')).toHaveCount(1);
  await open('verification/R77-REVIEW.html');
  for(const [width,height] of [[1366,768],[1024,768],[390,844]]) {
    await page.setViewportSize({width,height});await el('reset').click();await expect(el('failure')).toBeHidden();
    assert.ok(await page.evaluate(()=>[...document.images].every(i=>i.naturalWidth===2000)&&document.documentElement.scrollWidth<=innerWidth));
    const r=await el('photo').boundingBox();await page.mouse.move(r.x+r.width*.44,r.y+50);await page.mouse.down();
    await page.mouse.move(r.x+r.width*.78,r.y+30,{steps:5});await page.mouse.up();await expect(el('cut')).toHaveValue('78');
    await el('cut').press('ArrowLeft');await expect(el('cut')).toHaveValue('77');await el('toggle').click();await el('locate').click();
    await expect(el('mark')).toBeVisible();await expect(el('cut')).toHaveValue('50');
  }
  const {baseline,edited}=brush.checks[3].result;
  for(const [id,entry] of [['source',baseline],['edited',edited]]){
    assert.equal(await el(id).getAttribute('href'),pathToFileURL(file(entry.file)).href);assert.equal(hash(entry.file),entry.sha256);
  }
  await page.locator('header a').click();await expect(el('readBuild')).toBeVisible();assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'passed',windows:3,invalidFiles:4,independentRatings:0,errors}));
}finally{await browser.close()}