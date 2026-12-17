from pathlib import Path
import json,hashlib,sys
import numpy as np
from PIL import Image
root=Path(__file__).resolve().parents[1]; sys.path.insert(0,str(root/'worker'))
from studio_worker.imaging import decode_image,render
from studio_worker.config import Limits
if not __debug__:raise RuntimeError('Assertions required')
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def read(ref):
 p=root/ref['file'];assert digest(p)==ref['sha256'];return p
old=json.loads((root/'verification/R74-EVIDENCE.json').read_bytes())['receipts']['first']
new=Path(sys.argv[1]); reviews=[]; images=[]
for k,p in enumerate([read(old),new]):
 r=json.loads(p.read_bytes());assert r['status']=='passed' and len(r['checks'])==5
 assert all(digest(root/f)==h for f,h in r['workerSources'].items())
 recipe=r['checks'][3]['result']['written'];m=recipe['localAdjustments'][0]['mask'];title=recipe['overlays'][0];assert title['text']=='午后'
 decoded=decode_image(read(r['sources'][0]),Limits());base=np.array(render(decoded,{**recipe,'overlays':[]}).convert('RGB'))
 edited=read(r['checks'][4]['result']['edited']);rgb=np.asarray(Image.open(edited).convert('RGB'))
 assert np.array_equal(rgb,np.asarray(render(decoded,recipe).convert('RGB')))
 assert rgb.shape==(1336,2000,3)
 if k==0: baseline=base
 else: assert np.array_equal(baseline,base)
 diff=(rgb!=base).any(axis=2);y,x=np.nonzero(diff);assert len(x)>0
 box=[int(m['x1']*2000),int(m['y1']*1336),int(np.ceil(m['x2']*2000)),int(np.ceil(m['y2']*1336))]
 n=int(diff[box[1]:box[3],box[0]:box[2]].sum());assert (n>0 if k==0 else n==0)
 reviews.append(dict(version=74+k,receipt=p.resolve().relative_to(root).as_posix(),sha256=digest(p),file=edited.relative_to(root).as_posix(),png=digest(edited),face=box,changedInFaceBox=n,changedTotal=int(len(x)),bounds=[int(x.min()),int(y.min()),int(x.max()+1),int(y.max()+1)]))
 images.append(Image.fromarray(rgb).resize((650,434),Image.Resampling.LANCZOS))
out=root/'verification/r75-caption';out.mkdir(exist_ok=True);board=Image.new('RGB',(1304,434),'#25262d');board.paste(images[0]);board.paste(images[1],(654,0));board.save(out/'paired.jpg',quality=94,subsampling=0)
(out/'report.json').write_text(json.dumps(dict(results=reviews,identicalWithoutText=True,chart=digest(out/'paired.jpg'),script=digest(Path(__file__))),indent=2)+'\n',encoding='utf8');print(reviews)
