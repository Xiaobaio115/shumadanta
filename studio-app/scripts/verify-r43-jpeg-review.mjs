// Local review checks; this does not exercise the production application.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
assert.ok(process.argv[2]);
const sourcePath=path.resolve(process.argv[2]),source=JSON.parse(fs.readFileSync(sourcePath,'utf8'));
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const rel=p=>path.relative(root,p).replaceAll('\\','/');
const pagePath=path.resolve(root,source.page.path),data=JSON.parse(fs.readFileSync(path.join(path.dirname(pagePath),'review-data.json'),'utf8'));
assert.equal(hash(pagePath),source.page.sha256);
const run=path.join(root,'.run','r43-jpeg-review-check-'+randomUUID());fs.mkdirSync(run);fs.copyFileSync(fileURLToPath(import.meta.url),path.join(run,'runner.mjs'));
Object.assign(process.env,{TEMP:run,TMP:run,TMPDIR:run});
const require=createRequire(path.join(root,'frontend/package.json')),{chromium,expect}=require('@playwright/test');
const report={status:'running',sourceReport:{path:rel(sourcePath),sha256:hash(sourcePath)},page:source.page,checks:[],pageErrors:[],externalRequests:[],headless:true,concurrency:1,humanAcceptance:false,stageClosure:false};
const write=()=>fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
async function check(name,fn){const details=await fn();report.checks.push({name,passed:true,...(details||{})});write();console.log(name);}
let browser;
try{
 browser=await chromium.launch({channel:'msedge',headless:true});const context=await browser.newContext({viewport:{width:1280,height:1000},acceptDownloads:true});
 await context.route(/^https?:/,route=>{report.externalRequests.push(route.request().url());return route.abort()});
 const page=await context.newPage();page.on('pageerror',e=>report.pageErrors.push(String(e)));await page.goto(pathToFileURL(pagePath).href);
 await check('all-108-panels-load-at-native-pixels-and-correct-context',async()=>{
  assert.equal(data.items.length,108);
  for(const item of data.items){
   await page.locator('#scene').selectOption(item.scene);await page.locator('#case').selectOption(item.case);await page.locator('#region').selectOption(item.region.id);
   const actual=await page.locator('#image').evaluate(async im=>{await im.decode();return {src:im.getAttribute('src'),width:im.naturalWidth,height:im.naturalHeight,shown:im.getBoundingClientRect().width}});
   assert.deepEqual(actual,{src:item.image,width:768,height:568,shown:768});
   await expect(page.locator('#context')).toContainText(item.region.box.join(', '));
  }return {images:data.items.length};
 });
 await check('scene-metrics-and-gates-match-frozen-computation',async()=>{
  for(const item of data.items.filter(i=>i.region.id==='r1c1')){
   await page.locator('#scene').selectOption(item.scene);await page.locator('#case').selectOption(item.case);await page.locator('#region').selectOption(item.region.id);
   const rows=await page.locator('#scores tr').allTextContents();assert.equal(rows.length,5);
   item.variants.forEach((v,i)=>{assert.ok(rows[i+1].includes(v.metrics.lumaRmse.toFixed(5)));assert.ok(rows[i+1].includes(v.allNumericGatesPassed?'通过本场景数值门槛':'未通过'))});
  }
  await expect(page.locator('#status')).toContainText(data.candidateDecisions.filter(c=>c.allNumericGatesPassed).length+' 组通过全部数值门槛');
  await expect(page.locator('#status')).toContainText('产品接入与阶段关闭均未发生');
 });
 await check('boundary-navigation-and-keyboard-fit-have-no-body-overflow',async()=>{
  await page.locator('#scene').selectOption('panasonic-rowan');await page.locator('#case').selectOption('jpeg12x30');await page.locator('#region').selectOption('r1c1');await expect(page.locator('#prev')).toBeDisabled();
  await page.locator('#next').focus();await page.keyboard.press('Enter');await expect(page.locator('#region')).toHaveValue('r1c2');await page.locator('#prev').click();
  await page.screenshot({path:path.join(run,'jpeg-native-pixels.png'),fullPage:true});
  for(const width of [800,480]){
   await page.setViewportSize({width,height:1000});await page.locator('#zoom').focus();await page.keyboard.press('Enter');await expect(page.locator('#zoom')).toHaveAttribute('aria-pressed','true');
   assert.ok(await page.locator('#image').evaluate(im=>im.getBoundingClientRect().width<im.naturalWidth));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   if(width===480)await page.screenshot({path:path.join(run,'jpeg-narrow-fit.png'),fullPage:true});
   await page.keyboard.press('Enter');await expect(page.locator('#zoom')).toHaveAttribute('aria-pressed','false');
   assert.equal(await page.locator('#image').evaluate(im=>im.getBoundingClientRect().width),768);
  }
  const last=data.items.at(-1);await page.locator('#scene').selectOption(last.scene);await page.locator('#case').selectOption(last.case);await page.locator('#region').selectOption(last.region.id);await expect(page.locator('#next')).toBeDisabled();
 });
 await check('download-retains-complete-report-and-evidence-identifiers',async()=>{
  const pending=page.waitForEvent('download');await page.locator('#report').click();const download=await pending;const output=path.join(run,'downloaded-report-fixture.json');await download.saveAs(output);assert.equal(hash(output),data.reportSha256);
  const copied=JSON.parse(fs.readFileSync(output,'utf8'));assert.equal(copied.productionIntegrated,false);assert.equal(copied.stageClosure,false);assert.equal(copied.humanAcceptance,'pending');
 });
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.externalRequests,[]);assert.equal(hash(pagePath),source.page.sha256);report.status='passed';await context.close();
}catch(e){report.status='failed';report.error=String(e.stack||e);process.exitCode=1;}
finally{if(browser)await browser.close();report.browserClosed=true;write();}
console.log(JSON.stringify({report:rel(path.join(run,'report.json')),status:report.status,checks:report.checks.length}));
