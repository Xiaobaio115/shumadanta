import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
export async function verifySkinRange(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,restart,projectId,pair,fixtures}=ctx;
  const evidence=report.skinRange={scope:'Manual sampled chroma constraints; not semantic skin segmentation',downloads:[],samples:[]};
  let saved;
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null')?.recipe??null,pair.id);
  const recipe=async()=>await draft()??(await api('/photos/'+pair.id)).currentRevision.recipe;
  const first=async()=> (await recipe()).localAdjustments[0].params.skinRange;
  const marker=()=>page.locator('.original-pane').getByRole('button',{name:'移动肤色取样点',exact:true});
  async function request(route,body,version) {
    const {nonce}=await api('/system/bootstrap');
    const response=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':'"'+version+'"'})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const payload=await response.json();assert.ok(response.ok,route+': '+JSON.stringify(payload));return payload.data;
  }
  const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},90000);
  async function exported(photo,pid,name) {
    const batch=await request('/export-batches',{projectId:pid,items:[{photoId:photo.id,revisionId:photo.currentRevisionId}],options:{format:'PNG',quality:95}});
    const job=await finished(batch.items[0].jobId), artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact);
    const res=await fetch(base+artifact.url);assert.equal(res.status,200);const bytes=Buffer.from(await res.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
    const output=path.join(runDir,name+'.png');fs.writeFileSync(output,bytes);evidence.downloads.push({path:output,artifact,revisionId:photo.currentRevisionId});return output;
  }
  async function locate(){const b=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await b.isVisible())await b.click();}
  async function result(){const b=page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true});if(await b.isVisible())await b.click();await expect.poll(()=>page.locator('.canvas-badges .spin').count(),{timeout:90000}).toBe(0);await loaded();}
  function pixels(manifest,name) {
    manifest.comparison=path.join(runDir,name+'-comparison.png');const file=path.join(runDir,name+'-pixels.json');fs.writeFileSync(file,JSON.stringify(manifest,null,2));
    const v=spawnSync(python,[path.join(root,'scripts/verify-skin-range-download.py'),file],{encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(v.status,0,v.stderr+v.stdout);return JSON.parse(v.stdout);
  }
  async function compareExport(photo,pid,source,name) {
    const r=photo.currentRevision.recipe;
    const output=await exported(photo,pid,name+'-sampled');
    const ref=structuredClone(r);for(const l of ref.localAdjustments)if(l.params.skinRange)l.params.skinRange.enabled=false;
    const referencePhoto=(await request('/photos/'+photo.id+'/revisions',{parentId:photo.currentRevisionId,recipe:ref,label:'验收参考：关闭肤色取样约束'},photo.version)).photo;
    const reference=await exported(referencePhoto,pid,name+'-reference');
    const record={photoId:photo.id,recipe:r,output,reference,source:source.path,sourceSha256:source.sha256};record.pixels=pixels(record,name);return record;
  }
  await check('R10 旧配方保持无取样字段，主动开启后显示准确取样点',async()=>{
    const caps=await api('/system/capabilities');assert.equal(caps.tools.find(t=>t.toolId==='SKIN_RANGE')?.availability,'READY');assert.equal(await first(),undefined);
    await page.getByLabel('启用肤色取样约束',{exact:true}).check();await expect.poll(first).toMatchObject({version:1,enabled:true,tolerance:.08,softness:.5});await locate();await expect(marker()).toBeVisible();
    const p=await first(),frame=await page.getByTestId('mask-image-frame').boundingBox(),m=await marker().boundingBox();assert.ok(frame&&m);assert.ok(Math.abs(m.x+m.width/2-frame.x-p.sampleX*frame.width)<1);assert.ok(Math.abs(m.y+m.height/2-frame.y-p.sampleY*frame.height)<1);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r10-sample-location.png')});
  });
  await check('R10 画布取样拖动一次提交和撤销，Esc取消，方向键微调',async()=>{
    const before=await first();await page.getByRole('button',{name:'在照片上取样',exact:true}).click();const frame=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(frame);
    const x=frame.x+(before.sampleX+.015)*frame.width,y=frame.y+(before.sampleY+.02)*frame.height;
    await page.mouse.move(x-5,y-4);await page.mouse.down();await page.mouse.move(x,y,{steps:4});assert.deepEqual(await first(),before);await page.mouse.up();await expect.poll(async()=>Math.abs((await first()).sampleX-(before.sampleX+.015))).toBeLessThan(.002);
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(first).toEqual(before);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();const after=await first();
    const b=await marker().boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+30,b.y+20,{steps:4});await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await first(),after);
    await marker().press('ArrowRight');await expect.poll(async()=>(await first()).sampleX).toBeCloseTo(after.sampleX+.001,5);
  });
  await check('R10 容差直接进入草稿和精确预览，第二个人像层保持独立',async()=>{
    const second=structuredClone((await recipe()).localAdjustments[1]);await result();
    await page.getByLabel('草稿预览质量',{exact:true}).selectOption('EXACT');
    await page.getByLabel('色度容差数值',{exact:true}).fill('4');await page.getByLabel('范围过渡数值',{exact:true}).fill('55');await expect.poll(first).toMatchObject({tolerance:.04,softness:.55});
    await expect.poll(()=>page.locator('.canvas-badges .spin').count(),{timeout:90000}).toBe(0);await loaded();assert.deepEqual((await recipe()).localAdjustments[1],second);
    await expect(page.getByTestId('preview-quality-current')).toHaveText('当前：精确');await page.screenshot({animations:'disabled',path:path.join(runDir,'r10-studio-result.png')});
  });
  await check('R10 跨模式、刷新、切照片恢复草稿与取样位置',async()=>{
    const before=await recipe();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByLabel('色度容差数值',{exact:true})).toHaveValue('4');
    await page.reload({waitUntil:'networkidle'});await page.getByRole('button',{name:'恢复草稿',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect.poll(recipe).toEqual(before);
    await page.getByRole('button',{name:'打开 face-empty.png',exact:true}).first().click();await loaded();await expect(marker()).toHaveCount(0);
    await page.getByRole('button',{name:'打开 face-pair.png',exact:true}).first().click();await expect.poll(recipe).toEqual(before);await page.getByRole('button',{name:'美颜',exact:true}).click();await result();await page.screenshot({animations:'disabled',path:path.join(runDir,'r10-creative-result.png')});
  });
  await check('R10 保存版本与冻结PNG导出，独立验证异色区域零变化',async()=>{
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存');saved=await api('/photos/'+pair.id);evidence.recipe=saved.currentRevision.recipe;
    evidence.pair=await compareExport(saved,projectId,fixtures['face-pair.png'],'r10-pair');return evidence.pair.pixels;
  });
  await check('R10 历史恢复及服务重启保留取样配置',async()=>{
    await page.reload({waitUntil:'networkidle'});await loaded();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'编辑历史',exact:true}).click();
    await page.locator('.history-tree button').filter({has:page.locator('strong',{hasText:new RegExp('^版本 '+saved.currentRevision.seq+' ·')})}).click();await expect.poll(async()=>(await api('/photos/'+pair.id)).currentRevisionId).toBe(saved.currentRevisionId);
    await restart();assert.deepEqual((await api('/photos/'+pair.id)).currentRevision.recipe,evidence.recipe);await page.reload({waitUntil:'networkidle'});await loaded();await page.getByRole('button',{name:'人像精修',exact:true}).click();await expect(page.getByLabel('启用肤色取样约束',{exact:true})).toBeChecked();await expect(page.getByLabel('色度容差数值',{exact:true})).toHaveValue('4');
  });
  const sampleRoot=path.join(root,'verification/r10-samples'),sources=JSON.parse(fs.readFileSync(path.join(sampleRoot,'sources.json'),'utf8'));
  let sampleProject,photos;
  await check('R10 扩充三张独立公开人像样本并隔离导入',async()=>{
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R10 人像色度约束质量检查');await page.locator('input[type=file]').setInputFiles(sources.images.map(s=>path.join(sampleRoot,s.normalizedFile)));
    const created=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();sampleProject=(await(await created).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:90000});photos=await until(async()=>{const p=(await api('/projects/'+sampleProject+'/photos')).items;return p.length===3&&p.every(x=>x.importState==='READY')&&p;},90000);await page.getByRole('button',{name:'完成',exact:true}).click();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();return {projectId:sampleProject,photos:photos.length};
  });
  for (const source of sources.images) await check('R10 真实人像检测、取样、PNG及局部范围验证 '+source.id,async()=>{
    const photo=photos.find(p=>p.displayName===source.normalizedFile);await page.getByRole('button',{name:'打开 '+source.normalizedFile,exact:true}).first().click();await loaded();const portraitTab=page.getByRole('button',{name:'人像精修',exact:true});if(await portraitTab.getAttribute('aria-expanded')!=='true')await portraitTab.click();await page.getByRole('button',{name:'检测人脸',exact:true}).click();await expect(page.getByLabel('选择人脸 1',{exact:true})).toBeVisible({timeout:90000});await page.getByLabel('选择人脸 1',{exact:true}).check();await page.getByRole('button',{name:'创建柔肤选区',exact:true}).click();
    await page.getByLabel('启用肤色取样约束',{exact:true}).check();await page.getByLabel('色度容差数值',{exact:true}).fill('4');await page.getByLabel('柔肤强度数值',{exact:true}).fill('55');await result();await page.getByLabel('草稿预览质量',{exact:true}).selectOption('EXACT');await result();
    await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存');const savedPhoto=await api('/photos/'+photo.id);const file=path.join(sampleRoot,source.normalizedFile);
    const record=await compareExport(savedPhoto,sampleProject,{path:file,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')},'r10-'+source.id);record.sourceMetadata=source;record.detection=await api('/photos/'+photo.id+'/face-detections');evidence.samples.push(record);await page.screenshot({animations:'disabled',path:path.join(runDir,'r10-'+source.id+'-studio.png')});return record.pixels;
  });
}
