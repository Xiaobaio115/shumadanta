import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
const copy=x=>structuredClone(x);
export async function verifyCreative(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,restart}=ctx;
  const evidence=report.creative={scope:'Real CPU R6 edits; no automatic segmentation, model or generated pixels',cases:[]};
  let fixtures,photos,projectId,portrait,alpha;
  async function request(route,body,{version,expected}={}) {
    const {nonce}=await api('/system/bootstrap');
    const response=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':'"'+version+'"'})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const payload=await response.json();if(expected)assert.equal(response.status,expected,JSON.stringify(payload));else assert.ok(response.ok,route+': '+JSON.stringify(payload));return payload.data??payload;
  }
  const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},120000);
  async function save(id,recipe,label) {const p=await api('/photos/'+id);return (await request('/photos/'+id+'/revisions',{parentId:p.currentRevisionId,recipe,label},{version:p.version})).photo;}
  async function recordJob(job,source,recipe,name,format) {
    const artifact=job.artifacts.find(a=>a.role==='EXPORT'||a.role==='PREVIEW');assert.ok(artifact);format??=artifact.mime==='image/jpeg'?'JPEG':'PNG';
    const response=await fetch(base+artifact.url);assert.equal(response.status,200);const output=path.join(runDir,name+(format==='JPEG'?'.jpg':'.png'));fs.writeFileSync(output,Buffer.from(await response.arrayBuffer()));
    const record={name,source,recipe:copy(recipe),path:output,artifact,format};evidence.cases.push(record);return record;
  }
  async function exported(p,source,name,format='PNG') {const b=await request('/export-batches',{projectId,items:[{photoId:p.id,revisionId:p.currentRevisionId}],options:{format,quality:95}});return recordJob(await finished(b.items[0].jobId),source,p.currentRevision.recipe,name,format);}
  await check('R6 导入人像与透明纹理，新增五类能力真实就绪',async()=>{
    const made=spawnSync(python,[path.join(root,'scripts/make-retouch-fixtures.py'),path.join(runDir,'creative-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R6 轻松创作与专业编辑');await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(x=>x.path));
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await response).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:60000});photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===2&&p.every(x=>x.importState==='READY')&&p;});await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();portrait=photos.find(p=>p.displayName==='portrait.png');alpha=photos.find(p=>p.displayName==='texture-alpha.png');
    const caps=await api('/system/capabilities');for(const id of ['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL','DETAIL_ENHANCE','OVERLAYS'])assert.equal(caps.tools.find(t=>t.toolId===id)?.availability,'READY',id);assert.equal(caps.tools.find(t=>t.toolId==='AI_BEAUTIFY')?.implementationState,'PLANNED');return {projectId,photoId:portrait.id};
  });
  // UI checks are isolated from API fixtures and use actual draft-preview requests.
  const {verifyCreativeUi}=await import('./verify-creative-ui.mjs');
  await verifyCreativeUi({...ctx,portrait,projectId,fixtures,request,finished,recordJob,exported});
  const original=copy((await api('/photos/'+alpha.id)).currentRevision.recipe),source=fixtures['texture-alpha.png'].path;
  const mask={kind:'RADIAL',x1:.1,y1:.15,x2:.85,y2:.9,feather:.35,inverted:false};
  const local=(kind,params,id='local')=>({id,kind,version:1,enabled:true,params,mask:copy(mask)});
  const tint=local('LOCAL_TINT',{color:'#AA456C',amount:.7,preserveLuminance:true});
  const blur=local('LOCAL_BLUR',{amount:.8,radius:.02});
  const heal=local('LOCAL_HEAL',{amount:.8,sourceOffsetX:.12,sourceOffsetY:-.1});
  const overlay=(kind,extra={})=>({id:'overlay',kind,version:1,enabled:true,x:.55,y:.48,size:.6,rotation:22,opacity:.8,color:'#F4B86D',...(kind==='TEXT'?{text:'数码蛋挞',font:'SYSTEM_SANS'}:{shape:'STAR'}),...extra});
  for(const [name,layer] of [['tint',tint],['blur',blur],['heal',heal]]) await check('R6 '+name+'实际PNG输出及透明边缘',async()=>{const r=copy(original);r.localAdjustments=[copy(layer)];return exported(await save(alpha.id,r,name),source,'r6-'+name);});
  await check('R6 基础降噪与清晰度真实处理',async()=>{const r=copy(original);r.detail.denoise=.65;r.detail.clarity=.4;return exported(await save(alpha.id,r,'基础细节'),source,'r6-detail');});
  await check('R6 中文文字与四种内置贴纸输出、旋转及层顺序',async()=>{
    for(const [name,item] of [['text',overlay('TEXT')],...['STAR','HEART','CIRCLE','RING'].map(shape=>[shape.toLowerCase(),overlay('STICKER',{shape})])]){const r=copy(original);r.overlays=[item];await exported(await save(alpha.id,r,name),source,'r6-'+name);}return {cases:5};
  });
  await check('R6 零强度、禁用新工具、零取样偏移精确保留原图',async()=>{
    for(const [name,mutate] of [['zero',r=>{r.localAdjustments=[tint,blur,heal].map((l,i)=>({...copy(l),id:'zero-'+i,params:{...l.params,amount:0}}));r.overlays=[overlay('TEXT',{opacity:0})];}],['disabled',r=>{r.localAdjustments=[tint,blur,heal].map((l,i)=>({...copy(l),id:'off-'+i,enabled:false}));r.overlays=[overlay('STICKER',{enabled:false})];}],['offset',r=>{r.localAdjustments=[{...copy(heal),params:{amount:1,sourceOffsetX:0,sourceOffsetY:0}}];}]]){const r=copy(original);mutate(r);await exported(await save(alpha.id,r,name),source,'r6-noop-'+name);}return {cases:3};
  });
  await check('R6 新旧混合局部层、构图后文字、PNG与JPEG导出',async()=>{
    const r=copy(original);r.localAdjustments=[{...copy(tint),id:'tint'},{...copy(blur),id:'blur'},{...copy(heal),id:'heal'}];r.detail.clarity=.2;r.framing={crop:{x:.1,y:.1,width:.8,height:.8},rotateQuarterTurns:1,flipX:true,flipY:false};r.overlays=[overlay('STICKER',{id:'star'}),overlay('TEXT',{id:'text',y:.7,rotation:0})];let p=await save(alpha.id,r,'完整创作');await exported(p,source,'r6-combined');await exported(p,source,'r6-combined-jpeg','JPEG');return {revisionId:p.currentRevisionId};
  });
  await check('R6 16覆盖物上限与非法参数不增加历史',async()=>{
    const r=copy(original);r.overlays=Array.from({length:16},(_,i)=>overlay('STICKER',{id:'o'+i,x:.1+(i%4)*.25,y:.1+Math.floor(i/4)*.25,size:.1}));await exported(await save(alpha.id,r,'16层'),source,'r6-sixteen-overlays');const p=await api('/photos/'+alpha.id),count=(await api('/photos/'+alpha.id+'/revisions')).items.length;
    const changes=[r=>r.overlays.push(overlay('TEXT')),r=>r.overlays[0].opacity=true,r=>r.overlays[0].size=0,r=>r.overlays[0].id=r.overlays[1].id,r=>r.overlays[0].unknown=1,r=>r.detail.clarity=2,r=>r.detail.superResolution.enabled=true,r=>r.localAdjustments=[{...copy(tint),params:{...tint.params,color:'red'}}],r=>r.localAdjustments=[{...copy(heal),enabled:false,params:{...heal.params,sourceOffsetX:2}}],r=>r.overlays=[overlay('TEXT',{text:'x'.repeat(81)})],r=>r.overlays=[overlay('TEXT',{font:'C:/secret.ttf'})],r=>r.localAdjustments=[{...copy(blur),params:{...blur.params,radius:.5}}]];
    for(const change of changes){const bad=copy(r);change(bad);await request('/photos/'+alpha.id+'/revisions',{parentId:p.currentRevisionId,recipe:bad,label:'must reject'},{version:p.version,expected:400});}assert.equal((await api('/photos/'+alpha.id+'/revisions')).items.length,count);assert.equal((await api('/photos/'+alpha.id)).currentRevisionId,p.currentRevisionId);return {rejected:changes.length};
  });
  await check('R6 导出固定历史快照，不随后续文字与妆发变化',async()=>{const r=copy(original);r.localAdjustments=[copy(tint)];r.overlays=[overlay('TEXT')];const p=await save(alpha.id,r,'冻结创作');const batch=await request('/export-batches',{projectId,items:[{photoId:alpha.id,revisionId:p.currentRevisionId}],options:{format:'PNG',quality:95}});r.overlays[0].text='后续版本';r.localAdjustments[0].params.color='#445588';await save(alpha.id,r,'后续');const frozen=await recordJob(await finished(batch.items[0].jobId),source,p.currentRevision.recipe,'r6-frozen');const again=await exported(p,source,'r6-frozen-reference');return {frozen:p.currentRevisionId,sha256:frozen.artifact.sha256,referenceSha256:again.artifact.sha256,pixelEquality:'verified by independent download validator; ICC creation timestamps may differ'};});
  await check('R6 实际导出尺寸、ICC、alpha、有效变化及无操作逐字节校验',async()=>{const f=path.join(runDir,'creative-pixels.json');fs.writeFileSync(f,JSON.stringify(evidence));const result=spawnSync(python,[path.join(root,'scripts/verify-creative-download.py'),f],{encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(result.status,0,result.stderr+result.stdout);evidence.pixelValidation=JSON.parse(result.stdout);return evidence.pixelValidation;});
  await check('R6 重启后历史、产物哈希、用户导入原图保持',async()=>{const before=await api('/photos/'+portrait.id);await restart();assert.deepEqual((await api('/photos/'+portrait.id)).currentRevision,before.currentRevision);await page.reload();await loaded();for(const r of evidence.cases){const response=await fetch(base+r.artifact.url);assert.equal(response.status,200);assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),r.artifact.sha256);}const hashes=new Set();for(const name of fs.readdirSync(path.join(runDir,'data/originals'),{recursive:true})){const f=path.join(runDir,'data/originals',name);if(fs.statSync(f).isFile())hashes.add(createHash('sha256').update(fs.readFileSync(f)).digest('hex'));}for(const f of Object.values(fixtures))assert.ok(hashes.has(f.sha256));return {artifacts:evidence.cases.length,originalsUnchanged:true};});
}
