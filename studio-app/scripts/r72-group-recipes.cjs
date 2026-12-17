// Read-only TS snapshot supplied by r72-group-run.py. All editor I/O stays in memory.
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict'), crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'), snap=process.cwd();
const ts=require('typescript'), sources={};
require.extensions['.ts']=(mod,file)=>{
  const rel=path.relative(snap,file).replaceAll('\\','/'); assert.ok(!rel.startsWith('..'));
  const text=fs.readFileSync(file,'utf8'); sources['frontend/'+rel]=crypto.createHash('sha256').update(text).digest('hex');
  mod._compile(ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
};
global.fetch=()=>{throw Error('Network disabled')};
global.localStorage={getItem:()=>null,setItem(){},removeItem(){}};
const {createPinia,disposePinia,setActivePinia}=require('pinia');
const load=s=>require(path.join(snap,'src',s));
const {useEditor}=load('stores/editor'),{useWorkspace}=load('stores/workspace'),{useFaceDetection}=load('stores/face-detection');
const {api}=load('api/client'),{faceLandmarksApi,faceDetectionApi}=load('api/face-detection');
const {photoFixture}=require(path.join(snap,'tests/face-detection.fixture'));
const {clone,recipeHash}=load('domain/recipe'),{localLayersError}=load('domain/mask-validation');
const {skinRecipe,sharesProtection}=load('domain/skin-region');
const read=f=>JSON.parse(fs.readFileSync(path.join(root,'verification',f+'.json'),'utf8').replace(/^\uFEFF/,''));
const record=read('r40-beauty-sampling-live/group-actual-face-landmarks'),det=record.detection;
const old=read('r70-group/recipes').cases;
const golden=old.mixed.recipe.localAdjustments;
const share=l=>l.params.sharedProtection?.enabled??null;
const bare=l=>{const t=clone(l);delete t.params.sharedProtection;return t};
const flags=d=>d.localAdjustments.map(share);
async function create(groups,variant='normal') {
  const pinia=createPinia(); setActivePinia(pinia);
  try {
    const ws=useWorkspace(); ws.projectId='project';ws.mode='studio';
    ws.capabilities={worker:{},tools:['FACE_DETECT','FACE_LANDMARKS','FACE_PROTECTION','SHARED_FACE_PROTECTION'].map(toolId=>({toolId,availability:'READY',implementationState:'IMPLEMENTED',reason:''}))};
    const fixture=photoFixture(record.photoId);
    Object.assign(fixture.photo,{width:det.width,height:det.height,orientation:1,format:'JPEG',displayName:'group-four.jpg'});
    fixture.revision.recipe.source=clone(old.base.recipe.source);
    api.photo=async()=>clone(fixture.photo);api.revisions=async()=>({items:[clone(fixture.revision)]});
    api.preview=api.draft=async()=>({jobId:'preview',renderKey:'preview',revisionId:fixture.revision.id,previewQuality:'EXACT'});
    api.cancel=async()=>({}); faceDetectionApi.latest=faceLandmarksApi.latest=async()=>null; faceLandmarksApi.create=async()=>clone(record);
    const editor=useEditor();await editor.open(record.photoId);
    const state=useFaceDetection();state.precision='FINE';await require('vue').nextTick();await state.start();
    assert.equal(state.faces.length,6,state.error);assert.ok(state.sharedProtectionAvailable);
    const steps=[];
    for(const [j,ids] of groups.entries()) {
      if(j===1 && !['normal','unavailable'].includes(variant)) assert.ok(editor.update(r=>{
        const l=r.localAdjustments[0];
        switch(variant){
          case 'disabled':l.enabled=false;break;
          case 'zero':l.params.amount=0;break;
          case 'inverted':l.mask.inverted=true;break;
          case 'unprotected':l.mask.protection=0;break;
          case 'featuresOff':l.mask.features.forEach(f=>f.enabled=false);break;
          case 'explicitFalse':l.params.sharedProtection={version:1,enabled:false};break;
          case 'explicitTrue':l.params.sharedProtection={version:1,enabled:true};break;
          default:throw Error(variant);
        }
      }));
      const before=clone(editor.active.draft);
      state.showCandidates();state.previewReady=true;
      for(const n of ids)state.toggle('face-'+n);
      if(j===1&&variant==='unavailable'){ws.capabilities.tools.at(-1).availability='UNAVAILABLE';assert.equal(state.sharedProtectionAvailable,false);}
      assert.ok(state.canCreate,state.selectionError);assert.ok(state.createSelections(),state.error);
      const after=clone(editor.active.draft);assert.equal(after.localAdjustments.length,before.localAdjustments.length+ids.length);
      assert.deepEqual(after.localAdjustments.slice(0,before.localAdjustments.length),before.localAdjustments);
      assert.equal(localLayersError(after.localAdjustments),'');
      if(j){editor.undoDraft();assert.deepEqual(clone(editor.active.draft),before);editor.redoDraft();assert.deepEqual(clone(editor.active.draft),after);}
      steps.push({ids,flags:flags(after),priorLayersEqual:true,undoRedo:j>0});
    }
    const original=clone(editor.active.draft), order=groups.flat(), recipe=clone(original);
    const eligible=state.protectedFaces.length,missing=state.unsharedFaces.length;
    ws.mode='creative'; assert.equal(state.protectAllFaces(),false);assert.deepEqual(clone(editor.active.draft),original);
    ws.mode='studio';const applied=state.protectAllFaces(), updated=clone(editor.active.draft);
    const changed=eligible>=2 && missing>0 && variant!=='unavailable';
    assert.equal(applied,changed);
    const expected=clone(original);
    if(changed) for(const l of expected.localAdjustments)l.params.sharedProtection={version:1,enabled:true};
    assert.deepEqual(updated,expected);assert.equal(localLayersError(updated.localAdjustments),'');
    assert.equal(state.protectAllFaces(),false);assert.deepEqual(clone(editor.active.draft),updated);
    if(changed){editor.undoDraft();assert.deepEqual(clone(editor.active.draft),original);editor.redoDraft();assert.deepEqual(clone(editor.active.draft),updated);}
    const action={eligible,missing,applied,after:flags(updated),repeat:false,creative:false,undoRedo:changed};
    for(const [i,l] of recipe.localAdjustments.entries()){
      const ref=golden[order[i]-1];l.id=ref.id;updated.localAdjustments[i].id=ref.id;
      if(variant==='normal'||i>0)assert.deepEqual(bare(l),bare(ref));
    }
    return {recipe,steps,order,action,updated,shared:flags(recipe),warning:recipe.localAdjustments.map(l=>sharesProtection(recipe,l)),draftHash:await recipeHash(recipe)};
  } finally {disposePinia(pinia)}
}
async function main(){
  const cases={},checks={};
  for(const [name,groups] of Object.entries({together:[[1,3]],forward:[[1],[3]],reverse:[[3],[1]],mixed:[[1,2],[3]],reverseMixed:[[3,2],[1]]})){
    for(const group of groups)group.sort((a,b)=>a-b);
    const {updated,...result}=await create(groups);cases[name]=result;
    if(name==='forward'||name==='reverse'){
      assert.deepEqual(result.shared,[null,true]);assert.ok(result.action.applied);
      cases[name+'All']={recipe:updated,order:result.order,shared:flags(updated),draftHash:await recipeHash(updated)};
    }else assert.ok(result.shared.every(x=>x===true));
  }
  assert.deepEqual(cases.together.recipe,old.together.recipe);
  for(const variant of ['disabled','zero','inverted','unprotected','featuresOff','unavailable','explicitFalse','explicitTrue']){
    const {steps,action,shared}=await create([[1],[3]],variant);
    assert.equal(shared[1],variant.startsWith('explicit')?true:null);
    checks[variant]={steps,action};
  }
  const controls={};
  for(const name of ['forward','reverse']){
    const {recipe,order}=cases[name];const before=clone(recipe);
    for(const n of order){const i=order.indexOf(n),d=skinRecipe(recipe,recipe.localAdjustments[i].id,true),expected=clone(before);expected.localAdjustments[i].enabled=false;
      assert.deepEqual(d,expected);assert.deepEqual(recipe,before);controls[name+'Off'+n]=d;}
    const both=clone(recipe);for(const l of both.localAdjustments)l.params.sharedProtection={version:1,enabled:true};
    assert.equal(localLayersError(both.localAdjustments),'');assert.deepEqual(cases[name+'All'].recipe,both);
  }
  assert.deepEqual(cases.forwardAll.recipe,cases.together.recipe);
  controls.legacyForward=clone(old.separate.recipe);
  controls.legacyReverse=clone(old.separate.recipe);controls.legacyReverse.localAdjustments.reverse();
  for(const [name,legacy] of [['forward','legacyForward'],['reverse','legacyReverse']]){
    const current=clone(cases[name].recipe);delete current.localAdjustments[1].params.sharedProtection;assert.deepEqual(current,controls[legacy]);
  }
  process.stdout.write(JSON.stringify({sources,cases,checks,controls,node:process.version,typescript:ts.version}));
}
main().catch(e=>{console.error(e);process.exitCode=1});
