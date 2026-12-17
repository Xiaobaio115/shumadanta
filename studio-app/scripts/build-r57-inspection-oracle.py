"""Freeze actual Worker SOLID compositing pixels for the browser inspection regression.

The seed models the existing 8-bit transparent guide round trip. This fixture
checks colour compositing, not segmentation or original alpha reconstruction.
"""
import hashlib, json, sys
from pathlib import Path
import numpy as np
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.imaging import apply_background
w,h=20,12
index=np.arange(w*h)
source=np.stack([index%251,np.full(w*h,84),np.full(w*h,208),np.array([0,64,128,255])[index%4]],axis=-1).astype(np.uint8).reshape(h,w,4)
alpha=source[...,3].astype(np.float32)
model=np.array([0,128,255])[index%3].reshape(h,w)
guide=np.floor(model*alpha/255+.5)
seed=np.divide(guide,alpha,out=np.zeros_like(alpha),where=alpha>0).astype(np.float32)
mask=dict(kind='ALPHA',version=1,classes=[],feather=.01,inverted=True,alphaTable=seed*255)
image=Image.fromarray(source)
outputs={}
for view,level in [('on-white',255),('on-gray',128),('on-black',0)]:
    color='#'+f'{level:02X}'*3
    output=apply_background(image,dict(mode='SOLID',color=color,foregroundMaskId='mask'),[dict(id='mask',mask=mask)],lambda *_:None)
    outputs[view]=np.asarray(output).reshape(-1,3).tolist()
paths=['worker/studio_worker/imaging.py', 'scripts/build-r57-inspection-oracle.py']
result=dict(width=w,height=h,source=source.reshape(-1,4).tolist(),seed=seed.reshape(-1).tolist(),inverted=True,outputs=outputs,
    provenance={p:hashlib.sha256((ROOT/p).read_bytes()).hexdigest() for p in paths},
    scope='Actual Worker apply_background output for the current 8-bit guide seed; not a natural-matting quality oracle')
out=ROOT/'frontend/tests/fixtures/r57-inspection-worker.json'
out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(json.dumps(result,separators=(',',':'))+'\n',encoding='utf8')
print(out)
