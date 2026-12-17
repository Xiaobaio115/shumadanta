import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const base=fs.readFileSync(new URL('./verify-r80-eyes-host.mjs',import.meta.url));
assert.equal(createHash('sha256').update(base).digest('hex'),'f64a31a002b158de9a91fd3ceae016fd2120e8067d2087f3c4b930149f3299df');
let source=base.toString().replaceAll('R80','R82').replace('r80-eyes-live-46042169-17cf-4e41-b558-bf5bbee0ef0c','r82-eyes-live-9635ed6c-6a23-444c-9620-a84734fa1d5f');
const extra=`
 await expect(el('different')).toContainText('48 眼');
 await el('different').click();await expect(notes.first()).toBeFocused();
 await el('different').click();await expect(notes.last()).toBeFocused();
 await selects.last().selectOption('OPEN');await expect(el('different')).toContainText('47 眼');
 await selects.last().selectOption('UNKNOWN');
 // Only simulate a missing JPEG inside this page. All original photos stay untouched.
 await page.evaluate(()=>{window.decodeBefore=HTMLImageElement.prototype.decode;const target=url(slides[0].face);HTMLImageElement.prototype.decode=function(){return this.src.endsWith(target)?Promise.reject(Error('test-only')):window.decodeBefore.call(this)};failed()});
 await expect(el('save')).toBeEnabled();const interrupted=await save();
 assert.equal(interrupted.complete,false);assert.deepEqual(interrupted.missing,[rows[0].id]);
 assert.deepEqual(interrupted.entries,finished.entries);await expect(el('error')).toContainText(rows[0].id);
 await page.reload();await load('file',ballot);await expect(el('resume')).toBeEnabled();await load('resume',interrupted);
 await expect(el('status')).toContainText('48 / 48');assert.deepEqual(await save(),finished);
 await selects.first().selectOption('');await page.evaluate(()=>failed());const incomplete=await save();assert.equal(incomplete.complete,false);assert.equal(incomplete.entries[0].eyes[0],null);assert.equal(incomplete.entries[0].notes[0],'复核模拟');
`;
assert.ok(source.includes('assert.deepEqual(errors,[]);'));
source=source.replace('assert.deepEqual(errors,[]);',extra+'assert.deepEqual(errors,[]);').replace('roundTrips:2','roundTrips:3,missingRecovery:true,disagreementNavigation:true');
const temp=new URL(`.r82-host-${randomUUID()}.mjs`,import.meta.url);
fs.writeFileSync(temp,source,{flag:'wx'});
try{await import(temp.href)}finally{fs.unlinkSync(temp)}
