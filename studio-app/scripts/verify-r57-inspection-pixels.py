"""Compare browser inspections with the production Worker compositor.

The matte is 8-bit: evaluate its half-byte rounding interval. Fine canvas bounds
can change when the toolbar wraps; compare only identical original coordinates,
without resizing either raster or relaxing the one-byte Worker tolerance.
"""
import hashlib,json,sys
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.imaging import apply_background
run=Path(sys.argv[1]);name=sys.argv[2]
original=Image.open(run/(name+'-source.png')).convert('RGB')
original_matte=Image.open(run/(name+'-matte.png')).convert('RGB')
geometry=json.loads((run/(name+'-geometry.json')).read_text())
assert original.size==original_matte.size
result=dict(scope='Worker linear SOLID compositing on the same CPU browser-rasterized source and captured matte rounding interval',views=[])
for view,level in [('on-white',255),('on-gray',128),('on-black',0)]:
    source=original;mask=original_matte
    shown_image=Image.open(run/(name+'-'+view+'.png')).convert('RGB')
    intersection=None
    if geometry['fine']:
        a=geometry['seed'];b=geometry['views'][view]
        assert a['pixelExact']==b['pixelExact']=='true'
        ax,ay,aw,ah=json.loads(a['sourceRect']);bx,by,bw,bh=json.loads(b['sourceRect'])
        assert original.size==(aw,ah) and shown_image.size==(bw,bh)
        x=max(ax,bx);y=max(ay,by);right=min(ax+aw,bx+bw);bottom=min(ay+ah,by+bh)
        assert right>x and bottom>y
        intersection=[x,y,right-x,bottom-y]
        source=source.crop((x-ax,y-ay,right-ax,bottom-ay))
        mask=mask.crop((x-ax,y-ay,right-ax,bottom-ay))
        shown_image=shown_image.crop((x-bx,y-by,right-bx,bottom-by))
    rgb=np.asarray(source);matte=np.asarray(mask)[...,0].astype(np.float32)
    h,w=matte.shape;shown=np.asarray(shown_image).astype(np.int16)
    assert shown.shape==rgb.shape
    partial=(matte>0)&(matte<255);assert partial.sum()>100
    color='#'+f'{level:02X}'*3;bounds=[]
    for alpha in [np.clip(matte-.5001,0,255),np.clip(matte+.5001,0,255)]:
        layer=dict(id='mask',mask=dict(kind='ALPHA',version=1,alphaTable=alpha,classes=[],feather=.01,inverted=False))
        output=apply_background(source,dict(mode='SOLID',color=color,foregroundMaskId='mask'),[layer],lambda *_:None)
        bounds.append(np.asarray(output).astype(np.int16))
    low=np.minimum(*bounds);high=np.maximum(*bounds)
    outside=(shown<low-1)|(shown>high+1)
    # Legacy encoded-space mix is a diagnostic reconstruction, not a browser rerun.
    old=np.rint(rgb*(matte[...,None]/255)+level*(1-matte[...,None]/255)).astype(np.uint8)
    old_bad=np.any((old<low-1)|(old>high+1),axis=-1)&partial
    assert not outside.any(),(view,int(outside.sum()))
    assert old_bad.sum()>100,(view,int(old_bad.sum()))
    # Quantized 0/255 can still be fractional alpha: exact endpoints are unit-tested.
    delta=np.abs(shown-old.astype(np.int16))
    info=dict(view=view,size=[w,h],sourceIntersection=intersection,partialPixels=int(partial.sum()),outsideWorkerIntervalComponents=int(outside.sum()),legacyOutsideIntervalPixels=int(old_bad.sum()),maxOldNewDifference=int(delta.max()))
    result['views'].append(info)
    # Choose native 160px square by fractional coverage, before examining colours.
    tile=160;best=max(((int(partial[y:y+tile,x:x+tile].sum()),x,y) for y in range(0,h,tile) for x in range(0,w,tile)),key=lambda v:v[0]);_,x,y=best
    box=(max(0,min(x,w-tile)),max(0,min(y,h-tile)),min(w,max(tile,x+tile)),min(h,max(tile,y+tile)))
    crops=[source.crop(box),Image.fromarray(old).crop(box),Image.fromarray(shown.astype(np.uint8)).crop(box)]
    cw,ch=crops[0].size;sheet=Image.new('RGB',(cw*3,ch+26),'#252525');d=ImageDraw.Draw(sheet)
    for index,(title,im) in enumerate(zip(['Source','Previous mix','Corrected mix'],crops)):
        sheet.paste(im,(index*cw,26));d.text((index*cw+4,7),title,fill='white')
    sheet.save(run/(name+'-'+view+'-comparison.png'));info['reviewCrop']=list(box)
result['status']='passed'
result['inputs']={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in [run/(name+'-source.png'),run/(name+'-matte.png'),run/(name+'-geometry.json')]}
(run/(name+'-pixels.json')).write_text(json.dumps(result,indent=2)+chr(10),encoding='utf8')
print(json.dumps(result))
