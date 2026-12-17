import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
const copy=x=>structuredClone(x);
export async function verifyReshape(ctx) {
  const {page,check,api,until,loaded,runDir,report,expect,closeDialog,restart}=ctx;
  const evidence=report.reshape={scope:'Real CPU manual local translation; no automatic face detection',cases:[]};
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
  await check('R5 导入真实人像与透明纹理，能力明确为手动液化',async()=>{
    const made=spawnSync(python,[path.join(root,'scripts/make-retouch-fixtures.py'),path.join(runDir,'reshape-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R5 手动液化真实验收');await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(x=>x.path));
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await response).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:60000});photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===2&&p.every(x=>x.importState==='READY')&&p;});await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();portrait=photos.find(p=>p.displayName==='portrait.png');start=await api('/photos/'+portrait.id);const caps=await api('/system/capabilities');assert.equal(caps.tools.find(t=>t.toolId==='MANUAL_RESHAPE')?.availability,'READY');assert.equal(caps.tools.find(t=>t.toolId==='AI_BEAUTIFY')?.implementationState,'PLANNED');return {projectId,photoId:portrait.id};
  });
  const draft=()=>page.evaluate(id=>JSON.parse(localStorage.getItem('tart:draft:'+id)||'null'),portrait.id);
  const points=async()=>(await draft())?.recipe.geometry.manualControlPoints??[];
  const tickets=new Map();const track=response=>{if(response.url().endsWith('/photos/'+portrait.id+'/draft-previews')&&response.ok())void response.json().then(body=>{if(body.data?.draftHash)tickets.set(body.data.draftHash,body.data);}).catch(()=>{});};page.on('response',track);
  const ready=async()=>{const d=await draft();if(d)await until(async()=>{const ticket=tickets.get(d.draftHash);if(!ticket)return false;const j=await api('/jobs/'+ticket.jobId);if(j.state==='FAILED')throw Error(JSON.stringify(j));const a=j.artifacts.find(a=>a.role==='PREVIEW');return j.state==='SUCCEEDED'&&a&&(await page.locator('.result-pane img').getAttribute('src'))?.includes(a.id);},90000);await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});await loaded();};
  const set=async(label,value)=>{await page.getByLabel(label,{exact:true}).fill(String(value));await page.getByLabel(label,{exact:true}).press('Tab');};
  async function gesture(a,b,cancel=false){const box=await page.locator('.original-pane .image-transform').boundingBox();assert.ok(box);const at=p=>[box.x+box.width*p[0],box.y+box.height*p[1]];await page.mouse.move(...at(a));await page.mouse.down();await page.mouse.move(...at(b),{steps:7});if(cancel)await page.keyboard.press('Escape');await page.mouse.up();}
  await check('R5 进入不改变照片，零强度控制点可见且Esc取消未完成拖拽',async()=>{
    await page.getByRole('button',{name:'人像精修',exact:true}).click();await page.getByRole('button',{name:'开始手动液化',exact:true}).click();await expect(page.getByLabel('液化强度数值',{exact:true})).toHaveValue('0');assert.equal((await points()).length,0);
    await gesture([.43,.3],[.47,.3],true);assert.equal((await points()).length,0);
    await gesture([.43,.3],[.47,.3]);await expect.poll(async()=>(await points()).length).toBe(1);assert.equal((await points())[0].strength,0);assert.equal((await api('/photos/'+portrait.id)).currentRevisionId,start.currentRevisionId);
    await expect(page.getByTestId('reshape-overlay')).toBeVisible();return {defaultStrength:0,point:copy((await points())[0])};
  });
  await check('R5 强度和范围直接进草稿，缩小范围钳制位移，撤销重做',async()=>{
    await set('液化强度数值',70);await expect.poll(async()=>(await points())[0]?.strength).toBe(.7);const before=copy((await points())[0]);await set('液化范围数值',4);await expect.poll(async()=>(await points())[0]?.radius).toBe(.04);let p=(await points())[0];assert.equal(p.radius,.04);assert.ok(Math.hypot(p.dx,p.dy)<=.020000000001);assert.equal(p.strength,.7);
    await page.getByRole('button',{name:'撤销草稿操作',exact:true}).click();await expect.poll(async()=>(await points())[0]).toEqual(before);await page.getByRole('button',{name:'重做草稿操作',exact:true}).click();await expect.poll(async()=>(await points())[0]?.radius).toBe(.04);await set('液化范围数值',20);await expect.poll(async()=>(await points())[0]?.radius).toBe(.2);
    await gesture([.43,.3],[.47,.3]);assert.ok((await points()).length>=1);await page.screenshot({animations:'disabled',path:path.join(runDir,'r5-professional-controls.png')});return {points:await points()};
  });
  await check('R5 轻松模式共享液化草稿与真实预览，无应用按钮',async()=>{
    const before=copy((await draft()).recipe);await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'轻松创作',exact:true}).click();await page.getByRole('button',{name:'美颜',exact:true}).click();assert.deepEqual((await draft()).recipe,before);
    await expect(page.getByLabel('液化强度数值',{exact:true})).toHaveValue('70');const enter=page.getByRole('button',{name:'开始手动液化',exact:true});if(await enter.isVisible())await enter.click();await page.getByRole('button',{name:'完成液化，查看结果',exact:true}).click();await ready();const d=await draft();await recordJob(await finished(tickets.get(d.draftHash).jobId),fixtures['portrait.png'].path,d.recipe,'r5-ui-preview');
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r5-creative-preview.png')});return {points:d.recipe.geometry.manualControlPoints.length};
  });
  await check('R5 刷新恢复、正式保存、浏览器实际PNG下载',async()=>{
    const recipe=copy((await draft()).recipe);await page.reload();await page.getByRole('button',{name:'恢复草稿',exact:true}).click();await loaded();assert.deepEqual((await draft()).recipe,recipe);await page.getByRole('button',{name:'保存版本',exact:true}).click();saved=await until(async()=>{const p=await api('/photos/'+portrait.id);return p.currentRevisionId!==start.currentRevisionId&&p;});assert.deepEqual(saved.currentRevision.recipe,recipe);await expect(page.locator('.save-status')).toHaveText('已保存');await expect(page.locator('.canvas-badges .spin')).toHaveCount(0,{timeout:90000});
    await page.getByRole('button',{name:'清空',exact:true}).click();await page.getByRole('button',{name:'打开 portrait.png',exact:true}).first().click();await loaded();await page.locator('.export-button').click();await page.getByLabel('文件格式').selectOption('PNG');const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始导出',exact:true}).click();const batch=(await(await response).json()).data;assert.equal(batch.items[0].revisionId,saved.currentRevisionId);const j=await finished(batch.items[0].jobId);const a=j.artifacts.find(a=>a.role==='EXPORT');const link=page.locator('a[href*="'+a.id+'"]');await expect(link).toBeVisible({timeout:30000});const pending=page.waitForEvent('download');await link.click();const download=await pending;assert.equal(await download.failure(),null);const target=path.join(runDir,'r5-native-reshape.png');await download.saveAs(target);evidence.cases.push({name:'r5-native-reshape',source:fixtures['portrait.png'].path,recipe:saved.currentRevision.recipe,path:target,artifact:a,format:'PNG'});await closeDialog();return {revisionId:saved.currentRevisionId,artifact:a.id};
  });
  await check('R5 正式历史可恢复原图并返回液化版本，分支保留',async()=>{
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'编辑历史',exact:true}).click();
    await page.locator('.history-tree button').filter({hasText:'版本 0 · 原始照片'}).click();await until(async()=>(await api('/photos/'+portrait.id)).currentRevisionId===start.currentRevisionId);await loaded();assert.equal((await api('/photos/'+portrait.id)).currentRevision.recipe.geometry.manualControlPoints.length,0);
    await page.locator('.history-tree button').filter({hasText:'版本 1 ·'}).click();await until(async()=>(await api('/photos/'+portrait.id)).currentRevisionId===saved.currentRevisionId);await loaded();assert.deepEqual((await api('/photos/'+portrait.id)).currentRevision.recipe,saved.currentRevision.recipe);const revisions=(await api('/photos/'+portrait.id+'/revisions')).items;assert.ok(revisions.some(r=>r.id===start.currentRevisionId)&&revisions.some(r=>r.id===saved.currentRevisionId));return {historyCount:revisions.length};
  });
  page.off('response',track);
  const alpha=photos.find(p=>p.displayName==='texture-alpha.png');const original=copy((await api('/photos/'+alpha.id)).currentRevision.recipe);const source=fixtures['texture-alpha.png'].path;
  const point={id:'warp-one',kind:'TRANSLATE',version:1,enabled:true,x:.13,y:.5,dx:.09,dy:-.06,radius:.3,strength:.85};
  const recipe=copy(original);recipe.geometry.manualControlPoints=[copy(point)];
  await check('R5 真实RGBA液化保持选区外像素，正确采样半透明边缘',async()=>exported(await save(alpha.id,recipe,'局部推移'),source,'r5-alpha-one'));
  await check('R5 零强度、停用和零位移保持解码字节精确相同',async()=>{
    for(const [name,change] of [['strength',p=>p.strength=0],['disabled',p=>p.enabled=false],['displacement',p=>{p.dx=0;p.dy=0;}]]){const r=copy(recipe);change(r.geometry.manualControlPoints[0]);await exported(await save(alpha.id,r,name),source,'r5-noop-'+name);}return {cases:3};
  });
  await check('R5 多控制点按序处理、边界钳制和裁剪翻转',async()=>{
    const r=copy(recipe);r.geometry.manualControlPoints.push({...copy(point),id:'warp-two',x:.22,y:.48,dx:-.07,dy:.04,strength:.6});await exported(await save(alpha.id,r,'双点顺序'),source,'r5-two-points');r.geometry.manualControlPoints.reverse();await exported(await save(alpha.id,r,'反向双点'),source,'r5-reversed-points');r.geometry.manualControlPoints.push({...copy(point),id:'edge',x:0,y:0,dx:-.08,dy:-.05,strength:1});r.framing={crop:{x:.05,y:.1,width:.9,height:.8},rotateQuarterTurns:1,flipX:true,flipY:true};return exported(await save(alpha.id,r,'边缘与构图'),source,'r5-framed-edge');
  });
  await check('R5 局部柔肤与背景先处理，再整体液化，PNG/JPEG真实导出',async()=>{
    const r=copy(recipe);r.localAdjustments=[{id:'retouch',kind:'LOCAL_RETOUCH',version:1,enabled:true,params:{amount:.6,radius:.02,detailProtection:.5},mask:{kind:'LINEAR',x1:.1,y1:.1,x2:.9,y2:.9,feather:.8,inverted:true}}];r.background={mode:'TRANSPARENT',foregroundMaskId:'retouch',backgroundBlobId:null};let p=await save(alpha.id,r,'柔肤透明前景液化');await exported(p,source,'r5-background-transparent');await exported(p,source,'r5-background-jpeg','JPEG');r.background={mode:'SOLID',foregroundMaskId:'retouch',backgroundBlobId:null,color:'#5C7590'};return exported(await save(alpha.id,r,'纯色前景液化'),source,'r5-background-solid');
  });
  await check('R5 16控制点预算可处理，17点明确拒绝',async()=>{
    const r=copy(original);r.geometry.manualControlPoints=Array.from({length:16},(_,i)=>({...copy(point),id:'budget-'+i,x:.12+(i%4)*.23,y:.12+Math.floor(i/4)*.23,dx:i%2?.025:-.025,dy:.015,radius:.12,strength:.4}));const p=await save(alpha.id,r,'16点预算');const output=await exported(p,source,'r5-sixteen-points');const bad=copy(r);bad.geometry.manualControlPoints.push({...copy(point),id:'budget-extra'});await request('/photos/'+alpha.id+'/revisions',{parentId:p.currentRevisionId,recipe:bad,label:'over budget'},{version:p.version,expected:400});assert.equal((await api('/photos/'+alpha.id)).currentRevisionId,p.currentRevisionId);return {points:16,artifact:output.artifact.id};
  });
  await check('R5 非法几何输入拒绝且历史不变',async()=>{
    const p=await api('/photos/'+alpha.id);const count=(await api('/photos/'+alpha.id+'/revisions')).items.length;
    const changes=[p=>p.strength=true,p=>p.radius=.51,p=>p.x=-.1,p=>delete p.dy,p=>p.extra=0,p=>p.version=2,p=>{p.enabled=false;p.radius=0;},p=>p.dx='0.05',p=>{p.dx=.15;p.dy=.15;},p=>p.id=' '];
    for(const change of changes){const bad=copy(recipe);change(bad.geometry.manualControlPoints[0]);await request('/photos/'+alpha.id+'/revisions',{parentId:p.currentRevisionId,recipe:bad,label:'must reject'},{version:p.version,expected:400});}
    assert.equal((await api('/photos/'+alpha.id+'/revisions')).items.length,count);assert.equal((await api('/photos/'+alpha.id)).currentRevisionId,p.currentRevisionId);return {rejected:changes.length};
  });
  await check('R5 导出冻结几何版本，不随后续控制点变化',async()=>{
    const p=await save(alpha.id,recipe,'冻结液化');const batch=await request('/export-batches',{projectId,items:[{photoId:alpha.id,revisionId:p.currentRevisionId}],options:{format:'PNG',quality:95}});const r=copy(recipe);r.geometry.manualControlPoints[0].strength=.1;const next=await save(alpha.id,r,'后续液化');assert.notEqual(p.currentRevisionId,next.currentRevisionId);const out=await recordJob(await finished(batch.items[0].jobId),source,p.currentRevision.recipe,'r5-frozen');return {frozen:p.currentRevisionId,current:next.currentRevisionId,artifact:out.artifact.id};
  });
  await check('R5 独立逐像素float64基准检查实际预览与所有导出',async()=>{
    const file=path.join(runDir,'reshape-pixels.json');fs.writeFileSync(file,JSON.stringify(evidence));const tested=spawnSync(python,[path.join(root,'scripts/verify-reshape-download.py'),file],{encoding:'utf8',windowsHide:true,timeout:180000});assert.equal(tested.status,0,tested.stderr+tested.stdout);evidence.pixelValidation=JSON.parse(tested.stdout);return evidence.pixelValidation;
  });
  await check('R5 重启保留液化历史、冻结产物与原图',async()=>{
    const before=await api('/photos/'+portrait.id);await restart();assert.deepEqual((await api('/photos/'+portrait.id)).currentRevision,before.currentRevision);await page.reload();await loaded();await expect(page.locator('.save-status')).toHaveText('已保存');
    for(const r of evidence.cases){const response=await fetch(base+r.artifact.url);assert.equal(response.status,200);assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),r.artifact.sha256);}
    const hashes=new Set();for(const name of fs.readdirSync(path.join(runDir,'data/originals'),{recursive:true})){const f=path.join(runDir,'data/originals',name);if(fs.statSync(f).isFile())hashes.add(createHash('sha256').update(fs.readFileSync(f)).digest('hex'));}for(const f of Object.values(fixtures))assert.ok(hashes.has(f.sha256));return {revisionId:before.currentRevisionId,artifacts:evidence.cases.length,originalsUnchanged:true};
  });
}
