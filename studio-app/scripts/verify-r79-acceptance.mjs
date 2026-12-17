// Synthetic form interactions only. No reader submissions or user data are saved.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
const {chromium,expect}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const resolve=name=>path.resolve(root,name);
const json=name=>JSON.parse(fs.readFileSync(resolve(name)));
const hash=name=>createHash('sha256').update(fs.readFileSync(resolve(name))).digest('hex');
const evidence=json('verification/R79-EVIDENCE.json');
const pointer=json('releases/current-web-build.json');
assert.equal(pointer.sourceReceipt,evidence.report.file);
assert.equal(hash(pointer.sourceReceipt),evidence.report.sha256);
assert.equal(hash(pointer.jar),pointer.sha256);
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
  const sizes=[[1366,768],[1024,768],[768,1024],[390,844],[320,640]];
  const context=await browser.newContext({offline:true,viewport:{width:1366,height:768}});
  const errors=[];
  context.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
  context.on('requestfailed',r=>errors.push(r.url()));
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  const page=await context.newPage();
  const entry='../阶段2-3验收.html';
  await page.goto(pathToFileURL(resolve(entry)).href);
  const el=id=>page.locator('#'+id);
  const go=i=>page.locator(`button[data-section="${i}"]`).click();
  const upload=(id,obj)=>el(id).setInputFiles({name:'test-only.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});
  const save=async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),el('save').click()]);
    const obj=JSON.parse(fs.readFileSync(await download.path()));
    await download.delete(); return obj;
  };
  const jump=async id=>{await el('firstJump').press('Enter');await expect(el(id)).toBeFocused()};
  const pass=page.locator('input[name="first"][value="通过"]');
  const clean=await save();
  assert.equal(clean.schema,'r70-review-notes/1');
  assert.ok(clean.items.every(i=>i.status==='未测'&&!i.notes&&!i.evidence));
  assert.ok(clean.firstUse.length===6&&clean.firstUse.every(i=>i.outcome==='未测'&&!i.notes));
  const links=await page.locator('a:not(.skip)').evaluateAll(list=>list.map(a=>a.href));
  for(const url of links)assert.ok(fs.statSync(fileURLToPath(url)).size>0,url);
  await upload('buildFile',pointer);await expect(el('applyBuild')).toBeFocused();await el('dismissBuild').click();
  await expect(el('version')).toHaveValue('');await expect(el('readBuild')).toBeFocused();
  await upload('buildFile',pointer);await el('applyBuild').press('Enter');
  await expect(el('version')).toHaveValue('R79');await expect(el('jar')).toHaveValue(pointer.sha256);
  await expect(el('receipt')).toHaveValue(pointer.sourceReceipt);
  await upload('buildFile',{...pointer,sourceReceipt:evidence.inherited.receipt.file});
  await expect(el('message')).toContainText('无法读取');await expect(el('receipt')).toHaveValue(pointer.sourceReceipt);
  await go(1);await expect(el('firstSummary')).toContainText('已记录 0 / 6 步');await jump('step0');
  await pass.check();await expect(el('firstSummary')).toContainText('仍有未测步骤');await jump('involved');
  await el('involved').selectOption('参与过');await go(1);await jump('involved');
  await el('involved').selectOption('未参与');await go(1);await jump('step0');
  await el('step0').selectOption('提示后完成');await expect(el('firstSummary')).toContainText('与独立完成的记录不一致');
  await jump('step0');await expect(pass).toBeChecked();
  await page.locator('input[name="first"][value="不通过"]').check();
  await el('detail0').fill('  ');await jump('detail0');
  await el('detail0').fill('TEST ONLY <b>指路原话</b>');await jump('step1');
  for(let i=1;i<6;i++)await el('step'+i).selectOption('独立完成');
  await expect(el('firstSummary')).toContainText('已记录 6 / 6 步，独立完成 5 步');await expect(el('firstJump')).toBeHidden();
  await el('step5').selectOption('未完成');await jump('detail5');await el('step5').selectOption('独立完成');
  const draft=await save();assert.equal(draft.items.find(i=>i.id==='first').status,'不通过');
  await el('detail0').fill('keep me');await upload('file',draft);await el('cancel').click();
  await expect(el('detail0')).toHaveValue('keep me');await expect(el('load')).toBeFocused();
  for(const bad of [pointer,{...draft,firstUse:draft.firstUse.slice(1)},{...draft,items:[draft.items[0],...draft.items.slice(0,-1)]}]){
    await upload('file',bad);await expect(el('message')).toContainText('无法载入');await expect(el('detail0')).toHaveValue('keep me');
    await expect(el('replace')).toBeHidden();
  }
  const old=structuredClone(draft);
  for(const row of old.items){
    if(row.id==='hair')row.task=row.task.replace(/^先检查 R75 八笔修边。/,'');
    if(row.id==='loupe')row.task=row.task.replace(/^R75 /,'R73 ');
  }
  assert.notDeepEqual(old,draft);
  for(const record of [old,draft]){
    await upload('file',record);await el('confirm').click();await expect(el('version')).toHaveValue('R79');
    await go(1);await expect(el('detail0')).toHaveValue(draft.firstUse[0].notes);
    await expect(el('firstSummary')).toContainText('独立完成 5 步');assert.deepEqual(await save(),draft);
  }
  await go(0);
  await upload('buildFile',evidence.inherited.pointer);await expect(el('applyBuild')).toBeFocused();await el('dismissBuild').click();assert.deepEqual(await save(),draft);
  const started=structuredClone(draft);Object.assign(started.profile,{version:'R78',jar:evidence.inherited.pointer.sha256,receipt:evidence.inherited.pointer.sourceReceipt});
  await upload('file',started);await el('confirm').click();assert.deepEqual(await save(),started);
  await go(0);await upload('buildFile',pointer);await el('applyBuild').click();assert.deepEqual(await save(),draft);
  await go(5);
  const sr=page.locator('a[data-source="r78"]');await expect(sr).toHaveCount(1);
  const [review]=await Promise.all([context.waitForEvent('page'),sr.click()]);
  await expect(review.locator('h1')).toContainText('2× 超分局部核查');await expect(review.locator('#areas button')).toHaveCount(6);await review.close();
  const sections=await page.locator('button[data-section]').count();
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    for(let i=0;i<sections;i++){
      if(await el('jump').isVisible())await el('jump').selectOption(String(i));else await go(i);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow ${width} section ${i}`);
    }
  }
  assert.deepEqual(await save(),draft);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'passed',browser:browser.version(),pageSha256:hash(entry),sizes,sections,layouts:sizes.length*sections,links:links.length,roundTrips:3,versionChangePreservesNotes:true,independentRatings:0,errors}));
}finally{await browser.close()}
