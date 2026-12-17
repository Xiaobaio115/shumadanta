import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { root, python } from './environment.mjs';

const { chromium, expect } = createRequire(path.join(root,'frontend/package.json'))('@playwright/test');
const kit = path.resolve(process.argv[2]);
const run = path.join(root,'.run','r43-eye-ballot-smoke-'+randomUUID());
fs.mkdirSync(run);
Object.assign(process.env, {TEMP:run,TMP:run,TMPDIR:run});
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const page = await browser.newPage({offline:true,acceptDownloads:true});
  const requests = [], errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  page.on('request', r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
  await page.goto(pathToFileURL(path.join(kit,'阅片.html')).href);
  const save = page.getByRole('button',{name:'导出复核记录'});
  const unknown = name=>page.getByRole('group',{name}).getByRole('radio',{name:'无法判断'});
  await expect(save).toBeDisabled();
  for(let i=0;i<11;i++){
    await expect(page.locator('img')).toBeVisible();
    assert.ok(await page.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth>50;}));
    for(const side of ['画面左眼','画面右眼'])await unknown(side).check();
    if(i<10)await page.getByRole('button',{name:'下一张'}).click();
  }
  await page.getByRole('button',{name:'上一张'}).click();await expect(unknown('画面右眼')).toBeChecked();
  const pending=page.waitForEvent('download'); await save.click(); const download=await pending;
  const ballot=path.join(run,'SYNTHETIC-test-answers.json');await download.saveAs(ballot);
  const key=path.join(run,'key.json');fs.copyFileSync(path.join(kit,'key.json'),key);
  const inputs=JSON.parse(fs.readFileSync(ballot,'utf8'));assert.equal(Object.keys(inputs.answers).length,11);
  const compare=file=>spawnSync(python,['-B','-X','utf8',path.join(root,'scripts/r43-eye-ballot.py'),'--compare',key,file],{encoding:'utf8',windowsHide:true});
  const ok=compare(ballot);assert.equal(ok.status,0,ok.stderr);const res=JSON.parse(fs.readFileSync(ok.stdout.trim(),'utf8'));
  assert.equal(res.rows.length,22);assert.ok(res.rows.every(x=>x.review==='UNKNOWN'));assert.equal(res.stageClosure,false);
  assert.equal(Object.values(res.hintsByReaderLabel.UNKNOWN).reduce((sum,n)=>sum+n,0),22);
  assert.deepEqual(res.hintsByReaderLabel.CLOSED,{});
  const duplicate=path.join(run,'duplicate.json');
  fs.writeFileSync(duplicate,JSON.stringify(inputs).replace('"P01":','"P01":["OPEN","OPEN"],"P01":'));
  assert.notEqual(compare(duplicate).status,0);
  for(const [name,alter] of [['incomplete',o=>{delete o.answers.P01;}],['wrong-pack',o=>{o.pack='other';}],['invalid-answer',o=>{o.answers.P02[1]='';}]]){
    const data=structuredClone(inputs);alter(data);const file=path.join(run,name+'.json');fs.writeFileSync(file,JSON.stringify(data));assert.notEqual(compare(file).status,0);
  }
  assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
  fs.writeFileSync(path.join(run,'report.json'),JSON.stringify({status:'passed',scope:'synthetic smoke only',offline:true,targets:11,eyeAnswers:22,invalidFilesRejected:4,humanReviewReceived:false,ballotKit:path.relative(root,kit)},null,2));
  console.log(run);
} finally {await browser.close();}
