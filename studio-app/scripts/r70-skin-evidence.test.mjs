// node --test scripts/r70-skin-evidence.test.mjs
// The positive case reads the actual local receipt and selector inventory. Negative
// cases change cloned objects or substitute bytes in memory only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {files,current,sha} from './select-r63-web-build.mjs';
import {skin} from './r70-skin-evidence.mjs';

const io=files(fileURLToPath(new URL('../',import.meta.url)),{});
const real=io.read('.run/r70-skin-live-c745e149-d81f-4058-9f34-89b59d11418c/report.json');
const buildRef=io.ref('.run/r43-reliability-f527987a-650b-4273-8238-678348bc27d7/report.json');
const build=io.read(buildRef.file),cur=current(io),bad='0'.repeat(64);
const validate=(r,reader=io)=>skin(reader,r,build,cur,buildRef);
test('real R70 headless skin receipt, current source tree, Worker and JAR',()=>{
  assert.deepEqual(validate(real),{jarSha256:'343f269c02e615c8b8a39b09f41ae81cbbec1f95fe3905e273af3b4ef03db9c5',
    checks:7,records:2,comparisons:2,differentPixels:0,changedPixels:9816,previewPosts:2,fullWorkerExports:2,
    preservation:7,screenshots:6,onlySelectedDisabled:true,returnedToCurrent:true});
});

// Cache repeated JAR and log checks for rejection tests. Replaced files must
// still pass their updated SHA-256 checks so pixel comparisons are exercised.
const refs=new Map();
function reader(replacements) {
  function bytes(file,expected) {
    if(!replacements.has(file))return io.bytes(file,expected);
    const data=replacements.get(file);
    assert.equal(sha(data),expected,'Test substitution hash '+file);
    return data;
  }
  function ref(file,...expected) {
    if(replacements.has(file))return {file,sha256:sha(bytes(file,...expected))};
    const key=JSON.stringify([file,...expected]);
    if(!refs.has(key))refs.set(key,io.ref(file,...expected));
    return refs.get(key);
  }
  return {...io,bytes,ref};
}
function reject(name,pattern,change) {
  test('reject '+name,()=>{
    const r=structuredClone(real),replacements=new Map();
    change(r,replacements);
    assert.throws(()=>validate(r,reader(replacements)),pattern);
  });
}
reject('failed check',/studio-skin/,r=>r.checks[2].passed=false);
reject('foreign JAR',/Skin build and JAR/,r=>r.build.jarSha256=bad);
reject('foreign build receipt',/Skin build and JAR/,r=>r.build.sha256=bad);
reject('runner changed',/Hash scripts\/verify-r70/,r=>r.runner.sha256=bad);
reject('different product inputs',/Skin product inputs/,r=>r.productInputs['frontend/src/components/MaskControls.vue']=bad);
reject('different Worker',/Skin Worker runtime/,r=>r.workerInputs['worker/studio_worker/rendering.py']=bad);
reject('formal data changed',/Missing\/false data/,r=>r.protectedUnchanged.data=false);
reject('missing browser cleanup',/Processes remaining/,r=>r.browserCleanup.remaining.push(r.browserIdentities[0]));
reject('wrong restart package',/Skin restart/,r=>r.checks[4].result.sameJarSha256=bad);
reject('creative mode entry',/Skin creative mode/,r=>r.checks[3].result.advancedToolsHidden=false);
reject('foreign landmarks',/Skin detection/,r=>{
  const a=r.landmarks.attempts[0],m=JSON.parse(a.metrics_json);m.faceDetection.sourceSha256=bad;a.metrics_json=JSON.stringify(m);
});
reject('disabled skin range',/Skin two-layer recipe/,r=>r.baseline.recipe.localAdjustments[1].params.skinRange.enabled=false);
reject('changed framing',/Skin two-layer recipe/,r=>r.baseline.recipe.framing.flipX=false);
reject('mapping offset',/Skin sample pixel mapping/,r=>r.mapping.box.top++);
reject('sample coordinate instead of pixel center',/Skin request center/,r=>r.detailPosts[0].request.detailRegion.x=r.mapping.sample.sampleX);
reject('bypass disabling both layers across all receipts',/bypass skin recipe/,r=>{
  for(const v of [r.detailPosts[1].request,r.records[1].request,r.fullRenders[1]])v.recipe.localAdjustments[0].enabled=false;
});
reject('unrelated Worker edit',/bypass skin job request/,r=>r.records[1].request.recipe.colorNodes[0].params.contrast=1);
reject('wrong export recipe',/current skin full render/,r=>r.fullRenders[0].recipe=r.fullRenders[1].recipe);
reject('stale ticket',/skin ticket/,r=>r.records[0].ticket.draftHash=bad);
reject('CPU retry',/Skin CPU attempt/,r=>r.records[0].attempts.push(r.records[0].attempts[0]));
reject('wrong API region',/skin job/,r=>r.records[0].metrics.detailRegion.left++);
reject('FAST despite matching database metrics',/skin EXACT/,r=>{
  const a=r.records[1];a.workerMetrics.effectivePreviewQuality='FAST';a.attempts[0].metrics_json=JSON.stringify(a.workerMetrics);
});
reject('navigator shift',/Skin navigator/,r=>r.records[1].display.navigator[2].left+=2);
reject('return showing bypass result',/Skin display/,r=>r.returnCurrent=r.records[1].display);
reject('cancellation',/Skin mutations/,r=>r.network.push({event:'mutation',method:'POST',phase:'current',path:`/api/v1/jobs/${r.records[0].jobId}/cancel`}));
reject('extra detail POST',/Skin detailPosts/,r=>r.detailPosts.push(r.detailPosts[0]));
reject('draft change',/Skin draft and history/,r=>r.preservation[2].draftSha256=bad);
reject('undo stack change',/Skin draft and history/,r=>r.preservation[3].draftActions[0].disabled=true);
reject('history change after restart',/Skin draft and history/,r=>r.preservation.at(-1).revisionIds.push('extra'));
reject('fabricated comparison',/skin comparison/,r=>r.comparisons[0].differentChannels=1);
reject('fabricated skin effect',/Skin measured effect/,r=>r.effect.differentPixels=r.checks[2].result.changedPixels=1);
reject('other full PNG with corrected SHA and size',/current skin full crop pixels/,(r,files)=>{
  const [target,other]=r.fullRenders;files.set(target.file,io.bytes(other.file,other.sha256));
  target.sha256=other.sha256;target.size=other.size;
});
reject('replaced reference with corrected SHA',/skin reference pixels/,(r,files)=>{
  const [target,other]=r.comparisons;files.set(target.reference,io.bytes(other.reference,other.referenceSha256));
  target.referenceSha256=other.referenceSha256;
});
reject('missing screenshot',/Screenshots/,r=>r.screenshots.pop());
reject('swapped current and bypass screenshots with corrected hashes',/Skin screenshot (pixels|image)/,(r,files)=>{
  const [,a,b]=r.screenshots;
  files.set(a.file,io.bytes(b.file,b.sha256));files.set(b.file,io.bytes(a.file,a.sha256));
  [a.sha256,b.sha256]=[b.sha256,a.sha256];
});
