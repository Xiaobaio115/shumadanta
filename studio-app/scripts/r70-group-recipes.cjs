// Offline R70 recipes. The archived API response replaces HTTP, not mask or draft logic.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const load = name => require(require.resolve(name, {paths:[path.join(root,'frontend')]}));
const ts = load('typescript'), sources = {};
require.extensions['.ts'] = (mod, file) => {
  const text = fs.readFileSync(file, 'utf8');
  sources[path.relative(root,file).replaceAll('\\','/')] = crypto.createHash('sha256').update(text).digest('hex');
  mod._compile(ts.transpileModule(text, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText, file);
};
global.fetch = () => {throw Error('Network disabled')};
global.localStorage = {getItem:()=>null, setItem(){}, removeItem(){}};
const {createPinia, disposePinia, setActivePinia} = load('pinia');
const {useEditor} = require('../frontend/src/stores/editor');
const {useWorkspace} = require('../frontend/src/stores/workspace');
const {useFaceDetection} = require('../frontend/src/stores/face-detection');
const {api} = require('../frontend/src/api/client');
const {faceLandmarksApi,faceDetectionApi} = require('../frontend/src/api/face-detection');
const {photoFixture} = require('../frontend/tests/face-detection.fixture');
const {clone, recipeHash} = require('../frontend/src/domain/recipe');
const {faceDetectionError, faceRetouchLayer} = require('../frontend/src/domain/face-detection');
const {FACE_CONTOURS} = require('../frontend/src/domain/face-landmarks');
const {beautyParams} = require('../frontend/src/domain/beauty');
const {localLayersError} = require('../frontend/src/domain/mask-validation');
const {skinRecipe,skinFocus,sharesProtection} = require('../frontend/src/domain/skin-region');
const {detailBox} = require('../frontend/src/domain/detail-region');
const archive = name => JSON.parse(fs.readFileSync(path.join(root,'verification/r40-beauty-sampling-live',name+'.json'),'utf8').replace(/^\uFEFF/,''));
const saved = archive('group-full-six-beauty-balanced-saved-recipe');
const record = archive('group-actual-face-landmarks'), det = record.detection;
const photo = {width:det.width,height:det.height,orientation:1};
assert.equal(faceDetectionError(det,{...photo,sourceSha256:saved.source.originalSha256}), '');
assert.equal(record.photoId, saved.source.photoId);
assert.equal(det.faces.length,6);
assert.ok(!det.skippedFaces && !det.truncated);
function checkNear(a,b) {
  if (typeof a==='number') assert.ok(Math.abs(a-b)<1e-12,`${a} vs ${b}`);
  else if (a && typeof a==='object') {
    assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort());
    for (const key of Object.keys(a)) checkNear(a[key],b[key]);
  } else assert.equal(a,b);
}
function preset(level) {
  const d=clone(saved);
  d.localAdjustments.forEach((l,i)=>{
    checkNear(l.mask,faceRetouchLayer(det.faces[i]).mask);
    const s=l.params.skinRange;
    l.params=beautyParams(det.faces[i],level,{x:s.sampleX,y:s.sampleY});
  });
  return d;
}
async function professional(groups) {
  const pinia=createPinia(); setActivePinia(pinia);
  const ws=useWorkspace(); ws.projectId='project';
  ws.capabilities={worker:{},tools:['FACE_DETECT','FACE_LANDMARKS','FACE_PROTECTION','SHARED_FACE_PROTECTION'].map(toolId=>({toolId,availability:'READY',implementationState:'IMPLEMENTED',reason:''}))};
  const fixture=photoFixture(record.photoId);
  Object.assign(fixture.photo,photo,{format:'JPEG',displayName:'group-four.jpg'});
  fixture.revision.recipe.source=clone(saved.source);
  api.photo=async()=>clone(fixture.photo); api.revisions=async()=>({items:[clone(fixture.revision)]});
  api.preview=api.draft=async()=>({jobId:'preview',renderKey:'preview',revisionId:fixture.revision.id,previewQuality:'EXACT'});
  api.cancel=async()=>({}); faceDetectionApi.latest=faceLandmarksApi.latest=async()=>null;
  faceLandmarksApi.create=async()=>clone(record);
  const editor=useEditor(); await editor.open(record.photoId);
  const state=useFaceDetection(); state.precision='FINE'; await load('vue').nextTick(); await state.start();
  assert.equal(state.faces.length,6,state.error);
  assert.equal(state.sharedProtectionAvailable,true);
  for(const ids of groups){
    state.showCandidates(); state.previewReady=true;
    for(const n of ids) state.toggle('face-'+n);
    assert.ok(state.canCreate,state.selectionError); assert.ok(state.createSelections(),state.error);
  }
  const d=clone(editor.active.draft);
  // The only normalized field is the random UUID. Keep identity stable across runs.
  d.localAdjustments.forEach((l,i)=>{
    const source=saved.localAdjustments[groups.flat()[i]-1]; checkNear(l.mask,source.mask); l.id=source.id;
  });
  await recipeHash(d); disposePinia(pinia); return d;
}
async function main(){
  checkNear(saved,preset('BALANCED'));
  const drafts={base:{...saved,localAdjustments:[]},balanced:saved,polished:preset('POLISHED'),natural:preset('NATURAL'),
    together:await professional([[1,3]]), separate:await professional([[1],[3]]),
    mixed:await professional([[1,2],[3]])};
  const stripped=clone(drafts.together); for(const l of stripped.localAdjustments) delete l.params.sharedProtection;
  assert.deepEqual(stripped,drafts.separate);
  const cases={}, details=[];
  async function add(name,recipe){
    assert.equal(localLayersError(recipe.localAdjustments),'');
    cases[name]={recipe,draftHash:await recipeHash(recipe)};
  }
  for(const [name,d] of Object.entries(drafts)){
    const before=clone(d), layers=d.localAdjustments;
    if(!layers.length){await add(name,d); continue;}
    const current=skinRecipe(d,layers[0].id,false); assert.deepEqual(current,before); await add(name,current);
    cases[name].sharesWarning=layers.map(l=>sharesProtection(d,l));
    for(const [index,l] of layers.entries()){
      const n=saved.localAdjustments.findIndex(a=>a.id===l.id)+1;
      if(name!=='balanced' && ![1,3].includes(n)) continue;
      const off=name+'-off'+n, bypass=skinRecipe(d,l.id,true);
      const expected=clone(before); expected.localAdjustments[index].enabled=false;
      assert.deepEqual(bypass,expected); assert.deepEqual(d,before);
      await add(off,bypass);
      const auto=skinFocus(photo,d,l);
      cases[off].focus=detailBox(photo,d,auto);
      if(n===1 && ['balanced','polished','together','separate','mixed'].includes(name)) {
        const points={cross:{x:2285.5/det.width,y:1022.5/det.height}};
        if(['balanced','together'].includes(name)) points.auto=auto;
        for(const [location,point] of Object.entries(points)) for(const id of [name,off])
          details.push({id,location,point,box:detailBox(photo,cases[id].recipe,point)});
      }
    }
  }
  // Photo remains unchanged by the donor at this sub-quantization amount.
  // Verify with a solo export before interpreting it as a retained-guard control.
  for(const name of ['balanced','together']) {
    const tiny=clone(drafts[name]); tiny.localAdjustments[0].params.amount=1e-6;
    await add(name+'-guard',tiny); await add(name+'-tinySolo',{...tiny,localAdjustments:tiny.localAdjustments.slice(0,1)});
    const zero=clone(drafts[name]); zero.localAdjustments[0].params.amount=0; await add(name+'-zero',zero);
  }
  process.stdout.write(JSON.stringify({sources,cases,details,contours:FACE_CONTOURS,node:process.version,typescript:ts.version}));
}
main().catch(e=>{console.error(e);process.exitCode=1});

