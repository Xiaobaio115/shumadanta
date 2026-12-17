"""Check a source-specific brush correction against the released R80 engine, in memory."""
import io,json,sys,hashlib
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.masks import BrushMask
from studio_worker import super_resolution as sr
from studio_worker.storage import file_hash

r=json.loads((root/'verification/R80-SR-DETAIL.json').read_bytes())
p=root/r['source']
assert file_hash(p)==r['sha256']
with Image.open(p) as im:
    w,h=im.size
    box=(1940,2700,2140,2860)
    a=np.asarray(im.crop(box))
# Trace the background side of the collar. Coordinates are native image pixels.
paths=[(14,.68,[(2012,2719),(2014,2727),(2015,2730),(2021,2734),(2029,2740),(2034,2747),(2038,2756),(2042,2764),(2050,2775),(2059,2788),(2069,2801),(2079,2810),(2081,2811)]),
       (12,.68,[(2078,2811),(2086,2812),(2094,2815),(2101,2818),(2110,2821),(2119,2825),(2127,2828)])]
strokes=[dict(mode='ERASE',opacity=1,hardness=hard,radius=radius/min(w,h),points=[[x/w,y/h] for x,y in points]) for radius,hard,points in paths]
mask=BrushMask(dict(inverted=False,strokes=strokes),w,h)
x,y,right,bottom=box
assert all(x<=px-rad and px+rad<=right and y<=py-rad and py+rad<=bottom for rad,_,points in paths for px,py in points)
new=mask.weights(w,h,y,bottom,x,right,seed=a[...,3].astype('f')/255)
b=a.copy();b[...,3]=np.rint(new*255)
assert np.all(b[...,3]<=a[...,3]) and np.array_equal(a[...,:3],b[...,:3])
def sub(arr,bounds):
    l,t,r,b=bounds
    return arr[t-y:b-y,l-x:r-x]
protected={'neck':(1940,2704,1996,2720),'shirt':(2000,2780,2028,2810),'seam':(2040,2804,2054,2820),'fold':(2070,2825,2084,2834)}
for label,bounds in protected.items():assert np.array_equal(sub(a,bounds),sub(b,bounds)),label
probes={'neckBackground':(2016,2740,2026,2743),'collarBackground':(2070,2808,2080,2814),'shoulderBackground':(2095,2818,2105,2822)}
counts={k:[int(np.count_nonzero(sub(i,bb)[...,3])) for i in [a,b]] for k,bb in probes.items()}
config=dict(enabled=True,scale=2,modelId=sr.MODEL_ID)
images=[sr.apply(Image.fromarray(im),config) for im in (a,b)]
for im,render in zip((a,b),images):
    detail=sr.apply(Image.fromarray(im),config,output_box=(96,44,352,300))
    assert np.array_equal(detail,render.crop((96,44,352,300)))
panel=Image.new('RGB',(804,728),'#232324');draw=ImageDraw.Draw(panel)
for j,bg in enumerate(['white','black']):
    for i,img in enumerate(images):
        z=Image.new('RGB',img.size,bg);z.paste(img,mask=img.getchannel('A'));panel.paste(z,(404*i,364*j+30))
        draw.text((404*i+10,364*j+8),('18 strokes' if not i else '20 strokes')+'  /  '+bg,fill='white')
draw.text((8,710),'pu.photograph | Cinematic Portrait in Golden Hour | CC BY-SA 4.0 | crop, mask and 2x SR',fill='white')
summary=dict(source=r['source'],sourceSha256=r['sha256'],box=box,extraStrokes=strokes,protected=protected,probes=probes,nonzeroCounts=counts,alphaChanged=int(np.count_nonzero(b[...,3]!=a[...,3])),rgbChanged=0,scope='Local brush and 2x SR trial on the cropped R79 portrait. No automatic selection or UI test.',qualityComplete=False,visualAcceptance='REQUIRES_REVIEW')
print(summary['alphaChanged'],counts)
if '--save' in sys.argv:
    assert all(end==0<start for start,end in counts.values())
    buf=io.BytesIO()
    panel.save(buf,format='PNG')
    summary.update(imageSha256=hashlib.sha256(buf.getvalue()).hexdigest(),scriptSha256=file_hash(Path(__file__)))
    for ext,data in [('png',buf.getvalue()),('json',(json.dumps(summary,indent=2)+'\n').encode())]:
        out=root/f'verification/R80-COLLAR.{ext}'
        if out.exists():
            assert out.read_bytes()==data,out
        else:
            with out.open('xb') as f: f.write(data)
