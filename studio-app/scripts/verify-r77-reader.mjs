import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {root,python} from './environment.mjs';
const {chromium,expect}=createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const temp=fs.mkdtempSync(path.join(root,'.run','r77-reader-'));
const local=p=>pathToFileURL(path.resolve(root,p)).href;
const evidence=JSON.parse(fs.readFileSync(path.join(root,'verification/r67-culling/evidence.json')));
let browser;
try {
  execFileSync(python,['-B','-X','utf8','-c',`
import sys,zipfile,json,hashlib
with zipfile.ZipFile('../outputs/逐眼阅片-48眼-可续填.zip') as z:
    data=json.load(open('verification/r67-culling/evidence.json',encoding='utf8'))['files']
    names=[n[7:] for n in data if n.startswith('reader/')]
    assert len(names)==89 and sorted(names)==sorted(z.namelist()) and z.testzip() is None
    for n in names:
        if n!='index.html': assert hashlib.sha256(z.read(n)).hexdigest()==data['reader/'+n]
    html=z.read('index.html').decode()
    assert '"reference":null' in html and 'compare.html' not in html and 'faceId' not in html
    z.extractall(sys.argv[1])`,temp],{cwd:root,windowsHide:true});
  browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({offline:true,viewport:{width:1280,height:800}});
  const errors=[];
  page.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
  page.on('requestfailed',r=>errors.push(r.url()));page.on('pageerror',err=>errors.push(err.message));
  // Capture synthetic downloads only in browser memory.
  await page.addInitScript(()=>{
    const original=URL.createObjectURL;URL.createObjectURL=blob=>{window.payload=blob;return original(blob)};
    HTMLAnchorElement.prototype.click=async function(){window.sim={data:JSON.parse(await window.payload.text()),filename:this.download}};
  });
  const el=id=>page.locator('#'+id);
  const capture=async id=>{await page.evaluate(()=>window.sim=null);await el(id).click();await page.waitForFunction(()=>window.sim);return page.evaluate(()=>window.sim)};
  const load=(id,data)=>el(id).setInputFiles({name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  const radio=(side,value)=>page.locator(`input[name=eye${side}][value=${value}]`);
  await page.goto(local('verification/R77-EYES.html'));await el('face').evaluate(i=>i.decode());
  await page.goto(local(path.join(temp,'index.html')));
  await expect(el('save')).toBeDisabled();await expect(el('pause')).toBeDisabled();
  await el('jump').selectOption('A07');await radio(0,'UNKNOWN').check();await page.locator('textarea').first().fill('模拟测试');
  const draft=await capture('pause');assert.match(draft.filename,/仅供续填/);assert.equal(draft.data.at,'A07');
  await page.reload();await expect(el('status')).toHaveText('已填 0 / 48 眼');
  await radio(1,'CLOSED').check();await load('progressFile',draft.data);await expect(el('replace')).toBeVisible();
  await page.keyboard.press('Escape');await expect(radio(1,'CLOSED')).toBeChecked();
  const invalid=[d=>d.pack='bad',d=>d.at='A99',d=>d.entries.pop(),d=>d.entries[1].id='A01',d=>d.entries[1].eyes[0]='constructor',d=>d.entries[1].notes[0]='a'.repeat(241),d=>d.entries[1].notes[0]='C:/foo',d=>d.schema='r67-eyes-v1',d=>d.entries[1].notes[0]='a'.repeat(100001)];
  for(const edit of invalid){const d=structuredClone(draft.data);edit(d);await load('progressFile',d);
    await page.waitForFunction(()=>document.getElementById('resume').disabled===false);
    await expect(el('feedback')).toContainText('未载入');await expect(el('replace')).toBeHidden();await expect(radio(1,'CLOSED')).toBeChecked()}
  await load('progressFile',draft.data);await page.locator('button[value=confirm]').click();
  await expect(el('jump')).toHaveValue('A07');await expect(radio(0,'UNKNOWN')).toBeChecked();
  await expect(page.locator('textarea').first()).toHaveValue('模拟测试');await expect(el('save')).toBeDisabled();
  await el('prev').click();await el('next').click();await expect(radio(0,'UNKNOWN')).toBeChecked();
  for(const [i,row] of evidence.rows.entries()){
    if(i===12)await page.setViewportSize({width:390,height:844});
    await el('jump').selectOption(row.id);
    await page.locator('main img').evaluateAll(imgs=>Promise.all(imgs.map(i=>i.decode())));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await radio(0,'UNKNOWN').check();await expect(el('save')).toBeDisabled();await radio(1,'OPEN').check();
  }
  const completeDraft=await capture('pause');const ballot=await capture('save');
  assert.match(ballot.filename,/^R67-/);assert.equal(ballot.data.pack,evidence.pack);assert.equal(ballot.data.schema,'r67-eyes-v1');
  assert.deepEqual(ballot.data.entries,completeDraft.data.entries);
  await page.goto(local('verification/r67-culling/compare.html'));
  for(const d of [draft,completeDraft]){await load('file',d.data);await expect(el('error')).toContainText('未载入');await expect(el('status')).toContainText('尚未')}
  await load('file',ballot.data);await expect(el('status')).toContainText('载入 48 眼');assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'passed',images:87,faces:24,invalidDrafts:invalid.length,draftAsFinalRejected:2,independentRatings:0,errors}));
}finally{
  await browser?.close();
  const dir=fs.realpathSync(temp);
  if(path.dirname(dir)===fs.realpathSync(path.join(root,'.run')) && /^r77-reader-[\w-]{6}$/.test(path.basename(dir)))fs.rmSync(dir,{recursive:true,maxRetries:3});
}
