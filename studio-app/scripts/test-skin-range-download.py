"""Counterexample checks for the independent R10 download verifier (no worker imports)."""
from pathlib import Path
import copy, importlib.util, json, math, sys, uuid
import numpy as np
from PIL import Image
app = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('oracle', app/'scripts/verify-skin-range-download.py')
oracle = importlib.util.module_from_spec(spec); spec.loader.exec_module(oracle)
manifest = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
root = (app/'.run'/('r10-oracle-selftest-'+uuid.uuid4().hex[:8])).resolve()
assert root.is_relative_to((app/'.run').resolve())
root.mkdir()
manifest['comparison'] = str(root/'baseline-comparison.png')
checks = []
def check(name, candidate, should_pass):
    try:
        oracle.verify(candidate)
        passed = True
    except (AssertionError, ValueError, KeyError):
        passed = False
    assert passed == should_pass, name
    checks.append({'name':name,'passed':True,'acceptsInput':passed})
check('Known genuine downloaded pair accepted', manifest, True)
for name, edit in [
    ('Mismatched source bytes rejected', lambda m:m.update(sourceSha256='0'*64)),
    ('Mismatched recipe source rejected', lambda m:m['recipe']['source'].update(originalSha256='0'*64)),
    ('Nonidentity detail baseline rejected', lambda m:m['recipe']['detail'].update(clarity=.5)),
    ('Identical enabled/disabled outputs rejected', lambda m:m.update(reference=m['output']))
]:
    m=copy.deepcopy(manifest);edit(m);check(name,m,False)
source=np.asarray(Image.open(manifest['source']).convert('RGB'));h,w=source.shape[:2]
layer=manifest['recipe']['localAdjustments'][0];r=layer['params']['skinRange']
a=source.astype(np.float64)/255;y=.299*a[...,0]+.587*a[...,1]+.114*a[...,2]
c=np.stack([.564*(a[...,2]-y),.713*(a[...,0]-y)],axis=-1)
px=min(w-1,math.floor(r['sampleX']*w));py=min(h-1,math.floor(r['sampleY']*h));radius=min(16,max(1,math.floor(.005*min(w,h)+.5)))
mean=c[max(0,py-radius):min(h,py+radius+1),max(0,px-radius):min(w,px+radius+1)].mean(axis=(0,1))
g=oracle.geo.mask_math(layer['mask'],w,h)
regions={'Changed excluded color rejected':(g['protected']>0)&(np.linalg.norm(c-mean,axis=2)>r['tolerance']+1e-8), 'Changed outside-mask pixel rejected':~g['support']}
original=Image.open(manifest['output']);icc=original.info['icc_profile']
for index,(name,region) in enumerate(regions.items()):
    yy,xx=np.argwhere(region)[0];data=np.array(original.convert('RGB'));data[yy,xx,0]^=128
    file=root/('mutated-'+str(index)+'.png');Image.fromarray(data).save(file,icc_profile=icc)
    m=copy.deepcopy(manifest);m['output']=str(file);check(name,m,False)
for name,size,profile in [('Missing ICC rejected',original.size,None),('Wrong dimensions rejected',(11,13),icc)]:
    file=root/(name.replace(' ','-')+'.png');im=original.convert('RGB').resize(size);im.info.clear();im.save(file,**({'icc_profile':profile} if profile else {}))
    m=copy.deepcopy(manifest);m['output']=str(file);check(name,m,False)
report={'status':'passed','tests':len(checks),'checks':checks,'fixture':sys.argv[1],'runDirectory':str(root)}
(app/'verification/r10-oracle-selftest.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
print(json.dumps(report))
