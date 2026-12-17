// Reuse the isolated R68 lifecycle without editing its frozen release evidence.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root} from './environment.mjs';
const read=file=>fs.readFileSync(path.resolve(root,file),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const receipt=JSON.parse(read('verification/R80-EVIDENCE.json')).receipts.build;
assert.equal(hash(read(receipt.file)),receipt.sha256);
process.argv[2]=path.resolve(root,receipt.file);
const source=read('scripts/verify-r68-culling-live.mjs');
assert.equal(hash(source),'45f789eeaec60e52fa5af818d52dcdaa6827118cab6a1343657e0ca4a1147891');
assert.equal(hash(read('verification/r67-culling/evidence.json')),'e2bd6316d9b4b9c75d29ce95feb57e1e070848d1ddfd20f1f33fd0d3d6945349');
const init=`
  const selected=JSON.parse(fs.readFileSync(path.join(root,'releases/current-web-build.json')));
  assert.equal(selected.sha256,hash(jar));assert.equal(hash(path.join(root,selected.jar)),selected.sha256);
  report.pack=manifest.pack;
  const cases=manifest.sources.map(s=>[manifest.rows.find(r=>r.file===s.file).id]);
  assert.equal(cases.length,18);
  const ts=require('typescript');
  report.domain={};
  require.extensions['.ts']=(module,file)=>{
    const name=rel(file);report.domain[name]=hash(file);assert.equal(hash(file),build.frontendInputs[name],name);
    module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
  };
  const {reviewFaces,eyeReviewText}=require('./src/domain/culling-faces.ts');
`;
const loop=`
  for(const [id] of cases)await check(id,async()=>{
    phase=id;const sample=report.sources.find(s=>s.id===id);
    photo=photos.find(p=>p.displayName===sample.name);assert.ok(photo);baseline=await snapshot();await openCompare(photo);
    const p=panel(photo.id),pending=createResponse();await p.getByRole('button',{name:'检查人脸',exact:true}).click();
    const created=await realCreate(await pending);
    await expect(p.getByText(/检查完成，请结合原图复核|未定位到可检查的人脸/)).toBeVisible({timeout:180000});
    const job=await read('/photos/'+photo.id+'/face-landmarks');assert.equal(job.jobId,created.jobId);assert.equal(job.state,'SUCCEEDED');
    const d=job.detection;assert.equal(d.sourceSha256,sample.sha256);
    const faces=reviewFaces(d,culling.items.find(i=>i.photoId===photo.id).analysis);
    const rows=manifest.rows.filter(r=>r.file===sample.name),results=[];
    for(const row of rows){
      assert.deepEqual(row.scene.box,[0,0,d.width,d.height]);
      if(!row.faceId){
        assert.equal(faces.length,0);await expect(p.getByTestId('face-expression-review')).toHaveCount(0);
        const notice=(await p.getByText(/未定位到可检查的人脸/).textContent()).trim();
        results.push({id:row.id,faceId:null,eyes:row.eyes.map(e=>({hint:'UNDETECTED',label:notice,position:e.position}))});continue;
      }
      const index=faces.findIndex(f=>f.id===row.faceId);assert.ok(index>=0,row.id);
      const face=faces[index];
      if(faces.length>1)await p.getByLabel('查看哪张人脸').selectOption({index});
      await expect(p.getByRole('img',{name:'人脸 '+(index+1)+' 原始代理放大'})).toBeVisible();
      const eyes=face.eyes.map((eye,i)=>{
        const x=eye.center.x*d.width,y=eye.center.y*d.height,[l,t,r,b]=row.eyes[i].detail.box;
        assert.ok(x>=l&&x<r&&y>=t&&y<b,'Eye center outside reader crop '+row.id+' '+i);
        const hint=face.expression.eyes[i].hint;
        return {position:row.eyes[i].position,x,y,hint,label:'画面'+eye.side+'眼 · '+eyeReviewText(eye,hint)};
      });
      const labels=p.getByTestId('face-expression-review').locator('.needs-review');
      await expect(labels).toHaveText(eyes.map(e=>e.label));
      const actual=await labels.allTextContents();eyes.forEach((e,i)=>e.label=actual[i].trim());
      results.push({id:row.id,faceId:face.id,eyes});
    }
    report.records.push({jobId:job.jobId,sourceSha256:d.sourceSha256,detected:faces.length,results});
    write();await closeCompare();await preserved(id);return {id,jobId:job.jobId,targets:results.map(r=>r.id)};
  });
  assert.deepEqual(report.records.flatMap(x=>x.results.map(r=>r.id)).sort(),manifest.rows.map(r=>r.id).sort());
  assert.equal(new Set(report.records.map(x=>x.jobId)).size,18);
`;
const runner=source.replace('r68-culling-live-','r80-eyes-live-').replace('three licensed photos','18 licensed photos').replace('R68 逐眼复核','R80 逐眼复核')
  .replace(/  const cases=\[\[.*?;/,init).replace(/(result.photoIds|photos|culling.items|report.landmarkCreates)\.length,3/g,'$1.length,18')
  .replace(/  for\(const \[id,index,side\] of cases\)[\s\S]*?(?=  photo=report.kept;)/,loop);
assert.ok(runner.includes(loop)&&runner.includes(init));
const temp=path.join(root,'scripts',`.r80-eyes-${randomUUID()}.mjs`);
fs.writeFileSync(temp,runner,{flag:'wx'});
try{await import(pathToFileURL(temp).href)}finally{fs.unlinkSync(temp)}
