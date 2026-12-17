import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
const copy=x=>structuredClone(x);
const zero={exposureEv:0,temperatureOffset:0,tint:0,contrast:0,highlights:0,shadows:0,saturation:0};
export async function verifyRetouch(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,closeDialog,restart}=ctx;
  const evidence=report.retouch={scope:'Real CPU local guided retouch with manually drawn masks; no automatic skin recognition',cases:[]};
  let fixtures,photos,projectId,portrait,start,saved;
  async function request(route,body,{version,expected}={}) {
    const {nonce}=await api('/system/bootstrap');
    const response=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':'"'+version+'"'})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const payload=await response.json();if(expected)assert.equal(response.status,expected,JSON.stringify(payload));else assert.ok(response.ok,route+': '+JSON.stringify(payload));return payload.data??payload;
  }
  const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},90000);
  async function save(id,recipe,label) {const p=await api('/photos/'+id);return (await request('/photos/'+id+'/revisions',{parentId:p.currentRevisionId,recipe,label},{version:p.version})).photo;}
  async function recordJob(job,source,recipe,name,format) {
    const artifact=job.artifacts.find(a=>a.role==='EXPORT'||a.role==='PREVIEW');assert.ok(artifact);format??=artifact.mime==='image/jpeg'?'JPEG':'PNG';
    const response=await fetch(base+artifact.url);assert.equal(response.status,200);const output=path.join(runDir,name+(format==='JPEG'?'.jpg':'.png'));fs.writeFileSync(output,Buffer.from(await response.arrayBuffer()));
    const record={name,source,recipe:copy(recipe),path:output,artifact,format};evidence.cases.push(record);return record;
  }
  async function exported(p,source,name,format='PNG') {const b=await request('/export-batches',{projectId,items:[{photoId:p.id,revisionId:p.currentRevisionId}],options:{format,quality:95}});return recordJob(await finished(b.items[0].jobId),source,p.currentRevision.recipe,name,format);}
  await check('R4 浏览器导入人像和透明纹理样本',async()=>{
    const made=spawnSync(python,[path.join(root,'scripts/make-retouch-fixtures.py'),path.join(runDir,'retouch-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R4 局部柔肤真实验收');await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(x=>x.path));
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await response).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:60000});photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===2&&p.every(x=>x.importState==='READY')&&p;});await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();portrait=photos.find(p=>p.displayName==='portrait.png');start=await api('/photos/'+portrait.id);const caps=await api('/system/capabilities');const retouch=caps.tools.find(t=>t.toolId==='LOCAL_RETOUCH');assert.equal(retouch?.availability,'READY');assert.equal(caps.tools.find(t=>t.toolId==='AI_BEAUTIFY')?.implementationState,'PLANNED');return {projectId,photoId:portrait.id,capability:retouch};
  });
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),portrait.id);
  const tickets=new Map();const track=response=>{if(response.url().endsWith('/photos/'+portrait.id+'/draft-previews')&&response.ok())void response.json().then(body=>{if(body.data?.draftHash)tickets.set(body.data.draftHash,body.data);}).catch(()=>{});};page.on('response',track);
  const ready=async()=>{const d=await draft();if(d)await until(async()=>{const ticket=tickets.get(d.draftHash);if(!ticket)return false;const j=await api('/jobs/'+ticket.jobId);if(j.state==='FAILED')throw Error(JSON.stringify(j));const a=j.artifacts.find(a=>a.role==='PREVIEW');return j.state==='SUCCEEDED'&&a&&(await page.locator('.result-pane img').getAttribute('src'))?.includes(a.id);},90000);await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});await loaded();};
  const set=async(label,value)=>{await page.getByLabel(label,{exact:true}).fill(String(value));await page.getByLabel(label,{exact:true}).press('Tab');};
  async function gesture(points){const box=await page.locator('.original-pane .image-transform').boundingBox();assert.ok(box);const at=p=>[box.x+box.width*p[0],box.y+box.height*p[1]];await page.mouse.move(...at(points[0]));await page.mouse.down();for(const p of points.slice(1))await page.mouse.move(...at(p),{steps:6});await page.mouse.up();}
  await check('R4 专业人像精修真实画笔选区，滑杆直接写草稿',async()=>{
    await page.getByRole('button',{name:'人像精修',exact:true}).click();await page.getByRole('button',{name:'添加柔肤画笔',exact:true}).click();await expect(page.locator('.original-pane [data-testid="brush-overlay"]')).toBeVisible();
    await gesture([[.43,.2],[.48,.24],[.5,.28]]);await set('柔肤强度数值',72);await set('柔肤半径数值',1);await set('细节保护数值',48);
    const d=await draft();const l=d.recipe.localAdjustments.find(l=>l.kind==='LOCAL_RETOUCH');assert.ok(l);assert.equal(l.mask.strokes.length,1);assert.deepEqual(l.params,{amount:.72,radius:.01,detailProtection:.48});assert.equal((await api('/photos/'+portrait.id)).currentRevisionId,start.currentRevisionId);
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r4-professional-overlay.png')});return {params:l.params,strokes:l.mask.strokes.length};
  });
  await check('R4 跨模式保留柔肤参数，收起轻松工具后仍能画选区',async()=>{
    const before=copy((await draft()).recipe);await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByLabel('柔肤强度数值',{exact:true})).toHaveValue('72');assert.deepEqual((await draft()).recipe,before);
    // Re-enter selection explicitly if changing the mode left the range view.
    const locate=page.getByRole('button',{name:'定位并编辑蒙版',exact:true});if(await locate.isVisible())await locate.click();await page.getByRole('button',{name:'收起工具参数',exact:true}).click();await expect(page.locator('.original-pane [data-testid="brush-overlay"]')).toBeVisible();await gesture([[.51,.2],[.53,.25]]);
    assert.equal((await draft()).recipe.localAdjustments[0].mask.strokes.length,2);await page.getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByLabel('细节保护数值',{exact:true})).toHaveValue('48');
    await page.getByRole('button',{name:'完成范围编辑，查看结果',exact:true}).click();await ready();const recipe=(await draft()).recipe;const ticket=tickets.get((await draft()).draftHash);await recordJob(await finished(ticket.jobId),fixtures['portrait.png'].path,recipe,'r4-ui-preview');return {sharedParams:recipe.localAdjustments[0].params};
  });
  await check('R4 刷新恢复草稿并保存正式柔肤版本',async()=>{
    const recipe=copy((await draft()).recipe);await page.reload();await page.getByRole('button',{name:'恢复草稿',exact:true}).click();await loaded();await page.getByRole('button',{name:'美颜',exact:true}).click();await expect(page.getByLabel('柔肤强度数值',{exact:true})).toHaveValue('72');assert.deepEqual((await draft()).recipe,recipe);
    await page.getByRole('button',{name:'保存版本',exact:true}).click();saved=await until(async()=>{const p=await api('/photos/'+portrait.id);return p.currentRevisionId!==start.currentRevisionId&&p;});assert.deepEqual(saved.currentRevision.recipe,recipe);await expect(page.locator('.save-status')).toHaveText('已保存');await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});await loaded();await expect(page.locator('.canvas-badges')).not.toContainText('上一结果');await page.screenshot({animations:'disabled',path:path.join(runDir,'r4-creative-result.png')});return {revisionId:saved.currentRevisionId};
  });
  await check('R4 浏览器下载实际柔肤PNG并锁定保存版本',async()=>{
    await page.getByRole('button',{name:'清空',exact:true}).click();await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await response).json()).data;assert.equal(batch.items.length,1);assert.equal(batch.items[0].revisionId,saved.currentRevisionId);const j=await finished(batch.items[0].jobId);const a=j.artifacts.find(a=>a.role==='EXPORT');const link=page.locator('a[href*="'+a.id+'"]');await expect(link).toBeVisible({timeout:30000});const pending=page.waitForEvent('download');await link.click();const download=await pending;assert.equal(await download.failure(),null);const target=path.join(runDir,'r4-native-retouch.png');await download.saveAs(target);evidence.cases.push({name:'r4-native-retouch',source:fixtures['portrait.png'].path,recipe:saved.currentRevision.recipe,path:target,artifact:a,format:'PNG'});await closeDialog();return {revisionId:saved.currentRevisionId,artifact:a};
  });
  page.off('response',track);
  const alpha=photos.find(p=>p.displayName==='texture-alpha.png');const initial=await api('/photos/'+alpha.id);const original=copy(initial.currentRevision.recipe);const source=fixtures['texture-alpha.png'].path;
  const mask={kind:'BRUSH',version:1,inverted:false,strokes:[{mode:'ADD',radius:.45,hardness:.5,opacity:.85,points:[[.08,.2],[.5,.5],[.82,.77]]},{mode:'ERASE',radius:.11,hardness:.6,opacity:.7,points:[[.4,.4],[.52,.52]]}]};
  const layer={id:'retouch-one',kind:'LOCAL_RETOUCH',version:1,enabled:true,params:{amount:.9,radius:.03,detailProtection:.35},mask};
  let recipe=copy(original);recipe.localAdjustments=[layer];
  await check('R4 透明边缘、笔画叠加擦除与半透明柔肤真实PNG',async()=>exported(await save(alpha.id,recipe,'透明素材局部柔肤'),source,'r4-alpha-brush'));
  await check('R4 零强度、禁用、空选区精确保持旧图像',async()=>{
    const records=[];for(const [name,change] of [['zero',l=>l.params.amount=0],['disabled',l=>l.enabled=false],['empty',l=>l.mask.strokes=[]]]){const r=copy(recipe);change(r.localAdjustments[0]);records.push(await exported(await save(alpha.id,r,name),source,'r4-noop-'+name));}return records.map(x=>({name:x.name,artifact:x.artifact.id}));
  });
  await check('R4 无效柔肤层不会改变旧曝光层之间的精度',async()=>{
    const r=copy(original);const first={id:'old-one',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:.27,mask:copy(mask)};const last={...copy(first),id:'old-two',exposureEv:-.41};r.localAdjustments=[first,last];const baseline=await exported(await save(alpha.id,r,'旧曝光精度基线'),source,'r4-old-exposure-baseline');
    const records=[baseline];for(const [name,change] of [['zero',l=>l.params.amount=0],['disabled',l=>l.enabled=false],['empty',l=>l.mask.strokes=[]]]){const middle=copy(layer);change(middle);r.localAdjustments=[first,middle,last];const out=await exported(await save(alpha.id,r,'无操作层精度-'+name),source,'r4-old-boundary-'+name);records.push(out);}
    const compared=spawnSync(python,[path.join(root,'scripts/verify-identical-pixels.py'),...records.map(x=>x.path)],{encoding:'utf8',windowsHide:true});assert.equal(compared.status,0,compared.stderr+compared.stdout);return {identicalCases:3,...JSON.parse(compared.stdout)};
  });
  await check('R4 有序颜色/柔肤/曝光及椭圆、反选、构图真实处理',async()=>{
    const r=copy(recipe);r.localAdjustments=[{id:'color-first',kind:'LOCAL_COLOR',version:1,enabled:true,params:{...zero,temperatureOffset:.2,shadows:.12},mask:copy(mask)},copy(layer),{id:'exposure-last',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:.35,mask:{kind:'RADIAL',x1:.12,y1:.15,x2:.85,y2:.9,feather:.45,inverted:true}}];r.localAdjustments[1].mask={kind:'RADIAL',x1:.05,y1:.05,x2:.95,y2:.95,feather:.35,inverted:false};r.framing={crop:{x:.05,y:.1,width:.9,height:.8},rotateQuarterTurns:1,flipX:true,flipY:true};return exported(await save(alpha.id,r,'局部层与构图顺序'),source,'r4-ordered-framed');
  });
  await check('R4 柔肤蒙版可作透明/纯色背景，JPEG白底兼容',async()=>{
    const r=copy(recipe);r.localAdjustments[0].mask={kind:'LINEAR',x1:.1,y1:.1,x2:.9,y2:.9,feather:.8,inverted:true};r.background={mode:'TRANSPARENT',foregroundMaskId:layer.id,backgroundBlobId:null};let p=await save(alpha.id,r,'柔肤与透明背景');await exported(p,source,'r4-background-transparent');await exported(p,source,'r4-background-jpeg','JPEG');r.background={mode:'SOLID',foregroundMaskId:layer.id,backgroundBlobId:null,color:'#5C7590'};return exported(await save(alpha.id,r,'柔肤与纯色背景'),source,'r4-background-solid');
  });
  await check('R4 非法柔肤参数明确拒绝且正式历史不变',async()=>{
    const p=await api('/photos/'+alpha.id);const count=(await api('/photos/'+alpha.id+'/revisions')).items.length;const changes=[l=>l.params.amount=true,l=>l.params.radius=.031,l=>l.params.detailProtection=-.1,l=>delete l.params.amount,l=>l.params.extra=0,l=>l.version=2,l=>{l.enabled=false;l.params.radius=0;},l=>l.params.amount='0.5'];
    for(const change of changes){const bad=copy(recipe);change(bad.localAdjustments[0]);await request('/photos/'+alpha.id+'/revisions',{parentId:p.currentRevisionId,recipe:bad,label:'must reject'},{version:p.version,expected:400});}
    assert.equal((await api('/photos/'+alpha.id+'/revisions')).items.length,count);assert.equal((await api('/photos/'+alpha.id)).currentRevisionId,p.currentRevisionId);return {rejected:changes.length};
  });
  await check('R4 冻结导出不受之后参数版本修改影响',async()=>{
    const r=copy(recipe);const p=await save(alpha.id,r,'冻结柔肤版本');const batch=await request('/export-batches',{projectId,items:[{photoId:alpha.id,revisionId:p.currentRevisionId}],options:{format:'PNG',quality:95}});r.localAdjustments[0].params.amount=.1;const next=await save(alpha.id,r,'后续柔肤版本');assert.notEqual(next.currentRevisionId,p.currentRevisionId);const record=await recordJob(await finished(batch.items[0].jobId),source,p.currentRevision.recipe,'r4-frozen-export');return {frozen:p.currentRevisionId,current:next.currentRevisionId,artifact:record.artifact.id};
  });
  await check('R4 独立全图float64算法校验实际预览、PNG和JPEG',async()=>{
    const file=path.join(runDir,'retouch-pixels.json');fs.writeFileSync(file,JSON.stringify(evidence));const checked=spawnSync(python,[path.join(root,'scripts/verify-retouch-download.py'),file],{encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(checked.status,0,checked.stderr+checked.stdout);evidence.pixelValidation=JSON.parse(checked.stdout);return evidence.pixelValidation;
  });
  await check('R4 重启后柔肤历史、产物与原图哈希保持',async()=>{
    const before=await api('/photos/'+portrait.id);await restart();const after=await api('/photos/'+portrait.id);assert.deepEqual(after.currentRevision,before.currentRevision);await page.reload();await loaded();await expect(page.locator('.save-status')).toHaveText('已保存');
    for(const r of evidence.cases){const response=await fetch(base+r.artifact.url);assert.equal(response.status,200);assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),r.artifact.sha256);}
    const hashes=new Set();for(const name of fs.readdirSync(path.join(runDir,'data/originals'),{recursive:true})){const f=path.join(runDir,'data/originals',name);if(fs.statSync(f).isFile())hashes.add(createHash('sha256').update(fs.readFileSync(f)).digest('hex'));}for(const f of Object.values(fixtures))assert.ok(hashes.has(f.sha256));return {revisionId:after.currentRevisionId,artifacts:evidence.cases.length,originalsUnchanged:true};
  });
}
