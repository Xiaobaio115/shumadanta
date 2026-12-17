// Use the archived isolated R81 browser harness. UI gestures only, on the CC0 coffee fixture.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root} from './environment.mjs';
const read = p=>fs.readFileSync(path.resolve(root,p));
const json = p=>JSON.parse(read(p));
const sha = p=>createHash('sha256').update(read(p)).digest('hex');
const {receipts}=json('verification/R81-EVIDENCE.json');
for(const rec of [receipts.build,receipts.coffee]) assert.equal(sha(rec.file),rec.sha256);
assert.equal(json('releases/current-web-build.json').sha256,json(receipts.build.file).webJar.sha256);
const harness=path.join(path.dirname(receipts.coffee.file),'runner.mjs');
assert.equal(sha(harness),'045f91640ed61c776e7b1b18b94f8da39f9c4562b2a581d5e2e8f85e2dc5d733');
assert.ok(process.argv[2]);
const source=read(harness).toString('utf8');
const begin=source.indexOf(" await check('B01 export"),end=source.indexOf('assert.ok(report.checks.every',begin);
assert.ok(begin>0&&end>begin);
const extra=`
 report.reference=${JSON.stringify(receipts.coffee)};
 const prev=JSON.parse(fs.readFileSync(path.join(root,report.reference.file),'utf8'));
 assert.notEqual(prev.build.jarSha256,report.build.jarSha256);
 await check('R01 local edge click, cancel and keyboard replay preserve holes and undo in one step',async()=>{
   await button('套索羽化 1 像素').click();
   await expect.poll(polygon).toEqual({...corrected,feather:.0025});
   await settleContours();const initial=await polygon();
   assert.deepEqual(initial,JSON.parse(fs.readFileSync(path.join(root,prev.runDir,'one-pixel.json'))).localAdjustments[0].mask);
   assert.equal(initial.holes.length,4);await screenshot('rim-before');
   const before=await recipe(),tool=page.getByTestId('polygon-local-fit');
   const handle=page.locator('.polygon-overlay [data-vertex="6"]');
   const arm=async()=>{await tool.click();await expect(tool).toHaveAttribute('aria-pressed','true');await expect(page.locator('.polygon-overlay [data-hole-vertex]')).toHaveCount(0);};
   await arm();await handle.focus();await page.keyboard.press('Escape');await expect(tool).toHaveAttribute('aria-pressed','false');
   await settleContours();assert.deepEqual(await recipe(),before);
   await arm();await screenshot('rim-tool');await handle.click();
   await expect.poll(polygon).not.toEqual(initial);await expect(tool).toHaveAttribute('aria-pressed','false');
   const after=await recipe();corrected=await polygon();const expected=structuredClone(before);
   const indices=initial.points.flatMap((p,i)=>JSON.stringify(p)===JSON.stringify(corrected.points[i])?[]:[i]);
   console.log('Changed indices',indices);assert.deepEqual(indices,[5,6,7]);
   expected.localAdjustments[0].mask.points=corrected.points;assert.deepEqual(after,expected);
   await assertUndo(before,after);await settleContours();await screenshot('rim-after');
   await page.getByLabel('撤销草稿操作',{exact:true}).click();await expect.poll(recipe).toEqual(before);await settleContours();
   await arm();await handle.focus();await page.keyboard.press('Enter');await expect.poll(recipe).toEqual(after);await settleContours();
   return {initial,corrected,indices,escape:true,keyboardReplay:true,oneUndo:true};
 });
 await check('R02 transparent, white and black exports after local rim correction',async()=>{
   await finishMask();const transparent=await save('rim','TRANSPARENT',null,.0025);
   const white=await save('rim-white','SOLID','#FFFFFF',.0025),black=await save('rim-black','SOLID','#000000',.0025);
   beforeExport=await save('rim-restored','TRANSPARENT',null,.0025);
   return {transparent,white,black,restored:beforeExport,comparison:compareExports(transparent,beforeExport)};
 });
 await check('R03 restored vertices and identical RGBA after restart',async()=>{
   const before=await recipe();await stop();await start();await page.reload();await image();assert.deepEqual(await recipe(),before);
   const after=await exportPng('rim-restart');assert.equal(after.revisionId,savedRevision);assert.deepEqual(report.pageErrors,[]);
   return {after,comparison:compareExports(beforeExport,after)};
 });
 assert.equal(report.checks.length,7);`;
const body=(source.slice(0,begin)+extra+source.slice(end)).replace("'r81-coffee-background-'","'r82-rim-'").replace("await screenshot('coffee-easy-mode')","await expect(page.getByTestId('polygon-local-fit')).toHaveCount(0);await screenshot('coffee-easy-mode')").replace('R52 coffee UI run','R82 rim UI run').replace(/scope:'Coffee photo selection,.*',/,"scope:'R82 local edge fitting of a single coffee photograph, exports and restart',");
const tmp=path.join(root,'scripts','.r82-rim-'+randomUUID()+'.mjs');
fs.writeFileSync(tmp,body,{flag:'wx'});
try{await import(pathToFileURL(tmp).href);}finally{fs.unlinkSync(tmp);}
