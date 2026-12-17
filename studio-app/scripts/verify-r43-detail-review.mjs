// Offline review UI checks. Automated fixture records are never human observations.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
assert.ok(process.argv[2],'Pass generated review report.json');
const sourceReport=path.resolve(process.argv[2]);
const source=JSON.parse(fs.readFileSync(sourceReport,'utf8'));
assert.equal(source.status,'built-awaiting-headless-check');
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const rel=p=>path.relative(root,p).replaceAll('\\','/');
const pageFile=path.resolve(root,source.page.path);assert.equal(hash(pageFile),source.page.sha256);
const data=JSON.parse(fs.readFileSync(path.join(path.dirname(pageFile),'review-data.json'),'utf8'));
const run=path.join(root,'.run','r43-detail-review-check-'+randomUUID());fs.mkdirSync(run);
fs.copyFileSync(fileURLToPath(import.meta.url),path.join(run,'runner.mjs'));
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run});
const require=createRequire(path.join(root,'frontend/package.json'));
const {chromium,expect}=require('@playwright/test');
const report={status:'running',sourceReport:{path:rel(sourceReport),sha256:hash(sourceReport)},page:source.page,checks:[],pageErrors:[],externalRequests:[],headless:true,desktopStarted:false,concurrency:1,humanAcceptance:false,stageClosure:false,fixtureRecords:'All exported records in this run are automated test fixtures, not real observations'};
let browser;
const write=()=>fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
async function check(name,fn){const detail=await fn();report.checks.push({name,passed:true,...(detail||{})});write();console.log(name);}
async function tracked(context){await context.route(/^https?:/,route=>{report.externalRequests.push(route.request().url());return route.abort()});const p=await context.newPage();p.on('pageerror',e=>report.pageErrors.push(String(e)));return p;}
async function exportRecord(p,name){const event=p.waitForEvent('download');await p.locator('#save').click();const download=await event;await download.saveAs(path.join(run,name));return JSON.parse(fs.readFileSync(path.join(run,name),'utf8'));}
try{
 browser=await chromium.launch({channel:'msedge',headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
 const page=await tracked(context);await page.goto(pathToFileURL(pageFile).href);
 await check('all-fixed-region-images-load-at-native-pixels',async()=>{
   assert.equal(await page.locator('#item option').count(),data.items.length);
   for(let i=0;i<data.items.length;i++){
     await page.locator('#item').selectOption(String(i));
     const actual=await page.locator('#image').evaluate(async im=>{await im.decode();return {width:im.naturalWidth,height:im.naturalHeight,displayWidth:im.getBoundingClientRect().width}});
     const expected=data.items[i].case==='native'?792:1060;
     assert.deepEqual(actual,{width:expected,height:286,displayWidth:expected});
   }
   await expect(page.locator('#next')).toBeDisabled();await page.locator('#item').selectOption('0');await expect(page.locator('#prev')).toBeDisabled();
   await page.screenshot({path:path.join(run,'review-native.png'),fullPage:true});return {images:data.items.length};
 });
 await check('navigation-notes-and-reload-persistence',async()=>{
   await page.locator('#verdict').selectOption('uncertain');await page.locator('#notes').fill('AUTOMATED FIXTURE ONLY: texture review remains pending.');await page.locator('#reviewer').fill('automated-test-fixture');
   await page.locator('#next').click();await expect(page.locator('#notes')).toHaveValue('');await page.locator('#prev').click();await expect(page.locator('#notes')).toHaveValue('AUTOMATED FIXTURE ONLY: texture review remains pending.');
   await page.reload();await expect(page.locator('#verdict')).toHaveValue('uncertain');await expect(page.locator('#status')).toContainText('1 / '+data.items.length);
 });
 await check('incomplete-export-remains-draft-and-bound-to-evidence',async()=>{
   const r=await exportRecord(page,'incomplete-fixture.json');assert.equal(r.status,'draft');assert.equal(r.completedCells,1);assert.equal(r.totalCells,data.items.length);assert.equal(r.sourceReportSha256,data.reportSha256);assert.equal(r.protocolSha256,data.protocolSha256);assert.equal(r.independentDeclaration,false);assert.equal(r.stageClosure,false);
 });
 await check('narrow-layout-fit-toggle-and-keyboard',async()=>{
   await page.setViewportSize({width:800,height:1000});await page.locator('#item').selectOption('18');await page.locator('#image').evaluate(im=>im.decode());
   assert.equal(await page.locator('#image').evaluate(im=>im.getBoundingClientRect().width),1060);
   await page.locator('#zoom').focus();await page.keyboard.press('Enter');await expect(page.locator('#zoom')).toHaveAttribute('aria-pressed','true');
   const fit=await page.locator('#image').evaluate(im=>({actual:im.getBoundingClientRect().width,natural:im.naturalWidth}));assert.ok(fit.actual<fit.natural);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
   await page.screenshot({path:path.join(run,'review-fit.png'),fullPage:true});await page.keyboard.press('Enter');assert.equal(await page.locator('#image').evaluate(im=>im.getBoundingClientRect().width),1060);
 });
 await check('unrelated-or-corrupt-stored-observations-do-not-complete-review',async()=>{
   await page.evaluate(({data})=>{const observations={};for(let i=0;i<100;i++)observations['foreign/'+i]={verdict:'acceptable'};observations[data.items[0].id]=null;observations[data.items[1].id]={verdict:'bogus',notes:23};localStorage.setItem('digitaltart.detail.review.'+data.reportSha256,JSON.stringify({reviewer:123,independent:'true',observations}))},{data});
   await page.reload();await expect(page.locator('#status')).toContainText('0 / '+data.items.length);await expect(page.locator('#reviewer')).toHaveValue('');await expect(page.locator('#independent')).not.toBeChecked();
   const r=await exportRecord(page,'corrupt-storage-fixture.json');assert.equal(r.status,'draft');assert.equal(r.completedCells,0);assert.ok(Object.keys(r.observations).every(id=>data.items.some(item=>item.id===id)));
 });
 await check('complete-without-independent-declaration-remains-draft',async()=>{
   for(let i=0;i<data.items.length;i++){await page.locator('#item').selectOption(String(i));await page.locator('#verdict').selectOption('uncertain');}
   await page.locator('#reviewer').fill('automated-test-fixture');const r=await exportRecord(page,'complete-nonhuman-fixture.json');assert.equal(r.completedCells,data.items.length);assert.equal(r.independentDeclaration,false);assert.equal(r.status,'draft');assert.equal(r.stageClosure,false);
 });
 await context.close();
 await check('storage-disabled-still-exports-with-explicit-warning',async()=>{
   const ctx=await browser.newContext({viewport:{width:1024,height:900},acceptDownloads:true});await ctx.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked','SecurityError')}}));
   const p=await tracked(ctx);await p.goto(pathToFileURL(pageFile).href);await p.locator('#verdict').selectOption('uncertain');await expect(p.locator('#status')).toContainText('浏览器存储不可用');
   const r=await exportRecord(p,'no-storage-fixture.json');assert.equal(r.completedCells,1);assert.equal(r.status,'draft');assert.equal(r.stageClosure,false);await ctx.close();
 });
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.externalRequests,[]);assert.equal(hash(pageFile),source.page.sha256);report.status='passed';
}catch(e){report.status='failed';report.error=String(e.stack||e);process.exitCode=1;}
finally{if(browser)await browser.close();report.browserClosed=true;write();}
console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
