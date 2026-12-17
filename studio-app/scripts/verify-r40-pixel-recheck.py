"""R40 supplemental core check over existing outputs; zero new image renders."""
from pathlib import Path
import hashlib,json,sys,importlib.util
from datetime import datetime,timezone
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('r40_oracle',ROOT/'scripts/verify-r40-beauty-sampling.py')
o=importlib.util.module_from_spec(spec);spec.loader.exec_module(o)
from PIL import Image

def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rel(p):return Path(p).relative_to(ROOT).as_posix()
run=Path(sys.argv[1]).resolve()
assert run.parent==ROOT/'.run' and run.name.startswith('r40-beauty-sampling-')
old=run/'results.json';data=json.loads(old.read_text('utf-8'));inputs=json.loads((run/'input.json').read_text('utf-8'))
validation=json.loads((ROOT/'verification/r40-validation.json').read_text('utf-8'))
store=ROOT/'frontend/src/stores/face-detection.ts'
assert sha(store)==validation['sourceInputs'][rel(store)]
# A one-pixel change at normalized feature radius .645 is in the formerly
# omitted .64..65 ring, still inside the parent ellipse. No product mask call.
source=Image.new('RGB',(100,100),(128,128,128));changed=source.copy();changed.putpixel((82,50),(129,128,128))
layer={'mask':{'kind':'PROTECTED_RADIAL','inverted':False,'protection':1,'x1':0,'y1':0,'x2':1,'y2':1,
                'features':[{'enabled':True,'angle':0,'x':.5025,'y':.505,'rx':.5,'ry':.5}]}}
positive=o.safety(source,source,[layer]);negative=o.safety(source,changed,[layer])
assert positive['protectedCoreMaxChange']==0 and positive['changedPixels']==0
assert negative['protectedCoreMaxChange']==1 and negative['outsideMaxChange']==0 and negative['changedPixels']==1
source.close();changed.close()
report={'status':'running','startedAt':datetime.now(timezone.utc).isoformat(),
    'scope':'Independent closed core radius <= .65; re-read 30 records / 18 unique existing CPU render files, no new renders.',
    'originalResultsSha256':sha(old),'oracleSha256':sha(ROOT/'scripts/verify-r40-beauty-sampling.py'),
    'scriptSha256':sha(__file__),'productionStoreSha256':sha(store),
    'storeEvidence':'Bound to R40 full frontend/build receipt; offline recipes alone do not execute the production store.',
    'controls':{'unchanged':positive,'changedPixelAtRadius0645':negative},'records':[]}
unique=set()
for sample in data['samples']:
    meta=next(x for x in inputs['samples'] if x['file']==sample['file'])
    assert sha(ROOT/meta['reference'])==meta['referenceSha256']
    with Image.open(ROOT/meta['reference']) as ref: original=ref.convert('RGB')
    for v in sample['variants']:
        image_path=ROOT/v['output'];recipe_path=ROOT/v['recipe']
        assert sha(image_path)==v['outputSha256'] and sha(recipe_path)==v['recipeSha256']
        layers=json.loads(recipe_path.read_text('utf-8'))['localAdjustments']
        with Image.open(image_path) as png:image=png.convert('RGB')
        assert image.size==original.size
        metrics=o.safety(original,image,layers);image.close()
        assert metrics['outsideMaxChange']==metrics['protectedCoreMaxChange']==0 and metrics['changedPixels']>0, metrics
        unique.add(v['output'])
        report['records'].append({'file':sample['file'],'level':v['level'],'variant':v['variant'],'output':v['output'],'sha256':v['outputSha256'],**metrics})
    original.close()
assert len(unique)==18 and len(report['records'])==30
assert sha(store)==report['productionStoreSha256']
report.update(status='passed',uniqueOutputs=len(unique),finishedAt=datetime.now(timezone.utc).isoformat())
with (run/'closed-core-recheck.json').open('x',encoding='utf-8') as f:json.dump(report,f,ensure_ascii=False,indent=2);f.write('\n')
print(json.dumps({'status':'passed','uniqueOutputs':len(unique),'records':len(report['records']),'controls':report['controls']},ensure_ascii=False))
