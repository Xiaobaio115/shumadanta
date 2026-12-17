import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Runs only with the isolated recovery harness. No direct DB writes or fake API results.
export async function verifyComputeInterruption(h) {
 const {root,run,data,base,python,page,expect,report,hash,rel,read,until,check,fixture,importPhoto,bootWorker,done,ledger,closeTasks,image,crashWorker,queueExport,refresh,expectedState,exportItem,exportPanel,tasks,retry,content,comparePng,screenshot,activeChildren,heartbeats,completions,exportArtifacts,setContext}=h;
 let photoId,projectId,revisionId,baseline,baselineContent,cancelBatch;
 const stagedFiles=id=>{
  const dir=path.join(data,'tmp',id),files=[];
  function walk(p){if(!fs.existsSync(p))return;for(const item of fs.readdirSync(p,{withFileTypes:true})){
   assert.ok(!item.isSymbolicLink());const next=path.join(p,item.name);if(item.isDirectory())walk(next);else files.push(rel(next));
  }}walk(dir);return files;
 };
 const noCompletion=id=>!completions.some(c=>c.path.includes('/'+id+'/complete'));
 async function computing(id){
  const heartbeat=await until('actual DETAIL heartbeat during export',async()=>{
   const job=await read('/jobs/'+id);assert.ok(!['SUCCEEDED','FAILED','CANCELLED'].includes(job.state),'Missed computation window: '+job.state);
   return heartbeats.findLast(h=>h.jobId===id&&h.stage==='DETAIL'&&h.progress<.75);
  },90000);
  const before=activeChildren();assert.ok(before.length>0,'Actual child interpreter required');
  await delay(180);const after=activeChildren();
  assert.ok(after.length>0);let cpuDelta=0;
  for(const p of after){const previous=before.find(q=>q.pid===p.pid&&q.created===p.created);assert.ok(previous,'Compute process identity changed');cpuDelta+=p.cpuSeconds-previous.cpuSeconds;}
  assert.ok(cpuDelta>.02,'Child must be actively consuming CPU after DETAIL heartbeat');
  assert.ok(noCompletion(id),'Completion must not have been sent');assert.deepEqual(stagedFiles(id),[],'No encoded output may exist at interruption');
  const observation={jobId:id,heartbeat,before,after,cpuDelta,stagedFiles:[],completionSent:false,at:new Date().toISOString()};
  report.computeWindows??=[];report.computeWindows.push(observation);return observation;
 }
 await check('C01 saved denoise recipe exports full-resolution stress fixture as control',async()=>{
  const source=path.join(root,'frontend/public/samples/coffee.png'),sourceSha=hash(source);
  const resized=spawnSync(python,['-B','-X','utf8','-c',`from PIL import Image
import sys
with Image.open(sys.argv[1]) as im:
 im.convert('RGB').resize((4800,3200),Image.Resampling.LANCZOS).save(sys.argv[2],format='PNG')`,source,fixture],{cwd:root,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.equal(resized.status,0,resized.stderr);assert.equal(hash(source),sourceSha);
  report.inputs=[{file:rel(fixture),sha256:hash(fixture),source:rel(source),sourceSha256:sourceSha,kind:'Enlarged CC0 coffee CPU stress fixture, not an independent photograph',dimensions:[4800,3200]}];
  const imported=await importPhoto('计算中断与恢复');photoId=imported.photoIds[0];await bootWorker();await done(imported.ingestJobIds[0]);
  let photo=await read('/photos/'+photoId);projectId=photo.projectId;setContext(photo);
  await closeTasks();await page.goto(base+'/#/studio/'+projectId+'?photoId='+photoId);await image();
  await page.getByRole('button',{name:'细节增强',exact:true}).click();
  await page.getByLabel('基础降噪数值',{exact:true}).fill('0.5');
  const save=page.waitForResponse(r=>r.url().endsWith('/photos/'+photoId+'/revisions')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'保存版本',exact:true}).click();assert.ok((await save).ok());
  photo=await read('/photos/'+photoId);assert.equal(photo.currentRevision.recipe.detail.denoise,.5);setContext(photo);revisionId=photo.currentRevisionId;await image();
  baseline=ledger(photoId);assert.equal(baseline.revisions.length,2);
  const batch=await queueExport();await done(batch.items[0].jobId);baselineContent=await content(batch.items[0].jobId,'control-export');
  const after=ledger(photoId);assert.equal(exportArtifacts(after).length,1);assert.deepEqual(after.revisions,baseline.revisions);
  await refresh();await expectedState(batch.id,'已完成');
  return {photoId,projectId,revisionId,recipe:photo.currentRevision.recipe,dimensions:[photo.width,photo.height],batch,content:baselineContent,after};
 });
 await check('C02 user cancellation during active detail computation stops child and publishes no output',async()=>{
  await closeTasks();cancelBatch=await queueExport();const id=cancelBatch.items[0].jobId;const window=await computing(id);
  const pending=page.waitForResponse(r=>r.url().endsWith('/jobs/'+id+'/cancel')&&r.request().method()==='POST');
  await exportItem(cancelBatch.id).getByRole('button',{name:'取消任务',exact:true}).click();const response=await pending;assert.ok(response.ok());assert.equal((await response.json()).data.state,'CANCEL_REQUESTED');
  await until('compute cancellation complete',async()=>(await read('/jobs/'+id)).state==='CANCELLED',20000);
  await until('cancelled child exited',()=>activeChildren().length===0,10000);
  assert.ok(noCompletion(id));assert.deepEqual(stagedFiles(id),[]);
  const after=ledger(photoId);assert.deepEqual(after.revisions,baseline.revisions);assert.equal(exportArtifacts(after).length,1);
  assert.deepEqual(after.attempts.filter(a=>a.job_id===id).map(a=>a.state),['CANCELLED']);
  await refresh();await expectedState(cancelBatch.id,'已取消');await expect(exportPanel(cancelBatch.id).getByRole('button',{name:'一键下载 ZIP',exact:true})).toBeDisabled();
  await expect(exportItem(cancelBatch.id).getByRole('link',{name:'下载 PNG',exact:true})).toHaveCount(0);await screenshot('compute-cancelled');
  return {window,after,childExited:true,completionSent:false,stagedFiles:[]};
 });
 await check('C03 crash during active detail computation recovers once after real lease expiry with identical pixels',async()=>{
  const retried=await retry(cancelBatch.id,cancelBatch.items[0].jobId);const window=await computing(retried.id);
  const stopped=await crashWorker('export-worker-crashed-during-detail-computation');assert.ok(noCompletion(retried.id));assert.deepEqual(stagedFiles(retried.id),[]);
  const pending=await fetch(base+'/api/v1/export-batches/'+cancelBatch.id+'/download');assert.equal(pending.status,409);assert.equal((await pending.json()).error.code,'BATCH_NOT_READY');
  const restartedAt=Date.now();await bootWorker();await done(retried.id);
  const after=ledger(photoId),attempts=after.attempts.filter(a=>a.job_id===retried.id);
  assert.deepEqual(attempts.map(a=>a.state),['EXPIRED','SUCCEEDED']);assert.equal(attempts[0].error_code,'LEASE_EXPIRED');
  assert.equal(exportArtifacts(after).length,2);const artifacts=exportArtifacts(after).filter(a=>a.job_id===retried.id);assert.equal(artifacts.length,1);assert.equal(artifacts[0].attempt_id,attempts[1].id);
  assert.deepEqual(after.revisions,baseline.revisions);assert.equal((await read('/jobs/'+cancelBatch.items[0].jobId)).state,'CANCELLED');
  const recovered=await content(retried.id,'compute-recovered-export');const pixelComparison=comparePng(baselineContent,recovered);
  assert.equal(hash(fixture),report.inputs[0].sha256);assert.equal(hash(path.join(root,report.inputs[0].source)),report.inputs[0].sourceSha256);
  await refresh();await expectedState(cancelBatch.id,'已完成');await expect(exportPanel(cancelBatch.id).getByRole('button',{name:'一键下载 ZIP',exact:true})).toBeEnabled();await screenshot('compute-recovered');
  return {window,stopped,recoveredInMs:Date.now()-restartedAt,attempts,after,recovered,pixelComparison,sourceUnchanged:true};
 });
}