// Isolated, headless R82 regression. Reuse the frozen lifecycle and UI helpers only.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root} from './environment.mjs';
const load = p => fs.readFileSync(path.resolve(root,p));
const sha = p => createHash('sha256').update(load(p)).digest('hex');
const {receipts} = JSON.parse(load('verification/R82-EVIDENCE.json'));
for (const rec of [receipts.coffee, receipts.build]) assert.equal(sha(rec.file),rec.sha256);
const runner = path.join(path.dirname(receipts.coffee.file),'runner.mjs');
assert.equal(sha(runner),'6ac41038b8b6abeab05dda708a80dc71341550b4f934d4f56013c5830bbed548');
const source = load(runner).toString('utf8').replaceAll('\r\n','\n');
function section(start,end) {
  const i=start ? source.indexOf(start) : 0, j=end ? source.indexOf(end,i+1) : source.length;
  assert.ok(i>=0 && j>i);return source.slice(i,j);
}
const setup = section(null,'const sample=')
  .replace('r82-rim-', 'r82-ring-')
  .replace('R82 local edge fitting of a single coffee photograph, exports and restart','R82 flattened ring with same-colour distractor')
  .replace('Synthetic bridge plus one existing coffee photograph','Synthetic opaque shapes in one RGB PNG');
const fixture = `
const sample=path.join(run,'scene.png');
const make=spawnSync(python,['-B','-c',\`from PIL import Image, ImageDraw
import sys
im=Image.new('RGB',(640,400),'#f5eedb');d=ImageDraw.Draw(im)
d.ellipse((90,76,338,324),fill='#286875');d.ellipse((155,141,273,259),fill='#f5eedb')
d.rounded_rectangle((416,108,574,292),radius=22,fill='#286875')
im.save(sys.argv[1])\`,sample],{encoding:'utf8',windowsHide:true});
assert.equal(make.status,0,make.stderr);
const baseline={points:[[57,148],[129,56],[245,39],[355,107],[376,224],[305,329],[197,366],[80,305]].map(([x,y])=>[x/640,y/400])};
report.fixture={file:rel(sample),sha256:hash(sample),size:[640,400],rough:baseline.points};
let rough,corrected;
write();console.log('R82 ring UI run: '+run);
`;
const importScene=section('try {\n port=await new Promise'," await check('C02")
  .replace('C01 actual coffee import and visible coarse polygon','S01 Load flat PNG and click eight loose vertices around the ring')
  .replace('R52 咖啡实图连续标记','同图圆环与同色方块')
  .replace('return {photoId,projectId,savedRevision,actualPoints:actual};',"await screenshot('rough');return {photoId,projectId,savedRevision,actualPoints:actual};");
const helpers=section(' const field=name=>', ' report.reference={');
const checks=`
 await check('S02 Fit with no foreground hints, retain hole and undo in one step',async()=>{
   const pending=page.waitForResponse(r=>r.url().endsWith('/object-selections')&&r.request().method()==='POST');
   await page.getByTestId('object-refine').click();const response=await pending;
   assert.ok(response.ok());const request=response.request().postDataJSON();
   assert.equal(request.analysisVersion,'grabcut-object-v2');assert.equal(request.hints?.length??0,0);
   await done((await response.json()).data.jobId);
   await expect.poll(async()=>(await polygon()).holes?.length,{timeout:20000}).toBe(1);
   corrected=await polygon();await assertUndo(rough,await recipe());await settleContours();await screenshot('fit');
   return {request,corrected};
 });
 await check('S03 Save hard edge and measure the actual transparent PNG',async()=>{
   await button('套索羽化 0 像素').click();await expect.poll(polygon).toEqual({...corrected,feather:0});
   await finishMask();const exp=await save('selected','TRANSPARENT',null,0);
   const measured=spawnSync(python,['-B','-c',\`import numpy as np,sys,json
from PIL import Image
src=np.array(Image.open(sys.argv[1]));out=np.array(Image.open(sys.argv[2]));assert out.shape==(400,640,4)
y,x=np.indices(src.shape[:2]);dark=src[:,:,0]<100
truth=dark & (x<400);other=dark & (x>=400);hole=(x-214)**2+(y-200)**2<=52**2
alpha=out[:,:,3];mask=alpha>=128
print(json.dumps(dict(iou=float((mask&truth).sum()/(mask|truth).sum()),otherPixels=int(other.sum()),otherNonzero=int(np.count_nonzero(alpha[other])),holePixels=int(hole.sum()),holeNonzero=int(np.count_nonzero(alpha[hole])),missed=int((truth&~mask).sum()),excess=int((~truth&mask).sum()))))\`,sample,path.join(root,exp.file)],{encoding:'utf8',windowsHide:true});
   assert.equal(measured.status,0,measured.stderr);const metrics=JSON.parse(measured.stdout);report.metrics=metrics;
   assert.ok(metrics.iou>=.95);assert.equal(metrics.otherNonzero,0);assert.equal(metrics.holeNonzero,0);
   assert.deepEqual(report.pageErrors,[]);return {exp,metrics};
 });
 assert.equal(report.checks.length,3);`;
const output=setup+fixture+importScene+helpers+checks+section('assert.ok(report.checks.every');
const temp=path.join(root,'scripts','.r82-ring-'+randomUUID()+'.mjs');
process.argv[2]=path.resolve(root,receipts.build.file);
fs.writeFileSync(temp,output,{flag:'wx'});
try {await import(pathToFileURL(temp).href);} finally {fs.unlinkSync(temp);}