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
process.argv[2]=path.join(root,receipts.build.file);
const source=read(harness).toString('utf8');
const begin=source.indexOf(" await check('B01 export"),end=source.indexOf('assert.ok(report.checks.every',begin);
assert.ok(begin>0&&end>begin);
const extra=`
 report.reference=${JSON.stringify(receipts.coffee)};
 const prev=JSON.parse(fs.readFileSync(path.join(root,report.reference.file),'utf8'));
 assert.equal(prev.build.jarSha256,report.build.jarSha256);
 await check('R01 three drags on the left rim preserve four holes and undo individually',async()=>{
   await button('套索羽化 1 像素').click();
   await expect.poll(polygon).toEqual({...corrected,feather:.0025});
   await settleContours();const initial=await polygon();
   assert.deepEqual(initial,JSON.parse(fs.readFileSync(path.join(root,prev.runDir,'one-pixel.json'))).localAdjustments[0].mask);
   assert.equal(initial.holes.length,4);await screenshot('rim-before');
   const drags=[];
   for(const [index,x] of [[5,89.4],[6,78.5],[7,76.9]]) {
     const before=await recipe(),p=before.localAdjustments[0].mask.points[index];
     const frame=await page.getByTestId('mask-image-frame').boundingBox();
     const handle=page.locator('.polygon-overlay [data-vertex="'+index+'"]');
     await expect(handle).toBeVisible();await drag(handle,(x/600-p[0])*frame.width,0);
     await expect.poll(async()=>Math.abs((await polygon()).points[index][0]*600-x)).toBeLessThan(.1);
     const after=await recipe(),q=after.localAdjustments[0].mask.points[index];
     const expected=structuredClone(before);expected.localAdjustments[0].mask.points[index]=q;
     assert.deepEqual(after,expected);assert.ok(Math.abs(q[1]-p[1])*400<.1);
     await assertUndo(before,after);await settleContours();drags.push({index,from:p,to:q});
   }
   corrected=await polygon();await screenshot('rim-after');return {initial,corrected,drags};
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
const body=(source.slice(0,begin)+extra+source.slice(end)).replace("'r81-coffee-background-'","'r81-rim-'").replace('R52 coffee UI run','R81 rim UI run').replace(/scope:'Coffee photo selection,.*',/,"scope:'R81 manual three-vertex correction of a single coffee photograph, exports and restart',");
const tmp=path.join(root,'scripts','.r81-rim-'+randomUUID()+'.mjs');
fs.writeFileSync(tmp,body,{flag:'wx'});
try{await import(pathToFileURL(tmp).href);}finally{fs.unlinkSync(tmp);}
