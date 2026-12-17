// Reproduce the original real-photo selection, then exercise the shared background editor.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root} from './environment.mjs';
const read=file=>fs.readFileSync(path.resolve(root,file),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const receipt={"file": ".run/r43-reliability-fff8b646-639e-4a13-b00e-70ed454e2ee0/report.json", "sha256": "7efd26a48af49c76e504851afc58840c486f4601ac2027574b7d434355be7c7a"};
assert.equal(hash(read(receipt.file)),receipt.sha256);
process.argv[2]=path.resolve(root,receipt.file);
const source=read('scripts/verify-r52-coffee-stroke-ui.mjs');
assert.equal(hash(source),'6d5bec4863859f5ce3a96382822ae73520bfd6fdbe19a2688bc4859d07b35fd1');
const original=JSON.parse(read('verification/R80-SUPPLEMENT.json')).workflows.coffee;
assert.equal(hash(read(original.file)),original.sha256);
const begin=source.indexOf(" await check('C05 actual-photo");
const end=source.indexOf('assert.equal(report.checks.length,5);',begin);
assert.ok(begin>0&&end>begin);
const extra=`
 const original=${JSON.stringify(original)};
 const old=JSON.parse(fs.readFileSync(path.join(root,original.file),'utf8'));
 assert.notEqual(old.build.jarSha256,report.build.jarSha256);
 assert.deepEqual(corrected,old.checks[3].result.mask);assert.equal(corrected.feather,.02);
 report.sharedSetup=4;report.reference=original;
 const field=name=>page.getByLabel(name,{exact:true});
 const button=name=>page.getByRole('button',{name,exact:true});
 const set=async(name,v)=>{await field(name).fill(v);await field(name).press('Tab');};
 const finishMask=async()=>{
  await button('完成范围编辑，查看结果').click();
  if(!await field('背景模式').isVisible())await button('手动背景').click();
  await expect(field('背景模式')).toBeVisible();
 };
 const save=async(name,mode,color,feather=.02)=>{
  if(await field('背景模式').inputValue()!==mode)await field('背景模式').selectOption(mode);
  if(color)await set('背景颜色十六进制',color);
  await until('background applied',async()=>{const b=(await recipe()).background;return b.mode===mode&&(!color||b.color.toUpperCase()===color);},15000);
  const expected=await recipe();assert.equal(expected.localAdjustments.length,1);
  assert.equal(expected.background.foregroundMaskId,expected.localAdjustments[0].id);
  assert.deepEqual(expected.localAdjustments[0].mask,{...corrected,feather});
  await button('保存版本').click();await until('saved background',async()=>{
   const p=await read('/photos/'+photoId);if(p.currentRevisionId===savedRevision)return false;
   assert.deepEqual(p.currentRevision.recipe,expected);savedRevision=p.currentRevisionId;return true;
  },15000);
  await expect(page.locator('.save-status')).toHaveText('已保存');
  await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});await image();
  const file=path.join(run,name+'.json');fs.writeFileSync(file,JSON.stringify(expected,null,2));await screenshot(name+'-ui');
  const exp=await exportPng(name);assert.equal(exp.revisionId,savedRevision);return {...exp,recipe:rel(file),recipeSha256:hash(file)};
 };
 await check('B01 export selection as transparent PNG',async()=>{
  await finishMask();beforeExport=await save('transparent','TRANSPARENT');return beforeExport;
 });
 await check('B02 same selection on white and black then restore transparency',async()=>{
  const white=await save('white','SOLID','#FFFFFF'),black=await save('black','SOLID','#000000');
  const restore=await save('restore','TRANSPARENT');return {white,black,restore,comparison:compareExports(beforeExport,restore)};
 });
 await check('B03 change feather to zero without losing holes, export and restore',async()=>{
  const edit=async value=>{
   await button('编辑背景保留区域').click();await openMasks();await set('套索羽化数值',value);
   await until('feather',async()=> (await polygon()).feather===Number(value)/100,12000);await finishMask();
  };
  await edit('0');const sharp=await save('sharp','TRANSPARENT',null,0);
  await edit('2');const soft=await save('soft','TRANSPARENT');return {sharp,soft,comparison:compareExports(beforeExport,soft)};
 });
 await check('B04 change native radius in studio and undo each shortcut without changing geometry',async()=>{
  await button('编辑背景保留区域').click();await openMasks();
  const readout=page.getByTestId('lasso-radius');await expect(readout).toHaveText('原图半径 8 px');
  const group=page.getByRole('group',{name:'套索羽化快捷设置'});
  await expect(group).toBeVisible();await group.scrollIntoViewIfNeeded();await screenshot('radius-controls');
  const results=[];
  for(const px of [0,2,1]){
   const before=await recipe(),b=button('套索羽化 '+px+' 像素');await b.click();
   await expect(readout).toHaveText('原图半径 '+px+' px');await expect(b).toHaveAttribute('aria-pressed','true');
   await expect.poll(polygon).toEqual({...corrected,feather:px/400});const after=await recipe();
   await assertUndo(before,after);await expect(readout).toHaveText('原图半径 '+px+' px');results.push(px);
  }
  await expect(field('套索羽化数值')).toHaveValue('0.25');await screenshot('one-pixel-controls');
  await finishMask();const transparent=await save('one-pixel','TRANSPARENT',null,.0025);
  const white=await save('one-white','SOLID','#FFFFFF',.0025),black=await save('one-black','SOLID','#000000',.0025);
  const restored=await save('one-restored','TRANSPARENT',null,.0025);beforeExport=transparent;
  return {results,transparent,white,black,restored,comparison:compareExports(transparent,restored)};
 });
 await check('B05 recover background recipe after restart and re-export',async()=>{
  const expected=await recipe();await stop();await start();await page.reload();await image();
  assert.deepEqual((await read('/photos/'+photoId)).currentRevision.recipe,expected);assert.deepEqual(await recipe(),expected);
  const after=await exportPng('restart');assert.equal(after.revisionId,savedRevision);assert.deepEqual(report.pageErrors,[]);
  return {after,comparison:compareExports(beforeExport,after)};
 });
 assert.equal(report.checks.length,9);`;
const code=(source.slice(0,begin).replace("await screenshot('coffee-easy-mode')","await expect(page.getByTestId('lasso-radius')).toHaveCount(0);await screenshot('coffee-easy-mode')")+extra+source.slice(end+'assert.equal(report.checks.length,5);'.length))
 .replace("'r52-coffee-stroke-ui-'","'r81-coffee-background-'")
 .replace(/scope:'Actual coffee-photo UI:.*',/,"scope:'Coffee photo selection, transparent, white and black export, feather and restart',");
const tmp=path.join(root,'scripts','.r81-bg-'+randomUUID()+'.mjs');
fs.writeFileSync(tmp,code,{flag:'wx'});
try{await import(pathToFileURL(tmp).href);}finally{fs.unlinkSync(tmp);}
