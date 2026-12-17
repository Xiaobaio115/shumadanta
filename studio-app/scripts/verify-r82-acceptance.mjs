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
const evidence=json('verification/R82-EVIDENCE.json');
const backup=json(evidence.inherited.backup.file);
assert.equal(hash(evidence.inherited.backup.file),evidence.inherited.backup.sha256);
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
    const version=obj.profile.version;
    if(version)assert.ok(download.suggestedFilename().endsWith('-'+version+'.json'));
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
  await upload('buildFile',pointer);await expect(el('applyBuild')).toBeFocused();await el('applyBuild').press('Enter');
  await expect(el('version')).toHaveValue('R82');await expect(el('jar')).toHaveValue(pointer.sha256);
  await expect(el('receipt')).toHaveValue(pointer.sourceReceipt);
  await upload('buildFile',{...pointer,sourceReceipt:evidence.inherited.report.file});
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
    await upload('file',record);await el('confirm').click();await expect(el('version')).toHaveValue('R82');
    await go(1);await expect(el('detail0')).toHaveValue(draft.firstUse[0].notes);
    await expect(el('firstSummary')).toContainText('独立完成 5 步');assert.deepEqual(await save(),draft);
  }
  await go(0);
  await upload('buildFile',pointer);await expect(el('applyBuild')).toBeEnabled();await el('dismissBuild').click();
  await upload('buildFile',backup);await expect(el('correctBuild')).toBeFocused();await expect(el('applyBuild')).toBeDisabled();await el('dismissBuild').click();assert.deepEqual(await save(),draft);
  const started=structuredClone(draft);Object.assign(started.profile,{version:'R81',jar:backup.sha256,receipt:backup.sourceReceipt});
  await upload('file',started);await el('confirm').click();assert.deepEqual(await save(),started);
  await go(0);await upload('buildFile',pointer);await expect(el('applyBuild')).toBeDisabled();
  await expect(el('versionWarning')).toBeVisible();await expect(el('correctBuild')).not.toBeChecked();
  await el('correctBuild').press('Space');await expect(el('applyBuild')).toBeEnabled();
  await el('dismissBuild').click();assert.deepEqual(await save(),started);
  await upload('buildFile',pointer);await expect(el('correctBuild')).not.toBeChecked();
  await el('correctBuild').check();await el('applyBuild').click();assert.deepEqual(await save(),draft);
  const alternate={...pointer,sourceReceipt:pointer.sourceReceipt.replace(/audit-./,s=>s==='audit-d'?'audit-0':'audit-d')};
  assert.notEqual(alternate.sourceReceipt,pointer.sourceReceipt);
  await upload('buildFile',alternate);await expect(el('applyBuild')).toBeDisabled();await el('dismissBuild').click();
  await go(5);
  const sr=page.locator('a[data-source="r78"]');await expect(sr).toHaveCount(1);
  const [review]=await Promise.all([context.waitForEvent('page'),sr.click()]);
  await expect(review.locator('h1')).toContainText('2× 超分局部核查');await expect(review.locator('#areas button')).toHaveCount(6);await review.close();
  const [edge]=await Promise.all([context.waitForEvent('page'),page.locator('a[data-source="r80"]').click()]);
  await expect(edge.locator('h1')).toHaveText('2× 超分透明边缘对照');
  await expect(edge.locator('#after')).toHaveText('2× 超分 · PNG 导出');
  const pick=(key,value)=>edge.locator(`[data-${key}="${value}"]`).click();
  let states=0;
  for(const [area,name] of [['temple','鬓角'],['collar','衣领'],['cheek','脸颊']]){
    await pick('area',area);await expect(edge.locator('#guide')).toContainText(name);
    for(const [key,label] of [['bicubic','双三次放大'],['nearest','原像素放大'],['preview','精确局部预览']]){
      await edge.selectOption('#ref',key);await expect(edge.locator('#before')).toHaveText(label);
      await edge.click('#preset');await expect(edge.locator('#stats')).toContainText('256 × 256 px');
      await edge.click('#clear');
      for(const background of ['0','128','255','alpha','trace']){
        await pick('bg',background);
        const match=await edge.evaluate(()=>{
          const [a,b]=[...document.querySelectorAll('canvas')].map(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data);
          return a.length===b.length && a.every((v,i)=>v===b[i]);
        });
        assert.equal(match,key==='preview',`${area} ${key} ${background}`);states++;
      }
    }
  }
  for(const [width,height] of sizes){
    await edge.setViewportSize({width,height});await pick('z','1');await pick('z','fit');
    assert.ok(await edge.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`viewer overflow ${width}`);
  }
  await edge.close();
  await go(4);
  const [contour]=await Promise.all([context.waitForEvent('page'),page.locator('a[data-source="r79"]').click()]);
  await expect(contour.locator('#after')).toHaveText('补修后 · 18 笔');await contour.close();
  const firstRun=evidence.receipts.first.file;assert.equal(hash(firstRun),evidence.receipts.first.sha256);
  const trial=json(firstRun);
  assert.equal(trial.status,'passed');assert.equal(trial.build.jarSha256,pointer.sha256);
  const {edited,replay,changedRgbaComponents}=trial.checks[4].result;
  assert.equal(changedRgbaComponents,0);assert.notEqual(edited.sha256,replay.sha256);
  for(const rec of [edited,replay])assert.equal(hash(rec.file),rec.sha256);
  await go(1);
  const photo=el('photoFile'), status=el('photoStatus'), field=el('evidence-first');
  const preview=page.locator('#photoCheck canvas');
  await photo.setInputFiles(resolve(edited.file));await expect(el('photoAdd')).toBeVisible();
  await expect(preview).toBeVisible();assert.deepEqual(await save(),draft);
  await field.fill('x'.repeat(490));await el('photoAdd').click();await expect(status).toContainText('空间不足');
  await expect(field).toHaveValue('x'.repeat(490));await field.fill('匿名样片 03');
  await el('photoAdd').press('Enter');await expect(field).toBeFocused();await expect(status).toContainText('指纹均一致');
  const recorded=await save();const row=recorded.items.find(x=>x.id==='first');
  const header=fs.readFileSync(resolve(edited.file));const dimensions=header.readUInt32BE(16)+'×'+header.readUInt32BE(20);
  assert.ok(row.evidence.startsWith(`匿名样片 03 [PNG ${dimensions} 文件SHA256=${edited.sha256} 画布SHA256=`));
  assert.ok(!JSON.stringify(recorded).includes('finished.png'));
  const expected=structuredClone(draft);expected.items.find(x=>x.id==='first').evidence=row.evidence;assert.deepEqual(recorded,expected);
  await upload('file',recorded);await el('confirm').click();await go(1);await expect(preview).toBeHidden();await expect(status).toBeEmpty();
  await photo.setInputFiles(resolve(edited.file));await expect(status).toContainText('指纹均一致');
  await photo.setInputFiles(resolve(replay.file));await expect(status).toContainText('文件指纹不同，浏览器解码后的画布像素一致');
  await photo.setInputFiles(resolve('verification/R80-COLLAR-WEB.png'));await expect(status).toContainText('与记录不一致');
  await expect(el('photoAdd')).toBeHidden();assert.deepEqual(await save(),recorded);
  const oversize=Buffer.from(header.subarray(0,24));oversize.writeUInt32BE(16385,16);
  for(const buffer of [Buffer.from('bad'),oversize,header.subarray(0,32)]){
    await photo.setInputFiles({name:'bad.png',mimeType:'image/png',buffer});await expect(status).toContainText('未能核对');
    await expect(preview).toBeHidden();await expect(field).toHaveValue(row.evidence);
  }
  // Hold the first decode open so the newer selection or reset deterministically wins.
  for(const action of ['switch','close','reload']) {
    await page.evaluate(()=>{
      const decode=window.createImageBitmap;
      window.createImageBitmap=async(...args)=>{
        window.createImageBitmap=decode;
        const bitmap=await decode(...args);
        await new Promise(resolve=>window.releaseDecode=resolve);
        return bitmap;
      };
    });
    await photo.setInputFiles(resolve('verification/R80-COLLAR-WEB.png'));
    await page.waitForFunction(()=>typeof window.releaseDecode==='function');
    if(action==='switch') {
      await photo.setInputFiles(resolve(edited.file));await expect(status).toContainText('指纹均一致');
    } else if(action==='close') await el('photoClear').click();
    else { await upload('file',recorded);await el('confirm').click();await go(1); }
    await page.evaluate(async()=>{window.releaseDecode();delete window.releaseDecode;await new Promise(requestAnimationFrame);});
    if(action==='switch')await expect(status).toContainText('指纹均一致');
    else {await expect(preview).toBeHidden();await expect(status).toBeEmpty();}
    await expect(field).toHaveValue(row.evidence);
  }
  await photo.setInputFiles(resolve(edited.file));await expect(status).toContainText('指纹均一致');
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});await expect(preview).toBeVisible();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'PNG evidence overflow '+width);
  }
  await el('photoClear').press('Enter');await expect(preview).toBeHidden();await expect(status).toBeEmpty();
  assert.deepEqual(await save(),recorded);
  await upload('file',draft);await el('confirm').click();await page.setViewportSize({width:1366,height:768});
  const sections=await page.locator('button[data-section]').count();
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    for(let i=0;i<sections;i++){
      if(await el('jump').isVisible())await el('jump').selectOption(String(i));else await go(i);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow ${width} section ${i}`);
    }
  }
  assert.deepEqual(await save(),draft);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'passed',browser:browser.version(),viewerStates:states,viewerLayouts:sizes.length,viewerSha256:hash('../outputs/超分透明边缘对照-R80.html'),pageSha256:hash(entry),sizes,sections,layouts:sizes.length*sections,links:links.length,roundTrips:4,photoCheck:{dimensions,version:'R82',sameBytes:true,reencodedSameCanvas:true,differentPhoto:true,staleDecodeChecks:3,badFiles:3,layouts:sizes.length,firstRun,firstRunSha256:hash(firstRun)},versionChangePreservesNotes:true,versionConflictGuard:true,independentRatings:0,errors}));
}finally{await browser.close()}
