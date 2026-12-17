import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './environment.mjs';
const {chromium,expect}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const bytes=p=>fs.readFileSync(path.resolve(root,p));
const hash=b=>createHash('sha256').update(b).digest('hex');
const old=JSON.parse(bytes('verification/r67-culling/evidence.json'));
const file='verification/R80-EYES-HOST.html';
const report=process.argv[2]||'.run/r80-eyes-live-46042169-17cf-4e41-b558-bf5bbee0ef0c/report.json';
const run=JSON.parse(bytes(report));assert.equal(run.status,'passed');
const rows=run.records.flatMap(r=>r.results).sort((a,b)=>a.id.localeCompare(b.id));
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({offline:true,viewport:{width:1366,height:768}}), errors=[];
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 page.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});page.on('requestfailed',r=>errors.push(r.url()));
 await page.addInitScript(()=>{const create=URL.createObjectURL;URL.createObjectURL=b=>{window.testBlob=b;return create(b)};HTMLAnchorElement.prototype.click=async function(){window.testData=JSON.parse(await window.testBlob.text())}});
 const el=id=>page.locator('#'+id),selects=page.locator('article select'),notes=page.locator('article textarea');
 const load=(id,v)=>el(id).setInputFiles({name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(v))});
 const save=async()=>{await page.evaluate(()=>window.testData=null);await el('save').click();await page.waitForFunction(()=>window.testData);return page.evaluate(()=>window.testData)};
 const ballot={schema:'r67-eyes-v1',pack:old.pack,entries:old.rows.map(r=>({id:r.id,eyes:['UNKNOWN','OPEN'],notes:['<b>独立答卷模拟文本</b>','']}))};
 await page.goto(pathToFileURL(path.resolve(root,file)).href);await expect(el('save')).toBeHidden();await expect(el('resume')).toBeDisabled();
 await load('file',ballot);await expect(el('status')).toContainText('0 / 48');await expect(page.locator('article b')).toHaveCount(0);
 await selects.first().selectOption('CLOSED');await notes.first().fill('复核模拟');await el('find').click();await el('nextOpen').click();
 const draft=await save();assert.equal(draft.complete,false);assert.equal(draft.runSha256,hash(bytes(report)));assert.equal(draft.ballotSha256,hash(JSON.stringify(ballot)));assert.ok(!JSON.stringify(draft).includes('独立答卷模拟文本'));
 await page.reload();await load('file',ballot);await expect(el('resume')).toBeEnabled();await load('resume',draft);await expect(el('status')).toContainText('1 / 48');await expect(notes.first()).toHaveValue('复核模拟');
 const invalid=[['file',draft],['file',{...ballot,schema:'r77-reader-draft-v1'}],['file',{...ballot,pack:'changed'}],['file',{...ballot,entries:ballot.entries.slice(1)}],['resume',{...draft,ballotSha256:'changed'}],['resume',{...draft,runSha256:'changed'}],['resume',{...draft,jarSha256:'changed'}],['resume',{...draft,entries:[...draft.entries].reverse()}]];
 for(const [id,v] of invalid){await el('feedback').evaluate(e=>e.textContent='');await load(id,v);await expect(el('feedback')).toContainText('原记录已保留');await expect(notes.first()).toHaveValue('复核模拟')}
 await notes.first().fill('C:/images/location');await el('save').click();await expect(el('feedback')).toContainText('去掉');await notes.first().fill('复核模拟');
 await load('file',ballot);await expect(el('feedback')).toContainText('同一份');await expect(notes.first()).toHaveValue('复核模拟');
 const sizes=[[1366,768],[1024,768],[768,1024],[390,844],[320,640]];
 for(const [width,height] of sizes){await page.setViewportSize({width,height});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,'width '+width)}
 await page.setViewportSize({width:1366,height:768});
 for(const row of rows){
  await el('jump').selectOption(row.id);await expect(page.locator('.signal')).toHaveText(row.eyes.map(e=>'R80 网页 · '+e.label));
  await page.locator('main img').evaluateAll(imgs=>Promise.all(imgs.map(img=>img.decode())));
  await selects.first().selectOption('CLOSED');await selects.last().selectOption('UNKNOWN');
  await expect(page.locator('article strong').last()).toHaveText('无法判断');
  if(!row.faceId)await expect(page.locator('article strong').first()).toHaveText('未检出');
 }
 await expect(el('nextOpen')).toBeDisabled();const finished=await save();assert.equal(finished.complete,true);
 assert.deepEqual(finished.counts.A['无法判断'],13);assert.equal(finished.counts.B['无法判断'],11);assert.equal(finished.counts.A['未检出'],3);
 await page.reload();await load('file',ballot);await expect(el('resume')).toBeEnabled();await load('resume',finished);await expect(el('status')).toContainText('48 / 48');assert.deepEqual(await save(),finished);
 assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',browser:browser.version(),file,sha256:hash(bytes(file)),report,runSha256:hash(bytes(report)),photos:run.records.length,targets:rows.length,positions:48,sizes,invalid:invalid.length,roundTrips:2,independentRatings:0,errors}));
}finally{await browser.close()}
