"""Synthetic isolated samples for preview-quality and final-canvas interaction acceptance."""
import sys,json,hashlib
from pathlib import Path
import numpy as np
from PIL import Image
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
records={}
for name,w,h,alpha in [('interaction-large.png',2400,1600,False),('interaction-alpha.png',720,480,True)]:
    x=np.arange(w,dtype=np.uint32)[None,:];y=np.arange(h,dtype=np.uint32)[:,None]
    rgb=np.stack([np.broadcast_to((x*7+y*3)%256,(h,w)),np.broadcast_to((x*2+y*9)%256,(h,w)),np.broadcast_to((x//8*47+y//13*29)%256,(h,w))],axis=2).astype('uint8')
    if alpha:
        opacity=np.broadcast_to((x*255//max(1,w-1)),(h,w)).astype('uint8');opacity[:, :40]=0
        rgb=np.dstack((rgb,opacity))
    path=out/name;Image.fromarray(rgb).save(path)
    records[name]={'path':str(path.resolve()),'width':w,'height':h,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
print(json.dumps(records))
