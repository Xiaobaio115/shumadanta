"""Measure source-pixel brush support independently of the worker renderer."""
import json
import sys
from pathlib import Path
import numpy as np
from PIL import Image

run=Path(sys.argv[1])
before,after=[Image.open(run/name) for name in ("model.png","manual.png")]
assert before.mode==after.mode=="RGBA"
assert before.size==after.size==(4024,6024)
w,h=before.size
m=json.loads((run/"fine-recipe.json").read_text(encoding="utf-8"))["localAdjustments"][0]["mask"]
support=np.zeros((h,w),bool)
for s in m["strokes"]:
    assert s["hardness"]==s["opacity"]==1 and s["mode"]=="ERASE"
    p=np.asarray(s["points"])*[w,h]
    if m["version"]==4:
        a=np.deg2rad(m["rotation"]);rot=np.array([[np.cos(a),-np.sin(a)],[np.sin(a),np.cos(a)]])
        p=(p-[w/2,h/2])@rot.T*m["scale"]+[w*(.5+m["offsetX"]),h*(.5+m["offsetY"])]
    elif m["version"]>=3:p += [w*m["offsetX"],h*m["offsetY"]]
    radius=s["radius"]*min(w,h)*(m.get("scale",1) if m["version"]==4 else 1)
    assert abs(radius-1)<1e-12
    for i in range(max(1,len(p)-1)):
        a,b=p[i],p[min(i+1,len(p)-1)]
        lo=np.maximum(0,np.floor(np.minimum(a,b)-radius)).astype(int)
        hi=np.minimum([w,h],np.ceil(np.maximum(a,b)+radius)).astype(int)
        yy,xx=np.ogrid[lo[1]:hi[1],lo[0]:hi[0]]
        v=b-a;length=v@v
        t=np.clip(((xx+.5-a[0])*v[0]+(yy+.5-a[1])*v[1])/max(length,1e-20),0,1)
        support[lo[1]:hi[1],lo[0]:hi[0]]|=((xx+.5-a[0]-t*v[0])**2+(yy+.5-a[1]-t*v[1])**2<=radius**2+1e-9)
changed=outside=inside_nonzero=0
for top in range(0,h,192):
    bottom=min(h,top+192);box=(0,top,w,bottom)
    a,b=[np.asarray(im.crop(box)) for im in (before,after)]
    diff=np.any(a!=b,axis=2);changed+=int(diff.sum())
    outside+=int(np.count_nonzero(diff&~support[top:bottom]))
    inside_nonzero+=int(np.count_nonzero((b[:,:,3]!=0)&support[top:bottom]))
assert changed>0 and outside==0 and inside_nonzero==0,(changed,outside,inside_nonzero)
result=dict(changedRgbaPixels=changed,outsideBrushChanged=outside,insideBrushNonzeroAlpha=inside_nonzero,radiusOriginalPixels=radius,width=w,height=h)
(run/"fine-pixels.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
print(json.dumps(result))
