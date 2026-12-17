"""R64 hair benchmark. Never writes to product or source files."""
import json, sys, hashlib
from pathlib import Path
import numpy as np
from PIL import Image
import cv2
from r64_local_matte import refine, ramp, blur
cv2.setNumThreads(1)
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.imaging import srgb_to_linear,linear_to_srgb
out=root/'verification/r64-hair';out.mkdir(exist_ok=True)
run=root/'.run/r63-hair-repair-ui-220b481a-3cd2-4d3c-9985-db1f2b24e400'
proto=json.loads((run/'probe-protocol.json').read_text('utf8'))

def synthetic():
    results=[]; rows=[]
    for k,(background,foreground) in enumerate(((12,37),(215,32),(80,165),(26,18),(96,96))):
        rng=np.random.default_rng(20261214+k)
        y,x=np.indices((168,324),dtype=np.float32)
        line=91+16*np.sin(x*.031)+1.8*np.cos(x*.16)
        truth=ramp(y-line,-1.35,1.35)
        for i in range(8):
            cen=20+i*40
            w=(x-cen)/18
            strand=line-7*(1-w*w)*(1+.17*np.sin(i))
            truth=np.maximum(truth,(1-ramp(abs(y-strand),.15,1.45))*(abs(w)<=1))
        old=np.uint8(np.rint(255*ramp(y-89-16*np.sin(x*.031)-4*np.cos(x*.05),-1,1)))
        source=background+(foreground-background)*truth
        rgb=np.uint8(np.clip(np.rint(source[:,:,None]+rng.normal(0,1.5,(*x.shape,3))),0,255))
        sel=np.full_like(old,255);new=refine(rgb,old,sel)
        assert np.array_equal(refine(rgb,old,sel),new)
        assert np.array_equal(refine(rgb,old,sel*0),old)
        for level in (0,255):
            flat=np.full_like(old,level);assert np.array_equal(refine(rgb,flat,sel),flat)
        band=np.abs(y-line)<15
        err=lambda m:round(float(np.abs(m/255-truth)[band].mean()),5)
        results.append(dict(background=background,foreground=foreground,beforeMAE=err(old),afterMAE=err(new),changed=int(np.sum(new!=old))))
        rows.append(np.hstack((source,truth*255,old,new))[43:124])
    Image.fromarray(np.uint8(np.vstack(rows))).save(out/'truth.png')
    return results

def assess():
    report={'automaticModelChanged':False,'synthetic':synthetic(),'visualAcceptance':'pending','sourceSHA256':hashlib.sha256((run/'repaired.png').read_bytes()).hexdigest()}
    with Image.open(run/'repaired.png') as im: data=np.array(im.crop(proto['cropXYXY']))
    rgb=data[:,:,:3];old=data[:,:,3]
    y,x=np.indices(old.shape,dtype=np.float32)
    sel=np.uint8(np.rint(255*ramp(x,240,290)*(1-ramp(x,610,665))*(1-ramp(y,305,355))))
    new=refine(rgb,old,sel)
    assert np.array_equal(new[sel==0],old[sel==0])
    assert np.array_equal(new,refine(rgb,old,sel))
    report.update(changed=int(np.sum(new!=old)),outside=int(np.sum((new!=old)&(sel==0))),diskResults=[])
    for name,disks in proto['referenceDisks'].items():
        for cx,cy,r in disks:
            bg='Background' in name; v=float(np.percentile(new[(x-cx)**2+(y-cy)**2<=r*r],95 if bg else 5))
            report['diskResults'].append(dict(group=name,xy=[cx,cy],value=v,passed=v<=26 if bg else v>=230))
    report['passedDisks']=sum(d['passed'] for d in report['diskResults'])
    def render(alpha,bg):
        a=alpha[:,:,None].astype(np.float32)/255
        return np.rint(255*linear_to_srgb(a*srgb_to_linear(rgb.astype(np.float32)/255)+(1-a)*srgb_to_linear(np.asarray(bg/255,dtype=np.float32)))).clip(0,255).astype(np.uint8)
    for bg in [255,128,0]:
        Image.fromarray(np.hstack([i[145:365,220:665] for i in (rgb,render(old,bg),render(new,bg))])).save(out/f'compare-{bg}.png')
    Image.fromarray(np.hstack([i[145:365,220:665] for i in (old,new)])).save(out/'alpha.png')
    Image.fromarray(np.hstack([render(i,255)[100:750,100:700] for i in (old,new)])).save(out/'head.png')
    report['algorithmSHA256']=hashlib.sha256((root/'scripts/r64_local_matte.py').read_bytes()).hexdigest()
    (out/'results.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf8')
    print({k:v for k,v in report.items() if k!='diskResults'})
if __name__=='__main__':assess()
