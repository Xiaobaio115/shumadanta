"""R5 independent scalar geometry oracle; never imports worker/application code."""
from pathlib import Path
import copy, hashlib, importlib.util, io, json, math, sys
import numpy as np
from PIL import Image, ImageCms, ImageOps

spec=importlib.util.spec_from_file_location('r4_reference',Path(__file__).with_name('verify-retouch-download.py'))
r4=importlib.util.module_from_spec(spec); spec.loader.exec_module(r4)

def warp_scalar(image, points):
    image=image.copy()
    for p in points:
        if not p['enabled'] or p['strength']==0 or (p['dx']==0 and p['dy']==0): continue
        original=np.asarray(image).copy(); result=original.copy(); h,w=original.shape[:2]; s=min(w,h)
        dx,dy=p['dx']*s*p['strength'],p['dy']*s*p['strength']
        tx,ty=p['x']*(w-1)+dx,p['y']*(h-1)+dy; radius=p['radius']*s
        for y in range(max(0,math.floor(ty-radius)),min(h,math.ceil(ty+radius)+1)):
            for x in range(max(0,math.floor(tx-radius)),min(w,math.ceil(tx+radius)+1)):
                norm=((x-tx)**2+(y-ty)**2)/radius**2
                if norm>=1: continue
                weight=(1-norm)**2
                qx=min(w-1,max(0,x-dx*weight)); qy=min(h-1,max(0,y-dy*weight))
                if qx==x and qy==y: continue
                x0,y0=math.floor(qx),math.floor(qy); x1,y1=min(x0+1,w-1),min(y0+1,h-1)
                ax,ay=qx-x0,qy-y0; rgb=np.zeros(3); alpha=0.
                for xx,yy,ww in ((x0,y0,(1-ax)*(1-ay)),(x1,y0,ax*(1-ay)),(x0,y1,(1-ax)*ay),(x1,y1,ax*ay)):
                    pixel=original[yy,xx]; a=float(pixel[3])/255 if len(pixel)==4 else 1.
                    rgb+=r4.linear(pixel[:3].astype(float)/255)*a*ww; alpha+=a*ww
                if original.shape[2]==4:
                    result[y,x,3]=np.rint(alpha*255)
                    if result[y,x,3]==0: result[y,x,:3]=0; continue
                result[y,x,:3]=np.rint(r4.encoded(rgb/alpha if alpha>0 else np.zeros(3))*255)
        image=Image.fromarray(result)
    return image

def render(source,recipe):
    before=copy.deepcopy(recipe); before['geometry']={'targets':[],'manualControlPoints':[]}
    before['framing']={'crop':{'x':0,'y':0,'width':1,'height':1},'rotateQuarterTurns':0,'flipX':False,'flipY':False}
    image=r4.render(source,before); image=warp_scalar(image,recipe['geometry']['manualControlPoints'])
    w,h=image.size; f=recipe['framing']; c=f['crop']; left=min(w-1,math.floor(c['x']*w)); top=min(h-1,math.floor(c['y']*h))
    image=image.crop((left,top,min(w,max(left+1,math.ceil((c['x']+c['width'])*w))),min(h,max(top+1,math.ceil((c['y']+c['height'])*h)))))
    if f['rotateQuarterTurns']: image=image.rotate(-90*f['rotateQuarterTurns'],expand=True)
    if f['flipX']: image=ImageOps.mirror(image)
    if f['flipY']: image=ImageOps.flip(image)
    return image

def main():
    manifest=json.loads(Path(sys.argv[1]).read_text(encoding='utf-8')); results=[]
    for item in manifest['cases']:
        expected=render(item['source'],item['recipe']); payload=Path(item['path']).read_bytes(); artifact=item['artifact']
        assert hashlib.sha256(payload).hexdigest()==artifact['sha256']
        with Image.open(io.BytesIO(payload)) as actual:
            fmt=item['format']; assert actual.format==fmt
            assert actual.size==expected.size==(artifact['width'],artifact['height'])
            assert 'srgb' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(actual.info['icc_profile']))).lower()
            if fmt=='JPEG':
                if expected.mode=='RGBA':
                    white=Image.new('RGB',expected.size,'white');white.paste(expected,mask=expected.getchannel('A'));expected=white
                out=io.BytesIO();expected.convert('RGB').save(out,format='JPEG',quality=95,subsampling=0);out.seek(0);expected=Image.open(out).convert('RGB')
            mode=expected.mode; a=np.asarray(actual.convert(mode),dtype=float); e=np.asarray(expected,dtype=float); delta=np.abs(a-e)
            exact=item['name'].startswith('r5-noop-'); tolerance=0 if exact else 8 if fmt=='JPEG' else 1
            assert delta.max()<=tolerance,(item['name'],delta.max(),delta.mean())
            assert delta.mean()<.3,(item['name'],'mean',delta.mean())
            record={'name':item['name'],'format':fmt,'mode':actual.mode,'size':actual.size,'maxChannelError':float(delta.max()),'meanChannelError':float(delta.mean()),'sha256':artifact['sha256']}
            if item['name']=='r5-alpha-one':
                original=np.asarray(Image.open(item['source']).convert('RGBA')); changed=np.any(a!=original,axis=2);h,w=original.shape[:2];p=item['recipe']['geometry']['manualControlPoints'][0];yy,xx=np.mgrid[:h,:w];s=min(h,w)
                tx=p['x']*(w-1)+p['dx']*s*p['strength'];ty=p['y']*(h-1)+p['dy']*s*p['strength'];outside=((xx-tx)**2+(yy-ty)**2)>=(p['radius']*s)**2
                assert np.array_equal(a[outside],original[outside]);assert changed.sum()>50
                assert np.count_nonzero(a[...,3]!=original[...,3])>20, 'case must actually warp transparency'
                record.update(outsideExact=True,changedPixels=int(changed.sum()),alphaChangedPixels=int(np.count_nonzero(a[...,3]!=original[...,3])))
            results.append(record)
    output={'status':'passed','implementation':'independent scalar per-output-pixel, float64; existing independent R4 pregeometry reference','cases':results}
    target=Path(sys.argv[1]).with_name('reshape-pixel-validation.json');target.write_text(json.dumps(output,indent=2)+'\n',encoding='utf-8');print(json.dumps(output))
if __name__=='__main__': main()
