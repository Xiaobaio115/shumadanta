import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export async function verifyPreviewOrder({page, expect, root, run, base, read, until, check, hash, image, python}) {
  const input = path.join(root,'assets/samples/coffee.png');
  const sourceHash = hash(input);
  const fixtures = path.join(run,'fixtures');
  fs.mkdirSync(fixtures);
  const generated = spawnSync(python,['-B','-X','utf8','-c',`
from pathlib import Path
from PIL import Image, ImageDraw
import sys
with Image.open(sys.argv[1]) as src: base=src.convert('RGB'); base.thumbnail((300,200))
for n in range(20):
    im=base.copy(); ImageDraw.Draw(im).rectangle((4,4,14,14),fill=(80+n*6,60,45))
    im.save(Path(sys.argv[2])/f'coffee-{n+1:02d}.png')`,input,fixtures],{encoding:'utf8',windowsHide:true});
  assert.equal(generated.status,0,generated.stderr);
  const files = fs.readdirSync(fixtures).sort().map(f=>path.join(fixtures,f));
  const inputs = files.map(hash);
  assert.equal(new Set(inputs).size,20);
  const button = name => page.getByRole('button',{name,exact:true});
  await page.goto(base+'/');
  await button('新建项目并导入').click();
  const dialog = page.getByRole('dialog',{name:'导入照片'});
  await dialog.getByLabel('项目名称',{exact:true}).fill('滤镜草稿顺序验收');
  await dialog.locator('input[type=file]').setInputFiles(files);
  const posted = page.waitForResponse(r=>r.url().endsWith('/imports') && r.request().method()==='POST');
  await dialog.getByRole('button',{name:'导入照片',exact:true}).click();
  const res = await posted;
  assert.ok(res.ok());
  const imported = (await res.json()).data;
  assert.deepEqual(imported.rejected,[]);
  assert.equal(new Set(imported.photoIds).size,20);
  const projectId = new URL(res.url()).pathname.split('/')[4];
  for (const id of imported.ingestJobIds) await completed(id);
  await dialog.getByRole('button',{name:'完成',exact:true}).click();
  async function completed(id) {
    return until('successful job '+id, async () => {
      const j = await read('/jobs/'+id);
      assert.ok(!['FAILED','CANCELLED'].includes(j.state),j.state);
      return j.state === 'SUCCEEDED' && j;
    });
  }
  for (const [i,id] of imported.photoIds.entries()) {
    const mode = i % 2 ? 'studio' : 'creative';
    await check(`${mode} filter discards old result on photo ${i+1}`,async () => {
      await page.goto(base+'/#/'+mode+'/'+projectId+'?photoId='+id);
      await image();
      if (mode === 'creative') await page.getByRole('region',{name:'轻松创作工具'}).getByRole('button',{name:'滤镜',exact:true}).click();
      const panel = page.locator('.color-looks-panel');
      if (mode === 'studio' && !await panel.isVisible()) await page.getByText('调色建议与滤镜',{exact:true}).click();
      const revision = (await read('/photos/'+id)).currentRevisionId;
      const selector = '[data-testid="result-image-frame"] img';
      await page.evaluate(sel=>{
        window.previewSample?.observer.disconnect();
        const urls=[];
        const sample=()=>{const url=document.querySelector(sel)?.getAttribute('src'); if(url && url!==urls.at(-1))urls.push(url);};
        const observer=new MutationObserver(records=>{
          for (const rec of records) if(rec.type==='attributes' && rec.target.matches(sel) && rec.oldValue) urls.push(rec.oldValue);
          sample();
        });
        observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['src'],attributeOldValue:true,childList:true});
        sample(); window.previewSample={urls,observer};
      },selector);
      const ticket = () => page.waitForResponse(r=>r.url().endsWith('/photos/'+id+'/draft-previews') && r.request().method()==='POST');
      let unblock, heldJob;
      const gate = new Promise(resolve=>{unblock=resolve;});
      const jobs = '**/api/v1/jobs/*';
      const holdOlder = async route => {
        if (heldJob || route.request().method()!=='GET') return route.continue();
        const response=await route.fetch();
        const job=(await response.json()).data;
        if(job.type==='PREVIEW' && job.photoId===id && job.request.draftHash && job.state==='SUCCEEDED') {
          heldJob=job;
          await gate;
        }
        await route.fulfill({response});
      };
      await page.route(jobs,holdOlder);
      try {
        const first=ticket();
        await panel.getByRole('button',{name:'暖调日光',exact:true}).click();
        const old=(await (await first).json()).data;
        await until('old completed response held',()=>heldJob?.id===old.jobId,20000);
        const next=ticket();
        const strength=35+i;
        await panel.getByLabel('滤镜强度数值',{exact:true}).fill(String(strength));
        const newest=(await (await next).json()).data;
        const job=await completed(newest.jobId);
        const latestImage=job.artifacts.find(a=>a.role==='PREVIEW');
        const oldImage=heldJob.artifacts.find(a=>a.role==='PREVIEW');
        assert.ok(oldImage && latestImage && oldImage.sha256!==latestImage.sha256);
        const delivered = page.waitForResponse(r=>r.url().endsWith('/jobs/'+old.jobId) && r.request().method()==='GET');
        unblock();
        assert.equal((await (await delivered).json()).data.state,'SUCCEEDED');
        await expect(page.locator(selector).first()).toHaveAttribute('src',new RegExp(latestImage.id),{timeout:20000});
        await image();
        const urls=await page.evaluate(()=>window.previewSample.urls);
        assert.ok(urls.every(url=>!url.includes(oldImage.id)));
        const draft=await page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)),id);
        assert.equal(draft.draftHash,newest.draftHash);
        assert.equal(draft.basisRevisionId,revision);
        assert.ok(Math.abs(draft.recipe.colorNodes[0].params.temperatureOffset-strength*0.0025)<1e-8);
        assert.deepEqual((await read('/photos/'+id+'/revisions')).items.map(r=>r.id),[revision]);
        return {photoId:id,mode,strength,oldJob:old.jobId,latestJob:newest.jobId,oldArtifact:oldImage.id,latestArtifact:latestImage.id,oldPreviewDisplayed:false,versions:1};
      } finally {
        unblock();
        await page.unroute(jobs,holdOlder);
      }
    });
  }
  assert.deepEqual(files.map(hash),inputs);
  assert.equal(hash(input),sourceHash);
}
