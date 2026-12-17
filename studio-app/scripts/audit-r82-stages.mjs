import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {root} from './environment.mjs';
const file=p=>path.resolve(root,p), read=p=>JSON.parse(fs.readFileSync(file(p))), hash=p=>createHash('sha256').update(fs.readFileSync(file(p))).digest('hex');
const selected=read('releases/current-web-build.json'), release=read('verification/R82-EVIDENCE.json');
assert.equal(selected.sha256,'e2d0285f91437012de62bf49d1a554a981f00233a05eb2224a5cbec390e1fbc5');
assert.equal(hash(selected.jar),selected.sha256);assert.equal(selected.sourceReceipt,release.report.file);
assert.equal(hash(selected.sourceReceipt),release.report.sha256);
const tests=[
 ['M2','创作工具与局部修补',8,'r43-creative-workspace-live-c3f60519-54a9-47bd-b07b-7b85047b058a'],
 ['M2','模糊、贴纸和规则助手',7,'r82-easy-3ea20bd6-5c5e-433d-8ecd-1857223d8d0a'],
 ['F01','真实相机 RAW',6,'r43-raw-live-e7e38abe-e860-4e5d-b036-86e07fbcaca5'],
 ['F01','混合批量与故障恢复',9,'r82-batch-recheck-b77842a9-5c8b-462d-83d4-fb1e5a06e17b'],
 ['M3','图库、相册和裁剪',9,'r82-library-live-fea93020-1c73-43fa-a7bb-39eb9ea77aa1'],
 ['F02','双窗口保存冲突',4,'r77-conflict-live-f92dddbb-d909-4337-bbf6-07e9ee39dc98'],
 ['F03','多人互保与重开',9,'r74-group-live-4e49beb9-f44f-49ae-a0e4-b1357cdd7213'],
 ['F04','手绘腮红、空白牙眼层和跨模式定位',6,'r82-portrait-details-2f3085c1-9749-4849-a9a5-0a3b9ffceeaf'],
 ['F06','降噪与超分',7,'r68-detail-sr-77532ff3-9001-4d68-95f4-555848bd3863'],
 ['F07','18 张照片的逐眼提示和重启',20,'r82-eyes-live-9635ed6c-6a23-444c-9620-a84734fa1d5f'],
 ['A15','键盘、对比、弹窗与离线状态',17,'r43-accessibility-live-0cfdb6a2-f09d-4c3e-99fe-edf69c8a879b'],
 ['M2','首用卡自动回放',5,'r75-first-use-d01f64ed-0a97-46d9-99fc-72356b049bbc'],
 ['F05','实拍餐具局部贴边',7,'r82-rim-0b9b4df6-de11-4d4b-a5ef-5bee79ee158d'],
 ['F05','同色干扰下的圆环与孔洞',3,'r82-ring-8c9b27af-2281-4383-bb5c-ce56e8447538'],
];
const failed='.run/r43-library-live-a7f81c89-6abb-48ca-a1fe-63d885a8eba0/report.json';
assert.equal(read(failed).status,'failed');
const references={};
function bind(p,h){const actual=hash(p);if(h)assert.equal(actual,h,p);references[p]=actual;}
const rows=tests.map(([area,title,count,name],i)=>{
 const report=`.run/${name}/report.json`,r=read(report),b=r.build;
 assert.equal(r.runDir,`.run/${name}`);assert.equal(r.status,'passed');assert.equal(r.checks.length,count);assert.ok(r.checks.every(c=>c.passed));
 assert.equal(b.jarSha256??b.actualJarSha256,selected.sha256);assert.deepEqual(r.pageErrors,[]);
 assert.equal(r.lifecycle.at(-1).event,'stopped');assert.ok(r.lifecycle.filter(s=>s.event==='stopped').every(s=>s.remaining.length===0));
 assert.ok(Object.values(r.protectedUnchanged??{}).every(Boolean));assert.equal(r.workerSourcesUnchanged,true);
 for(const [key,value] of Object.entries(r))if(key.endsWith('Unchanged')&&typeof value==='boolean')assert.equal(value,true,key);
 bind(report);bind(`.run/${name}/runner.mjs`);
 for(const f of fs.readdirSync(file(r.runDir)))if(/\.(png|zip|jpg)$/i.test(f))bind(r.runDir+'/'+f);
 return {area,title,count,report,prior:i>=11};
});
const supplementary=read('verification/R82-SUPPLEMENT.json');
for(const [p,h] of Object.entries(supplementary.references))bind(p==='../阶段2-3验收.html'?'verification/R82-ACCEPTANCE-original.html.txt':p,h);
const host=read('verification/R82-EYES-HOST.json'),entry=read('verification/R82-STAGE-ACCEPTANCE.json');
for(const check of [entry,host]){assert.equal(check.status,'passed');assert.deepEqual(check.errors,[]);assert.equal(check.independentRatings,0);}
bind(host.file,host.sha256);bind(host.report,host.runSha256);bind('../阶段2-3验收.html',entry.pageSha256);
assert.equal(host.missingRecovery,true);assert.equal(host.disagreementNavigation,true);
for(const f of [failed,'verification/R82-SUPPLEMENT.json','verification/R82-EYES-HOST.json','verification/R82-STAGE-ACCEPTANCE.json','releases/current-web-build.json',release.receipts.build.file,'scripts/generate-r82-eyes-host.mjs','scripts/verify-r82-eyes-host.mjs','scripts/r82-batch-recheck.mjs','scripts/verify-r82-replay.mjs','scripts/verify-r82-library-live.mjs','scripts/verify-r82-portrait-details.mjs','scripts/audit-r82-stages.mjs'])bind(f);
const sum=rows=>rows.reduce((n,r)=>n+r.count,0);
const result={release:'R82',jar:selected.sha256,newChecks:sum(rows.filter(r=>!r.prior)),allChecks:sum(rows),rows,excludedAttempt:failed,engineeringChecks:'passed',independentRatings:0,qualityComplete:false,visualAcceptance:'REQUIRES_REVIEW',references};
const dest='verification/R82-STAGE-EXIT.json';
if(fs.existsSync(file(dest)))assert.deepEqual(read(dest),result);
else fs.writeFileSync(file(dest),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(result.newChecks,result.allChecks,Object.keys(references).length);
