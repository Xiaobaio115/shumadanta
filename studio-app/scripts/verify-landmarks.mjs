import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
export async function verifyLandmarks(ctx) {
 const {page,check,api,until,loaded,runDir,report,expect,restart}=ctx;
 const evidence=report.landmarks={scope:'Real CPU 478-point localization, editable ellipses, no semantic skin mask',detections:[],downloads:[]};
 let projectId,photos,pair,fixtures,saved,protectedRecipe;
 const sampleMeta=JSON.parse(fs.readFileSync(path.join(root,'verification/r10-samples/sources.json')));
 const sampleFiles=sampleMeta.images.map(s=>path.join(root,'verification/r10-samples',s.normalizedFile));
 const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 async function post(route,body,version) {
  const {nonce}=await api('/system/bootstrap');const res=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':'"'+version+'"'})},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const json=await res.json();assert.ok(res.ok,route+': '+JSON.stringify(json));return json.data;
 }
 const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},120000);
 const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),pair.id);
 const recipe=async()=> (await draft())?.recipe ?? (await api('/photos/'+pair.id)).currentRevision.recipe;
 async function portraitPanel(){const b=page.getByRole('button',{name:'人像精修',exact:true});if(await b.getAttribute('aria-expanded')!=='true')await b.click();}
 async function result(){const b=page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true});if(await b.isVisible())await b.click();await expect.poll(()=>page.locator('.canvas-badges .spin').count(),{timeout:90000}).toBe(0);await loaded();}
 async function exported(photo,name) {
  const batch=await post('/export-batches',{projectId,items:[{photoId:photo.id,revisionId:photo.currentRevisionId}],options:{format:'PNG',quality:95}});
  const job=await finished(batch.items[0].jobId),artifact=job.artifacts.find(a=>a.role==='EXPORT');assert.ok(artifact);
  const res=await fetch(base+artifact.url);assert.equal(res.status,200);const bytes=Buffer.from(await res.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
  const out=path.join(runDir,name+'.png');fs.writeFileSync(out,bytes);evidence.downloads.push({path:out,artifact,revisionId:photo.currentRevisionId});return out;
 }
 await check('R11 独立项目导入双人、无脸、EXIF与三张真人样片，能力真实可用',async()=>{
  const made=spawnSync(python,[path.join(root,'scripts/make-face-fixtures.py'),path.join(runDir,'r11-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
  await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R11 精细五官定位验收');await page.locator('input[type=file]').setInputFiles([...Object.values(fixtures).map(f=>f.path),...sampleFiles]);
  const created=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await created).json()).data.id;
  await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:90000});photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===7&&p.every(x=>x.importState==='READY')&&p;},90000);await page.getByRole('button',{name:'完成',exact:true}).click();pair=photos.find(p=>p.displayName==='face-pair.png');
  const caps=await api('/system/capabilities');assert.equal(caps.tools.find(t=>t.toolId==='FACE_LANDMARKS')?.availability,'READY');assert.equal(caps.tools.find(t=>t.toolId==='AI_BEAUTIFY')?.implementationState,'PLANNED');return {projectId,count:photos.length};
 });
 await check('R11 真模型三种肤色、双人、无脸和EXIF归一定位，检测不改版本',async()=>{
  for(const p of photos){const before=await api('/photos/'+p.id);const t=await post('/photos/'+p.id+'/face-landmarks',{});await finished(t.jobId);const record=await api('/photos/'+p.id+'/face-landmarks/'+t.jobId),d=record.detection;
   assert.equal(d.version,'mediapipe-landmarks-v1');assert.equal(d.modelSha256,'64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff');assert.equal(d.sourceSha256,before.currentRevision.recipe.source.originalSha256);
   const count=p.displayName==='face-empty.png'?0:p.displayName==='face-pair.png'?2:1;assert.equal(d.faces.length,count,p.displayName);assert.equal(d.skippedFaces,0);for(const f of d.faces){assert.equal(f.mesh.length,478);assert.ok(f.mesh.every(pt=>pt.length===2&&pt.every(v=>Number.isFinite(v)&&v>=0&&v<=1)));}
   if(p.displayName==='face-oriented.jpg')assert.deepEqual([d.width,d.height],[512,640]);assert.equal((await api('/photos/'+p.id)).currentRevisionId,before.currentRevisionId);evidence.detections.push({...record,name:p.displayName});
  }return evidence.detections.map(r=>({name:r.name,faces:r.detection.faces.length,skipped:r.detection.skippedFaces}));
 });
 await check('R11 专业画布显示真实五官轮廓，切换算法与选中前均不改草稿',async()=>{
  await page.goto(base+'/#/studio/'+projectId+'?photoId='+pair.id,{waitUntil:'networkidle'});await loaded();await portraitPanel();const before=await draft();await page.getByLabel('人脸定位方式',{exact:true}).selectOption('FINE');await expect(page.getByLabel('选择人脸 2',{exact:true})).toBeVisible({timeout:90000});await page.getByRole('button',{name:'查看原图候选',exact:true}).click();await expect(page.getByTestId('face-landmark-contours')).toBeVisible();await expect(page.getByTestId('face-landmark-contours').locator('polyline')).toHaveCount(16);assert.deepEqual(await draft(),before);
  const d=evidence.detections.find(r=>r.photoId===pair.id).detection;const lines=await page.getByTestId('face-landmark-contours').locator('polyline').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('points')));
  for(const face of d.faces)assert.ok(lines.some(line=>line.startsWith(face.mesh[10].join(','))));await page.screenshot({path:path.join(runDir,'r11-studio-contours.png'),animations:'disabled'});
 });
 await check('R11 两脸一次创建与撤销，保护椭圆覆盖真实眼眉和嘴唇点',async()=>{
  await page.getByLabel('选择人脸 1',{exact:true}).check();await page.getByLabel('选择人脸 2',{exact:true}).check();await page.getByRole('button',{name:'创建柔肤选区',exact:true}).click();await expect.poll(async()=>(await recipe()).localAdjustments.length).toBe(2);const created=(await recipe()).localAdjustments;
  const d=evidence.detections.find(r=>r.photoId===pair.id).detection;const topology=JSON.parse(fs.readFileSync(path.join(root,'verification/r11-model/connections.json'))).connections;
  const keys=[['FACE_LANDMARKS_RIGHT_EYE','FACE_LANDMARKS_RIGHT_EYEBROW'],['FACE_LANDMARKS_LEFT_EYE','FACE_LANDMARKS_LEFT_EYEBROW'],['FACE_LANDMARKS_LIPS']];
  for(const [i,l] of created.entries()){assert.equal(l.mask.kind,'PROTECTED_RADIAL');const m=l.mask;for(const [k,group] of keys.entries()){const f=m.features[k],t=f.angle*Math.PI/180,c=Math.cos(t),s=Math.sin(t);for(const id of new Set(group.flatMap(key=>topology[key].flat()))){const p=d.faces[i].mesh[id],dx=(p[0]-m.x1)/(m.x2-m.x1)-f.x,dy=(p[1]-m.y1)/(m.y2-m.y1)-f.y;assert.ok(Math.hypot((c*dx+s*dy)/f.rx,(-s*dx+c*dy)/f.ry)<=.65+1e-9);}}}
  await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(async()=>(await recipe()).localAdjustments.length).toBe(0);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await expect.poll(async()=>(await recipe()).localAdjustments).toEqual(created);
 });
 await check('R11 可移动与撤销，轻松模式即时调强度并请求EXACT预览',async()=>{
  const locate=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await locate.isVisible())await locate.click();const before=structuredClone(await recipe());await page.locator('.original-pane').getByRole('button',{name:'移动蒙版',exact:true}).press('ArrowRight');await expect.poll(async()=>JSON.stringify(await recipe())).not.toBe(JSON.stringify(before));await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(recipe).toEqual(before);
  await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await page.getByLabel('柔肤强度数值',{exact:true}).fill('60');await expect.poll(async()=>(await recipe()).localAdjustments[0].params.amount).toBe(.6);await result();await page.getByLabel('草稿预览质量',{exact:true}).selectOption('EXACT');await result();await page.screenshot({path:path.join(runDir,'r11-creative-result.png'),animations:'disabled'});
  protectedRecipe=await recipe();await page.getByRole('button',{name:'保存版本',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('已保存');saved=await api('/photos/'+pair.id);assert.deepEqual(saved.currentRevision.recipe,protectedRecipe);
 });
 await check('R11 正式PNG导出与关闭保护参考逐像素验证',async()=>{
  const protectedOutput=await exported(saved,'r11-protected');const reference=structuredClone(protectedRecipe);for(const l of reference.localAdjustments)l.mask.protection=0;
  const plain=(await post('/photos/'+pair.id+'/revisions',{parentId:saved.currentRevisionId,recipe:reference,label:'R11验收参考：关闭保护'},saved.version)).photo;const unprotectedOutput=await exported(plain,'r11-unprotected');
  const manifest={source:fixtures['face-pair.png'].path,sourceSha256:fixtures['face-pair.png'].sha256,recipe:protectedRecipe,protectedOutput,unprotectedOutput,comparisonOutput:path.join(runDir,'r11-protection-comparison.png')};const mf=path.join(runDir,'r11-protection-pixels.json');fs.writeFileSync(mf,JSON.stringify(manifest));const v=spawnSync(python,[path.join(root,'scripts/verify-protection-download.py'),mf],{encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(v.status,0,v.stderr+v.stdout);evidence.pixels=JSON.parse(v.stdout);return evidence.pixels;
 });
 await check('R11 历史恢复、重启与最新定位记录持久化，原图不变',async()=>{
  await page.reload({waitUntil:'networkidle'});await loaded();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'编辑历史',exact:true}).click();await page.locator('.history-tree button').filter({has:page.locator('strong',{hasText:new RegExp('^版本 '+saved.currentRevision.seq+' ·')})}).click();await expect.poll(async()=>(await api('/photos/'+pair.id)).currentRevisionId).toBe(saved.currentRevisionId);
  await restart();assert.deepEqual((await api('/photos/'+pair.id)).currentRevision.recipe,protectedRecipe);const record=evidence.detections.find(r=>r.photoId===pair.id);assert.deepEqual((await api('/photos/'+pair.id+'/face-landmarks')).detection,record.detection);await page.reload({waitUntil:'networkidle'});await loaded();await portraitPanel();await page.getByLabel('人脸定位方式',{exact:true}).selectOption('FINE');await expect(page.getByLabel('选择人脸 2',{exact:true})).toBeVisible({timeout:90000});
  for(const f of Object.values(fixtures))assert.equal(digest(f.path),f.sha256);evidence.recipe=protectedRecipe;return {revisionId:saved.currentRevisionId,sourcePreserved:true};
 });
}
