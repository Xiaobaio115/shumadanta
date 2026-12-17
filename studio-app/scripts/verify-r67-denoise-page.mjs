import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const dir=path.join(root,'verification/r67-denoise');
const {chromium,expect}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const data=JSON.parse(fs.readFileSync(path.join(dir,'sheets.json')));
const check=(file,hash)=>assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash);
for(const [file,h] of Object.entries(data.inputs))check(path.join(root,file),h);
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:1280,height:840},deviceScaleFactor:1}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
 await page.goto(pathToFileURL(path.join(dir,'compare.html')).href);
 const el=id=>page.locator('#'+id),btn=key=>page.locator(`[data-key="${key}"]`);
 await el('zoom').selectOption('native');const frames=[];
 for(const s of data.samples){
  check(path.join(dir,s.file),s.sha256);await btn(s.id).click();await expect(el('stage')).toHaveAttribute('aria-busy','false');
  await expect(el('error')).toBeEmpty();await expect(btn(s.id)).toHaveAttribute('aria-pressed','true');
  await el('strength').press('Home');
  for(const [i,n] of data.levels.entries()){
   if(i) await el('strength').press('ArrowRight');
   await expect(el('value')).toHaveText(n+'%');
   const boxes=await page.locator('canvas').evaluateAll(nodes=>nodes.map(n=>{const b=n.getBoundingClientRect();return [Math.round(b.x),Math.round(b.y),b.width,b.height]}));
   const [x,y]=boxes[0];assert.ok(boxes.every(b=>b[2]===256&&b[3]===256&&b[1]===y));
   const png=await page.screenshot({clip:{x,y,width:boxes[2][0]-x+256,height:256}});
   frames.push({id:s.id,n,x:boxes.map(b=>b[0]-x),png:png.toString('base64'),hashes:[s.rgbHashes[0][0],...s.rgbHashes[i]]});
  }
  await el('reset').click();await expect(el('value')).toHaveText('35%');
 }
 const r=spawnSync(path.join(root,'.venv/Scripts/python.exe'),['-B','-X','utf8','-c',`import sys,io,hashlib,json,base64
from PIL import Image
for row in json.load(sys.stdin):
 im=Image.open(io.BytesIO(base64.b64decode(row['png']))).convert('RGB')
 for i,x in enumerate(row['x']):
  assert hashlib.sha256(im.crop((x,0,x+256,256)).tobytes()).hexdigest()==row['hashes'][i],(row['id'],row['n'],i)
`],{input:JSON.stringify(frames),encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);
 await page.evaluate(()=>['skin','shadow','hair','fabric'].forEach(id=>document.querySelector(`[data-key="${id}"]`).click()));
 await expect(el('stage')).toHaveAttribute('aria-busy','false');await expect(el('hint')).toContainText('织纹');
 await el('zoom').selectOption('double');assert.equal(await page.locator('canvas').first().evaluate(c=>c.clientWidth),512);
 await page.setViewportSize({width:390,height:780});await el('zoom').selectOption('fit');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(errors,[]);console.log('PASS',frames.length*3,'RGB screenshot matches, keyboard, reset, rapid switch, zoom, narrow layout, local-only');
}finally{await browser.close()}
