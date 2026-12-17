"""Offline R67: bounded sparse stroke disambiguation on native luminance ridges."""
import hashlib,json,runpy
from pathlib import Path
import numpy as np
import cv2
from PIL import Image
from r67_local_matte import refine
cv2.setNumThreads(1)
root=Path(__file__).resolve().parents[1]
out=root/'verification/r67-hair'


def guide(rgb,alpha,selection,mark,steps=38):
    """White keep, black remove, gray 128 is neutral. Additional halo = steps + 5."""
    if mark.shape!=alpha.shape or mark.dtype!=np.uint8 or not np.isin(mark,[0,128,255]).all():
        raise ValueError('invalid marks')
    if not isinstance(steps,int) or not 0<=steps<=64:raise ValueError('invalid range')
    if rgb.dtype!=np.uint8 or rgb.shape!=(*alpha.shape,3) or selection.dtype!=np.uint8 or selection.shape!=alpha.shape or alpha.dtype!=np.uint8:raise ValueError('invalid image')
    # Detect both polarities using opposing samples. Require support from two sides.
    lum=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY).astype(np.int16)
    h,w=alpha.shape
    padded=np.pad(lum,5,mode='edge')
    score=np.zeros_like(lum)
    for dy,dx in ((0,1),(1,0),(1,1),(1,-1)):
        for d in (2,3,5):
            def delta(k):
                i,j=5+dy*k,5+dx*k
                return padded[i:i+h,j:j+w]-lum
            a,b=delta(d),delta(-d)
            left,right=delta(1),delta(-1)
            dark=np.minimum(np.minimum(a,b),np.minimum(left,right)+1)
            bright=np.minimum(np.minimum(-a,-b),np.minimum(-left,-right)+1)
            score=np.maximum(score,np.maximum(dark,bright))
    strand=np.clip((score-6)/32,0,1)
    legal=(strand>0)&(selection!=0)
    kernel=np.ones((3,3),np.uint8)
    def grow(level):
        seed=((mark==level)&legal).astype(np.uint8)
        for _ in range(steps):seed=cv2.dilate(seed,kernel)&legal
        return seed.astype(bool)
    keep,remove=grow(255),grow(0)
    target=np.where(keep,255.,0.)
    weight=(keep^remove)*strand*selection/255
    return np.rint(alpha+(target-alpha)*weight).clip(0,255).astype(np.uint8)


def verify(rgb,alpha,selection,mark):
    a=guide(rgb,alpha,selection,mark)
    assert np.array_equal(alpha[selection==0],a[selection==0])
    for off in (0,31):
        res=np.empty_like(a)
        for y in range(-off,a.shape[0],85):
            for x in range(-off,a.shape[1],127):
                l,t=max(x,0),max(0,y); r,b=x+127,y+85
                i,j=max(0,l-43),max(0,t-43)
                ext=np.s_[j:b+43,i:r+43]
                res[t:b,l:r]=guide(rgb[ext],alpha[ext],selection[ext],mark[ext])[t-j:b-j,l-i:r-i]
        assert np.array_equal(a,res)
    return a


def main():
    tests=runpy.run_path(str(root/'scripts/r67-hair-test.py'))
    # Reuse the exact stress generator without rewriting its existing outputs.
    cases=[]
    def capture(rgb,old,sel,truth,band,region=None):
        cases.append((rgb,old,sel,truth,region))
        return {k:dict(interferenceMean=0,interferenceAbove26=0) for k in ('input','r64','r67')},[rgb,truth,old,old,old]
    gen=tests['stress'];gen.__globals__.update(evaluate=capture,tile_test=lambda *a,**kw:[],sheet=lambda *a:None);gen()
    wire,hair=cases[-2:];assert all(np.array_equal(wire[i],hair[i]) for i in (0,1,2,4))
    rgb,old,sel,truth,region=hair
    base=refine(rgb,old,sel);mark=np.full_like(old,128)
    assert np.array_equal(base,guide(rgb,base,sel,mark))
    mark[91:98,84:575]=255
    new=verify(rgb,base,sel,mark)
    negative=verify(rgb,base,sel,np.where(mark==255,0,128).astype('uint8'))
    erased=verify(rgb,new,sel,np.where(mark==255,0,128).astype('uint8'))
    assert not np.any(erased[region])
    assert np.array_equal(new[truth==0],base[truth==0]) and np.array_equal(negative[region],base[region])
    blocked=sel.copy();blocked[:,300:320]=0;verify(rgb,base,blocked,mark)
    both=mark.copy();both[:,320]=0;conflict=verify(rgb,base,sel,both);assert conflict[94,320]==base[94,320]
    assert np.min(new[region])==255
    stroke=rgb.copy();stroke[mark==255]=[252,160,62]
    tests['sheet']('guide-truth.png',['Input','Mark','Automatic','Keep','Erase'],[[np.repeat(np.repeat(v[84:109,42:177],2,axis=1),3,axis=0) for v in (rgb,stroke,base,new,erased)]])
    # Bright and slanted test, no tuning against the scene content.
    curved=[]
    y,x=np.indices(old.shape)
    for foreground in (32,210):
        line=(abs(y-95-2*np.sin(x/14))<=.55)&(x>=60)&(x<=600)
        arr=np.full_like(rgb,140);arr[line]=foreground
        result=verify(arr,np.zeros_like(old),sel,mark)
        assert not np.any(result[~line])
        curved.append(dict(value=foreground,pixels=int(line.sum()),kept=int((result[line]>230).sum())))
    # Keep a short strip of visually chosen hair. No inferred labels in the photo.
    proto=json.loads(tests['PROTO'].read_bytes())
    with Image.open(tests['PHOTO']) as im:data=np.asarray(im.crop(proto['cropXYXY']))
    source=data[:,:,:3];a=data[:,:,3];stroke=np.full_like(a,128);mask=np.zeros_like(a)
    cv2.line(stroke,(392,222),(451,196),255,7);mask[183:250,360:485]=255
    guided=verify(source,a,mask,stroke)
    sl=np.s_[183:250,360:485];paint=source.copy();paint[stroke==255]=[251,167,75]
    tests['sheet']('guide-photo.png',['Original','Mark','Alpha','Guided alpha'],[[np.repeat(np.repeat(v[sl],3,axis=1),3,axis=0) for v in (source,paint,a,guided)]],True)
    result=dict(integrated=False,truthPixels=int(region.sum()),ambiguousLineBefore=int((base[region]>230).sum()),afterKeep=int((new[region]>230).sum()),afterRemove=int((negative[region]>230).sum()),curved=curved,photoChanged=int(np.sum(a!=guided)),photoOutside=int(np.sum((a!=guided)&(mask==0))),afterErase=int((erased[region]>230).sum()),tileComparisons=16,
      inputs={str(p.relative_to(root).as_posix()):hashlib.sha256(p.read_bytes()).hexdigest() for p in (Path(__file__).resolve(),root/'scripts/r67_local_matte.py',root/'scripts/r67-hair-test.py',tests['PHOTO'])})
    print(result);(out/'guide.json').write_text(json.dumps(result,indent=2)+'\n','utf8')
if __name__=='__main__':main()


