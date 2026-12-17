from pathlib import Path
from PIL import Image
import hashlib, json, runpy, numpy as np
home=Path(__file__).resolve().parents[1]

results={}
for ver in ['R78','R79']:
    receipt=json.loads(home.joinpath(f'verification/{ver}-EVIDENCE.json').read_text(encoding='utf-8'))['receipts']['group']
    assert hashlib.sha256(home.joinpath(receipt['file']).read_bytes()).hexdigest()==receipt['sha256']
    r=json.loads(home.joinpath(receipt['file']).read_text(encoding='utf-8'))
    metric=runpy.run_path(str(home/'scripts/r70-group-measure.py'))
    regions,_=metric['regions'](metric['read'](home/'verification/r70-group/recipes.json'))
    def load(name):
        with Image.open(home.joinpath(r['runDir'])/(name+'.png')) as im:
            rgb=np.array(im.convert('RGB'))
            assert hashlib.sha256(rgb.tobytes()).hexdigest()==r['pixels']['rgbSha256'][name]
            return rgb
    a,b,original=map(load,['together','reverse','base'])
    diff=np.abs(a.astype('int16')-b).max(axis=2)
    yx=np.argwhere(diff)
    assert len(yx)==2 and diff.max()==1
    assert not diff.ravel()[regions['cores']].any() and diff.ravel()[regions['overlap']].sum()==2
    assert not (b!=original).any(axis=2).ravel()[regions['cores']].any()
    results[ver]=dict(receipt=receipt,coreSize=len(regions['cores']),reverseVsBaseCoreChanges=0,reverseVsTogetherCoreChanges=0,reverseVsTogetherOverlapChanges=[dict(x=int(x),y=int(y),together=a[y,x].tolist(),reverse=b[y,x].tolist()) for y,x in yx])
print(results)
assert results['R78']['reverseVsTogetherOverlapChanges']==results['R79']['reverseVsTogetherOverlapChanges']
out=home/'verification/R79-GROUP-CHECK.json'
if out.exists():
    assert json.loads(out.read_text(encoding='utf-8'))==results
else:
    with out.open('x',encoding='utf-8') as stream:
        stream.write(json.dumps(results,indent=2)+'\n')

