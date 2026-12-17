"""Local deterministic fixtures; portrait reuses the previously attributed astronaut sample."""
from pathlib import Path
import sys,json,hashlib,shutil
import numpy as np
from PIL import Image
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
app=Path(__file__).resolve().parents[1]
shutil.copyfile(app/'assets/samples/astronaut.png',out/'portrait.png')
rng=np.random.default_rng(20261125)
h,w=144,192
y,x=np.mgrid[:h,:w]
base=np.empty((h,w,3),dtype=float)
base[:]=[177,126,102]
base+=rng.normal(0,6,(h,w,1))
base[x>w*.6]+=35
base[(x-76)**2+(y-60)**2<14**2]=[43,28,31]
alpha=np.full((h,w),255,dtype='uint8')
alpha[:,:12]=0
alpha[:,12:36]=np.arange(24)*10
rgba=np.dstack([np.clip(base,0,255).astype('uint8'),alpha])
rgba[:,:12,:3]=[0,255,0]
Image.fromarray(rgba).save(out/'texture-alpha.png')
records={p.name:{'path':str(p),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(out.glob('*.png'))}
print(json.dumps(records,ensure_ascii=True))
