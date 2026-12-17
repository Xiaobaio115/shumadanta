import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {root, python} from './environment.mjs';

// Exercise the same two overlapping groups as R66 through an isolated application instance.
export async function checkPortraitWrites({base,photoId,read,jobId,detected,data,done}) {
  const url = '/photos/'+photoId;
  const photo = await read(url);
  const original = photo.currentRevision.recipe;
  assert.equal(detected.sourceSha256, original.source.originalSha256);
  const nonce=(await read('/system/bootstrap')).nonce;
  const headers={'Content-Type':'application/json','If-Match':`"${photo.version}"`,'X-Studio-Nonce':nonce};
  const log=[];
  function counts() {
    const q=spawnSync(python,['-B','-c',`import json,sys,sqlite3,pathlib
c=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True)
print(json.dumps([c.execute('select count(*) from '+t+' where photo_id=?',(sys.argv[2],)).fetchone()[0] for t in ('job','edit_revision')]))`,path.join(data,'app.db'),photoId],{encoding:'utf8',windowsHide:true});
    assert.equal(q.status,0,q.stderr);return JSON.parse(q.stdout);
  }
  function fixture(name) {
    const stored=JSON.parse(fs.readFileSync(path.join(root,'verification/r66-portrait/tasks',name+'.json'),'utf8')).job.request.recipe;
    assert.equal(stored.source.originalSha256,detected.sourceSha256);
    const recipe=structuredClone(original);
    recipe.geometry.targets=stored.geometry.targets;
    return recipe;
  }
  async function submit(route,recipe,reference,quality) {
    const payload=route==='revisions'?{parentId:photo.currentRevisionId,label:'合影校验',recipe}:{basisRevisionId:photo.currentRevisionId,recipe,previewQuality:quality,maxEdge:640};
    if(reference)payload.faceLandmarksJobId=reference;
    const res=await fetch(base+'/api/v1'+url+'/'+route,{method:'POST',headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});
    return {status:res.status,body:await res.json()};
  }
  const valid=fixture('accepted-6-EYE_HEIGHT');
  // Prove this exact request shape and task ID work before testing rejections.
  for(const quality of ['FAST','EXACT']) {
    const result=await submit('draft-previews',valid,jobId,quality);
    assert.ok(result.status>=200&&result.status<300,JSON.stringify(result));
    await done(result.body.data.jobId);
  }
  const before=counts();
  for(const [name,recipe,reference] of [['overlap-1',fixture('direct-1-FACE_WIDTH'),jobId],['overlap-3',fixture('direct-3-FACE_WIDTH'),jobId],['missing',valid,undefined],['unknown',valid,'00000000-0000-4000-b000-000000000000']]) {
    for(const [route,quality] of [['draft-previews','FAST'],['draft-previews','EXACT'],['revisions',undefined]]) {
      const {status,body}=await submit(route,recipe,reference,quality);
      assert.equal(status,400,JSON.stringify({name,route,status,error:body.error}));
      const expected = {'overlap-1':/采样范围可能触及邻脸/,'overlap-3':/锚点归属/,missing:/需要 faceLandmarksJobId/,unknown:/已成功的精细定位任务/};
      assert.match(body.error.message,expected[name]);
      log.push({name,route,quality,status,error:body.error.message});
    }
  }
  assert.equal(log.length,12);
  const after=counts();assert.deepEqual(after,before);
  const current=await read(url);
  assert.equal(current.version,photo.version);assert.deepEqual(current.currentRevision,photo.currentRevision);
  return {acceptedPreviews:2,rejections:log,before,after,versionUnchanged:true};
}
