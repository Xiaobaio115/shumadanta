from pathlib import Path
import json,hashlib,runpy
import numpy as np
from PIL import Image
root=Path(__file__).resolve().parents[1]
out=root/'verification/r74-group'; out.mkdir(exist_ok=True)
def verified(ref):
 p=root/ref['file'];assert hashlib.sha256(p.read_bytes()).hexdigest()==ref['sha256'];return p
if not __debug__:raise RuntimeError('Assertions required')
index=json.loads((root/'verification/R74-EVIDENCE.json').read_bytes()); live=json.loads(verified(index['receipts']['group']).read_bytes())
metric=runpy.run_path(str(root/'scripts/r70-group-measure.py'))
areas,_=metric['regions'](metric['read'](root/'verification/r70-group/recipes.json'))
core=np.isin(areas['crossTile'],areas['1.eye-1']).reshape(256,256)
edge=core.copy();edge[1:-1,1:-1]&=~(core[:-2,1:-1]&core[2:,1:-1]&core[1:-1,:-2]&core[1:-1,2:])
board=Image.new('RGB',(1024,512)); hashes={}
for i,k in enumerate(['base','optOut','reverse','manual']):
 with Image.open(verified(live['exports'][k])) as im:
  tile=im.convert('RGB').crop((2157,894,2413,1150))
 if not i: original=np.asarray(tile)
 changes=(np.asarray(tile)!=original).any(axis=-1)&core
 assert int(changes.sum())==[0,2424,0,0][i]
 overlay=original//2;overlay[edge]=[100,255,215];overlay[changes]=[255,99,47]
 board.paste(tile,(i*256,0));board.paste(Image.fromarray(overlay),(i*256,256))
 hashes[k]=live['exports'][k]['sha256']
board.save(out/'cores.png');assert Image.open(out/'cores.png').tobytes()==board.tobytes()
(out/'chart.json').write_text(json.dumps(dict(inputs=hashes,receipt=index['receipts']['group'],sha256=hashlib.sha256((out/'cores.png').read_bytes()).hexdigest(),crop=[2157,894,2413,1150],coreChanges=[0,2424,0,0]),indent=2)+'\n',encoding='utf8')
