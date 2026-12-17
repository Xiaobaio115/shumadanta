// Assemble a self-contained local review page. No source reports, user data or application code bundled.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
const {chromium}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const dir=path.join(root,'verification/r78-sr-review');
const out=path.join(root,'../outputs/超分局部对照-R78.html');
const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name)));
const manifest=read('manifest.json'), control=read('bicubic.json');
const assets={};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const item of [manifest.overview,...manifest.regions.flatMap(r=>[r.original,r.export,control.regions[r.id]])]){
  const bytes=fs.readFileSync(path.join(dir,item.file)); assert.equal(sha(bytes),item.sha256);
  assets[item.file]=`data:image/${item.file.endsWith('.jpg')?'jpeg':'webp'};base64,${bytes.toString('base64')}`;
}
let source=fs.readFileSync(path.join(dir,'../R78-SR-REVIEW.html'),'utf8')
  .replace(/<nav class="links"[\s\S]*?<\/details>/,'<p>这份离线文件含定位图和 18 张局部图。选「各自 100%」查看取样像素。点图可在新窗口查看局部。</p>')
  .replace(/<a href="r25-sources\/[\s\S]*?<\/p>/,'</p>')
  .replace('r78-sr-review/overview.jpg',assets['overview.jpg'])
  .replace("const regions =",`const pictures=${JSON.stringify(assets)};\nconst regions =`)
  .replace("const src='r78-sr-review/'+asset.file;",'const src=pictures[asset.file];')
  .replace("el(side).src=el(side+'Link').href=src;",`{
      el(side).src=src;
      const link=el(side+'Link');
      if(!link.dataset.file || link.dataset.file!==asset.file){
        if(link.href)URL.revokeObjectURL(link.href);
        const bytes=Uint8Array.from(atob(src.split(',')[1]),v=>v.charCodeAt(0));
        link.href=URL.createObjectURL(new Blob([bytes],{type:'image/webp'}));link.dataset.file=asset.file;
      }
    }`);
assert.doesNotMatch(source,/\.run\/|r78-sr-review\/|r25-sources\/|file:\/\/|[A-Z]:\\Users\\/);
assert.equal(Object.keys(assets).length,19);
if(process.argv.includes('--check'))assert.equal(sha(fs.readFileSync(out)),sha(source));else fs.writeFileSync(out,source);
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const context=await browser.newContext({offline:true});const errors=[];
  context.on('request',req=>{if(!/^(file:|blob:|data:)/.test(req.url()))errors.push(req.url())});
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  const page=await context.newPage();await page.goto(pathToFileURL(out).href);
  const credits=await page.locator('footer a').evaluateAll(els=>els.map(a=>a.href));
  assert.deepEqual(credits,[manifest.source.pageUrl,manifest.source.licenseUrl]);
  assert.ok((await page.locator('footer').textContent()).includes(manifest.source.author));
  let count=0;
  for(const [width,height] of [[1366,768],[320,640]]){
    await page.setViewportSize({width,height});
    for(const ref of ['original','bicubic']){
      await page.click(`[data-reference=${ref}]`);
      for(const region of manifest.regions){
        await page.getByRole('button',{name:region.name,exact:true}).click();
        const urls=await page.evaluate(async()=>{
          await Promise.all([...document.images].map(i=>i.decode()));
          if(document.documentElement.scrollWidth>innerWidth+1)throw Error('overflow');
          return [...document.images].map(i=>i.src);
        });
        assert.deepEqual(urls.map(sha),[assets['overview.jpg'],assets[ref==='original'?region.original.file:control.regions[region.id].file],assets[region.export.file]].map(sha));count++;
      }
    }
  }
  const [popup]=await Promise.all([context.waitForEvent('page'),page.locator('#originalLink').click()]);
  await popup.waitForLoadState('load');assert.equal(await popup.locator('img').evaluate(i=>i.naturalWidth),448);
  await popup.close();assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'passed',images:19,states:count,bytes:fs.statSync(out).size,sha256:sha(source),errors}));
}finally{await browser.close()}
