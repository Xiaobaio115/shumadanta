import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
const copy=x=>structuredClone(x);
const zero={exposureEv:0,temperatureOffset:0,tint:0,contrast:0,highlights:0,shadows:0,saturation:0};

export async function verifyBrush(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,restart}=ctx;
  const evidence=report.brush={scope:'Real browser interactions and CPU manual masks; no segmentation model',cases:[]};
  let projectId,photos,fixtures,uiSaved;
  async function request(route,body,{method='POST',version,expected}={}) {
    const {nonce}=await api('/system/bootstrap');
    const response=await fetch(base+'/api/v1'+route,{method,headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':`"${version}"`})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const payload=await response.json();
    if(expected) assert.equal(response.status,expected,JSON.stringify(payload));
    else assert.ok(response.ok,route+': '+JSON.stringify(payload));
    return payload.data??payload;
  }
  const finished=async id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state)) throw new Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},60000);
  async function save(id,recipe,label) {
    const p=await api('/photos/'+id);
    const result=await request(`/photos/${id}/revisions`,{parentId:p.currentRevisionId,recipe,label},{version:p.version});
    return result.photo;
  }
  async function exported(p,source,name,format='PNG') {
    const batch=await request('/export-batches',{projectId,items:[{photoId:p.id,revisionId:p.currentRevisionId}],options:{format,quality:95}});
    const job=await finished(batch.items[0].jobId);const artifact=job.artifacts.find(a=>a.role==='EXPORT');
    assert.ok(artifact);const response=await fetch(base+artifact.url);assert.equal(response.status,200);
    const output=path.join(runDir,name+(format==='JPEG'?'.jpg':'.png'));fs.writeFileSync(output,Buffer.from(await response.arrayBuffer()));
    const record={name,source,recipe:p.currentRevision.recipe,revisionId:p.currentRevisionId,path:output,artifact,format};evidence.cases.push(record);return record;
  }
  await check('R3 浏览器导入真实人像及含原始alpha的测试照片',async()=>{
    const made=spawnSync(python,[path.join(root,'scripts/make-brush-fixtures.py'),path.join(runDir,'brush-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();
    await page.getByLabel('项目名称').fill('R3 手动蒙版与背景验收');await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(x=>x.path));
    const wait=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');
    await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await wait).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:60000});
    photos=await until(async()=>{const p=(await api(`/projects/${projectId}/photos`)).items;return p.length===Object.keys(fixtures).length&&p.every(x=>x.importState==='READY')&&p;});
    await page.getByRole('button',{name:'完成',exact:true}).click();await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();
    await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();evidence.projectId=projectId;
    return {projectId,photos:photos.map(p=>({id:p.id,name:p.displayName}))};
  });
  const portrait=photos.find(p=>p.displayName==='portrait.png');
  const {verifyBrushUi}=await import('./verify-brush-ui.mjs');
  uiSaved=await verifyBrushUi({...ctx,photoId:portrait.id,projectId,evidence,source:fixtures['portrait.png'].path});
  await check('R3 浏览器保存的手动画笔配方经真实导出逐像素校验',async()=>{
    const p=await api('/photos/'+portrait.id);assert.equal(p.currentRevisionId,uiSaved.currentRevisionId);
    return exported(p,fixtures['portrait.png'].path,'r3-ui-saved');
  });
  const alpha=photos.find(p=>p.displayName==='alpha.png');
  const original=await api('/photos/'+alpha.id);
  const mask={kind:'BRUSH',version:1,inverted:false,strokes:[
    {mode:'ADD',radius:.27,hardness:.35,opacity:.8,points:[[.2,.3],[.65,.7],[.8,.25]]},
    {mode:'ADD',radius:.12,hardness:1,opacity:.6,points:[[.5,.2],[.5,.2]]},
    {mode:'ERASE',radius:.13,hardness:.4,opacity:.85,points:[[.44,.3],[.5,.6]]}
  ]};
  const layer={id:'brush-oracle',kind:'LOCAL_COLOR',version:1,enabled:true,params:{...zero,exposureEv:.65,temperatureOffset:.2,tint:-.1,contrast:.1,highlights:-.15,shadows:.25,saturation:-.2},mask};
  const recipe=copy(original.currentRevision.recipe);
  recipe.localAdjustments=[{id:'legacy-first',kind:'LOCAL_EXPOSURE',version:1,enabled:true,exposureEv:-.3,mask:{kind:'RADIAL',x1:.05,y1:.1,x2:.85,y2:.95,feather:.6,inverted:false}},layer];
  recipe.background={mode:'TRANSPARENT',foregroundMaskId:layer.id,backgroundBlobId:null};
  let transparent,solid;
  await check('R3 混合旧曝光与新局部调色、软画笔擦除保留原alpha',async()=>{
    transparent=await save(alpha.id,recipe,'透明手动背景');const r=await exported(transparent,fixtures['alpha.png'].path,'r3-alpha-transparent');
    const ticket=await request(`/photos/${alpha.id}/previews`,{revisionId:transparent.currentRevisionId,maxEdge:1600});
    const job=await finished(ticket.jobId);const art=job.artifacts.find(a=>a.role==='PREVIEW');assert.equal(art.mime,'image/png');
    const response=await fetch(base+art.url);const file=path.join(runDir,'r3-alpha-preview.png');fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()));
    evidence.cases.push({...r,name:'r3-alpha-preview',path:file,artifact:art});return {revisionId:transparent.currentRevisionId,previewMime:art.mime};
  });
  await check('R3 纯色背景线性合成与裁剪旋转翻转贯通',async()=>{
    const next=copy(recipe);next.background={mode:'SOLID',foregroundMaskId:layer.id,backgroundBlobId:null,color:'#3b7a92'};
    next.framing={crop:{x:.1,y:.05,width:.8,height:.9},rotateQuarterTurns:1,flipX:true,flipY:true};
    solid=await save(alpha.id,next,'纯色背景构图');assert.equal(solid.currentRevision.recipe.background.color,'#3B7A92');
    return exported(solid,fixtures['alpha.png'].path,'r3-solid-framed');
  });
  await check('R3 关闭调色仍能引用蒙版、反选及空蒙版含义一致',async()=>{
    const next=copy(recipe);next.localAdjustments[1].enabled=false;next.localAdjustments[1].mask.inverted=true;
    await exported(await save(alpha.id,next,'反选禁用调色'),fixtures['alpha.png'].path,'r3-inverted-disabled');
    next.localAdjustments[1].mask.inverted=false;next.localAdjustments[1].mask.strokes=[];
    await exported(await save(alpha.id,next,'空蒙版透明'),fixtures['alpha.png'].path,'r3-empty-transparent');
    next.background={mode:'KEEP',foregroundMaskId:null,backgroundBlobId:null};next.localAdjustments=[];
    return exported(await save(alpha.id,next,'恢复原背景'),fixtures['alpha.png'].path,'r3-keep-alpha');
  });
  await check('R3 导出旧透明版本冻结配方且JPEG为白底',async()=>{
    const current=await api('/photos/'+alpha.id);assert.notEqual(current.currentRevisionId,transparent.currentRevisionId);
    const r=await exported(transparent,fixtures['alpha.png'].path,'r3-transparent-jpeg','JPEG');
    await exported(transparent,fixtures['alpha.png'].path,'r3-old-pinned');assert.equal((await api('/photos/'+alpha.id)).currentRevisionId,current.currentRevisionId);return r;
  });
  await check('R3 EXIF转正后的画笔坐标与构图保持一致',async()=>{
    const oriented=photos.find(p=>p.displayName==='oriented.jpg');
    const next=copy(recipe);next.background={mode:'SOLID',foregroundMaskId:layer.id,backgroundBlobId:null,color:'#624B31'};
    next.framing={crop:{x:.1,y:.05,width:.8,height:.9},rotateQuarterTurns:3,flipX:true,flipY:false};
    return exported(await save(oriented.id,next,'EXIF转正后局部调色与背景'),fixtures['oriented.jpg'].path,'r3-exif-framed');
  });
  await check('R3 严格拒绝悬空背景引用、非法画笔与超额点数且不新增历史',async()=>{
    const p=await api('/photos/'+alpha.id);const count=(await api(`/photos/${alpha.id}/revisions`)).items.length;
    const invalid=[];
    let bad=copy(recipe);bad.background.foregroundMaskId='missing';invalid.push(bad);
    bad=copy(recipe);bad.localAdjustments[1].mask.strokes[0].radius=true;invalid.push(bad);
    bad=copy(recipe);bad.localAdjustments[1].mask.strokes[0].points=[[1.01,.5]];invalid.push(bad);
    bad=copy(recipe);bad.localAdjustments[1].enabled=false;bad.localAdjustments[1].mask.strokes[0].unknown=true;invalid.push(bad);
    bad=copy(recipe);bad.localAdjustments[1].mask.strokes[0].points=Array.from({length:257},()=>[.3,.3]);invalid.push(bad);
    bad=copy(recipe);bad.localAdjustments[1].params.saturation=1.01;invalid.push(bad);
    for (const r of invalid) await request(`/photos/${alpha.id}/revisions`,{parentId:p.currentRevisionId,recipe:r,label:'must reject'},{version:p.version,expected:400});
    assert.equal((await api(`/photos/${alpha.id}/revisions`)).items.length,count);return {rejected:invalid.length};
  });
  await check('R3 独立float64 oracle核对真实PNG、alpha、局部调色与JPEG',async()=>{
    const file=path.join(runDir,'brush-pixels.json');fs.writeFileSync(file,JSON.stringify(evidence));
    const checked=spawnSync(python,[path.join(root,'scripts/verify-brush-download.py'),file],{encoding:'utf8',windowsHide:true});assert.equal(checked.status,0,checked.stderr+checked.stdout);
    evidence.pixelValidation=JSON.parse(checked.stdout);return evidence.pixelValidation;
  });
  await check('R3 完整重启后画笔历史、背景引用与已导出产物保持一致',async()=>{
    const before=await api('/photos/'+portrait.id);await restart();const after=await api('/photos/'+portrait.id);
    assert.deepEqual(after.currentRevision,before.currentRevision);
    await page.reload();await loaded();await expect(page.locator('.save-status')).toHaveText('已保存');
    for (const r of evidence.cases) {const response=await fetch(base+r.artifact.url);assert.equal(response.status,200);assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),r.artifact.sha256);}
    const hashes=new Set();const originals=path.join(runDir,'data/originals');for(const name of fs.readdirSync(originals,{recursive:true})){const file=path.join(originals,name);if(fs.statSync(file).isFile())hashes.add(createHash('sha256').update(fs.readFileSync(file)).digest('hex'));}
    for(const f of Object.values(fixtures))assert.ok(hashes.has(f.sha256));
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r3-after-restart.png')});return {revisionId:after.currentRevisionId,artifactCount:evidence.cases.length,originalsUnchanged:true};
  });
}
