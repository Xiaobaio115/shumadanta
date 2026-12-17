import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {root, python} from './environment.mjs';
const base='http://127.0.0.1:8080';
export async function verifyFaces(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,closeDialog,restart}=ctx;
  const evidence=report.faces={scope:'Real local CPU YuNet candidates, user-confirmed editable retouch masks; not skin segmentation',detections:[],downloads:[]};
  let projectId,photos,fixtures,pair,saved,initial;
  async function post(route,body) {
    const {nonce}=await api('/system/bootstrap');
    const r=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID()},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const p=await r.json();assert.ok(r.ok,route+': '+JSON.stringify(p));return p.data;
  }
  async function detection(photoId) {
    const t=await post('/photos/'+photoId+'/face-detections',{});
    const result=await until(async()=>{const v=await api('/photos/'+photoId+'/face-detections/'+t.jobId);if(['FAILED','CANCELLED'].includes(v.state))throw Error(JSON.stringify(v));return v.state==='SUCCEEDED'&&v;},90000);
    assert.equal(result.detection.version,'yunet-face-v1');assert.equal(result.detection.modelSha256,'8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4');
    evidence.detections.push(result);return result;
  }
  const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},90000);
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),pair.id);
  const layers=async()=> (await draft())?.recipe.localAdjustments??[];
  await check('R8 独立项目导入公开人像、双人、无脸和EXIF样片',async()=>{
    const made=spawnSync(python,[path.join(root,'scripts/make-face-fixtures.py'),path.join(runDir,'face-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R8 本地人脸定位验收');await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(f=>f.path));
    const created=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await created).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:90000});photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===4&&p.every(x=>x.importState==='READY')&&p;},90000);await page.getByRole('button',{name:'完成',exact:true}).click();
    pair=photos.find(p=>p.displayName==='face-pair.png');initial=await api('/photos/'+pair.id);
    const caps=await api('/system/capabilities');assert.equal(caps.tools.find(t=>t.toolId==='FACE_DETECT')?.availability,'READY');assert.equal(caps.tools.find(t=>t.toolId==='AI_BEAUTIFY')?.implementationState,'PLANNED');return {projectId,photoId:pair.id};
  });
  await check('R8 真实模型单人/无脸/EXIF归一检测，原图和版本不变',async()=>{
    for(const [name,count,dimensions] of [['face-portrait.png',1,[512,512]],['face-empty.png',0,[512,512]],['face-oriented.jpg',1,[512,640]]]) {
      const p=photos.find(p=>p.displayName===name);const before=await api('/photos/'+p.id);const result=await detection(p.id);assert.equal(result.detection.faces.length,count,name);assert.deepEqual([result.detection.width,result.detection.height],dimensions);assert.equal(result.detection.sourceSha256,fixtures[name].sha256);
      const after=await api('/photos/'+p.id);assert.equal(after.currentRevisionId,before.currentRevisionId);assert.equal(after.version,before.version);
    }return {counts:[1,0,1],exifDimensions:[512,640],noRecipeMutation:true};
  });
  await check('R8 专业画布显示两张脸的位置，确认前不改草稿',async()=>{
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'打开 face-pair.png',exact:true}).first().click();await loaded();await page.getByRole('button',{name:'人像精修',exact:true}).click();
    const before=await draft();await page.getByRole('button',{name:'检测人脸',exact:true}).click();await expect(page.getByLabel('选择人脸 1',{exact:true})).toBeVisible({timeout:90000});await expect(page.getByLabel('选择人脸 2',{exact:true})).toBeVisible();await expect(page.getByTestId('face-candidate-overlay')).toBeVisible();assert.deepEqual(await draft(),before);
    const detected=await api('/photos/'+pair.id+'/face-detections');assert.equal(detected.state,'SUCCEEDED');assert.equal(detected.detection.faces.length,2);assert.equal(detected.detection.sourceSha256,fixtures['face-pair.png'].sha256);evidence.detections.push(detected);
    const image=await page.getByTestId('mask-image-frame').boundingBox();assert.ok(image);evidence.candidatePositions=[];
    for(const face of detected.detection.faces){
      const box=await page.locator('[data-face-id="'+face.id+'"]').boundingBox();assert.ok(box);const expected={x:image.x+face.x*image.width,y:image.y+face.y*image.height,width:face.width*image.width,height:face.height*image.height};
      for(const key of ['x','y','width','height'])assert.ok(Math.abs(box[key]-expected[key])<1,'Candidate coordinate mismatch: '+face.id+' '+key);
      evidence.candidatePositions.push({id:face.id,box,expected});
    }
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r8-studio-face-candidates.png')});
  });
  await check('R8 多人确认一次加入两个选区，单次撤销和重做',async()=>{
    await page.getByLabel('选择人脸 1',{exact:true}).check();await page.getByLabel('选择人脸 2',{exact:true}).check();await page.getByRole('button',{name:'创建柔肤选区',exact:true}).click();await expect.poll(async()=>(await layers()).length).toBe(2);
    for(const l of await layers()){assert.equal(l.kind,'LOCAL_RETOUCH');assert.equal(l.mask.kind,ctx.protection?'PROTECTED_RADIAL':'RADIAL');}
    await expect(page.locator('.original-pane').getByRole('button',{name:'移动蒙版',exact:true})).toBeVisible();await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(async()=>(await layers()).length).toBe(0);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await expect.poll(async()=>(await layers()).length).toBe(2);
  });
  await check('R8 自动生成的选区可移动，跨模式共享并实时调强度',async()=>{
    await page.getByRole('button',{name:'定位并编辑蒙版',exact:true}).click();const before=await layers();const move=page.locator('.original-pane').getByRole('button',{name:'移动蒙版',exact:true});await move.press('ArrowRight');await expect.poll(async()=>JSON.stringify(await layers())).not.toBe(JSON.stringify(before));
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await page.getByLabel('柔肤强度数值',{exact:true}).fill('65');await page.getByLabel('柔肤强度数值',{exact:true}).press('Tab');await expect.poll(async()=> (await layers()).some(l=>l.params.amount===.65)).toBe(true);
    const finish=page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true});if(await finish.isVisible())await finish.click();await expect.poll(async()=>await page.locator('.canvas-badges .spin').count(),{timeout:90000}).toBe(0);await loaded();await page.screenshot({animations:'disabled',path:path.join(runDir,'r8-creative-retouch.png')});
  });
  await check('R8 自动选区保存正式版本并真实下载PNG',async()=>{
    await page.getByRole('button',{name:'保存版本',exact:true}).click();saved=await until(async()=>{const p=await api('/photos/'+pair.id);return p.currentRevisionId!==initial.currentRevisionId&&p;});assert.equal(saved.currentRevision.recipe.localAdjustments.length,2);await expect(page.locator('.save-status')).toHaveText('已保存');
    await page.getByRole('button',{name:'清空',exact:true}).click();await page.getByRole('button',{name:'打开 face-pair.png',exact:true}).first().click();await loaded();await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await response).json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].revisionId,saved.currentRevisionId);const job=await finished(batch.items[0].jobId);const artifact=job.artifacts.find(a=>a.role==='EXPORT');const link=page.locator('a[href*="'+artifact.id+'"]');await expect(link).toBeVisible({timeout:30000});
    const pending=page.waitForEvent('download');await link.click();const download=await pending;assert.equal(await download.failure(),null);const output=path.join(runDir,'r8-face-retouch-export.png');await download.saveAs(output);await closeDialog();
    const m={source:fixtures['face-pair.png'].path,sourceSha256:fixtures['face-pair.png'].sha256,output};const manifest=path.join(runDir,'face-download.json');fs.writeFileSync(manifest,JSON.stringify(m));const checked=spawnSync(python,[path.join(root,'scripts/verify-face-download.py'),manifest],{encoding:'utf8',windowsHide:true});assert.equal(checked.status,0,checked.stderr);evidence.downloads.push({...m,verification:JSON.parse(checked.stdout)});return evidence.downloads[0].verification;
  });
  await check('R8 检测记录重启可读，原照片字节与已保存版本保持',async()=>{
    const record=evidence.detections[0];await restart();const restored=await api('/photos/'+record.photoId+'/face-detections/'+record.jobId);assert.deepEqual(restored,record);assert.equal((await api('/photos/'+pair.id)).currentRevisionId,saved.currentRevisionId);
    for(const f of Object.values(fixtures))assert.equal(createHash('sha256').update(fs.readFileSync(f.path)).digest('hex'),f.sha256);
    await page.reload({waitUntil:'networkidle'});await loaded();return {recordPersisted:true,revisionId:saved.currentRevisionId};
  });
  return {projectId,pair,fixtures,saved};
}
