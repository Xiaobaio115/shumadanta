// Read the archived mesh and evaluate the current frontend domain functions in memory.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.resolve(__dirname,'..');
const ts = require(require.resolve('typescript',{paths:[path.join(root,'frontend')]}));
const sources={};
require.extensions['.ts'] = (mod,file) => {
  const text=fs.readFileSync(file,'utf8');
  sources[path.relative(root,file).replaceAll('\\','/')]=crypto.createHash('sha256').update(text).digest('hex');
  const js=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  mod._compile(js,file);
};
const geo = require('../frontend/src/domain/parametric-geometry.ts');
const {faceDetectionError}=require('../frontend/src/domain/face-detection.ts');
const archive='.run/r43-face-calibration-live-ab103b62-9bc8-41f9-8cc5-79da715e854f/detected-faces.json';
const d=JSON.parse(fs.readFileSync(path.join(root,archive),'utf8'));
const {width,height,sourceSha256}=d, src={width,height,sourceSha256};
const err=faceDetectionError(d,src);
if(err) throw Error(err);
const cases=[];
for(const face of d.faces){
  const targets=geo.faceTargets(face);
  if(targets.length!==7||targets.some(t=>t.amount!==0))throw Error('Unexpected template');
  const decisions={};
  for(const key of ['zero',...targets.map(t=>t.feature)]){
    const test=targets.map(t=>t.feature===key?{...t,amount:0.10}:t);
    const validation=geo.targetsError(test);
    if(validation)throw Error(validation);
    decisions[key]=geo.automaticFaceGuardError(test,[],d,src);
  }
  cases.push({id:face.id,targets,decisions});
}
process.stdout.write(JSON.stringify({archive,src,cases,sources}));
