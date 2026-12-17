import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID, createHash} from 'node:crypto';
import {root, python} from './environment.mjs';
const base = 'http://127.0.0.1:8080/api/v1';
const terminal = state => ['SUCCEEDED','PARTIAL','FAILED','CANCELLED'].includes(state);

export async function verifyCulling({page, check, api, until, loaded, runDir, report, expect, closeDialog, restart}) {
  report.culling = {scope: 'CPU statistical assistance on synthetic variants, not face-expression or aesthetic AI'};
  let projectId, photos, run, fixtures, exportBatch;
  const dialog = () => page.getByRole('dialog', {name:'辅助选片', exact:true});
  const item = id => page.getByTestId('culling-photo-'+id);
  const byName = name => photos.find(p=>p.displayName===name);
  async function request(route, body, method='POST', key=randomUUID(), expected=null) {
    const {nonce} = await api('/system/bootstrap');
    const response = await fetch(base+route, {method, headers:{'Content-Type':'application/json','X-Studio-Nonce':nonce,'Idempotency-Key':key}, body:JSON.stringify(body)});
    const result = await response.json();
    if(expected===null) assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(result)}`);
    else assert.equal(response.status, expected, `${route}: ${JSON.stringify(result)}`);
    return result.data ?? result;
  }
  const open = async () => { await page.getByRole('button',{name:'辅助选片',exact:true}).first().click(); await expect(dialog()).toBeVisible(); };
  await check('R2 创建独立选片项目并导入6张真实样本变体', async()=>{
    const made = spawnSync(python,[path.join(root,'scripts/make-culling-fixtures.py'),path.join(runDir,'culling-inputs')],{windowsHide:true,encoding:'utf8'});
    assert.equal(made.status,0,made.stderr);
    fixtures = JSON.parse(made.stdout);
    await page.goto('http://127.0.0.1:8080/',{waitUntil:'networkidle'});
    await page.getByRole('button',{name:'新建项目并导入'}).click();
    await page.getByLabel('项目名称').fill('R2 本机辅助选片验收');
    await page.locator('input[type=file]').setInputFiles(Object.values(fixtures).map(x=>x.path));
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/projects')&&r.request().method()==='POST');
    await page.getByRole('dialog').getByRole('button',{name:'导入照片',exact:true}).click();
    projectId=(await (await response).json()).data.id;
    await expect(page.getByRole('button',{name:'完成',exact:true})).toBeVisible({timeout:60000});
    photos=await until(async()=>{const p=(await api(`/projects/${projectId}/photos`)).items; return p.length===6&&p.every(x=>x.importState==='READY')&&p;},60000);
    await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'专业工作室',exact:true}).click();
    await loaded();
    report.culling.projectId=projectId;
    return {projectId, photos:photos.map(p=>({id:p.id,name:p.displayName}))};
  });
  await check('R2 编辑器全选后经真实界面提交辅助选片',async()=>{
    await page.getByRole('button',{name:'全选',exact:true}).click();
    await open();
    const response=page.waitForResponse(r=>r.url().endsWith(`/projects/${projectId}/culling-runs`)&&r.request().method()==='POST');
    await dialog().getByRole('button',{name:'开始分析',exact:true}).click();
    const createdResponse=await response;
    run=(await createdResponse.json()).data;
    const originalRequest=createdResponse.request();
    const same=await request(`/projects/${projectId}/culling-runs`,originalRequest.postDataJSON(),'POST',originalRequest.headers()['idempotency-key']);
    assert.equal(same.id,run.id);
    await request(`/projects/${projectId}/culling-runs`,{photoIds:[byName('coffee.png').id]},'POST',originalRequest.headers()['idempotency-key'],409);
    assert.equal(run.total,6);
    run=await until(async()=>{const value=await api('/culling-runs/'+run.id);return terminal(value.state)&&value;},90000);
    assert.equal(run.state,'SUCCEEDED',JSON.stringify(run));
    await expect(item(byName('portrait.png').id)).toBeVisible({timeout:30000});
    assert.equal(run.items.length,6);
    report.culling.runId=run.id;
    return {runId:run.id,completed:run.completed,algorithmVersion:run.algorithmVersion};
  });
  await check('R2 重复编码、模糊、曝光、低纹理统计与非链式分组可解释',async()=>{
    const analysis = name=>run.items.find(i=>i.photoId===byName(name).id).analysis;
    assert.equal(analysis('portrait.png').sourcePixelHash,analysis('portrait-copy.png').sourcePixelHash);
    assert.notEqual(analysis('portrait.png').sourceSha256,analysis('portrait-copy.png').sourceSha256);
    assert.ok(analysis('portrait.png').sharpness>analysis('portrait-soft.png').sharpness);
    assert.ok(analysis('portrait.png').meanLuma>analysis('portrait-dark.png').meanLuma);
    assert.ok(analysis('portrait-dark.png').flags.includes('DARK'));
    assert.ok(analysis('blank.png').flags.includes('LOW_DETAIL'));
    const group=run.groups.find(g=>g.photoIds.includes(byName('portrait.png').id));
    assert.ok(group.photoIds.includes(byName('portrait-copy.png').id));
    assert.ok(!group.photoIds.includes(byName('coffee.png').id));
    assert.ok(!group.photoIds.includes(byName('blank.png').id));
    assert.deepEqual([...run.groups.flatMap(g=>g.photoIds)].sort(),photos.map(p=>p.id).sort());
    for (const member of run.items) {
      assert.equal(member.decision,'UNREVIEWED');
      assert.equal(member.analysis.sourceSha256,fixtures[member.displayName].sha256);
      assert.ok(member.analysis.score>=0&&member.analysis.score<=100);
    }
    // Independent pairwise oracle: every approximate group is a clique, never a transitive chain.
    for (const g of run.groups) for(let i=0;i<g.photoIds.length;i++) for(let j=i+1;j<g.photoIds.length;j++) {
      const a=run.items.find(x=>x.photoId===g.photoIds[i]).analysis;
      const b=run.items.find(x=>x.photoId===g.photoIds[j]).analysis;
      if(a.sourcePixelHash===b.sourcePixelHash&&a.width===b.width&&a.height===b.height) continue;
      assert.equal(g.kind,'SIMILAR');
      const hamming=(BigInt('0x'+a.dHash)^BigInt('0x'+b.dHash)).toString(2).replaceAll('0','').length;
      assert.ok(hamming<=8);
      assert.ok(a.histogram.reduce((n,x,k)=>n+Math.abs(x-b.histogram[k]),0)<=.25+1e-9);
      assert.ok(Math.abs(a.width/a.height-b.width/b.height)/Math.max(a.width/a.height,b.width/b.height)<=.05+1e-9);
      assert.ok(a.lumaStd>=.02&&b.lumaStd>=.02);
    }
    fs.writeFileSync(path.join(runDir,'culling-analysis.json'),JSON.stringify(run,null,2));
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r2-culling-desktop.png')});
    return {groups:run.groups,metrics:run.items.map(i=>({name:i.displayName,sharpness:i.analysis.sharpness,meanLuma:i.analysis.meanLuma,flags:i.analysis.flags}))};
  });
  await check('R2 原始代理并排比对、放大和返回选片正常',async()=>{
    const name='portrait.png';
    await item(byName(name).id).getByRole('button',{name:'查看原始代理 '+name,exact:true}).click();
    const compare=page.getByRole('dialog',{name:'原始代理比对',exact:true});
    await expect(compare).toBeVisible();
    await compare.getByLabel('比对参考照片').selectOption(byName('portrait-soft.png').id);
    await expect(compare.locator('.compare-panes figure')).toHaveCount(2);
    for(const image of await compare.locator('.compare-panes img').all()) await expect.poll(()=>image.evaluate(i=>i.complete&&i.naturalWidth>0)).toBe(true);
    await compare.getByRole('button',{name:'放大代理',exact:true}).click();
    await expect(compare.getByRole('button',{name:'适应画布',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r2-proxy-compare.png')});
    await compare.getByRole('button',{name:'关闭对话框',exact:true}).click();
    await expect(dialog()).toBeVisible();
  });
  await check('R2 手动保留与跳过落库，过期版本不能覆盖选择',async()=>{
    const sharp=byName('portrait.png').id, other=byName('coffee.png').id, soft=byName('portrait-soft.png').id;
    for (const [id,label] of [[sharp,'保留'],[other,'保留'],[soft,'跳过']]) {
      await item(id).getByRole('button',{name:label,exact:true}).click();
      await until(async()=>{const r=await api('/culling-runs/'+run.id);return r.items.find(i=>i.photoId===id).decision===(label==='保留'?'KEEP':'SKIP')&&r;});
    }
    const stale=run.version;
    run=await api('/culling-runs/'+run.id);
    assert.ok(run.version>stale);
    await request('/culling-runs/'+run.id+'/decisions',{expectedVersion:stale,items:[{photoId:soft,decision:'KEEP'}]},'PATCH',randomUUID(),409);
    const after=await api('/culling-runs/'+run.id);
    assert.equal(after.items.find(i=>i.photoId===soft).decision,'SKIP');
    return {version:after.version,decisions:after.items.map(i=>({photoId:i.photoId,decision:i.decision}))};
  });
  await check('R2 重启完整应用后选片历史、指标和手工状态恢复',async()=>{
    const before=await api('/culling-runs/'+run.id);
    await closeDialog();
    await restart();
    await page.reload();await loaded();await open();
    const after=await api('/culling-runs/'+run.id);
    assert.deepEqual(after,before);
    assert.ok((await api(`/projects/${projectId}/culling-runs`)).items.some(r=>r.id===run.id));
    await expect(item(byName('portrait-soft.png').id)).toBeVisible({timeout:20000});
    for(const width of [1024,1440]) {
      await page.setViewportSize({width,height:900});
      await expect(dialog().getByRole('button',{name:'将保留照片选入编辑器',exact:true})).toBeVisible();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.screenshot({animations:'disabled',path:path.join(runDir,`r2-culling-${width}.png`)});
    }
    return {runId:run.id,version:after.version};
  });
  await check('R2 保留结果交给编辑器并真实导出所选2张照片',async()=>{
    await dialog().getByRole('button',{name:'将保留照片选入编辑器',exact:true}).click();
    await expect(dialog()).toHaveCount(0);
    await page.locator('.export-button').click();
    await page.getByLabel('文件格式').selectOption('PNG');
    const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/export-batches')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'开始导出',exact:true}).click();
    exportBatch=(await (await response).json()).data;
    assert.deepEqual(exportBatch.items.map(x=>x.photoId).sort(),[byName('portrait.png').id,byName('coffee.png').id].sort());
    await until(async()=>{const b=await api('/export-batches/'+exportBatch.id);return b.items.every(i=>i.state==='SUCCEEDED')&&b;},60000);
    exportBatch=await api('/export-batches/'+exportBatch.id);
    const download=page.waitForEvent('download');
    const card=page.locator(`[data-batch-id="${exportBatch.id}"]`);
    const link=card.getByRole('button',{name:/一键下载 ZIP/}).or(card.getByRole('link',{name:/一键下载 ZIP/}));
    await expect(link).toBeEnabled({timeout:30000});
    await link.click();const native=await download;
    assert.equal(await native.failure(),null);
    const file=path.join(runDir,'r2-selected.zip');await native.saveAs(file);
    const record=path.join(runDir,'r2-selected-zip.json');fs.writeFileSync(record,JSON.stringify({file,batch:exportBatch}));
    const verified=spawnSync(python,[path.join(root,'scripts/verify-export-zip.py'),record],{windowsHide:true,encoding:'utf8'});
    assert.equal(verified.status,0,verified.stderr);
    await closeDialog();
    return {batchId:exportBatch.id,validation:JSON.parse(verified.stdout)};
  });
  await check('R2 打开与关闭选片不会丢失实时编辑草稿',async()=>{
    await page.getByLabel('曝光数值').fill('0.3');await page.getByLabel('曝光数值').press('Tab');
    await expect(page.locator('.save-status')).toHaveText('未保存');
    await open();await closeDialog();
    await expect(page.getByLabel('曝光数值')).toHaveValue('0.3');
    await expect(page.locator('.save-status')).toHaveText('未保存');
    await page.getByRole('button',{name:'保存版本',exact:true}).click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
  });
  await check('R2 部分分析失败明确显示，修复后仅重试失败照片',async()=>{
    const sharp=byName('portrait.png').id, coffee=byName('coffee.png').id;
    const dataDir=path.resolve(runDir,'data');
    const dbFile=fs.readdirSync(dataDir).find(name=>name.endsWith('.db'));
    const query='import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute("SELECT b.storage_key FROM photo_asset p JOIN file_blob b ON b.id=p.original_blob_id WHERE p.id=?",(sys.argv[2],)).fetchone()[0])';
    const lookup=spawnSync(python,['-c',query,path.join(dataDir,dbFile),sharp],{windowsHide:true,encoding:'utf8'});
    assert.equal(lookup.status,0,lookup.stderr);
    const original=path.resolve(dataDir,lookup.stdout.trim()), hidden=original+'.r2-fault';
    assert.ok(original.startsWith(dataDir+path.sep));assert.ok(original.includes(path.sep+'originals'+path.sep));
    assert.ok(!fs.existsSync(hidden));
    let partial;
    fs.renameSync(original,hidden);
    try {
      partial=await request(`/projects/${projectId}/culling-runs`,{photoIds:[sharp,coffee]});
      partial=await until(async()=>{const r=await api('/culling-runs/'+partial.id);return terminal(r.state)&&r;},60000);
      assert.equal(partial.state,'PARTIAL');
      assert.equal(partial.items.find(i=>i.photoId===sharp).jobState,'FAILED');
      assert.equal(partial.items.find(i=>i.photoId===coffee).jobState,'SUCCEEDED');
    } finally {fs.renameSync(hidden,original);}
    await open();
    await dialog().getByLabel('选片历史').selectOption(partial.id);
    await expect(item(sharp).getByRole('button',{name:'重试',exact:true})).toBeVisible();
    await page.screenshot({animations:'disabled',path:path.join(runDir,'r2-partial-analysis.png')});
    const originalSuccess=partial.items.find(i=>i.photoId===coffee).jobId;
    const originalFailed=partial.items.find(i=>i.photoId===sharp).jobId;
    await item(sharp).getByRole('button',{name:'重试',exact:true}).click();
    const repaired=await until(async()=>{const r=await api('/culling-runs/'+partial.id);return r.state==='SUCCEEDED'&&r;},60000);
    assert.equal(repaired.items.find(i=>i.photoId===coffee).jobId,originalSuccess);
    assert.notEqual(repaired.items.find(i=>i.photoId===sharp).jobId,originalFailed);
    await closeDialog();
    return {runId:partial.id,failedJob:originalFailed,retryJob:repaired.items.find(i=>i.photoId===sharp).jobId,successfulJobUnchanged:originalSuccess};
  });
  await check('R2 原图文件哈希保持不变',async()=>{
    const script='import sqlite3,json,sys; c=sqlite3.connect(sys.argv[1]); print(json.dumps(c.execute("SELECT b.storage_key,b.sha256 FROM photo_asset p JOIN file_blob b ON b.id=p.original_blob_id WHERE p.project_id=?",(sys.argv[2],)).fetchall()))';
    const dataDir=path.join(runDir,'data');
    const dbFile=fs.readdirSync(dataDir).find(name=>name.endsWith('.db'));
    assert.ok(dbFile,'isolated database exists');
    const lookup=spawnSync(python,['-c',script,path.join(dataDir,dbFile),projectId],{windowsHide:true,encoding:'utf8'});
    assert.equal(lookup.status,0,lookup.stderr);
    const rows=JSON.parse(lookup.stdout);assert.equal(rows.length,6);
    for(const [key,hash] of rows) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(dataDir,key))).digest('hex'),hash);
    return {originalsVerified:rows.length};
  });
}
