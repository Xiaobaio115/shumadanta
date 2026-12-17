// Observe the actual breakpoint transition before using the library toggle.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
const base=fs.readFileSync(new URL('./verify-r43-library-live.mjs',import.meta.url));
assert.equal(createHash('sha256').update(base).digest('hex'),'1fb4e5e4131cb7495d524a7b27608906f5891a6d16a459cc2120d56ed366e5c0');
const marker="await page.setViewportSize({width,height});await library();";
assert.equal(base.toString().split(marker).length,2);
const script=base.toString().replace('r43-library-live-','r82-library-live-').replace(marker,`await page.setViewportSize({width,height});
      if(width<1180){
        await expect(page.getByRole('button',{name:'显示图库',exact:true})).toHaveAttribute('aria-pressed','false');
        await expect(page.locator('.library-panel')).toHaveCount(0);
      }
      await library();
      await expect(page.getByRole('button',{name:'显示图库',exact:true})).toHaveAttribute('aria-pressed','true');`);
const temp=new URL(`.r82-library-${randomUUID()}.mjs`,import.meta.url);
fs.writeFileSync(temp,script,{flag:'wx'});
try{await import(temp.href)}finally{fs.unlinkSync(temp)}
