import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {root,python} from './environment.mjs';
const base='http://127.0.0.1:8080';
export async function verifyInteraction(ctx){
  const {page,check,api,until,loaded,runDir,report,expect,restart}=ctx;
  const evidence=report.interaction={scope:'Real direct overlay manipulation and explicit approximate/exact CPU previews',files:[],pixelEqualPairs:[]};
  async function request(route,body,{version,expected}={}){
    const {nonce}=await api('/system/bootstrap');
    const response=await fetch(base+'/api/v1'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':randomUUID(),...(version===undefined?{}:{'If-Match':'"'+version+'"'})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const payload=await response.json(); if(expected)assert.equal(response.status,expected,JSON.stringify(payload));else assert.ok(response.ok,route+': '+JSON.stringify(payload));return payload.data??payload;
  }
  const finished=id=>until(async()=>{const j=await api('/jobs/'+id);if(['FAILED','CANCELLED'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='SUCCEEDED'&&j;},180000);
  async function record(job,name,extra={}){const artifact=job.artifacts.find(a=>a.role==='PREVIEW'||a.role==='EXPORT');assert.ok(artifact);const res=await fetch(base+artifact.url);assert.equal(res.status,200);const output=path.join(runDir,name+(artifact.mime==='image/png'?'.png':'.jpg'));fs.writeFileSync(output,Buffer.from(await res.arrayBuffer()));const item={name,path:output,artifact,...extra};evidence.files.push(item);return item;}
  let fixtures,photos,projectId,large,alpha;
  await check('R7 导入大图与透明图，使用独立项目',async()=>{
    const made=spawnSync(python,[path.join(root,'scripts/make-interaction-fixtures.py'),path.join(runDir,'interaction-inputs')],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);fixtures=JSON.parse(made.stdout);
    await page.goto(base+'/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'新建项目并导入'}).click();await page.getByLabel('项目名称').fill('R7 画布与快速预览验收');await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(x=>x.path));
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();projectId=(await(await response).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:90000});photos=await until(async()=>{const p=(await api('/projects/'+projectId+'/photos')).items;return p.length===2&&p.every(x=>x.importState==='READY')&&p;},90000);await page.getByRole('button',{name:'完成',exact:true}).click();
    large=photos.find(p=>p.displayName==='interaction-large.png');alpha=photos.find(p=>p.displayName==='interaction-alpha.png');await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();await page.getByRole('button',{name:'打开 interaction-large.png',exact:true}).first().click();await loaded();return {projectId,photoId:large.id};
  });
  await check('R7 EXACT默认兼容，FAST票据与渲染键独立',async()=>{
    const p=await api('/photos/'+large.id),body={revisionId:p.currentRevisionId,maxEdge:640};
    const legacy=await request('/photos/'+p.id+'/previews',body),exact=await request('/photos/'+p.id+'/previews',{...body,previewQuality:'EXACT'}),fast=await request('/photos/'+p.id+'/previews',{...body,previewQuality:'FAST'});
    assert.equal(legacy.previewQuality,'EXACT');assert.equal(exact.previewQuality,'EXACT');assert.equal(fast.previewQuality,'FAST');assert.equal(legacy.renderKey,exact.renderKey);assert.notEqual(exact.renderKey,fast.renderKey);
    const a=await record(await finished(exact.jobId),'r7-neutral-exact',{expectedSize:[640,427]}),b=await record(await finished(fast.jobId),'r7-neutral-fast',{expectedSize:[640,427]});await finished(legacy.jobId);evidence.pixelEqualPairs.push([a.path,b.path]);evidence.qualityJobs={legacy,exact,fast};return evidence.qualityJobs;
  });
  await check('R7 非法质量拒绝，导出不接受预览质量',async()=>{
    const p=await api('/photos/'+large.id);
    for(const previewQuality of [null,0,true,'fast','AUTO',{},[]])await request('/photos/'+p.id+'/previews',{revisionId:p.currentRevisionId,previewQuality},{expected:400});
    await request('/export-batches',{projectId,items:[{photoId:p.id,revisionId:p.currentRevisionId}],options:{format:'PNG',previewQuality:'FAST'}},{expected:400});return {invalidPreviewValues:7,exportRejectsQuality:true};
  });
  await check('R7 透明图快速预览与精确路径在无需缩小时相同',async()=>{
    const p=await api('/photos/'+alpha.id);let items=[];
    for(const previewQuality of ['FAST','EXACT']){const t=await request('/photos/'+p.id+'/previews',{revisionId:p.currentRevisionId,maxEdge:1600,previewQuality});items.push(await record(await finished(t.jobId),'r7-alpha-'+previewQuality.toLowerCase(),{expectedSize:[720,480],sourceExact:fixtures['interaction-alpha.png'].path}));}
    evidence.pixelEqualPairs.push(items.map(x=>x.path));return {width:720,height:480,unchangedPixels:true};
  });
  const {verifyInteractionUi}=await import('./verify-interaction-ui.mjs');
  await verifyInteractionUi({...ctx,large,alpha,projectId,fixtures,request,finished,record,evidence});
  await check('R7 快速预览不改变原尺寸冻结导出',async()=>{
    const p=await api('/photos/'+alpha.id);const b=await request('/export-batches',{projectId,items:[{photoId:p.id,revisionId:p.currentRevisionId}],options:{format:'PNG'}});
    const item=await record(await finished(b.items[0].jobId),'r7-original-export',{expectedSize:[720,480],sourceExact:fixtures['interaction-alpha.png'].path});return {revisionId:p.currentRevisionId,artifactId:item.artifact.id};
  });
  await check('R7 下载产物由独立程序核验像素、尺寸、ICC和哈希',async()=>{
    const manifest=path.join(runDir,'interaction-downloads.json');fs.writeFileSync(manifest,JSON.stringify(evidence,null,2));const r=spawnSync(python,[path.join(root,'scripts/verify-interaction-download.py'),manifest],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  });
}
