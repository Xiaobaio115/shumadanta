// Only local input verification and headless file:// inspection. No app, server or quality rating.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const {chromium} = createRequire(path.join(root, 'frontend/package.json'))('@playwright/test');
const folder = path.join(root, 'verification/r78-sr-review');
const html = path.join(root, 'verification/R78-SR-REVIEW.html');
const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json')));
const python = path.join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
execFileSync(python, ['-B','-X','utf8',path.join(root,'scripts/generate-r78-sr-review.py'),'--check'], {stdio:'inherit'});
const sum = file => createHash('sha256').update(fs.readFileSync(path.resolve(root,file))).digest('hex');
const {source, regions, export:output} = manifest;
const control=JSON.parse(fs.readFileSync(path.join(folder,'bicubic.json')));
for(const asset of Object.values(control.regions))assert.equal(sum(path.join(folder,asset.file)),asset.sha256);
const sizes = [[1366,768],[1024,720],[768,1024],[390,844],[320,640]];
const errors = [];
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const context = await browser.newContext({offline:true,reducedMotion:'reduce'});
  context.on('request', r => {if (!r.url().startsWith('file:')) errors.push(r.url())});
  context.on('requestfailed', r => errors.push(r.url()));
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {if(m.type()==='error') errors.push(m.text())});
  await page.goto(pathToFileURL(html).href);
  assert.deepEqual(JSON.parse(await page.textContent('#regions')), regions);
  assert.equal(regions.length, 6);
  const links = await page.locator('nav a, footer a').evaluateAll(links => links.map(a => a.href));
  for(const url of links.filter(link => link.startsWith('file:'))) assert.ok(fs.existsSync(fileURLToPath(url)),url);
  for(const file of [manifest.report,source.original,output.file,source.sourceEvidence,source.metadataEvidence]) {
    assert.ok(links.includes(pathToFileURL(path.resolve(root,file)).href),file);
  }
  for(const url of [source.pageUrl,source.licenseUrl]) assert.ok(links.includes(url));
  const text = await page.textContent('main');
  for(const snippet of [source.author,source.title.replace('File:',''),source.license,source.sha256,output.sha256,
      '画质待人工判断','降噪 32%','色彩降噪 28%','fsrcnn-x2-v1','Display P3','sRGB']) assert.ok(text.includes(snippet),snippet);
  assert.deepEqual(await page.locator('.map img').evaluate(i=>[i.naturalWidth,i.naturalHeight]),manifest.overview.size);
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height});
    for(const mode of ['fit','pixel','native']) {
      await page.click(`[data-mode="${mode}"]`);
      for (const region of regions) {
        await page.getByRole('button',{name:region.name, exact:true}).click();
        const state = await page.evaluate(async () => {
          const $ = s => document.querySelector(s);
          const map = $('.map').getBoundingClientRect();
          const bounds = id => {
            const r = $(id).getBoundingClientRect();
            return [(r.left-map.left)/map.width*3088, (r.top-map.top)/map.height*2316,
                    (r.right-map.left)/map.width*3088, (r.bottom-map.top)/map.height*2316].map(Math.round);
          };
          const images = await Promise.all(['original','export'].map(async side => {
            const img = $('#'+side);
            await img.decode();
            const rect = img.getBoundingClientRect();
            return {size:[img.naturalWidth,img.naturalHeight],display:[rect.width,rect.height],
                    src:img.src,href:img.parentElement.href,box:$('#'+side+'Box').textContent,
                    rendering:getComputedStyle(img).imageRendering};
          }));
          return {images, focus:bounds('#focus'),crop:bounds('#crop'),
                  area:$('#areas [aria-pressed=true]').textContent, hint:$('#hint').textContent,
                  mode:$('#views [aria-pressed=true]').dataset.mode,
                  overflow:document.documentElement.scrollWidth-innerWidth};
        });
        const label = `${width}/${mode}/${region.id}`;
        assert.equal(state.mode,mode);
        assert.equal(state.area,region.name);
        assert.equal(state.hint,region.hint);
        assert.ok(state.overflow<=1,`${label} overflow ${state.overflow}`);
        assert.deepEqual(state.focus,region.original.box,label);
        assert.deepEqual(state.crop,manifest.crop,label);
        assert.deepEqual(region.export.box,region.original.box.map((v,i)=>2*(v-[101,76][i%2])));
        for(const [index,img] of state.images.entries()) {
          const asset = index ? region.export : region.original;
          assert.deepEqual(img.size,asset.size);
          assert.equal(img.href,img.src);
          assert.equal(img.src,pathToFileURL(path.join(folder,asset.file)).href);
          assert.deepEqual(img.box.match(/\d+/g).map(Number),asset.box);
          assert.equal(img.rendering,mode==='pixel'?'pixelated':'auto');
          if(mode==='native') assert.deepEqual(img.display,asset.size,label);
          else assert.ok(img.display[0]>150 && Math.abs(img.display[0]-state.images[0].display[0])<1,label);
        }
      }
    }
    await page.locator('[data-reference=bicubic]').press('Enter');
    assert.equal(await page.locator('#views [aria-pressed=true]').getAttribute('data-mode'),'native');
    assert.equal(await page.locator('#areas [aria-pressed=true]').textContent(),regions.at(-1).name);
    for(const mode of ['fit','pixel','native']) {
      await page.click(`[data-mode=${mode}]`);
      for(const region of regions){
        await page.getByRole('button',{name:region.name,exact:true}).click();
        const state=await page.evaluate(async()=>{
          const imgs=['original','export'].map(id=>document.getElementById(id));
          await Promise.all(imgs.map(img=>img.decode()));
          return {images:imgs.map(i=>[i.naturalWidth,i.naturalHeight,i.width,i.height]),
            coords:imgs.map(i=>document.getElementById(i.id+'Box').textContent),
            links:imgs.map(i=>[i.src,i.parentElement.href]),
            overflow:document.documentElement.scrollWidth-innerWidth};
        });
        assert.ok(state.overflow<=1);
        assert.deepEqual(state.images[0],state.images[1]);
        assert.deepEqual(state.images[0].slice(0,2),[448,336]);
        if(mode==='native')assert.deepEqual(state.images[0].slice(2),[448,336]);
        assert.equal(state.coords[0],state.coords[1]);
        assert.deepEqual(state.coords[0].match(/\d+/g).map(Number),region.export.box);
        for(const [i,file] of [control.regions[region.id].file,region.export.file].entries()){
          assert.deepEqual(state.links[i],Array(2).fill(pathToFileURL(path.join(folder,file)).href));
        }
      }
    }
    if(width===320){
      for(const [side,offset] of [['original',51],['export',90]]){
        await page.locator('#'+side).evaluate((img,x)=>img.closest('.frame').scrollLeft=x,offset);
        await page.waitForFunction(x=>['original','export'].every(id=>document.getElementById(id).closest('.frame').scrollLeft===x),offset,{timeout:2500});
      }
    }
    await page.locator('[data-reference=original]').press('Enter');
    await page.locator('#original').evaluate(i=>i.decode());
    assert.equal(await page.locator('#original').evaluate(i=>i.naturalWidth),224);
    await page.locator('summary').press('Enter');
    assert.equal(await page.locator('details').evaluate(d=>d.open),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.locator('summary').press('Enter');
    console.log(`${width}×${height}: 6 regions × 3 modes × 2 references verified`);
  }
  if(process.argv.includes('--preview')) {
    await page.setViewportSize({width:1366,height:768});
    await page.click('[data-mode=fit]');
    await page.getByRole('button',{name:'镜框'}).click();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:path.join(folder,'preview.jpg'),quality:80,fullPage:true});
  }
  assert.deepEqual(errors,[]);
  assert.equal(sum(manifest.report),manifest.reportSha256);
  assert.equal(sum(source.original),source.sha256);
  assert.equal(sum(output.file),output.sha256);
  console.log(`Headless Edge ${browser.version()}: ${sizes.length*regions.length*3*2} checks of view state passed. No page errors, failed loads or external requests.`);
} finally {
  await browser.close();
}
