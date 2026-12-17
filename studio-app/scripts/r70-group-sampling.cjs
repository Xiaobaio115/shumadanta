// Re-sample the archived six meshes with the current production domain functions.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const ts=require(require.resolve('typescript',{paths:[path.join(__dirname,'../frontend')]}));
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {faceRetouchLayer}=require('../frontend/src/domain/face-detection');
const {representativeCheek,overlappingBeautyFaces}=require('../frontend/src/domain/beauty-sampling');
const {beautyParams}=require('../frontend/src/domain/beauty');
const {clone,recipeHash}=require('../frontend/src/domain/recipe');
const {skinRecipe,sharesProtection,skinFocus}=require('../frontend/src/domain/skin-region');
const {detailBox}=require('../frontend/src/domain/detail-region');
const {localLayersError}=require('../frontend/src/domain/mask-validation');
const {det,reference,proxy}=JSON.parse(fs.readFileSync(0,'utf8'));
const raster={width:1600,height:1200,data:new Uint8ClampedArray(fs.readFileSync(proxy))};
const photo={width:det.width,height:det.height,orientation:1};
const overlap=overlappingBeautyFaces(det.faces);
const samples=det.faces.map(f=>representativeCheek(f,raster,det.width,det.height,overlap.has(f.id)));
async function main(){
  const cases={},details=[];
  async function add(name,recipe){
    assert.equal(localLayersError(recipe.localAdjustments),'');
    cases[name]={recipe,draftHash:await recipeHash(recipe)};
  }
  for(const level of ['BALANCED','POLISHED','NATURAL']){
    const name='new-'+level.toLowerCase(),d=clone(reference);
    d.localAdjustments=det.faces.map((f,i)=>{
      const l=faceRetouchLayer(f); l.id=reference.localAdjustments[i].id;
      l.params=beautyParams(f,level,samples[i].sample);return l;
    });
    if(level==='BALANCED') {
      const near=(a,b)=>{if(typeof a==='number')assert.ok(Math.abs(a-b)<1e-12,a+' vs '+b);else if(a&&typeof a==='object'){assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort());for(const k of Object.keys(a))near(a[k],b[k]);}else assert.equal(a,b);};
      near(d,reference);
    }
    const before=clone(d); await add(name,skinRecipe(d,d.localAdjustments[0].id,false));
    cases[name].sharesWarning=d.localAdjustments.map(l=>sharesProtection(d,l));
    for(const n of level==='BALANCED'?[1,2,3,4,5,6]:[1,3]){
      const l=d.localAdjustments[n-1],off=name+'-off'+n;
      const bypass=skinRecipe(d,l.id,true),expected=clone(before); expected.localAdjustments[n-1].enabled=false;
      assert.deepEqual(expected,bypass); assert.deepEqual(d,before); await add(off,bypass);
      const auto=skinFocus(photo,d,l);cases[off].focus=detailBox(photo,d,auto);
      if(n===1&&level==='BALANCED')for(const [location,point] of Object.entries({auto,cross:{x:2285.5/det.width,y:1022.5/det.height}}))
        for(const id of [name,off])details.push({id,location,point,box:detailBox(photo,d,point)});
    }
    if(level==='BALANCED'){
      const guard=clone(d);guard.localAdjustments[0].params.amount=1e-6;await add(name+'-guard',guard);
    }
  }
  process.stdout.write(JSON.stringify({cases,details,samples,overlap:[...overlap]}));
}
main().catch(e=>{console.error(e);process.exitCode=1});

